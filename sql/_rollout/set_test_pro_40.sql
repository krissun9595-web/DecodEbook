-- Make the test account PRO (active) with exactly 40 available credits.
--   sunice_0219@foxmail.com  ·  a43a7667-bef3-4db3-a1e9-8a558332c977
-- Run in the Supabase SQL editor of the project this account lives in (staging).
-- NOTE: wipes this user's usage_logs + subscriptions rows — intended for a test account.

do $$
declare
  v_uid    uuid := 'a43a7667-bef3-4db3-a1e9-8a558332c977';
  v_tier   text;
  v_monthly int;
begin
  -- 1) make the account PRO via an active subscription (latest active row wins in get_user_credits)
  delete from public.subscriptions where user_id = v_uid;
  insert into public.subscriptions
    (user_id, tier, status, current_period_start, current_period_end, cancel_at_period_end,
     pack_credits_balance, pack_credits_purchased)
  values
    (v_uid, 'pro', 'active', now() - interval '1 hour', now() + interval '30 days', false, 0, 0);

  -- 2) tier/monthly now reflect pro (1000)
  select coalesce((public.get_user_credits(v_uid))->>'tier', 'free') into v_tier;
  v_monthly := coalesce(public.tier_monthly_credits(v_tier), 100);

  -- 3) reset the other ledgers
  delete from public.usage_logs where user_id = v_uid;                 -- credits_used → 0
  update public.bonus_credits set balance = 0 where user_id = v_uid;   -- bonus → 0
  if to_regclass('public.credit_reservations') is not null then
    delete from public.credit_reservations where user_id = v_uid;      -- clear stale holds
  end if;

  -- 4) consume (monthly − 40) so exactly 40 remain
  if v_monthly > 40 then
    insert into public.usage_logs (user_id, action, credits_cost, cost_cents, model, created_at)
      values (v_uid, 'test_adjustment', v_monthly - 40, 0, 'test', now());
  end if;

  raise notice 'tier=%  monthly=%  → PRO, 40 available', v_tier, v_monthly;
end $$;

-- verify: tier='pro', credits_used = 960 → available = 1000 − 960 + 0 + 0 = 40
select public.get_user_credits('a43a7667-bef3-4db3-a1e9-8a558332c977') as after;
