// Minimal Supabase schemas and local-only roles. Only used by fresh, disposable databases.
export const fixture = `
 create role anon;
 create role authenticated;
 create role service_role bypassrls;
 create role supabase_admin;
 create schema auth;
 create table auth.users (id uuid primary key, email text, email_confirmed_at timestamptz, created_at timestamptz default now());
 create function auth.uid() returns uuid language SQL stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
 grant usage on schema auth to anon,authenticated,service_role;
 create schema storage;
 create table storage.objects (id uuid primary key default gen_random_uuid(), bucket_id text, name text, metadata jsonb);
 create function storage.foldername(text) returns text[] language SQL as $$select string_to_array($1, '/')$$;
`;
export const migrations = ['schema.sql', 'sql/033_atomic_credit_reserve.sql',
  'sql/035_add_bonus_credits_reason.sql', 'sql/036_user_notifications.sql', 'sql/037_refund_and_cancel_records.sql',
  'sql/038_credit_model_hardening.sql', 'sql/039_packs_persist_after_downgrade.sql', 'sql/039_pricing_tiers_v2.sql',
  'sql/041_plus_tier_effective.sql', 'sql/045_plan_change_orders_and_pack_fulfillment.sql',
  'sql/046_billing_events_and_receipts.sql',
  'sql/047_credit_usage_allocations.sql', 'sql/048_subscription_reconciliation.sql',
  'sql/049_subscription_checkouts.sql', 'sql/047b_activate_credit_allocations.sql',
  'sql/050_payment_reversals.sql','sql/051_chat_credit_protection.sql'];
