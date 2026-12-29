-- DecodEbook 051 · AI 问答报价和余额保护。先在 Staging 核对 _audit/billing_051_before.sql。
-- 依赖 047b、050。保留现有钱包、历史记录和在途预留。整份运行，不能只执行其中一个函数。
begin;
set local lock_timeout='5s';
set local statement_timeout='75s';

do $$
begin
  if to_regclass('public.payment_reversals') is null
     or to_regprocedure('public.billing_release_reservation(uuid,uuid)') is null
     or to_regprocedure('public.billing_base_used(uuid,text,timestamptz,text)') is null
     or to_regprocedure('public.reserve_credits(uuid,uuid,integer)') is null
     or (select count(*) from pg_trigger where tgrelid='public.usage_logs'::regclass
          and tgfoid='public.deplete_wallet_on_usage()'::regprocedure and not tgisinternal
          and tgenabled in ('O','A') and tgtype=5)<>1 then
    raise exception '051 requires 047b, 050 and one active AFTER INSERT wallet trigger';
  end if;
  if (to_regclass('public.billing_chat_requests') is not null and
      obj_description(to_regclass('public.billing_chat_requests'),'pg_class') is distinct from 'DecodEbook chat v051')
      or (to_regclass('public.billing_usage_adjustments') is not null and
      obj_description(to_regclass('public.billing_usage_adjustments'),'pg_class') is distinct from 'DecodEbook usage adjustments v051') then
    raise exception 'Inspect existing 051 relations';
  end if;
  if to_regclass('public.billing_chat_requests') is null and exists(select 1 from pg_proc
       where pronamespace='public'::regnamespace and proname in
       ('billing_chat_quote','billing_chat_start','billing_chat_finish','billing_chat_status')) then
    raise exception 'Inspect conflicting chat functions';
  end if;
  if not exists(select 1 from pg_index i join pg_attribute a on a.attrelid=i.indrelid and a.attname='usage_id'
    where i.indrelid='public.usage_logs'::regclass and i.indisunique and i.indisvalid and i.indpred is null
      and i.indnkeyatts=1 and i.indkey[0]=a.attnum) then
    raise exception 'Expected unique usage_logs.usage_id';
  end if;
end $$;

-- Keep the browser's quote ID separate from the internal wallet key. No document, conversation,
-- question or answer is stored here. The per-quote fingerprint is erased when consumed.
create table if not exists public.billing_chat_requests (
  quote_id uuid primary key,
  usage_id uuid not null unique default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  fingerprint text check(fingerprint ~ '^[a-f0-9]{64}$'),
  model text not null,
  price_version text not null,
  input_budget int not null check(input_budget>0),
  output_budget int not null check(output_budget>0),
  max_credits int not null check(max_credits>0),
  state text not null check(state in ('quoted','running','settled','released','review')),
  created_at timestamptz not null default now(),
  valid_until timestamptz not null,
  hold_until timestamptz,
  finished_at timestamptz,
  reason text,
  input_tokens int check(input_tokens>0),
  output_tokens int check(output_tokens>=0),
  cached_tokens int check(cached_tokens>=0 and cached_tokens<=input_tokens),
  thought_tokens int check(thought_tokens>=0),
  tool_tokens int check(tool_tokens>=0),
  measured int check(measured>0),
  charged int check(charged between 0 and max_credits),
  supplier_microusd bigint check(supplier_microusd>=0),
  extra_microusd bigint check(extra_microusd>=0),
  check ((state='quoted')=(fingerprint is not null)),
  check (state<>'settled' or (charged is not null and measured is not null and charged<=measured))
);
comment on table public.billing_chat_requests is 'DecodEbook chat v051';
create index if not exists billing_chat_expiry on public.billing_chat_requests(valid_until) where state='quoted';
create index if not exists billing_chat_owner on public.billing_chat_requests(user_id,created_at);
create index if not exists billing_chat_reconcile on public.billing_chat_requests(hold_until)
  where state in ('running','review');

