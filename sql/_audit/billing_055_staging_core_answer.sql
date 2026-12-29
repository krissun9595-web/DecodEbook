-- Staging only. Inspect the existing 2026-12-28 Core sample without a new chat.
-- The minute and title select the ledger line. Only owner + internal IDs link
-- the evidence. A missing or ambiguous match returns no individual counters.
-- 054 partial USD is a scenario, not a bill. Its stored formula gives no cache
-- discount for an omitted cache count and adds no unreported thought tokens.
with scope as (
  select exists(select 1 from public.billing_events where livemode is false)
     and not exists(select 1 from public.billing_events where livemode is true) as sandbox
), ledger as (
  select l.user_id,l.usage_id,l.id,l.credits_cost
  from public.usage_logs l
  where (select sandbox from scope) and l.action='chat'
    and l.book_title='The Alder Coast Survey'
    and l.created_at >= timestamptz '2026-12-28 11:43:00+08'
    and l.created_at <  timestamptz '2026-12-28 11:44:00+08'
), evidence as (
  select r.*,l.credits_cost,q.charged,q.measured,q.max_credits,q.supplier_microusd,
    (r.input_tokens is not distinct from q.input_tokens and r.output_tokens is not distinct from q.output_tokens
     and r.cached_tokens is not distinct from q.cached_tokens and r.thought_tokens is not distinct from q.thought_tokens
     and r.tool_tokens is not distinct from q.tool_tokens) as counters_agree,
    exists(select 1 from public.credit_usage_allocations a where a.usage_log_id=l.id
      and a.user_id=l.user_id and a.usage_id=l.usage_id and a.cost=l.credits_cost and a.uncovered=0) as allocated,
    vec.supplier_nano as retrieval_nano
  from ledger l
  join public.billing_chat_requests q on q.user_id=l.user_id and q.usage_id=l.usage_id and q.state='settled'
  join public.ai_cost_receipts r on r.user_id=l.user_id and r.usage_id=l.usage_id
    and r.reference_id=q.quote_id and r.source='chat' and r.action='chat'
  join public.ai_retrieval_events d on d.user_id=l.user_id and d.event_id=q.quote_id and d.kind='quoted'
  join public.ai_retrieval_events a on a.user_id=d.user_id and a.operation_key=d.operation_key and a.kind='attempt'
  join public.ai_cost_receipts vec on vec.user_id=a.user_id and vec.attempt_id=a.attempt_id
    and vec.source='query' and vec.action='bookQuery' and vec.outcome='output'
    and vec.estimate='standard' and not vec.conflict
  where (select count(*) from ledger)=1 and r.mode='core' and r.model=q.model
    and (select count(*) from public.ai_retrieval_events e
      where e.user_id=d.user_id and e.operation_key=d.operation_key)=2
), checked as (
  select e.*,array_remove(array[
    case when conflict then 'counter_conflict' end,
    case when not counters_agree then '051_054_mismatch' end,
    case when model='unknown' or reported_model='unknown' then 'unrecognized_model' end,
    case when input_rate is null or output_rate is null then 'rate_unavailable' end,
    case when input_tokens is null or input_tokens=0 or output_tokens is null then 'missing_text_counts' end,
    case when output_basis='unknown' then 'unknown_output_basis' end,
    case when cached_rate is not null and cached_tokens is null and cache_miss_tokens is null then 'cache_not_reported' end,
    case when cached_tokens>0 and cached_rate is null then 'missing_cache_rate' end,
    case when output_basis='split' and output_rate>0 and thought_tokens is null then 'thought_not_reported' end,
    case when coalesce(tool_tokens,0)>0 then 'tool_usage' end,
    case when coalesce(image_tokens,0)+coalesce(audio_tokens,0)>0 then 'media_usage' end,
    case when band='possible_peak' then 'uncertain_rate' end,
    case when unexpected then 'unexpected_usage' end
  ],null) as flags
  from evidence e where (select count(*) from evidence)=1
)
select case
    when not s.sandbox then 'check_staging'
    when (select count(*) from ledger)<>1 then 'check_ledger_match'
    when c.attempt_id is null then 'check_evidence'
    when c.conflict or not c.counters_agree or not c.allocated or c.charged<>c.credits_cost then 'check_consistency'
    else c.estimate end as result,
  (select count(*) from ledger) as matched_lines,c.flags,
  jsonb_build_object('input',c.input_tokens,'output',c.output_tokens,'cached',c.cached_tokens,
    'miss',c.cache_miss_tokens,'thought',c.thought_tokens,'tools',c.tool_tokens,'total',c.total_tokens,
    'thinking',c.thinking_setting,'basis',c.output_basis,'band',c.band,'outcome',c.outcome) as counts,
  c.counters_agree,c.measured,c.charged,c.max_credits,c.allocated,
  c.retrieval_nano/1000000000::numeric as retrieval_usd,
  case when c.estimate='standard' and not c.conflict and c.counters_agree
    then c.supplier_nano/1000000000::numeric end as standard_answer_usd,
  case when c.estimate='partial' and not c.conflict and c.counters_agree
    then c.supplier_nano/1000000000::numeric end as partial_answer_scenario_usd,
  case when c.estimate in ('standard','partial') and not c.conflict and c.counters_agree
    then (c.supplier_nano+c.retrieval_nano)/1000000000::numeric end as combined_scenario_usd,
  abs(c.supplier_nano-1000*c.supplier_microusd)<=500 as agrees_with_051_rounding
from scope s left join checked c on true;
