-- DecodEbook 048 · 第二批 · 订阅、账期、已付证据和排程
-- 先通过 046，再运行 047 兼容结构。不要在本步骤执行 047b。
-- 新列均向后兼容。既有订阅不自动认定为已付款，也不回填或扣除历史积分。
begin;
set local lock_timeout='5s';
do $$ begin
  if to_regclass('public.credit_usage_allocations') is null
      or to_regprocedure('public.billing_save_schedule(uuid,text,boolean)') is null then
    raise exception '048 requires 046 and 047';
  end if;
end $$;

alter table public.subscriptions
  add column if not exists billing_version bigint not null default 0,
  add column if not exists stripe_status text,
  add column if not exists stripe_observed_price_id text,
  add column if not exists stripe_observed_period_end timestamptz,
  add column if not exists stripe_schedule_id text,
  add column if not exists paid_invoice_id text,
  add column if not exists paid_invoice_price_id text,
  add column if not exists paid_through timestamptz,
  add column if not exists billing_issue text,
  add column if not exists stop_renewal_requested_at timestamptz;
alter table public.plan_change_orders
  add column if not exists stripe_customer_id text,
  add column if not exists refund_id text,
  add column if not exists refund_status text,
  add column if not exists refund_checked_at timestamptz,
  add column if not exists release_status text,
  add column if not exists released_at timestamptz;
create unique index if not exists plan_order_refund_once on public.plan_change_orders(refund_id) where refund_id is not null;
create index if not exists plan_order_schedule_lookup on public.plan_change_orders(stripe_subscription_id,schedule_id)
  where schedule_id is not null;

-- Changes to pack/bonus balances must not invalidate a subscription read or be overwritten by one.
create or replace function public.billing_bump_version()
returns trigger language plpgsql set search_path=pg_catalog,pg_temp as $$
begin
  if (new.stripe_subscription_id,new.stripe_customer_id,new.tier,new.status,new.stripe_price_id,
      new.current_period_start,new.current_period_end,new.cancel_at_period_end,new.stripe_status,
      new.stripe_observed_price_id,new.stripe_observed_period_end,new.stripe_schedule_id,
      new.paid_invoice_id,new.paid_invoice_price_id,new.paid_through,new.billing_issue,new.stop_renewal_requested_at)
     is distinct from
     (old.stripe_subscription_id,old.stripe_customer_id,old.tier,old.status,old.stripe_price_id,
      old.current_period_start,old.current_period_end,old.cancel_at_period_end,old.stripe_status,
      old.stripe_observed_price_id,old.stripe_observed_period_end,old.stripe_schedule_id,
      old.paid_invoice_id,old.paid_invoice_price_id,old.paid_through,old.billing_issue,old.stop_renewal_requested_at)
    then new.billing_version := old.billing_version+1;
    else new.billing_version := old.billing_version;
  end if;
  return new;
end $$;
drop trigger if exists billing_version_on_change on public.subscriptions;
create trigger billing_version_on_change before update on public.subscriptions
  for each row execute function public.billing_bump_version();

-- Payment evidence has already been read from Stripe by the Worker. One transaction
-- applies the status, actual price, covered interval, order and business receipt.
create or replace function public.billing_sync_subscription(
  p_user uuid, p_subscription text, p_customer text, p_version bigint, p_data jsonb
) returns text language plpgsql security definer set search_path=pg_catalog,pg_temp as $$
declare
  prev public.subscriptions%rowtype;
  ord public.plan_change_orders%rowtype;
  upgrade_order public.plan_change_orders%rowtype;
  raw_status text := p_data->>'status';
  terminal boolean := coalesce(raw_status in ('canceled','incomplete_expired'),false);
  mapped text := p_data->>'tier';
  price text := p_data->>'price';
  invoice text := p_data->>'invoice';
  invoice_price text := p_data->>'invoice_price';
  start_at timestamptz := (p_data->>'start')::timestamptz;
  end_at timestamptz := (p_data->>'end')::timestamptz;
  schedule text := p_data->>'schedule';
  cancel boolean := not terminal and coalesce((p_data->>'cancel')::boolean,false);
  issue text := p_data->>'issue';
  covered boolean := false;
  keep_prior boolean := false;
  new_status text;
  new_tier text;
  label text;
  receipt_key text;
  action_order uuid;
