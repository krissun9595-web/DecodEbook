-- Production 056, operator only, one read-only row. Follow up a matched sample.
-- First settled book and chat in the selected window, even after later usage.
-- Keep unreported counts NULL. An estimate in USD is not an invoice or a debit.
with pilot as (
  select user_id,opens_at,closes_at from cost_audit_056.pilot
  where user_id is not null and opens_at<=now() and now()<closes_at
), book as (
  select b.job,b.analysis_credits,b.charged,b.index_tokens
  from public.book_preparations b join pilot p using(user_id)
  where b.state='settled' and b.created_at>=p.opens_at and b.created_at<p.closes_at
  order by b.finished_at,b.usage_id limit 1
), chat as (
  select q.quote_id,q.charged,q.measured,q.max_credits
  from public.billing_chat_requests q join pilot p using(user_id)
  where q.state='settled' and q.created_at>=p.opens_at and q.created_at<p.closes_at
  order by q.finished_at,q.usage_id limit 1
), r as materialized (
  select a.source,a.reference_id,a.group_key,a.started_at,a.outcome,a.mode,a.band,
    a.input_tokens,a.output_tokens,a.total_tokens,a.thinking_setting,a.output_basis,
    a.cached_tokens,a.cache_miss_tokens,a.thought_tokens,a.tool_tokens,
    a.input_rate,a.cached_rate,a.output_rate,a.estimate,a.supplier_nano,a.conflict,a.unexpected
  from cost_audit_056.receipts a join pilot p using(user_id)
  where a.started_at>=p.opens_at and a.started_at<p.closes_at
    and a.source in ('structure','index','chat','quote_count','query','legacy_query','legacy_index')
), single_quote as (
  -- Never attach an ambiguous retrieval group to one particular answer.
  select group_key from r where source='quote_count' and group_key is not null
  group by group_key having count(*)=1 and bool_or(reference_id=(select quote_id from chat))
), calls as (
  select * from r
  where (source in ('structure','index') and reference_id=(select job from book))
     or (source='chat' and reference_id=(select quote_id from chat))
     or (source in ('query','legacy_query','legacy_index') and group_key in (select group_key from single_quote))
), breakdown as (
  select count(*) as cost_calls,
    count(*) filter(where estimate='partial') as partial_calls,
    count(*) filter(where estimate='unknown') as unknown_calls,
    count(*) filter(where conflict or unexpected) as metadata_issues,
    jsonb_agg(jsonb_build_object(
      'source',source,'outcome',outcome,'mode',mode,'basis',output_basis,'thinking',thinking_setting,
      'input',input_tokens,'cached',cached_tokens,'output',output_tokens,'thought',thought_tokens,
      'tools',tool_tokens,'total',total_tokens,'estimate',estimate,
      'flags',array_remove(array[
        case when band='possible_peak' then 'possible_peak' end,
        case when cached_rate is not null and cached_tokens is null and cache_miss_tokens is null
          then 'cache_not_reported' end,
        case when output_basis='split' and output_rate>0 and thought_tokens is null
          then 'thought_not_reported' end
      ],null),
      'usd',round(supplier_nano/1000000000::numeric,9)
    ) order by started_at,source) filter(where source in ('structure','chat')) as text_costs
  from calls
), vectors as (
  select source,count(*) as attempts,sum(input_tokens) as tokens,
    round(sum(supplier_nano) filter(where estimate='standard')/1000000000::numeric,9) as standard_usd
  from calls where source not in ('structure','chat') group by source
)
select case when not exists(select from pilot) then 'inactive'
            when not exists(select from book) or not exists(select from chat) then 'waiting'
            else 'observed' end as scope,
  (select jsonb_build_object('analysis',analysis_credits,'index',charged-analysis_credits,
    'charged',charged,'index_tokens',index_tokens) from book) as book,
  (select jsonb_build_object('charged',charged,'measured',measured,'max',max_credits) from chat) as chat,
  d.*,(select jsonb_agg(to_jsonb(v) order by source) from vectors v) as vector_costs
from breakdown d;
