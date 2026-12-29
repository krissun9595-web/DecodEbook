-- Staging only, read-only. First upload of the exact Qingwan-053.txt fixture.
-- Never infer an identity from a title. If there are zero or multiple jobs,
-- return counts only. A changed line ending can also explain zero matches.
-- Current balance is a live snapshot. Later account activity can change it.
-- The separate Chat and Translation entries have titles, without a book ID.
-- These are candidates for this owner after this upload. Compare with the UI.
with sample as (
  select j.* from public.book_preparations j
  where j.source_digest = '2d7d5b884edcfa0d79aa40705320ad05bafa5f5d57083e7698f34e024faff746'
), totals as (
  select count(*) as jobs, count(distinct user_id) as owners from sample
), detail as (
  select j.*, b.id is not null and b.is_text
           and encode(sha256(convert_to(b.content,'UTF8')),'hex')=j.source_digest as book_matches,
         p.job is not null as temporary_input,
         h.usage_id is not null as reservation_remains,
         l.credits_cost as logged, l.book_title, a.cost as allocated, a.uncovered,
         x.blocks, x.checked_blocks, x.passages, x.tokens,
         least(j.index_cap,ceil(x.tokens*0.00006)::int) as full_index_fee
  from sample j join totals t on t.jobs=1
  left join public.user_books b on b.user_id=j.user_id and b.id=j.book_id
  left join public.book_preparation_inputs p on p.job=j.job
  left join public.credit_reservations h on h.usage_id=j.usage_id and h.user_id=j.user_id
  left join public.usage_logs l on l.user_id=j.user_id and l.usage_id=j.usage_id
    and l.action='analyzeBookStructure' and l.session_id='Book#'||j.job
  left join public.credit_usage_allocations a on a.user_id=j.user_id and a.usage_id=j.usage_id
    and a.usage_log_id=l.id
  cross join lateral (
    select count(*) as blocks, sum(k.tokens) as tokens, sum(k.units) as passages,
           count(*) filter(where k.units=j.expected[k.ordinal]
             and k.checksum=encode(sha256(k.payload),'hex')) as checked_blocks
    from public.book_preparation_blocks k where k.job=j.job
  ) x
), translation_lines as (
  -- Credit History groups current-page batches and prefetch by session.
  -- The timestamp on the displayed line is the time of its last paid batch.
  select max(l.created_at) as displayed_at, sum(l.credits_cost) as cost,
         count(*) filter(where (a.cost=l.credits_cost and a.uncovered=0
           and h.usage_id is null) is not true) as issues
  from detail d join public.usage_logs l on l.user_id=d.user_id and l.book_title=d.book_title
    and l.created_at>=d.finished_at and l.session_id like 'Translation#%' and l.credits_cost>0
  left join public.credit_usage_allocations a on a.user_id=l.user_id and a.usage_id=l.usage_id
    and a.usage_log_id=l.id
  left join public.credit_reservations h on h.user_id=l.user_id and h.usage_id=l.usage_id
  group by l.session_id
), related_translation as (
  select count(*) as lines, coalesce(sum(cost),0) as credits, coalesce(sum(issues),0) as issues,
         (select jsonb_agg(jsonb_build_array(to_char(x.displayed_at at time zone 'Asia/Shanghai',
             'YYYY-MM-DD HH24:MI:SS'),x.cost) order by x.displayed_at,x.cost)
          from (select displayed_at,cost from translation_lines order by displayed_at,cost limit 6) x) as first_six
  from translation_lines
), related_chat as (
  select count(*) as title_matches, sum(l.credits_cost) as credits,
         max(l.created_at) as last_at,
         case when count(*)=1 then max(case r.model
           when 'gemini-3.6-flash' then 'Core'
           when 'gemini-3.1-pro-preview' then 'Ultra' else 'other' end) end as mode,
         case when count(*)=1 then max(r.input_tokens) end as input_tokens,
         case when count(*)=1 then max(r.cached_tokens) end as cached_tokens,
         case when count(*)=1 then max(r.output_tokens) end as output_tokens,
         count(*) filter(where (r.state='settled' and r.charged=l.credits_cost
           and r.charged=least(r.measured,r.max_credits)
           and a.cost=l.credits_cost and a.uncovered=0 and h.usage_id is null) is not true) as issues
  from detail d join public.usage_logs l on l.user_id=d.user_id and l.action='chat'
    and l.book_title=d.book_title and l.created_at>=d.finished_at
  left join public.billing_chat_requests r on r.user_id=l.user_id and r.usage_id=l.usage_id
  left join public.credit_usage_allocations a on a.user_id=l.user_id and a.usage_id=l.usage_id
    and a.usage_log_id=l.id
  left join public.credit_reservations h on h.user_id=l.user_id and h.usage_id=l.usage_id
)
select t.jobs, t.owners, d.state, d.book_matches,
       to_char(d.finished_at at time zone 'Asia/Shanghai','YYYY-MM-DD HH24:MI:SS') as finished_beijing,
       d.analysis_credits, d.charged-d.analysis_credits as index_credits, d.charged, d.logged, d.allocated,
       d.input_tokens as analysis_input, d.cached_tokens as analysis_cached, d.output_tokens as analysis_output,
       d.checked_blocks, d.passages, d.index_tokens, d.needs_review,
       d.reservation_remains, d.temporary_input,
       case when d.user_id is not null then public.get_available_with_holds(d.user_id) end as available_now,
       case when d.user_id is not null then (select count(*) from public.credit_reservations h
         where h.user_id=d.user_id and h.expires_at>now()) end as active_holds_now,
       (d.state='settled' and d.book_matches and d.finished_at is not null
        and d.restored_from is null and d.repaired_at is null and not d.needs_review
        and d.completed=cardinality(d.expected) and d.blocks=d.completed and d.checked_blocks=d.blocks
        and d.tokens=d.index_tokens and d.tokens<=d.index_budget
        and d.charged=d.analysis_credits+d.full_index_fee and d.charged=d.logged
        and d.allocated=d.charged and d.uncovered=0
        and not d.reservation_remains and not d.temporary_input) is true as full_upload_ok,
       case when d.logged is not null then jsonb_build_object(
          'count',c.title_matches, 'credits',c.credits, 'issues',c.issues,
          'mode',c.mode, 'input',c.input_tokens, 'cached',c.cached_tokens, 'output',c.output_tokens,
          'last_beijing',to_char(c.last_at at time zone 'Asia/Shanghai','YYYY-MM-DD HH24:MI:SS')
       ) end as same_title_chats_since_upload,
       case when d.logged is not null then jsonb_build_object(
          'count',tr.lines, 'credits',tr.credits, 'issues',tr.issues, 'first_six_beijing',tr.first_six
       ) end as same_title_translations_since_upload
from totals t left join detail d on true cross join related_chat c cross join related_translation tr;
