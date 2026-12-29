-- Read-only. No user IDs, contents or vectors.
select
  coalesce((select relrowsecurity from pg_class where oid=to_regclass('public.user_books')),false) as books_rls,
  (select count(*)=5 from information_schema.columns where table_schema='public'
    and table_name='user_books' and column_name in ('id','user_id','is_text','content','mime_type')) as source_columns,
  exists (select 1 from pg_constraint where conrelid=to_regclass('public.user_books')
    and contype in ('p','u') and (select array_agg(attname::text order by attname) from pg_attribute
      where attrelid=conrelid and attnum=any(conkey))=array['id','user_id']) as owner_key,
  to_regclass('public.book_search_cache') is null
    and not exists (select 1 from pg_proc where pronamespace='public'::regnamespace
      and proname in ('invalidate_book_search_cache','save_my_book_search_cache','read_my_book_search_cache'))
    and not exists (select 1 from pg_trigger where tgrelid=to_regclass('public.user_books')
      and tgname='invalidate_book_search_cache') as names_available,
  to_regprocedure('auth.uid()') is not null and to_regprocedure('pg_catalog.sha256(bytea)') is not null as required_functions;
