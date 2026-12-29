-- Staging only. Read-only. No file contents, emails or account identifiers.
-- Check the selected project explicitly. Zero live events alone cannot identify it.
select 'before_053' as stage,
  to_regclass('public.billing_chat_requests') is not null
    and to_regclass('public.credit_usage_allocations') is not null
    and to_regprocedure('public.reserve_credits(uuid,uuid,integer)') is not null
    and to_regprocedure('public.billing_release_reservation(uuid,uuid)') is not null
    and to_regprocedure('public.get_user_credits(uuid)') is not null
    and to_regprocedure('public.get_available_with_holds(uuid)') is not null
    and coalesce(has_function_privilege('service_role',to_regprocedure('public.get_available_with_holds(uuid)'),'execute'),false)
    and has_schema_privilege('service_role','public','usage')
    and to_regprocedure('pg_catalog.sha256(bytea)') is not null as wallet_ready,
  exists(select 1 from pg_index u join pg_attribute a on a.attrelid=u.indrelid and a.attnum=u.indkey[0]
    where u.indrelid=to_regclass('public.usage_logs') and a.attname='usage_id' and u.indisvalid and u.indisunique
      and u.indnkeyatts=1 and u.indpred is null) as usage_id_unique,
  exists(select 1 from pg_attrdef d join pg_attribute a on a.attrelid=d.adrelid and a.attnum=d.adnum
    where d.adrelid=to_regclass('public.usage_logs') and a.attname='wallet_version'
      and pg_get_expr(d.adbin,d.adrelid) in ('2','2::smallint')) as version_2_default,
  (select count(*)=18 from information_schema.columns where table_schema='public' and (
    (table_name='usage_logs' and column_name in ('user_id','usage_id','action','model','session_id','book_title',
        'input_tokens','output_tokens','tokens_used','credits_cost'))
    or (table_name='credit_usage_allocations' and column_name in ('user_id','usage_id','cost','uncovered'))
    or (table_name='credit_reservations' and column_name in ('user_id','usage_id','credits','expires_at')))) as wallet_columns,
  coalesce((select relrowsecurity from pg_class where oid=to_regclass('public.user_books')),false) as books_rls,
  (select count(*)=12 from information_schema.columns where table_schema='public' and table_name='user_books'
    and (column_name,udt_name) in (('id','text'),('user_id','uuid'),('is_text','bool'),('content','text'),
      ('mime_type','text'),('title','text'),('author','text'),('chapters','jsonb'),('bookmarks','jsonb'),
      ('upload_date','int8'),('pdf_figures','jsonb'),('pdf_outline','jsonb'))) as book_columns,
  exists(select 1 from pg_constraint where conrelid=to_regclass('public.user_books') and contype in ('p','u')
    and (select array_agg(attname::text order by attname) from pg_attribute
      where attrelid=conrelid and attnum=any(conkey))=array['id','user_id']) as owner_key,
  not exists(select 1 from pg_class where relnamespace='public'::regnamespace and relname like 'book_preparation%')
    and not exists(select 1 from pg_proc where pronamespace='public'::regnamespace and proname like 'book_prepare_%')
    and not exists(select 1 from pg_trigger where tgrelid=to_regclass('public.user_books')
      and tgname in ('book_prepare_removed','book_prepare_edited')) as names_available,
  (select count(*) from pg_trigger where tgrelid=to_regclass('public.usage_logs') and not tgisinternal
    and tgfoid=to_regprocedure('public.deplete_wallet_on_usage()') and tgenabled in ('O','A')) as active_wallet_triggers,
  (select count(*) from public.credit_reservations where expires_at>now()) as active_holds,
  (select count(*) from public.billing_events where livemode) as live_events,
  (select count(*) from public.user_books) as books,
  (select count(*) from public.usage_logs where action='analyzeBookStructure') as analysis_rows;
