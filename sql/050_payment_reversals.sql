-- DecodEbook 050 · 第五批 · 退款和争议核对
-- 先完成 047b。只保存交易引用、金额和处理结果。不发起 Stripe 退款，不发起取消。
-- 只有已核实的整包全退且整包未使用，才允许自动扣回。其余情况待复核。
begin;
set local lock_timeout='5s';
set local statement_timeout='75s';
do $$
begin
  if to_regprocedure('public.billing_release_reservation(uuid,uuid)') is null or
     to_regprocedure('public.billing_save_upgrade_refund(uuid,text,text,text,integer,text)') is null then
    raise exception '050 requires 046, 047, 048, 049 and 047b';
  end if;
  if to_regclass('public.payment_reversals') is not null and
    obj_description(to_regclass('public.payment_reversals'),'pg_class') is distinct from 'DecodEbook payment reversals v050' then
    raise exception 'Inspect the existing payment_reversals table';
  end if;
end $$;

-- A refund row aggregates the successful refunds of a single PaymentIntent.
-- A dispute uses its own id, even if the same PaymentIntent is later refunded.
create table if not exists public.payment_reversals (
  account_scope text not null,
  livemode boolean not null,
  kind text not null check(kind in ('refund','dispute')),
  reference text not null,
  payment_intent text,
  charge_id text,
  refund_ids text[] not null default '{}',
  customer_id text,
  invoice_id text,
  subscription_id text,
  period_start timestamptz,
  period_end timestamptz,
  source text not null default 'unknown' check(source in ('unknown','subscription','credit_pack','plan_upgrade')),
  source_id text,
  user_id uuid references auth.users(id) on delete set null,
  charge_cents integer check(charge_cents>0),
  currency text check(currency is null or currency ~ '^[a-z]{3}$'),
  succeeded_cents integer not null default 0 check(succeeded_cents>=0),
  dispute_cents integer check(dispute_cents>0),
  funds_status text not null,
  entitlement text not null default 'review' check(entitlement in
    ('review','waiting','retry','blocked','debited','restored','unchanged','reviewed')),
  debited_credits integer not null default 0 check(debited_credits>=0),
  spent_credits integer check(spent_credits>=0),
  result_code text not null,
  operator_ref text,
  decision_ref text,
  resolved_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key(account_scope,livemode,kind,reference),
  check(charge_cents is null or succeeded_cents<=charge_cents),
  check(kind='refund' or (succeeded_cents=0 and debited_credits=0)),
  check(debited_credits=0 or (source='credit_pack' and entitlement='debited')),
  check(kind<>'refund' or payment_intent is null or reference=payment_intent)
);
comment on table public.payment_reversals is 'DecodEbook payment reversals v050';
alter table public.payment_reversals enable row level security;
revoke all on public.payment_reversals from public,anon,authenticated,service_role;
grant select on public.payment_reversals to service_role;
create index if not exists reversal_payment_lookup on public.payment_reversals(account_scope,livemode,payment_intent);
create index if not exists reversal_work on public.payment_reversals(entitlement,updated_at)
  where entitlement in ('review','waiting','retry');

-- All callers acquire the payment lock first. No HTTP operation runs in a SQL transaction.
-- The caller recomputes the successful total from the complete refund list.
-- Replaying an older notification cannot reduce that total or clear a decision.
create or replace function public.billing_track_reversal(
  p_scope text,p_live boolean,p_kind text,p_reference text,p_info jsonb
) returns jsonb language plpgsql security definer set search_path=pg_catalog,pg_temp as $$
declare
  pi text:=nullif(p_info->>'intent','');
  charge text:=nullif(p_info->>'charge','');
  cust text:=nullif(p_info->>'customer','');
  currency_code text:=lower(p_info->>'currency');
  original_amount integer:=(p_info->>'amount')::integer;
  settled integer:=coalesce((p_info->>'settled')::integer,0);
  dispute_amount integer:=(p_info->>'disputed')::integer;
  money text:=coalesce(p_info->>'funds','unknown');
  src text:=coalesce(p_info->>'source','unknown');
  src_id text:=nullif(p_info->>'source_id','');
  account_id uuid;
  invoice text:=nullif(p_info->>'invoice','');
  subscription text:=nullif(p_info->>'subscription','');
  starts timestamptz:=(p_info->>'start')::timestamptz;
  ends timestamptz:=(p_info->>'end')::timestamptz;
  evidence text[]:=array(select distinct jsonb_array_elements_text(coalesce(p_info->'refund_ids','[]'::jsonb)));
  before_row public.payment_reversals%rowtype;
  after_row public.payment_reversals%rowtype;
  pack public.credit_pack_purchases%rowtype;
  ord public.plan_change_orders%rowtype;
  reason text:=left(coalesce(p_info->>'code','verify_source'),100);
  action text:='review';
  identity_conflict boolean:=false;
