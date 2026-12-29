-- Staging only. One read-only row, no account input. Production does not use 054 or 055.
with checks as (
  select exists(select 1 from public.billing_events where livemode is false)
          and not exists(select 1 from public.billing_events where livemode is true) as sandbox_only,
    exists(select 1 from pg_proc f where f.oid=to_regprocedure('public.billing_record_ai_cost(uuid,jsonb)')
      and f.prosecdef and f.proconfig @> array['search_path=pg_catalog, pg_temp']
      and has_function_privilege('service_role',f.oid,'execute')
      and not has_function_privilege('anon',f.oid,'execute')
      and not has_function_privilege('authenticated',f.oid,'execute')) as receipts_054,
    not exists(select 1 from (values ('ai_cost_receipts'),('billing_chat_requests')) t(name)
      left join pg_class c on c.oid=to_regclass('public.'||t.name)
      where c.relkind is distinct from 'r' or c.relrowsecurity is not true
        or exists(select 1 from unnest(array['anon','authenticated','service_role']) role_name
          where has_table_privilege(role_name,c.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
            or has_any_column_privilege(role_name,c.oid,'SELECT,INSERT,UPDATE,REFERENCES'))) as private_sources,
    not exists(select 1 from (values
      ('ai_cost_receipts','attempt_id user_id source action outcome reference_id usage_id supplier_nano estimate input_tokens conflict'),
      ('billing_chat_requests','quote_id user_id usage_id state valid_until charged reason'),
      ('usage_logs','id usage_id user_id action credits_cost'),
      ('credit_usage_allocations','usage_log_id usage_id user_id cost uncovered')
    ) spec(rel,fields) cross join lateral unnest(string_to_array(spec.fields,' ')) f(field)
      where not exists(select 1 from pg_attribute a where a.attrelid=to_regclass('public.'||spec.rel)
        and a.attname=f.field and a.attnum>0 and not a.attisdropped)) as required_columns,
    not exists(select 1 from (values ('ai_cost_receipts','attempt_id'),('billing_chat_requests','quote_id'),
        ('billing_chat_requests','usage_id'),('usage_logs','usage_id')) s(rel,field)
      where not exists(select 1 from pg_index i join pg_attribute a on a.attrelid=i.indrelid and a.attnum=i.indkey[0]
        where i.indrelid=to_regclass('public.'||s.rel) and a.attname=s.field and a.atttypid='uuid'::regtype
        and i.indisunique and i.indimmediate and i.indisvalid and i.indisready and i.indnkeyatts=1 and i.indpred is null)) as unique_keys,
    not exists(select 1 from pg_class where relnamespace='public'::regnamespace
        and relname in ('ai_retrieval_events','ai_retrieval_operations','ai_retrieval_attempts'))
      and not exists(select 1 from pg_type where typnamespace='public'::regnamespace and typname='ai_retrieval_events')
      and not exists(select 1 from pg_proc where pronamespace='public'::regnamespace
        and proname='billing_record_retrieval_event') as names_available,
    (select count(*) from pg_trigger where tgrelid='public.usage_logs'::regclass and not tgisinternal
       and tgfoid=to_regprocedure('public.deplete_wallet_on_usage()') and tgenabled in ('O','A')) as active_wallet_triggers
), pre as (
  select sandbox_only and receipts_054 and private_sources and required_columns and unique_keys
    and names_available and active_wallet_triggers=1 as ready,checks.* from checks
)
select 'before_055' as stage,pre.*,
  (select count(*) from public.credit_reservations where expires_at>now()) as active_holds,
  (select count(*) from public.usage_logs) as usage_rows,
  (select count(*) from public.credit_usage_allocations) as allocations,
  (select coalesce(sum(balance),0) from public.bonus_credits) as bonus_balance,
  (select coalesce(sum(pack_credits_balance),0) from public.subscriptions) as pack_balance
from pre;
