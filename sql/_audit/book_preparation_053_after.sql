-- Read-only. Check both immediately after install and after a test run.
with tables as (
  select oid,relrowsecurity from pg_class where relnamespace='public'::regnamespace
    and relname in ('book_preparations','book_preparation_inputs','book_preparation_blocks')
), routines as (
  select oid,proname,prosecdef,proconfig from pg_proc where pronamespace='public'::regnamespace
    and proname in ('book_prepare_find','book_prepare_begin','book_prepare_status','book_prepare_stop',
      'book_prepare_structure','book_prepare_claim','book_prepare_store','book_prepare_commit',
      'book_prepare_open','book_prepare_detach','book_prepare_cleanup')
), observed as (
  select j.*,
    h.usage_id is not null as held,
    l.credits_cost as logged,a.cost as allocated,a.uncovered,
    i.job is not null as source_pending,
    (select count(*) from public.book_preparation_blocks b where b.job=j.job) as stored_blocks,
    (select count(*) from public.book_preparation_blocks b where b.job=j.job and
        b.units=j.expected[b.ordinal] and b.checksum=encode(sha256(b.payload),'hex')) as valid_blocks
  from public.book_preparations j
  left join public.credit_reservations h on h.usage_id=j.usage_id and h.user_id=j.user_id and h.expires_at>now()
  left join public.usage_logs l on l.usage_id=j.usage_id and l.user_id=j.user_id and l.action='analyzeBookStructure'
  left join public.credit_usage_allocations a on a.usage_id=j.usage_id and a.user_id=j.user_id
  left join public.book_preparation_inputs i using(job)
)
select '053' as migration,
  (select count(*)=3 and bool_and(relrowsecurity) from tables) and not exists(
    select 1 from tables cross join unnest(array['anon','authenticated','service_role']) r
      where has_table_privilege(r,oid,'select,insert,update,delete,truncate')) as private_tables,
  (select count(*)=11 and count(distinct proname)=11 and bool_and(prosecdef
    and coalesce('search_path=pg_catalog, pg_temp'=any(proconfig),false)
    and not has_function_privilege('anon',oid,'execute') and not has_function_privilege('authenticated',oid,'execute')
    and has_function_privilege('service_role',oid,'execute')=(proname<>'book_prepare_detach'))
    from routines) as worker_only,
  (select count(*) from pg_trigger where tgrelid='public.user_books'::regclass and tgenabled in ('O','A')
    and tgfoid='public.book_prepare_detach()'::regprocedure) as cleanup_triggers,
  (select count(*) from pg_trigger where tgrelid='public.usage_logs'::regclass and tgenabled in ('O','A')
    and tgfoid='public.deplete_wallet_on_usage()'::regprocedure) as active_wallet_triggers,
  (select count(*) from public.credit_reservations where expires_at>now()) as active_holds,
  (select count(*) from public.user_books) as books,
  (select count(*) from public.usage_logs where action='analyzeBookStructure') as analysis_rows,
  count(*) filter(where state in ('analyzing','indexing','ready')) as running,
  count(*) filter(where state in ('analyzing','indexing','ready') and
    ((not held and restored_from is null) or not source_pending or deadline<=now() or lease_until<=now())) as stalled,
  count(*) filter(where state='review' or needs_review) as review,
  count(*) filter(where state='settled') as settled,
  count(*) filter(where state='analysis_only') as analysis_only,
  count(*) filter(where state='analysis_only' and lease is not null) as repairing,
  count(*) filter(where state='analysis_only' and lease_until<=now()) as expired_repairs,
  count(*) filter(where repaired_at is not null) as repaired,
  count(*) filter(where review_code='truncated' and needs_review) as truncated,
  count(*) filter(where state in ('settled','analysis_only','removed') and
    (held or source_pending or charged is null or charged>analysis_cap+index_cap
      or (restored_from is null and (logged is distinct from charged or allocated is distinct from charged or uncovered is distinct from 0))
      or (restored_from is null and (state='analysis_only' or repaired_at is not null) and charged is distinct from analysis_credits)
      or (restored_from is not null and (charged<>0 or logged is not null or allocated is not null)))
    or state in ('released','review') and (held or source_pending or logged is not null or allocated is not null)) as charge_issues,
  count(*) filter(where stored_blocks<>valid_blocks or state='settled' and valid_blocks<>cardinality(expected)
    or state in ('analysis_only','indexing','ready') and valid_blocks<>completed
    or state in ('removed','released','review','analyzing') and stored_blocks<>0) as block_issues
from observed;
