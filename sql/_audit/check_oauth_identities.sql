-- Which OAuth providers have EVER been used on this project?
-- (identities persist even after a provider is disabled in the dashboard)
-- Run in BOTH prod and staging Supabase SQL editors.

select provider,
       count(*)              as users,
       min(created_at)       as first_used,
       max(last_sign_in_at)  as last_used
from auth.identities
group by provider
order by provider;

-- Per-account detail for X/Twitter identities (who logged in with X, and the
-- X user id that can be matched to a handle):
select u.email,
       i.provider,
       i.identity_data->>'user_name' as x_handle,
       i.identity_data->>'name'      as x_display_name,
       i.created_at,
       i.last_sign_in_at
from auth.identities i
join auth.users u on u.id = i.user_id
where i.provider in ('twitter', 'x')
order by i.created_at;
