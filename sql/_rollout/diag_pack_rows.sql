-- Is the pack genuinely 0, or hidden on a stale row (multi-row recurrence)? Run on the env you're viewing.
-- Change the email if you're logged in as a different account.

-- 1) ALL subscription rows for the account. If there's >1 row, 038's UNIQUE(user_id) failed → recurrence.
--    If the newest (active) row has pack 0 but an older row has pack>0, that's the hidden-pack bug.
select u.created_at, u.tier, u.status, u.pack_credits_balance, u.pack_credits_purchased, u.stripe_subscription_id
from public.subscriptions u
join auth.users au on au.id = u.user_id
where au.email = 'tongtao.wang@gmail.com'
order by u.created_at desc;

-- 2) Did this account EVER buy a pack (and were any refunded)?
select p.created_at, p.pack_type, p.credits, p.amount_cents, p.refunded
from public.credit_pack_purchases p
join auth.users au on au.id = p.user_id
where au.email = 'tongtao.wang@gmail.com'
order by p.created_at desc;

-- 3) Is the UNIQUE(user_id) constraint actually present (038)?
select conname from pg_constraint
where conrelid = 'public.subscriptions'::regclass and contype = 'u';

-- 4) What the panel reads (monthly used / bonus / pack).
select public.get_user_credits(id) from auth.users where email = 'tongtao.wang@gmail.com';