begin
  if nullif(p_reference,'') is null or nullif(p_scope,'') is null or p_kind not in ('refund','dispute')
    or (p_kind='refund' and pi is not null and pi<>p_reference)
    or (p_kind='refund' and money='succeeded' and (original_amount is null or settled<>original_amount or cardinality(evidence)=0))
    or (p_kind='dispute' and settled<>0) then raise exception 'Invalid reversal evidence'; end if;
  perform pg_advisory_xact_lock(hashtextextended(coalesce(pi,p_reference),46));
  select * into before_row from public.payment_reversals where account_scope=p_scope and livemode=p_live
    and kind=p_kind and reference=p_reference for update;
  select * into ord from public.plan_change_orders where payment_intent_id=pi limit 1;
  select * into pack from public.credit_pack_purchases where stripe_payment_intent=pi limit 1;
  if (ord.id is not null and pack.id is not null)
    or (select count(*) from public.plan_change_orders where payment_intent_id=pi)>1
    or (select count(*) from public.credit_pack_purchases where stripe_payment_intent=pi)>1 then
    identity_conflict:=true;
  elsif ord.id is not null then
    identity_conflict:=ord.kind<>'upgrade_pro' or (cust is not null and ord.stripe_customer_id is not null and cust<>ord.stripe_customer_id);
    src:='plan_upgrade'; src_id:=ord.id::text; account_id:=ord.user_id;
    subscription:=ord.stripe_subscription_id; starts:=ord.period_start; ends:=ord.period_end;
  elsif pack.id is not null then
    src:='credit_pack'; src_id:=pack.stripe_session_id; account_id:=pack.user_id;
  elsif src='subscription' and subscription is not null and invoice is not null and ends>starts then
    select user_id into account_id from public.subscriptions where stripe_subscription_id=subscription and stripe_customer_id=cust;
    src_id:=invoice;
  elsif src='credit_pack' and src_id is not null and p_info->>'owner' is not null then
    select user_id into account_id from public.subscriptions where user_id=(p_info->>'owner')::uuid and stripe_customer_id=cust;
    if not found then src:='unknown'; src_id:=null; end if;
  else
    src:='unknown'; src_id:=null;
  end if;

  if before_row.reference is not null then
    identity_conflict:=identity_conflict or
      (before_row.payment_intent is not null and pi is not null and pi<>before_row.payment_intent)
      or (before_row.charge_id is not null and charge is not null and charge<>before_row.charge_id)
      or (before_row.customer_id is not null and cust is not null and cust<>before_row.customer_id)
      or (before_row.charge_cents is not null and original_amount is not null and original_amount<>before_row.charge_cents)
      or (before_row.currency is not null and currency_code is not null and currency_code<>before_row.currency)
      or (before_row.source<>'unknown' and src<>'unknown' and src<>before_row.source)
      or (before_row.source_id is not null and src_id is not null and src_id<>before_row.source_id)
      or (before_row.invoice_id is not null and invoice is not null and invoice<>before_row.invoice_id);
    -- A different event id is not approval to retry a permanent rejection.
    if not identity_conflict and before_row.entitlement='review' and before_row.funds_status='succeeded'
       and before_row.result_code in ('upgrade_price_refused','upgrade_price_not_restored',
         'upgrade_binding_changed','upgrade_base_invoice','pack_review','verify_pre050_debit') then
      return jsonb_build_object('source',before_row.source,'entitlement','review',
        'funds',before_row.funds_status,'closed',false,'stale',true);
    end if;
    if not identity_conflict and
      ((before_row.resolved_at is not null and not (before_row.entitlement='reviewed' and
          ((p_kind='refund' and settled>before_row.succeeded_cents) or
           (p_kind='dispute' and money is distinct from before_row.funds_status)))) or before_row.succeeded_cents>settled or
        (p_kind='refund' and before_row.funds_status='succeeded' and money<>'succeeded')) then
      return jsonb_build_object('source',before_row.source,'entitlement',before_row.entitlement,
        'funds',before_row.funds_status,'closed',before_row.resolved_at is not null,'stale',true);
    end if;
  end if;
  if identity_conflict and before_row.reference is not null then
    return jsonb_build_object('conflict',true);
  elsif identity_conflict then
    src:='unknown'; src_id:=null; account_id:=null; reason:='ambiguous_payment';
  elsif p_kind='refund' and money='pending' then action:='waiting';
  elsif p_kind='dispute' and money in ('won','warning_closed','prevented') then action:='unchanged';
  elsif p_info->>'retry'='true' then action:='retry';
  end if;

  insert into public.payment_reversals as r(account_scope,livemode,kind,reference,payment_intent,charge_id,
    refund_ids,customer_id,invoice_id,subscription_id,period_start,period_end,source,source_id,user_id,
    charge_cents,currency,succeeded_cents,dispute_cents,funds_status,entitlement,result_code,resolved_at)
    values(p_scope,p_live,p_kind,p_reference,pi,charge,evidence,cust,invoice,subscription,starts,ends,
      src,src_id,account_id,original_amount,currency_code,settled,dispute_amount,money,action,reason,
      case when action='unchanged' then now() end)
    on conflict(account_scope,livemode,kind,reference) do update set
      payment_intent=coalesce(excluded.payment_intent,r.payment_intent),
      charge_id=coalesce(excluded.charge_id,r.charge_id),
      refund_ids=array(select distinct unnest(r.refund_ids||excluded.refund_ids) order by 1),
      customer_id=coalesce(excluded.customer_id,r.customer_id),
      invoice_id=coalesce(excluded.invoice_id,r.invoice_id),
      subscription_id=coalesce(excluded.subscription_id,r.subscription_id),
      period_start=coalesce(excluded.period_start,r.period_start),period_end=coalesce(excluded.period_end,r.period_end),
      source=case when excluded.source='unknown' then r.source else excluded.source end,
      source_id=coalesce(excluded.source_id,r.source_id),user_id=coalesce(excluded.user_id,r.user_id),
      charge_cents=coalesce(excluded.charge_cents,r.charge_cents),currency=coalesce(excluded.currency,r.currency),
      succeeded_cents=greatest(excluded.succeeded_cents,r.succeeded_cents),
      dispute_cents=coalesce(excluded.dispute_cents,r.dispute_cents),funds_status=excluded.funds_status,
      entitlement=excluded.entitlement,result_code=excluded.result_code,resolved_at=excluded.resolved_at,updated_at=now()
    returning * into after_row;
  return jsonb_build_object('conflict',identity_conflict,'source',after_row.source,'entitlement',after_row.entitlement,
    'funds',after_row.funds_status,'closed',after_row.resolved_at is not null);
