-- Credit-renewal diagnostic for ONE user.
-- 1) Replace the email below with the account you're looking at (the test account if applicable).
-- 2) Run in the Supabase SQL editor.
-- 3) Paste the single JSON row back.
--
-- What to read in the result:
--   subscription.tier / status      → 'pro' + 'active' means the Pro allowance (1000) applies
--   subscription.current_period_start/end → the billing window; credits_used is summed from _start.
--     If _start is in SEPTEMBER and _end is in OCTOBER, "1000/1000 used" on Oct 1 is EXPECTED
--     (renews at _end). If _end is already in the PAST, the Stripe webhook didn't advance it = the bug.
--   usage_by_month                  → where the spend actually landed (confirms it's Sept, not Oct)
--   computed.credits_used           → what the UI bar shows (summed since period_start, capped)

with u as (
  select id, email, first_seen_at
  from public.profiles
  where email = 'tongtao.wang@gmail.com'   -- <<< CHANGE if this is a different test account
  limit 1
)
select json_build_object(
  'profile', (select json_build_object('id', id, 'email', email, 'first_seen_at', first_seen_at) from u),
  'subscription', (
    select json_build_object('tier', s.tier, 'status', s.status,
                             'current_period_start', s.current_period_start,
                             'current_period_end', s.current_period_end,
                             'cancel_at_period_end', s.cancel_at_period_end,
                             'pack_balance', s.pack_credits_balance,
                             'created_at', s.created_at, 'updated_at', s.updated_at)
    from public.subscriptions s where s.user_id = (select id from u)
    order by s.created_at desc limit 1
  ),
  'usage_by_month', (
    select json_agg(t order by t.month) from (
      select to_char(date_trunc('month', created_at), 'YYYY-MM') as month,
             count(*) as n, sum(credits_cost) as credits,
             min(created_at) as first, max(created_at) as last
      from public.usage_logs where user_id = (select id from u)
      group by 1
    ) t
  ),
  'now', now(),
  'computed', public.get_user_tier_and_usage((select id from u))
) as diag;
