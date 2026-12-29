// Single source of truth for plan + credit-pack list prices (USD cents).
// Dependency-free on purpose: imported by the client UI (Manage_Plan, Credit_Packs),
// by the Worker (pack credit grants), and checked against the static Docs page
// public/docs/credit-packs.html by scripts/check-credit-pack-docs.mjs.
//
// These are DISPLAY/list prices. What a customer actually pays is whatever the Stripe Price
// behind the configured price ID charges — keep the two in sync when a price changes.

export type PlanId = 'free' | 'plus' | 'pro';
export type PaidPlanId = 'plus' | 'pro';

export interface PlanInfo {
  id: PlanId;
  name: string;
  priceCents: number;          // per month (0 for Free)
  credits: number;             // monthly allowance (Free: one-time)
  creditsOneTime: boolean;
  storage: string;
  features: string[];          // full plan benefits listed in /docs/compare-plans
}

export const PLAN_CATALOG: Record<PlanId, PlanInfo> = {
  free: {
    id: 'free', name: 'Free', priceCents: 0, credits: 500, creditsOneTime: true, storage: '200 MB',
    features: ['500 one-time credits', '200 MB cloud storage', 'Exports with watermark', 'No credit card required'],
  },
  plus: {
    id: 'plus', name: 'Plus', priceCents: 999, credits: 1000, creditsOneTime: false, storage: '1 GB',
    features: ['1,000 credits/month', '1 GB cloud storage', 'Watermark-free exports'],
  },
  pro: {
    id: 'pro', name: 'Pro', priceCents: 2999, credits: 5000, creditsOneTime: false, storage: '5 GB',
    features: ['5,000 credits/month', '5 GB cloud storage', 'Watermark-free exports'],
  },
};

export const PLAN_ORDER: PlanId[] = ['free', 'plus', 'pro'];
export const planRank = (id: string): number => Math.max(0, PLAN_ORDER.indexOf(id as PlanId));

// Plus → Pro mid-period upgrade: a FIXED one-time top-up for the rest of the current period
// (never prorated). Whether tax is included in or added to this amount is a pending business
// decision — the Worker refuses to sell it until BILLING_UPGRADE_TAX_MODE is set explicitly.
export const UPGRADE_PLUS_TO_PRO_CENTS = 2000;

export interface CreditPack {
  type: 'S' | 'M' | 'L';
  credits: number;
  priceCents: number;
}

// Packs are TIER-GATED (Worker enforces): Plus subscribers buy Plus packs, Pro subscribers Pro packs.
export const CREDIT_PACKS: Record<PaidPlanId, CreditPack[]> = {
  plus: [
    { type: 'S', credits: 1000, priceCents: 999 },
    { type: 'M', credits: 2500, priceCents: 1999 },
    { type: 'L', credits: 4000, priceCents: 2999 },
  ],
  pro: [
    { type: 'S', credits: 5000, priceCents: 2999 },
    { type: 'M', credits: 12500, priceCents: 5999 },
    { type: 'L', credits: 20000, priceCents: 8999 },
  ],
};

export const formatUsd = (cents: number): string => `$${(cents / 100).toFixed(2)}`;

// USD per 1,000 credits, rounded to two decimals (e.g. $19.99 / 2,500 → $8.00).
export const pricePerThousand = (pack: CreditPack): string =>
  formatUsd(Math.round((pack.priceCents / pack.credits) * 1000));

export function packCredits(tier: PaidPlanId, type: string): number {
  return CREDIT_PACKS[tier].find(p => p.type === type)?.credits ?? 0;
}
