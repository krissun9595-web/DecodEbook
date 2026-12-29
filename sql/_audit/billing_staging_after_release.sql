-- 模板仅含合成 UUID。对照单个账号时，请在临时副本填入已获授权的测试 UUID，勿提交填好的副本。
-- DecodEbook · Staging 050 发布后的原 Pro 账号 · 只读，替换示例 UUID 后整份运行，返回一行。
-- 仅比较已有测试订单的引用，不读取 Stripe。引用相同不能替代 Stripe 已付凭据。
-- 订阅流水、已清除标记和云缓存各自计数。多个浏览器看到的内容仍以产品界面为准。
-- 046 和 047b 实测基准为 Pro，26,349 分，14 条订阅流水。期间如有正式操作需按实际变化判断。
with target as (
  select '00000000-0000-4000-8000-000000000045'::uuid as user_id
), account as materialized (
  select s.*,public.get_user_credits(s.user_id) as wallet,public.get_available_with_holds(s.user_id) as available
    from public.subscriptions s join target t using(user_id)
), upgrades as (
  select o.* from public.plan_change_orders o join account a using(user_id,stripe_subscription_id)
   where o.kind='upgrade_pro' and o.from_tier='plus' and o.to_tier='pro'
     and o.period_start=a.current_period_start and o.period_end=a.current_period_end
     and o.status='applied'
), receipts as (
  select 'acct-'||l.user_id::text||'-'||l.id::text as message_id
    from public.credit_ledger l join target t using(user_id) where l.type='subscription'
), cloud as (
  select n.user_id,n.cleared_ids,n.items from public.user_notifications n join target t using(user_id)
), cache as (
  select item->>'id' as message_id,count(*) as copies
    from cloud c cross join lateral jsonb_array_elements(
      case when jsonb_typeof(c.items)='array' then c.items else '[]'::jsonb end) as x(item)
   where item->>'ownerId' is null or item->>'ownerId'=c.user_id::text
   group by item->>'id'
), messages as (
  select r.message_id,coalesce(c.copies,0) as copies,
    exists(select 1 from cloud where r.message_id=any(cleared_ids)) as cleared
    from receipts r left join cache c using(message_id)
)
select exists(select 1 from account) as found,
  (select jsonb_build_object(
     'tier',a.wallet->>'tier','status',a.status,'stop_at_period_end',a.cancel_at_period_end,
     'available',a.available,'monthly_used',(a.wallet->>'credits_used')::integer,
     'bonus',(a.wallet->>'bonus_credits')::integer,'pack',a.pack_credits_balance,
     'purchased',a.pack_credits_purchased,'held',(a.wallet->>'credits_held')::integer,
     'new_charges',(select count(*) from public.credit_usage_allocations x where x.user_id=a.user_id)
  ) from account a) as balance,
  (select jsonb_build_object(
     'same_customer',md5(a.stripe_customer_id)='3fc967f778f3e14e17e3fdcd799294ce',
     'same_subscription',md5(a.stripe_subscription_id)='0bd9c00094ad899441b9a6d277174824',
     'period_current',now()>=a.current_period_start and now()<a.current_period_end,
     'period_end_beijing',to_char(a.current_period_end at time zone 'Asia/Shanghai','YYYY-MM-DD HH24:MI:SS'),
     'invoice_present',a.paid_invoice_id is not null,
     'same_plus_invoice',md5(a.paid_invoice_id)='db6478af4b5a1e2863776154cb25b53d',
     'paid_to_end',coalesce(a.paid_through=a.current_period_end,false),
     'billing_issue',a.billing_issue is not null,
     'review_20',a.status in ('active','trialing') and a.tier in ('plus','pro')
       and a.stripe_subscription_id is not null and (a.paid_invoice_id is null or a.paid_through is null)
  ) from account a) as coverage,
  (select jsonb_build_object(
     'applied_this_cycle',count(*),
     'expected_order',bool_or(md5(u.id::text)='790e93e7ca492d425841cd2041d80ee3'),
     'sandbox_checkout',bool_and(coalesce(left(u.checkout_session_id,8)='cs_test_',false)),
     'payment_linked',bool_and(nullif(u.payment_intent_id,'') is not null and u.paid_at is not null and u.applied_at is not null),
     'base_cents',case when count(*)=1 then max(u.amount_cents) end,
     'total_cents',case when count(*)=1 then max(u.amount_total_cents) end,
     'usd_exclusive',bool_and(coalesce(u.currency='usd' and u.tax_mode='exclusive',false)),
     'refund_flag',bool_or(u.refund_status is not null or u.refund_id is not null)
  ) from upgrades u) as upgrade,
  (select jsonb_build_object(
     'subscription_receipts',count(*),'change_since_047b',count(*)-14,
     'cached_by_ledger_id',count(*) filter(where copies>0),
     'cleared_by_ledger_id',count(*) filter(where cleared),
     'uncached_not_cleared',count(*) filter(where copies=0 and not cleared),
     'duplicate_cache_ids',count(*) filter(where copies>1)
  ) from messages) as inbox,
  (select count(*) from public.plan_change_orders o join target t using(user_id)
   where o.status in ('pending','paid','scheduled','refund_required')) as open_orders;