begin
  perform pg_advisory_xact_lock(hashtextextended(p_user::text,42));
  select * into prev from public.subscriptions where user_id=p_user for update;
  if not found or prev.stripe_subscription_id is distinct from p_subscription or p_customer is null
    or prev.stripe_customer_id is distinct from p_customer then return 'binding_conflict'; end if;
  if prev.billing_version is distinct from p_version then return 'refresh'; end if;
  if prev.status='canceled' and not terminal then return 'stale'; end if;
  if not terminal and start_at < prev.current_period_start then return 'stale'; end if;
  select * into ord from public.plan_change_orders where user_id=p_user and stripe_subscription_id=p_subscription
    and status in ('scheduled','pending','paid') for update;

  if not terminal and raw_status in ('active','trialing') and mapped in ('plus','pro') and price is not null
    and invoice is not null and invoice_price is not null and end_at>start_at and end_at>now() and issue is null then
    covered := invoice_price=price;
    -- A fixed USD 20 upgrade does not rewrite the original paid Plus invoice.
    if mapped='pro' and p_data->>'invoice_tier'='plus' then
      select * into upgrade_order from public.plan_change_orders where user_id=p_user
        and stripe_subscription_id=p_subscription and id::text=p_data->>'upgrade_id'
        and kind='upgrade_pro' and status in ('paid','applied') and period_start=start_at and period_end=end_at
        and amount_cents=2000 and amount_total_cents>=amount_cents and currency='usd' and payment_intent_id is not null
        and refund_status is null for update;
      covered := found;
      -- Never finalize a delayed top-up from a price snapshot alone. Let the
      -- Worker check that the charge is still paid and then re-read the result.
      if covered and upgrade_order.status='paid' then return 'awaiting_upgrade'; end if;
    end if;
    if not covered then issue := 'unverified_upgrade'; end if;
    -- A same-cycle Pro reversal must be finalized by billing_restore_plus.
    -- A subscription webhook may arrive between Stripe's write and our read-back.
    if covered and mapped='plus' and prev.tier='pro' and prev.current_period_start=start_at
       and prev.current_period_end=end_at and exists(
         select 1 from public.plan_change_orders where user_id=p_user and stripe_subscription_id=p_subscription
           and kind='upgrade_pro' and status='applied' and period_start=start_at and period_end=end_at) then
      return 'awaiting_reversal';
    end if;
  end if;
  if not terminal and not covered and issue is null then issue:='unconfirmed_invoice'; end if;
  keep_prior := not terminal and not covered and prev.paid_through is not null and prev.paid_through>now()
    and prev.paid_invoice_id is not null and prev.status in ('active','trialing') and prev.tier in ('plus','pro');
  new_status := case when terminal then 'canceled' when covered then raw_status when keep_prior then prev.status
    when raw_status in ('past_due','unpaid') then 'past_due' else 'incomplete' end;
  new_tier := case when terminal then 'free' when covered then mapped else prev.tier end;
  label := case when new_tier='pro' then 'Pro' else 'Plus' end;

  update public.subscriptions set
    tier=new_tier, status=new_status, stripe_status=raw_status,
    stripe_price_id=case when covered then price else prev.stripe_price_id end,
    stripe_observed_price_id=price, stripe_observed_period_end=end_at, stripe_schedule_id=schedule,
    current_period_start=case when covered then start_at else prev.current_period_start end,
    current_period_end=case when covered then end_at else prev.current_period_end end,
    paid_invoice_id=case when covered then invoice else prev.paid_invoice_id end,
    paid_invoice_price_id=case when covered then invoice_price else prev.paid_invoice_price_id end,
    paid_through=case when covered then end_at else prev.paid_through end,
    cancel_at_period_end=cancel, billing_issue=case when terminal or covered then null else issue end,
    stop_renewal_requested_at=case when terminal or cancel then null else prev.stop_renewal_requested_at end,
    updated_at=now() where user_id=p_user;

  if terminal then
    if ord.kind in ('cancel','downgrade_plus') and ord.status in ('scheduled','pending') then
      update public.plan_change_orders set status=case when kind='cancel' then 'applied' else 'canceled' end,
        applied_at=case when kind='cancel' then now() end,updated_at=now() where id=ord.id;
    end if;
    if prev.status<>'canceled' and prev.tier<>'free' then
      perform public.billing_note(p_user,'end:'||p_subscription,'Subscription ended — reverted to Free');
    end if;
    return 'ended';
  end if;

  if covered and mapped='plus' and ord.kind='downgrade_plus' and ord.status='scheduled'
     and (ord.period_end is null or start_at>=ord.period_end) then
    update public.plan_change_orders set status='applied',applied_at=now(),updated_at=now(),
      release_status=case when schedule is null then 'released' else 'pending' end where id=ord.id;
  elsif ord.kind='downgrade_plus' and ord.status='scheduled' and schedule is null and mapped='pro'
      and covered and (ord.period_end is null or start_at<ord.period_end) then
    update public.plan_change_orders set status='canceled',updated_at=now() where id=ord.id;
    perform public.billing_note(p_user,'schedule:'||ord.id||':canceled','Scheduled change to Plus undone — Pro continues');
  end if;

  if covered and new_tier<>prev.tier then
    receipt_key := case when upgrade_order.id is not null then 'apply:'||upgrade_order.id
      else 'cycle:'||p_subscription||':'||invoice||':'||new_tier end;
    perform public.billing_note(p_user,receipt_key,'Switched to '||label||' — plan updated');
  end if;
  if ord.kind='cancel' and ((cancel and ord.status='pending') or (not cancel and ord.status='scheduled')) then
    update public.plan_change_orders set status=case when cancel then 'scheduled' else 'canceled' end,
      updated_at=now() where id=ord.id;
    action_order:=ord.id;
  end if;
  if cancel is distinct from prev.cancel_at_period_end and new_tier in ('plus','pro') then
    receipt_key := case when action_order is not null then 'schedule:'||action_order||case when cancel then ':scheduled' else ':canceled' end
      else 'renewal:'||p_subscription||':'||prev.billing_version end;
    perform public.billing_note(p_user,receipt_key,case when cancel then
      label||' set to cancel — active until '||coalesce(to_char(coalesce(end_at,prev.current_period_end) at time zone 'UTC','YYYY-MM-DD'),'the period end')
      else label||' cancellation reverted — subscription continues' end);
  end if;
  if covered then return 'applied'; end if;
  return coalesce(issue,'unconfirmed_invoice');
