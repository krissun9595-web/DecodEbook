-- Staging only, read-only. All attempts, including failures, repairs and prefetch.
-- UTC day of dispatch. For the bill, use the billing export's timezone for the same window.
-- Do not add thought_tokens to output_tokens if output_basis='included'.
-- A subtotal can be incomplete. Missing inputs, fees or thoughts are not reported as zero.
with guard as (
  select exists(select 1 from public.billing_events where livemode is false)
     and not exists(select 1 from public.billing_events where livemode is true) as sandbox_only
), actual as (
  select r.*,l.id as linked,
    l.credits_cost>0 and r.outcome in ('empty','invalid','failed') and r.source not in ('index','repair','video_start') as check_charge
  from public.ai_cost_receipts r
  left join public.usage_logs l on l.user_id=r.user_id and l.usage_id=r.usage_id
  where (select sandbox_only from guard)
)
select case when not g.sandbox_only then 'check_staging'
            when count(r.attempt_id)=0 then 'no_receipts' else 'observed' end as result,
  (r.started_at at time zone 'UTC')::date as day_utc,
  r.source,r.action,r.mode,r.model,r.reported_model,r.band,r.output_basis,r.purpose,r.supplier_version,r.delivery_guard,r.api_version,r.thinking_setting,r.budget,
  count(r.attempt_id) as attempts,
  count(*) filter(where r.outcome='output') as with_output,
  count(*) filter(where r.outcome not in ('output','accepted')) as other_outcome,
  count(*) filter(where r.check_charge) as check_charge,
  count(*) filter(where r.usage_id is not null and r.linked is null
    and r.source not in ('index','repair','video_start') and r.outcome='output') as no_matching_charge,
  count(*) filter(where r.conflict or r.unexpected or r.model='unknown' or r.reported_model='unknown') as check_usage,
  count(*) filter(where r.output_basis in ('split','included') and r.thought_tokens is null) as missing_thoughts,
  count(*) filter(where r.thought_tokens=0) as explicit_zero,
  count(*) filter(where r.output_basis in ('split','included') and r.cached_tokens is null) as cache_unreported,
  sum(r.input_tokens) as input_tokens,sum(r.cached_tokens) as cached_tokens,
  sum(r.output_tokens) as reported_output,sum(r.thought_tokens) as thoughts,
  sum(case when not r.conflict and r.output_basis='included' then r.output_tokens
           when not r.conflict and r.output_basis='split' then r.output_tokens::bigint+r.thought_tokens end) as output_including_thoughts,
  sum(r.tool_tokens) as tools,sum(r.image_tokens) as image_tokens,sum(r.audio_tokens) as audio_tokens,
  sum(r.image_count) as returned_images,count(r.width_px) as sizes_observed,
  count(*) filter(where r.image_count=1 and r.width_px is null) as size_unknown,
  sum(r.characters) as characters,sum(r.requested_seconds) as requested_seconds,
  sum(r.returned_seconds) as returned_seconds,
  count(*) filter(where r.estimate='standard') as estimated,
  count(*) filter(where r.estimate='partial') as partial,
  count(*) filter(where r.estimate='unknown') as unknown_cost,
  sum(r.supplier_nano) filter(where r.estimate='standard') / 1000000000::numeric as estimated_usd,
  sum(r.supplier_nano) filter(where r.estimate='partial') / 1000000000::numeric as partial_usd,
  sum(r.thought_nano)/1000000000::numeric as thought_component_usd,
  sum(r.cache_saved_nano)/1000000000::numeric as cache_saved_usd
from guard g left join actual r on true
group by g.sandbox_only,day_utc,r.source,r.action,r.mode,r.model,r.reported_model,r.band,r.output_basis,r.purpose,r.supplier_version,r.delivery_guard,r.api_version,r.thinking_setting,r.budget
order by day_utc,r.action,r.mode,r.source,r.purpose;
