-- Staging only. Review the project in the dashboard before use. Sandbox events are a second check.
-- Read-only. No account input. Save the row for an immediate comparison after installation.
with pre as (
  select
    exists (select 1 from public.billing_events where livemode is false)
      and not exists (select 1 from public.billing_events where livemode is true) as sandbox_only,
    to_regclass('public.billing_chat_requests') is not null
      and to_regclass('public.billing_usage_adjustments') is not null as chat_051,
    to_regclass('public.book_preparations') is not null
      and to_regclass('public.book_preparation_blocks') is not null as book_053,
    exists(select 1 from pg_index i join pg_attribute a on a.attrelid=i.indrelid and a.attnum=i.indkey[0]
      where i.indrelid=to_regclass('public.usage_logs') and a.attname='usage_id' and a.atttypid='uuid'::regtype
        and i.indisunique and i.indisvalid and i.indisready and i.indnkeyatts=1 and i.indpred is null) as usage_id_unique,
    not exists(select 1 from (values ('billing_chat_requests'),('billing_usage_adjustments'),
      ('book_preparations'),('book_preparation_blocks'),('credit_usage_allocations'),('usage_logs')) r(name)
      left join pg_class c on c.oid=to_regclass('public.'||r.name)
      where c.relrowsecurity is not true or c.relkind not in ('r','p')) as protected_tables,
    not exists(select 1 from (values
      ('usage_logs','id user_id usage_id action model session_id book_title created_at input_tokens output_tokens credits_cost wallet_version'),
      ('credit_usage_allocations','usage_log_id user_id usage_id cost allowance_used bonus_used pack_used uncovered'),
      ('credit_reservations','usage_id expires_at'),('billing_usage_adjustments','usage_log_id'),
      ('billing_chat_requests','quote_id usage_id user_id state model price_version input_tokens output_tokens cached_tokens thought_tokens tool_tokens input_budget output_budget max_credits measured charged'),
      ('book_preparations','job usage_id user_id state needs_review restored_from input_tokens output_tokens cached_tokens index_tokens analysis_credits analysis_cap completed charged')
    ) spec(relation,fields) cross join lateral unnest(string_to_array(spec.fields,' ')) f(field)
    where not exists(select 1 from pg_attribute a where a.attrelid=to_regclass('public.'||spec.relation)
      and a.attname=f.field and a.attnum>0 and not a.attisdropped)) as required_columns,
    not exists (select 1 from pg_class where relnamespace='public'::regnamespace and relname like 'ai_cost_%')
      and not exists (select 1 from pg_type where typnamespace='public'::regnamespace and typname='ai_cost_receipts')
      and not exists (select 1 from pg_proc where pronamespace='public'::regnamespace and proname='billing_record_ai_cost') as names_available,
    exists(select 1 from pg_attrdef d join pg_attribute a on a.attrelid=d.adrelid and a.attnum=d.adnum
      where d.adrelid='public.usage_logs'::regclass and a.attname='wallet_version'
        and pg_get_expr(d.adbin,d.adrelid) in ('2','2::smallint')) as wallet_v2,
    (select count(*) from pg_trigger where tgrelid='public.usage_logs'::regclass and not tgisinternal
      and tgfoid=to_regprocedure('public.deplete_wallet_on_usage()') and tgenabled in ('O','A')) as active_wallet_triggers,
    (select count(*) from public.credit_reservations where expires_at>now()) as active_holds,
    (select count(*) from public.usage_logs) as usage_rows,
    (select count(*) from public.credit_usage_allocations) as allocations,
    (select coalesce(sum(balance),0) from public.bonus_credits) as bonus_balance,
    (select coalesce(sum(pack_credits_balance),0) from public.subscriptions) as pack_balance
)
select 'before_054' as stage,
       sandbox_only and chat_051 and book_053 and names_available and wallet_v2 and usage_id_unique
       and protected_tables and required_columns and active_wallet_triggers=1 as ready,
       pre.*
from pre;