end $$;

-- A price update by itself is not enough to mark a $20 order fulfilled.
create or replace function public.billing_apply_upgrade(p_order uuid,p_customer text,p_price text,p_plus_price text)
returns text language plpgsql security definer set search_path=pg_catalog,pg_temp as $$
declare
  owner uuid;
  ord public.plan_change_orders%rowtype;
  sub public.subscriptions%rowtype;
begin
  select * into ord from public.plan_change_orders where id=p_order;
  if not found or ord.payment_intent_id is null then return 'conflict'; end if;
  owner:=ord.user_id;
  perform pg_advisory_xact_lock(hashtextextended(ord.payment_intent_id,46));
  perform pg_advisory_xact_lock(hashtextextended(owner::text,42));
  select * into strict ord from public.plan_change_orders where id=p_order for update;
  select * into sub from public.subscriptions where user_id=owner for update;
  if not found or sub.stripe_subscription_id is distinct from ord.stripe_subscription_id
     or p_customer is null or sub.stripe_customer_id is distinct from p_customer
     or (ord.stripe_customer_id is not null and ord.stripe_customer_id<>p_customer)
     or sub.current_period_start is distinct from ord.period_start or sub.current_period_end is distinct from ord.period_end
     or sub.status<>'active' or ord.kind<>'upgrade_pro' or ord.status not in ('paid','applied')
     or ord.refund_status is not null or ord.payment_intent_id is null
     or ord.currency is distinct from 'usd' or ord.amount_cents is distinct from 2000
     or coalesce(ord.amount_total_cents,0)<2000 or sub.tier not in ('plus','pro')
     or sub.stripe_price_id is distinct from (case when sub.tier='plus' then p_plus_price else p_price end)
    then return 'conflict'; end if;
  if ord.status='applied' and sub.tier='pro' then return 'applied'; end if;
  if ord.period_end<=now() or sub.billing_issue is not null or
     exists(select 1 from public.billing_events where payment_intent=ord.payment_intent_id and reversal in ('full','partial','dispute'))
     then return 'conflict'; end if;
  update public.subscriptions set tier='pro',stripe_price_id=p_price,stripe_observed_price_id=p_price,
    updated_at=now() where user_id=owner;
  update public.plan_change_orders set status='applied',applied_at=now(),updated_at=now(),last_error=null where id=ord.id;
  perform public.billing_note(owner,'apply:'||ord.id,'Switched to Pro — plan updated');
  return 'applied';
