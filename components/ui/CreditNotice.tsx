import React from 'react';
import { StatusMessage } from './StatusMessage';
import { openAccount, getCachedTier } from '../../services/credits';
import { getAvailableCredits } from '../../services/stripe';
import { gateCost } from '../../services/pricing';

// The one "can't afford this" HAZARD notice shown by every blocked action. It's
// balance-aware: a user with SOME credits (just not enough for this action) sees
// "Not enough credits" + what they have and what it needs — not a misleading
// "Out of credits". Free users are steered to upgrade; pro users to buy a pack.
export const CreditNotice: React.FC<{
  tier: 'free' | 'plus' | 'pro'; action?: string; className?: string;
  quote?: {available:number; maximum:number};
  video?: {render:number; prepare:boolean; available?:number};
}> = ({ tier, action, className, quote, video }) => {
  const cached = getCachedTier();
  const available = video?.available ?? quote?.available ?? (cached ? getAvailableCredits(cached) : 0);
  const hasSome = available > 0 && available !== Infinity;
  const needed = action ? gateCost(action) : 0;

  const detail = hasSome
    ? `You have ${available} credit${available === 1 ? '' : 's'}${needed ? `, this needs ${needed}` : ''}. `
    : '';
  // Non-breaking space binds "keep generating." so "generating." never orphans
  // onto its own line.
  const cta = tier === 'free'
    ? 'Upgrade your plan to keep generating.'
    : 'Buy a credit pack to keep generating.';
  const description = video
    ? `Rendering requires ${video.render} credits. ` +
      (video.prepare ? 'A new scene description also uses credits. ' : '') +
      (video.available === undefined ? '' : `You have ${video.available} available.`)
    : detail + cta;

  return (
    <StatusMessage
      variant="hazard"
      title={hasSome || (video && video.available === undefined) ? 'Not enough credits' : 'Out of credits'}
      sub={quote ? `This reply needs up to ${quote.maximum} credits. You have ${available} available. No credits used.` : description}
      action={{
        label: tier === 'free' ? 'Upgrade' : 'Buy Extra Credits',
        onClick: () => openAccount(tier === 'free' ? 'upgrade' : 'packs'),
      }}
      className={className}
    />
  );
};
