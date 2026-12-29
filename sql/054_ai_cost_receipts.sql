-- 054 · Staging candidate only. Run the read-only before check on the intended project first.
-- Only numeric usage and a closed vocabulary of codes. No content, debits, wallet triggers or backfill.
begin;
set local lock_timeout='5s';
do $$
begin
  if to_regclass('public.billing_chat_requests') is null
    or to_regclass('public.billing_usage_adjustments') is null
    or to_regclass('public.book_preparations') is null
    or to_regclass('public.book_preparation_blocks') is null
    or to_regclass('public.credit_usage_allocations') is null
    or not exists(select 1 from pg_index i join pg_attribute a on a.attrelid=i.indrelid and a.attnum=i.indkey[0]
      where i.indrelid=to_regclass('public.usage_logs') and a.attname='usage_id' and a.atttypid='uuid'::regtype
        and i.indisunique and i.indisvalid and i.indisready and i.indnkeyatts=1 and i.indpred is null)
    or exists(select 1 from (values ('billing_chat_requests'),('billing_usage_adjustments'),
      ('book_preparations'),('book_preparation_blocks'),('credit_usage_allocations'),('usage_logs')) r(name)
      left join pg_class c on c.oid=to_regclass('public.'||r.name)
      where c.relrowsecurity is not true or c.relkind not in ('r','p'))
    or exists(select 1 from (values
      ('usage_logs','id user_id usage_id action model session_id book_title created_at input_tokens output_tokens credits_cost wallet_version'),
      ('credit_usage_allocations','usage_log_id user_id usage_id cost allowance_used bonus_used pack_used uncovered'),
      ('credit_reservations','usage_id expires_at'),('billing_usage_adjustments','usage_log_id'),
      ('billing_chat_requests','quote_id usage_id user_id state model price_version input_tokens output_tokens cached_tokens thought_tokens tool_tokens input_budget output_budget max_credits measured charged'),
      ('book_preparations','job usage_id user_id state needs_review restored_from input_tokens output_tokens cached_tokens index_tokens analysis_credits analysis_cap completed charged')
    ) spec(relation,fields) cross join lateral unnest(string_to_array(spec.fields,' ')) f(field)
    where not exists(select 1 from pg_attribute a where a.attrelid=to_regclass('public.'||spec.relation)
      and a.attname=f.field and a.attnum>0 and not a.attisdropped))
    or not exists(select 1 from public.billing_events where livemode is false)
    or exists(select 1 from public.billing_events where livemode is true)
    or exists(select 1 from pg_proc where pronamespace='public'::regnamespace and proname='billing_record_ai_cost')
    or exists(select 1 from pg_class where relnamespace='public'::regnamespace and relname like 'ai_cost_%')
    or exists(select 1 from pg_type where typnamespace='public'::regnamespace and typname='ai_cost_receipts')
    or not exists(select 1 from pg_attrdef d join pg_attribute a on a.attrelid=d.adrelid and a.attnum=d.adnum
      where d.adrelid='public.usage_logs'::regclass and a.attname='wallet_version'
      and pg_get_expr(d.adbin,d.adrelid) in ('2','2::smallint'))
    or (select count(*) from pg_trigger where tgrelid='public.usage_logs'::regclass and not tgisinternal
      and tgfoid=to_regprocedure('public.deplete_wallet_on_usage()') and tgenabled in ('O','A'))<>1
  then raise exception '054 requires a clean staging installation through 051 and 053'; end if;
end $$;

