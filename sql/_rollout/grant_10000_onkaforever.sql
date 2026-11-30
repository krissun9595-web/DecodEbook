-- Grant 10,000 BONUS credits to onkaforever@gmail.com on PROD.
-- Bonus credits are permanent, work on ANY tier (free or pro), and are spent
-- after monthly credits and before pack credits. Writes the same two rows that
-- add_bonus_credits_reason() would (bonus_credits upsert + credit_ledger audit row),
-- so it's independent of whether that function migration reached prod.
--
-- Run in the PROD Supabase SQL Editor (project rtrpqgywnuemipuylmnz).
-- Safe to run once; re-running ADDS another 10,000 (it's additive).

do $$
declare
  v_uid uuid;
begin
  select id into v_uid
    from auth.users
   where lower(email) = lower('onkaforever@gmail.com');

  if v_uid is null then
    raise exception 'No auth user with email onkaforever@gmail.com — check the address/casing first';
  end if;

  insert into public.bonus_credits (user_id, balance, updated_at)
  values (v_uid, 10000, now())
  on conflict (user_id) do update
    set balance = bonus_credits.balance + 10000, updated_at = now();

  insert into public.credit_ledger (user_id, delta, type, reason)
  values (v_uid, 10000, 'bonus', 'Manual grant');

  raise notice 'Granted 10000 bonus credits to onkaforever@gmail.com (%)', v_uid;
end $$;

-- Verify the new bonus balance:
select u.email, coalesce(b.balance, 0) as bonus_balance
from auth.users u
left join public.bonus_credits b on b.user_id = u.id
where lower(u.email) = lower('onkaforever@gmail.com');
