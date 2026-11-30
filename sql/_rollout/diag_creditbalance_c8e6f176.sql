-- Credit_Balance diagnostic for c8e6f176 (run on STAGING). Grounds the root cause.
-- user = c8e6f176-a0ef-40ac-8ebc-543e6b14fcc9

-- 1) Live computed balance the panel renders.
select public.get_user_credits('c8e6f176-a0ef-40ac-8ebc-543e6b14fcc9');

-- 2) Stored bonus balance (this is what the "+N bonus" tag shows).
select balance, updated_at from public.bonus_credits
where user_id = 'c8e6f176-a0ef-40ac-8ebc-543e6b14fcc9';

-- 3) How many times carry-over FIRED (each = a +95-style bonus grant). >1 ⇒ it re-fired across upgrades.
select count(*) as carryover_grants, sum(delta) as total_carried
from public.credit_ledger
where user_id = 'c8e6f176-a0ef-40ac-8ebc-543e6b14fcc9'
  and type = 'bonus' and reason = 'Free credits carried over';

-- 4) Did the CONSUME row get written this time (uuid fix)? Each upgrade-with-leftover should have ONE.
select created_at, credits_cost, usage_id from public.usage_logs
where user_id = 'c8e6f176-a0ef-40ac-8ebc-543e6b14fcc9' and action = 'creditCarryover'
order by created_at desc;

-- 5) All subscription rows (multi-row check — newest wins in get_user_credits; older pack credits hide).
select created_at, tier, status, pack_credits_balance, pack_credits_purchased, stripe_subscription_id
from public.subscriptions
where user_id = 'c8e6f176-a0ef-40ac-8ebc-543e6b14fcc9' order by created_at desc;
