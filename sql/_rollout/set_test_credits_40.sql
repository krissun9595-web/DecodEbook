-- Set the test account to exactly 40 available credits.
--   sunice_0219@foxmail.com  ·  a43a7667-bef3-4db3-a1e9-8a558332c977
-- Run in the Supabase SQL editor of the project this account lives in (staging for the
-- changes we've been shipping). Deterministic: resets the ledgers, then "spends"
-- (monthly − 40) so exactly 40 remain, regardless of current tier/usage.
--
-- NOTE: this wipes this user's usage_logs (credit history) — intended for a test account.

do $$
declare
  v_uid    uuid := 'a43a7667-bef3-4db3-a1e9-8a558332c977';
  v_tier   text;
  v_monthly int;
begin
  select coalesce((public.get_user_credits(v_uid))->>'tier', 'free') into v_tier;
  v_monthly := coalesce(public.tier_monthly_credits(v_tier), 100);

  -- 1) reset all balances to a known baseline
  delete from public.usage_logs where user_id = v_uid;                       -- credits_used → 0
  update public.subscriptions set pack_credits_balance = 0 where user_id = v_uid;
  update public.bonus_credits  set balance = 0            where user_id = v_uid;
  if to_regclass('public.credit_reservations') is not null then
    delete from public.credit_reservations where user_id = v_uid;            -- clear stale holds
  end if;

  -- 2) consume (monthly − 40) so exactly 40 remain
  --    available = max(0, monthly − credits_used) + pack + bonus
  if v_monthly > 40 then
    insert into public.usage_logs (user_id, action, credits_cost, cost_cents, model, created_at)
      values (v_uid, 'test_adjustment', v_monthly - 40, 0, 'test', now());
  end if;

  raise notice 'tier=%  monthly=%  → set to 40 available', v_tier, v_monthly;
end $$;

-- verify: available = max(0, monthly − credits_used) + pack_credits + bonus_credits  (expect 40)
select public.get_user_credits('a43a7667-bef3-4db3-a1e9-8a558332c977') as after;
