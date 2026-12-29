-- Staging only. One read-only integrity row, no prompts, identifiers or account filters.
select '055' as migration,
  exists(select 1 from public.billing_events where livemode is false)
    and not exists(select 1 from public.billing_events where livemode is true) as sandbox_only,
  exists(select 1 from pg_class c where c.oid=to_regclass('public.ai_retrieval_events') and c.relrowsecurity
    and not exists(select 1 from unnest(array['anon','authenticated','service_role']) role_name
      where has_table_privilege(role_name,c.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
         or has_any_column_privilege(role_name,c.oid,'SELECT,INSERT,UPDATE,REFERENCES'))) as private_table,
  exists(select 1 from pg_proc f where f.oid=to_regprocedure('public.billing_record_retrieval_event(uuid,text,uuid,text)')
    and f.prosecdef and f.proconfig @> array['search_path=pg_catalog, pg_temp']
    and has_function_privilege('service_role',f.oid,'execute')
    and not has_function_privilege('anon',f.oid,'execute')
    and not has_function_privilege('authenticated',f.oid,'execute')) as worker_only,
  not exists(select 1 from pg_trigger where tgrelid='public.ai_retrieval_events'::regclass
    and not tgisinternal) as no_debit_trigger,
  (select count(*) from pg_trigger where tgrelid='public.usage_logs'::regclass and not tgisinternal
    and tgfoid=to_regprocedure('public.deplete_wallet_on_usage()') and tgenabled in ('O','A')) as active_wallet_triggers,
  (select count(*) from public.credit_reservations where expires_at>now()) as active_holds,
  (select count(*) from public.usage_logs) as usage_rows,
  (select count(*) from public.credit_usage_allocations) as allocations,
  (select coalesce(sum(balance),0) from public.bonus_credits) as bonus_balance,
  (select coalesce(sum(pack_credits_balance),0) from public.subscriptions) as pack_balance,
  (select count(*) from public.ai_retrieval_events) as link_events;
