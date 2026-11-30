import { getSession } from './supabase';
import { creditsForAction, gateCost } from './pricing';

export interface UserTier {
  tier: 'free' | 'plus' | 'pro';
  period_start: string;
  period_end: string | null;
  cancel_at_period_end: boolean;
  credits_used: number;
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
  chat:                 creditsForAction('chat', REF_TEXT),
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
};

export function getAvailableCredits(tier: UserTier): number {
  const monthly = TIER_CREDITS[tier.tier] ?? TIER_CREDITS.free;
  if (monthly === Infinity) return Infinity;
  // Backend (sql/018) caps credits_used at the monthly allowance and draws over-monthly
  // usage from bonus_credits then pack_credits, so both are true REMAINING balances here.
  // (Order doesn't affect this total — it's the sum of all three pools.)
  return Math.max(0, monthly - tier.credits_used) + (tier.pack_credits || 0) + (tier.bonus_credits || 0);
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
  try {
    const headers = await authHeaders();
    const res = await fetch('/api/user/tier', { headers });
    if (!res.ok) return { tier: 'free', period_start: '', period_end: null, cancel_at_period_end: false, credits_used: 0, pack_credits: 0, pack_purchased: 0, bonus_credits: 0 };
    return await res.json() as UserTier;
  } catch {
    return { tier: 'free', period_start: '', period_end: null, cancel_at_period_end: false, credits_used: 0, pack_credits: 0, pack_purchased: 0, bonus_credits: 0 };
  }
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

// Switch an existing subscription to a new price IN PLACE (Plus↔Pro) — no new Checkout, no stacking.
// The change is applied on Stripe + synced to our DB via webhook; the caller refetches/reloads after.
export async function switchSubscription(priceId: string): Promise<void> {
  const headers = await authHeaders();
  const res = await fetch('/api/stripe/switch', {
    method: 'POST',
    headers,
    body: JSON.stringify({ priceId }),
  });
  const data = await res.json().catch(() => ({})) as { ok?: boolean; error?: string };
  if (!res.ok || !data.ok) throw new Error(data.error || `Plan switch failed (${res.status})`);
}

export async function openCustomerPortal(): Promise<string> {
  const headers = await authHeaders();
  const res = await fetch('/api/stripe/portal', {
    method: 'POST',
    headers,
  });
  return readCheckoutUrl(res);
}
