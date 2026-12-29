-- DecodEbook · Production 047b 提交后立即整份执行。单条只读查询，无需修改参数。
-- 全库检查扣减及历史基数。仅在恰有一条未绑定的有效 Plus 时展示其积分对照。
-- 旧用量沿用 041 和 047b 的起算规则。045 第 29 项另排除结转标记并限制结束时间。
-- 若切换后已换档或换期，需要按切换时的账期核对，不能据此修改余额。
with usage_check as (
  select count(*) filter (where l.wallet_version=1) as legacy_count,
    count(*) filter (where l.wallet_version=2) as new_count,
    count(*) filter (where l.wallet_version=1 and a.usage_log_id is not null) as legacy_allocated,
    count(*) filter (where l.wallet_version=2 and l.credits_cost>0 and l.user_id is not null
      and a.usage_log_id is null) as missing,
    count(*) filter (where a.uncovered>0) as uncovered,
    count(*) filter (where a.usage_log_id is not null and
      (a.user_id is distinct from l.user_id or a.usage_id is distinct from l.usage_id
       or a.cost is distinct from l.credits_cost
       or a.cost::bigint<>a.allowance_used::bigint+a.bonus_used+a.pack_used+a.uncovered)) as mismatch
  from public.usage_logs l left join public.credit_usage_allocations a on a.usage_log_id=l.id
), legacy as (
  select s.user_id, s.tier, s.status, s.stripe_subscription_id, s.current_period_start,
    s.basis_used, s.basis_subscription, s.basis_period_start, u.old_rows, u.usage_045,
    case when u.old_rows>0 then least(public.tier_monthly_credits(s.tier),u.old_cost) end as expected_basis
  from public.subscriptions s
  cross join lateral (
    select count(*) as old_rows, coalesce(sum(l.credits_cost),0) as old_cost,
      coalesce(sum(l.credits_cost) filter (where l.action is distinct from 'creditCarryover'
        and l.created_at<coalesce(s.current_period_end,now())),0) as usage_045
    from public.usage_logs l where l.user_id=s.user_id and l.wallet_version=1
      and l.created_at>=s.current_period_start
  ) u
  where s.tier in ('plus','pro')
), unbound_plus as (
  select * from legacy where tier='plus' and status in ('active','trialing')
    and nullif(btrim(stripe_subscription_id),'') is null
), account as materialized (
  select p.*, public.get_user_credits(p.user_id) as wallet
  from unbound_plus p where (select count(*) from unbound_plus)=1
)
select
  (select count(*) from pg_trigger where tgrelid='public.usage_logs'::regclass and not tgisinternal
     and tgfoid='public.deplete_wallet_on_usage()'::regprocedure and tgenabled in ('O','A')) as active_wallet_triggers,
  (select count(*) from public.subscriptions where basis_review) as review,
  (select count(*) from public.credit_reservations where expires_at>now()) as active_holds,
  u.*,
  (select count(*) from public.credit_reservations r join public.credit_usage_allocations a
     on a.usage_id=r.usage_id and a.user_id=r.user_id) as settled_holds,
  (select count(*) from legacy where basis_used is distinct from expected_basis
     or (old_rows>0 and (basis_period_start is distinct from current_period_start
        or basis_subscription is distinct from stripe_subscription_id))) as legacy_basis_mismatch,
  (select coalesce(sum(balance),0) from public.bonus_credits) as bonus_balance_all,
  (select coalesce(sum(pack_credits_balance),0) from public.subscriptions) as pack_balance_all,
  (select count(*) from unbound_plus) as unbound_active_plus,
  (select jsonb_build_object(
      'tier', wallet->>'tier', 'usage_045', usage_045,
      'expected_basis', expected_basis, 'basis_used', basis_used,
      'monthly_used', (wallet->>'credits_used')::integer,
      'monthly_allowance', public.tier_monthly_credits(wallet->>'tier')
    ) from account) as unbound_plus_wallet
from usage_check u;
