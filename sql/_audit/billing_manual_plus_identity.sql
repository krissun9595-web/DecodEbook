-- Read-only identity lookup for the single active Plus row in Production.
-- Run only in the intended Supabase Production SQL Editor.
-- Returns the Auth user ID and email so the operator can verify the account.
select
  s.user_id,
  u.email,
  s.tier,
  s.status,
  s.stripe_customer_id,
  s.stripe_subscription_id,
  s.stripe_price_id,
  s.current_period_start,
  s.current_period_end,
  s.paid_invoice_id,
  s.paid_through
from public.subscriptions s
left join auth.users u on u.id = s.user_id
where s.tier = 'plus'
  and s.status = 'active';