end $$;

-- Money status is independent of the 045 fulfillment state. A pending refund is
-- never labeled as settled. The final system refund and receipt are atomic.
create or replace function public.billing_save_upgrade_refund(
  p_order uuid,p_intent text,p_refund text,p_status text,p_amount integer,p_currency text
) returns text language plpgsql security definer set search_path=pg_catalog,pg_temp as $$
declare
  ord public.plan_change_orders%rowtype;
  owner uuid;
begin
  select user_id into owner from public.plan_change_orders where id=p_order;
  if not found then return 'review'; end if;
  perform pg_advisory_xact_lock(hashtextextended(owner::text,42));
  select * into strict ord from public.plan_change_orders where id=p_order for update;
  if ord.payment_intent_id is distinct from p_intent or ord.kind<>'upgrade_pro' or p_refund is null or p_intent is null
      or ord.amount_total_cents is distinct from p_amount or ord.currency is distinct from p_currency
      or (ord.refund_id is not null and ord.refund_id<>p_refund)
      or ord.status not in ('refund_required','refunded') then return 'review'; end if;
  if ord.status='refunded' then return 'refunded'; end if;
  if p_status is null or p_status not in ('pending','requires_action','failed','canceled','succeeded') then return 'review'; end if;
  update public.plan_change_orders set refund_id=p_refund,refund_status=p_status,refund_checked_at=now(),
    status=case when p_status='succeeded' then 'refunded' else 'refund_required' end,
    last_error=case when p_status='succeeded' then null else 'Refund '||p_status end,updated_at=now()
    where id=p_order;
  if p_status='succeeded' then
    perform public.billing_note(owner,'refund:'||p_order,'Pro upgrade could not be applied — payment refunded, plan unchanged');
    return 'refunded';
  end if;
  return case when p_status='pending' then 'processing' else 'review' end;
end $$;

do $$
declare fn regprocedure;
begin
  foreach fn in array array[
    'public.billing_bump_version()'::regprocedure,
    'public.billing_sync_subscription(uuid,text,text,bigint,jsonb)'::regprocedure,
    'public.billing_save_upgrade_refund(uuid,text,text,text,integer,text)'::regprocedure,
    'public.billing_apply_upgrade(uuid,text,text,text)'::regprocedure
  ] loop
    execute format('revoke all on function %s from public,anon,authenticated',fn);
    execute format('grant execute on function %s to service_role',fn);
  end loop;
end $$;
notify pgrst,'reload schema';
commit;
select '048' as migration, to_regprocedure('public.billing_sync_subscription(uuid,text,text,bigint,jsonb)') is not null as sync_ready,
  to_regprocedure('public.billing_apply_upgrade(uuid,text,text,text)') is not null as upgrade_ready,
  exists(select 1 from pg_trigger where tgrelid='public.subscriptions'::regclass and tgname='billing_version_on_change' and tgenabled='O') as version_ready;