create table public.ai_cost_receipts (
  attempt_id uuid primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  started_at timestamptz not null check(isfinite(started_at)),
  received_at timestamptz not null default clock_timestamp(),
  source text not null check(source in ('sdk','compatible','chat','structure','index','repair',
    'query','legacy_index','legacy_query','speech','image','fal','video_start','video_end')),
  action text not null check(action in ('translate', 'podcastScript', 'quickDefinition', 'translateFigureText',
  'analyzeBookStructure', 'extractChapterText', 'extractConcepts', 'videoPrompt', 'chat', 'bookIndex', 'bookQuery',
  'tts', 'podcastAudio', 'generateImage', 'redrawFigureTranslated',
  'videoVeo', 'videoSeedance', 'videoSeedanceFast', 'other')),
  model text not null check(model in ('gemini-3.6-flash', 'gemini-3.1-pro-preview', 'gemini-2.5-flash-lite',
  'deepseek-flash', 'deepseek-v4-pro', 'deepseek-v4-flash',
  'gemini-3.1-flash-image', 'gemini-3-pro-image-preview', 'gemini-3-pro-image',
  'gemini-3.8-flash-tts', 'gemini-embedding-2', 'gemini-embedding-001',
  'dreamina-seedance-2-0-mini-260615', 'dreamina-seedance-2-0-mini', 'dreamina-seedance-2-0-fast',
  'veo-3.1-fast-generate-preview', 'veo-3.1-fast', 'fal-ai/nano-banana-2',
  'gpt-4o-mini', 'gpt-4o', 'claude-haiku', 'claude-sonnet', 'unknown')),
  reported_model text check(reported_model in ('unknown',model) or
    (model<>'unknown' and left(reported_model,length(model)+1)=model||'-'
     and substr(reported_model,length(model)+2) ~ '^[0-9]{1,10}$')),
  mode text not null check(mode in ('core','ultra','fixed','unknown')),
  api_version text not null check(api_version in ('v1','v1beta','interactions_v1','interactions_v1beta',
    'chat_completions_v1','messages_v1','video_v3','image_http','unknown')),
  thinking_setting text not null check(thinking_setting in ('default','disabled','dynamic','budget',
    'minimal','low','medium','high','na','unknown')),
  reference_id uuid, usage_id uuid,
  video_key text check(source in ('video_start','video_end') and video_key ~ '^[0-9a-f]{64}$' or video_key is null),
  ordinal integer check(ordinal between 1 and 4096),
  budget integer check(budget between 0 and 100000000),
  requested_seconds integer check(requested_seconds between 0 and 100000000),
  returned_seconds integer check(returned_seconds between 0 and 100000000),
  requested_size text check(requested_size in ('512','0.5K','1K','2K','4K','720p','1080p','480p')),
  purpose text not null check(purpose in ('page','prefetch','fallback','fragment','direct')),
  outcome text not null check(outcome in ('output','empty','invalid','failed','unknown','accepted','truncated')),
  output_basis text not null check(output_basis in ('na','split','included','unknown')),
  unexpected boolean not null, conflict boolean not null, delivery_guard boolean not null,
  characters integer check(characters between 0 and 100000000),
  cjk_characters integer check(cjk_characters between 0 and characters),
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
  supplier_version text not null check(supplier_version='standard-20261227'),
  tariff_version text not null check(tariff_version='current-054-v1'),
  band text not null check(band in ('promo','standard','long','possible_peak','off_peak','unknown')),
  input_rate integer check(input_rate>=0), cached_rate integer check(cached_rate>=0),
  output_rate integer check(output_rate>=0), media_rate integer check(media_rate>=0),
  supplier_nano bigint check(supplier_nano>=0), thought_nano bigint check(thought_nano>=0),
  cache_saved_nano bigint check(cache_saved_nano>=0),
  estimate text not null check(estimate in ('standard','partial','unknown')),
  baseline integer check(baseline>=1), zero_fee integer check(zero_fee>=1),
  half_fee integer check(half_fee>=1), full_fee integer check(full_fee>=1),
  check((width_px is null)=(height_px is null)),
  check((source in ('index','repair'))=(ordinal is not null)),
  check(source<>'video_end' or video_key is not null),
  check((estimate='unknown')=(supplier_nano is null)),
  check(zero_fee is null and half_fee is null and full_fee is null
    or (baseline is not null and thought_tokens is not null and zero_fee is not null and half_fee is not null
        and full_fee is not null and zero_fee<=half_fee and half_fee<=full_fee
        and baseline=case when output_basis='split' then zero_fee else full_fee end)),
  check(baseline is null or (outcome='output' and not unexpected and not conflict
    and output_basis in ('split','included') and purpose not in ('prefetch','fallback')))
);
comment on table public.ai_cost_receipts is 'DecodEbook private measurements v054. Stabilize missing values as NULL. No authority to debit.';
alter table public.ai_cost_receipts enable row level security;
revoke all on public.ai_cost_receipts from public,anon,authenticated,service_role;
create index ai_cost_usage on public.ai_cost_receipts(user_id,usage_id) where usage_id is not null;
create index ai_cost_received on public.ai_cost_receipts(received_at);
-- Multiple completed polls are one observation, including across devices.
create unique index ai_cost_terminal on public.ai_cost_receipts(user_id,video_key) where source='video_end';

