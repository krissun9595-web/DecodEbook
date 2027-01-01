-- 056 · Production only. Verify project identity and the read-only preflight first.
-- An empty event table is valid. Never install 054/055 or relax their sandbox guards.
-- There is no backfill, trigger, quota, billing or release change in this transaction.
begin;
set local lock_timeout='5s';
set local statement_timeout='45s';
set local search_path=pg_catalog,pg_temp;
do $pre$
declare report record;
begin
  select * into strict report from (
-- before
-- 056. Read-only preflight in the independently verified Production project.
-- A compatible schema and even a live event do not establish project identity.
with required(rel,cols) as (
  values
    ('billing_chat_requests','user_id quote_id usage_id state reason model max_credits measured charged input_tokens output_tokens cached_tokens thought_tokens valid_until hold_until'),
    ('billing_usage_adjustments','user_id usage_log_id requested charged reason'),
    ('book_preparations','user_id job usage_id state needs_review review_code analysis_cap index_cap analysis_credits charged input_tokens output_tokens cached_tokens index_tokens completed expected restored_from repaired_at'),
    ('book_preparation_blocks','job ordinal units tokens'),
    ('usage_logs','id user_id usage_id action model wallet_version credits_cost session_id book_title created_at input_tokens output_tokens'),
    ('credit_usage_allocations','usage_log_id user_id usage_id period_start cost allowance_used bonus_used pack_used uncovered'),
    ('credit_ledger','user_id billing_key delta type'),
    ('credit_reservations','user_id usage_id credits expires_at')
), prerequisites as (
  select
    to_regnamespace('cost_audit_056') is null and not exists (
      select from pg_proc where pronamespace='public'::regnamespace and proname in ('billing_record_cost_audit_056','billing_cost_window_056')
    ) as names_available,
    exists (select from pg_extension where extname='pg_cron') as cron_installed,
    exists (select from pg_available_extensions where name='pg_cron') as cron_available,
    not exists (select from public.billing_events where livemode is not true) and
    not exists (select from public.payment_reversals where livemode is not true) and
    to_regclass('public.book_search_cache') is null and to_regclass('public.ai_cost_receipts') is null and
    to_regclass('public.ai_retrieval_events') is null and not exists (
      select from pg_proc where pronamespace='public'::regnamespace and proname in (
        'billing_record_ai_cost','billing_record_retrieval_event','save_my_book_search_cache',
        'read_my_book_search_cache','invalidate_book_search_cache')) as no_trial_markers,
    not exists (select from required r cross join lateral unnest(string_to_array(r.cols,' ')) as col
      left join pg_class t on t.oid=to_regclass('public.'||r.rel)
      left join pg_attribute a on a.attrelid=t.oid and a.attname=col and a.attnum>0 and not a.attisdropped
      where t.relrowsecurity is not true or t.relkind<>'r' or a.attnum is null) as protected_sources,
    not exists (select from (values ('billing_chat_finish(uuid,uuid,jsonb)'),
      ('book_prepare_commit(uuid,uuid,jsonb)'),('book_prepare_begin(uuid,jsonb,text)')) f(sig)
      left join pg_proc p on p.oid=to_regprocedure('public.'||f.sig)
      where p.prosecdef is not true or not has_function_privilege('service_role',p.oid,'execute')
        or has_function_privilege('anon',p.oid,'execute') or has_function_privilege('authenticated',p.oid,'execute')
    ) as private_routines,
    exists (select from pg_index i join pg_attribute a on a.attrelid=i.indrelid and a.attname='usage_id'
      and a.attnum=i.indkey[0] and a.atttypid='uuid'::regtype
      where i.indrelid='public.usage_logs'::regclass and i.indisunique and i.indisvalid and i.indisready
      and i.indimmediate and i.indnkeyatts=1 and i.indpred is null) as usage_id_unique,
    exists (select from pg_attrdef d join pg_attribute a on d.adrelid=a.attrelid and d.adnum=a.attnum
      where d.adrelid='public.usage_logs'::regclass and a.attname='wallet_version'
        and pg_get_expr(d.adbin,d.adrelid) in ('2','2::smallint')) as wallet_v2,
    (select count(*) from pg_trigger where tgrelid='public.usage_logs'::regclass and not tgisinternal
      and tgfoid=to_regprocedure('public.deplete_wallet_on_usage()') and tgenabled in ('O','A')
      and tgtype=5 and tgqual is null) as active_wallet_triggers
)
select 'before_056_production' as stage,
  (names_available and no_trial_markers and protected_sources and private_routines and usage_id_unique
   and wallet_v2 and active_wallet_triggers=1) is true as compatible, p.*,
  (select count(*) from public.billing_events where livemode) as live_events,
  (select count(*) from public.credit_reservations where expires_at>now()) as active_holds,
  (select count(*) from public.usage_logs) as usage_rows,
  (select count(*) from public.credit_usage_allocations) as allocations
from prerequisites p
-- end before
  ) verification;
  if report.compatible is not true then raise exception '056 prerequisites failed'; end if;
