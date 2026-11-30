-- Re-test 3(B) after the usage_id-uuid fix. Run on STAGING.
-- user = c8e6f176-a0ef-40ac-8ebc-543e6b14fcc9

-- Clean slate: fresh free window (100 free) + wipe the stale bonus from the buggy run.
update public.profiles    set first_seen_at = now()                 where id      = 'c8e6f176-a0ef-40ac-8ebc-543e6b14fcc9';
update public.bonus_credits set balance = 0, updated_at = now()     where user_id = 'c8e6f176-a0ef-40ac-8ebc-543e6b14fcc9';

-- Confirm starting point: credits_used 0, bonus 0.
select public.get_user_credits('c8e6f176-a0ef-40ac-8ebc-543e6b14fcc9');

-- NOW in the app: (optional) spend a few free credits, then UPGRADE to Pro, then CANCEL.
-- Afterwards re-run the two queries below. EXPECTED (no double-count):
--   • credits_used = 100  (free fully consumed: your spend + the creditCarryover row)
--   • bonus_credits = the carried amount (= 100 − what you spent before upgrading)
--   ⇒ total usable = just the bonus, NOT free-remaining + bonus.
select public.get_user_credits('c8e6f176-a0ef-40ac-8ebc-543e6b14fcc9');
select created_at, delta, type, reason from public.credit_ledger
where user_id = 'c8e6f176-a0ef-40ac-8ebc-543e6b14fcc9' order by created_at desc limit 8;

-- (Diagnostic) the carryover consume row should now EXIST (it silently failed before):
select created_at, action, credits_cost, usage_id from public.usage_logs
where user_id = 'c8e6f176-a0ef-40ac-8ebc-543e6b14fcc9' and action = 'creditCarryover';
