-- Production · 056. Read-only first-account check for one book and one chat.
-- Count the wallet independently of the audit. Both prices and costs may vary.
-- No content, identifiers or personal details returned. Use the operations
-- report to investigate individual attempts and additional features.
with pilot as (
  select user_id,opens_at,closes_at from cost_audit_056.pilot
  where user_id is not null and opens_at<=now() and now()<closes_at
), r as materialized (
  select a.* from cost_audit_056.receipts a join pilot p using(user_id)
  where a.started_at>=p.opens_at and a.started_at<p.closes_at
), posts as (
  select l.user_id,l.usage_id,l.action,l.credits_cost as charged,a.cost as allocated,
    (l.wallet_version=2 and a.cost=l.credits_cost and a.uncovered=0 and
      a.allowance_used::bigint+a.bonus_used+a.pack_used=a.cost) is true as funded
  from public.usage_logs l join pilot p on p.user_id=l.user_id
   and l.created_at>=p.opens_at and l.created_at<p.closes_at
  left join public.credit_usage_allocations a on a.usage_log_id=l.id
   and a.user_id=l.user_id and a.usage_id=l.usage_id
  where l.action is distinct from 'creditCarryover'
), linked as (
  select x.*,
    case when x.action='analyzeBookStructure' then exists (
      select from public.book_preparations b
      where b.user_id=x.user_id and b.usage_id=x.usage_id and b.state='settled'
      and b.charged=x.charged and not b.needs_review and b.completed=cardinality(b.expected)
      and b.charged=b.analysis_credits+least(b.index_cap,ceil(b.index_tokens*0.00006))
      and exists (select from r where r.source='structure' and r.reference_id=b.job and r.outcome='output')
      and b.completed=(select count(distinct r.ordinal) from r
        join public.book_preparation_blocks k on k.job=b.job and k.ordinal=r.ordinal and k.tokens=r.input_tokens
        where r.source='index' and r.reference_id=b.job and r.outcome='output')
    ) when x.action='chat' then exists (
      select from public.billing_chat_requests q
      where q.user_id=x.user_id and q.usage_id=x.usage_id and q.state='settled' and q.charged=x.charged
      and q.charged=least(q.measured,q.max_credits)
      and exists (select from r where r.source='chat' and r.reference_id=q.quote_id
        and r.outcome in ('output','truncated') and r.input_tokens=q.input_tokens and r.output_tokens=q.output_tokens)
      and exists (select from r t where t.source='quote_count' and t.reference_id=q.quote_id
        and (t.group_key is null or exists (select from r s where s.source in ('query','legacy_query')
          and s.group_key=t.group_key and s.outcome='output')))
    ) end as linked
  from posts x
), wallet as (
  select count(*) as usage_rows,
    count(*) filter(where not funded) as allocation_issues,
    count(*) filter(where linked is false) as missing_or_mismatched,
    count(*) filter(where action='analyzeBookStructure') as books,
    count(*) filter(where action='chat') as chats,
    coalesce(sum(charged) filter(where action='analyzeBookStructure'),0) as book_credits,
    coalesce(sum(charged) filter(where action='chat'),0) as chat_credits,
    coalesce(sum(charged) filter(where linked is null),0) as other_credits,
    coalesce(sum(charged),0) as charged,coalesce(sum(allocated),0) as allocated
  from linked
), scope as (
  select (select count(*) from pilot) as selected_accounts,
    (select count(*) from cost_audit_056.receipts)-(select count(*) from r) as outside_window,
    (select count(*) from public.credit_reservations h join pilot p using(user_id) where h.expires_at>now()) as active_holds,
    (select public.get_available_with_holds(user_id) from pilot) as available_now
), calls as (
  select count(*) as receipts,
    count(*) filter(where source='structure' and outcome='output') as analyses,
    count(*) filter(where source='index' and outcome='output') as index_blocks,
    count(*) filter(where source in ('query','legacy_query') and outcome='output') as queries,
    count(*) filter(where source='chat' and outcome in ('output','truncated')) as answers,
    count(*) filter(where estimate='partial') as partial_cost,
    count(*) filter(where estimate='unknown') as unknown_cost,
    count(*) filter(where conflict or unexpected) as check_metadata,
    sum(supplier_nano) filter(where estimate='standard')/1e9::numeric as standard_usd,
    sum(supplier_nano) filter(where estimate='partial')/1e9::numeric as partial_scenario_usd
  from r
)
select case when selected_accounts<>1 then 'inactive'
  when outside_window<>0 or allocation_issues>0 or missing_or_mismatched>0 or check_metadata>0
    or charged<>allocated then 'review'
  when active_holds>0 then 'pending'
  when books=0 or chats=0 then 'waiting'
  when books<>analyses or chats<>answers then 'review'
  else 'matched' end as book_chat_check,s.*,w.*,c.*
from scope s cross join wallet w cross join calls c;
