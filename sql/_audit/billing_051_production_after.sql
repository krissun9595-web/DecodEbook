-- DecodEbook · 仅供 Production · 051 确认提交后、开放流量前及首次自然用量后复核。
-- Supabase SQL Editor 整份运行。单条只读查询，不改参数。结果只有一行，不含账号、书名、问题及交易编号。
-- stop 或报错先停。review 逐项核对。in_flight 等待在途工作。ready_for_review 仍需核对快照和发布授权。
-- 116 仅用于识别 12 月 21 日已确认的手动 Plus 旧基数。真实新增用量另计，余额不应据此手动调整。
-- 050 正式环境的 23 项检查原样嵌入，按同一数据库快照汇总。第五项检查测试事件混入正式库。
with target as (
  select true as expect_live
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
), release_050 as (
  select coalesce(jsonb_object_agg(metric,n order by metric) filter (where level='block' and n<>0),'{}') as blocks,
    coalesce(jsonb_object_agg(metric,n order by metric) filter (where level='review' and n<>0),'{}') as reviews,
    jsonb_object_agg(metric,n order by metric) filter (where level='info') as history
  from findings
), wallet as (
  select
    (select count(*) from pg_trigger where tgrelid='public.usage_logs'::regclass
      and tgfoid=to_regprocedure('public.deplete_wallet_on_usage()')
      and not tgisinternal and tgenabled in ('O','A') and tgtype=5 and tgqual is null) as active_wallet_triggers,
    exists(select 1 from pg_index i join pg_attribute a on a.attrelid=i.indrelid and a.attname='usage_id'
      where i.indrelid='public.usage_logs'::regclass and i.indisunique and i.indisvalid and i.indisready
        and i.indimmediate and i.indpred is null and i.indnkeyatts=1 and i.indkey[0]=a.attnum) as usage_id_unique,
    exists(select 1 from pg_attrdef d join pg_attribute a on a.attrelid=d.adrelid and a.attnum=d.adnum
      where a.attrelid='public.usage_logs'::regclass and a.attname='wallet_version'
        and a.attnotnull and pg_get_expr(d.adbin,d.adrelid) in ('2','2::smallint')) as version_2_default,
    (select count(*) from public.credit_reservations where expires_at>now()) as active_holds,
    (select count(*) from public.credit_reservations h join public.usage_logs l using(usage_id)) as settled_holds,
    (select count(*) from public.usage_logs where wallet_version=1) as legacy_rows,
    (select count(*) from public.usage_logs where wallet_version=2 and credits_cost>0) as metered_rows,
    (select count(*) from public.usage_logs l full join public.credit_usage_allocations a on a.usage_log_id=l.id
      where l.credits_cost<0 or (l.wallet_version=2 and l.credits_cost>0 and l.user_id is not null and a.usage_log_id is null)
        or (a.usage_log_id is not null and (l.wallet_version is distinct from 2 or a.user_id is distinct from l.user_id
          or a.usage_id is distinct from l.usage_id or a.cost is distinct from l.credits_cost or a.uncovered<>0
          or a.cost::bigint<>a.allowance_used::bigint+a.bonus_used+a.pack_used))) as allocation_issues,
    (select count(*) from public.bonus_credits where balance<0 or balance is null) as invalid_bonus,
    (select coalesce(sum(balance),0) from public.bonus_credits) as bonus_balance,
    (select coalesce(sum(pack_credits_balance),0) from public.subscriptions) as pack_balance
), manual as (
  -- 专查已知手动 Plus 的历史基数。只读表，不调用任何业务 RPC，也不把全站 Bonus 算进该账户。
  select s.tier,s.status,s.current_period_start,s.current_period_end,s.basis_period_start,
    s.basis_used,s.basis_subscription,s.stripe_subscription_id,s.paid_through,s.stripe_price_id,
    (select least(1000,coalesce(sum(l.credits_cost),0)) from public.usage_logs l
       where l.user_id=s.user_id and l.wallet_version=1 and l.created_at>=s.current_period_start) as expected_basis,
    (select coalesce(sum(a.allowance_used),0) from public.credit_usage_allocations a
       where a.user_id=s.user_id and a.period_start=s.current_period_start and a.tier<>'free'
         and a.stripe_subscription_id is not distinct from s.stripe_subscription_id) as new_allowance_used
  from public.subscriptions s where s.tier in ('plus','pro') and s.status in ('active','trialing')
    and nullif(btrim(s.stripe_subscription_id),'') is null
), legacy as (
  select count(*) as unbound_paid,
    coalesce(count(*)=1 and bool_and(tier='plus' and status='active' and current_period_start is not null
      and current_period_end is null and stripe_subscription_id is null and stripe_price_id is null and paid_through is null
      and basis_period_start is not distinct from current_period_start and basis_subscription is null
      and expected_basis=116 and basis_used is not distinct from expected_basis),false) as known_plus_preserved,
    (select jsonb_build_object('basis_used',m.basis_used,'expected_basis',m.expected_basis,
       'new_allowance_used',m.new_allowance_used,'allowance',1000) from manual m
       where m.tier='plus' and (select count(*) from manual)=1) as manual_plus
  from manual
), in_flight as (
  select (select count(*) from public.billing_events where state='processing') as processing_events,
    (select count(*) from public.subscription_checkouts where status in ('creating','open','processing')) as pending_checkouts,
    (select count(*) from public.plan_change_orders where status='pending') as pending_orders
), expected(signature,body_digest) as (
  -- 对照仓库迁移里的函数体，忽略 CRLF。差异需复核，不能据此覆盖正式函数。
  values
    ('billing_base_used(uuid,text,timestamptz,text)',
     '48fe94b10e7f15f03722e09254dbbf0b15386ed6b7e218b034f5a2f5444fda6b'),
    ('get_user_credits(uuid)',
     'b5cc79fabdaaee166a7168661404864a638311bc33c99c6a667ff0b4ab6897c7'),
    ('reserve_credits(uuid,uuid,integer)',
     '9d42e67f7748f75ad1ab3acdf6bb3beaf4cd9d0bbb9aaef15dc91a1089361c90'),
    ('deplete_wallet_on_usage()',
     'bfcd94bddc169f1815367a554bd6582a0382ce6dd16f79536a58813ec5f2569d'),
    ('billing_chat_quote(uuid,uuid,text,text,text,integer,integer,integer)',
     '95994a18c6438aedd91abace443ed61559d16de90f9882a6ff49de76647c9553'),
    ('billing_chat_start(uuid,uuid,text,integer)',
     '0890ba6ae5086f057741bd62c1fede3931eed33e4840c0903a0b44729a1ce954'),
    ('billing_chat_status(uuid,uuid,boolean)',
     'e95c7f4c9ea080032ae148430bfca33b43bfaf09b749d1522736d17fa7232711'),
    ('billing_chat_finish(uuid,uuid,jsonb)',
     'be11a364a3054ff2623e12ed6181653ca1806ff90d5f4cf5a70f56c1f4a0a374')
), routines as (
  select coalesce(jsonb_agg(split_part(e.signature,'(',1) order by e.signature) filter (where
    f.oid is null or f.prosecdef is not true
    or (f.proconfig @> array['search_path=pg_catalog, pg_temp']) is not true
    or encode(sha256(convert_to(replace(f.prosrc,chr(13),''),'UTF8')),'hex') is distinct from e.body_digest
    or has_function_privilege('anon',f.oid,'EXECUTE') or has_function_privilege('authenticated',f.oid,'EXECUTE')
    or (e.signature<>'deplete_wallet_on_usage()' and not has_function_privilege('service_role',f.oid,'EXECUTE'))),
    '[]') as routine_drift
  from expected e left join pg_proc f on f.oid=to_regprocedure('public.'||e.signature)
), prerequisites as (
  select (select count(*) from information_schema.columns where table_schema='public' and
     ((table_name='usage_logs' and column_name in ('book_title','model','session_id','usage_id','user_id','tokens_used',
        'input_tokens','output_tokens','credits_cost','cost_cents','action','wallet_version'))
       or (table_name='credit_reservations' and column_name in
          ('usage_id','user_id','credits','expires_at','held_start','held_subscription','held_tier','held_allowance'))))=20
     as required_columns,
     (select count(*) from pg_proc where pronamespace='public'::regnamespace
       and proname in ('billing_chat_quote','billing_chat_start','billing_chat_finish','billing_chat_status')) as chat_rpcs
), relations as (
  select coalesce(count(*)=2 and bool_and(c.relkind='r' and c.relrowsecurity
    and obj_description(c.oid,'pg_class') is not distinct from case c.relname
      when 'billing_chat_requests' then 'DecodEbook chat v051' else 'DecodEbook usage adjustments v051' end
    and not exists(select from (values ('anon'),('authenticated'),('service_role')) as roles(name)
      where has_table_privilege(roles.name,c.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
        or has_any_column_privilege(roles.name,c.oid,'SELECT,INSERT,UPDATE,REFERENCES'))),false) as private_tables,
    (select count(*)=3 from pg_index where indrelid='public.billing_chat_requests'::regclass
      and indisvalid and indisready and indexrelid in (to_regclass('public.billing_chat_expiry'),
        to_regclass('public.billing_chat_owner'),to_regclass('public.billing_chat_reconcile'))) as chat_indexes
  from pg_class c where c.oid in ('public.billing_chat_requests'::regclass,'public.billing_usage_adjustments'::regclass)
), chats as (
  select r.state,r.valid_until,r.hold_until,r.measured,r.charged,r.max_credits,r.reason,
    h.usage_id is not null as has_reservation,coalesce(h.expires_at>now(),false) as held,
    (h.user_id is distinct from r.user_id or h.credits is distinct from r.max_credits
       or h.expires_at is distinct from r.hold_until) as bad_reservation,
    l.id is not null as has_usage,
    (l.user_id is distinct from r.user_id or l.action is distinct from 'chat'
       or l.credits_cost is distinct from r.charged or l.wallet_version is distinct from 2
       or l.input_tokens is distinct from r.input_tokens or l.output_tokens is distinct from r.output_tokens
       or a.cost is distinct from r.charged or a.usage_id is distinct from r.usage_id) as bad_usage
  from public.billing_chat_requests r
  left join public.credit_reservations h on h.usage_id=r.usage_id
  left join public.usage_logs l on l.usage_id=r.usage_id
  left join public.credit_usage_allocations a on a.usage_log_id=l.id
), reconciliation as (
  select count(*) filter(where state='quoted' and valid_until>now()) as quoted,
    count(*) filter(where state='running' and held) as running,
    count(*) filter(where state='running' and not held) as expired_running,
    count(*) filter(where state='review') as chat_review,
    count(*) filter(where state='settled') as settled,
    count(*) filter(where state='settled' and charged<measured) as capped,
    count(*) filter(where state='settled' and reason='usage_variance') as usage_variance,
    count(*) filter(where (state='settled' and (bad_usage or not has_usage or charged is distinct from least(measured,max_credits)))
       or (state<>'settled' and has_usage)
       or (has_reservation and (state not in ('running','review') or bad_reservation))) as chat_issues,
    (select count(*) from public.billing_usage_adjustments) as adjustments,
    (select count(*) from public.billing_usage_adjustments j left join public.usage_logs l on l.id=j.usage_log_id
      where l.user_id is distinct from j.user_id or l.credits_cost is distinct from j.charged) as adjustment_issues
  from chats
)
select 'after_051' as stage,
  case
    when blocks<>'{}'::jsonb or not required_columns or routine_drift<>'[]'::jsonb
      or not usage_id_unique or not version_2_default or active_wallet_triggers<>1
      or allocation_issues<>0 or settled_holds<>0 or invalid_bonus<>0
      or not private_tables or not chat_indexes or chat_rpcs<>4 or chat_issues<>0 or adjustment_issues<>0 then 'stop'
    when reviews<>'{}'::jsonb or not known_plus_preserved
      or expired_running+chat_review+capped+usage_variance+adjustments>0 then 'review'
    when active_holds+processing_events+pending_checkouts+pending_orders+quoted+running>0 then 'in_flight'
    else 'ready_for_review'
  end as assessment,
  f.blocks,f.reviews,f.history,p.required_columns,r.routine_drift,p.chat_rpcs,
  t.private_tables,t.chat_indexes,
  (p.chat_rpcs=4 and r.routine_drift='[]'::jsonb) as worker_only,
  w.*,l.*,i.*,c.*
from release_050 f cross join wallet w cross join legacy l cross join in_flight i
  cross join routines r cross join prerequisites p cross join relations t cross join reconciliation c;
