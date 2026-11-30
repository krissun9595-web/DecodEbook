-- TEST SEEDING for 3(B) carry-over verification + locating the "hidden" pack credits.
-- Run on STAGING (huswuszymdsourzmusgd) — c8e6f176 is the staging test user.
-- user = c8e6f176-a0ef-40ac-8ebc-543e6b14fcc9

-- ───────────────────────────────────────────────────────────────────────────
-- PART A — give the user free credits to test carry-over.
-- Free credits = 100 − (usage since profiles.first_seen_at). They're at 100/100
-- used, so resetting first_seen_at to NOW makes the free window start fresh →
-- 0 used → 100 free available. (No history is deleted; only the free window moves.)
-- ───────────────────────────────────────────────────────────────────────────
update public.profiles set first_seen_at = now()
where id = 'c8e6f176-a0ef-40ac-8ebc-543e6b14fcc9';

-- (OPTIONAL) To carry over a SMALLER, non-round number instead of 100, seed some
-- usage so free-remaining = 100 − N. Example: leave 40 remaining (uses 60).
-- Uncomment and run AFTER the reset above. It shows as one "test-seed" usage row.
-- insert into public.usage_logs (user_id, action, model, credits_cost, cost_cents, usage_id, created_at)
-- values ('c8e6f176-a0ef-40ac-8ebc-543e6b14fcc9', 'test-seed', 'seed', 60, 0,
--         'test-seed-' || gen_random_uuid()::text, now());

-- Confirm: expect credits_used 0 (or 60 if you seeded) → 100 (or 40) free remaining, bonus 0.
select public.get_user_credits('c8e6f176-a0ef-40ac-8ebc-543e6b14fcc9');

-- ───────────────────────────────────────────────────────────────────────────
-- PART B — where the 3,425 pack credits live.
-- The app shows pack credits from get_user_credits, which reads only the NEWEST
-- subscription row (ORDER BY created_at DESC LIMIT 1). This user has MULTIPLE
-- subscription rows (one per upgrade); the newest has pack 0, while an OLDER row
-- still holds 3,425 — so it's in the DB but never surfaced/spent. This query lists
-- every row so you can see it.
-- ───────────────────────────────────────────────────────────────────────────
select created_at, tier, status,
       pack_credits_balance, pack_credits_purchased,
       stripe_subscription_id, current_period_end, updated_at
from public.subscriptions
where user_id = 'c8e6f176-a0ef-40ac-8ebc-543e6b14fcc9'
order by created_at desc;
