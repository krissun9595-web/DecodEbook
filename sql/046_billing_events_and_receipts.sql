-- DecodEbook 046 · 第一批 · 支付通知、收据和退款保护
-- 先完成 _audit 下的 046 结构、045 数据只读核对。仅在 Staging 一次运行整个文件。
-- 与旧 Worker 兼容。无历史扣款、退款、补发或回填。先完成迁移，再更换 Worker。
-- 重跑保留已处理事件。DDL 或校验失败时整笔回滚，先检查错误。
begin;
set local lock_timeout = '5s';
set local statement_timeout = '60s';

do $$
begin
  if to_regprocedure('public.fulfill_pack_purchase(uuid,text,text,text,integer,integer)') is null
    or to_regclass('public.user_notifications') is null or to_regclass('public.plan_change_orders') is null
    or to_regclass('public.credit_reservations') is null then
    raise exception '046 requires migrations 033, 036, 037, 038 and 045';
  end if;
  if not exists(select 1 from pg_class where oid='public.user_notifications'::regclass and relrowsecurity)
      or not exists(select 1 from pg_policy where polrelid='public.user_notifications'::regclass and polcmd='*'
           and pg_get_expr(polqual,polrelid) like '%auth.uid()%user_id%' and pg_get_expr(polwithcheck,polrelid) like '%auth.uid()%user_id%')
    then raise exception 'Check the user_notifications owner policy from 036'; end if;
  if to_regclass('public.billing_events') is not null and
     obj_description(to_regclass('public.billing_events'), 'pg_class') is distinct from 'DecodEbook billing events v046' then
    raise exception '046 found an unrelated billing_events table. Inspect the target project.';
  end if;
  if not exists (select 1 from pg_attribute where attrelid='public.credit_ledger'::regclass
                 and attname='id' and atttypid='bigint'::regtype and not attisdropped) then
    raise exception '046 expected credit_ledger.id bigint';
  end if;
  if not exists (select 1 from pg_index i join pg_attribute a on a.attrelid=i.indrelid and a.attnum=i.indkey[0]
                 where i.indrelid='public.subscriptions'::regclass and a.attname='user_id' and i.indisunique
                   and i.indisvalid and i.indnkeyatts=1 and i.indpred is null) then
    raise exception '046 expected a unique subscriptions.user_id key';
  end if;
end $$;

-- Store short references and results only. No checkout URL, payment details, address or raw event.
create table if not exists public.billing_events (
  account_scope text not null,
  livemode boolean not null,
  event_id text not null,
  event_type text not null,
  object_id text not null,
  payment_intent text,
  reversal text check (reversal in ('full','partial','dispute','unknown')),
  state text not null check (state in ('processing','processed','retry','review')),
  attempts integer not null default 1,
  lease uuid,
  lease_until timestamptz,
  result_code text,
  first_seen_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (account_scope, livemode, event_id),
  check ((state='processing') = (lease is not null and lease_until is not null))
);
comment on table public.billing_events is 'DecodEbook billing events v046';
alter table public.billing_events enable row level security;
revoke all on public.billing_events from public, anon, authenticated, service_role;
grant select, insert, update on public.billing_events to service_role;
create index if not exists billing_events_recovery on public.billing_events(state, updated_at)
  where state <> 'processed';
create index if not exists billing_events_payment on public.billing_events(account_scope,livemode,payment_intent)
  where payment_intent is not null;

-- Ledger keys are opaque to clients. Different actions on the same order have different keys.
alter table public.credit_ledger add column if not exists billing_key text;
create unique index if not exists credit_ledger_unique_action
  on public.credit_ledger(user_id,billing_key) where billing_key is not null;
create index if not exists credit_ledger_history_page
  on public.credit_ledger(user_id,created_at desc,id desc);

create or replace function public.billing_claim_event(
  p_scope text, p_live boolean, p_event text, p_type text, p_object text, p_intent text, p_reversal text
) returns text language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  token uuid := gen_random_uuid();
  existing public.billing_events%rowtype;
