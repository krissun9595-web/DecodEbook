-- Weekly acquisition→revenue funnel (run in Supabase SQL editor, either env).
-- Window: last 7 days. Sections: ① funnel events by source ② signups by first-touch
-- ③ activation (first upload) ④ paying subscribers.

-- ① Funnel events by utm_source (anonymous, from /api/t)
select coalesce(props->>'utm_source', '(direct)') as source, event, count(*) as n
from funnel_events
where created_at >= now() - interval '7 days'
group by 1, 2
order by 1, 2;

-- ② New users by first-touch source (stamped into user_metadata at first sign-in)
select coalesce(raw_user_meta_data->'first_touch'->>'utm_source', '(direct)') as source,
       count(*) as signups
from auth.users
where created_at >= now() - interval '7 days'
group by 1
order by 2 desc;

-- ③ Activation: users created this week who ran their first book analysis
select count(distinct u.id) as activated
from auth.users u
join usage_logs l on l.user_id = u.id and l.action = 'analyzeBookStructure'
where u.created_at >= now() - interval '7 days';

-- ④ Active paid subscriptions (point-in-time)
select tier, count(*) from subscriptions where status = 'active' group by 1;
