-- Credit audit for ONE user. Replace REPLACE_UID (3 places) with your user uuid, run in Supabase SQL editor.
-- Shows: the raw ledger rows (packs/bonus/subscription notes), raw usage rows, the subscription row,
-- and what get_user_credits returns right now. Lets us see WHY a +2500 / a note is missing or blank.

-- 1) Ledger notes + pack/bonus grants (this is what Credit History's "additions" come from).
select 'ledger' as src, created_at, type, delta, reason
  from public.credit_ledger
 where user_id = 'REPLACE_UID'
 order by created_at desc
 limit 100;

-- 2) Consumption rows.
select 'usage' as src, created_at, action, credits_cost, model, book_title
  from public.usage_logs
 where user_id = 'REPLACE_UID'
 order by created_at desc
 limit 100;

-- 3) The subscription row + current computed credits.
select tier, status, stripe_price_id, pack_credits_balance, pack_credits_purchased,
       current_period_start, current_period_end
  from public.subscriptions
 where user_id = 'REPLACE_UID';

select public.get_user_credits('REPLACE_UID');
