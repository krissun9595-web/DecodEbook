-- Staging · after one upload of Alder-Coast-053.epub. Read only. No parameters.
-- The digest here identifies extracted text, not the compressed EPUB file.
-- No private IDs, titles, passages, vectors or user prompts in the result.
-- Multiple jobs or owners require individual review, never combine balances.
with matches as (
  select j.* from public.book_preparations j
  where j.source_digest='38d464ecf760723b113fac0c1f56b5d48553b45a2f4bde5f31fd7e084d9e0987'
), totals as (
  select count(*) as jobs, count(distinct user_id) as owners from matches
), one_job as (
  select m.* from matches m join totals t on t.jobs=1
), checks as (
  select j.*, b.id is not null and b.is_text
      and encode(sha256(convert_to(b.content,'UTF8')),'hex')=j.source_digest as book_matches,
    length(b.content) as chars,
    case when jsonb_typeof(b.chapters)='array' then jsonb_array_length(b.chapters) end as chapters,
    l.credits_cost as logged, l.book_title, a.cost as allocated, a.uncovered,
    exists(select 1 from public.credit_reservations h where h.user_id=j.user_id
      and h.usage_id=j.usage_id) as reservation_remains,
    exists(select 1 from public.book_preparation_inputs p where p.job=j.job) as temporary_input,
    k.stored, k.checked, k.passages, k.tokens,
    least(j.index_cap,ceil(k.tokens*0.00006)::integer) as expected_index_credits
  from one_job j
  left join public.user_books b on b.id=j.book_id and b.user_id=j.user_id
  left join public.usage_logs l on l.usage_id=j.usage_id and l.user_id=j.user_id
    and l.action='analyzeBookStructure' and l.session_id='Book#'||j.job
  left join public.credit_usage_allocations a on a.user_id=j.user_id and a.usage_id=j.usage_id
    and a.usage_log_id=l.id
  cross join lateral (
    select count(*) as stored, sum(p.units) as passages, sum(p.tokens) as tokens,
      count(*) filter(where p.units=j.expected[p.ordinal]
        and p.checksum=encode(sha256(p.payload),'hex')) as checked
    from public.book_preparation_blocks p where p.job=j.job
  ) k
), same_title as (
  -- Chat and translation receipts have no immutable book ID. Match the owner,
  -- time and title, then compare with the operator's UI observations.
  select l.action,l.created_at,l.credits_cost, l.session_id,
    case r.model when 'gemini-3.6-flash' then 'Core'
      when 'gemini-3.1-pro-preview' then 'Ultra' else 'other' end as mode,
    r.input_tokens,r.cached_tokens,r.output_tokens,
    (a.cost=l.credits_cost and a.uncovered=0 and h.usage_id is null
      and (l.action<>'chat' or (r.state='settled' and r.charged=l.credits_cost
        and r.charged=least(r.measured,r.max_credits)))) is true as reconciled
  from checks j join public.usage_logs l on l.user_id=j.user_id and l.book_title=j.book_title
    and l.created_at>=j.finished_at and l.credits_cost>0
  left join public.billing_chat_requests r on r.user_id=l.user_id and r.usage_id=l.usage_id
  left join public.credit_usage_allocations a on a.user_id=l.user_id and a.usage_id=l.usage_id
    and a.usage_log_id=l.id
  left join public.credit_reservations h on h.user_id=l.user_id and h.usage_id=l.usage_id
), chat as (
  select count(*) as n, coalesce(sum(credits_cost),0) as credits,
    count(*) filter(where not reconciled) as issues,
    case when count(*)=1 then max(mode) end as mode,
    case when count(*)=1 then max(input_tokens) end as input_tokens,
    case when count(*)=1 then max(cached_tokens) end as cached_tokens,
    case when count(*)=1 then max(output_tokens) end as output_tokens,
    max(created_at) as latest
  from same_title where action='chat'
)
select t.jobs,t.owners,d.state,d.book_matches,d.chars,d.chapters,
  to_char(d.finished_at at time zone 'Asia/Shanghai','YYYY-MM-DD HH24:MI:SS') as finished_beijing,
  -- From job creation to commit, excludes file parsing and preflight.
  round(extract(epoch from d.finished_at-d.created_at)::numeric,2) as job_seconds,
  d.completed,d.checked as checked_blocks,d.passages,
  d.analysis_credits,d.charged-d.analysis_credits as index_credits,d.charged,d.logged,d.allocated,
  d.input_tokens as analysis_input,d.cached_tokens as analysis_cached,d.output_tokens as analysis_output,
  d.index_tokens,d.needs_review,d.review_code,d.reservation_remains,d.temporary_input,
  (d.state='settled' and d.book_matches and d.chapters=24 and d.chars=911089
    and d.finished_at is not null and not d.needs_review and d.restored_from is null and d.repaired_at is null
    and d.expected=array[96,96,96,96,96,96,96,96,96,42] and d.completed=10 and d.completed=d.checked
    and d.checked=d.stored and d.passages=906 and d.tokens=d.index_tokens and d.index_tokens<=d.index_budget
    and d.charged=d.analysis_credits+d.expected_index_credits and d.logged=d.charged
    and d.allocated=d.charged and d.uncovered=0 and not d.reservation_remains
    and not d.temporary_input) is true as full_upload_ok,
  case when d.user_id is not null then public.get_available_with_holds(d.user_id) end as available_now,
  case when d.user_id is not null then (select count(*) from public.credit_reservations h
    where h.user_id=d.user_id and h.expires_at>now()) end as active_holds_now,
  case when d.logged is not null then jsonb_build_object(
    'count',c.n,'mode',c.mode,'input',c.input_tokens,'cached',c.cached_tokens,
    'output',c.output_tokens,'credits',c.credits,'issues',c.issues,
    'last_beijing',to_char(c.latest at time zone 'Asia/Shanghai','YYYY-MM-DD HH24:MI:SS')
  ) end as same_title_chats_since_upload,
  case when d.logged is not null then (select coalesce(sum(credits_cost),0)
    from same_title where action<>'chat') end as same_title_other_credits
from totals t left join checks d on true cross join chat c;
