-- ============================================================================
-- 040: Grandfather existing OLD-Pro ($9.99) subscribers → Plus.
--
-- Before pricing-v2, the $9.99 price mapped to tier 'pro', so existing rows say
-- tier='pro'. In v2 that SAME price IS Plus (old Pro == new Plus: 1,000 credits /
-- 1 GB). Leaving them 'pro' wrongly grants NEW-Pro benefits (5,000 / 5 GB) for
-- $9.99, so repoint them to 'plus'. The Stripe webhook self-heals each row on its
-- next billing event, but this fixes them all immediately.
--
-- Rows with a NULL stripe_price_id (manual/test tier grants) are intentionally left
-- alone. Run the statement for THIS environment (the price IDs differ by mode).
-- ============================================================================

-- Preview who will change:
--   select user_id, tier, stripe_price_id from public.subscriptions
--    where tier = 'pro' and stripe_price_id = '<this-env Plus price>';

-- STAGING (test-mode Plus price = old test Pro):
-- update public.subscriptions set tier = 'plus', updated_at = now()
--  where tier = 'pro' and stripe_price_id = 'price_1TgRkHFqmNp5yslBaez0dGoc';

-- PROD (live-mode Plus price = old live Pro):
-- update public.subscriptions set tier = 'plus', updated_at = now()
--  where tier = 'pro' and stripe_price_id = 'price_1UMKhHC4Xp42vcb2L9Ja1erD';

