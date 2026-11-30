-- READ-ONLY verification: did retire_stale_byok.sql take effect in PRODUCTION?
-- Run in the PRODUCTION Supabase SQL editor. Modifies nothing.
--
-- retire_stale_byok.sql set: tier='byok' AND status IN ('active','trialing')  ->  'canceled'.
-- If row (1) returns 0, the retirement is done (or there was never anything to retire).

-- 1) How many stale BYOK subs still need retiring?  Expect 0 if it ran.
SELECT count(*) AS stale_byok_still_active
FROM public.subscriptions
WHERE tier = 'byok'
  AND status IN ('active', 'trialing');

-- 2) Full breakdown of every BYOK row so you can see what state they're in.
SELECT status, count(*) AS n
FROM public.subscriptions
WHERE tier = 'byok'
GROUP BY status
ORDER BY n DESC;

-- 3) Detail of any that are STILL active/trialing (should be empty after retirement).
SELECT id, user_id, status, stripe_customer_id, stripe_subscription_id, updated_at
FROM public.subscriptions
WHERE tier = 'byok'
  AND status IN ('active', 'trialing')
ORDER BY updated_at DESC;
