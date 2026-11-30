-- Prove a FREE user actually SPENDS from the pack (not just displays it). Run on STAGING.
-- 1) Shrink bonus to 2 so the very next few credits overflow past bonus into the pack.
update public.bonus_credits set balance = 2, updated_at = now()
 where user_id = 'c8e6f176-a0ef-40ac-8ebc-543e6b14fcc9';
select public.get_user_credits('c8e6f176-a0ef-40ac-8ebc-543e6b14fcc9');  -- bonus:2, pack:3425

-- 2) Now in the app, consume ~5 credits (a couple of translations).
-- 3) Re-run: EXPECT bonus:0 and pack_credits:3422 (2 drawn from bonus, 3 from the pack).
select public.get_user_credits('c8e6f176-a0ef-40ac-8ebc-543e6b14fcc9');
