-- DecodEbook · 仅限 049 已通过，积分切换前只读汇总。请勿用差额补发或扣款。
-- 存在重复键、触发器个数不对或表中已有分配记录时先停下，确认实际版本。
-- 未结预留可以保留。有历史异常的账号要保留切换前余额并逐项核实。
with legacy as (
  select s.user_id,s.tier,s.status,s.stripe_subscription_id,s.current_period_start,s.current_period_end,
    s.pack_credits_balance,s.pack_credits_purchased,s.paid_through,s.paid_invoice_id,s.billing_issue,
    coalesce((select sum(l.credits_cost) from public.usage_logs l
      where l.user_id=s.user_id and l.created_at>=s.current_period_start),0) as used_in_period,
    exists(select 1 from public.plan_change_orders o where o.user_id=s.user_id
      and o.period_start=s.current_period_start and o.kind='upgrade_pro' and o.status in ('applied','reversed')) as upgraded
  from public.subscriptions s
), checks as (
  select count(*) filter(where tier in ('plus','pro')) as paid_rows,
    count(*) filter(where tier in ('plus','pro') and status in ('active','trialing')
      and nullif(btrim(stripe_subscription_id),'') is null) as unbound_active_paid_rows,
    count(*) filter(where tier in ('plus','pro') and status in ('active','trialing')
      and (paid_invoice_id is null or paid_through is null)) as missing_paid_proof,
    count(*) filter(where tier='pro' and upgraded and used_in_period>1000) as review_legacy_upgrades,
    count(*) filter(where tier in ('plus','pro') and status not in ('active','trialing') and used_in_period>0) as review_delinquent,
    count(*) filter(where tier in ('plus','pro') and (current_period_start is null or current_period_end is null
      or current_period_start>=current_period_end)) as inspect_period,
    count(*) filter(where status in ('active','trialing') and paid_through is not null and paid_through<=now()) as expired_paid_proofs,
    count(*) filter(where pack_credits_balance<0 or pack_credits_purchased<pack_credits_balance) as inspect_wallet,
    count(*) filter(where billing_issue is not null) as open_billing_issues from legacy
)
select
  to_regprocedure('public.billing_activate_checkout(uuid,uuid,text,text,text,jsonb)') is not null as has_049,
  (select count(*) from pg_trigger where tgrelid='public.usage_logs'::regclass and not tgisinternal
    and tgfoid='public.deplete_wallet_on_usage()'::regprocedure and tgenabled in ('O','A')) as active_wallet_triggers,
  (select string_agg(tgname,', ' order by tgname) from pg_trigger where tgrelid='public.usage_logs'::regclass
    and not tgisinternal and tgenabled in ('O','A')) as usage_triggers,
  exists(select 1 from pg_index i join pg_attribute a on a.attrelid=i.indrelid and a.attnum=i.indkey[0]
    where i.indrelid='public.usage_logs'::regclass and a.attname='usage_id' and i.indisvalid
      and i.indisunique and i.indnkeyatts=1 and i.indpred is null) as unique_usage_id,
  (select count(*) from public.credit_usage_allocations) as existing_allocations,
  (select count(*) from public.credit_reservations where expires_at>now()) as active_holds,
  (select count(*) from public.usage_logs where credits_cost<0) as negative_usage,
  (select count(*) from public.profiles where first_seen_at is null) as missing_start,
  (select count(*) from public.bonus_credits where balance<0) as negative_bonus,
  checks.* from checks;
