-- 050 之后的只读核对。整份仅一条 SELECT，不发包、不退款、不更改案件状态。
-- 默认四个参数均为 NULL，列出可识别的胜诉积分包例外。零行不证明所有付款已经履约。
-- 按原单核对时，只在受限副本填全四项，顺序为模式、账套、争议 ID、PaymentIntent。
-- 输入不全或未精确匹配均返回 verify_case_key。不得仅凭金额、时间、case_key 操作。
with params(target_live,target_scope,target_dispute,target_payment) as (
  values (null::boolean, null::text, null::text, null::text)
), request as (
  select *, num_nonnulls(target_live,target_scope,target_dispute,target_payment)>0 as targeted
  from params
), cases as (
  select d.*, t.targeted, h.sessions, h.held_session, h.first_held,
    left(encode(sha256(convert_to(d.account_scope || '|' || d.livemode::text || '|' || d.reference,
      'UTF8')), 'hex'), 24) as case_key
  from public.payment_reversals d
  cross join request t
  cross join lateral (
    select count(distinct e.object_id) as sessions, min(e.object_id) as held_session,
           min(e.first_seen_at) as first_held
    from public.billing_events e
    where e.account_scope=d.account_scope and e.livemode=d.livemode
      and e.payment_intent=d.payment_intent
      and e.event_type in ('checkout.session.completed','checkout.session.async_payment_succeeded')
      and e.state='review' and starts_with(e.result_code,'pack_')
  ) h
  where d.kind='dispute' and (
    (not t.targeted and d.funds_status='won' and (d.source='credit_pack' or h.sessions>0
      -- The first observed event can already be won, leaving source unknown.
      or exists (select 1 from public.credit_pack_purchases x
        where x.stripe_payment_intent=d.payment_intent)))
    or (t.targeted and d.livemode=t.target_live and d.account_scope=nullif(btrim(t.target_scope),'')
      and d.reference=nullif(btrim(t.target_dispute),'') and d.payment_intent=nullif(btrim(t.target_payment),''))
  )
), checked as (
  select d.*, p.matches, p.fulfilled, p.ledger_candidates,
         case
           when d.funds_status<>'won' then 'verify_dispute'
           when d.source<>'credit_pack' or nullif(d.source_id,'') is null or d.user_id is null
             or nullif(d.payment_intent,'') is null or nullif(d.charge_id,'') is null
             or nullif(d.customer_id,'') is null or d.sessions>1 or (d.sessions=1 and d.held_session<>d.source_id)
             or not exists (select 1 from public.subscriptions s
               where s.user_id=d.user_id and s.stripe_customer_id=d.customer_id)
             or exists (select 1 from public.plan_change_orders o where o.payment_intent_id=d.payment_intent)
             then 'verify_pack_identity'
           when d.resolved_at is null or d.entitlement<>'unchanged'
             or d.currency is distinct from 'usd' or d.charge_cents is null
             or d.dispute_cents is distinct from d.charge_cents
             or exists (select 1 from public.payment_reversals other
               where other.account_scope=d.account_scope and other.livemode=d.livemode
                 and other.kind='dispute' and other.reference<>d.reference
                 and (other.payment_intent=d.payment_intent or other.charge_id=d.charge_id))
             then 'verify_dispute'
           when p.matches>0 and (p.matches<>1 or p.fulfilled<>1) then 'verify_pack_purchase'
           when exists (select 1 from public.payment_reversals other
             where other.account_scope=d.account_scope and other.livemode=d.livemode
               and other.kind='refund' and (other.charge_id=d.charge_id or other.reference=d.payment_intent)
               and other.payment_intent is distinct from d.payment_intent) then 'verify_pack_refund'
           -- A refund of an earlier pack, even of the same amount, cannot close this case.
           when p.matches=0 and r.entitlement='blocked' and r.funds_status='succeeded'
             and r.resolved_at is not null and cardinality(r.refund_ids)>0
             and r.source='credit_pack' and r.source_id=d.source_id and r.user_id=d.user_id
             and r.customer_id=d.customer_id and r.charge_id=d.charge_id and r.currency=d.currency
             and r.charge_cents=d.charge_cents and r.succeeded_cents=d.charge_cents
             then 'refund_recorded_before_grant'
           when r.reference is not null or p.refunded or exists (
             select 1 from public.billing_events e where e.account_scope=d.account_scope
               and e.livemode=d.livemode and e.payment_intent=d.payment_intent
               and (e.reversal in ('full','partial','unknown') or e.event_type in
                 ('refund.created','refund.updated','refund.failed','charge.refund.updated','charge.refunded'))
           ) then 'verify_pack_refund'
           when p.matches=1 and p.ledger_candidates<>1 then 'verify_pack_ledger'
           -- A separate Checkout event can arrive after a win. An operator may
           -- also have approved delivery. Either way, never issue this pack again.
           when p.matches=1 and p.delivered_at>=least(d.first_held,d.resolved_at)
             then 'verify_late_delivery'
           when p.matches=1 then 'purchase_recorded'
           else 'won_pack_without_fulfillment'
         end as reason
  from cases d
  cross join lateral (
    select count(*) as matches, max(p.fulfilled_at) as delivered_at,
      bool_or(p.refunded or p.refunded_at is not null) as refunded,
      count(*) filter (where p.stripe_payment_intent=d.payment_intent and p.stripe_session_id=d.source_id
        and p.user_id=d.user_id and p.amount_cents=d.charge_cents and p.credits>0
        and p.fulfilled_at is not null) as fulfilled,
      -- 045 writes both timestamps with now(). A candidate is corroboration only,
      -- since the purchase ledger row has no foreign key to its Checkout.
      coalesce(sum((select count(*) from public.credit_ledger l where l.user_id=p.user_id
        and l.type='purchase' and l.reason='Credit pack' and l.delta=p.credits
        and l.created_at=p.fulfilled_at)),0)::bigint as ledger_candidates
    from public.credit_pack_purchases p
    where p.stripe_payment_intent=d.payment_intent or p.stripe_session_id=d.source_id
  ) p
  left join public.payment_reversals r on r.account_scope=d.account_scope and r.livemode=d.livemode
    and r.kind='refund' and r.reference=d.payment_intent and r.payment_intent=d.payment_intent
)
select case when livemode then 'live' else 'sandbox' end as payment_mode,
       reason, first_held at time zone 'Asia/Shanghai' as checkout_review_beijing,
       resolved_at at time zone 'Asia/Shanghai' as resolved_beijing,
       sessions as held_sessions, matches as purchase_rows, fulfilled as fulfilled_rows,
       ledger_candidates, case_key
from checked where targeted or reason not in ('purchase_recorded','refund_recorded_before_grant')
union all
select null,'verify_case_key',null,null,null,null,null,null,null
from request where targeted and not exists (select 1 from cases)
order by resolved_beijing, checkout_review_beijing, case_key;
