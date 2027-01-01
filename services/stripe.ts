import { getSession } from './supabase';
import { creditsForAction, gateCost, ULTRA_VIDEO_MODEL } from './pricing';

export interface UserTier {
  ultraVideoPreview?: string;
  tier: 'free' | 'plus' | 'pro';
  period_start: string;
  period_end: string | null;
  cancel_at_period_end: boolean;
  credits_used: number;
  credits_held?: number;    // Active holds are not settled charges. Omitted before 047b.
  pack_credits: number;      // remaining pack balance
  pack_purchased?: number;   // cumulative packs bought (progress-bar denominator)
  bonus_credits: number;
}

export const TIER_CREDITS: Record<string, number> = {
  free: 500, plus: 1000, pro: 5000,
};

// Displayed/pre-check credit cost per action for the DEFAULT models. The ACTUAL
// charge is model-aware and derived at call time in gemini.ts trackUsage() via
// pricing.creditsForAction(action, chosenModel) — an expensive model costs more.
// These reference values come from the same registry so the UI stays in sync.
const REF_TEXT = 'gemini-3-flash';
export const CREDIT_COSTS: Record<string, number> = {
  translate:            creditsForAction('translate', REF_TEXT),
  quickDefinition:      creditsForAction('quickDefinition', REF_TEXT),
  // Chat estimates are specific to a prompt. The Assistant gets them from /api/chat/quote.
  analyzeBookStructure: creditsForAction('analyzeBookStructure', REF_TEXT),
  extractConcepts:      creditsForAction('extractConcepts', REF_TEXT),
  extractChapterText:   creditsForAction('extractChapterText', REF_TEXT),
  podcastScript:        creditsForAction('podcastScript', REF_TEXT),
  tts:                  creditsForAction('tts', 'gemini-3.1-flash-tts', { chars: 1500 }),
  generateImage:        creditsForAction('generateImage', 'gemini-3-pro-image'),
  podcastAudio:         creditsForAction('podcastAudio', 'gemini-3.1-flash-tts', { chars: 10000 }),
  videoSeedanceFast:    creditsForAction('videoSeedanceFast', 'seedance'),
  videoSeedance:        creditsForAction('videoSeedance', 'dreamina-seedance-2-0-mini'),
  videoVeo:             creditsForAction('videoVeo', 'veo-3.1-fast'),
  videoUltra:           creditsForAction('videoUltra', ULTRA_VIDEO_MODEL),
};

export function getAvailableCredits(tier: UserTier): number {
  const monthly = TIER_CREDITS[tier.tier] ?? TIER_CREDITS.free;
  if (monthly === Infinity) return Infinity;
  // Backend (sql/018) caps credits_used at the monthly allowance and draws over-monthly
  // usage from bonus_credits then pack_credits, so both are true REMAINING balances here.
  // (Order doesn't affect this total — it's the sum of all three pools.)
  return Math.max(0, Math.max(0, monthly - tier.credits_used)
    + (tier.pack_credits || 0) + (tier.bonus_credits || 0) - (tier.credits_held ?? 0));
}

// Pre-check gate. Uses the calibrated GATE_COSTS (single source shared with the
// worker gate) so the client and server agree on "can you start this". The actual
// charge is metered separately at call time (creditsForAction on real units).
export function canAfford(tier: UserTier, action: string, _model?: string): boolean {
  return getAvailableCredits(tier) >= gateCost(action);
}

async function authHeaders(): Promise<Record<string, string>> {
  const session = await getSession();
  return session?.access_token
    ? { 'Authorization': `Bearer ${session.access_token}`, 'Content-Type': 'application/json' }
    : { 'Content-Type': 'application/json' };
}

export async function fetchUserTier(): Promise<UserTier> {
  const res = await fetch('/api/user/tier', { headers: await authHeaders(), cache: 'no-store' });
  if (!res.ok) throw new Error('Could not verify your credits.');
  const data = await res.json() as UserTier;
  if (!['free', 'plus', 'pro'].includes(data?.tier) ||
      ![data.credits_used, data.pack_credits, data.bonus_credits, data.credits_held ?? 0].every(n => Number.isSafeInteger(n) && n >= 0)) {
    throw new Error('Incomplete credit balance.');
  }
  return data;
}

// Reads the Worker's JSON response and returns the checkout URL, or throws an
// Error carrying the server-provided message. Callers surface that message so a
// failing Checkout (e.g. an expired/rotated STRIPE_SECRET_KEY) is never silent.
async function readCheckoutUrl(res: Response): Promise<string> {
  const data = await res.json().catch(() => ({})) as { url?: string; error?: string };
  if (!res.ok) {
    throw new Error(data.error || `Checkout failed (${res.status})`);
  }
  if (!data.url) {
    throw new Error('Stripe did not return a checkout URL');
  }
  return data.url;
}

export async function createCheckoutSession(priceId: string): Promise<string> {
  const headers = await authHeaders();
  const res = await fetch('/api/stripe/checkout', {
    method: 'POST',
    headers,
    body: JSON.stringify({ priceId }),
  });
  return readCheckoutUrl(res);
}

