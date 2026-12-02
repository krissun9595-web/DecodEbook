-- 043: user_360 — one row per user, the whole lifecycle (acquisition → activation →
-- engagement → revenue). Plus identity_map (pre-signup anonymous trail ↔ user).
-- Views are read-only derivations: zero write-path impact, computed on read.
-- SECURITY: revoked from anon/authenticated — queryable only from the SQL editor /
-- service role (they aggregate across auth.users, never expose via the public API).
-- Run on staging AND prod.

create or replace view public.identity_map as
select distinct anon_id, user_id
from public.funnel_events
where event = 'signup_success' and anon_id is not null and user_id is not null;

create or replace view public.user_360 as
select
  u.id                                                            as user_id,
  u.email,
  u.created_at                                                    as signed_up_at,
  coalesce(u.raw_user_meta_data->'first_touch'->>'utm_source', '(direct)') as source,
  u.raw_user_meta_data->'first_touch'->>'utm_campaign'            as campaign,
  u.raw_user_meta_data->'first_touch'->>'referrer'                as first_referrer,
  -- pre-signup anonymous trail (via identity_map)
  (select count(*) from public.funnel_events fe
    join public.identity_map im on im.anon_id = fe.anon_id
    where im.user_id = u.id and fe.event = 'landing_view')        as presignup_visits,
  -- activation
  (select min(l.created_at) from public.usage_logs l
    where l.user_id = u.id and l.action = 'analyzeBookStructure') as first_upload_at,
  (select count(distinct l.book_title) from public.usage_logs l
    where l.user_id = u.id and l.book_title is not null)          as books_touched,
  -- engagement
  (select count(*) from public.sessions s where s.user_id = u.id) as session_count,
  (select max(s.started_at) from public.sessions s
    where s.user_id = u.id)                                       as last_session_at,
  (select count(*) from public.usage_logs l where l.user_id = u.id) as generation_count,
  (select max(l.created_at) from public.usage_logs l
    where l.user_id = u.id)                                       as last_generation_at,
  (select coalesce(sum(l.credits_cost), 0) from public.usage_logs l
    where l.user_id = u.id)                                       as credits_spent,
  -- revenue
  coalesce((select sub.tier from public.subscriptions sub
    where sub.user_id = u.id and sub.status = 'active'
    order by sub.updated_at desc limit 1), 'free')                as tier,
  (select coalesce(sum(p.amount_cents), 0) from public.credit_pack_purchases p
    where p.user_id = u.id)                                       as pack_revenue_cents
from auth.users u;

revoke all on public.user_360 from anon, authenticated;
revoke all on public.identity_map from anon, authenticated;

select 'user_360 ready' as status;
