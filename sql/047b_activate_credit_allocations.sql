-- DecodEbook 047b · 第四批 · 积分来源切换，编号沿用 047
-- 仅在 046 → 047 → 048 → 049 已通过且 _audit/billing_047b_before.sql 已复核后执行。
-- 一个事务中接管 041 原触发器。不会补发、清空预留或重算历史钱包。
-- 失败会回滚。切换后有新消费时不要直接重跑 041，旧算法无法识别新来源。
begin;
set local lock_timeout='5s';
set local statement_timeout='90s';
do $$
begin
  if to_regprocedure('public.billing_activate_checkout(uuid,uuid,text,text,text,jsonb)') is null
     or to_regclass('public.credit_usage_allocations') is null then raise exception '047b requires 047, 048 and 049'; end if;
  if (select count(*) from pg_trigger where tgrelid='public.usage_logs'::regclass and not tgisinternal
      and tgfoid='public.deplete_wallet_on_usage()'::regprocedure and tgenabled in ('O','A'))<>1 then
    raise exception 'Expected exactly one active wallet trigger';
  end if;
  if not exists(select 1 from pg_index i join pg_attribute a on a.attrelid=i.indrelid and a.attnum=i.indkey[0]
      where i.indrelid='public.usage_logs'::regclass and a.attname='usage_id' and i.indisvalid
      and i.indisunique and i.indnkeyatts=1 and i.indpred is null) then raise exception 'Missing unique usage id'; end if;
end $$;

-- Freeze the legacy basis in the same transaction that installs the new trigger.
-- Newly inserted rows receive version 2 even within a multi-row INSERT.
lock table public.usage_logs, public.subscriptions, public.credit_reservations in share row exclusive mode;
select set_config('decodebook.initial_047b',
  (not exists(select 1 from pg_attribute where attrelid='public.usage_logs'::regclass and attname='wallet_version' and not attisdropped))::text,true);
alter table public.usage_logs add column if not exists wallet_version smallint not null default 1;
alter table public.usage_logs alter column wallet_version set default 2;
alter table public.credit_reservations
  add column if not exists held_tier text,
  add column if not exists held_start timestamptz,
  add column if not exists held_subscription text,
  add column if not exists held_allowance integer;
alter table public.subscriptions
  add column if not exists basis_subscription text,
  add column if not exists basis_period_start timestamptz,
  add column if not exists basis_used integer,
  add column if not exists basis_review boolean not null default false;

-- Historical overage cannot be reliably assigned to a bonus or a purchase.
-- Preserve exactly the old capped usage for a pre-existing current paid period.
with basis as (
  select s.user_id,s.stripe_subscription_id,s.current_period_start,s.tier,s.status,
    coalesce((select sum(u.credits_cost) from public.usage_logs u where u.user_id=s.user_id
      and u.wallet_version=1 and u.created_at>=s.current_period_start),0) as raw_used
  from public.subscriptions s
  where current_setting('decodebook.initial_047b')='true' and s.basis_used is null and s.tier in ('plus','pro') and s.current_period_start is not null
    and exists(select 1 from public.usage_logs u where u.user_id=s.user_id and u.wallet_version=1
               and u.created_at>=s.current_period_start)
)
update public.subscriptions s set basis_subscription=b.stripe_subscription_id,basis_period_start=b.current_period_start,
  basis_used=least(public.tier_monthly_credits(b.tier),b.raw_used)::integer,
  basis_review=b.status not in ('active','trialing') or (b.tier='pro' and b.raw_used>1000 and
    exists(select 1 from public.plan_change_orders o where o.user_id=s.user_id and o.kind='upgrade_pro'
        and o.period_start=b.current_period_start and o.status in ('applied','reversed')))
  from basis b where b.user_id=s.user_id;

create or replace function public.billing_base_used(p_user uuid,p_tier text,p_start timestamptz,p_sub text)
returns integer language plpgsql security definer set search_path=pg_catalog,pg_temp as $$
declare
  base bigint:=0;
  consumed bigint:=0;
