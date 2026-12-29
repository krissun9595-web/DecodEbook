-- DecodEbook 051 · 只读。用于已完成 047b 和 050 的 Staging。整份运行，只返回一行汇总。
-- 预期 prerequisites 和 usage_id_unique 为 true。首次运行 names_available 为 true，active_wallet_triggers 为 1。
-- active_holds 为 0 时便于核对切换前后的余额。遇到不一致先保留结果，不要清空预留。
with wallet as (
  select count(*)::int as active_wallet_triggers
  from pg_trigger where tgrelid='public.usage_logs'::regclass
    and tgfoid=to_regprocedure('public.deplete_wallet_on_usage()')
    and tgenabled in ('O','A') and not tgisinternal and tgtype=5
)
select
  (to_regclass('public.payment_reversals') is not null
   and to_regprocedure('public.billing_release_reservation(uuid,uuid)') is not null
   and to_regprocedure('public.billing_base_used(uuid,text,timestamptz,text)') is not null
   and to_regprocedure('public.reserve_credits(uuid,uuid,int)') is not null
   and to_regprocedure('public.get_available_with_holds(uuid)') is not null
   and (select count(*) from information_schema.columns where table_schema='public' and table_name='usage_logs'
     and column_name in ('book_title','model','session_id','usage_id','user_id','tokens_used','input_tokens',
       'output_tokens','credits_cost','cost_cents','action','wallet_version'))=12) as prerequisites,
  exists(select 1 from pg_index i join pg_attribute a on a.attrelid=i.indrelid and a.attname='usage_id'
    where i.indrelid='public.usage_logs'::regclass and i.indisunique and i.indisvalid and i.indpred is null
      and i.indnkeyatts=1 and i.indkey[0]=a.attnum) as usage_id_unique,
  (to_regclass('public.billing_chat_requests') is null and to_regclass('public.billing_usage_adjustments') is null
    and not exists(select 1 from pg_proc where pronamespace='public'::regnamespace
      and proname in ('billing_chat_quote','billing_chat_start','billing_chat_finish','billing_chat_status'))) as names_available,
  active_wallet_triggers,
  (select count(*) from public.credit_reservations where expires_at>now()) as active_holds,
  (select count(*) from public.usage_logs l
    left join public.credit_usage_allocations a on a.usage_log_id=l.id
    where (l.wallet_version=2 and l.credits_cost>0 and l.user_id is not null and a.usage_log_id is null)
       or (a.usage_log_id is not null and (l.wallet_version<>2 or a.user_id is distinct from l.user_id
         or a.usage_id is distinct from l.usage_id or a.cost is distinct from l.credits_cost
         or a.uncovered<>0 or a.cost<>a.allowance_used+a.bonus_used+a.pack_used))) as allocation_issues,
  (select count(*) from public.usage_logs where wallet_version=2 and credits_cost>0) as metered_rows,
  (select coalesce(sum(balance),0) from public.bonus_credits) as bonus_balance,
  (select coalesce(sum(pack_credits_balance),0) from public.subscriptions) as pack_balance
from wallet;
