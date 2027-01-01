-- 056. Read-only. No identities or content in this result.
with writer as (
  select p.* from pg_proc p where p.oid=to_regprocedure('public.billing_record_cost_audit_056(uuid,jsonb)')
), checks as (
  select
    exists (select from pg_class where oid='cost_audit_056.pilot'::regclass and relrowsecurity
      and relkind='r') and not exists (select from pg_policy where polrelid='cost_audit_056.pilot'::regclass)
      and not exists (select from (values ('anon'),('authenticated'),('service_role')) roles(role_name)
        where has_table_privilege(role_name,'cost_audit_056.pilot','select,insert,update,delete,truncate,references,trigger')
          or has_any_column_privilege(role_name,'cost_audit_056.pilot','select,insert,update,references')
          or has_function_privilege(role_name,'cost_audit_056.store(uuid,jsonb)','execute')
          or has_function_privilege(role_name,'cost_audit_056.expire()','execute')) as operator_controls,
    exists (select from pg_proc w where w.oid='public.billing_cost_window_056()'::regprocedure and w.prosecdef
      and w.proconfig @> array['search_path=pg_catalog, pg_temp']
      and has_function_privilege('service_role',w.oid,'execute')
      and not exists (select from aclexplode(coalesce(w.proacl,acldefault('f',w.proowner))) x
        where x.privilege_type='EXECUTE' and x.grantee not in (w.proowner,'service_role'::regrole))) as private_window,
    exists (select from pg_class where oid='cost_audit_056.receipts'::regclass and relrowsecurity
      and relkind='r') and not exists (select from pg_policy where polrelid='cost_audit_056.receipts'::regclass)
      and not exists (select from (values ('anon'),('authenticated'),('service_role')) roles(role_name)
        where has_schema_privilege(role_name,'cost_audit_056','usage,create')
          or has_table_privilege(role_name,'cost_audit_056.receipts','select,insert,update,delete,truncate,references,trigger')
          or has_any_column_privilege(role_name,'cost_audit_056.receipts','select,insert,update,references')) as private_table,
    exists (select from writer w where w.prosecdef and w.proconfig @> array['search_path=pg_catalog, pg_temp']
      and has_function_privilege('service_role',w.oid,'execute')
      and not has_function_privilege('anon',w.oid,'execute')
      and not has_function_privilege('authenticated',w.oid,'execute')
      and not exists (select from aclexplode(coalesce(w.proacl,acldefault('f',w.proowner))) x
        where x.privilege_type='EXECUTE' and x.grantee not in (w.proowner,'service_role'::regrole))) as worker_only,
    not exists (select from pg_trigger where tgrelid='cost_audit_056.receipts'::regclass and not tgisinternal)
      as no_wallet_trigger,
    exists (select from pg_constraint where conrelid='cost_audit_056.receipts'::regclass
      and contype='f' and confrelid='auth.users'::regclass and confdeltype='c' and convalidated) as account_cleanup,
    (select count(*) from pg_trigger where tgrelid='public.usage_logs'::regclass and not tgisinternal
      and tgfoid=to_regprocedure('public.deplete_wallet_on_usage()') and tgenabled in ('O','A')
      and tgtype=5 and tgqual is null) as active_wallet_triggers,
    not exists (select from public.billing_events where livemode is not true)
      and not exists (select from public.payment_reversals where livemode is not true)
      and to_regclass('public.ai_cost_receipts') is null and to_regclass('public.ai_retrieval_events') is null
      and to_regclass('public.book_search_cache') is null as no_trial_markers
)
select 'after_056_production' as stage,
  (private_table and worker_only and no_wallet_trigger and account_cleanup and operator_controls and private_window
    and active_wallet_triggers=1 and no_trial_markers) is true as ready, c.*,
  (select count(*) from cost_audit_056.pilot where user_id is not null and opens_at<=now() and closes_at>now()) as selected_accounts,
  (select count(*) from cost_audit_056.receipts) as receipts,
  (select count(*) from public.credit_reservations where expires_at>now()) as active_holds,
  (select count(*) from public.usage_logs) as usage_rows,
  (select count(*) from public.credit_usage_allocations) as allocations
from checks c;
