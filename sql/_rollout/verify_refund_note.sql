-- After resending charge.refunded, confirm the refund note wrote (run on STAGING).
-- EXPECT a new top row:  0 | refund | 'Pro subscription refunded — access reverted to Free'
select created_at, delta, type, reason
from public.credit_ledger
where user_id = 'c8e6f176-a0ef-40ac-8ebc-543e6b14fcc9'
order by created_at desc
limit 6;
