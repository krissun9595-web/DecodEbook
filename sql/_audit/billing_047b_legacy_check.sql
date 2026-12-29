-- DecodEbook · 047b 切换后的只读补核。未保存切换前结果时使用，无写入，不返回账户信息。
-- 仅将 wallet_version=1 的原始行计入旧用量。以当前订阅和旧行复算 047b 应保留的基数。
-- 当前订阅或账期若已变化，需结合原账单解释。此处不能复原切换前一刻的预留或账户快照。
-- 触发器、唯一键及既有消费是否重扣，还需结合 billing_047b_after.sql 与 047b 安装结果。
with legacy as (
  select s.user_id, s.tier, s.status, s.current_period_start, s.current_period_end,
         s.stripe_subscription_id, s.basis_period_start, s.basis_subscription,
         s.basis_used, s.basis_review, old_log.n, old_log.used,
         exists(select 1 from public.plan_change_orders o where o.user_id=s.user_id
           and o.period_start=s.current_period_start and o.kind='upgrade_pro'
           and o.status in ('applied','reversed')) as upgraded
    from public.subscriptions s
    cross join lateral (
      select count(*) as n, coalesce(sum(l.credits_cost),0) as used
      from public.usage_logs l where l.user_id=s.user_id and l.wallet_version=1
        and l.created_at>=s.current_period_start
    ) old_log
   where s.tier in ('plus','pro')
)
select
  (select string_agg(tgname,', ' order by tgname) from pg_trigger where tgrelid='public.usage_logs'::regclass
     and not tgisinternal and tgenabled in ('O','A')) as usage_triggers,
  exists(select 1 from pg_index i join pg_attribute a on a.attrelid=i.indrelid and a.attnum=i.indkey[0]
    where i.indrelid='public.usage_logs'::regclass and a.attname='usage_id' and i.indisvalid
      and i.indisunique and i.indnkeyatts=1 and i.indpred is null) as unique_usage_id,
  (select count(*) from public.usage_logs where credits_cost<0) as negative_usage,
  (select count(*) from public.profiles where first_seen_at is null) as missing_start,
  (select count(*) from public.bonus_credits where balance<0) as negative_bonus,
  (select count(*) from public.subscriptions
    where pack_credits_balance<0 or pack_credits_purchased<pack_credits_balance) as inspect_wallet,
  (select count(*) from public.subscriptions where billing_issue is not null) as open_billing_issues,
  (select count(*) from public.subscriptions where status in ('active','trialing')
    and paid_through<=now()) as expired_paid_proofs,
  count(*) as paid_rows,
  count(*) filter (where current_period_start is null or current_period_end is null
    or current_period_start>=current_period_end) as inspect_period,
  count(*) filter (where tier='pro' and upgraded and used>1000) as review_legacy_upgrades,
  count(*) filter (where status not in ('active','trialing') and used>0) as review_delinquent,
  count(*) filter (where n>0) as paid_with_legacy_usage,
  count(*) filter (where n>0 and
    (basis_period_start is distinct from current_period_start
     or basis_subscription is distinct from stripe_subscription_id
     or basis_used is distinct from least(public.tier_monthly_credits(tier),used))) as legacy_basis_mismatch,
  count(*) filter (where n=0 and basis_period_start=current_period_start
    and basis_subscription is not distinct from stripe_subscription_id
    and coalesce(basis_used,0)<>0) as unexpected_basis,
  count(*) filter (where basis_review) as manual_review
from legacy;