end $$;

-- Close the evidence row only when the underlying business transition is verifiable.
create or replace function public.billing_reversal_outcome(
  p_scope text,p_live boolean,p_intent text,p_state text,p_code text
) returns boolean language plpgsql security definer set search_path=pg_catalog,pg_temp as $$
declare r public.payment_reversals%rowtype;
begin
  perform pg_advisory_xact_lock(hashtextextended(p_intent,46));
  select * into r from public.payment_reversals where account_scope=p_scope and livemode=p_live
    and kind='refund' and reference=p_intent for update;
  if not found then return false; end if;
  if r.resolved_at is not null then return true; end if;
  if p_state not in ('review','retry','waiting','unchanged','blocked','restored') then return false; end if;
  if p_state in ('unchanged','restored') and (r.source<>'plan_upgrade' or r.funds_status<>'succeeded' or
     not exists(select 1 from public.plan_change_orders o where o.id::text=r.source_id and o.payment_intent_id=p_intent
       and o.status in ('refunded','reversed'))) then return false; end if;
  if p_state='blocked' and (r.source<>'credit_pack' or r.funds_status<>'succeeded'
      or exists(select 1 from public.credit_pack_purchases where stripe_payment_intent=p_intent)) then return false; end if;
  update public.payment_reversals set entitlement=p_state,result_code=left(p_code,100),updated_at=now(),
    resolved_at=case when p_state in ('unchanged','blocked','restored') then now() end
    where account_scope=p_scope and livemode=p_live and kind='refund' and reference=p_intent;
  return true;
end $$;

