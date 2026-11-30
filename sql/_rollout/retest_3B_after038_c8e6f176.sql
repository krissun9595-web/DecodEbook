-- Clean re-test of carry-over AFTER applying 038 (run on STAGING).
-- Puts c8e6f176 back to a pristine FREE state: 100 free, 0 bonus, carry-over flag cleared,
-- single subscription row set to free/canceled. (038 will have consolidated its rows to one.)
update public.profiles
   set first_seen_at = now(), free_carried_over = false
 where id = 'c8e6f176-a0ef-40ac-8ebc-543e6b14fcc9';

update public.bonus_credits set balance = 0, updated_at = now()
 where user_id = 'c8e6f176-a0ef-40ac-8ebc-543e6b14fcc9';

update public.subscriptions
   set tier = 'free', status = 'canceled', cancel_at_period_end = false, updated_at = now()
 where user_id = 'c8e6f176-a0ef-40ac-8ebc-543e6b14fcc9';

-- Expect: tier free, credits_used 0, bonus 0 (pack may be >0 — that's the resurfaced 3,425).
select public.get_user_credits('c8e6f176-a0ef-40ac-8ebc-543e6b14fcc9');

-- In Stripe (test): cancel any still-active test sub first, then UPGRADE fresh, then CANCEL.
-- After: expect credits_used=100 (free fully consumed), bonus = carried amount, ONE ledger
-- "Free credits carried over" (not two), and re-upgrading again grants NO further carry-over.
