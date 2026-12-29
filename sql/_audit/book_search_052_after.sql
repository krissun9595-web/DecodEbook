-- Read-only. The two account RPCs require a matching owner AND a live book row.
with f as (
  select p.* from pg_proc p where p.pronamespace='public'::regnamespace
    and p.proname in ('save_my_book_search_cache','read_my_book_search_cache')
)
select '052' as migration,
  (select relrowsecurity from pg_class where oid='public.book_search_cache'::regclass)
    and not exists(select 1 from unnest(array['anon','authenticated','service_role']) role_name
      where has_table_privilege(role_name,'public.book_search_cache','select,insert,update,delete,truncate')) as private_cache,
  (select count(*)=2 and bool_and(prosecdef and coalesce('search_path=pg_catalog, pg_temp'=any(proconfig),false)
     and has_function_privilege('authenticated',oid,'execute') and not has_function_privilege('anon',oid,'execute')
     and not has_function_privilege('service_role',oid,'execute')) from f) as owner_rpc_only,
  exists(select 1 from pg_trigger where tgrelid='public.user_books'::regclass
    and tgname='invalidate_book_search_cache' and tgenabled='O'
    and tgfoid='public.invalidate_book_search_cache()'::regprocedure) as change_invalidation,
  exists(select 1 from pg_constraint where conrelid='public.book_search_cache'::regclass
    and confrelid='public.user_books'::regclass and contype='f' and confdeltype='c') as delete_cascade,
  (select count(*) from public.book_search_cache) as cached_books,
  (select count(*) from public.book_search_cache where octet_length(payload)<>part_count*3072) as invalid_size;