end $pre$;

create schema cost_audit_056;
revoke all on schema cost_audit_056 from public,anon,authenticated,service_role;

-- No row on install. A service key may not choose, extend or restart a trial.
-- A stopped row keeps its dates, without an identity, until final cleanup.
create table cost_audit_056.pilot (
  singleton boolean primary key default true check(singleton),
  user_id uuid references auth.users(id) on delete set null,
  opens_at timestamptz not null check(isfinite(opens_at)),
  closes_at timestamptz not null check(closes_at=opens_at+interval '168 hours')
);
alter table cost_audit_056.pilot enable row level security;
revoke all on table cost_audit_056.pilot from public,anon,authenticated,service_role;
create function public.billing_cost_window_056()
returns jsonb language sql stable security definer set search_path=pg_catalog,pg_temp as $window$
  select coalesce((select jsonb_build_object('owner',user_id,
    'opens',ceil(extract(epoch from opens_at)*1000)::bigint,
    'closes',ceil(extract(epoch from closes_at)*1000)::bigint)
    from cost_audit_056.pilot where user_id is not null and opens_at<=statement_timestamp()
      and closes_at>statement_timestamp()),'{}'::jsonb);
$window$;
revoke all on function public.billing_cost_window_056() from public,anon,authenticated,service_role;
grant execute on function public.billing_cost_window_056() to service_role;

