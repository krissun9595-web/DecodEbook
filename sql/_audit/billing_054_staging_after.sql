-- Read-only Staging integrity check. Never returns a user, message or model identifier.
with table_access as (
  select c.oid,c.relrowsecurity from pg_class c where c.oid=to_regclass('public.ai_cost_receipts')
), writer as (
  select oid,prosecdef,proconfig from pg_proc where oid=to_regprocedure('public.billing_record_ai_cost(uuid,jsonb)')
)
select '054' as migration,
  exists(select 1 from public.billing_events where livemode is false)
    and not exists(select 1 from public.billing_events where livemode is true) as sandbox_only,
  exists(select 1 from table_access t where t.relrowsecurity
    and not exists(select 1 from unnest(array['anon','authenticated','service_role']) s
      where has_table_privilege(s,t.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
         or has_any_column_privilege(s,t.oid,'SELECT,INSERT,UPDATE,REFERENCES'))) as private_table,
  exists(select 1 from writer w where w.prosecdef and w.proconfig @> array['search_path=pg_catalog, pg_temp']
    and has_function_privilege('service_role',w.oid,'execute')
    and not has_function_privilege('anon',w.oid,'execute')
    and not has_function_privilege('authenticated',w.oid,'execute')) as worker_only,
  not exists(select 1 from pg_trigger where tgrelid='public.ai_cost_receipts'::regclass
    and not tgisinternal) as no_debit_trigger,
  (select count(*) from pg_trigger where tgrelid='public.usage_logs'::regclass and not tgisinternal
      and tgfoid=to_regprocedure('public.deplete_wallet_on_usage()') and tgenabled in ('O','A')) as active_wallet_triggers,
    (select count(*) from public.credit_reservations where expires_at>now()) as active_holds,
    (select count(*) from public.usage_logs) as usage_rows,
    (select count(*) from public.credit_usage_allocations) as allocations,
    (select coalesce(sum(balance),0) from public.bonus_credits) as bonus_balance,
    (select coalesce(sum(pack_credits_balance),0) from public.subscriptions) as pack_balance,
  (select count(*) from public.ai_cost_receipts) as attempts,
  (select count(*) from public.ai_cost_receipts where conflict or unexpected
    or action='other' or model='unknown' or reported_model='unknown') as check_metadata,
  (select count(*) from public.ai_cost_receipts where outcome in ('empty','invalid','unknown','failed','truncated')) as check_outcomes,
  (select count(*) from public.credit_usage_allocations a
    left join public.usage_logs l on l.id=a.usage_log_id and l.user_id=a.user_id and l.usage_id=a.usage_id
    where l.id is null or a.cost<>l.credits_cost or a.uncovered<>0) as allocation_issues;
