-- Refund the failed/RAI-blocked veo over-charges (run on PROD). Grants the total back as a labeled
-- bonus (shows in Credit History) and leaves the usage rows for an honest trail. All of today's Elon
-- veo attempts failed (no video), so refunding the full videoVeo sum is correct here.
do $$
declare v_user uuid; v_total int;
begin
  select id into v_user from auth.users where email = 'tongtao.wang@gmail.com';
  select coalesce(sum(credits_cost),0) into v_total
    from public.usage_logs
    where user_id = v_user and action = 'videoVeo' and created_at > now() - interval '12 hours';
  if v_total > 0 then
    perform public.add_bonus_credits_reason(v_user, v_total, 'Refund: failed video generations');
    raise notice 'Refunded % credits to %', v_total, v_user;
  else
    raise notice 'No videoVeo charges found to refund';
  end if;
end $$;