create function public.billing_record_ai_cost(p_user uuid,p_receipt jsonb)
returns boolean language plpgsql security definer set search_path=pg_catalog,pg_temp as $$
declare
  r public.ai_cost_receipts;
  allowed jsonb;
begin
  if p_user is null or jsonb_typeof(p_receipt) is distinct from 'object' or octet_length(p_receipt::text)>8192
  then return false; end if;
  -- Accept only the exact flat schema. Even the privileged caller cannot supply
  -- an owner, a resolved wallet link, a receive timestamp, prose or nested content.
  allowed:=to_jsonb(jsonb_populate_record(null::public.ai_cost_receipts,'{}'::jsonb))-array['user_id','usage_id','received_at'];
  if exists(select 1 from jsonb_each(p_receipt) as x
            where not (allowed ? x.key) or jsonb_typeof(x.value) in ('array','object'))
    or exists(select 1 from jsonb_object_keys(allowed) as k where not (p_receipt ? k))
  then return false; end if;
  r:=jsonb_populate_record(null::public.ai_cost_receipts,p_receipt);
  r.user_id:=p_user;
  r.received_at:=clock_timestamp();
  if r.source='chat' then
    select q.usage_id into r.usage_id from public.billing_chat_requests q
      where q.quote_id=r.reference_id and q.user_id=p_user and r.action='chat' and q.model=r.model;
    if not found then return false; end if;
  elsif r.source in ('structure','index','repair') then
    select j.usage_id into r.usage_id from public.book_preparations j
      where j.job=r.reference_id and j.user_id=p_user;
    if not found then return false; end if;
  elsif r.source in ('legacy_query','legacy_index','query') then
    if r.reference_id is not null then return false; end if;
  else
    -- Other charges are asynchronous. A missing row at write time is not
    -- evidence of a missing debit. Reports must still join on owner AND ID.
    if exists(select 1 from public.usage_logs where usage_id=r.reference_id and user_id<>p_user)
       or exists(select 1 from public.billing_chat_requests where usage_id=r.reference_id)
       or exists(select 1 from public.book_preparations where usage_id=r.reference_id)
      then return false; end if;
    r.usage_id:=r.reference_id;
  end if;
  insert into public.ai_cost_receipts select (r).* on conflict do nothing;
  if found then return true; end if;
  -- A transport retry must not mutate the first record, even on conflicting proof.
  return exists(select 1 from public.ai_cost_receipts a
    where a.user_id=p_user and a.attempt_id=r.attempt_id
      and to_jsonb(a)-'received_at'=to_jsonb(r)-'received_at')
    or (r.source='video_end' and exists(select 1 from public.ai_cost_receipts a
      where a.user_id=p_user and a.source='video_end' and a.video_key=r.video_key
        and a.attempt_id<>r.attempt_id and a.outcome=r.outcome and a.action=r.action
        and a.usage_id is not distinct from r.usage_id));
end $$;
revoke all on function public.billing_record_ai_cost(uuid,jsonb) from public,anon,authenticated,service_role;
grant execute on function public.billing_record_ai_cost(uuid,jsonb) to service_role;
commit;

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
