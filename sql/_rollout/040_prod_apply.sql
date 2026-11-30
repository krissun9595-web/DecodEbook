-- 040 PROD apply: grandfather old live-$9.99 'pro' rows → 'plus'.
-- (Requires 039_pricing_tiers_v2 already run — the tier check must allow 'plus'.)

-- Preview (run first; these are the rows that will change):
select user_id, tier, stripe_price_id, status
  from public.subscriptions
 where tier = 'pro' and stripe_price_id = 'price_1UMKhHC4Xp42vcb2L9Ja1erD';

-- Apply:
update public.subscriptions
   set tier = 'plus', updated_at = now()
 where tier = 'pro' and stripe_price_id = 'price_1UMKhHC4Xp42vcb2L9Ja1erD';
