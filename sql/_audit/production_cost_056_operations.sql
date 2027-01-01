-- 056 · Read-only, operator access. One anonymized row per observed operation.
-- Resolve over the complete retained window BEFORE applying a date filter.
-- Unobserved users, missing acknowledgements and charges without any evidence
-- are outside this sample. Compare with the independent Worker dispatch counters.
-- No raw session, book, user, payment, provider task or quote identifier is returned.
with guard as (
  select to_regclass('public.ai_cost_receipts') is null and to_regclass('public.ai_retrieval_events') is null
    and not exists(select from public.billing_events where livemode is not true)
    and not exists(select from public.payment_reversals where livemode is not true) as compatible
), evidence as materialized (
  select r.*,source not in ('book_count','quote_count','video_count','video_poll','video_end') as cost_call,
    source in ('query','legacy_query','legacy_index') as retrieval
  from cost_audit_056.receipts r where (select compatible from guard)
), hints as (
  -- A search hint alone is never proof of ownership, cancellation or a debit.
  select user_id,group_key,min(reference_id::text) filter(where source='quote_count')::uuid as quote_id,
    count(*) filter(where source='quote_count')>1 or
    count(*) filter(where source in ('query','legacy_query') and outcome='output')>1 as ambiguous
  from evidence where group_key is not null and (retrieval or source='quote_count')
  group by user_id,group_key
), mapped as (
  select e.*,coalesce(h.ambiguous,false) as ambiguous,
    case when source='repair' then 'repair'
         when source in ('book_count','structure','index') then 'book'
         when source in ('video_start','video_end','video_poll','video_inline') then 'video'
         when retrieval and (h.quote_id is null or h.ambiguous) then 'search'
         when retrieval or source in ('chat','quote_count') then 'chat'
         else 'posting' end as kind,
    case when retrieval and not h.ambiguous then h.quote_id
         when not retrieval then reference_id end as target
  from evidence e left join hints h on h.user_id=e.user_id and h.group_key=e.group_key
    and (e.retrieval or e.source='quote_count')
), keyed as (
  select m.*,case when source='video_inline' then 'inline-'||target::text
    when kind in ('search','video') then coalesce(group_key,attempt_id::text)
    else coalesce(target::text,group_key,attempt_id::text) end as op
  from mapped m
), calls as (
  -- Collapse all retries and all index blocks BEFORE looking up a wallet key.
  -- An identical write replay never creates another attempt. A real retry does.
  select user_id,kind,op,min(started_at) as began,max(started_at) as last_call,
    count(*) as observations,count(*) filter(where cost_call) as cost_calls,
    count(*) filter(where source in ('book_count','quote_count','video_count')) as preflights,
    count(*) filter(where source='quote_count') as quote_receipts,
    max(quoted_limit) as quoted_limit,
    count(*) filter(where retrieval) as searches,
    count(*) filter(where source in ('query','legacy_query') and outcome='output') as query_outputs,
    bool_or(source='quote_count' and group_key is not null) as expects_search,
    count(*) filter(where source='chat') as answers,
    count(*) filter(where source='structure') as analyses,
    count(*) filter(where source in ('index','repair')) as index_calls,
    count(*) filter(where source in ('index','repair') and outcome='output') as written_candidates,
    count(distinct ordinal) filter(where source in ('index','repair') and outcome='output') as distinct_blocks,
    sum(input_tokens) filter(where source in ('index','repair') and outcome='output') as block_tokens,
    count(*) filter(where source in ('video_start','video_inline')) as starts,
    count(*) filter(where source in ('video_poll','video_end')) as polls,
    count(*) filter(where source='video_end' and outcome='output') as completion_polls,
    count(*) filter(where source='video_inline' and outcome='output') as inline_clips,
    sum(video_tokens) as inline_tokens,sum(text_tokens) as inline_text_tokens,
    max(returned_seconds) filter(where source in ('video_end','video_inline') and outcome='output') as video_seconds,
    -- Repeated terminal reads belong to the same clip, never sum their units.
    max(clip_price_credits) as clip_price_credits,
    max(requested_size) filter(where source in ('video_start','video_inline')) as requested_video_size,
    max(video_size) as video_size,max(video_fps) as video_fps,
    max(output_tokens) filter(where source='video_end' and outcome='output' and output_tokens>0) as video_completion_tokens,
    count(distinct output_tokens) filter(where source='video_end' and outcome='output')>1
      or count(distinct video_size)>1 or count(distinct video_fps)>1
      or bool_or(source in ('video_start','video_end') and reported_model is not distinct from 'unknown')
      or (bool_or(source='video_start' and model='dreamina-seedance-2-0-mini-260615')
          and bool_or(source='video_end' and outcome='output' and
            (model not in ('dreamina-seedance-2-0-mini-260615','dreamina-seedance-2-0-mini')
             or (reported_model is not null and reported_model<>'dreamina-seedance-2-0-mini-260615'))))
      or count(distinct clip_price_credits)>1 as video_usage_conflict,
    bool_or(source='video_start' and model='dreamina-seedance-2-0-mini-260615') as current_core,
    max(requested_seconds) filter(where source in ('video_start','video_inline')) as requested_seconds,
    max(pricing_seconds) as pricing_seconds,
    sum(image_count) as images, max(pricing_images) as pricing_images,
    count(distinct returned_seconds) filter(where source='video_end' and outcome='output')>1 as duration_conflict,
    count(distinct outcome) filter(where source='video_end')>1 as terminal_conflict,
    count(*) filter(where outcome in ('empty','invalid','truncated','unknown','failed')) as other_outcomes,
    count(*) filter(where outcome in ('output','truncated') and source not in
      ('quote_count','book_count','video_count','index','repair','legacy_index','legacy_query','query','video_poll')) as deliveries,
    count(*) filter(where purpose='page') as pages,
    count(*) filter(where purpose='fragment') as fragments,
    count(*) filter(where purpose='prefetch') as prefetches,
    count(*) filter(where purpose='fallback') as fallbacks,
    count(distinct target) as targets,min(target::text)::uuid as ref,
    bool_or(ambiguous) or count(distinct target)>1 or count(distinct decision) filter(where source='quote_count')>1
      or count(distinct session_hint)>1 as conflicting_link,
    min(decision) filter(where source<>'video_count' or decision<>'dispatched') as decision,min(session_hint::text) as session_hint,
    min(action) filter(where source not in ('video_poll','book_count') and not retrieval) as action,
    count(distinct action) filter(where source not in ('video_poll','book_count') and not retrieval) as actions,
    min(model) filter(where source in ('chat','structure','sdk','compatible','speech','image','fal','video_end','video_inline')
      and outcome in ('output','truncated')) as posted_model,
    min(input_tokens) filter(where source in ('chat','structure','sdk','compatible','video_inline') and outcome in ('output','truncated')) as input_used,
    min(coalesce(output_tokens,video_tokens)) filter(where source in ('chat','structure','sdk','compatible','video_inline') and outcome in ('output','truncated')) as output_used,
    max(cached_tokens) filter(where source in ('chat','structure') and outcome in ('output','truncated','empty')) as cache_used,
    max(thought_tokens) filter(where source='chat' and outcome in ('output','truncated','empty')) as thoughts_used,
    max(cap_credits) as text_cap,
    max(measured_credits) filter(where outcome in ('output','truncated')) as text_measured,
    bool_or(conflict or unexpected) as metadata_issue,
    count(*) filter(where cost_call and estimate='partial') as partial_calls,
    count(*) filter(where cost_call and estimate='unknown') as unknown_calls,
    sum(supplier_nano) filter(where cost_call and estimate='standard') as standard_nano,
    sum(supplier_nano) filter(where cost_call and estimate='partial') as partial_nano,
    sum(supplier_nano) filter(where source in ('index','repair') and estimate='standard') as index_nano,
    sum(supplier_nano) filter(where source in ('index','repair') and estimate='partial') as partial_index_nano,
    sum(supplier_nano) filter(where retrieval and estimate='standard') as retrieval_nano,
    sum(thought_nano) filter(where cost_call) as thought_nano,
    sum(elapsed_ms) as elapsed_ms
  from keyed group by user_id,kind,op
), block_check as (
  -- Equal totals cannot prove that the individual blocks were the right ones.
  select k.user_id,k.kind as block_kind,k.op,
    count(*) filter(where b.tokens is distinct from k.input_tokens or b.ordinal is null
      or b.units is distinct from j.expected[k.ordinal]) as block_issues
  from keyed k join public.book_preparations j on j.job=k.target and j.user_id=k.user_id
  left join public.book_preparation_blocks b on b.job=j.job and b.ordinal=k.ordinal
  where k.source in ('index','repair') and k.outcome='output' and j.state in ('analysis_only','settled')
  group by k.user_id,k.kind,k.op
), resolved as (
  select c.*,
    case when kind='chat' then q.usage_id
         when kind='book' and analyses+index_calls>0 then j.usage_id
         when kind='posting' then ref
         when kind='video' and targets=1 then ref end as usage_id,
    case when kind='chat' then 'chat' when kind in ('book','repair') then 'analyzeBookStructure'
         when kind='search' then 'bookQuery' else action end as expected_action,
    coalesce(j.state,q.state) as task_state,
    case when q.reason in ('expired','cancelled','insufficient','requote','rejected','capped',
      'usage_variance','allocation','transport','usage','upstream','timeout','unknown','no_answer','late_result')
      then q.reason when q.state='quoted' and q.valid_until<=now() then 'expired'
      when q.state='running' and q.hold_until<=now() then 'timeout'
      else j.review_code end as task_reason,
    case when kind='chat' then q.charged when kind='book' then j.charged end as task_charged,
    case when kind='chat' then coalesce(q.max_credits,quoted_limit) when kind='book' and j.restored_from is null then j.analysis_cap+j.index_cap
         when kind='posting' then text_cap end as max_credits,
    case when kind='chat' then q.measured when kind='posting' then text_measured end as measured,
    case when kind='chat' and q.hold_until is not null then q.max_credits
         when kind='book' and j.restored_from is null then j.analysis_cap+j.index_cap
         when kind='posting' then text_cap end as reserved_credits,
    j.analysis_credits,j.index_cap,j.index_tokens,j.completed,cardinality(j.expected) as expected_blocks,
    coalesce(b.block_issues,0) as block_issues,
    j.needs_review,j.restored_from is not null as restored,j.repaired_at is not null as repaired,
    case when kind='chat' and q.state='settled' then
        q.model is distinct from posted_model or q.input_tokens is distinct from input_used
        or q.output_tokens is distinct from output_used or q.cached_tokens is distinct from cache_used
        or q.thought_tokens is distinct from thoughts_used
      when kind='book' and analyses=1 and j.charged>0 then
        j.input_tokens is distinct from input_used or j.output_tokens is distinct from output_used
        or j.cached_tokens is distinct from cache_used
      else false end as task_meter_mismatch,
    case when kind='chat' then q.quote_id is null and exists(select from public.billing_chat_requests x where x.quote_id=c.ref)
         when kind in ('book','repair') then j.job is null and exists(select from public.book_preparations x where x.job=c.ref)
         else false end as foreign_task
  from calls c
  left join block_check b on b.user_id=c.user_id and b.block_kind=c.kind and b.op=c.op
  left join public.billing_chat_requests q on c.kind='chat' and q.user_id=c.user_id and q.quote_id=c.ref
  left join public.book_preparations j on c.kind in ('book','repair') and j.user_id=c.user_id and j.job=c.ref
), unique_keys as (
  select r.*,usage_id is not null and count(*) over(partition by user_id,usage_id)>1 as reused_usage
  from resolved r
), linked as (
  -- There is at most one reference and one own posting per group. A borrowed
  -- reference never includes a different owner's amounts or metadata.
  select r.*,l.id is not null as has_usage,l.wallet_version,
    l.created_at as posted_at,l.credits_cost as logged,a.cost as allocated,
    a.allowance_used,a.bonus_used,a.pack_used,a.uncovered,a.period_start,
    d.reason as adjustment,d.requested as adjusted_from,d.charged as adjusted_to,
    exists(select from public.credit_ledger p where p.user_id=r.user_id and p.type='monthly'
      and p.delta>0 and p.billing_key='settle:'||l.usage_id) as previous_period,
    h.usage_id is not null as held,h.expires_at<=now() as expired_hold,
    r.usage_id is not null and l.id is null and exists(
      select from public.usage_logs x where x.usage_id=r.usage_id and x.user_id<>r.user_id) as foreign_usage,
    case when r.kind='posting' and l.session_id ~ '^[A-Za-z ]+#[0-9A-Fa-f]{8}(-[0-9A-Fa-f]{4}){3}-[0-9A-Fa-f]{12}$'
      then l.session_id end as batch_session,
    -- Equality only, to distinguish reused sessions across books just as History does.
    -- Neither this value nor the session leaves the database.
    case when r.kind='posting' then coalesce(l.book_title,'') end as same_book,
    case when l.id is null then false
      when l.action is distinct from r.expected_action or l.wallet_version is distinct from 2 then true
      when r.kind='chat' then l.session_id is distinct from 'Chat#'||r.usage_id
      when r.kind='book' then l.session_id is distinct from 'Book#'||r.ref
      when r.action='videoUltra' then l.session_id is distinct from 'Video generation#'||r.usage_id
      when l.session_id like 'Chat#%' or l.session_id like 'Book#%' then true
      when r.session_hint is not null and lower(split_part(l.session_id,'#',2)) is distinct from r.session_hint then true
      else false end as invalid_link,
    (r.posted_model is not null and l.model is distinct from r.posted_model) or
      (r.input_used is not null and l.input_tokens is distinct from r.input_used) or
      (r.output_used is not null and l.output_tokens is distinct from r.output_used) as unit_mismatch
  from unique_keys r
  left join public.usage_logs l on not r.reused_usage and l.usage_id=r.usage_id and l.user_id=r.user_id
  left join public.credit_usage_allocations a on a.usage_log_id=l.id and a.user_id=l.user_id and a.usage_id=l.usage_id
  left join public.billing_usage_adjustments d on d.usage_log_id=l.id and d.user_id=l.user_id
  left join public.credit_reservations h on h.usage_id=r.usage_id and h.user_id=r.user_id
), history as (
  -- A missed proof cannot make a partially observed History line look complete.
  -- Only inspect posted sibling batches after resolving an observed session.
  select t.user_id,t.batch_session,t.expected_action,t.same_book,
    count(*) filter(where l.credits_cost>0) as history_batches,
    sum(l.credits_cost) filter(where l.credits_cost>0) as history_credits,
    bool_or(l.model='__partial__' and l.credits_cost=0) as partial_delivery
  from (select distinct user_id,batch_session,expected_action,same_book from linked
        where batch_session is not null and not invalid_link and not reused_usage) t
  join public.usage_logs l on l.user_id=t.user_id and l.session_id=t.batch_session
    and l.action=t.expected_action and coalesce(l.book_title,'')=t.same_book
  group by t.user_id,t.batch_session,t.expected_action,t.same_book
), classified as (
  select l.*,
    foreign_task or foreign_usage or reused_usage or invalid_link or targets>1 or
      (kind='posting' and actions>1) or (kind='video' and (actions>1 or duration_conflict or terminal_conflict)) as invalid_identity,
    case when kind='search' and conflicting_link then 'ambiguous_search'
         when kind='search' then 'no_quote'
         when foreign_task or foreign_usage then 'foreign_reference'
         when kind='video' and targets>1 then 'multiple_video_references'
         when kind='video' and video_usage_conflict then 'conflicting_video_usage'
         when reused_usage then 'reused_usage'
         when invalid_link then 'posting_mismatch'
         when kind='repair' then 'repair'
         when kind='book' and restored then 'restore'
         when kind='book' and repaired then 'analysis_then_repair'
         when kind='book' and task_state='analysis_only' then 'analysis_only'
         when kind='book' and index_cap=0 then 'index_waived'
         when task_reason is not null then task_reason
         when adjustment is not null then adjustment
         when held and expired_hold then 'expired_hold'
         when held then 'held'
         when task_state is not null then task_state
         when decision is not null then decision
         when has_usage and measured>max_credits then 'capped'
         when has_usage then 'posted'
         when kind='video' and completion_polls+inline_clips=0 then 'no_completion'
         else 'no_posting' end as reason,
    -- A zero set by the wallet is evidence. A missing usage row on its own is not.
    case when kind='repair' and task_state is not null
          or has_usage and logged=0 and adjusted_to=0 and not held
          or not has_usage and not held and (restored or task_state='released'
            or (kind='chat' and decision in ('insufficient','unsupported') and task_state is null)
            or (kind='chat' and task_reason in ('no_answer','late_result') and task_charged=0))
         then 'all'
         when kind='book' and (index_cap=0 or repaired or task_state='analysis_only') then 'index' end as waiver
  from linked l
), checked as (
  select c.*,
    case
      when invalid_identity or conflicting_link or metadata_issue or task_meter_mismatch or needs_review or block_issues>0
        or task_state='review' or task_reason in ('timeout','usage_variance') or expired_hold then 'review'
      when kind='search' then 'no_quote'
      when kind='chat' and (quote_receipts>1 or answers>1 or quoted_limit<>max_credits or (expects_search and query_outputs<>1)
        or (task_state is null and (decision='quoted' or answers>0))
        or (task_state is not null and decision is distinct from 'quoted')) then 'review'
      when kind='video' and (starts<>1 or targets<>1 or duration_conflict or terminal_conflict or video_usage_conflict) then 'review'
      when kind in ('book','repair') and task_state is null and (index_calls+analyses>0) then 'review'
      when kind='repair' and distinct_blocks<>written_candidates then 'review'
      when kind='repair' then 'no_debit'
      when has_usage and (held or unit_mismatch or logged is null or logged<0
        or (logged>0 and (allocated is distinct from logged or uncovered is distinct from 0
          or allowance_used::bigint+bonus_used+pack_used is distinct from logged))
        or (logged=0 and (allocated is not null or adjusted_to is distinct from 0))
        or (adjustment is not null and (adjusted_to is distinct from logged or adjusted_from<=logged))
        or (kind='chat' and (task_state is distinct from 'settled' or answers<>1 or deliveries<>1
          or task_charged is distinct from logged or least(measured,max_credits) is distinct from logged))
        or (kind='book' and (task_state not in ('settled','analysis_only','removed') or restored or analyses<>1
          or task_charged is distinct from logged or distinct_blocks<>written_candidates
          or (task_state='settled' and not repaired and
              (distinct_blocks<>expected_blocks or completed<>expected_blocks or block_tokens is distinct from index_tokens))
          or (task_state<>'removed' and logged is distinct from analysis_credits+
             case when task_state='analysis_only' or repaired then 0 else least(index_cap,ceil(index_tokens*0.00006)::int) end)))
        or (kind='video' and (completion_polls+inline_clips=0 or
          (clip_price_credits is not null and coalesce(adjusted_from,logged) is distinct from clip_price_credits)))
        or (kind='posting' and (deliveries<>1 or (measured is not null and max_credits is not null
          and least(measured,max_credits) is distinct from coalesce(adjusted_from,logged))))) then 'review'
      when has_usage and adjustment is not null then 'adjusted'
      when has_usage then 'matched'
      when task_charged>0 or deliveries>0 and not restored and task_state is distinct from 'released'
        and not held and task_state is distinct from 'running' and task_state is distinct from 'indexing'
        and task_state is distinct from 'ready' then 'review'
      when task_reason='expired' or task_state='released' or (restored and task_charged=0)
        or decision in ('insufficient','unsupported','no_dispatch') then 'no_debit'
      when held or task_state in ('running','quoted','analyzing','indexing','ready') then 'pending'
      else 'unlinked' end as result
  from classified c
), attributed as (
  select c.*,case when not invalid_identity and not conflicting_link and
    (result in ('matched','adjusted','no_debit') or
      (kind='chat' and task_reason in ('no_answer','late_result') and task_charged=0
       and quote_receipts=1 and answers=1 and not metadata_issue)) then waiver end as verified_waiver
  from checked c
), lines as (
  -- Group on the actual posted session, action and matching book. A missing
  -- session is one usage. This never multiplies a debit by its proof count.
  select user_id,kind,expected_action as action,
    case when not invalid_identity then coalesce(batch_session,op) else op end as execution,
    same_book,
    min(began) as began,max(last_call) as last_call,max(posted_at) as posted_at,
    count(distinct period_start) as funding_periods,count(*) filter(where previous_period) as previous_period_rows,
    case when bool_or(result='review') then 'review'
         when count(distinct result)>1 then 'mixed' else min(result) end as result,
    array_agg(distinct reason order by reason) as reasons,
    count(*) filter(where has_usage and not invalid_identity) as usage_rows,
    sum(observations) as observations,sum(preflights) as preflights,
    sum(cost_calls) as cost_calls,sum(searches) as searches,sum(answers) as answers,
    sum(analyses) as analyses,sum(index_calls) as index_calls,sum(block_issues) as block_issues,sum(polls) as polls,
    sum(completion_polls) as completion_polls,count(*) filter(where completion_polls+inline_clips>0) as videos,
    sum(inline_clips) as inline_clips,sum(inline_tokens) as inline_tokens,sum(inline_text_tokens) as inline_text_tokens,
    max(video_seconds) filter(where not duration_conflict) as video_seconds,
    max(requested_seconds) as requested_seconds,max(pricing_seconds) as pricing_seconds,
    max(clip_price_credits) filter(where not video_usage_conflict) as clip_price_credits,
    max(requested_video_size) as requested_video_size,
    max(video_size) filter(where not video_usage_conflict) as video_size,
    max(video_fps) filter(where not video_usage_conflict) as video_fps,
    max(video_completion_tokens) filter(where not video_usage_conflict and not invalid_identity
      and not metadata_issue and starts=1) as video_completion_tokens,
    -- Public USD reference on 2026-12-31 for online text-only input.
    -- Keep this scenario out of both the wallet and verified_invoice_usd.
    max(video_completion_tokens * 3.50 / 1000000::numeric) filter(where result='matched' and current_core
      and not video_usage_conflict
      and requested_video_size=video_size and video_size in ('480p','720p')
      and video_seconds=requested_seconds and video_completion_tokens>0) as video_list_usd_20261231,
    sum(images) as images,sum(pricing_images) as pricing_images,
    bool_or(case when clip_price_credits is not null then (video_seconds<>requested_seconds or video_size<>requested_video_size)
      when pricing_seconds is not null then (video_seconds<>pricing_seconds or requested_seconds<>pricing_seconds)
      when pricing_images is not null then images<>pricing_images end) as unit_difference,
    sum(pages) as pages,sum(fragments) as fragments,sum(prefetches) as prefetches,sum(fallbacks) as fallbacks,
    sum(other_outcomes) as other_outcomes,sum(elapsed_ms) as elapsed_ms,
    count(*) filter(where held) as holds,
    count(*) filter(where measured>max_credits) as capped_batches,
    count(*) filter(where adjustment is not null) as adjustments,
    sum(adjusted_from-adjusted_to) filter(where result='adjusted') as adjustment_credits,
    sum(max_credits) as max_credits,sum(reserved_credits) as reserved_credits,sum(measured) as measured,
    sum(logged) filter(where not invalid_identity) as charged,
    count(*) filter(where logged>0 and not invalid_identity) as charged_batches,
    sum(allocated) filter(where not invalid_identity) as allocated,
    sum(allowance_used) filter(where not invalid_identity) as monthly_or_free,
    sum(bonus_used) filter(where not invalid_identity) as bonus,
    sum(pack_used) filter(where not invalid_identity) as pack,
    case when sum(cost_calls)=0 then 'excluded'
         when sum(unknown_calls)=sum(cost_calls) then 'unknown'
         when sum(unknown_calls+partial_calls)>0 then 'partial'
         else 'standard' end as cost_status,
    sum(partial_calls) as partial_calls,sum(unknown_calls) as unknown_calls,
    sum(standard_nano)/1000000000::numeric as standard_usd,
    sum(partial_nano)/1000000000::numeric as partial_scenario_usd,
    (sum(coalesce(standard_nano,0)+coalesce(partial_nano,0))
      filter(where standard_nano is not null or partial_nano is not null))/1000000000::numeric as estimated_subtotal_usd,
    sum(thought_nano)/1000000000::numeric as thought_component_usd,
    sum(retrieval_nano)/1000000000::numeric as retrieval_component_usd,
    sum(index_nano)/1000000000::numeric as index_component_usd,
    sum(case verified_waiver when 'all' then standard_nano when 'index' then index_nano end)
      /1000000000::numeric as platform_standard_usd,
    sum(case verified_waiver when 'all' then partial_nano when 'index' then partial_index_nano end)
      /1000000000::numeric as platform_partial_scenario_usd,
    sum(standard_nano) filter(where verified_waiver is null and result in ('no_quote','unlinked','review'))
      /1000000000::numeric as unresolved_standard_usd,
    sum(partial_nano) filter(where verified_waiver is null and result in ('no_quote','unlinked','review'))
      /1000000000::numeric as unresolved_partial_scenario_usd
  from attributed group by user_id,kind,expected_action,
    case when not invalid_identity then coalesce(batch_session,op) else op end,same_book
), reviewed as (
  select l.*,h.history_batches,h.history_credits,h.partial_delivery,
    h.history_batches-l.charged_batches as missing_batches
  from lines l left join history h on l.kind='posting' and h.user_id=l.user_id and h.batch_session=l.execution
    and h.expected_action=l.action and h.same_book=l.same_book
)
select case when not compatible then 'check_environment'
    when missing_batches<>0 or (history_credits is not null and history_credits is distinct from charged) then 'review'
    else coalesce(l.result,'waiting') end as result,
  (began at time zone 'UTC')::date as first_day_utc,(last_call at time zone 'UTC')::date as last_day_utc,
  (posted_at at time zone 'UTC')::date as last_posted_day_utc,
  kind,action,reasons,observations,preflights,cost_calls,searches,answers,analyses,index_calls,block_issues,
  polls,completion_polls,inline_clips,inline_tokens,inline_text_tokens,videos,requested_seconds,video_seconds,pricing_seconds,clip_price_credits,
  requested_video_size,video_size,video_fps,video_completion_tokens,video_list_usd_20261231,
  images,pricing_images,unit_difference,
  pages,fragments,prefetches,fallbacks,other_outcomes,elapsed_ms,
  usage_rows,history_batches,history_credits,missing_batches,partial_delivery,funding_periods,previous_period_rows,
  holds,capped_batches,adjustments,adjustment_credits,max_credits,reserved_credits,measured,
  charged,allocated,monthly_or_free,bonus,pack,
  cost_status,partial_calls,unknown_calls,standard_usd,partial_scenario_usd,estimated_subtotal_usd,
  thought_component_usd,retrieval_component_usd,index_component_usd,platform_standard_usd,
  platform_partial_scenario_usd,unresolved_standard_usd,unresolved_partial_scenario_usd,null::numeric as verified_invoice_usd
from guard left join reviewed l on true order by began desc,kind,action;
