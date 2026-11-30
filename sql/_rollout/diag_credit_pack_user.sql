-- Diagnose why credit-pack checkout is rejected for this account.
-- Run in the PRODUCTION Supabase SQL editor.
-- Read-only: this script does not modify any data.

-- Target account: 769e154a-d892-4bf6-b199-882896297c5b

-- 1) Show every subscription row, including stale/duplicate/incomplete rows.
SELECT
  id,
  user_id,
  tier,
  status,
  stripe_customer_id,
  stripe_subscription_id,
  stripe_price_id,
  current_period_start,
  current_period_end,
  cancel_at_period_end,
  created_at,
  updated_at
FROM public.subscriptions
WHERE user_id = '769e154a-d892-4bf6-b199-882896297c5b'
ORDER BY created_at DESC;

-- 2) Show the exact tier/credit object returned by get_user_credits(),
--    which is what /api/user/tier exposes to the frontend.
SELECT public.get_user_credits(
  '769e154a-d892-4bf6-b199-882896297c5b'::uuid
) AS worker_tier_result;

-- 3) Show only rows eligible under the current pack-checkout query.
--    The checkout route currently requires status = 'active' and takes LIMIT 1.
SELECT
  id,
  tier,
  status,
  stripe_customer_id,
  created_at,
  updated_at
FROM public.subscriptions
WHERE user_id = '769e154a-d892-4bf6-b199-882896297c5b'
  AND status = 'active'
ORDER BY created_at DESC;

-- Interpretation:
-- • get_user_credits() returns tier='pro', but step 3 is empty:
--   checkout rejects the account because the subscription is trialing/past_due/etc.
-- • Multiple active rows exist:
--   checkout may select an arbitrary row because the Worker query has no ORDER BY.
-- • get_user_credits() errors or returns no usable object:
--   production RPC/schema/configuration is the problem; the frontend currently
--   silently falls back to displaying the account as free.
-- • Both results show tier='free':
--   production data does not currently contain an eligible Pro subscription.