-- The scoped overload adds the money evidence and the actual credit count to
-- the existing 046 debit transaction. A pre-050 refund has no inferred debit.
create or replace function public.billing_reverse_pack(
  p_scope text,p_live boolean,p_intent text,p_amount int,p_customer text
) returns text language plpgsql security definer set search_path=pg_catalog,pg_temp as $$
declare
  r public.payment_reversals%rowtype;
  result text;
  actual integer;
begin
  perform pg_advisory_xact_lock(hashtextextended(p_intent,46));
  select * into r from public.payment_reversals where account_scope=p_scope and livemode=p_live
    and kind='refund' and reference=p_intent for update;
  if not found or r.source<>'credit_pack' or r.funds_status<>'succeeded' or r.succeeded_cents is distinct from p_amount
    or r.charge_cents is distinct from p_amount or r.currency is distinct from 'usd'
    or r.customer_id is distinct from p_customer or p_customer is null then return 'review'; end if;
  if r.entitlement in ('debited','blocked') then return 'duplicate'; end if;
  if r.resolved_at is not null or exists(select 1 from public.payment_reversals where account_scope=p_scope
      and livemode=p_live and kind='dispute' and payment_intent=p_intent and entitlement<>'unchanged') then return 'review'; end if;
  result:=public.billing_reverse_pack(p_intent,p_amount,p_customer);
  if result='debited' then
    select credits into strict actual from public.credit_pack_purchases where stripe_payment_intent=p_intent and refunded;
    update public.payment_reversals set entitlement='debited',result_code='unused_pack_full_refund',
      debited_credits=actual,spent_credits=0,resolved_at=now(),updated_at=now()
      where account_scope=p_scope and livemode=p_live and kind='refund' and reference=p_intent;
    return result;
  elsif result='unmatched' and r.source_id is not null then
    perform public.billing_reversal_outcome(p_scope,p_live,p_intent,'blocked','refunded_before_grant');
    return 'blocked';
  end if;
  perform public.billing_reversal_outcome(p_scope,p_live,p_intent,'review',
    case when result='duplicate' then 'verify_pre050_debit' else 'pack_'||result end);
  return 'review';
end $$;

-- Check the customer and both reversal channels under the same lock as the 046 grant.
create or replace function public.billing_fulfill_pack(
  p_scope text,p_live boolean,p_user_id uuid,p_session_id text,p_payment_intent text,
  p_pack_type text,p_credits int,p_amount_cents int,p_customer text
) returns text language plpgsql security definer set search_path=pg_catalog,pg_temp as $$
begin
  perform pg_advisory_xact_lock(hashtextextended(p_payment_intent,46));
  if exists(select 1 from public.payment_reversals where account_scope=p_scope and livemode=p_live
      and payment_intent=p_payment_intent and kind='refund' and funds_status='succeeded') then return 'already_refunded'; end if;
  if exists(select 1 from public.payment_reversals where account_scope=p_scope and livemode=p_live
      and payment_intent=p_payment_intent and ((kind='refund' and (succeeded_cents>0 or funds_status not in ('failed','canceled')))
      or (kind='dispute' and entitlement<>'unchanged'))) then return 'review'; end if;
  perform pg_advisory_xact_lock(hashtextextended(p_user_id::text,42));
  if p_customer is null or not exists(select 1 from public.subscriptions where user_id=p_user_id
       and stripe_customer_id=p_customer) then return 'customer_mismatch'; end if;
  return public.billing_fulfill_pack(p_scope,p_live,p_user_id,p_session_id,p_payment_intent,p_pack_type,p_credits,p_amount_cents);
end $$;

-- Same transaction as the 048 order and receipt. This also covers a refund
-- returned directly by Stripe before any corresponding webhook arrives.
create or replace function public.billing_save_upgrade_refund(
  p_scope text,p_live boolean,p_order uuid,p_intent text,p_refund text,p_status text,p_amount integer,p_currency text
) returns text language plpgsql security definer set search_path=pg_catalog,pg_temp as $$
declare
  result text;
  state jsonb;
  ord public.plan_change_orders%rowtype;
