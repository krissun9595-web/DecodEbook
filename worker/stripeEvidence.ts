// Shared by webhook fulfillment and the operator's reconciliation tool.
// Keep this module independent of Supabase writes and UI code.
import type { Env } from './index';

const STRIPE_API = 'https://api.stripe.com/v1';
const STRIPE_VERSION = '2026-04-22.dahlia';

// Thin Stripe REST helper. Never throws: a network failure comes back as { ok:false, status:0 }.
async function stripeRequest(
  env: Env, method: 'GET' | 'POST' | 'DELETE', path: string,
  params?: Record<string, string>, idempotencyKey?: string,
): Promise<{ ok: boolean; status: number; data: any }> {
  try {
    const headers: Record<string, string> = {
      'Authorization': `Basic ${btoa(env.STRIPE_SECRET_KEY + ':')}`, 'Stripe-Version': STRIPE_VERSION,
    };
    if (method === 'POST') headers['Content-Type'] = 'application/x-www-form-urlencoded';
    if (idempotencyKey) headers['Idempotency-Key'] = idempotencyKey;
    const res = await fetch(`${STRIPE_API}${path}`, {
      method, headers,
      body: method === 'POST' ? new URLSearchParams(params || {}).toString() : undefined,
    });
    const data = await res.json().catch(() => ({})) as any;
    return { ok: res.ok && !data?.error, status: res.status, data };
  } catch (e) {
    return { ok: false, status: 0, data: { error: { message: 'Stripe request failed' } } };
  }
}
// Worth retrying later (network / rate limit / Stripe-side error) vs. a definitive refusal.
const stripeTransient = (r: { ok: boolean; status: number }) => !r.ok && (r.status === 0 || r.status === 429 || r.status >= 500);


// Billing period (unix seconds) of a Stripe subscription — top-level on older API versions, on the
// item on newer ones.
function subPeriod(sub: any): { start: number; end: number } {
  const item = sub?.items?.data?.[0];
  return {
    start: Number(sub?.current_period_start || item?.current_period_start || 0),
    end: Number(sub?.current_period_end || item?.current_period_end || 0),
  };
}
const isoFromUnix = (s: number) => new Date(s * 1000).toISOString();
const unixFromIso = (iso?: string | null) => (iso ? Math.floor(new Date(iso).getTime() / 1000) : 0);
const subScheduleId = (sub: any): string | null => (!sub?.schedule ? null : typeof sub.schedule === 'string' ? sub.schedule : sub.schedule.id || null);

// The notification only identifies what to re-read. Money and entitlements come
// from the current Stripe subscription and the paid non-prorated recurring line.
function invoiceSubscriptionId(invoice: any): string | null {
  const direct = stripeId(invoice?.parent?.subscription_details?.subscription) || stripeId(invoice?.subscription);
  if (direct) return direct;
  const ids = new Set<string>();
  for (const line of invoice?.lines?.data || []) {
    const id = stripeId(line?.parent?.subscription_item_details?.subscription) || stripeId(line?.subscription);
    if (id) ids.add(id);
  }
  return ids.size === 1 ? [...ids][0] : null;
}

