-- DecodEbook · 046 前的结构核对，纯 SELECT，无需参数。
-- 适用于 Staging 或尚未运行 045 的环境。只读系统目录，不读取用户数据。
-- present 表示现有对象存在。available 表示规划表名尚未使用。inspect 表示需要检查环境差异，不代表已经发生计费事故。
-- 运行后只核对结果。以下查询不会创建任何迁移或索引。
with table_list(name) as (
  values ('profiles'), ('usage_logs'), ('bonus_credits'), ('credit_ledger'),
         ('subscriptions'), ('credit_reservations'), ('credit_pack_purchases'),
         ('plan_change_orders'), ('user_notifications')
), tables_checked as (
  select t.name, c.oid, c.relrowsecurity
  from table_list t
  left join pg_catalog.pg_class c on c.oid = to_regclass('public.' || t.name)
), signatures(name) as (
  values ('get_user_credits(uuid)'), ('tier_monthly_credits(text)'),
         ('credit_period_start(uuid,text,timestamp with time zone)'),
         ('deplete_wallet_on_usage()'), ('reserve_credits(uuid,uuid,integer)'),
         ('get_available_with_holds(uuid)'), ('carry_over_free_credits(uuid)'),
         ('add_credit_note(uuid,text,text)'), ('refund_pack_credits(uuid,integer)'),
         ('fulfill_pack_purchase(uuid,text,text,text,integer,integer)'),
         ('enforce_book_media_quota()')
), required_columns(tab, col) as (
  values ('profiles','free_carried_over'), ('profiles','first_seen_at'),
         ('usage_logs','usage_id'), ('usage_logs','credits_cost'),
         ('credit_ledger','id'), ('credit_ledger','user_id'), ('credit_ledger','reason'), ('credit_ledger','type'), ('credit_ledger','delta'),
         ('usage_logs','user_id'), ('usage_logs','created_at'), ('usage_logs','action'), ('usage_logs','id'),
         ('subscriptions','updated_at'), ('subscriptions','status'), ('subscriptions','tier'), ('subscriptions','user_id'),
         ('subscriptions','stripe_customer_id'), ('subscriptions','cancel_at_period_end'),
         ('bonus_credits','user_id'), ('bonus_credits','balance'), ('bonus_credits','updated_at'),
         ('credit_reservations','usage_id'), ('credit_reservations','expires_at'), ('credit_reservations','user_id'),
         ('credit_reservations','credits'), ('credit_pack_purchases','user_id'), ('credit_pack_purchases','stripe_session_id'),
         ('plan_change_orders','user_id'), ('plan_change_orders','kind'), ('plan_change_orders','status'),
         ('plan_change_orders','stripe_subscription_id'), ('user_notifications','user_id'),
         ('subscriptions','stripe_subscription_id'), ('subscriptions','stripe_price_id'),
         ('subscriptions','pack_credits_balance'), ('subscriptions','pack_credits_purchased'),
         ('credit_pack_purchases','refunded'), ('credit_pack_purchases','refunded_at'),
         ('credit_pack_purchases','fulfilled_at'), ('credit_pack_purchases','stripe_payment_intent'),
         ('plan_change_orders','applied_at'), ('plan_change_orders','schedule_id'),
         ('plan_change_orders','payment_intent_id'), ('plan_change_orders','paid_at'),
         ('plan_change_orders','period_start'), ('plan_change_orders','period_end'),
         ('user_notifications','cleared_ids'), ('user_notifications','items'),
         ('user_notifications','read_ids'), ('subscriptions','current_period_start'),
         ('subscriptions','current_period_end'), ('credit_ledger','created_at')
), idx as (
  select t.name, i.indisunique, i.indisvalid, i.indpred is null as whole_table,
         i.indnkeyatts,
         pg_get_indexdef(i.indexrelid,1,true) as key1,
         case when i.indnkeyatts > 1 then pg_get_indexdef(i.indexrelid,2,true) end as key2,
         pg_get_indexdef(i.indexrelid) as definition
  from tables_checked t join pg_catalog.pg_index i on i.indrelid = t.oid
), unique_keys(tab,col) as (
  values ('subscriptions','user_id'), ('subscriptions','stripe_subscription_id'),
         ('credit_pack_purchases','stripe_session_id'), ('usage_logs','usage_id')
), checks as (
  select '01 table' as category, name as object_name,
         case when oid is null then 'missing' when relrowsecurity then 'present' else 'inspect' end as result,
         case when oid is not null then 'RLS=' || relrowsecurity::text end as detail
  from tables_checked
  union all
  select '02 column', r.tab||'.'||r.col, case when a.attnum is null then 'missing' else 'present' end,
         pg_catalog.format_type(a.atttypid,a.atttypmod)
  from required_columns r left join pg_catalog.pg_attribute a
    on a.attrelid=to_regclass('public.'||r.tab) and a.attname=r.col and not a.attisdropped
  union all
  select '03 function', s.name, case when p.oid is null then 'missing' else 'present' end,
    case when p.oid is not null then concat('definer=',p.prosecdef,' / ',
           coalesce(array_to_string(p.proconfig,', '),'no local options')) end
  from signatures s left join pg_catalog.pg_proc p on p.oid=to_regprocedure('public.'||s.name)
  union all
  select '04 unique key', u.tab||'.'||u.col,
       case when exists(select 1 from idx where name=u.tab and key1=u.col and indnkeyatts=1
                      and indisunique and indisvalid and whole_table) then 'present' else 'inspect' end,
       (select string_agg(definition,' | ' order by definition) from idx where name=u.tab and key1=u.col)
  from unique_keys u
  union all
  select '05 constraint', 'subscriptions.status',case when count(*)>0 then 'present' else 'inspect' end,
         string_agg(pg_get_constraintdef(c.oid),' | ')
  from pg_catalog.pg_constraint c
  where c.conrelid=to_regclass('public.subscriptions') and c.contype='c'
    and pg_get_constraintdef(c.oid) ilike '%status%'
  union all
  select '05 constraint', 'plan_change_orders.status',case when count(*)>0 then 'present' else 'inspect' end,
         string_agg(pg_get_constraintdef(c.oid),' | ')
  from pg_catalog.pg_constraint c
  where c.conrelid=to_regclass('public.plan_change_orders') and c.contype='c'
    and pg_get_constraintdef(c.oid) ilike '%status%'
  union all
  select '06 trigger','usage_logs → deplete_wallet_on_usage',
         case when count(*) filter (where t.tgenabled in ('O','A'))=1 then 'present' else 'inspect' end,
         string_agg(t.tgname||' enabled='||t.tgenabled::text,' | ')
  from pg_catalog.pg_trigger t where t.tgrelid=to_regclass('public.usage_logs')
    and t.tgfoid=to_regprocedure('public.deplete_wallet_on_usage()') and not t.tgisinternal
  union all
  select '07 index','plan_change_orders open per subscription',
         case when count(*)>0 then 'present' else 'inspect' end,string_agg(definition,' | ')
  from idx where name='plan_change_orders' and key1='stripe_subscription_id'
    and indisunique and indisvalid and not whole_table and indnkeyatts=1
  union all
  select '07 index','usage_logs user and timestamp',
         case when count(*)>0 then 'present' else 'inspect' end,string_agg(definition,' | ')
  from idx where name='usage_logs' and key1='user_id' and key2='created_at' and indisvalid and whole_table
  union all
  select '08 RLS','user_notifications owner policy',
         case when exists(select 1 from pg_policy where polrelid=to_regclass('public.user_notifications') and polcmd='*'
           and pg_get_expr(polqual,polrelid) like '%auth.uid()%user_id%' and pg_get_expr(polwithcheck,polrelid) like '%auth.uid()%user_id%')
         then 'present' else 'inspect' end,
         (select string_agg(pg_get_expr(polqual,polrelid)||' | '||pg_get_expr(polwithcheck,polrelid),' / ')
          from pg_policy where polrelid=to_regclass('public.user_notifications'))
  union all
  select '09 planned name', n.tab, case when to_regclass('public.' || n.tab) is null
         then 'available' else 'inspect' end, 'proposed table name, inspect collisions before DDL'
  from (values ('billing_events'),('credit_usage_allocations'),('subscription_checkouts'),('payment_reversals')) n(tab)
)
select category,object_name,result,detail from checks order by category,object_name;