begin
  perform pg_advisory_xact_lock(hashtextextended(p_intent,46));
  select * into ord from public.plan_change_orders where id=p_order and payment_intent_id=p_intent
    and kind='upgrade_pro' and status in ('refund_required','refunded') and amount_total_cents=p_amount
    and currency=p_currency and (refund_id is null or refund_id=p_refund);
  if not found or p_refund is null or p_status is null or p_status not in ('pending','requires_action','failed','canceled','succeeded')
    then return 'review'; end if;
  if ord.status='refunded' and ord.refund_status='succeeded' then p_status:='succeeded'; end if;
  state:=public.billing_track_reversal(p_scope,p_live,'refund',p_intent,jsonb_build_object(
    'intent',p_intent,'customer',ord.stripe_customer_id,'refund_ids',array[p_refund],
    'amount',p_amount,'currency',p_currency,'funds',p_status,'code','system_upgrade_'||p_status,
    'settled',case when p_status='succeeded' then p_amount else 0 end));
  if (state->>'conflict')::boolean then return 'review'; end if;
  result:=public.billing_save_upgrade_refund(p_order,p_intent,p_refund,p_status,p_amount,p_currency);
  if result='refunded' and not public.billing_reversal_outcome(p_scope,p_live,p_intent,'unchanged','system_refund_complete')
    then raise exception 'Refund outcome mismatch'; end if;
  return result;
end $$;

-- Deliberately unavailable to the application, including service_role. A human
-- reviewer must name the case, the expected remaining balance and the exact
-- approved debit. No other pack, bonus, or monthly balance can be touched.
create or replace function public.billing_review_pack_refund(
  p_scope text,p_live boolean,p_intent text,p_expected_balance int,p_reclaim int,
  p_operator text,p_case text
) returns text language plpgsql security definer set search_path=pg_catalog,pg_temp as $$
declare
  r public.payment_reversals%rowtype;
  pack public.credit_pack_purchases%rowtype;
  sub public.subscriptions%rowtype;
begin
  if nullif(btrim(p_operator),'') is null or nullif(btrim(p_case),'') is null
      or p_reclaim is null or p_reclaim<0 or p_expected_balance is distinct from p_reclaim then return 'invalid'; end if;
  perform pg_advisory_xact_lock(hashtextextended(p_intent,46));
  select * into r from public.payment_reversals where account_scope=p_scope and livemode=p_live
    and kind='refund' and reference=p_intent for update;
  if not found or r.funds_status<>'succeeded' or r.succeeded_cents is distinct from r.charge_cents
    or r.source<>'credit_pack' or r.user_id is null or r.currency is distinct from 'usd' then return 'unverified'; end if;
  if r.resolved_at is not null then return 'duplicate'; end if;
  if r.entitlement<>'review' or exists(select 1 from public.payment_reversals where account_scope=p_scope
    and livemode=p_live and payment_intent=p_intent and kind='dispute' and entitlement<>'unchanged')
    then return 'conflict'; end if;
  perform pg_advisory_xact_lock(hashtextextended(r.user_id::text,42));
  select * into pack from public.credit_pack_purchases where stripe_payment_intent=p_intent
    and stripe_session_id=r.source_id and user_id=r.user_id and fulfilled_at is not null and not refunded for update;
  if not found or pack.amount_cents is distinct from r.charge_cents or pack.credits<p_reclaim or
      exists(select 1 from public.credit_pack_purchases where user_id=r.user_id and id<>pack.id and not refunded)
    then return 'conflict'; end if;
  select * into sub from public.subscriptions where user_id=r.user_id and stripe_customer_id=r.customer_id for update;
  if not found or sub.pack_credits_balance is distinct from p_expected_balance
     or sub.pack_credits_purchased is distinct from pack.credits or
     exists(select 1 from public.credit_reservations where user_id=r.user_id and expires_at>now())
    then return 'conflict'; end if;
  update public.subscriptions set pack_credits_balance=pack_credits_balance-p_reclaim,
    pack_credits_purchased=pack_credits_purchased-pack.credits,updated_at=now() where user_id=r.user_id;
  update public.credit_pack_purchases set refunded=true,refunded_at=now() where id=pack.id;
  if p_reclaim>0 then
    insert into public.credit_ledger(user_id,delta,type,reason,billing_key)
      values(r.user_id,-p_reclaim,'refund','Unused pack credits removed after refund',
             encode(sha256(convert_to('pack-refund:'||pack.id::text,'UTF8')),'hex'));
  end if;
  update public.payment_reversals set entitlement='debited',result_code='approved_unused_balance',
    debited_credits=p_reclaim,spent_credits=pack.credits-p_reclaim,operator_ref=left(p_operator,100),
    decision_ref=left(p_case,120),resolved_at=now(),updated_at=now()
    where account_scope=p_scope and livemode=p_live and kind='refund' and reference=p_intent;
  return 'debited';
