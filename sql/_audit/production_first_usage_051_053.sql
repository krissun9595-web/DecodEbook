-- DecodEbook · Production 051 + 053 · 上线后首次自然使用，只读、无参数、返回一行。
-- 先在控制台独立确认 Production 项目。没有沙盒标记不能证明项目身份。
-- 起点为首个正式 Worker 切换，12 月 30 日的界面更新不重置样本。
-- 两个样本独立选取，不推断同用户或同一本书。仅检查首次常规结算，不替代全库审计。
-- 不返回账号、书名、内容、支付编号或请求编号。不读取正文、向量、原始回调。
with scope as (
  select timestamptz '2026-12-29 18:53:26+08' as since,
    to_regclass('public.ai_cost_receipts') is null
    and to_regclass('public.ai_retrieval_events') is null
    and not exists(select 1 from public.billing_events where livemode is not true)
    and not exists(select 1 from public.payment_reversals where livemode is not true) as compatible
), first_chat as (
  select r.usage_id,r.user_id,r.finished_at,r.charged,r.measured,r.max_credits,
    r.cached_tokens,r.thought_tokens,r.supplier_microusd,r.reason
  from public.billing_chat_requests r cross join scope s
  where s.compatible and r.created_at>=s.since and r.state='settled'
  order by r.finished_at nulls first,r.usage_id limit 1
), first_book as (
  select j.job,j.user_id,j.usage_id,j.book_id,j.finished_at,j.charged,j.needs_review,
    j.analysis_credits,j.index_cap,j.index_tokens,j.index_budget,j.completed,j.expected
  from public.book_preparations j cross join scope s
  where s.compatible and j.created_at>=s.since and j.state='settled'
    and j.restored_from is null and j.repaired_at is null
  order by j.finished_at nulls first,j.usage_id limit 1
), samples as (
  select 'chat' as kind,r.user_id,r.usage_id,r.charged,'chat' as action,'Chat#'||r.usage_id as session_id,
    (r.finished_at is not null and r.charged=least(r.measured,r.max_credits)) as rule_ok,
    jsonb_build_object('measured',r.measured,'max',r.max_credits,'capped',r.measured>r.max_credits,
      'usage_variance',r.reason is not distinct from 'usage_variance',
      'answer_estimate_microusd',r.supplier_microusd,
      'cache_reported',r.cached_tokens is not null,'thought_reported',r.thought_tokens is not null) as detail
  from first_chat r
  union all
  select 'book',j.user_id,j.usage_id,j.charged,'analyzeBookStructure','Book#'||j.job,
    (j.finished_at is not null and not j.needs_review and j.completed=cardinality(j.expected)
      and k.stored=j.completed and k.matched=j.completed and j.index_tokens=k.tokens
      and j.index_tokens<=j.index_budget and j.charged=j.analysis_credits+least(j.index_cap,ceil(k.tokens*0.00006))
      and exists(select 1 from public.user_books b where b.user_id=j.user_id and b.id=j.book_id and b.is_text)
      and not exists(select 1 from public.book_preparation_inputs i where i.job=j.job)),
    jsonb_build_object('analysis',j.analysis_credits,'index',j.charged-j.analysis_credits,
      'blocks',k.stored,'expected_blocks',cardinality(j.expected),'index_tokens',j.index_tokens)
  from first_book j cross join lateral (
    select count(*) as stored,count(*) filter(where b.units=j.expected[b.ordinal]) as matched,
      sum(b.tokens) as tokens from public.book_preparation_blocks b where b.job=j.job
  ) k
), checked as (
  select t.kind,t.detail || jsonb_build_object(
    'charged',t.charged,'logged',l.credits_cost,'allocated',a.cost,
    'allowance',a.allowance_used,'bonus',a.bonus_used,'pack',a.pack_used,'uncovered',a.uncovered,
    'hold_remains',h.usage_id is not null,'rule_ok',t.rule_ok is true,
    'result',case when t.rule_ok and t.charged>0 and h.usage_id is null
       and l.wallet_version=2 and l.action=t.action and l.session_id=t.session_id
       and l.credits_cost=t.charged and a.cost=t.charged and a.uncovered=0
       and a.allowance_used::bigint+a.bonus_used+a.pack_used=t.charged
      then 'matched' else 'review' end
  ) as receipt
  from samples t
  left join public.usage_logs l on l.usage_id=t.usage_id and l.user_id=t.user_id
  left join public.credit_usage_allocations a on a.usage_log_id=l.id and a.usage_id=t.usage_id and a.user_id=t.user_id
  left join public.credit_reservations h on h.usage_id=t.usage_id
)
select case when s.compatible then 'first_usage_051_053' else 'check_environment' end as scope,
  case when s.compatible then coalesce((select receipt from checked where kind='book'),'{"result":"waiting"}'::jsonb) end as book,
  case when s.compatible then coalesce((select receipt from checked where kind='chat'),'{"result":"waiting"}'::jsonb) end as chat,
  case when s.compatible then (select jsonb_build_object(
    'analysis_only',count(*) filter(where state='analysis_only'),
    'repaired',count(*) filter(where repaired_at is not null),
    'restored',count(*) filter(where restored_from is not null),
    'review',count(*) filter(where state='review' or needs_review))
    from public.book_preparations where created_at>=s.since) end as other_book_states,
  case when s.compatible then (select count(*) from public.billing_chat_requests
    where created_at>=s.since and state='review') end as chat_review,
  -- Live 回调数仅用来决定是否展开核对，不能证明已收款、已到账或权益已交付。
  case when s.compatible then (select jsonb_build_object('seen',count(*),
    'processed',count(*) filter(where state='processed'),'processing',count(*) filter(where state='processing'),
    'retry',count(*) filter(where state='retry'),'review',count(*) filter(where state='review'))
    from public.billing_events where livemode and first_seen_at>=s.since) end as live_events
from scope s;
