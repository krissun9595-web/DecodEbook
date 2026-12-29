-- Staging only. Read-only, no parameters. One row per action, mode and delivery setting, never returns account identifiers.
-- Scope begins at the earliest observed dispatch, not the installation of the migration.
-- Sessions crossing that boundary are excluded. All attempts and platform costs are in the companion costs query.
-- The replay requires exact owner, charged entry, wallet allocation and stable History identifiers.
-- A session may contain several calls. Keep current per-call rounding and then sum the charges.
with guard as (
  select exists(select 1 from public.billing_events where livemode is false)
     and not exists(select 1 from public.billing_events where livemode is true) as sandbox_only
), evidence as (
  select r.* from public.ai_cost_receipts r where (select sandbox_only from guard)
), earliest as (
  select min(started_at) as first_call from evidence
), calls as (
  select r.*,count(*) over(partition by user_id,usage_id) as attempts,
         row_number() over(partition by user_id,usage_id order by started_at,attempt_id) as pick
  from evidence r
  where r.usage_id is not null and r.source not in ('video_start','index','repair')
), blocks as (
  select user_id,usage_id,count(*) as n,count(distinct ordinal) as distinct_blocks,
         sum(input_tokens) as tokens,
         bool_and(outcome='output' and not conflict and input_tokens is not null) as valid
  from evidence where source='index' group by user_id,usage_id
), lines as (
  -- Include every member of a session that had activity after the first receipt.
  select l.*,
    case when nullif(l.session_id,'') is null then '@'||l.id else '#'||l.session_id end as line,
    l.created_at < e.first_call as earlier
  from public.usage_logs l cross join earliest e
  where e.first_call is not null and l.wallet_version=2 and l.action is distinct from 'creditCarryover'
    and (l.created_at>=e.first_call or exists(
      select 1 from public.usage_logs x where x.user_id=l.user_id and x.session_id=l.session_id
        and l.session_id<>'' and x.created_at>=e.first_call and x.wallet_version=2))
), linked as (
  select l.user_id,l.line,l.action,l.earlier,l.credits_cost,l.book_title,l.model,
    r.mode,r.tariff_version,r.delivery_guard,r.purpose,r.outcome,r.source,r.baseline,r.thought_tokens,
    r.supplier_version,r.reported_model,r.output_basis,r.thought_nano,r.band,
    r.api_version,r.thinking_setting,r.budget,
    r.attempt_id is null as missing,r.attempts>1 as duplicate,
    (l.session_id ~ '^[^#]+#[0-9A-Fa-f]{8}(-[0-9A-Fa-f]{4}){3}-[0-9A-Fa-f]{12}$') as stable,
    r.usage_id=l.usage_id and a.usage_log_id=l.id and a.cost=l.credits_cost and a.uncovered=0
      and a.allowance_used+a.bonus_used+a.pack_used=l.credits_cost
      and not exists(select 1 from public.billing_usage_adjustments x where x.usage_log_id=l.id)
      and not exists(select 1 from public.credit_reservations h where h.usage_id=l.usage_id)
      and l.model=r.model and l.action=r.action and l.input_tokens=r.input_tokens and l.output_tokens=r.output_tokens
      and not r.conflict and not r.unexpected and r.reported_model is distinct from 'unknown'
      and r.api_version<>'unknown' and r.thinking_setting<>'unknown'
      and r.output_basis in ('split','included') and r.mode<>'unknown'
      and r.baseline is not null and r.outcome='output' and r.purpose not in ('prefetch','fallback')
      and case
          when r.source='chat' then
            q.state='settled' and q.price_version='chat-052-hybrid-rag-v1'
            and q.quote_id=r.reference_id and l.session_id='Chat#'||q.usage_id
            and q.model=r.model and q.input_tokens=r.input_tokens and q.output_tokens=r.output_tokens
            and q.thought_tokens is not distinct from r.thought_tokens
            and q.cached_tokens is not distinct from r.cached_tokens and q.tool_tokens is not distinct from r.tool_tokens
            and q.measured=r.baseline and q.charged=l.credits_cost and least(q.max_credits,r.baseline)=l.credits_cost
            and q.input_tokens<=q.input_budget and q.output_tokens::bigint+coalesce(q.thought_tokens,0)<=q.output_budget
          when r.source='structure' then
            j.job=r.reference_id and j.state='settled' and not j.needs_review and j.restored_from is null
            and l.session_id='Book#'||j.job and j.charged=l.credits_cost
            and j.input_tokens=r.input_tokens and j.output_tokens=r.output_tokens
            and j.cached_tokens is not distinct from r.cached_tokens and j.analysis_credits=least(j.analysis_cap,r.baseline)
            and b.valid and b.tokens=j.index_tokens and b.n=b.distinct_blocks and b.n=j.completed
          when r.source in ('sdk','compatible') then
            r.reference_id=l.usage_id and r.action<>'chat'
            -- baseline is the pre-trial 054 tariff even on Medium receipts.
            and case when r.action='translate' and r.delivery_guard and r.mode='ultra'
                     and r.model='gemini-3.1-pro-preview' and r.output_basis='split'
                     and r.thinking_setting='medium' and r.budget is null
                then coalesce(r.full_fee,r.baseline) else r.baseline end=l.credits_cost
            and (r.action<>'translate' or (l.session_id like 'Translation#%' and r.purpose in ('page','fragment')))
          else false end as consistent,
    case when r.source='chat' then q.max_credits when r.source='structure' then j.analysis_cap end as ceiling,
    case when r.source='structure' then j.charged-j.analysis_credits else 0 end as fixed,
    r.zero_fee,r.half_fee,r.full_fee
  from lines l
  left join calls r on r.user_id=l.user_id and r.usage_id=l.usage_id and r.pick=1
  left join public.credit_usage_allocations a on a.usage_log_id=l.id and a.user_id=l.user_id and a.usage_id=l.usage_id
  left join public.billing_chat_requests q on q.user_id=l.user_id and q.usage_id=l.usage_id and r.source='chat'
  left join public.book_preparations j on j.user_id=l.user_id and j.usage_id=l.usage_id and r.source='structure'
  left join blocks b on b.user_id=l.user_id and b.usage_id=l.usage_id
), per_line as (
  -- Historical client labels are unrestricted. Never echo arbitrary action text.
  select case when count(distinct action)>1 then 'mixed'
    when min(action) in ('translate', 'podcastScript', 'quickDefinition', 'translateFigureText',
        'analyzeBookStructure', 'extractChapterText', 'extractConcepts', 'videoPrompt', 'chat', 'bookIndex', 'bookQuery',
        'tts', 'podcastAudio', 'generateImage', 'redrawFigureTranslated',
        'videoVeo', 'videoSeedance', 'videoSeedanceFast') then min(action)
    else 'other' end as action,
    case when count(distinct mode)>1 then 'mixed' else coalesce(min(mode),'unknown') end as mode,
    case when count(distinct delivery_guard)=1 then bool_or(delivery_guard) end as delivery_guard,
    count(*) as calls,sum(credits_cost) as charged,
    case
      when bool_or(missing) then 'missing'
      when bool_or(duplicate) then 'duplicate'
      when bool_or(earlier) or not bool_and(stable is true) then 'inexact'
      when count(distinct action)>1 or count(distinct mode)>1 or count(distinct model)>1
        or count(distinct source)>1 or count(distinct output_basis)>1 or count(distinct supplier_version)>1
        or count(distinct api_version)>1 or count(distinct thinking_setting)>1 or count(distinct coalesce(budget,-1))>1
        or count(distinct coalesce(reported_model,''))>1 or count(distinct delivery_guard)>1 or count(distinct tariff_version)>1 or count(distinct book_title)>1
        or (count(book_title)>0 and count(book_title)<count(*)) then 'mixed'
      when bool_or(purpose in ('prefetch','fallback')) then 'automatic'
      when bool_or(outcome<>'output') then 'check_delivery'
      when bool_or(source in ('image','speech','video_end','fal')
        or action in ('quickDefinition','translateFigureText')) then 'fixed'
      when not bool_and(consistent is true) then 'check_receipt'
      when bool_or(thought_tokens is null or zero_fee is null or half_fee is null or full_fee is null) then 'unknown'
      else 'compared' end as class,
    -- Only include a component when all members have a definite thought
    -- rate. Unknown cache usage can affect input cost but not that rate.
    case when bool_and(thought_nano is not null and band not in ('unknown','possible_peak'))
         then sum(thought_nano) end as priced_thoughts,
    bool_and(output_basis='split') as separated,
    sum(least(zero_fee,ceiling)+fixed) as zero_charge,
    sum(least(half_fee,ceiling)+fixed) as half_charge,
    sum(least(full_fee,ceiling)+fixed) as full_charge,
    bool_or(full_fee>ceiling) as capped
  from linked group by user_id,line
), summary as (
  select action,mode,delivery_guard,count(*) as groups,sum(calls) as usage_rows,
    count(*) filter(where class='missing') as missing,
    count(*) filter(where class='duplicate') as duplicate,
    count(*) filter(where class='inexact') as inexact_group,
    count(*) filter(where class='mixed') as mixed,
    count(*) filter(where class='automatic') as prefetch_or_fallback,
    count(*) filter(where class='check_delivery') as check_delivery,
    count(*) filter(where class='fixed') as fixed,
    count(*) filter(where class='check_receipt') as check_receipt,
    count(*) filter(where class='unknown') as unknown_thoughts,
    count(*) filter(where class='compared') as compared,
    round(100.0 * count(*) filter(where class='compared') / count(*),2) as compared_pct,
    round(100.0 * count(*) filter(where class='unknown') / count(*),2) as unknown_thoughts_pct,
    count(priced_thoughts) filter(where class='compared') as thought_priced_groups,
    sum(priced_thoughts) filter(where class='compared') / 1000000000::numeric as thought_component_usd,
    -- Included reasoning is already in the output used by the wallet. This
    -- is a cost component only. It is not foregone revenue or a refund.
    sum(case when separated then priced_thoughts else 0 end)
      filter(where class='compared' and priced_thoughts is not null)
      / 1000000000::numeric as outside_baseline_thought_usd,
    sum(charged) filter(where class='compared') as actual_credits,
    sum(zero_charge) filter(where class='compared') as zero_credits,
    sum(half_charge) filter(where class='compared') as half_credits,
    sum(full_charge) filter(where class='compared') as full_credits,
    percentile_disc(0.5) within group(order by full_charge-charged) filter(where class='compared') as delta_p50,
    percentile_disc(0.95) within group(order by full_charge-charged) filter(where class='compared') as delta_p95,
    count(*) filter(where class='compared' and capped) as capped_full,
    count(*) filter(where class='compared' and action='translate' and
        ((mode='core' and full_charge>3) or (mode='ultra' and full_charge>15))) as above_page_estimate
  from per_line group by action,mode,delivery_guard
)
select case when not g.sandbox_only then 'check_staging'
            when e.first_call is null then 'no_receipts'
            when s.groups is null then 'no_usage'
            else 'preview_only' end as result,
  e.first_call,s.*,
  case when s.action='translate' and s.mode in ('core','ultra')
    then round(100.0 * s.above_page_estimate / nullif(s.compared,0),2) end as above_page_pct
from guard g cross join earliest e left join summary s on true order by action,mode,delivery_guard;
