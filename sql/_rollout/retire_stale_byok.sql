-- Retire the obsolete BYOK subscription design in PRODUCTION.
-- Run in the PRODUCTION Supabase SQL editor after confirming the current
-- Stripe subscription for each affected user. This is intentionally explicit
-- and reversible: it changes only stale BYOK rows from active/trialing to
-- canceled; it does not delete history or touch Pro subscriptions.

BEGIN;

UPDATE public.subscriptions
SET
  status = 'canceled',
  cancel_at_period_end = false,
  updated_at = now()
WHERE tier = 'byok'
  AND status IN ('active', 'trialing');

-- Review the rows changed by the update before committing if desired:
-- SELECT id, user_id, tier, status, stripe_customer_id,
--        stripe_subscription_id, updated_at
-- FROM public.subscriptions
-- WHERE tier = 'byok'
-- ORDER BY updated_at DESC;

COMMIT;

-- Verify that no active BYOK subscriptions remain:
SELECT id, user_id, tier, status, stripe_customer_id,
       stripe_subscription_id, updated_at
FROM public.subscriptions
WHERE tier = 'byok'
  AND status IN ('active', 'trialing')
ORDER BY updated_at DESC;
