-- DecodEbook · 只读 · 050 之后的新沙盒 Plus 首购。整份运行，无需填账号。
-- 最近 10 次测试结账各一行。按激活时间和订阅末六位选临时账号对应行。
-- registered_beijing 为当前 Auth 账号创建时间，checkout_beijing 为发起结账时间，
-- activated_beijing 为本次开通写入时间。三者均为北京时间，只有成功匹配时才显示注册时间。
-- earlier_subscription_receipts 只数发起结账前保留的订阅流水，不包含全站公告。
-- B2 可在升档后一次复核注册与补差。checkout_events 仅指首购，upgrade 仅指当前账期。
-- 本期恰有一笔已生效升档时才显示 upgrade。金额单位为美分，不会显示完整支付编号。
-- upgrade_attempts 统计同一账号、订阅及账期的补差单。pending 可以是离开结账后仍可继续使用的链接。
-- sessions 为不同结账链接数，receipts 为补差生效的后台确认数。二者都不能当作 Stripe 扣款笔数。
-- B3/B4 的 plan.downgrade 显示本次预约或恰好在本期起点生效的降档。
-- 发票事件仅核对已处理的付款回调。实际续费金额和发票状态需在沙盒查验。
-- renewal 对比最近一次同步的 Stripe 状态与最后已付周期。observed_ahead=true 时，
-- 不要把旧周期的 paid_to_end、paid_event 或月额度当成新周期已付款的证据。
-- monthly_grants / monthly_total 只数最后已付周期起点的整月发放，不含补差、结转或包。
-- 不查旧 Pro 的原始结账，不读 Stripe。某笔未完成的结账不会借用关联账号的其他订阅。
-- 若以时钟快进，下一账期可能晚于数据库实际时间。下方显示账期本身，不据此制造交易。
with attempts as (
  select c.* from public.subscription_checkouts c
   where c.price_id='price_1TgRkHFqmNp5yslBaez0dGoc'
     and (left(c.stripe_session_id,8)='cs_test_' or c.stripe_session_id is null)
   order by c.created_at desc, c.id desc limit 10
), bound as materialized (
  select c.id, c.user_id, c.created_at, c.applied_at, u.created_at as registered_at,
         c.stripe_session_id, c.stripe_subscription_id, c.stripe_customer_id,
         c.status as attempt_status, c.result_code, s.user_id is not null as matched,
         s.status, s.tier, s.billing_issue, s.paid_invoice_id, s.paid_invoice_price_id,
         s.stripe_status, s.stripe_observed_period_end,
         s.current_period_start, s.current_period_end, s.paid_through, s.cancel_at_period_end,
         case when s.user_id is not null then public.get_user_credits(c.user_id) end as wallet,
         case when s.user_id is not null then public.get_available_with_holds(c.user_id) end as available
    from attempts c left join public.subscriptions s on c.status='applied' and c.user_id=s.user_id
     and s.stripe_subscription_id=c.stripe_subscription_id and s.stripe_customer_id=c.stripe_customer_id
    left join auth.users u on u.id=s.user_id
)
select to_char(b.registered_at at time zone 'Asia/Shanghai','YYYY-MM-DD HH24:MI:SS') as registered_beijing,
  to_char(b.created_at at time zone 'Asia/Shanghai','YYYY-MM-DD HH24:MI:SS') as checkout_beijing,
  to_char(b.applied_at at time zone 'Asia/Shanghai','YYYY-MM-DD HH24:MI:SS') as activated_beijing,
  right(b.stripe_subscription_id,6) as sub_tail, b.attempt_status as checkout, b.result_code,
  b.matched as same_binding,
  case when b.matched then (select count(*) from public.credit_ledger l
    where l.user_id=b.user_id and l.type='subscription' and l.created_at<b.created_at)
  end as earlier_subscription_receipts,
  case when b.matched then jsonb_build_object(
    'tier',b.wallet->>'tier','status',b.status,
    'start_beijing',to_char(b.current_period_start at time zone 'Asia/Shanghai','YYYY-MM-DD HH24:MI:SS'),
    'end_beijing',to_char(b.current_period_end at time zone 'Asia/Shanghai','YYYY-MM-DD HH24:MI:SS'),
    'paid_to_end',case when b.status in ('active','trialing') and b.tier in ('plus','pro') then
      coalesce(nullif(b.paid_invoice_id,'') is not null and b.paid_through=b.current_period_end,false) end,
    'invoice_plan',case b.paid_invoice_price_id when 'price_1TgRkHFqmNp5yslBaez0dGoc' then 'plus'
       when 'price_1UfFu1FqmNp5yslBMcOzPCb4' then 'pro' end,
    'stop',b.cancel_at_period_end,'issue',b.billing_issue is not null,
    'scheduled',(select max(kind) from public.plan_change_orders o where o.user_id=b.user_id
       and o.stripe_subscription_id=b.stripe_subscription_id and o.status='scheduled'),
    'downgrade',(select jsonb_build_object(
       'status',o.status,'effective_beijing',to_char(o.effective_at at time zone 'Asia/Shanghai','YYYY-MM-DD HH24:MI:SS'),
       'scheduled_receipt',exists(select 1 from public.credit_ledger l where l.user_id=b.user_id and l.type='subscription'
          and l.billing_key=encode(sha256(convert_to('schedule:'||o.id::text||':scheduled','UTF8')),'hex')),
       'release',o.release_status,
       'switch_receipt',case when o.status='applied' then exists(
          select 1 from public.credit_ledger l where l.user_id=b.user_id and l.type='subscription'
            and l.billing_key=encode(sha256(convert_to('cycle:'||b.stripe_subscription_id||':'||b.paid_invoice_id||':plus','UTF8')),'hex')) end,
       'paid_event',case when o.status='applied' then exists(
          select 1 from public.billing_events e where not e.livemode and e.object_id=b.paid_invoice_id
            and e.event_type in ('invoice.paid','invoice.payment_succeeded') and e.state='processed') end
       ) from public.plan_change_orders o where o.user_id=b.user_id and o.stripe_subscription_id=b.stripe_subscription_id
         and o.kind='downgrade_plus' and (o.status='scheduled' or (o.status='applied' and o.period_end=b.current_period_start))
       order by (o.status='scheduled') desc,o.created_at desc,o.id desc limit 1),
    'upgrades_this_period',up.applied_count
  ) end as plan,
  case when b.matched then jsonb_build_object(
    'available',b.available,'allowance',public.tier_monthly_credits(b.wallet->>'tier'),
    'used',(b.wallet->>'credits_used')::integer,'held',(b.wallet->>'credits_held')::integer,
    'pack',(b.wallet->>'pack_credits')::integer,'bonus',(b.wallet->>'bonus_credits')::integer,
    'carryover_done',(select free_carried_over from public.profiles where id=b.user_id)
  ) end as credits,
  case when b.matched then (
    select jsonb_build_object(
      'welcome',count(*) filter(where l.billing_key=encode(sha256(convert_to('activate:'||b.stripe_subscription_id,'UTF8')),'hex')),
      'carryover_count',count(*) filter(where l.type='bonus' and l.reason='Free credits carried over'),
      'carried',coalesce(sum(l.delta) filter(where l.type='bonus' and l.reason='Free credits carried over'),0),
      'plan_receipts',count(*) filter(where l.type='subscription')
    ) from public.credit_ledger l where l.user_id=b.user_id and l.created_at>=b.created_at
  ) end as receipts,
  (select count(*) from public.billing_events e where not e.livemode
     and e.object_id=b.stripe_session_id and e.event_type in ('checkout.session.completed','checkout.session.async_payment_succeeded')
     and e.state='processed') as checkout_events,
  up.details as upgrade,
  case when b.matched then (
    select jsonb_build_object(
      'orders',count(*),
      'sessions',count(distinct nullif(o.checkout_session_id,'')),
      'pending',count(*) filter (where o.status='pending'),
      'paid_not_applied',count(*) filter (where o.status='paid'),
      'canceled',count(*) filter (where o.status='canceled'),
      'failed',count(*) filter (where o.status='failed'),
      'applied',count(*) filter (where o.status='applied'),
      'reversals',count(*) filter (where o.status in ('refunded','refund_required','reversed')),
      'receipts',count(l.id)
    ) from public.plan_change_orders o
    left join public.credit_ledger l on l.user_id=o.user_id and l.type='subscription'
      and l.billing_key=encode(sha256(convert_to('apply:'||o.id::text,'UTF8')),'hex')
    where o.user_id=b.user_id and o.stripe_subscription_id=b.stripe_subscription_id
      and o.kind='upgrade_pro' and o.period_start=b.current_period_start and o.period_end=b.current_period_end
  ) end as upgrade_attempts,
  case when b.matched then (
    select jsonb_build_object(
      'stripe_status',b.stripe_status,
      'observed_end_beijing',to_char(b.stripe_observed_period_end at time zone 'Asia/Shanghai','YYYY-MM-DD HH24:MI:SS'),
      'paid_through_beijing',to_char(b.paid_through at time zone 'Asia/Shanghai','YYYY-MM-DD HH24:MI:SS'),
      'observed_ahead',b.stripe_observed_period_end>b.paid_through,
      'paid_event',exists(select 1 from public.billing_events e
        where not e.livemode and e.object_id=b.paid_invoice_id and e.state='processed'
          and e.event_type in ('invoice.paid','invoice.payment_succeeded')),
      'monthly_grants',count(*),'monthly_total',coalesce(sum(l.delta),0)
    ) from public.credit_ledger l
    where l.user_id=b.user_id and b.paid_invoice_id is not null and b.paid_through=b.current_period_end
      and l.created_at=b.current_period_start and l.type='monthly'
      and l.reason in ('Monthly credits · Plus','Monthly credits · Pro') and l.delta>0
  ) end as renewal
