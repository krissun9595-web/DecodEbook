-- Run in the PROD Supabase SQL editor (project rtrpqgywnuemipuylmnz).
-- Pushes a fresh "Welcome to Pro" billing notification to one user by inserting a
-- delta-0 credit_ledger row (type 'subscription'). The client's syncAccountNotifs
-- turns any new ledger row into a toast on next app load/refresh — so after running
-- this, reload the app while signed in as that user to see the (now right-aligned) toast.
--
-- Change the email if you want it on a different account.

select add_credit_note(u.id, 'Welcome to Pro — your plan is active', 'subscription')
from auth.users u
where u.email = 'krissun9595@gmail.com';

-- VERIFY — newest ledger row for that user (should be the note just inserted):
select cl.created_at, cl.type, cl.delta, cl.reason
from public.credit_ledger cl
join auth.users u on u.id = cl.user_id
where u.email = 'krissun9595@gmail.com'
order by cl.created_at desc
limit 3;
