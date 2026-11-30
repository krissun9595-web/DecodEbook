-- Worker/client schema PARITY CHECK (read-only). Run on PROD, then on STAGING, and compare.
-- Any row with status='MISSING' means the feature that uses it degrades/breaks on that project —
-- apply the migration that adds it. Covers exactly what the worker + client touch (incl. this session's
-- live-Stripe + free→pro carry-over work). Two result sets: (1) objects checklist, (2) usage_logs RLS.

-- ── (1) Expected functions / tables / columns vs. what exists ───────────────────────────────────
with
  fns(name) as (values
    ('get_user_credits'),('reserve_credits'),('release_reservation'),
    ('add_bonus_credits'),('add_bonus_credits_reason'),('add_pack_credits'),
    ('refund_pack_credits'),('add_credit_note'),
    ('get_or_create_referral_code'),('get_referral_stats'),
    ('award_referral_on_engagement'),('normalize_email')),
  tbls(name) as (values
    ('subscriptions'),('bonus_credits'),('credit_ledger'),('credit_pack_purchases'),
    ('usage_logs'),('referral_codes'),('referral_clicks'),('referral_signups'),('profiles'),
    ('user_books'),('user_notebook'),('user_reading_state'),('user_settings'),('user_synced_files'),('user_notifications')),
  cols(tbl, col) as (values
    ('usage_logs','usage_id'),('usage_logs','model'),('usage_logs','book_title'),
    ('usage_logs','session_id'),('usage_logs','credits_cost'),
    ('subscriptions','tier'),('subscriptions','status'),('subscriptions','pack_credits_balance'),
    ('subscriptions','cancel_at_period_end'),('subscriptions','current_period_start'),
    ('subscriptions','current_period_end'),('subscriptions','stripe_subscription_id'),
    ('subscriptions','stripe_customer_id'),('subscriptions','stripe_price_id'),
    ('credit_ledger','delta'),('credit_ledger','type'),('credit_ledger','reason'),
    ('bonus_credits','balance'),
    ('credit_pack_purchases','refunded'),('credit_pack_purchases','refunded_at'),
    ('subscriptions','pack_credits_purchased'),
    ('user_books','pdf_outline'),('user_books','pdf_figures'),
    ('profiles','first_seen_at'))
select kind, object, status, detail from (
  select 'function' kind, f.name object,
         case when count(p.oid) = 0 then 'MISSING' else 'OK' end status,
         coalesce(string_agg(pg_get_function_identity_arguments(p.oid), ' | '), '') detail
  from fns f
  left join pg_proc p on p.proname = f.name and p.pronamespace = 'public'::regnamespace
  group by f.name
  union all
  select 'table', t.name,
         case when c.relname is null then 'MISSING' else 'OK' end,
         coalesce(case c.relkind when 'r' then 'table' when 'v' then 'view' when 'p' then 'part' end, '')
  from tbls t
  left join pg_class c on c.relname = t.name and c.relnamespace = 'public'::regnamespace
       and c.relkind in ('r','v','p')
  union all
  select 'column', c.tbl || '.' || c.col,
         case when ic.column_name is null then 'MISSING' else 'OK' end,
         coalesce(ic.data_type, '')
  from cols c
  left join information_schema.columns ic
       on ic.table_schema = 'public' and ic.table_name = c.tbl and ic.column_name = c.col
) q
order by (status = 'OK'), kind, object;

-- ── (2) usage_logs RLS (sql/025: client may insert ONLY zero-credit rows; worker/service_role writes
--        the credit-bearing rows). Expect an INSERT policy whose WITH CHECK pins credits_cost = 0. ──
select tablename, policyname, cmd, coalesce(qual, '(none)') as using_expr, coalesce(with_check, '(none)') as with_check
from pg_policies
where schemaname = 'public' and tablename = 'usage_logs'
order by cmd, policyname;