begin
  if nullif(p_event,'') is null or nullif(p_scope,'') is null or nullif(p_object,'') is null then
    raise exception 'Invalid billing event';
  end if;
  if p_intent is not null then
    perform pg_advisory_xact_lock(hashtextextended(p_intent, 46));
  end if;
  insert into public.billing_events(account_scope,livemode,event_id,event_type,object_id,payment_intent,reversal,state,lease,lease_until)
  values (p_scope,p_live,p_event,p_type,p_object,p_intent,p_reversal,'processing',token,now()+interval '90 seconds')
  on conflict do nothing;
  if found then return token::text; end if;
  select * into strict existing from public.billing_events
    where account_scope=p_scope and livemode=p_live and event_id=p_event for update;
  if existing.event_type<>p_type or existing.object_id<>p_object or existing.payment_intent is distinct from p_intent
    or existing.reversal is distinct from p_reversal then raise exception 'Event identity mismatch'; end if;
  if existing.state in ('processed','review') then return 'done'; end if;
  if existing.state='processing' and existing.lease_until>now() then return 'busy'; end if;
  update public.billing_events set state='processing', lease=token, lease_until=now()+interval '90 seconds',
      attempts=attempts+1, updated_at=now(), result_code=null
    where account_scope=p_scope and livemode=p_live and event_id=p_event;
  return token::text;
end $$;

create or replace function public.billing_finish_event(
  p_scope text, p_live boolean, p_event text, p_token uuid, p_state text, p_code text
) returns boolean language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
begin
  if p_state not in ('processed','retry','review') then raise exception 'Invalid billing outcome'; end if;
  update public.billing_events set state=p_state, result_code=left(p_code,100),
    updated_at=now(), lease=null, lease_until=null
    where account_scope=p_scope and livemode=p_live and event_id=p_event and state='processing' and lease=p_token;
  return found;
end $$;

create or replace function public.billing_note(p_user uuid,p_action text,p_reason text)
returns boolean language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
begin
  if nullif(p_action,'') is null or nullif(p_reason,'') is null then raise exception 'Missing receipt data'; end if;
  insert into public.credit_ledger(user_id, delta, type, reason, billing_key)
    values (p_user, 0, 'subscription', p_reason, encode(sha256(convert_to(p_action,'UTF8')),'hex'))
  on conflict (user_id,billing_key) where billing_key is not null do nothing;
  return found;
end $$;

-- 036 supplies owner-only SELECT/INSERT/UPDATE through RLS. Be explicit when
-- the project has disabled automatic table grants.
grant select,insert,update on public.user_notifications to authenticated;

-- A late write from a second device must never undo a read or an explicit dismissal.
create or replace function public.billing_merge_inbox_flags()
returns trigger language plpgsql set search_path = pg_catalog, pg_temp as $$
begin
  if new.user_id<>old.user_id then raise exception 'Inbox owner cannot change'; end if;
  new.read_ids := array(select distinct v from unnest(old.read_ids || new.read_ids) v where v is not null order by v);
  new.cleared_ids := array(select distinct v from unnest(old.cleared_ids || new.cleared_ids) v where v is not null order by v);
  new.bonus_seen := greatest(old.bonus_seen,new.bonus_seen);
  new.usage_period := greatest(old.usage_period,new.usage_period);
  -- A delayed device may upload an empty snapshot. Keep earlier account items
  -- until each client has restored the ledger. Explicit clears remain separate.
  if jsonb_typeof(old.items)='array' and jsonb_typeof(new.items)='array' then
    new.items := (select coalesce(jsonb_agg(v order by pos),'[]'::jsonb) from (
      select distinct on (v->>'id') v,pos
      from jsonb_array_elements(old.items||new.items) with ordinality as j(v,pos)
      where v->>'id' is not null and (v->>'ownerId' is null or v->>'ownerId'=new.user_id::text)
      order by v->>'id',pos desc
    ) merged);
  elsif jsonb_typeof(new.items)<>'array' then new.items:=old.items;
  end if;
  return new;
end $$;
drop trigger if exists billing_preserve_inbox_flags on public.user_notifications;
create trigger billing_preserve_inbox_flags before update on public.user_notifications
  for each row execute function public.billing_merge_inbox_flags();

