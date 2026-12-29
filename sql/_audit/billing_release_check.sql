-- DecodEbook · 050 完成后运行。只读，检查整个项目，不返回个人或订单资料。
-- 默认检查 Staging。正式库在副本中将下方 expect_live 的值从 false 改为 true。
-- 运行后核对第 05 行的环境名称。此开关只决定检查方向，不连接或切换数据库。
-- block 期望为 0。review > 0 时按原单核对，不批量重投或自动补发。
-- level=info 仅供统计。review_events 是历史累计，包含可能已经复核完的事件。
with target as (
  select false as expect_live
), private_tables(name) as (
  values ('billing_events'), ('credit_usage_allocations'), ('plan_change_orders'),
         ('subscription_checkouts'), ('payment_reversals')
), rpc(name) as (
  values ('billing_claim_event(text,boolean,text,text,text,text,text)'),
    ('billing_finish_event(text,boolean,text,uuid,text,text)'),
    ('billing_save_schedule(uuid,text,boolean)'),
    ('billing_sync_subscription(uuid,text,text,bigint,jsonb)'),
    ('billing_apply_upgrade(uuid,text,text,text)'),
    ('billing_claim_checkout(uuid,text,text)'),
    ('billing_activate_checkout(uuid,uuid,text,text,text,jsonb)'),
    ('billing_release_reservation(uuid,uuid)'),
    ('billing_fulfill_pack(text,boolean,uuid,text,text,text,integer,integer,text)'),
    ('billing_reverse_pack(text,boolean,text,integer,text)'),
    ('billing_track_reversal(text,boolean,text,text,jsonb)'),
    ('billing_save_upgrade_refund(text,boolean,uuid,text,text,text,integer,text)'),
    ('get_user_credits(uuid)'), ('reserve_credits(uuid,uuid,integer)'),
    ('get_available_with_holds(uuid)')
), findings(level,metric,n) as (
  select 'block','01 private_table_or_rls_missing',count(*) from private_tables t
    left join pg_class c on c.oid=to_regclass('public.'||t.name)
    where c.oid is null or not c.relrowsecurity
      or has_table_privilege('anon',c.oid,'select,insert,update,delete')
      or has_table_privilege('authenticated',c.oid,'select,insert,update,delete')
  union all select 'block','02 client_billing_rpc_access',count(*) from pg_proc
    where pronamespace='public'::regnamespace and (proname like 'billing\_%' or
        proname in ('get_user_credits','get_available_with_holds','reserve_credits','carry_over_free_credits'))
      and (has_function_privilege('anon',oid,'execute') or has_function_privilege('authenticated',oid,'execute'))
  union all select 'block','03 missing_worker_rpc',count(*) from rpc
    where not coalesce(has_function_privilege('service_role',to_regprocedure('public.'||name),'execute'),false)
  union all select 'block','04 service_has_manual_review_access',count(*) from pg_proc
    where pronamespace='public'::regnamespace and proname like 'billing\_review\_%'
      and has_function_privilege('service_role',oid,'execute')
  union all select 'block',case when t.expect_live then '05 test_in_production' else '05 live_in_staging' end,
    (select count(*) from public.billing_events e where e.livemode<>t.expect_live)
    + (select count(*) from public.payment_reversals r where r.livemode<>t.expect_live)
    from target t
  union all select 'block','06 duplicate_active_checkout',count(*) from (
    select user_id from public.subscription_checkouts where status in ('creating','open','processing','review')
    group by user_id having count(*)>1) d
  union all select 'block','07 duplicate_ledger_action',count(*) from (
    select user_id,billing_key from public.credit_ledger where billing_key is not null
    group by user_id,billing_key having count(*)>1) d
  union all select 'block','08 allocation_or_cost_mismatch',count(*) from public.usage_logs l
    left join public.credit_usage_allocations a on a.usage_log_id=l.id
    where (l.wallet_version=2 and l.credits_cost>0 and l.user_id is not null and
       (a.usage_log_id is null or a.user_id<>l.user_id or a.usage_id is distinct from l.usage_id
         or a.cost<>l.credits_cost or a.uncovered<>0 or a.cost<>a.allowance_used+a.pack_used+a.bonus_used))
      or (l.wallet_version=1 and a.usage_log_id is not null)
  union all select 'block','09 reversal_debit_without_matching_pack',count(*) from public.payment_reversals r
    where r.entitlement='debited' and (r.debited_credits<=0 or r.source<>'credit_pack' or r.funds_status<>'succeeded'
      or r.succeeded_cents is distinct from r.charge_cents or r.resolved_at is null or
      (r.user_id is not null and not exists(select 1 from public.credit_pack_purchases p
        where p.user_id=r.user_id and p.stripe_payment_intent=r.payment_intent and p.refunded
          and p.credits>=r.debited_credits)))
  union all select 'block','10 invalid_active_wallet_trigger_count',abs(1-count(*)) from pg_trigger
    where tgrelid='public.usage_logs'::regclass and tgfoid='public.deplete_wallet_on_usage()'::regprocedure
      and tgenabled in ('O','A') and not tgisinternal
  union all select 'block','11 wallet_out_of_range',count(*) from public.subscriptions
    where pack_credits_balance<0 or pack_credits_balance>pack_credits_purchased
  union all select 'review','12 expired_or_retrying_events',count(*) from public.billing_events
    where state='retry' or (state='processing' and lease_until<=now())
  union all select 'review','13 unresolved_checkout',count(*) from public.subscription_checkouts
    where status='review' or (status in ('creating','open','processing') and expires_at<now())
  union all select 'review','14 unresolved_upgrade',count(*) from public.plan_change_orders
    where status in ('paid','refund_required')
  union all select 'review','15 unresolved_reversals',count(*) from public.payment_reversals
    where resolved_at is null
  union all select 'review','16 renewal_stop_not_confirmed',count(*) from public.subscriptions
    where stop_renewal_requested_at is not null and not cancel_at_period_end
  union all select 'review','17 sync_or_coverage_issue',count(*) from public.subscriptions
    where billing_issue is not null or (status in ('active','trialing') and paid_through<=now())
  union all select 'review','18 historical_basis_review',count(*) from public.subscriptions where basis_review
  union all select 'review','19 release_not_confirmed',count(*) from public.plan_change_orders
    where release_status in ('pending','retry') or (kind in ('cancel','downgrade_plus') and status='pending' and created_at<now()-interval '2 minutes')
  union all select 'review','20 legacy_paid_binding_without_evidence',count(*) from public.subscriptions
    where status in ('active','trialing') and tier in ('plus','pro') and stripe_subscription_id is not null
      and (paid_invoice_id is null or paid_through is null)
  union all select 'review','21 conflicting_payment_refs',count(*) from (
    select intent from (
      select payment_intent_id as intent from public.plan_change_orders
      union all select stripe_payment_intent from public.credit_pack_purchases) p
    where intent is not null group by intent having count(*)>1) d
  union all select 'info','22 review_events',count(*) from public.billing_events where state='review'
  union all select 'info','23 processed_events',count(*) from public.billing_events where state='processed'
)
select level,metric,n from findings order by metric;
