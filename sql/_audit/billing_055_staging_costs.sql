-- 055 Staging, read only. No account, prompt, title, token, quote or operation identifiers.
-- Count all retrieval attempts, including older 054 rows without a link. Costs
-- are estimated USD. Unknown costs never become free. A missing quote can also
-- mean the user stopped waiting, or a receipt is in flight. Never infer a debit.
-- A subtotal excludes missing or partial estimates. Answer estimates and
-- credits are included only when a unique decision identifies a quote.
with scope as (
  select exists(select 1 from public.billing_events where livemode is false)
     and not exists(select 1 from public.billing_events where livemode is true) as sandbox_only
), attempts as (
  select r.user_id,coalesce(e.operation_key,'unlinked-'||r.attempt_id::text) as op,
    e.event_id is null as unlinked,r.source,r.outcome,r.input_tokens,
    r.conflict,case when not r.conflict and r.estimate='standard' then r.supplier_nano end as cost
  from public.ai_cost_receipts r left join public.ai_retrieval_events e
    on e.user_id=r.user_id and e.attempt_id=r.attempt_id and e.kind='attempt'
  where r.source in ('query','legacy_query','legacy_index') and (select sandbox_only from scope)
), searches as (
  -- Many attempts may lead to one quote. Aggregate before joining the wallet.
  select user_id,op,bool_or(unlinked) as unlinked,bool_or(conflict) as retrieval_conflict,count(*) as attempts,
    count(*) filter(where source='legacy_index') as old_index_batches,
    count(*) filter(where source in ('query','legacy_query') and outcome='output') as completed_queries,
    count(*) filter(where outcome<>'output') as incomplete,
    count(*) filter(where cost is null) as unknown_costs,
    sum(input_tokens) as reported_tokens,sum(cost) as known_cost
  from attempts group by user_id,op
), decisions as (
  select user_id,operation_key as op,count(*) as decisions,
    case when count(*)=1 then min(kind) end as decision,
    case when count(*)=1 and min(kind)='quoted' then min(event_id::text)::uuid end as quote_id
  from public.ai_retrieval_events
  where kind<>'attempt' and (select sandbox_only from scope)
  group by user_id, operation_key
), turns as (
  select user_id,op,s.unlinked,s.retrieval_conflict,s.attempts,s.old_index_batches,s.completed_queries,
    s.incomplete,s.unknown_costs,s.reported_tokens,s.known_cost,d.decisions,d.decision,d.quote_id
  from searches s full join decisions d using(user_id,op)
), generations as (
  select user_id,reference_id,usage_id,count(*) as replies,
    bool_or(conflict) as reply_conflict,
    count(*) filter(where conflict or supplier_nano is null or estimate is distinct from 'standard') as unverified,
    sum(supplier_nano) filter(where not conflict and estimate='standard') as reply_cost
  from public.ai_cost_receipts where source='chat' and action='chat' and (select sandbox_only from scope)
  group by user_id,reference_id,usage_id
), evidence as (
  select t.*,g.replies,g.unverified,g.reply_cost,l.credits_cost,
    case
      when t.unlinked then 'unlinked_attempt'
      when t.decisions>1 then 'conflicting_decisions'
      when t.attempts is null then 'missing_retrieval'
      when t.retrieval_conflict or g.reply_conflict then 'check_receipt'
      when t.decisions is null then 'no_quote_evidence'
      when t.completed_queries<>1 then 'check_query_count'
      when t.decision='insufficient' then 'insufficient'
      when t.decision='unsupported' then 'unsupported'
      when t.decision='failed' then 'quote_failed'
      when q.quote_id is null then 'quote_missing'
      when q.state='settled' then
        case when l.action='chat' and l.credits_cost=q.charged and l.credits_cost>0 and g.replies=1
          and exists(select 1 from public.credit_usage_allocations a where a.user_id=t.user_id
            and a.usage_id=q.usage_id and a.usage_log_id=l.id and a.cost=q.charged and a.uncovered=0)
          then 'settled' else 'check_settlement' end
      when l.id is not null then 'check_settlement'
      when q.state='released' and q.reason='cancelled' then 'canceled'
      when q.state='released' and q.reason='insufficient' then 'insufficient'
      when (q.state='quoted' and q.valid_until<=now()) or (q.state='released' and q.reason='expired') then 'expired'
      when q.state in ('quoted','running','review','released') then q.state
      else 'unresolved' end as status
  from turns t
  left join public.billing_chat_requests q on q.user_id=t.user_id and q.quote_id=t.quote_id
  left join public.usage_logs l on l.user_id=t.user_id and l.usage_id=q.usage_id
  left join generations g on g.user_id=t.user_id and g.reference_id=q.quote_id and g.usage_id=q.usage_id
)
select coalesce(e.status,case when sandbox_only then 'empty' else 'check_staging' end) as status,
  count(e.op) filter(where e.unlinked is not true) as operations,
  coalesce(sum(e.attempts),0) as retrieval_attempts,coalesce(sum(e.old_index_batches),0) as legacy_index_batches,
  coalesce(sum(e.completed_queries),0) as completed_queries,coalesce(sum(e.incomplete),0) as incomplete_retrievals,
  coalesce(sum(e.unknown_costs),0) as unknown_retrieval_costs,sum(e.reported_tokens) as reported_input,
  sum(e.known_cost)/1000000000::numeric as known_retrieval_usd,
  coalesce(sum(e.replies),0) as answer_attempts,
  coalesce(sum(e.unverified),0) as unverified_answer_costs,sum(e.reply_cost)/1000000000::numeric as known_answer_usd,
  sum(e.credits_cost) filter(where e.status='settled') as verified_chat_credits
from scope left join evidence e on sandbox_only
group by sandbox_only,e.status order by status;