end $$;
revoke all on function public.billing_review_pack_refund(text,boolean,text,int,int,text,text)
  from public,anon,authenticated,service_role;

-- A reviewed decision to leave entitlements alone is separate from a refund
-- approval or a decision to stop renewal. New successful amounts reopen review.
create or replace function public.billing_review_unchanged(
  p_scope text,p_live boolean,p_kind text,p_reference text,p_expected_funds text,p_expected_cents int,
  p_operator text,p_case text
) returns boolean language plpgsql security definer set search_path=pg_catalog,pg_temp as $$
begin
  if nullif(btrim(p_operator),'') is null or nullif(btrim(p_case),'') is null then return false; end if;
  update public.payment_reversals set entitlement='reviewed',operator_ref=left(p_operator,100),decision_ref=left(p_case,120),
    result_code='reviewed_no_automatic_action',resolved_at=now(),updated_at=now()
    where account_scope=p_scope and livemode=p_live and kind=p_kind and reference=p_reference
      and entitlement='review' and funds_status=p_expected_funds and funds_status not in ('pending','requires_action','unknown')
      and (case when kind='refund' then succeeded_cents else dispute_cents end)=p_expected_cents;
  return found;
end $$;
revoke all on function public.billing_review_unchanged(text,boolean,text,text,text,integer,text,text)
  from public,anon,authenticated,service_role;

do $$
declare fn regprocedure;
begin
  foreach fn in array array[
    'public.billing_track_reversal(text,boolean,text,text,jsonb)'::regprocedure,
    'public.billing_reversal_outcome(text,boolean,text,text,text)'::regprocedure,
    'public.billing_reverse_pack(text,boolean,text,integer,text)'::regprocedure,
    'public.billing_fulfill_pack(text,boolean,uuid,text,text,text,integer,integer,text)'::regprocedure,
    'public.billing_save_upgrade_refund(text,boolean,uuid,text,text,text,integer,text)'::regprocedure
  ] loop
    execute format('revoke all on function %s from public,anon,authenticated',fn);
    execute format('grant execute on function %s to service_role',fn);
  end loop;
end $$;

-- Link 048 records only when one environment and account is proven by 046.
-- No calls to Stripe and no changes to orders, balances or existing receipts.
do $$
declare
  item record;
  ev jsonb;
begin
  for item in
    with event_scopes as (
      select payment_intent,min(account_scope) scope,bool_or(livemode) live
        from public.billing_events where payment_intent is not null
        group by payment_intent having count(distinct (account_scope,livemode))=1
    )
    select o.*,s.scope,s.live from public.plan_change_orders o
      join event_scopes s on s.payment_intent=o.payment_intent_id
      where o.kind='upgrade_pro' and o.status in ('refund_required','refunded')
        and o.refund_id is not null and o.amount_total_cents>0 and o.currency='usd'
        and not exists(select 1 from public.payment_reversals r where r.account_scope=s.scope
          and r.livemode=s.live and r.kind='refund' and r.reference=o.payment_intent_id)
  loop
    ev:=public.billing_track_reversal(item.scope,item.live,'refund',item.payment_intent_id,jsonb_build_object(
      'intent',item.payment_intent_id,'customer',item.stripe_customer_id,'refund_ids',array[item.refund_id],
      'amount',item.amount_total_cents,'currency',item.currency,'funds',item.refund_status,'code','imported_048',
      'settled',case when item.refund_status='succeeded' then item.amount_total_cents else 0 end));
    if item.status='refunded' and item.refund_status='succeeded' and ev->>'source'='plan_upgrade' then
      perform public.billing_reversal_outcome(item.scope,item.live,item.payment_intent_id,'unchanged','verified_048');
    end if;
  end loop;
end $$;
notify pgrst,'reload schema';
commit;

select '050' as migration,
  not has_table_privilege('authenticated','public.payment_reversals','select,insert,update,delete') as private_table,
  not has_function_privilege('service_role','public.billing_review_pack_refund(text,boolean,text,int,int,text,text)','execute') as operator_only,
  count(*) filter(where resolved_at is null) as open_cases,
  (select count(*) from public.plan_change_orders o where o.status in ('refund_required','refunded')
    and not exists(select 1 from public.payment_reversals r where r.payment_intent=o.payment_intent_id and r.kind='refund')) as check_prior_refunds
from public.payment_reversals;