-- Lock the original payment first, then use the same per-user lock as 033. A full refund
-- observed before checkout fulfillment blocks this purchase even after a webhook retry.
create or replace function public.billing_fulfill_pack(
  p_scope text, p_live boolean, p_user_id uuid, p_session_id text, p_payment_intent text,
  p_pack_type text, p_credits int, p_amount_cents int
) returns text language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
begin
  if nullif(p_payment_intent,'') is null or p_amount_cents<=0 then return 'unverified'; end if;
  perform pg_advisory_xact_lock(hashtextextended(p_payment_intent,46));
  if exists (select 1 from public.billing_events where account_scope=p_scope and livemode=p_live
      and payment_intent=p_payment_intent and reversal='full') then return 'already_refunded'; end if;
  if exists (select 1 from public.credit_pack_purchases where stripe_payment_intent=p_payment_intent
       and (stripe_session_id is distinct from p_session_id or user_id<>p_user_id))
     or exists (select 1 from public.credit_pack_purchases where stripe_session_id=p_session_id
       and (user_id<>p_user_id or stripe_payment_intent is distinct from p_payment_intent or credits<>p_credits))
     or exists (select 1 from public.plan_change_orders where payment_intent_id=p_payment_intent)
    then return 'conflict'; end if;
  perform pg_advisory_xact_lock(hashtextextended(p_user_id::text,42));
  return public.fulfill_pack_purchase(p_user_id,p_session_id,p_payment_intent,p_pack_type,p_credits,p_amount_cents);
end $$;

-- Full refunds only. The pre-allocation schema cannot safely attribute partially used
-- or mixed balances to a particular purchase. Leave those for explicit review.
create or replace function public.billing_reverse_pack(
  p_intent text, p_amount int, p_customer text
) returns text language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  purchase public.credit_pack_purchases%rowtype;
  sub public.subscriptions%rowtype;
begin
  if nullif(p_intent,'') is null then return 'unverified'; end if;
  perform pg_advisory_xact_lock(hashtextextended(p_intent,46));
  if (select count(*) from public.credit_pack_purchases where stripe_payment_intent=p_intent)>1
    or exists (select 1 from public.plan_change_orders where payment_intent_id=p_intent) then return 'conflict'; end if;
  select * into purchase from public.credit_pack_purchases where stripe_payment_intent=p_intent for update;
  if not found then return 'unmatched'; end if;
  if purchase.refunded then return 'duplicate'; end if;
  perform pg_advisory_xact_lock(hashtextextended(purchase.user_id::text,42));
  select * into sub from public.subscriptions where user_id=purchase.user_id for update;
  if not found or purchase.fulfilled_at is null or purchase.credits<=0 or p_amount is distinct from purchase.amount_cents
     or p_customer is null or sub.stripe_customer_id is distinct from p_customer
     or sub.pack_credits_balance is distinct from purchase.credits or sub.pack_credits_purchased is distinct from purchase.credits
     or exists (select 1 from public.credit_pack_purchases where user_id=purchase.user_id and id<>purchase.id and not refunded)
     or exists (select 1 from public.credit_reservations where user_id=purchase.user_id and expires_at>now())
    then return 'review'; end if;
  update public.subscriptions set pack_credits_balance=pack_credits_balance-purchase.credits,
    pack_credits_purchased=pack_credits_purchased-purchase.credits, updated_at=now() where user_id=purchase.user_id;
  update public.credit_pack_purchases set refunded=true, refunded_at=now() where id=purchase.id;
  insert into public.credit_ledger(user_id,delta,type,reason,billing_key)
    values (purchase.user_id,-purchase.credits,'refund','Credit pack refunded',
            encode(sha256(convert_to('pack-refund:'||purchase.id::text,'UTF8')),'hex'));
  return 'debited';
end $$;

-- Record the successful response, the cancellation flag and the user receipt together.
-- An identical retry cannot create a second entry, even after a later cancel/undo cycle.
create or replace function public.billing_save_schedule(p_order_id uuid,p_schedule text,p_undo boolean)
returns boolean language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  ord public.plan_change_orders%rowtype;
  sub public.subscriptions%rowtype;
  owner uuid;
  receipt text;
  tier_name text;
  date_text text;
  next_status text := case when p_undo then 'canceled' else 'scheduled' end;
