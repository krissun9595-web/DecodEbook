-- Run in the STAGING Supabase SQL editor (project huswuszymdsourzmusgd).
-- Test user krissun9595@gmail.com canceled Pro (Stripe sub sub_1UNrinFqmNp5yslByaDadEph,
-- DELETE 200) but the app still shows Pro because the customer.subscription.deleted
-- webhook returned 500 and never flipped the row.

-- STEP 1 — AUDIT. Read the real stored state. Check:
--   • tier / status           (is it still pro/active?)
--   • stripe_subscription_id   (does it == 'sub_1UNrinFqmNp5yslByaDadEph'? if NOT, the
--                               webhook PATCH matched zero rows → that's the root cause)
select s.user_id, u.email, s.tier, s.status,
       s.stripe_subscription_id, s.stripe_customer_id,
       s.cancel_at_period_end, s.current_period_end, s.updated_at
from public.subscriptions s
join auth.users u on u.id = s.user_id
where u.email = 'krissun9595@gmail.com';

-- STEP 2 — FIX (run after reading STEP 1). Flip the stuck row to Free/canceled.
update public.subscriptions s
set tier = 'free',
    status = 'canceled',
    cancel_at_period_end = false,
    updated_at = now()
from auth.users u
where u.id = s.user_id
  and u.email = 'krissun9595@gmail.com';

-- STEP 3 — VERIFY.
select s.tier, s.status, s.updated_at
from public.subscriptions s
join auth.users u on u.id = s.user_id
where u.email = 'krissun9595@gmail.com';
