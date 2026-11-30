-- ============================================================
-- UPLOAD HEALTH PATROL — run WEEKLY on BOTH prod and staging.
-- Covers the three upload outcomes logged by the client:
--   upload_failed   — upload died (stage + precise error name/message)
--   upload_degraded — book decoded OK but local cache write failed
--                     (IndexedDB SecurityError = storage blocked,
--                      QuotaExceededError = storage full)
--   upload_blocked  — credit gate rejection
-- ============================================================

-- 1) Failure counts by day / action / stage / error (last 7 days)
select date_trunc('day', e.created_at)::date            as day,
       e.event_action,
       e.metadata->>'stage'                             as stage,
       coalesce(nullif(e.metadata->>'message',''),'(no message)') as error,
       count(*)                                         as n
from public.events e
where e.event_type = 'error'
  and e.event_action in ('upload_failed', 'upload_degraded', 'upload_blocked', 'module_error', 'uncaught')
  and e.created_at > now() - interval '7 days'
group by 1, 2, 3, 4
order by 1 desc, n desc;

-- 2) Affected users (who to reach out to)
select u.email,
       count(*)                                   as failures,
       max(e.created_at)                          as last_seen,
       array_agg(distinct e.metadata->>'stage')   as stages,
       array_agg(distinct coalesce(nullif(e.metadata->>'message',''),'(no message)')) as errors
from public.events e
left join auth.users u on u.id = e.user_id
where e.event_type = 'error'
  and e.event_action in ('upload_failed', 'upload_degraded', 'upload_blocked', 'module_error', 'uncaught')
  and e.created_at > now() - interval '7 days'
group by 1
order by failures desc
limit 20;

-- 3) Success-vs-failure ratio (context: is failure rate abnormal?)
select date_trunc('day', created_at)::date as day,
       count(*) filter (where event_type = 'book' and event_action = 'upload')  as uploads_ok,
       count(*) filter (where event_type = 'error' and event_action = 'upload_failed') as failed,
       count(*) filter (where event_type = 'error' and event_action = 'upload_degraded') as degraded
from public.events
where created_at > now() - interval '7 days'
  and ((event_type = 'book' and event_action = 'upload')
    or (event_type = 'error' and event_action in ('upload_failed','upload_degraded')))
group by 1
order by 1 desc;
