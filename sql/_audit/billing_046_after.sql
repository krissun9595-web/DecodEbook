-- 模板仅含合成 UUID。对照单个账号时，请在临时副本填入已获授权的测试 UUID，勿提交填好的副本。
-- DecodEbook · 046 执行后的只读验收。没有发起收款或调整余额的操作。
-- Staging 初次安装的预期是 6 个 true、4 个 0。另返回测试账号汇总与用量表大小。
-- 余额基准为 26,349，订阅流水 14 条。如有其他业务活动，先核实变化来源。
-- 未匹配到指定测试账号时 staging_account 显示 null，不会查询其他用户的余额。
with target as (
  select '00000000-0000-4000-8000-000000000045'::uuid as user_id
), account as materialized (
  select s.user_id, s.cancel_at_period_end, public.get_user_credits(s.user_id) as wallet,
         public.get_available_with_holds(s.user_id) as available
    from public.subscriptions s join target t using (user_id)
)
select
  (select relrowsecurity from pg_class where oid='public.billing_events'::regclass) as rls_enabled,
  not exists(select 1 from (values ('authenticated'),('anon')) roles(r)
        where has_table_privilege(roles.r, 'public.billing_events','SELECT,INSERT,UPDATE,DELETE')) as events_private,
  not exists(select 1 from pg_proc where pronamespace='public'::regnamespace and proname like 'billing\_%'
        and (has_function_privilege('authenticated',oid,'execute') or has_function_privilege('anon',oid,'execute'))) as rpc_private,
  exists(select 1 from pg_index where indexrelid=to_regclass('public.credit_ledger_unique_action')
         and indisvalid and indisunique) as action_unique,
  exists(select 1 from pg_trigger where tgrelid='public.user_notifications'::regclass
         and tgname='billing_preserve_inbox_flags' and tgenabled in ('O','A')) as inbox_protected,
  has_function_privilege('service_role','public.billing_save_schedule(uuid,text,boolean)','execute') as service_ready,
  count(*) filter(where state='review') as review,
  count(*) filter(where state='retry') as needs_retry,
  count(*) filter(where state='processing' and lease_until<now()) as expired_lease,
  count(*) filter(where livemode) as live_events,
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
    ) from account a) as staging_account,
  pg_size_pretty(pg_relation_size('public.usage_logs'::regclass)) as usage_table_size
from public.billing_events;