async function subscriptionEvidence(env: Env, sub: any) {
  const period = subPeriod(sub);
  const item = sub.items?.data?.[0];
  const price = stripeId(item?.price);
  const tier = price ? mapPriceToTier(price, env) : null;
  const base = {
    status: sub.status as string, price, tier, schedule: subScheduleId(sub), cancel: !!sub.cancel_at_period_end || !!sub.cancel_at,
    start: period.start ? isoFromUnix(period.start) : null, end: period.end ? isoFromUnix(period.end) : null,
    upgrade_id: sub.metadata?.plan_change_order || null,
  };
  if (['canceled','incomplete_expired'].includes(sub.status)) return base;
  if (!tier || tier === 'free' || sub.items?.data?.length !== 1 || (item.quantity ?? 1) !== 1) {
    return { ...base, issue: 'unknown_price' };
  }
  if (!period.start || !period.end || period.start >= period.end) return { ...base, issue: 'invalid_period' };
  if (!['active','trialing'].includes(sub.status)) return { ...base, issue: 'awaiting_payment' };
  const invoiceId = stripeId(sub.latest_invoice);
  if (!invoiceId) return { ...base, issue: 'missing_invoice' };
  let inv = sub.latest_invoice;
  if (typeof inv === 'string' || !inv?.lines?.data) {
    const result = await stripeRequest(env, 'GET', '/invoices/' + encodeURIComponent(invoiceId));
    if (!result.ok) throw new Error('Could not verify invoice');
    inv = result.data;
  }
  if (inv?.id !== invoiceId || stripeId(inv.customer) !== stripeId(sub.customer)
      || invoiceSubscriptionId(inv) !== sub.id || inv.status !== 'paid' || inv.amount_remaining !== 0
      || !['subscription_cycle','subscription_create','subscription_update'].includes(inv.billing_reason)) {
    return { ...base, issue: 'unconfirmed_invoice' };
  }
  const lines = (inv.lines?.data || []).filter((line: any) => {
    const detail = line.parent?.subscription_item_details;
    const lineSub = stripeId(detail?.subscription) || stripeId(line.subscription);
    const lineItem = stripeId(detail?.subscription_item) || stripeId(line.subscription_item);
    return (detail || line.type === 'subscription' || lineItem) && !detail?.proration && !line.proration
      && (!lineSub || lineSub === sub.id) && (!lineItem || lineItem === item.id)
      && line.period?.start === period.start && line.period?.end === period.end && (line.quantity ?? 1) === 1;
  });
  if (lines.length !== 1 || inv.lines?.has_more) return { ...base, issue: 'unverified_invoice_lines' };
  const invoicePrice = stripeId(lines[0].pricing?.price_details?.price) || stripeId(lines[0].price);
  const invoiceTier = invoicePrice && mapPriceToTier(invoicePrice, env);
  if (!invoicePrice || !invoiceTier || (invoicePrice !== price && !(invoiceTier === 'plus' && tier === 'pro' && base.upgrade_id))) {
    return { ...base, issue: 'invoice_price_mismatch' };
  }
  return { ...base, invoice: invoiceId, invoice_price: invoicePrice, invoice_tier: invoiceTier };
}


const stripeId = (value: any): string | null => typeof value === 'string' ? value : value?.id || null;
export type EventScope = { p_scope: string; p_live: boolean };

// Stripe price → tier. Returns null for a price we do not recognise: callers must NOT grant a paid
// tier for it (it used to default to Plus, so any stray recurring price bought Plus benefits).
// Legacy prices that are VERIFIED to carry Plus benefits (the pre-v2 Pro, $9.99 / 1,000 / 1 GB) are
// listed explicitly in STRIPE_LEGACY_PLUS_PRICE_IDS (comma-separated).
function mapPriceToTier(priceId: string, env: Env): 'free' | 'plus' | 'pro' | null {
  if (!priceId) return null;
  if (priceId === env.STRIPE_PRO_PRICE_ID) return 'pro';
  if (env.STRIPE_PRO_ANNUAL_PRICE_ID && priceId === env.STRIPE_PRO_ANNUAL_PRICE_ID) return 'pro';
  if (priceId === env.STRIPE_PLUS_PRICE_ID) return 'plus';
  const legacyPlus = (env.STRIPE_LEGACY_PLUS_PRICE_IDS || '').split(',').map(s => s.trim()).filter(Boolean);
  if (legacyPlus.includes(priceId)) return 'plus';
  return null;
}


export { stripeRequest, stripeTransient, subPeriod, isoFromUnix, unixFromIso, subScheduleId, stripeId, invoiceSubscriptionId, subscriptionEvidence, mapPriceToTier };
