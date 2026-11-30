-- Backfill a stale pack_credits_purchased (0/NULL while a real balance exists — from pack buys that
-- predate migration 018 tracking "purchased", e.g. prod schema drift). Raises purchased to at least the
-- current balance so the panel's progress-bar denominator is correct. Safe + idempotent. Run on PROD
-- (and STAGING). Then the pack shows "used / total" correctly instead of "0".
update public.subscriptions
   set pack_credits_purchased = greatest(coalesce(pack_credits_purchased, 0), coalesce(pack_credits_balance, 0)),
       updated_at = now()
 where coalesce(pack_credits_purchased, 0) < coalesce(pack_credits_balance, 0);

-- Verify (should now show pack_purchased >= pack_credits):
select public.get_user_credits(id) from auth.users where email = 'tongtao.wang@gmail.com';
