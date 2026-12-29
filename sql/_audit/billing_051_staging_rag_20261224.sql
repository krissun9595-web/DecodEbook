-- +qa051 是合成测试后缀。核对指定样本时，只在临时副本填入测试后缀。
-- DecodEbook · Staging · 2026-12-24 检索版问答 · 可选只读核对
-- 仅在 Staging Supabase SQL Editor 整份运行。没有写入、推理或扣款。
-- 仅纳入本次两条 Core 和一条 Ultra，按北京时间、模式和用量精确匹配，排除其他操作。
-- 流水不能还原问题或书摘。结果不包含邮箱、书名或问答内容。
-- 缓存是总输入的子集，未上报时保留 NULL。
with expected(sample, at_beijing, model, prompt_tokens, completion_tokens) as (
  values ('Core 1', timestamptz '2026-12-24 17:32:16+08', 'gemini-3.6-flash', 1539, 143),
         ('Core 2', timestamptz '2026-12-24 17:33:21+08', 'gemini-3.6-flash', 2622, 314),
         ('Ultra 1', timestamptz '2026-12-24 22:50:32+08', 'gemini-3.1-pro-preview', 1539, 98)
), matches as (
  select id from auth.users where lower(split_part(email, '@', 1)) like '%+qa051'
), target as (
  select id from matches where (select count(*) from matches) = 1
), selected as (
  select e.sample, l.user_id, l.id, l.usage_id, l.book_title, l.created_at, l.model, l.credits_cost,
         l.input_tokens, l.output_tokens
  from public.usage_logs l join target t on t.id=l.user_id
  join expected e on l.model=e.model and l.created_at>=e.at_beijing and l.created_at<e.at_beijing+interval '1 second'
    and l.input_tokens=e.prompt_tokens and l.output_tokens=e.completion_tokens
  where l.action='chat' and l.wallet_version=2
), core as (
  select * from selected where sample in ('Core 1','Core 2')
), sample as (
  select * from core
  union all
  select o.* from selected o
  where o.sample='Ultra 1'
    and (select count(*)=2 and count(distinct sample)=2 and count(distinct book_title)=1
         and count(book_title)=2 from core)
    and o.book_title=(select min(book_title) from core)
)
select s.sample,
       to_char(s.created_at at time zone 'Asia/Shanghai','YYYY-MM-DD HH24:MI:SS') as beijing,
       r.state, r.max_credits, r.measured, r.charged, s.credits_cost as history,
       r.input_tokens, r.output_tokens, r.cached_tokens, r.thought_tokens,
       case when r.quote_id is null then 'missing_receipt'
            when r.cached_tokens is null then 'unreported'
            when r.cached_tokens=0 then 'zero'
            else 'hit' end as cache_status,
       a.allowance_used as monthly, a.bonus_used as bonus, a.pack_used as pack,
       coalesce(r.state='settled' and r.model=s.model and r.input_tokens=s.input_tokens
         and r.output_tokens=s.output_tokens and r.charged=least(r.max_credits,r.measured)
         and r.charged=s.credits_cost and a.cost=r.charged and a.uncovered=0
         and a.allowance_used+a.bonus_used+a.pack_used=r.charged
         and not exists (select 1 from public.credit_reservations h
                         where h.user_id=s.user_id and h.usage_id=s.usage_id),false) as reconciled
from sample s
left join public.billing_chat_requests r on r.user_id=s.user_id and r.usage_id=s.usage_id
left join public.credit_usage_allocations a on a.user_id=s.user_id and a.usage_id=s.usage_id and a.usage_log_id=s.id
order by s.created_at,s.id;
