-- Verify the refund + cancel + carry-over records wrote correctly (run on STAGING).
-- Test user who upgraded→refunded→canceled in Stripe test mode.

-- 1) Credit History rows, newest first. EXPECT (from this flow):
--    • +N  bonus  'Free credits carried over'                        (upgrade carry-over)
--    •  0  refund 'Pro subscription refunded — access reverted to Free'  (charge.refunded)
--    •  0  subscription 'Subscription ended — reverted to Free'      (customer.subscription.deleted)
select created_at, delta, type, reason
from public.credit_ledger
where user_id = 'c8e6f176-a0ef-40ac-8ebc-543e6b14fcc9'
order by created_at desc
limit 20;

-- 2) Subscription end state. EXPECT tier='free', status='canceled'.
select tier, status, cancel_at_period_end, pack_credits_balance, pack_credits_purchased,
       current_period_end, updated_at
from public.subscriptions
where user_id = 'c8e6f176-a0ef-40ac-8ebc-543e6b14fcc9'
order by created_at desc;

-- 3) Carry-over consume marker (hidden from history). EXPECT one row if they had free credits left
--    at upgrade: action='creditCarryover', credits_cost = the carried amount, stamped at signup time.
select created_at, action, credits_cost, model, usage_id
from public.usage_logs
where user_id = 'c8e6f176-a0ef-40ac-8ebc-543e6b14fcc9' and action = 'creditCarryover';

-- 4) Resulting balance — the 3(B) no-double-count check. After free→Pro→free, FREE remaining should
--    equal what they had BEFORE upgrading (not that PLUS the bonus). bonus_credits = the carried amount.
select public.get_user_credits('c8e6f176-a0ef-40ac-8ebc-543e6b14fcc9');