begin
  if p_tier='free' then
    if exists(select 1 from public.profiles where id=p_user and free_carried_over) then
      return public.tier_monthly_credits('free');
    end if;
    select coalesce(sum(credits_cost),0) into base from public.usage_logs
      where user_id=p_user and created_at>=p_start and wallet_version=1;
    select coalesce(sum(allowance_used),0) into consumed from public.credit_usage_allocations where user_id=p_user and tier='free';
  else
    select coalesce(basis_used,0) into base from public.subscriptions where user_id=p_user
      and basis_period_start=p_start and basis_subscription is not distinct from p_sub;
    select coalesce(sum(allowance_used),0) into consumed from public.credit_usage_allocations
      where user_id=p_user and period_start=p_start and tier<>'free' and stripe_subscription_id is not distinct from p_sub;
  end if;
  return least(public.tier_monthly_credits(p_tier),coalesce(base,0)+coalesce(consumed,0))::int;
end $$;

-- The opaque account response does not expose any Stripe references.
create or replace function public.get_user_credits(p_user_id uuid)
returns json language plpgsql security definer set search_path=pg_catalog,pg_temp as $$
declare
  sub public.subscriptions%rowtype;
  effective text:='free';
  paid_id text;
  started timestamptz;
  base_used integer;
  held integer;
  bonus integer;
begin
  select * into sub from public.subscriptions where user_id=p_user_id;
  if sub.status in ('active','trialing') and sub.tier in ('plus','pro')
      and (sub.paid_through is null or sub.paid_through>now()) then
    effective:=sub.tier;
    paid_id:=sub.stripe_subscription_id;
  end if;
  started:=public.credit_period_start(p_user_id,effective,sub.current_period_start);
  base_used:=public.billing_base_used(p_user_id,effective,started,paid_id);
  select balance into bonus from public.bonus_credits where user_id=p_user_id;
  select coalesce(sum(credits-case when held_start is not null and
    (held_start<>started or held_subscription is distinct from paid_id) and held_tier<>'free'
      then coalesce(held_allowance,0) else 0 end),0) into held
    from public.credit_reservations where user_id=p_user_id and expires_at>now();
  return json_build_object('tier',effective,'period_start',started,
    'period_end',case when effective<>'free' then sub.current_period_end end,
    'cancel_at_period_end',case when effective<>'free' then sub.cancel_at_period_end else false end,
    'credits_used',base_used,'pack_credits',coalesce(sub.pack_credits_balance,0),
    'pack_purchased',coalesce(sub.pack_credits_purchased,0),'bonus_credits',coalesce(bonus,0),
    'credits_held',held);
end $$;

-- One actual charge. An outstanding hold is settled by the same transaction.
-- Two rows in a single INSERT see only earlier allocations, never later raw rows.
create or replace function public.deplete_wallet_on_usage()
returns trigger language plpgsql security definer set search_path=pg_catalog,pg_temp as $$
declare
  balance json;
  held public.credit_reservations%rowtype;
  effective text;
  started timestamptz;
  sub_id text;
  base integer;
  bonus integer:=0;
  pack integer:=0;
  rest integer;
  old_hold boolean:=false;
