-- DecodEbook 049 · 第三批 · 首购、支付确认和一次性结转
-- 必须已通过 046、047、048。不会自动处理历史重复收款，不保存付款链接。
begin;
set local lock_timeout='5s';
do $$
begin
  if to_regprocedure('public.billing_sync_subscription(uuid,text,text,bigint,jsonb)') is null then
    raise exception '049 requires 048';
  end if;
  if to_regclass('public.subscription_checkouts') is not null and
      obj_description(to_regclass('public.subscription_checkouts'),'pg_class') is distinct from 'DecodEbook subscription checkouts v049' then
    raise exception 'Inspect existing subscription_checkouts before installing 049';
  end if;
end $$;
create table if not exists public.subscription_checkouts (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  price_id text not null,
  stripe_customer_id text,
  stripe_session_id text unique,
  stripe_subscription_id text,
  status text not null check (status in ('creating','open','processing','applied','expired','failed','review')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  applied_at timestamptz,
  expires_at timestamptz,
  result_code text
);
comment on table public.subscription_checkouts is 'DecodEbook subscription checkouts v049';
alter table public.subscription_checkouts enable row level security;
revoke all on public.subscription_checkouts from public,anon,authenticated, service_role;
grant select on public.subscription_checkouts to service_role;
create unique index if not exists billing_one_open_checkout on public.subscription_checkouts(user_id)
  where status in ('creating','open','processing','review');
create unique index if not exists billing_one_applied_subscription on public.subscription_checkouts(stripe_subscription_id)
  where status='applied';
create index if not exists billing_checkout_user on public.subscription_checkouts(user_id,created_at desc);

-- Claim before calling Stripe. If the response is lost the same attempt (and Stripe
-- idempotency key) may be retried. Never assume a remote session expired by local time.
create or replace function public.billing_claim_checkout(p_user uuid,p_price text,p_customer text)
returns jsonb language plpgsql security definer set search_path=pg_catalog,pg_temp as $$
declare
  prev public.subscriptions%rowtype;
  attempt public.subscription_checkouts%rowtype;
  outcome text;
begin
  perform pg_advisory_xact_lock(hashtextextended(p_user::text,42));
  if not exists(select 1 from public.profiles where id=p_user) then return '{"action":"no_profile"}'; end if;
  select * into prev from public.subscriptions where user_id=p_user for update;
  if prev.stripe_customer_id is distinct from p_customer or
      (prev.user_id is not null and prev.status<>'canceled'
       and (prev.tier<>'free' or prev.status<>'active' or prev.stripe_subscription_id is not null)) then
    return '{"action":"existing"}';
  end if;
  select * into attempt from public.subscription_checkouts where user_id=p_user
    and status in ('creating','open','processing','review') for update;
  if not found then
    insert into public.subscription_checkouts(user_id,price_id,stripe_customer_id,status,expires_at)
      values(p_user,p_price,p_customer,'creating',date_trunc('second',now())+interval '1 hour') returning * into attempt;
    outcome:='create';
  elsif attempt.status='creating' and attempt.updated_at<now()-interval '20 seconds'
        and attempt.expires_at>now()+interval '30 minutes' and attempt.price_id=p_price
        and attempt.stripe_customer_id is not distinct from p_customer then
    update public.subscription_checkouts set updated_at=now() where id=attempt.id;
    outcome:='create';
  elsif attempt.status='creating' and attempt.expires_at<now() then
    -- No URL was ever handed out until the session id was saved. Quarantine uncertain creations.
    update public.subscription_checkouts set status='review',result_code='creation_unconfirmed',updated_at=now() where id=attempt.id;
    outcome:='review';
  elsif attempt.stripe_session_id is not null and attempt.status in ('open','processing') then outcome:='inspect';
  else outcome:='busy'; end if;
  return jsonb_build_object('action',outcome,'id',attempt.id,'price',attempt.price_id,'session',attempt.stripe_session_id,
    'customer',attempt.stripe_customer_id,'expires',extract(epoch from attempt.expires_at)::bigint);
end $$;

create or replace function public.billing_save_checkout(p_user uuid,p_attempt uuid,p_session text,p_status text)
returns boolean language plpgsql security definer set search_path=pg_catalog,pg_temp as $$
declare
  prior public.subscription_checkouts%rowtype;
begin
  if p_status not in ('open','processing','expired','failed') then raise exception 'Invalid checkout transition'; end if;
  perform pg_advisory_xact_lock(hashtextextended(p_user::text,42));
  select * into prior from public.subscription_checkouts where id=p_attempt and user_id=p_user for update;
  if not found or (prior.stripe_session_id is not null and prior.stripe_session_id is distinct from p_session) then return false; end if;
  if prior.status=p_status then return true; end if;
  if prior.status in ('applied','failed','expired','review') then return false; end if;
  if p_status='open' and prior.status<>'creating' then return false; end if;
  if p_session is null and (prior.status<>'creating' or p_status<>'failed') then return false; end if;
  update public.subscription_checkouts set stripe_session_id=p_session,status=p_status,updated_at=now() where id=prior.id;
  return true;
end $$;

-- One verified Checkout, one transaction. A failure in carry-over or the receipt rolls
-- back the subscription as well. A legacy link can never steal an active binding.
create or replace function public.billing_activate_checkout(
  p_user uuid,p_attempt uuid,p_session text,p_subscription text,p_customer text,p_data jsonb
) returns text language plpgsql security definer set search_path=pg_catalog,pg_temp as $$
declare
  prev public.subscriptions%rowtype;
  attempt public.subscription_checkouts%rowtype;
  price text := p_data->>'price';
  tier_name text := p_data->>'tier';
  start_at timestamptz := (p_data->>'start')::timestamptz;
  end_at timestamptz := (p_data->>'end')::timestamptz;
  invoice text := p_data->>'invoice';
  reason text;
begin
  if p_customer is null or p_subscription is null or p_session is null or invoice is null or price is null
    or tier_name is null or tier_name not in ('plus','pro') or coalesce(p_data->>'status','') not in ('active','trialing')
    or p_data->>'invoice_price' is distinct from price or p_data->>'issue' is not null
    or start_at is null or end_at is null or end_at<=start_at or end_at<=now() then return 'unverified'; end if;
  perform pg_advisory_xact_lock(hashtextextended(p_subscription,49));
  perform pg_advisory_xact_lock(hashtextextended(p_customer,49));
  perform pg_advisory_xact_lock(hashtextextended(p_user::text,42));
  select * into prev from public.subscriptions where user_id=p_user for update;
  select * into attempt from public.subscription_checkouts where stripe_session_id=p_session
    or (p_attempt is not null and id=p_attempt) order by (id=p_attempt) desc limit 1 for update;
  if attempt.id is not null and (attempt.user_id<>p_user or attempt.price_id<>price
      or (p_attempt is not null and p_attempt<>attempt.id)
      or (attempt.stripe_session_id is not null and attempt.stripe_session_id<>p_session)
      or (attempt.stripe_customer_id is not null and attempt.stripe_customer_id<>p_customer)) then return 'attempt_conflict'; end if;
  if p_attempt is not null and attempt.id is null then return 'missing_attempt'; end if;
  if attempt.status='applied' then
    if attempt.stripe_subscription_id<>p_subscription then return 'different_subscription'; end if;
    return 'duplicate';
  end if;
  if exists(select 1 from public.subscriptions where user_id<>p_user and
      (stripe_subscription_id=p_subscription or stripe_customer_id=p_customer)) then reason:='binding_conflict';
  elsif prev.stripe_subscription_id=p_subscription then
    if prev.status='canceled' then reason:='ended_subscription';
    elsif prev.stripe_customer_id is distinct from p_customer then reason:='different_customer';
    else return 'duplicate'; end if;
  elsif prev.user_id is not null and prev.status<>'canceled'
     and (prev.stripe_subscription_id is not null or prev.tier<>'free' or prev.status<>'active') then reason:='two_subscriptions';
  elsif prev.stripe_customer_id is not null and prev.stripe_customer_id<>p_customer then reason:='different_customer';
  elsif attempt.status in ('review','failed','expired') then reason:='already_closed';
  elsif attempt.id is null and exists(select 1 from public.subscription_checkouts where user_id=p_user
      and status in ('creating','open','processing','review')) then reason:='overlapping_legacy_checkout';
  end if;
  if reason is not null then
    update public.subscription_checkouts set status='review',result_code=reason,updated_at=now()
      where id=attempt.id and status in ('creating','open','processing');
    return reason;
  end if;
  if not exists(select 1 from public.profiles where id=p_user for update) then raise exception 'Missing user profile'; end if;
  if attempt.id is null then
    insert into public.subscription_checkouts(user_id,price_id,stripe_session_id,stripe_customer_id,status)
      values(p_user,price,p_session,p_customer,'processing') returning * into attempt;
  end if;
  perform public.carry_over_free_credits(p_user);
  if not exists(select 1 from public.profiles where id=p_user and free_carried_over) then raise exception 'Carry-over did not commit'; end if;
  insert into public.subscriptions(user_id,stripe_customer_id,stripe_subscription_id,stripe_price_id,tier,status,
    current_period_start,current_period_end,cancel_at_period_end,stripe_status,stripe_observed_price_id,
    stripe_observed_period_end,paid_through,paid_invoice_id,paid_invoice_price_id,updated_at)
  values (p_user,p_customer,p_subscription,price,tier_name,p_data->>'status',start_at,end_at,
    coalesce((p_data->>'cancel')::boolean,false),p_data->>'status',price,end_at,end_at,invoice,price,now())
  on conflict(user_id) do update set
    stripe_customer_id=p_customer,stripe_subscription_id=p_subscription,stripe_price_id=price,tier=tier_name,
    status=excluded.status,current_period_start=start_at,current_period_end=end_at,
    cancel_at_period_end=excluded.cancel_at_period_end,stripe_status=excluded.status,stripe_observed_price_id=price,
    stripe_observed_period_end=end_at,paid_through=end_at,paid_invoice_id=invoice,paid_invoice_price_id=price,
    stripe_schedule_id=null,billing_issue=null,stop_renewal_requested_at=null,updated_at=now()
  where subscriptions.status='canceled' or (subscriptions.stripe_subscription_id is null and subscriptions.tier='free');
  if not found then raise exception 'Subscription changed during checkout'; end if;
  update public.subscription_checkouts set status='applied',stripe_session_id=p_session,stripe_customer_id=p_customer,
      stripe_subscription_id=p_subscription,applied_at=now(),updated_at=now() where id=attempt.id;
  perform public.billing_note(p_user,'activate:'||p_subscription,
      'Welcome to '||case when tier_name='pro' then 'Pro' else 'Plus' end||' — your plan is active');
  return 'applied';
end $$;

do $$
declare fn regprocedure;
begin
  foreach fn in array array[
    'public.billing_claim_checkout(uuid,text,text)'::regprocedure,
    'public.billing_save_checkout(uuid,uuid,text,text)'::regprocedure,
    'public.billing_activate_checkout(uuid,uuid,text,text,text,jsonb)'::regprocedure
  ] loop
    execute format('revoke all on function %s from public,anon,authenticated',fn);
    execute format('grant execute on function %s to service_role',fn);
  end loop;
end $$;
notify pgrst,'reload schema';
commit;
select '049' as migration, (select relrowsecurity from pg_class where oid='public.subscription_checkouts'::regclass) as rls_enabled,
  not has_table_privilege('authenticated','public.subscription_checkouts','select') as private_attempts,
  to_regprocedure('public.billing_activate_checkout(uuid,uuid,text,text,text,jsonb)') is not null as activation_ready;
