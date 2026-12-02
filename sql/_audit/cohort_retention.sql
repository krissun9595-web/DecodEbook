-- Weekly cohort retention: of the users who signed up in week W, how many were active
-- (any server-metered AI action) 0,1,2,... weeks later. Needs a few weeks of data to
-- take shape — written now so it's one paste away when it does.
with cohorts as (
  select id as user_id, date_trunc('week', created_at) as cohort_week
  from auth.users
),
activity as (
  select distinct user_id, date_trunc('week', created_at) as active_week
  from usage_logs
)
select
  to_char(c.cohort_week, 'YYYY-MM-DD')                       as cohort,
  count(distinct c.user_id)                                  as signed_up,
  count(distinct a.user_id) filter (where a.active_week = c.cohort_week)                        as w0,
  count(distinct a.user_id) filter (where a.active_week = c.cohort_week + interval '1 week')    as w1,
  count(distinct a.user_id) filter (where a.active_week = c.cohort_week + interval '2 weeks')   as w2,
  count(distinct a.user_id) filter (where a.active_week = c.cohort_week + interval '3 weeks')   as w3,
  count(distinct a.user_id) filter (where a.active_week = c.cohort_week + interval '4 weeks')   as w4
from cohorts c
left join activity a on a.user_id = c.user_id
group by c.cohort_week
order by c.cohort_week desc
limit 12;