begin
  select user_id into owner from public.plan_change_orders where id=p_order_id;
  if not found then return false; end if;
  perform pg_advisory_xact_lock(hashtextextended(owner::text,42));
  select * into strict ord from public.plan_change_orders where id=p_order_id for update;
  if ord.kind not in ('downgrade_plus','cancel') then return false; end if;
  if ord.status=next_status then return true; end if;
  if (p_undo and ord.status<>'scheduled') or (not p_undo and ord.status<>'pending') then return false; end if;
  if ord.kind='downgrade_plus' and (p_schedule is null or (p_undo and p_schedule is distinct from ord.schedule_id))
     then return false; end if;
  select * into sub from public.subscriptions where user_id=owner and stripe_subscription_id=ord.stripe_subscription_id for update;
  if not found or sub.current_period_end is distinct from ord.period_end or sub.tier<>ord.from_tier then return false; end if;
  tier_name := case when ord.from_tier='pro' then 'Pro' else 'Plus' end;
  date_text := to_char(ord.period_end at time zone 'UTC','YYYY-MM-DD');
  if ord.kind='cancel' then
    update public.subscriptions set cancel_at_period_end=not p_undo,updated_at=now()
      where user_id=owner and cancel_at_period_end is distinct from (not p_undo);
    receipt := case when p_undo then tier_name||' cancellation reverted — subscription continues'
      else tier_name||' set to cancel — active until '||date_text end;
  else
    receipt := case when p_undo then 'Scheduled change to Plus undone — Pro continues'
      else 'Change to Plus scheduled — Pro stays active until '||date_text end;
  end if;
  update public.plan_change_orders set status=next_status, schedule_id=coalesce(p_schedule,schedule_id),
    updated_at=now(), last_error=null where id=ord.id;
  perform public.billing_note(owner,'schedule:'||ord.id||':'||next_status,receipt);
  return true;
end $$;

-- Confirm the matching paid upgrade and restore only this period, after a remote read-back.
create or replace function public.billing_restore_plus(p_order uuid,p_customer text,p_price text,p_intent text)
returns boolean language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  ord public.plan_change_orders%rowtype;
  owner uuid;
begin
  select user_id into owner from public.plan_change_orders where id=p_order;
  if not found then return false; end if;
  perform pg_advisory_xact_lock(hashtextextended(owner::text,42));
  select * into ord from public.plan_change_orders where id=p_order and payment_intent_id=p_intent
    and kind='upgrade_pro' for update;
  if not found then return false; end if;
  if ord.status='reversed' then return true; end if;
  if ord.status<>'applied' then return false; end if;
  update public.subscriptions set tier='plus', stripe_price_id=p_price, updated_at=now()
    where user_id=ord.user_id and stripe_subscription_id=ord.stripe_subscription_id and stripe_customer_id=p_customer
      and current_period_start=ord.period_start and current_period_end=ord.period_end and status='active'
      and tier in ('plus','pro');
  if not found then return false; end if;
  update public.plan_change_orders set status='reversed', last_error=null,updated_at=now() where id=p_order;
  perform public.billing_note(ord.user_id,'reverse:'||p_order,'Switched to Plus — Pro upgrade payment refunded');
  return true;
end $$;

do $$
declare
  fn regprocedure;
begin
  foreach fn in array array[
    'public.billing_claim_event(text,boolean,text,text,text,text,text)'::regprocedure,
    'public.billing_finish_event(text,boolean,text,uuid,text,text)'::regprocedure,
    'public.billing_note(uuid,text,text)'::regprocedure,
    'public.billing_merge_inbox_flags()'::regprocedure,
    'public.billing_fulfill_pack(text,boolean,uuid,text,text,text,integer,integer)'::regprocedure,
    'public.billing_save_schedule(uuid,text,boolean)'::regprocedure,
    'public.billing_restore_plus(uuid,text,text,text)'::regprocedure,
    'public.billing_reverse_pack(text,integer,text)'::regprocedure
  ] loop
    execute format('revoke all on function %s from public, anon, authenticated', fn);
    execute format('grant execute on function %s to service_role', fn);
    if has_function_privilege('anon',fn,'execute') or has_function_privilege('authenticated',fn,'execute') then
      raise exception 'Unexpected access to %',fn;
    end if;
  end loop;
end $$;
notify pgrst,'reload schema';
commit;

select '046' as migration,
  (select relrowsecurity from pg_class where oid='public.billing_events'::regclass) as rls_enabled,
  not has_table_privilege('authenticated','public.billing_events','select') as private_events,
  not has_function_privilege('anon','public.billing_reverse_pack(text,integer,text)','execute') as private_refunds,
  exists(select 1 from pg_trigger where tgrelid='public.user_notifications'::regclass
      and tgname='billing_preserve_inbox_flags' and tgenabled='O') as inbox_protected;
