-- After applying 039 on STAGING: a DOWNGRADED (free) user should now see their pack.
-- c8e6f176 is currently free/canceled with pack 3425 on its row.
-- EXPECT: tier 'free' AND pack_credits = 3425 (was null/0 before 039).
select public.get_user_credits('c8e6f176-a0ef-40ac-8ebc-543e6b14fcc9');
