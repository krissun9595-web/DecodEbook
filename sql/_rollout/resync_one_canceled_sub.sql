-- The only stale row (krissun9595) — Stripe shows this subscription CANCELED, but the DB froze it at
-- 'active' Aug 9–Sept 9 because the renewal/cancellation webhooks no-op'd after the 2026-09-09 Stripe
-- API-version change. Bring the DB in line with Stripe. Free tier ignores the period (it's computed
-- from signup), so we just correct status/tier.
update public.subscriptions
set status = 'canceled',
    tier = 'free',
    cancel_at_period_end = false,
    updated_at = now()
where stripe_subscription_id = 'sub_1TgS0QFqmNp5yslBQwb9rr9Y';

-- verify
select user_id, stripe_subscription_id, tier, status, current_period_end, updated_at
from public.subscriptions
where stripe_subscription_id = 'sub_1TgS0QFqmNp5yslBQwb9rr9Y';