-- Only bounded counters, timestamps, enumerations, opaque references and
-- account-scoped digests. No JSON column, content, task URL or error field.
create table cost_audit_056.receipts (
  attempt_id uuid primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  started_at timestamptz not null check(isfinite(started_at)),
  received_at timestamptz not null default clock_timestamp(),
  elapsed_ms integer not null check(elapsed_ms between 0 and 86400000),
  source text not null check(source in ('sdk','compatible','chat','structure','index','repair',
    'query','legacy_index','legacy_query','speech','image','fal','video_start','video_end',
    'video_poll','video_inline','book_count','quote_count','video_count')),
  reference_id uuid,
  session_hint uuid,
  group_key text check(group_key ~ '^[0-9a-f]{64}$'),
  ordinal integer check(ordinal between 1 and 4096),
  decision text check(decision in ('quoted','insufficient','unsupported','failed','dispatched','no_dispatch')),
  counted_tokens integer check(counted_tokens between 1 and 100000000),
  quoted_limit integer check(quoted_limit is null or (source='quote_count' and quoted_limit>0)),
  action text not null check(action in ('translate','podcastScript','quickDefinition','translateFigureText',
    'analyzeBookStructure','extractChapterText','extractConcepts','videoPrompt','chat','bookIndex','bookQuery',
    'tts','podcastAudio','generateImage','redrawFigureTranslated','videoVeo','videoSeedance','videoSeedanceFast','videoUltra','other')),
  model text not null check(model in ('gemini-3.6-flash','gemini-3.1-pro-preview','gemini-2.5-flash-lite',
    'deepseek-flash','deepseek-v4-pro','deepseek-v4-flash','gemini-3.1-flash-image',
    'gemini-3-pro-image-preview','gemini-3-pro-image','gemini-3.8-flash-tts','gemini-embedding-2',
    'gemini-embedding-001','dreamina-seedance-2-0-mini-260615','dreamina-seedance-2-0-mini',
    'dreamina-seedance-2-0-fast','veo-3.1-fast-generate-preview','veo-3.1-fast','fal-ai/nano-banana-2',
    'gpt-4o-mini','gpt-4o','claude-haiku','claude-sonnet','gemini-omni-1.2-flash','unknown')),
  reported_model text check(reported_model in ('unknown',model) or
    (model<>'unknown' and left(reported_model,length(model)+1)=model||'-'
     and substr(reported_model,length(model)+2) ~ '^[0-9]{1,10}$')),
  mode text check(mode in ('core','ultra','fixed','unknown')),
  api_version text check(api_version in ('v1','v1beta','interactions_v1','interactions_v1beta',
    'chat_completions_v1','messages_v1','video_v3','image_http','unknown')),
  thinking_setting text check(thinking_setting in ('default','disabled','dynamic','budget',
    'minimal','low','medium','high','na','unknown')),
  budget integer check(budget between 0 and 100000000),
  requested_seconds integer check(requested_seconds between 0 and 100000000),
  returned_seconds integer check(returned_seconds between 0 and 100000000),
  video_size text check(video_size is null or (source in ('video_end','video_inline') and video_size in ('480p','720p','1080p'))),
  video_fps integer check(video_fps is null or (source='video_end' and video_fps between 1 and 240)),
  pricing_seconds integer check(pricing_seconds is null or (source='video_end' and pricing_seconds between 1 and 3600)),
  clip_price_credits integer check(clip_price_credits is null or (source in ('video_end','video_inline') and outcome='output'
    and pricing_seconds is null and clip_price_credits>0)),
  pricing_images integer check(pricing_images is null or (source in ('image','fal') and pricing_images=1)),
  requested_size text check(requested_size in ('512','0.5K','1K','2K','4K','720p','1080p','480p')),
  purpose text check(purpose in ('page','prefetch','fallback','fragment','direct')),
  outcome text not null check(outcome in ('output','empty','invalid','failed','unknown','accepted','truncated')),
  output_basis text check(output_basis in ('na','split','included','unknown')),
  unexpected boolean, conflict boolean,
  characters integer check(characters between 0 and 100000000),
  cjk_characters integer check(cjk_characters is null or (characters is not null and cjk_characters between 0 and characters)),
  width_px integer check(width_px between 1 and 65535),
  height_px integer check(height_px between 1 and 65535),
  image_count integer check(image_count between 0 and 100000),
  input_tokens integer check(input_tokens between 0 and 100000000),
  output_tokens integer check(output_tokens between 0 and 100000000),
  cached_tokens integer check(cached_tokens between 0 and 100000000),
  cache_miss_tokens integer check(cache_miss_tokens between 0 and 100000000),
  thought_tokens integer check(thought_tokens between 0 and 100000000),
  tool_tokens integer check(tool_tokens between 0 and 100000000),
  total_tokens integer check(total_tokens between 0 and 100000000),
  image_tokens integer check(image_tokens between 0 and 100000000),
  audio_tokens integer check(audio_tokens between 0 and 100000000),
  video_tokens integer check(video_tokens is null or (source='video_inline' and video_tokens between 0 and 100000000)),
  text_tokens integer check(text_tokens is null or (source='video_inline' and text_tokens between 0 and 100000000)),
  supplier_version text check(supplier_version=case when source='video_inline' then 'omni-20261231' else 'standard-20261227' end),
  band text check(band in ('promo','standard','long','possible_peak','off_peak','unknown')),
  -- USD nanodollars, rates per token. No conversion into wallet credits.
  input_rate integer check(input_rate>=0), cached_rate integer check(cached_rate>=0),
  output_rate integer check(output_rate>=0), media_rate integer check(media_rate>=0),
  supplier_nano bigint check(supplier_nano>=0), thought_nano bigint check(thought_nano>=0),
  cache_saved_nano bigint check(cache_saved_nano>=0),
  estimate text check(estimate in ('standard','partial','unknown')),
  cap_credits integer check(cap_credits>0), measured_credits integer check(measured_credits>=0), reader_full boolean,
  check((width_px is null)=(height_px is null)),
  check((source='video_inline')=(action='videoUltra')),
  check(source<>'video_inline' or (mode='ultra' and model='gemini-omni-1.2-flash' and api_version='interactions_v1beta'
    and reference_id is not null and group_key is null and requested_seconds is not distinct from 8
    and requested_size is not distinct from '720p'
    and (outcome<>'output' or (clip_price_credits is not distinct from 285 and returned_seconds is not distinct from 8
      and video_size is not distinct from '720p')))),
  check((source in ('index','repair'))=(ordinal is not null)),
  check((source in ('book_count','quote_count','video_count'))=(decision is not null)),
  check(source not in ('book_count','quote_count','video_count') or
    (outcome in ('failed','invalid','unknown','output') and (outcome='output')=(counted_tokens is not null))),
  check(source<>'video_count' or (action='videoPrompt' and decision in ('insufficient','dispatched','failed')
    and (decision='dispatched')=(reference_id is not null) and (decision='failed')=(counted_tokens is null))),
  check(source<>'book_count' or (action in ('analyzeBookStructure','bookIndex') and
    decision in ('insufficient','dispatched','failed','no_dispatch') and (group_key is not null or reference_id is not null))),
  check(source<>'quote_count' or (action='chat' and reference_id is not null and
    decision in ('quoted','insufficient','failed','unsupported')
    and (decision not in ('quoted','insufficient') or (outcome='output' and quoted_limit is not null)))),
  check(source not in ('structure','index','repair','chat') or reference_id is not null),
  check(source in ('sdk','compatible') or (cap_credits is null and measured_credits is null
    and reader_full is null and session_hint is null)),
  check(source in ('book_count','quote_count','video_count','video_poll') or
    (estimate is not null and band is not null and supplier_version is not null and api_version is not null
      and mode is not null and output_basis is not null and purpose is not null and conflict is not null
      and unexpected is not null and thinking_setting is not null and counted_tokens is null)),
  check((estimate is null or estimate='unknown')=(supplier_nano is null)),
  check(estimate is null or estimate='unknown' or (not conflict and model<>'unknown' and
    band<>'unknown' and input_tokens is not null and input_tokens>0 and input_rate is not null
    and output_rate is not null and output_basis<>'unknown' and (output_basis='na' or output_tokens is not null))),
  check(source not in ('book_count','quote_count','video_count','video_poll') or (estimate is null
    and supplier_version is null and thought_nano is null and cache_saved_nano is null))
);
alter table cost_audit_056.receipts enable row level security;
revoke all on table cost_audit_056.receipts from public,anon,authenticated,service_role;
create index receipt_056_time on cost_audit_056.receipts(started_at);
create index receipt_056_reference on cost_audit_056.receipts(user_id,reference_id);
create index receipt_056_group on cost_audit_056.receipts(user_id,group_key) where group_key is not null;
comment on table cost_audit_056.receipts is 'DecodEbook v056. Numeric observations only. Not a billing source.';

