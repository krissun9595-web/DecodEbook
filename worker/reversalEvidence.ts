// Read-only Stripe lookups for refunds and disputes. Do not infer the original
// subscription from the customer's current plan. Keep PII out of evidence rows.
import type { Env } from './index';
import { invoiceSubscriptionId, isoFromUnix, stripeId, stripeRequest, stripeTransient } from './stripeEvidence';

export interface ReversalProof {
  intent: string | null;
  charge: string | null;
  customer: string | null;
  currency?: string;
  amount?: number;
  settled?: number;
  disputed?: number;
  funds: string;
  code: string;
  retry?: boolean;
  refund_ids?: string[];
  invoice?: string | null;
  subscription?: string;
  start?: string;
  end?: string;
  source?: 'subscription' | 'credit_pack';
  source_id?: string;
  owner?: string;
}

const positive = (x: any): x is number => Number.isSafeInteger(x) && x > 0;
export function chargeProof(charge: any): ReversalProof {
  return {
    intent: stripeId(charge?.payment_intent), charge: stripeId(charge), customer: stripeId(charge?.customer),
    invoice: stripeId(charge?.invoice), amount: positive(charge?.amount) ? charge.amount : undefined,
    currency: /^[a-z]{3}$/.test(charge?.currency) ? charge.currency : undefined,
    funds: 'unknown', code: 'verify_original_payment',
  };
}

// Only the full list of successful refunds for this charge establishes the
// settled amount. Failed and canceled attempts never count toward that sum.
export async function refundProof(env: Env, charge: any): Promise<ReversalProof> {
  const proof = chargeProof(charge);
  const { intent, amount, currency } = proof;
  if (!intent || !amount || !currency || !proof.charge || charge.paid !== true) return proof;
  const res = await stripeRequest(env, 'GET', '/refunds?charge=' + encodeURIComponent(proof.charge) + '&limit=100');
  if (!res.ok) return { ...proof, code: 'refund_lookup', retry: stripeTransient(res) };
  const rows = res.data?.data;
  if (!Array.isArray(rows) || res.data.has_more !== false || !rows.length ||
      !rows.every(r => r.id && stripeId(r.charge) === proof.charge && stripeId(r.payment_intent) === intent
        && r.currency === currency && positive(r.amount))
      || new Set(rows.map(r => r.id)).size !== rows.length) return { ...proof, code: 'refund_list_incomplete' };
  const settled = rows.reduce((total, row) => total + (row.status === 'succeeded' ? row.amount : 0), 0);
  if (settled > amount) return { ...proof, code: 'refund_amount_mismatch' };
  proof.refund_ids = rows.map(r => r.id);
  proof.settled = settled;
  proof.funds = settled === amount ? 'succeeded'
    : rows.some(r => r.status === 'requires_action') ? 'requires_action'
    : rows.some(r => r.status === 'pending') ? 'pending'
    : settled ? 'partial'
    : rows.every(r => r.status === 'canceled') ? 'canceled'
    : rows.some(r => r.status === 'failed') ? 'failed' : 'unknown';
  proof.code = 'refund_' + proof.funds;
  if (charge.disputed) proof.code = 'disputed_charge';
  else if (proof.funds === 'succeeded' && (charge.refunded !== true || charge.amount_refunded !== amount)) {
    // An out-of-order older snapshot must not initiate a new entitlement change.
    proof.code = 'refund_snapshot_mismatch';
  }
  return proof;
}

// Resolve a payment before a checkout callback or for a monthly invoice. The
// one-to-one payment link and recurring line period are required. In particular,
// a pack invoice and an upgrade invoice do not qualify as subscription invoices.
export async function resolveReversalSource(env: Env, proof: ReversalProof): Promise<ReversalProof> {
  if (!proof.intent || !proof.customer) return proof;
  const pi = encodeURIComponent(proof.intent);
  const sessions = await stripeRequest(env, 'GET', '/checkout/sessions?payment_intent=' + pi + '&limit=2');
  if (!sessions.ok) return { ...proof, code: 'source_checkout_lookup', retry: stripeTransient(sessions) };
  const candidates = sessions.data?.data;
  if (!Array.isArray(candidates) || candidates.length > 1 || sessions.data?.has_more) return { ...proof, code:'source_ambiguous' };
  const checkout = candidates[0];
  if (checkout?.mode === 'payment') {
    if (checkout.metadata?.kind !== 'credit_pack' || !checkout.id || checkout.payment_status !== 'paid'
        || stripeId(checkout.payment_intent) !== proof.intent || stripeId(checkout.customer) !== proof.customer
        || checkout.currency !== proof.currency || checkout.amount_total !== proof.amount
        || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(checkout.metadata?.user_id || '')) {
      return { ...proof, code:'verify_one_off_payment' };
    }
    return { ...proof, source:'credit_pack', source_id:checkout.id, owner:checkout.metadata.user_id };
  }
  const payments = await stripeRequest(env, 'GET',
    '/invoice_payments?payment[type]=payment_intent&payment[payment_intent]=' + pi + '&status=paid&limit=2');
  if (!payments.ok) return { ...proof, code:'invoice_payment_lookup', retry:stripeTransient(payments) };
  const links = payments.data?.data;
  const link = links?.[0];
  const invoiceId = stripeId(link?.invoice);
  if (!Array.isArray(links) || links.length !== 1 || payments.data.has_more !== false || link.status !== 'paid'
      || link.payment?.type !== 'payment_intent' || stripeId(link.payment?.payment_intent) !== proof.intent
      || !invoiceId || (proof.invoice && proof.invoice !== invoiceId)) return { ...proof, code:'unlinked_invoice' };
  const res = await stripeRequest(env, 'GET', '/invoices/' + encodeURIComponent(invoiceId));
  if (!res.ok) return { ...proof, invoice: invoiceId, code:'invoice_reversal_lookup', retry:stripeTransient(res) };
  const inv = res.data;
  const subscription = invoiceSubscriptionId(inv);
  const lines = (inv?.lines?.data || []).filter((line: any) => {
    const detail = line.parent?.subscription_item_details;
    return !detail?.proration && !line.proration && (stripeId(detail?.subscription) || stripeId(line.subscription)) === subscription
      && positive(line.period?.start) && positive(line.period?.end) && line.period.end > line.period.start;
  });
  if (inv?.id !== invoiceId || !subscription || stripeId(inv.customer) !== proof.customer
      || !['subscription_create','subscription_cycle','subscription_update'].includes(inv.billing_reason)
      || inv.lines?.has_more || lines.length !== 1) return { ...proof, invoice:invoiceId, code:'invoice_not_recurring' };
  return { ...proof, invoice:invoiceId, subscription, source:'subscription',
    start:isoFromUnix(lines[0].period.start), end:isoFromUnix(lines[0].period.end), code:'subscription_' + proof.funds };
}
