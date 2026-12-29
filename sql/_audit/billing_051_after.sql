-- DecodEbook 051 · 只读。安装后、发布后、问答完成后均可运行。只返回一行汇总，不含用户、书名或问题。
-- 正常情况下 private_tables 和 worker_only 为 true，active_wallet_triggers 为 1，issues、review 和 expired_running 为 0。
-- quoted 和 running 仅表示进行中。遇到 review、expired_running、adjustments 或 capped 时按操作说明复核。
with requests as (
  select r.*,h.usage_id is not null as held,l.credits_cost as debited,a.cost as allocated
  from public.billing_chat_requests r
  left join public.credit_reservations h on h.usage_id=r.usage_id and h.user_id=r.user_id and h.expires_at>now()
  left join public.usage_logs l on l.usage_id=r.usage_id and l.user_id=r.user_id
  left join public.credit_usage_allocations a on a.usage_id=r.usage_id and a.user_id=r.user_id
)
select
  (select count(*)=2 and bool_and(relrowsecurity and not has_table_privilege('anon',oid,'select,insert,update,delete')
    and not has_table_privilege('authenticated',oid,'select,insert,update,delete')
    and not has_table_privilege('service_role',oid,'select,insert,update,delete'))
    from pg_class where oid in ('public.billing_chat_requests'::regclass,'public.billing_usage_adjustments'::regclass)) as private_tables,
  (select count(*)=4 and bool_and(has_function_privilege('service_role',oid,'execute')
    and not has_function_privilege('anon',oid,'execute') and not has_function_privilege('authenticated',oid,'execute')
    and prosecdef and proconfig @> array['search_path=pg_catalog, pg_temp'])
    from pg_proc where pronamespace='public'::regnamespace
      and proname in ('billing_chat_quote','billing_chat_start','billing_chat_finish','billing_chat_status')) as worker_only,
  (select count(*)::int from pg_trigger where tgrelid='public.usage_logs'::regclass
    and tgfoid='public.deplete_wallet_on_usage()'::regprocedure and tgenabled in ('O','A') and not tgisinternal and tgtype=5) as active_wallet_triggers,
  (select count(*) from public.credit_reservations where expires_at>now()) as active_holds,
  (select count(*) from public.usage_logs l
    left join public.credit_usage_allocations a on a.usage_log_id=l.id
    where (l.wallet_version=2 and l.credits_cost>0 and l.user_id is not null and a.usage_log_id is null)
       or (a.usage_log_id is not null and (l.wallet_version<>2 or a.user_id is distinct from l.user_id
         or a.usage_id is distinct from l.usage_id or a.cost is distinct from l.credits_cost
         or a.uncovered<>0 or a.cost<>a.allowance_used+a.bonus_used+a.pack_used))) as allocation_issues,
  (select count(*) from public.usage_logs where wallet_version=2 and credits_cost>0) as metered_rows,
  (select coalesce(sum(balance),0) from public.bonus_credits) as bonus_balance,
  (select coalesce(sum(pack_credits_balance),0) from public.subscriptions) as pack_balance,
  count(*) filter(where state='quoted' and valid_until>now()) as quoted,
  count(*) filter(where state='running' and held) as running,
  count(*) filter(where state='running' and not held) as expired_running,
  count(*) filter(where state='review') as review,
  count(*) filter(where state='settled') as settled,
  count(*) filter(where state='settled' and charged<measured) as capped,
  count(*) filter(where (state='settled' and (debited is distinct from charged or allocated is distinct from charged
    or charged>max_credits or charged<>least(max_credits,measured))) or (state<>'settled' and debited is not null)
    or (held and state not in ('running','review'))) as chat_issues,
  (select count(*) from public.billing_usage_adjustments) as adjustments
from requests;
