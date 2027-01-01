-- 056. Read-only preflight in the independently verified Production project.
-- A compatible schema and even a live event do not establish project identity.
with required(rel,cols) as (
  values
    ('billing_chat_requests','user_id quote_id usage_id state reason model max_credits measured charged input_tokens output_tokens cached_tokens thought_tokens valid_until hold_until'),
    ('billing_usage_adjustments','user_id usage_log_id requested charged reason'),
    ('book_preparations','user_id job usage_id state needs_review review_code analysis_cap index_cap analysis_credits charged input_tokens output_tokens cached_tokens index_tokens completed expected restored_from repaired_at'),
    ('book_preparation_blocks','job ordinal units tokens'),
    ('usage_logs','id user_id usage_id action model wallet_version credits_cost session_id book_title created_at input_tokens output_tokens'),
    ('credit_usage_allocations','usage_log_id user_id usage_id period_start cost allowance_used bonus_used pack_used uncovered'),
    ('credit_ledger','user_id billing_key delta type'),
    ('credit_reservations','user_id usage_id credits expires_at')
), prerequisites as (
  select
    to_regnamespace('cost_audit_056') is null and not exists (
      select from pg_proc where pronamespace='public'::regnamespace and proname in ('billing_record_cost_audit_056','billing_cost_window_056')
    ) as names_available,
    exists (select from pg_extension where extname='pg_cron') as cron_installed,
    exists (select from pg_available_extensions where name='pg_cron') as cron_available,
    not exists (select from public.billing_events where livemode is not true) and
    not exists (select from public.payment_reversals where livemode is not true) and
    to_regclass('public.book_search_cache') is null and to_regclass('public.ai_cost_receipts') is null and
    to_regclass('public.ai_retrieval_events') is null and not exists (
      select from pg_proc where pronamespace='public'::regnamespace and proname in (
        'billing_record_ai_cost','billing_record_retrieval_event','save_my_book_search_cache',
        'read_my_book_search_cache','invalidate_book_search_cache')) as no_trial_markers,
    not exists (select from required r cross join lateral unnest(string_to_array(r.cols,' ')) as col
      left join pg_class t on t.oid=to_regclass('public.'||r.rel)
      left join pg_attribute a on a.attrelid=t.oid and a.attname=col and a.attnum>0 and not a.attisdropped
      where t.relrowsecurity is not true or t.relkind<>'r' or a.attnum is null) as protected_sources,
    not exists (select from (values ('billing_chat_finish(uuid,uuid,jsonb)'),
      ('book_prepare_commit(uuid,uuid,jsonb)'),('book_prepare_begin(uuid,jsonb,text)')) f(sig)
      left join pg_proc p on p.oid=to_regprocedure('public.'||f.sig)
      where p.prosecdef is not true or not has_function_privilege('service_role',p.oid,'execute')
        or has_function_privilege('anon',p.oid,'execute') or has_function_privilege('authenticated',p.oid,'execute')
    ) as private_routines,
    exists (select from pg_index i join pg_attribute a on a.attrelid=i.indrelid and a.attname='usage_id'
      and a.attnum=i.indkey[0] and a.atttypid='uuid'::regtype
      where i.indrelid='public.usage_logs'::regclass and i.indisunique and i.indisvalid and i.indisready
      and i.indimmediate and i.indnkeyatts=1 and i.indpred is null) as usage_id_unique,
    exists (select from pg_attrdef d join pg_attribute a on d.adrelid=a.attrelid and d.adnum=a.attnum
      where d.adrelid='public.usage_logs'::regclass and a.attname='wallet_version'
        and pg_get_expr(d.adbin,d.adrelid) in ('2','2::smallint')) as wallet_v2,
    (select count(*) from pg_trigger where tgrelid='public.usage_logs'::regclass and not tgisinternal
      and tgfoid=to_regprocedure('public.deplete_wallet_on_usage()') and tgenabled in ('O','A')
      and tgtype=5 and tgqual is null) as active_wallet_triggers
)
select 'before_056_production' as stage,
  (names_available and no_trial_markers and protected_sources and private_routines and usage_id_unique
   and wallet_v2 and active_wallet_triggers=1) is true as compatible, p.*,
  (select count(*) from public.billing_events where livemode) as live_events,
  (select count(*) from public.credit_reservations where expires_at>now()) as active_holds,
  (select count(*) from public.usage_logs) as usage_rows,
  (select count(*) from public.credit_usage_allocations) as allocations
from prerequisites p;
