-- Staging only. Read-only. No parameters. Run after the approved 054 translation sample.
-- Anchor to the one previously verified Alder upload. Translation logs have no book id.
-- Owner, time and title are a filter, not proof of chapter or actual display in the browser.
-- The window begins with the verified 053 deployment check before enabling receipts.
-- Keep delivery guard status per group. A group spanning different rules is ineligible.
-- Use a single row per History group, count each debit once, never attribute missing thoughts.
-- The 054 baseline stays frozen. Only a guarded split Ultra reader receipt
-- requesting Medium is checked against full_fee. Never infer the applied
-- rate from the amount, since both prices can round to the same number.
with scope as (
  select timestamptz '2026-12-27 11:29:02+00' as since,
    exists(select 1 from public.billing_events where not livemode)
      and not exists(select 1 from public.billing_events where livemode) as sandbox
), anchor as (
  select j.user_id,l.book_title
  from public.book_preparations j
  join public.usage_logs l on l.usage_id=j.usage_id and l.user_id=j.user_id
    and l.action='analyzeBookStructure' and l.session_id='Book#'||j.job
    and l.credits_cost=j.charged and l.book_title is not null
  where (select sandbox from scope) and j.state='settled' and j.restored_from is null
    and j.source_digest='38d464ecf760723b113fac0c1f56b5d48553b45a2f4bde5f31fd7e084d9e0987'
    and j.finished_at>=timestamptz '2026-12-26 22:45:17+08'
    and j.finished_at<timestamptz '2026-12-26 22:45:18+08'
    and j.charged=26 and j.index_tokens=233690
), target as (
  select * from anchor where (select count(*) from anchor)=1
), window_logs as (
  select l.*,l.action='translate' and l.book_title=t.book_title as sample
  from target t join public.usage_logs l on l.user_id=t.user_id cross join scope s
  where l.created_at>=s.since and l.credits_cost>0
), charges as (
  select w.*,case when session_id like 'Translation#%' then session_id else '@'||w.id end as line,
    (w.session_id ~ '^Translation#[0-9A-Fa-f]{8}(-[0-9A-Fa-f]{4}){3}-[0-9A-Fa-f]{12}$'
      and not exists(select 1 from public.usage_logs x
        where x.user_id=w.user_id and x.session_id=w.session_id and x.credits_cost>0
          and (x.created_at<(select since from scope) or x.action is distinct from w.action
               or x.book_title is distinct from w.book_title))) as exact_line
  from window_logs w where sample
), proofs as (
  select r.*,count(*) over(partition by r.user_id,r.usage_id) as attempts,
    row_number() over(partition by r.user_id,r.usage_id order by r.started_at,r.attempt_id) as pick
  from public.ai_cost_receipts r join target t using(user_id)
  -- An attempt with a different action on the same usage id also makes it ambiguous.
  where r.usage_id is not null
), linked as (
  select c.line,c.created_at,c.credits_cost,c.exact_line,c.model,
    r.mode,r.purpose,r.attempts,r.thought_tokens,r.output_tokens,r.input_tokens,r.cached_tokens,
    r.output_basis,r.baseline,r.zero_fee,r.half_fee,r.full_fee,r.delivery_guard,
    r.source,r.reported_model,r.api_version,r.supplier_version,r.thinking_setting,r.budget,
    r.estimate,r.supplier_nano,r.thought_nano,r.band,
    (a.cost=c.credits_cost and a.uncovered=0 and a.allowance_used+a.bonus_used+a.pack_used=a.cost
      and not exists(select 1 from public.credit_reservations h where h.usage_id=c.usage_id)
      and not exists(select 1 from public.billing_usage_adjustments h where h.usage_log_id=c.id)) as allocated,
    (r.reference_id=c.usage_id and r.action='translate' and r.source in ('sdk','compatible') and c.wallet_version=2
      and r.api_version<>'unknown' and r.thinking_setting<>'unknown'
      and r.started_at>=(select since from scope) and r.model=c.model
      and r.reported_model is distinct from 'unknown' and r.mode in ('core','ultra')
      and r.tariff_version='current-054-v1' and r.output_basis in ('split','included')
      and r.input_tokens=c.input_tokens and r.output_tokens=c.output_tokens
      and r.outcome='output' and not r.conflict and not r.unexpected
      and r.purpose in ('page','fragment') and r.baseline is not null
      and case when r.delivery_guard and r.mode='ultra' and r.model='gemini-3.1-pro-preview'
                 and r.output_basis='split' and r.thinking_setting='medium' and r.budget is null
               then coalesce(r.full_fee,r.baseline) else r.baseline end=c.credits_cost) as current_match
  from charges c left join proofs r on r.user_id=c.user_id and r.usage_id=c.usage_id and r.pick=1
  left join public.credit_usage_allocations a on a.usage_log_id=c.id
    and a.user_id=c.user_id and a.usage_id=c.usage_id
), lines as (
  select to_char(max(created_at) at time zone 'Asia/Shanghai','YYYY-MM-DD HH24:MI:SS') as history_beijing,
    case when count(distinct mode)=1 and count(mode)=count(*) then min(mode) else 'check' end as mode,
    case when count(distinct thinking_setting)=1 and count(thinking_setting)=count(*)
         then min(thinking_setting) else 'check' end as thinking_setting,
    case when count(distinct delivery_guard)=1 and count(delivery_guard)=count(*)
         then bool_and(delivery_guard) end as delivery_guard,
    count(*) as usage_rows,sum(credits_cost) as charged,
    count(*) filter(where not (allocated is true)) as wallet_checks,
    count(*) filter(where attempts is null) as missing,
    count(*) filter(where attempts>1) as repeated,
    sum(case when purpose in ('page','fragment') and attempts=1 then credits_cost else 0 end) as page_credits,
    sum(case when purpose='prefetch' and attempts=1 then credits_cost else 0 end) as prefetch_credits,
    sum(case when purpose='fallback' and attempts=1 then credits_cost else 0 end) as fallback_credits,
    case when bool_and((attempts=1) is true) and count(distinct output_basis)=1 then min(output_basis) end as output_basis,
    case when bool_and((attempts=1) is true) and count(input_tokens)=count(*) then sum(input_tokens) end as input_tokens,
    case when bool_and((attempts=1) is true) and count(cached_tokens)=count(*) then sum(cached_tokens) end as cached_tokens,
    case when bool_and((attempts=1) is true) and count(output_tokens)=count(*) and count(distinct output_basis)=1 then sum(output_tokens) end as reported_output,
    case when bool_and((attempts=1) is true) and count(thought_tokens)=count(*) then sum(thought_tokens) end as thought_tokens,
    case when not bool_and(allocated is true) then 'check_wallet'
      when not bool_and(exact_line is true) then 'check_session'
      when not bool_and((attempts=1) is true) then 'check_attempts'
      when count(distinct delivery_guard)<>1 or count(delivery_guard)<>count(*) then 'check_guard'
      when count(distinct model)>1 or count(distinct mode)>1 or count(distinct output_basis)>1
        or count(distinct source)>1 or count(distinct coalesce(reported_model,''))>1
        or count(distinct api_version)>1 or count(distinct supplier_version)>1
        or count(distinct thinking_setting)>1 or count(distinct coalesce(budget,-1))>1 then 'mixed'
      when bool_or(purpose in ('prefetch','fallback')) then 'includes_automatic'
      when not bool_and(current_match is true) then 'check_receipt'
      when count(thought_tokens)<count(*) or count(full_fee)<count(*) then 'unreported'
      else 'comparable' end as assessment,
    sum(baseline) as prior_charge,sum(zero_fee) as zero_fee,sum(half_fee) as half_fee,sum(full_fee) as full_fee,
    -- Platform costs are estimates. The thought component is included, never added twice.
    case when count(supplier_nano)<>count(*) then 'unknown'
         when bool_and(estimate='standard') then 'standard' else 'partial' end as cost_basis,
    case when bool_and(estimate='standard') and count(supplier_nano)=count(*)
         then round(sum(supplier_nano)/1000000000::numeric,9) end as estimated_usd,
    case when count(thought_nano)=count(*) and bool_and(band not in ('unknown','possible_peak'))
         then round(sum(thought_nano)/1000000000::numeric,9) end as thought_component_usd
  from linked group by line
), summary as (
  select (select count(*) from anchor) as matched_books,
    (select count(*) from lines) as history_lines,
    (select public.get_available_with_holds(t.user_id) from target t) as available_now,
    (select coalesce(sum(credits_cost),0) from window_logs where sample is not true) as other_credits,
    (select count(*) from public.credit_reservations h join target t using(user_id) where h.expires_at>now()) as active_holds,
    -- A dispatch without an id is also unmatched. Never tie it to a book by time alone.
    (select count(*) from public.ai_cost_receipts r join target t using(user_id)
     where r.action='translate' and r.started_at>=(select since from scope)
       and not exists(select 1 from window_logs w where w.user_id=r.user_id and w.usage_id=r.usage_id)) as other_unlinked_attempts
)
select case when not s.sandbox then 'check_staging'
            when b.matched_books<>1 then 'check_book'
            when b.history_lines=0 then 'no_translation' else l.assessment end as result,
  b.*,l.history_beijing,l.mode,l.thinking_setting,l.delivery_guard,l.usage_rows,l.charged,
  case when l.assessment='comparable' then l.charged-l.prior_charge end as thought_credits_added,
  l.page_credits,l.prefetch_credits,l.fallback_credits,
  l.wallet_checks,l.missing,l.repeated,l.input_tokens,l.cached_tokens,l.reported_output,l.output_basis,l.thought_tokens,
  case when l.assessment='comparable' then l.cost_basis end as cost_basis,
  case when l.assessment='comparable' then l.estimated_usd end as estimated_usd,
  case when l.assessment='comparable' then l.thought_component_usd end as thought_component_usd,
  case when l.assessment='comparable' then jsonb_build_array(l.zero_fee,l.half_fee,l.full_fee) end as preview_credits
from scope s cross join summary b left join lines l on true order by history_beijing desc limit 6;
