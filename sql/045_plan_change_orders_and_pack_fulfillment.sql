-- ============================================================================
-- 045: Plan-change orders + atomic credit-pack fulfillment.
--
-- Backs the Manage_Plan billing rework (docs/PLAN_BILLING_CONVERSATION_ARCHIVE.md §3/§5):
--
--   A. plan_change_orders — one row per plan change the APP initiates:
--        upgrade_pro     Plus → Pro, fixed one-time top-up via Stripe Checkout (never prorated)
--        downgrade_plus  Pro → Plus at period end (Stripe Subscription Schedule)
--        cancel          Plus/Pro → Free at period end (cancel_at_period_end)
--      A partial unique index allows only ONE in-progress order per Stripe subscription, so
--      double-clicks, refreshes and webhook redeliveries reuse the same order instead of
--      stacking changes. Service-role only (the Worker); clients never touch it.
--
--   B. Credit-pack fulfillment in ONE transaction. The webhook used to INSERT the purchase and
--      then call add_pack_credits separately: if the second call failed, a redelivery saw the
--      purchase row and skipped the grant (paid, no credits). fulfill_pack_purchase() records the
--      purchase, claims it (fulfilled_at NULL → now()), bumps the balance and writes the ledger
--      row atomically; a failure rolls everything back so Stripe's retry can succeed.
--      It also credits the user's row REGARDLESS of subscription status (add_pack_credits only
--      updated active/trialing rows, yet still wrote a ledger line) and raises if there is no row.
--
-- ORDER: apply this migration BEFORE deploying the Worker that uses it. Until it is applied
--        the new Worker returns 500 to Stripe for pack/upgrade events (Stripe retries for ~3
--        days) and refuses plan changes — it never falls back to the non-atomic path.
-- Run on STAGING first, run the VERIFY block at the bottom, then prod. Idempotent.
-- ============================================================================

-- ── A. plan_change_orders ───────────────────────────────────────────────────
create table if not exists public.plan_change_orders (
  id                     uuid primary key default gen_random_uuid(),
  user_id                uuid not null references auth.users (id) on delete cascade,
  stripe_subscription_id text not null,
  kind                   text not null check (kind in ('upgrade_pro', 'downgrade_plus', 'cancel')),
  -- pending          created; upgrade: Checkout open / payment not yet confirmed
  -- paid             upgrade payment confirmed, subscription not yet switched (retried)
  -- applied          change is live (upgrade applied / scheduled change took effect)
  -- scheduled        period-end change registered with Stripe, waiting for the period to end
  -- canceled         abandoned / expired / undone — no money moved
  -- failed           upgrade payment failed — no money moved
  -- refunded         upgrade was paid but could not be applied; payment refunded
  -- refund_required  as above but the automatic refund failed — needs manual action
  -- reversed         upgrade was applied, then its payment was refunded / disputed
  status                 text not null default 'pending' check (status in
                           ('pending', 'paid', 'applied', 'scheduled', 'canceled', 'failed',
                            'refunded', 'refund_required', 'reversed')),
  from_tier              text not null,
  to_tier                text not null,
  period_start           timestamptz,          -- billing period the order is bound to
  period_end             timestamptz,
  effective_at           timestamptz,          -- when a scheduled change takes effect
  amount_cents           int,                  -- expected pre-tax amount (upgrade: 2000)
  amount_total_cents     int,                  -- what Stripe actually collected (incl. tax)
  currency               text,
  tax_mode               text check (tax_mode is null or tax_mode in ('inclusive', 'exclusive')),
  checkout_session_id    text unique,
  payment_intent_id      text,
  schedule_id            text,
  last_error             text,
  created_at             timestamptz not null default now(),
  updated_at             timestamptz not null default now(),
  paid_at                timestamptz,
  applied_at             timestamptz
);

-- Only one in-progress change per subscription.
create unique index if not exists plan_change_orders_one_open_per_sub
  on public.plan_change_orders (stripe_subscription_id)
  where status in ('pending', 'paid', 'scheduled');

create index if not exists idx_plan_change_orders_user
  on public.plan_change_orders (user_id, created_at desc);
create index if not exists idx_plan_change_orders_payment_intent
  on public.plan_change_orders (payment_intent_id) where payment_intent_id is not null;

-- Worker-only: RLS on with NO policies, and drop Supabase's default anon/authenticated grants.
alter table public.plan_change_orders enable row level security;
revoke all on table public.plan_change_orders from public, anon, authenticated;
grant all on table public.plan_change_orders to service_role;

-- ── B. Atomic pack fulfillment ──────────────────────────────────────────────
alter table public.credit_pack_purchases add column if not exists stripe_payment_intent text;
alter table public.credit_pack_purchases add column if not exists fulfilled_at timestamptz;