export async function createPackCheckout(priceId: string): Promise<string> {
  const headers = await authHeaders();
  const res = await fetch('/api/stripe/pack-checkout', {
    method: 'POST',
    headers,
    body: JSON.stringify({ priceId }),
  });
  return readCheckoutUrl(res);
}

// ── Manage_Plan (app-driven plan changes) ────────────────────────────────────
// Free → Plus/Pro still starts with createCheckoutSession. Everything else goes through the
// Worker's /api/billing/* endpoints, which decide what the change means:
//   Plus → Pro       fixed one-time top-up in Stripe Checkout (returns a checkout URL)
//   Pro → Plus       scheduled for the end of the period
//   Plus/Pro → Free  renewal stops at the end of the period
// The old instant, prorated in-place switch (/api/stripe/switch) is retired.

export type PlanTarget = 'free' | 'plus' | 'pro';

export interface PlanOrder {
  id: string;
  kind: 'upgrade_pro' | 'downgrade_plus' | 'cancel';
  status: 'pending' | 'paid' | 'applied' | 'scheduled' | 'canceled' | 'failed' | 'refunded' | 'refund_required' | 'reversed';
  target: PlanTarget;
  effective_at: string | null;
  amount_cents: number | null;
  refund_status?: string | null;
}

export interface BillingPlanState {
  tier: PlanTarget;
  subscription_status: string | null;
  period_end: string | null;
  has_billing_profile: boolean;
  has_subscription?: boolean; // Older Workers only indicate whether a customer exists.
  payment_overdue?: boolean;
  payment_attention: boolean;
  stop_renewal_pending: boolean;
  can_start_subscription: boolean;
  capabilities: {
    plan_changes: boolean;                       // period-end downgrade / cancel / undo available
    fixed_upgrade: boolean;                      // Plus → Pro top-up available
    upgrade_tax_mode: 'inclusive' | 'exclusive' | null;
    upgrade_blockers: string[];
  };
  // A period-end change that is registered but not yet in effect.
  pending: { kind: 'downgrade_plus' | 'cancel'; target: PlanTarget; effective_at: string | null; undoable: boolean } | null;
  // An upgrade order that is still being paid / applied.
  upgrade: PlanOrder | null;
}

export type PlanChangeResult =
  | { action: 'checkout'; url: string; order: PlanOrder }
  | { action: 'scheduled'; state: BillingPlanState }
  | { action: 'processing'; order: PlanOrder | null; state: BillingPlanState };

async function billingJson<T>(path: string, init: RequestInit, fallback: string): Promise<T> {
  const headers = await authHeaders();
  const res = await fetch(path, { ...init, headers });
  const data = await res.json().catch(() => ({})) as any;
  if (!res.ok) throw new Error(data?.error || `${fallback} (${res.status})`);
  return data as T;
}

// null = state unavailable (signed out / network / Worker without the endpoint). The dialog then
// offers nothing beyond what it can prove is safe.
export async function fetchPlanState(signal?: AbortSignal): Promise<BillingPlanState | null> {
  try {
    const state = await billingJson<BillingPlanState>('/api/billing/plan', { method: 'GET', cache: 'no-store', signal }, 'Plan lookup failed');
    if (!['free', 'plus', 'pro'].includes(state?.tier) || typeof state.capabilities?.plan_changes !== 'boolean'
        || typeof state.capabilities.fixed_upgrade !== 'boolean' || !Array.isArray(state.capabilities.upgrade_blockers)
        || typeof state.has_billing_profile !== 'boolean' || typeof state.payment_attention !== 'boolean'
        || (state.has_subscription !== undefined && typeof state.has_subscription !== 'boolean')
        || (state.payment_overdue !== undefined && typeof state.payment_overdue !== 'boolean')
        || (state.payment_overdue && !state.payment_attention)
        || (state.pending !== null && !['cancel', 'downgrade_plus'].includes(state.pending?.kind))) return null;
    return state;
  }
  catch { return null; }
}

export function reconcileSubscriptionCheckout(attempt: string): Promise<{status: string}> {
  return billingJson('/api/billing/checkout/reconcile', { method: 'POST', body: JSON.stringify({attempt}) }, 'Could not verify checkout.');
}

export function requestPlanChange(target: PlanTarget): Promise<PlanChangeResult> {
  return billingJson<PlanChangeResult>('/api/billing/plan-change', { method: 'POST', body: JSON.stringify({ target }) }, 'Plan change failed');
}

export function undoPlanChange(): Promise<{ ok: boolean; state: BillingPlanState }> {
  return billingJson('/api/billing/plan-change/undo', { method: 'POST' }, 'Undo failed');
}

// After returning from Checkout: ask the Worker to bring the order up to date with Stripe.
export function reconcilePlanOrder(orderId: string): Promise<{ order: PlanOrder | null; state: BillingPlanState }> {
  return billingJson('/api/billing/plan-change/reconcile', { method: 'POST', body: JSON.stringify({ orderId }) }, 'Status check failed');
}

export async function openCustomerPortal(): Promise<string> {
  const headers = await authHeaders();
  const request = new AbortController();
  const timeout = setTimeout(() => request.abort(), 15_000);
  try {
    const res = await fetch('/api/stripe/portal', { method: 'POST', headers, signal: request.signal });
    return await readCheckoutUrl(res);
  } finally { clearTimeout(timeout); }
}