begin
  if new.user_id is null or coalesce(new.credits_cost,0)<=0 then return new; end if;
  if new.wallet_version<>2 then raise exception 'Unsupported new usage version'; end if;
  perform pg_advisory_xact_lock(hashtextextended(new.user_id::text,42));
  if new.usage_id is not null then
    delete from public.credit_reservations where usage_id=new.usage_id and user_id=new.user_id returning * into held;
  end if;
  balance:=public.get_user_credits(new.user_id);
  effective:=balance->>'tier';
  started:=(balance->>'period_start')::timestamptz;
  if effective<>'free' then select stripe_subscription_id into sub_id from public.subscriptions where user_id=new.user_id; end if;
  old_hold:=held.held_start is not null and held.held_tier<>'free' and
    (held.held_start<>started or held.held_subscription is distinct from sub_id);
  if new.action='creditCarryover' and current_setting('decodebook.carry_user',true)=new.user_id::text then
    -- Consumption marker for the grant already transferred to bonus. Never debit it again.
    base:=new.credits_cost;
    effective:='free';
    started:=new.created_at;
    sub_id:=null;
  elsif old_hold then
    effective:=held.held_tier;
    started:=held.held_start;
    sub_id:=held.held_subscription;
    base:=least(new.credits_cost,held.held_allowance,
        greatest(0,public.tier_monthly_credits(effective)-public.billing_base_used(new.user_id,effective,started,sub_id)));
    -- A settled job still appears as a full negative usage entry in history.
    -- Offset just the part previously included in the closing reset. No wallet grant.
    if base>0 and exists(select 1 from public.credit_ledger where user_id=new.user_id
        and billing_key='reset:'||md5(coalesce(sub_id,'')||':'||extract(epoch from started)::text)) then
      insert into public.credit_ledger(user_id,delta,type,reason,billing_key)
        values(new.user_id,base,'monthly','Previous period credits used by a reserved task','settle:'||new.usage_id);
    end if;
  else
    base:=least(new.credits_cost,greatest(0,public.tier_monthly_credits(effective)-(balance->>'credits_used')::int));
  end if;
  rest:=new.credits_cost-base;
  if rest>0 then
    select least(rest,greatest(0,balance_row.balance)) into bonus from public.bonus_credits balance_row
      where user_id=new.user_id for update;
    bonus:=coalesce(bonus,0);
    if bonus>0 then
      update public.bonus_credits b set balance=b.balance-bonus,updated_at=now() where b.user_id=new.user_id;
      rest:=rest-bonus;
    end if;
  end if;
  if rest>0 then
    select least(rest,greatest(0,pack_credits_balance)) into pack from public.subscriptions where user_id=new.user_id for update;
    pack:=coalesce(pack,0);
    if pack>0 then
      update public.subscriptions set pack_credits_balance=pack_credits_balance-pack,updated_at=now() where user_id=new.user_id;
      rest:=rest-pack;
    end if;
  end if;
  insert into public.credit_usage_allocations(usage_log_id,usage_id,user_id,stripe_subscription_id,
    period_start,tier,cost,allowance_used,bonus_used,pack_used,uncovered,created_at)
  values(new.id,new.usage_id,new.user_id,sub_id,started,effective,new.credits_cost,base,bonus,pack,rest,coalesce(new.created_at,now()));
  return new;
end $$;

-- Existing 038 public signature. Count only the once-per-user Free allowance.
create or replace function public.carry_over_free_credits(p_user_id uuid)
returns integer language plpgsql security definer set search_path=pg_catalog,pg_temp as $$
declare first_seen timestamptz; remaining integer;
begin
  perform pg_advisory_xact_lock(hashtextextended(p_user_id::text,42));
  select coalesce(first_seen_at,'1970-01-01'::timestamptz) into first_seen
    from public.profiles where id=p_user_id and not coalesce(free_carried_over,false) for update;
  if not found then return 0; end if;
  remaining:=greatest(0,public.tier_monthly_credits('free')-public.billing_base_used(p_user_id,'free',first_seen,null));
  update public.profiles set free_carried_over=true where id=p_user_id;
  if remaining=0 then return 0; end if;
  insert into public.bonus_credits(user_id,balance,updated_at) values(p_user_id,remaining,now())
    on conflict(user_id) do update set balance=bonus_credits.balance+remaining,updated_at=now();
  insert into public.credit_ledger(user_id,delta,type,reason) values(p_user_id,remaining,'bonus','Free credits carried over');
  perform set_config('decodebook.carry_user',p_user_id::text,true);
  insert into public.usage_logs(user_id,action,model,credits_cost,cost_cents,usage_id,created_at)
    values(p_user_id,'creditCarryover','carryover',remaining,0,gen_random_uuid(),first_seen);
  perform set_config('decodebook.carry_user','',true);
  return remaining;
end $$;

create or replace function public.get_available_with_holds(p_user_id uuid)
returns int language plpgsql security definer set search_path=pg_catalog,pg_temp as $$
declare v json;
begin
  v:=public.get_user_credits(p_user_id);
  return greatest(0,public.tier_monthly_credits(v->>'tier')-(v->>'credits_used')::int
    +(v->>'pack_credits')::int+(v->>'bonus_credits')::int-(v->>'credits_held')::int);
end $$;

