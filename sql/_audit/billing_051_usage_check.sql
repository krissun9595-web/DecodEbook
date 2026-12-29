-- DecodEbook 051 · Staging 验收的可选只读查证。051 之后用 SQL Editor 整份运行。
-- 最近 24 小时最多 20 个已确认或已取消的请求。用北京时间和模式识别测试样本。
-- 不输出账号、书名、问题、内容指纹、凭据或订单号。仅需返回本次测试的行。
-- cached_tokens 为空表示没有上报。它已计入 input_tokens，不能重复相加。
select
  to_char(r.created_at at time zone 'Asia/Shanghai','YYYY-MM-DD HH24:MI:SS') as quoted_beijing,
  case r.model when 'gemini-3.6-flash' then 'Core' when 'gemini-3.1-pro-preview' then 'Ultra' else 'other' end as mode,
  r.state, r.reason, r.max_credits, r.measured, r.charged,
  r.input_budget, r.output_budget, r.input_tokens, r.cached_tokens, r.output_tokens, r.thought_tokens, r.tool_tokens,
  r.supplier_microusd, r.extra_microusd,
  (h.usage_id is not null) as active_hold,
  l.credits_cost as history_debit, a.allowance_used, a.bonus_used, a.pack_used,
  case
    when r.state='settled' then coalesce(
      h.usage_id is null and r.charged=least(r.max_credits,r.measured) and l.credits_cost=r.charged
      and l.action='chat' and a.cost=r.charged and a.uncovered=0
      and a.allowance_used+a.bonus_used+a.pack_used=r.charged,false)
    when r.state='released' then h.usage_id is null and r.charged=0 and l.id is null
    else null
  end as reconciled
from public.billing_chat_requests r
left join public.credit_reservations h on h.user_id=r.user_id and h.usage_id=r.usage_id and h.expires_at>now()
left join public.usage_logs l on l.user_id=r.user_id and l.usage_id=r.usage_id
left join public.credit_usage_allocations a on a.usage_log_id=l.id and a.user_id=r.user_id and a.usage_id=r.usage_id
where r.state<>'quoted' and r.created_at>=now()-interval '24 hours'
order by r.created_at desc,r.quote_id
limit 20;