from bound b
left join lateral (
  select count(*) as applied_count, case when count(*)=1 then jsonb_build_object(
    'base_cents',max(o.amount_cents),'total_cents',max(o.amount_total_cents),
    'usd_exclusive',bool_and(coalesce(o.currency='usd' and o.tax_mode='exclusive',false)),
    'same_customer',bool_and(o.stripe_customer_id is not distinct from b.stripe_customer_id),
    'sandbox_checkout',bool_and(coalesce(left(o.checkout_session_id,8)='cs_test_',false)),
    'payment_linked',bool_and(nullif(o.payment_intent_id,'') is not null and o.paid_at is not null and o.applied_at is not null),
    'refund_flag',bool_or(o.refund_status is not null or o.refund_id is not null),
    'receipt',bool_and(exists(select 1 from public.credit_ledger l where l.user_id=o.user_id and l.type='subscription'
       and l.billing_key=encode(sha256(convert_to('apply:'||o.id::text,'UTF8')),'hex'))),
    'checkout_processed',bool_and(exists(select 1 from public.billing_events e where not e.livemode
       and e.object_id=o.checkout_session_id and e.event_type in ('checkout.session.completed','checkout.session.async_payment_succeeded')
       and e.state='processed'))
  ) end as details
  from public.plan_change_orders o where b.matched and o.user_id=b.user_id
    and o.stripe_subscription_id=b.stripe_subscription_id and o.kind='upgrade_pro' and o.status='applied'
    and o.period_start=b.current_period_start and o.period_end=b.current_period_end
) up on true
order by b.created_at desc,b.id desc;