create or replace function public.reserve_credits(p_user_id uuid,p_usage_id uuid,p_credits int)
returns json language plpgsql security definer set search_path=pg_catalog,pg_temp as $$
declare
  v json;
  existing public.credit_reservations%rowtype;
  effective text;
  started timestamptz;
  sub_id text;
  remaining integer;
  available integer;
  held_base integer;
begin
  if p_user_id is null or p_usage_id is null or coalesce(p_credits,0)<=0 then
    return json_build_object('ok',false,'error','invalid_reservation');
  end if;
  perform pg_advisory_xact_lock(hashtextextended(p_user_id::text,42));
  delete from public.credit_reservations where user_id=p_user_id and expires_at<=now();
  if exists(select 1 from public.usage_logs where usage_id=p_usage_id) then
    return json_build_object('ok',false,'error','already_settled');
  end if;
  select * into existing from public.credit_reservations where usage_id=p_usage_id;
  if found then
    if existing.user_id=p_user_id and existing.credits=p_credits then
      return json_build_object('ok',true,'idempotent',true);
    end if;
    return json_build_object('ok',false,'error','reservation_conflict');
  end if;
  v:=public.get_user_credits(p_user_id);
  effective:=v->>'tier';
  started:=(v->>'period_start')::timestamptz;
  if effective<>'free' then select stripe_subscription_id into sub_id from public.subscriptions where user_id=p_user_id; end if;
  remaining:=greatest(0,public.tier_monthly_credits(effective)-(v->>'credits_used')::int);
  available:=greatest(0,remaining+(v->>'pack_credits')::int+(v->>'bonus_credits')::int-(v->>'credits_held')::int);
  if available<p_credits then
    return json_build_object('ok',false,'available',available,'required',p_credits,'tier',effective);
  end if;
  select coalesce(sum(coalesce(held_allowance,credits)),0) into held_base from public.credit_reservations
    where user_id=p_user_id and expires_at>now() and
      (held_start is null or (held_start=started and held_subscription is not distinct from sub_id));
  insert into public.credit_reservations(usage_id,user_id,credits,held_tier,held_start,held_subscription,held_allowance)
    values(p_usage_id,p_user_id,p_credits,effective,started,sub_id,least(p_credits,greatest(0,remaining-held_base)))
    on conflict(usage_id) do nothing;
  if not found then return json_build_object('ok',false,'error','reservation_conflict'); end if;
  return json_build_object('ok',true,'available',available,'tier',effective);
end $$;

-- Retain the old signature for in-flight Workers. New Workers release failed jobs by owner.
create or replace function public.billing_release_reservation(p_user uuid,p_usage uuid)
returns boolean language plpgsql security definer set search_path=pg_catalog,pg_temp as $$
begin
  perform pg_advisory_xact_lock(hashtextextended(p_user::text,42));
  delete from public.credit_reservations where user_id=p_user and usage_id=p_usage;
  return found;
end $$;

-- The old referral function keeps its verified-email, canonical-email, IP and 10-reward
-- checks. A carry-over marker is neither generation activity nor a referral conversion.
create or replace function public.trg_referral_engagement()
returns trigger language plpgsql security definer set search_path=pg_catalog,pg_temp as $$
declare referrer uuid;
begin
  if new.action='creditCarryover' or coalesce(new.credits_cost,0)<=0 then return new; end if;
  select referrer_id into referrer from public.referral_signups where referred_user_id=new.user_id and not activated limit 1;
  if not found then return new; end if;
  if not exists(select 1 from public.credit_usage_allocations where usage_log_id=new.id and tier='free' and allowance_used>0)
      or public.billing_base_used(new.user_id,'free',public.credit_period_start(new.user_id,'free',null),null)<20 then
    return new;
  end if;
  perform pg_advisory_xact_lock(hashtextextended(referrer::text,43));
  perform public.award_referral_on_engagement(new.user_id);
  return new;
exception when others then
  raise warning 'Referral check skipped (%)',sqlstate;
  return new;
end $$;