-- References are reconciled under p_user at report time. Receipts may arrive
-- before the usage transaction. Never guess an owner, or bind by amount/time.
create function cost_audit_056.store(p_user uuid,p_rows jsonb)
returns boolean language plpgsql security invoker set search_path=pg_catalog,pg_temp as $$
declare
  row_data jsonb;
  proof cost_audit_056.receipts%rowtype;
  allowed jsonb:=to_jsonb(jsonb_populate_record(null::cost_audit_056.receipts,'{}'))-array['user_id','received_at'];
begin
  if p_user is null or jsonb_typeof(p_rows) is distinct from 'array'
     or jsonb_array_length(p_rows) not between 1 and 33 or pg_column_size(p_rows)>98304 then
    raise exception 'Invalid 056 envelope';
  end if;
  for row_data in select * from jsonb_array_elements(p_rows) loop
    if jsonb_typeof(row_data)<>'object' or exists(
      select from jsonb_each(row_data) e where (allowed ? e.key) is not true
        or jsonb_typeof(e.value) in ('array','object')
    ) or (row_data->>'started_at') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}[.][0-9]{3}Z$' then
      raise exception 'Invalid 056 fields';
    end if;
    proof:=jsonb_populate_record(null::cost_audit_056.receipts,row_data);
    -- Reject coercion, e.g. stringified counters or fractional credits.
    if not ((to_jsonb(proof)-'started_at') @> (row_data-'started_at')) then raise exception 'Invalid 056 types'; end if;
    proof.user_id:=p_user;
    proof.received_at:=clock_timestamp();
    insert into cost_audit_056.receipts select proof.* on conflict(attempt_id) do nothing;
    if not found and not exists (select from cost_audit_056.receipts r
      where r.attempt_id=proof.attempt_id and r.user_id=p_user
        and to_jsonb(r)-'received_at'=to_jsonb(proof)-'received_at') then
      raise exception 'Conflicting 056 replay';
    end if;
  end loop;
  return true;
