-- DecodEbook · 正式库发布前只读基准。适用于已具备 041 基础结构的 Supabase 项目。
-- 在 045 前和迁移后均可整份执行。只统计数量，不写入，不调用外部服务，也不返回账号或交易编号。
-- 价格来自 wrangler.jsonc 的正式环境。旧版 Pro 沿用 9.99 的价格时需按原单复核。
-- 只检查本地记录。对象存在不代表迁移完整，余额汇总不可用来推断单个账号的金额。
with prices(tier,price_id) as (
  values ('plus','price_1UMKhHC4Xp42vcb2L9Ja1erD'), ('pro','price_1UfFNFC4Xp42vcb2zrB4MTre')
), accounts as (
  select s.*,
    s.tier in ('plus','pro') and s.status in ('active','trialing') as paid,
    nullif(btrim(s.stripe_subscription_id),'') is not null as linked,
    p.tier as price_tier
  from public.subscriptions s left join prices p on p.price_id=s.stripe_price_id
), sub_summary as (
  select count(*) as subscription_rows,
    count(*) filter (where paid and tier='plus') as active_plus,
    count(*) filter (where paid and tier='pro') as active_pro,
    count(*) filter (where paid and not linked) as inspect_manual_tiers,
    count(*) filter (where paid and linked and nullif(btrim(stripe_customer_id),'') is null) as inspect_customer,
    count(*) filter (where paid and linked and price_tier is null) as inspect_unknown_price,
    count(*) filter (where paid and linked and price_tier<>tier) as inspect_tier_price,
    count(*) filter (where paid and linked and (current_period_start is null or current_period_end is null
      or current_period_start>=current_period_end or current_period_start>now() or current_period_end<=now())) as inspect_period,
    count(*) filter (where status in ('past_due','incomplete')) as inspect_awaiting_payment,
    count(*) filter (where paid and cancel_at_period_end) as stop_at_period_end,
    count(*) filter (where pack_credits_balance is null or pack_credits_purchased is null
      or pack_credits_balance<0 or pack_credits_balance>pack_credits_purchased) as inspect_pack_balance,
    coalesce(sum(pack_credits_balance),0) as pack_balance,
    coalesce(sum(pack_credits_purchased),0) as pack_purchased
  from accounts
), pack_summary as (
  select count(*) filter (where left(stripe_session_id,8)='cs_test_') as inspect_test_packs,
    count(*) filter (where refunded) as refunded_packs,
    count(*) filter (where not refunded and nullif(btrim(stripe_session_id),'') is null) as inspect_unlinked_packs
  from public.credit_pack_purchases
)
select
  to_regclass('public.plan_change_orders') is not null as orders_045,
  to_regclass('public.billing_events') is not null as events_046,
  to_regclass('public.credit_usage_allocations') is not null as allocations_047,
  to_regprocedure('public.billing_sync_subscription(uuid,text,text,bigint,jsonb)') is not null as sync_048,
  to_regclass('public.subscription_checkouts') is not null as checkout_049,
  exists(select 1 from pg_catalog.pg_attribute where attrelid='public.usage_logs'::regclass
    and attname='wallet_version' and not attisdropped) as wallet_047b,
  to_regclass('public.payment_reversals') is not null as reversals_050,
  (select count(*) from pg_catalog.pg_trigger where tgrelid='public.usage_logs'::regclass and not tgisinternal
    and tgfoid=to_regprocedure('public.deplete_wallet_on_usage()') and tgenabled in ('O','A')) as active_wallet_triggers,
  (select count(*) from (select user_id from accounts group by user_id having count(*)>1) d) as duplicate_users,
  (select count(*) from (select stripe_subscription_id from accounts where linked
    group by stripe_subscription_id having count(*)>1) d) as duplicate_subscription_ids,
  s.*,p.*,
  (select coalesce(sum(balance),0) from public.bonus_credits) as bonus_balance,
  (select count(*) from public.bonus_credits where balance<0) as inspect_negative_bonus,
  (select count(*) from public.credit_reservations where expires_at>now()) as active_holds,
  (select count(*) from public.credit_ledger where type='subscription') as subscription_receipts
from sub_summary s cross join pack_summary p;