-- Existing rows predate the claim column. Mark them fulfilled so a redelivered OLD event can
-- never grant twice. (Rows whose grant silently failed in the past are NOT repaired here — find
-- them with the audit query at the bottom and compensate manually.)
update public.credit_pack_purchases
   set fulfilled_at = coalesce(created_at, now())
 where fulfilled_at is null;

create index if not exists idx_credit_pack_purchases_payment_intent
  on public.credit_pack_purchases (stripe_payment_intent) where stripe_payment_intent is not null;

-- Returns 'granted' (credits added by THIS call) or 'duplicate' (already fulfilled → no-op).
-- Raises on bad input or when the user has no subscriptions row, rolling the whole call back.
create or replace function public.fulfill_pack_purchase(
  p_user_id        uuid,
  p_session_id     text,
  p_payment_intent text,
  p_pack_type      text,
  p_credits        int,
  p_amount_cents   int
) returns text
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_claimed bigint;
begin
  if p_user_id is null or coalesce(p_session_id, '') = '' or coalesce(p_credits, 0) <= 0 then
    raise exception 'fulfill_pack_purchase: invalid arguments';
  end if;

  insert into public.credit_pack_purchases
         (user_id, stripe_session_id, stripe_payment_intent, pack_type, credits, amount_cents)
  values (p_user_id, p_session_id, nullif(p_payment_intent, ''), coalesce(p_pack_type, '?'),
          p_credits, coalesce(p_amount_cents, 0))
  on conflict (stripe_session_id) do nothing;

  -- Claim: exactly one caller flips fulfilled_at NULL → now() (row lock serialises racers).
  update public.credit_pack_purchases
     set fulfilled_at = now(),
         stripe_payment_intent = coalesce(stripe_payment_intent, nullif(p_payment_intent, ''))
   where stripe_session_id = p_session_id
     and user_id = p_user_id
     and fulfilled_at is null
  returning id into v_claimed;

  if v_claimed is null then
    return 'duplicate';
  end if;

  -- One subscriptions row per user (sql/038). Credit it whatever its status: the pack is paid.
  update public.subscriptions
     set pack_credits_balance   = coalesce(pack_credits_balance, 0)   + p_credits,
         pack_credits_purchased = coalesce(pack_credits_purchased, 0) + p_credits,
         updated_at = now()
   where user_id = p_user_id;
  if not found then
    raise exception 'fulfill_pack_purchase: no subscriptions row for user %', p_user_id;
  end if;

  insert into public.credit_ledger (user_id, delta, type, reason)
  values (p_user_id, p_credits, 'purchase', 'Credit pack');

  return 'granted';
end; $$;

revoke all on function public.fulfill_pack_purchase(uuid, text, text, text, int, int) from public, anon, authenticated;
grant execute on function public.fulfill_pack_purchase(uuid, text, text, text, int, int) to service_role;

-- ----------------------------------------------------------------------------
-- VERIFY (service role / SQL editor), staging first:
--
--   -- 1. Objects exist, table is locked down (expect rowsecurity = true, no anon/authenticated grants)
--   select relrowsecurity from pg_class where oid = 'public.plan_change_orders'::regclass;
--   select grantee, privilege_type from information_schema.role_table_grants
--    where table_schema = 'public' and table_name = 'plan_change_orders';
--   select proname from pg_proc where proname = 'fulfill_pack_purchase';
--
--   -- 2. No unclaimed legacy purchases remain (expect 0)
--   select count(*) from public.credit_pack_purchases where fulfilled_at is null;
--
--   -- 3. Idempotency on a TEST user with a subscriptions row (expect 'granted' then 'duplicate',
--   --    balance +1 exactly once). Clean up the test row afterwards.
--   select public.fulfill_pack_purchase('<test-user-uuid>', 'cs_test_verify_045', 'pi_test_verify_045', 'S', 1, 0);
--   select public.fulfill_pack_purchase('<test-user-uuid>', 'cs_test_verify_045', 'pi_test_verify_045', 'S', 1, 0);
--
--   -- 4. AUDIT — historic "paid but never credited" candidates: purchases with no 'purchase'
--   --    ledger row of the same size within 10 minutes. Review before compensating.
--   select p.id, p.user_id, p.stripe_session_id, p.credits, p.amount_cents, p.created_at
--     from public.credit_pack_purchases p
--    where coalesce(p.refunded, false) = false
--      and not exists (
--        select 1 from public.credit_ledger l
--         where l.user_id = p.user_id and l.type = 'purchase' and l.delta = p.credits
--           and l.created_at between p.created_at - interval '10 minutes'
--                                and p.created_at + interval '10 minutes')
--    order by p.created_at desc;
--
--   -- 5. Orders needing a human (expect none in steady state)
--   select * from public.plan_change_orders
--    where status = 'refund_required'
--       or (status = 'paid' and paid_at < now() - interval '1 hour')
--    order by created_at desc;
-- ----------------------------------------------------------------------------