end $$;
revoke all on function cost_audit_056.store(uuid,jsonb) from public,anon,authenticated,service_role;

-- The request-side decision is advisory. Reject stale cached selections,
-- delayed receipts and cross-account submissions at the database boundary.
create function public.billing_record_cost_audit_056(p_user uuid,p_rows jsonb)
returns boolean language plpgsql security definer set search_path=pg_catalog,pg_temp as $$
declare
  window_row cost_audit_056.pilot%rowtype;
  stamp timestamptz;
  started timestamptz;
  item jsonb;
begin
  select * into window_row from cost_audit_056.pilot where user_id=p_user for share;
  stamp:=clock_timestamp();
  if not found or stamp<window_row.opens_at or stamp>=window_row.closes_at then return false; end if;
  if jsonb_typeof(p_rows) is distinct from 'array' or jsonb_array_length(p_rows) not between 1 and 33
     or pg_column_size(p_rows)>98304 then raise exception 'Invalid 056 envelope'; end if;
  for item in select * from jsonb_array_elements(p_rows) loop
    started:=(item->>'started_at')::timestamptz;
    if started is null or started<window_row.opens_at or started>=window_row.closes_at
       or started>stamp+interval '60 seconds' then return false; end if;
  end loop;
  return cost_audit_056.store(p_user,p_rows);
end $$;
revoke all on function public.billing_record_cost_audit_056(uuid,jsonb) from public,anon,authenticated,service_role;
grant execute on function public.billing_record_cost_audit_056(uuid,jsonb) to service_role;

-- Hourly. Keep a full day of headroom below the 30-day maximum. This function
-- cannot change a user's balance, reservation, usage, allocation or ledger.
create function cost_audit_056.expire()
returns bigint language plpgsql security invoker set search_path=pg_catalog,pg_temp as $$
declare removed bigint;
begin
  update cost_audit_056.pilot set user_id=null
    where user_id is not null and closes_at<=statement_timestamp();
  delete from cost_audit_056.receipts where started_at<=statement_timestamp()-interval '696 hours';
  get diagnostics removed=row_count;
  delete from cost_audit_056.pilot where user_id is null and opens_at<=statement_timestamp()-interval '696 hours';
  return removed;
end $$;
revoke all on function cost_audit_056.expire() from public,anon,authenticated,service_role;

do $post$
declare report record;
begin
  select * into strict report from (
-- after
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
from checks c
-- end after
  ) verification;
  if report.ready is not true or report.receipts<>0 or report.selected_accounts<>0 then raise exception '056 installation failed'; end if;
end $post$;
notify pgrst,'reload schema';
select '056' as migration,true as ready,(select count(*) from cost_audit_056.pilot) as selected_accounts,
  (select count(*) from cost_audit_056.receipts) as receipts;
commit;
