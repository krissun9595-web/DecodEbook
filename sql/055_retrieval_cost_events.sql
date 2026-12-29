-- 055 · Optional Staging observation only. Run billing_055_staging_before.sql first.
-- No changes to 051, 053, 054, prices, reservations, usage, existing receipts or policies.
begin;
set local lock_timeout = '5s';
do $$
declare ok boolean;
begin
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
select ready into ok from pre;
  if ok is not true then raise exception '055 requires private 051 and 054 on clean Staging'; end if;
end $$;

-- A batch is capped to one link. A quote is capped to one link. Different
-- decisions on the same operation remain visible as ambiguous in the audit.
-- Denials before a quote is saved have a fresh server event ID but no usage ID.
create table public.ai_retrieval_events (
  event_id uuid primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  operation_key text not null check (operation_key ~ '^[0-9a-f]{64}$'),
  kind text not null check (kind in ('attempt','quoted','insufficient','unsupported','failed')),
  attempt_id uuid references public.ai_cost_receipts(attempt_id) on delete cascade,
  received_at timestamptz not null default clock_timestamp(),
  check ((kind='attempt' and attempt_id is not null and event_id=attempt_id)
      or (kind<>'attempt' and attempt_id is null))
);
comment on table public.ai_retrieval_events is 'DecodEbook Staging v055. Observation only. No wallet authority.';
alter table public.ai_retrieval_events enable row level security;
revoke all on public.ai_retrieval_events from public,anon,authenticated,service_role;
create index ai_retrieval_operations on public.ai_retrieval_events(user_id,operation_key);
create index ai_retrieval_attempts on public.ai_retrieval_events(attempt_id) where attempt_id is not null;

create function public.billing_record_retrieval_event(p_user uuid,p_operation text,p_event uuid,p_kind text)
returns boolean language plpgsql security definer set search_path=pg_catalog,pg_temp as $$
begin
  if p_user is null or p_event is null or p_operation is null or octet_length(p_operation)<>64
    or p_operation !~ '^[0-9a-f]{64}$' or p_kind is null
    or p_kind not in ('attempt','quoted','insufficient','unsupported','failed') then return false; end if;

  if p_kind='attempt' then
    if not exists(select 1 from public.ai_cost_receipts r
        where r.attempt_id=p_event and r.user_id=p_user and r.usage_id is null and r.reference_id is null
        and ((r.source in ('query','legacy_query') and r.action='bookQuery')
          or (r.source='legacy_index' and r.action='bookIndex'))) then return false; end if;
  elsif p_kind='quoted' then
    -- Do not reference the chat table with a foreign key. Expired unclaimed
    -- quotes are pruned by 051. Their absence is not evidence of cancellation.
    if not exists(select 1 from public.billing_chat_requests q where q.user_id=p_user and q.quote_id=p_event)
       then return false; end if;
  elsif exists(select 1 from public.billing_chat_requests where quote_id=p_event)
     or exists(select 1 from public.ai_cost_receipts where attempt_id=p_event) then
    return false;
  end if;

  insert into public.ai_retrieval_events(event_id,user_id,operation_key,kind,attempt_id)
  values(p_event,p_user,p_operation,p_kind,case when p_kind='attempt' then p_event end)
  on conflict(event_id) do nothing;
  if found then return true; end if;
  return exists(select 1 from public.ai_retrieval_events e where e.event_id=p_event and e.user_id=p_user
      and e.operation_key=p_operation and e.kind=p_kind);
end $$;
revoke all on function public.billing_record_retrieval_event(uuid,text,uuid,text) from public,anon,authenticated,service_role;
grant execute on function public.billing_record_retrieval_event(uuid,text,uuid,text) to service_role;
commit;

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
