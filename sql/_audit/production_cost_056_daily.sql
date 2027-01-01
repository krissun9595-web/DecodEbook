-- 056 · Operator only. Read-only, UTC dispatch day, all retained attempts.
-- Use production_cost_056_operations.sql separately for debits. Never sum
-- credits across physical invocations or treat preflight/polls as generations.
-- One daily row per comparable meter. Missing measurements remain NULL.
with guard as (
  select to_regclass('public.ai_cost_receipts') is null and to_regclass('public.ai_retrieval_events') is null
    and not exists(select from public.billing_events where livemode is not true)
    and not exists(select from public.payment_reversals where livemode is not true) as compatible
), observations as (
  select r.*,(started_at at time zone 'UTC')::date as day_utc,
    source not in ('book_count','quote_count','video_count','video_poll','video_end') as cost_call
  from cost_audit_056.receipts r where (select compatible from guard)
), daily as (
  select day_utc,source,action,mode,model,reported_model,api_version,purpose,
    thinking_setting,output_basis,supplier_version,band,input_rate,cached_rate,output_rate,media_rate,
    count(*) as received,
    count(*) filter(where source in ('book_count','quote_count','video_count')) as preflights,
    count(*) filter(where source in ('video_poll','video_end')) as polls,
    count(*) filter(where cost_call) as cost_calls,
    count(*) filter(where outcome='output') as outputs,
    count(*) filter(where outcome='accepted') as accepted,
    count(*) filter(where outcome='failed') as failed,
    count(*) filter(where outcome='unknown') as unknown_outcome,
    count(*) filter(where outcome='empty') as empty,
    count(*) filter(where outcome='invalid') as invalid,
    count(*) filter(where outcome='truncated') as truncated,
    count(*) filter(where conflict or unexpected) as inspect_metadata,
    sum(elapsed_ms) as elapsed_ms,
    percentile_disc(0.95) within group(order by elapsed_ms) as p95_ms,
    sum(counted_tokens) as preflight_tokens,
    sum(input_tokens) filter(where cost_call) as input_tokens,
    sum(cached_tokens) filter(where cost_call) as cached_tokens,
    sum(cache_miss_tokens) filter(where cost_call) as cache_miss_tokens,
    sum(output_tokens) filter(where cost_call) as reported_output_tokens,
    sum(thought_tokens) filter(where cost_call) as thought_tokens,
    sum(tool_tokens) filter(where cost_call) as tool_tokens,
    count(*) filter(where output_basis in ('included','split') and cached_tokens is null) as cache_not_reported,
    count(*) filter(where output_basis in ('included','split') and thought_tokens is null) as thought_not_reported,
    sum(characters) as requested_characters,sum(cjk_characters) as cjk_characters,
    sum(audio_tokens) as audio_tokens,sum(image_tokens) as image_tokens,sum(image_count) as image_count,
    sum(video_tokens) as video_output_tokens,sum(text_tokens) as video_text_tokens,
    sum(requested_seconds) filter(where source in ('video_start','video_inline')) as requested_video_seconds,
    count(*) filter(where cost_call and estimate='standard') as standard_calls,
    count(*) filter(where cost_call and estimate='partial') as partial_calls,
    count(*) filter(where cost_call and estimate='unknown') as unknown_calls,
    sum(supplier_nano) filter(where cost_call and estimate='standard')/1000000000::numeric as standard_usd,
    sum(supplier_nano) filter(where cost_call and estimate='partial')/1000000000::numeric as partial_scenario_usd,
    sum(thought_nano) filter(where cost_call)/1000000000::numeric as thought_component_usd,
    sum(cache_saved_nano) filter(where cost_call)/1000000000::numeric as cache_saving_usd,
    null::numeric as verified_invoice_usd
  from observations group by day_utc,source,action,mode,model,reported_model,api_version,purpose,
    thinking_setting,output_basis,supplier_version,band,input_rate,cached_rate,output_rate,media_rate
)
select case when not compatible then 'check_environment' when day_utc is null then 'waiting' else 'observed' end as result,
  case when source='video_end' then 'video_poll' else source end as coverage_source,
  d.* from guard left join daily d on true order by day_utc desc,source,action,mode,model,band;
