-- +qa051 是合成测试后缀。核对指定样本时，只在临时副本填入测试后缀。
-- DecodEbook · 051 · 仅限 2026-12-22 Staging 验收。整份运行。
-- 一个只读 SELECT。仅在测试邮箱后缀恰好匹配一个账号时显示该账号的明细。
-- 窗口从首次发布到收到本次汇总的分钟末（北京时间）。余额是执行时的当前值。
-- 安装后基线只有总数 8，未记录最后一个流水 ID。用时间窗核对计数，不假定最后五行都属于该账号。
with bounds as (
  select timestamptz '2026-12-22 14:46:29+08' as started,
         timestamptz '2026-12-22 19:50:00+08' as ended
), matches as (
  select id from auth.users where lower(split_part(email,'@',1)) like '%+qa051'
), target as (
  select id from matches where (select count(*) from matches)=1
), metered as (
  select id, user_id, usage_id, created_at, action, credits_cost
  from public.usage_logs where wallet_version=2 and credits_cost>0
), sample as (
  select l.* from metered l cross join bounds b
  where l.created_at>=b.started and l.created_at<b.ended
), own as (
  select s.* from sample s join target t on t.id=s.user_id
), chats as (
  select r.usage_id,r.created_at,r.finished_at,
    case r.model when 'gemini-3.6-flash' then 'Core' when 'gemini-3.1-pro-preview' then 'Ultra' else 'other' end as mode,
    r.max_credits,r.measured,r.charged,r.input_tokens,r.cached_tokens,r.output_tokens,r.thought_tokens,
    l.credits_cost as history_debit,a.allowance_used,a.bonus_used,a.pack_used,
    coalesce(r.charged=least(r.max_credits,r.measured) and l.credits_cost=r.charged
      and l.action='chat' and l.model=r.model and l.wallet_version=2
      and a.cost=r.charged and a.uncovered=0 and a.allowance_used+a.bonus_used+a.pack_used=r.charged
      and not exists(select 1 from public.credit_reservations h where h.usage_id=r.usage_id and h.expires_at>now()),false) as reconciled
  from public.billing_chat_requests r join target t on t.id=r.user_id
  cross join bounds b
  left join public.usage_logs l on l.user_id=r.user_id and l.usage_id=r.usage_id
  left join public.credit_usage_allocations a on a.usage_log_id=l.id and a.usage_id=r.usage_id and a.user_id=r.user_id
  where r.state='settled' and r.finished_at>=b.started and r.finished_at<b.ended
), other_usage as (
  -- 只输出已知功能标签，不回传原始字符串、书名、账号、会话或供应商标识。
  select o.created_at,o.id,o.credits_cost,
    case when o.action='chat' then 'unmatched_chat'
         when o.action like 'text:%' then 'translate'
         when o.action in ('translate','translateFigureText','quickDefinition','analyzeBookStructure',
             'extractChapterText','extractConcepts','podcastScript','podcastAudio','tts',
             'generateImage','redrawFigureTranslated','videoPrompt','creditCarryover') then o.action
         when o.action like 'video%' then 'video' else 'other' end as feature
  from own o where not exists(select 1 from chats c where c.usage_id=o.usage_id)
), wallet as (
  select public.get_user_credits(id) as w,public.get_available_with_holds(id) as available from target
)
select
  (select count(*) from matches) as account_matches,
  (select count(*) from metered cross join bounds where created_at<started) as metered_before_release,
  (select count(*) from sample) as metered_in_window,
  (select count(*) from metered where created_at is null) as undated,
  (select count(*) from own) as account_rows,
  (select jsonb_build_object('tier',w->>'tier','available',available,'monthly_used',w->'credits_used',
    'bonus',w->'bonus_credits','pack',w->'pack_credits','held',w->'credits_held') from wallet) as wallet_now,
  (select coalesce(jsonb_agg(jsonb_build_object(
    'beijing',to_char(c.finished_at at time zone 'Asia/Shanghai','HH24:MI:SS'),'mode',c.mode,
    'max',c.max_credits,'measured',c.measured,'charged',c.charged,'history',c.history_debit,
    'monthly',c.allowance_used,'bonus',c.bonus_used,'pack',c.pack_used,'reconciled',c.reconciled,
    'input',c.input_tokens,'cached',c.cached_tokens,'output',c.output_tokens,'thought',c.thought_tokens
  ) order by c.finished_at,c.created_at),'[]'::jsonb) from chats c) as settled_chats,
  (select coalesce(jsonb_agg(jsonb_build_object(
    'beijing',to_char(o.created_at at time zone 'Asia/Shanghai','HH24:MI:SS'),
    'feature',o.feature,'credits',o.credits_cost) order by o.created_at,o.id),'[]'::jsonb)
    from other_usage o) as other_usage_same_account;