-- A legacy job may already have run by the time its measured charge arrives. Store the shortfall
-- separately so it can be reconciled without showing a fictitious debit in the customer's history.
create table if not exists public.billing_usage_adjustments (
  usage_log_id bigint primary key references public.usage_logs(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  requested int not null check(requested>0),
  charged int not null check(charged>=0 and charged<requested),
  reason text not null check(reason in ('protected_hold','insufficient_balance','expired_reservation')),
  created_at timestamptz not null default now()
);
comment on table public.billing_usage_adjustments is 'DecodEbook usage adjustments v051';
alter table public.billing_chat_requests enable row level security;
alter table public.billing_usage_adjustments enable row level security;
revoke all on public.billing_chat_requests,public.billing_usage_adjustments from public,anon,authenticated,service_role;

-- The existing AFTER INSERT trigger still fires once, only for a committed usage ID.
-- Preserve other holds even for callers deployed before 051. Never assume their funding is
-- fungible across billing periods. The permanent portion remains reserved after a renewal.
lock table public.usage_logs,public.credit_reservations in share row exclusive mode;
create or replace function public.deplete_wallet_on_usage()
returns trigger language plpgsql security definer set search_path=pg_catalog,pg_temp as $$
declare
  balance json;
  held public.credit_reservations%rowtype;
  effective text;
  closing_tier text;
  started timestamptz;
  sub_id text;
  base integer;
  bonus integer:=0;
  pack integer:=0;
  rest integer;
  current_left int;
  protected_base int;
  permanent_left int;
  old_hold boolean;
  expired boolean;
  billed int;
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
  current_left:=greatest(0,public.tier_monthly_credits(effective)-(balance->>'credits_used')::int);
  select least(current_left,coalesce(sum(coalesce(r.held_allowance,r.credits)),0)) into protected_base
    from public.credit_reservations r where r.user_id=new.user_id and r.expires_at>now()
      and (r.held_start is null or (r.held_start=started and r.held_subscription is not distinct from sub_id
        and (r.held_tier='free')=(effective='free')));
  permanent_left:=greatest(0,(balance->>'bonus_credits')::int+(balance->>'pack_credits')::int
    -greatest(0,(balance->>'credits_held')::int-protected_base));
  old_hold:=held.held_start is not null and (held.held_start<>started or held.held_subscription is distinct from sub_id
    or (held.held_tier='free')<>(effective='free'));
  expired:=coalesce(held.expires_at<=now(),false);
  if new.action='creditCarryover' and current_setting('decodebook.carry_user',true)=new.user_id::text then
    -- Marker for a transfer already made to bonus. It never consumes a second balance.
    base:=new.credits_cost;
    effective:='free';
    started:=new.created_at;
    sub_id:=null;
  elsif expired then
    base:=0;
    permanent_left:=0;
  elsif old_hold then
    effective:=held.held_tier;
    started:=held.held_start;
    sub_id:=held.held_subscription;
    -- An upgrade can add 4,000 allowance credits between reservation and renewal. If
    -- those were used, checking this period against the original Plus limit would
    -- wrongly reject the protected slice. Keep the original tier on the allocation.
    closing_tier:=effective;
    if effective='plus' and exists(select 1 from public.credit_usage_allocations
        where user_id=new.user_id and period_start=started and stripe_subscription_id is not distinct from sub_id
          and tier='pro' and allowance_used>0) then
      closing_tier:='pro';
    end if;
    -- Free credits were carried into bonus on activation. Never spend the new paid allowance.
    base:=case when effective='free' then 0 else least(new.credits_cost,held.held_allowance,
      greatest(0,public.tier_monthly_credits(closing_tier)-public.billing_base_used(new.user_id,closing_tier,started,sub_id))) end;
    if base>0 and exists(select 1 from public.credit_ledger where user_id=new.user_id
        and billing_key='reset:'||md5(coalesce(sub_id,'')||':'||extract(epoch from started)::text)) then
      insert into public.credit_ledger(user_id,delta,type,reason,billing_key)
        values(new.user_id,base,'monthly','Previous period credits used by a reserved task','settle:'||new.usage_id);
    end if;
  else
    base:=least(new.credits_cost,current_left-protected_base);
  end if;
  rest:=least(new.credits_cost-base,permanent_left);
  if rest>0 then
    select least(rest,greatest(0,b.balance)) into bonus from public.bonus_credits b where user_id=new.user_id for update;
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
    end if;
  end if;
  billed:=base+bonus+pack;
  if billed<new.credits_cost then
    insert into public.billing_usage_adjustments(usage_log_id,user_id,requested,charged,reason)
      values(new.id,new.user_id,new.credits_cost,billed,case when expired then 'expired_reservation'
        when (balance->>'credits_held')::int>0 then 'protected_hold' else 'insufficient_balance' end);
    update public.usage_logs set credits_cost=billed where id=new.id;
  end if;
  if billed>0 then
    insert into public.credit_usage_allocations(usage_log_id,usage_id,user_id,stripe_subscription_id,
      period_start,tier,cost,allowance_used,bonus_used,pack_used,uncovered,created_at)
    values(new.id,new.usage_id,new.user_id,sub_id,started,effective,billed,base,bonus,pack,0,coalesce(new.created_at,now()));
  end if;
  return new;
end $$;

-- Quoting checks spendable credits, but only explicit confirmation can create a hold.
create or replace function public.billing_chat_quote(p_user uuid,p_quote uuid,p_fingerprint text,p_model text,
  p_version text,p_input int,p_output int,p_max int)
returns jsonb language plpgsql security definer set search_path=pg_catalog,pg_temp as $$
declare
  available int;
  deadline timestamptz:=clock_timestamp()+interval '2 minutes';
begin
  if p_user is null or p_quote is null or p_input<=0 or p_output<=0 or p_max<=0
     or p_model not in ('gemini-3.6-flash','gemini-3.1-pro-preview') or length(p_version)>64 then
    raise exception 'Invalid quote';
  end if;
  -- Serialize garbage collection with dispatch and settlement. Keep the evidence of expired jobs.
  perform pg_advisory_xact_lock(hashtextextended(p_user::text,42));
  update public.billing_chat_requests set state='review',charged=0,reason=coalesce(reason,'timeout'),finished_at=now()
    where user_id=p_user and state in ('running','review') and charged is null and hold_until<=now();
  delete from public.credit_reservations h using public.billing_chat_requests r
    where h.user_id=p_user and h.expires_at<=now() and h.usage_id=r.usage_id and r.user_id=p_user;
  -- Lazy bounded cleanup. Expired quotes and holds are invalid even when no one is online.
  delete from public.billing_chat_requests where quote_id in (
    select quote_id from public.billing_chat_requests where state='quoted' and valid_until<now()-interval '10 minutes'
      order by valid_until limit 32 for update skip locked
  );
  available:=public.get_available_with_holds(p_user);
  if available<p_max then
    return jsonb_build_object('state','insufficient','available',available,'maximum',p_max,
      'tier',public.get_user_credits(p_user)->>'tier');
  end if;
  insert into public.billing_chat_requests(quote_id,user_id,fingerprint,model,price_version,input_budget,output_budget,
    max_credits,state,valid_until) values(p_quote,p_user,p_fingerprint,p_model,p_version,p_input,p_output,p_max,'quoted',deadline);
  return jsonb_build_object('state','quoted','id',p_quote,'maximum',p_max,'available',available,'expires',deadline);
end $$;

-- A status read never starts a generation. Cancel can win the race only BEFORE dispatch.
-- A dropped worker is observable even after the hold is ignored by get_user_credits.
create or replace function public.billing_chat_status(p_user uuid,p_quote uuid,p_cancel boolean)
returns jsonb language plpgsql security definer set search_path=pg_catalog,pg_temp as $$
declare
  r public.billing_chat_requests%rowtype;
  held boolean:=false;
begin
  perform pg_advisory_xact_lock(hashtextextended(p_user::text,42));
  select * into r from public.billing_chat_requests where quote_id=p_quote and user_id=p_user for update;
  if not found then return jsonb_build_object('state','unknown'); end if;
  if r.state='quoted' and (p_cancel or r.valid_until<=clock_timestamp()) then
    update public.billing_chat_requests set state='released',fingerprint=null,charged=0,finished_at=now(),
      reason=case when valid_until<=clock_timestamp() then 'expired' else 'cancelled' end
      where quote_id=r.quote_id returning * into r;
  elsif r.state in ('running','review') then
    held:=r.hold_until>clock_timestamp() and exists(select 1 from public.credit_reservations
      where usage_id=r.usage_id and user_id=p_user and expires_at>clock_timestamp());
    if not held then
      delete from public.credit_reservations where usage_id=r.usage_id and user_id=p_user;
      if r.state='running' or r.charged is null then
        update public.billing_chat_requests set state='review',reason=coalesce(reason,'timeout'),charged=0,
          finished_at=now() where quote_id=r.quote_id returning * into r;
      end if;
    end if;
  end if;
  return jsonb_build_object('state',r.state,'maximum',r.max_credits,'charged',r.charged,'held',held,
    'expires',case when held then r.hold_until when r.state='quoted' then r.valid_until end);
end $$;

-- Exactly one caller gets dispatch=true. Never retry a lost dispatch response by calling the model.
create or replace function public.billing_chat_start(p_user uuid,p_quote uuid,p_fingerprint text,p_max int)
returns jsonb language plpgsql security definer set search_path=pg_catalog,pg_temp as $$
declare
  r public.billing_chat_requests%rowtype;
  reservation json;
  deadline timestamptz;
begin
  perform pg_advisory_xact_lock(hashtextextended(p_user::text,42));
  select * into r from public.billing_chat_requests where quote_id=p_quote and user_id=p_user for update;
  if not found then return jsonb_build_object('state','unknown'); end if;
  if r.state<>'quoted' then return public.billing_chat_status(p_user,p_quote,false); end if;
  if r.fingerprint is distinct from p_fingerprint or r.max_credits is distinct from p_max or r.valid_until<=clock_timestamp() then
    update public.billing_chat_requests set state='released',reason='requote',charged=0,finished_at=now(),fingerprint=null
      where quote_id=p_quote;
    return jsonb_build_object('state','requote');
  end if;
  reservation:=public.reserve_credits(p_user,r.usage_id,r.max_credits);
  if reservation->>'ok' is distinct from 'true' or reservation->>'idempotent'='true' then
    if (reservation->>'required')::int=r.max_credits and reservation->>'available' is not null then
      update public.billing_chat_requests set state='released',reason='insufficient',charged=0,finished_at=now(),fingerprint=null
        where quote_id=p_quote;
      return jsonb_build_object('state','insufficient','maximum',r.max_credits,
        'available',(reservation->>'available')::int,'tier',reservation->>'tier');
    end if;
    raise exception 'Unable to acquire hold';
  end if;
  select expires_at into strict deadline from public.credit_reservations where usage_id=r.usage_id and user_id=p_user;
  if deadline<=clock_timestamp()+interval '3 minutes' then raise exception 'Hold too short'; end if;
  update public.billing_chat_requests set state='running',hold_until=deadline,fingerprint=null where quote_id=p_quote;
  return jsonb_build_object('state','running','dispatch',true,'maximum',r.max_credits,'expires',deadline);
end $$;

-- Commit the provider measurement, the capped debit and the hold release together.
-- A failed allocation rolls back only the attempted debit. Its measurement remains available
-- for reconciliation, and the same service call can safely retry while the hold is live.
create or replace function public.billing_chat_finish(p_user uuid,p_quote uuid,p_result jsonb)
returns jsonb language plpgsql security definer set search_path=pg_catalog,pg_temp as $$
declare
  r public.billing_chat_requests%rowtype;
  outcome text:=p_result->>'outcome';
  actual int;
begin
  perform pg_advisory_xact_lock(hashtextextended(p_user::text,42));
  select * into r from public.billing_chat_requests where quote_id=p_quote and user_id=p_user for update;
  if not found then return jsonb_build_object('state','unknown'); end if;
  if r.state not in ('running','review') or (r.charged is not null and
       not (r.state='review' and outcome='measured' and r.measured is null)) then
    return public.billing_chat_status(p_user,p_quote,false);
  end if;
  if outcome='rejected' and r.state='running' then
    perform public.billing_release_reservation(p_user,r.usage_id);
    update public.billing_chat_requests set state='released',reason='rejected',charged=0,finished_at=now() where quote_id=p_quote;
  elsif outcome='unknown' then
    update public.billing_chat_requests set state='review',reason=case
        when p_result->>'reason' in ('transport','usage','timeout','upstream') then p_result->>'reason' else 'unknown' end
      where quote_id=p_quote and state='running';
  elsif outcome in ('measured','no_answer') then
    if r.measured is null then
      update public.billing_chat_requests set
        input_tokens=(p_result->>'input')::int,output_tokens=(p_result->>'output')::int,
        cached_tokens=(p_result->>'cached')::int,thought_tokens=(p_result->>'thoughts')::int,
        tool_tokens=(p_result->>'tools')::int,measured=(p_result->>'credits')::int,
        supplier_microusd=(p_result->>'supplier')::bigint,extra_microusd=(p_result->>'extra')::bigint
        where quote_id=p_quote returning * into r;
    end if;
    if r.measured is null or r.input_tokens is null or r.output_tokens is null or r.supplier_microusd is null then
      raise exception 'Incomplete usage';
    end if;
    if outcome='no_answer' and r.state='running' then
      -- The provider returned usage but no answer was delivered. Keep the cost off the wallet.
      perform public.billing_release_reservation(p_user,r.usage_id);
      update public.billing_chat_requests set state='review',reason='no_answer',charged=0,finished_at=now()
        where quote_id=p_quote;
      return public.billing_chat_status(p_user,p_quote,false);
    elsif outcome='no_answer' then
      return public.billing_chat_status(p_user,p_quote,false);
    end if;
    if r.charged is not null or r.hold_until<=clock_timestamp() or not exists(select 1 from public.credit_reservations
        where usage_id=r.usage_id and user_id=p_user and credits=r.max_credits and expires_at>clock_timestamp() for update) then
      update public.billing_chat_requests set state='review',reason='late_result',charged=0,finished_at=now() where quote_id=p_quote;
      return public.billing_chat_status(p_user,p_quote,false);
    end if;
    begin
      insert into public.usage_logs(user_id,usage_id,action,model,session_id,book_title,
        input_tokens,output_tokens,tokens_used,credits_cost,cost_cents)
      values(p_user,r.usage_id,'chat',r.model,'Chat#'||r.usage_id,nullif(left(p_result->>'book',300),''),
        r.input_tokens,r.output_tokens,r.input_tokens+r.output_tokens,least(r.measured,r.max_credits),
        round(r.supplier_microusd::numeric/10000)::int);
      select credits_cost into strict actual from public.usage_logs where usage_id=r.usage_id and user_id=p_user;
      if actual<>least(r.measured,r.max_credits)
          or not exists(select 1 from public.credit_usage_allocations where usage_id=r.usage_id and user_id=p_user
            and cost=actual and uncovered=0)
          or exists(select 1 from public.credit_reservations where usage_id=r.usage_id) then
        raise exception 'Unexpected chat allocation';
      end if;
      update public.billing_chat_requests set state='settled',charged=actual,finished_at=now(),
        reason=case when r.measured>r.max_credits then 'capped'
          when r.input_tokens>r.input_budget or r.output_tokens>r.output_budget or r.tool_tokens>0 then 'usage_variance' end
        where quote_id=p_quote;
    exception when others then
      update public.billing_chat_requests set state='review',reason='allocation' where quote_id=p_quote;
      return jsonb_build_object('state','review','retrySettlement',true,'held',true,'expires',r.hold_until);
    end;
  else
    raise exception 'Invalid outcome';
  end if;
  return public.billing_chat_status(p_user,p_quote,false);
end $$;

do $$
declare f regprocedure;
begin
  foreach f in array array[
    'public.billing_chat_quote(uuid,uuid,text,text,text,integer,integer,integer)'::regprocedure,
    'public.billing_chat_start(uuid,uuid,text,integer)'::regprocedure,
    'public.billing_chat_finish(uuid,uuid,jsonb)'::regprocedure,
    'public.billing_chat_status(uuid,uuid,boolean)'::regprocedure
  ] loop
    execute format('revoke all on function %s from public,anon,authenticated',f);
    execute format('grant execute on function %s to service_role',f);
  end loop;
end $$;
revoke all on function public.deplete_wallet_on_usage() from public,anon,authenticated;
notify pgrst,'reload schema';
commit;

select '051' as migration,
  (select bool_and(relrowsecurity and not has_table_privilege('authenticated',oid,'select')
     and not has_table_privilege('anon',oid,'select') and not has_table_privilege('service_role',oid,'select'))
     from pg_class where oid in ('public.billing_chat_requests'::regclass,'public.billing_usage_adjustments'::regclass)) as private_tables,
  (select count(*)=4 and bool_and(has_function_privilege('service_role',oid,'execute')
     and not has_function_privilege('authenticated',oid,'execute') and not has_function_privilege('anon',oid,'execute'))
     from pg_proc where pronamespace='public'::regnamespace and proname in
      ('billing_chat_quote','billing_chat_start','billing_chat_finish','billing_chat_status')) as worker_only,
  (select count(*) from pg_trigger where tgrelid='public.usage_logs'::regclass
     and tgfoid='public.deplete_wallet_on_usage()'::regprocedure and tgenabled in ('O','A') and not tgisinternal) as active_wallet_triggers,
  (select count(*) from public.credit_reservations where expires_at>now()) as active_holds;
