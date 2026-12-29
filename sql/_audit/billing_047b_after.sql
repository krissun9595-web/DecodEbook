-- 模板仅含合成 UUID。对照单个账号时，请在临时副本填入已获授权的测试 UUID，勿提交填好的副本。
-- DecodEbook · 047b 安装后只读检查。旧消费不应生成新的扣款记录。
-- active_wallet_triggers 应为 1，分配异常、缺失和多余应为 0。review 与 holds 需结合切换前结果核对。
-- 末列为 046 验收时同一个 Staging 测试账号的对照，默认不展示用户编号。
with target as (
  select '00000000-0000-4000-8000-000000000045'::uuid as user_id
), account as materialized (
  select s.user_id, s.cancel_at_period_end, public.get_user_credits(s.user_id) as wallet,
         public.get_available_with_holds(s.user_id) as available
    from public.subscriptions s join target t using (user_id)
)
select
  (select count(*) from pg_trigger where tgrelid='public.usage_logs'::regclass and not tgisinternal
    and tgfoid='public.deplete_wallet_on_usage()'::regprocedure and tgenabled in ('O','A')) as active_wallet_triggers,
  (select count(*) from public.subscriptions where basis_review) as review,
  (select count(*) from public.credit_reservations where expires_at>now()) as active_holds,
  count(*) filter(where l.wallet_version=1) as legacy_count,
  count(*) filter(where l.wallet_version=2) as new_count,
  count(*) filter(where l.wallet_version=1 and a.usage_log_id is not null) as legacy_allocated,
  count(*) filter(where l.wallet_version=2 and l.credits_cost>0 and l.user_id is not null and a.usage_log_id is null) as missing,
  count(*) filter(where a.uncovered>0) as uncovered,
  count(*) filter(where a.usage_log_id is not null and
    (a.user_id is distinct from l.user_id or a.usage_id is distinct from l.usage_id or a.cost is distinct from l.credits_cost
     or a.cost<>a.allowance_used+a.bonus_used+a.pack_used+a.uncovered)) as mismatch,
  (select count(*) from public.credit_reservations r join public.credit_usage_allocations c using(usage_id)
    where r.user_id=c.user_id) as settled_holds,
  (select jsonb_build_object(
      'tier',a.wallet->>'tier',
      'stop_at_period_end',a.cancel_at_period_end,
      'monthly_allowance',public.tier_monthly_credits(a.wallet->>'tier'),
      'monthly_used',(a.wallet->>'credits_used')::integer,
      'pack_balance',(a.wallet->>'pack_credits')::integer,
      'pack_purchased',(a.wallet->>'pack_purchased')::integer,
      'bonus',(a.wallet->>'bonus_credits')::integer,
      'active_holds',(select count(*) from public.credit_reservations r where r.user_id=a.user_id and r.expires_at>now()),
      'available',a.available,
      'subscription_receipts',(select count(*) from public.credit_ledger l where l.user_id=a.user_id and l.type='subscription')
    ) from account a) as staging_account
from public.usage_logs l left join public.credit_usage_allocations a on a.usage_log_id=l.id;