-- A monthly history entry has a real delta and never produces a second inbox receipt.
-- Status changes without a new payment do not issue another monthly grant.
create or replace function public.billing_monthly_history()
returns trigger language plpgsql security definer set search_path=pg_catalog,pg_temp as $$
declare
  prior_paid boolean:=false;
  next_paid boolean:=false;
  same_cycle boolean:=false;
  prior_left integer:=0;
  next_left integer:=0;
  label text;
  cutover timestamptz;
begin
  next_paid:=new.tier in ('plus','pro') and new.status in ('active','trialing')
    and new.current_period_start is not null and new.paid_invoice_id is not null;
  if tg_op='UPDATE' then
    prior_paid:=old.tier in ('plus','pro') and old.current_period_start is not null;
    same_cycle:=prior_paid and old.current_period_start=new.current_period_start
      and old.stripe_subscription_id is not distinct from new.stripe_subscription_id;
    if same_cycle and old.tier=new.tier then return new; end if;
    if not next_paid and new.status<>'canceled' then return new; end if;
    if prior_paid then
      prior_left:=greatest(0,public.tier_monthly_credits(old.tier)-
        public.billing_base_used(old.user_id,old.tier,old.current_period_start,old.stripe_subscription_id));
      if prior_left>0 and not (same_cycle and next_paid) then
        cutover:=least(coalesce(old.current_period_end,now()),now());
        insert into public.credit_ledger(user_id,delta,type,reason,created_at,billing_key)
          values(old.user_id,-prior_left,'monthly','Unused '||initcap(old.tier)||' credits reset',cutover,
            'reset:'||md5(coalesce(old.stripe_subscription_id,'')||':'||extract(epoch from old.current_period_start)::text))
          on conflict (user_id,billing_key) where billing_key is not null do nothing;
      end if;
    end if;
  end if;
  if next_paid then
    label:=initcap(new.tier);
    if same_cycle then
      next_left:=greatest(0,public.tier_monthly_credits(new.tier)-
        public.billing_base_used(new.user_id,new.tier,new.current_period_start,new.stripe_subscription_id));
      if next_left<>prior_left then
        insert into public.credit_ledger(user_id,delta,type,reason)
          values(new.user_id,next_left-prior_left,'monthly','Plan credit adjustment · '||label);
      end if;
    else
      insert into public.credit_ledger(user_id,delta,type,reason,created_at)
        values(new.user_id,public.tier_monthly_credits(new.tier),'monthly','Monthly credits · '||label,new.current_period_start);
    end if;
  end if;
  return new;
end $$;
drop trigger if exists billing_monthly_history_on_change on public.subscriptions;
create trigger billing_monthly_history_on_change after insert or update of tier,status,current_period_start,stripe_subscription_id
  on public.subscriptions for each row execute function public.billing_monthly_history();

do $$
declare f regprocedure;
begin
  foreach f in array array[
    'public.billing_base_used(uuid,text,timestamptz,text)'::regprocedure,
    'public.get_user_credits(uuid)'::regprocedure,
    'public.get_available_with_holds(uuid)'::regprocedure,
    'public.deplete_wallet_on_usage()'::regprocedure,
    'public.carry_over_free_credits(uuid)'::regprocedure,
    'public.reserve_credits(uuid,uuid,integer)'::regprocedure,
    'public.release_reservation(uuid)'::regprocedure,
    'public.billing_release_reservation(uuid,uuid)'::regprocedure,
    'public.trg_referral_engagement()'::regprocedure,
    'public.billing_monthly_history()'::regprocedure
  ] loop
    execute format('revoke all on function %s from public,anon,authenticated',f);
    execute format('grant execute on function %s to service_role',f);
  end loop;
end $$;
notify pgrst,'reload schema';
commit;

select '047b' as migration,
  (select count(*) from pg_trigger where tgrelid='public.usage_logs'::regclass and not tgisinternal
    and tgfoid='public.deplete_wallet_on_usage()'::regprocedure and tgenabled in ('O','A')) as active_wallet_triggers,
  count(*) filter(where basis_used is not null) as fixed_legacy_bases,
  count(*) filter(where basis_review) as manual_review,
  (select count(*) from public.credit_reservations where expires_at>now()) as preserved_holds,
  (select count(*) from public.credit_usage_allocations where uncovered>0) as uncovered
from public.subscriptions;
