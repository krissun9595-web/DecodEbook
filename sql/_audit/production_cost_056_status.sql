-- Operator only, read-only. After activation. A receipt is a request, not a debit.
-- Run as the same operator who activated 056. Never return an account
-- identifier, SQL command, scheduler message, book name or provider payload.
with pilot as (
  select min(opens_at) as since,count(*) filter(where user_id is not null and
    opens_at<=now() and closes_at>now()) as selected_accounts,
    min(opens_at) at time zone 'Asia/Shanghai' as starts_beijing,
    max(closes_at) at time zone 'Asia/Shanghai' as ends_beijing
  from cost_audit_056.pilot
), configured as (
  select jobid,active,schedule,command,database,username
  from cron.job where jobname='decodebook-cost-audit-056-expire'
), cleanup as (
  select count(*)=1 and coalesce(bool_and(active and schedule='17 * * * *'
    and command='select cost_audit_056.expire()' and database=current_database()
    and username=current_user),false) as cleanup_scheduled
  from configured
), recent as (
  select max(h.end_time) filter(where h.status='succeeded') as last_ok,
    max(h.end_time) filter(where h.status='failed') as last_failure
  from cron.job_run_details h join configured c using(jobid)
  cross join pilot p
  where h.start_time>=coalesce(p.since,now()-interval '2 hours')
    and h.command=c.command and h.database=c.database and h.username=c.username
), health as (
  select case when not cleanup_scheduled then 'misconfigured'
              when last_failure>coalesce(last_ok,'-infinity'::timestamptz) then 'failed'
              when last_ok>=now()-interval '70 minutes' then 'succeeded'
              when last_ok is null and since>=now()-interval '70 minutes' then 'awaiting_first_run'
              else 'check_run_history' end as cleanup_status,
    last_ok at time zone 'Asia/Shanghai' as last_success_beijing
  from pilot cross join cleanup cross join recent
), sample as (
  select count(*) as receipts, count(distinct user_id) as observed_accounts,
    count(*) filter(where started_at<=now()-interval '697 hours') as overdue,
    count(*) filter(where estimate='unknown') as unknown_cost,
    count(*) filter(where estimate='partial') as partial_cost,
    max(started_at) at time zone 'Asia/Shanghai' as last_attempt_beijing
  from cost_audit_056.receipts
)
select case when cleanup_status in ('misconfigured','failed','check_run_history') or overdue>0 or observed_accounts>1 then 'review'
            when selected_accounts=0 then 'inactive'
            when receipts=0 then 'waiting' else 'collecting' end as status,
  p.selected_accounts,p.starts_beijing,p.ends_beijing,c.cleanup_scheduled,h.*,s.*
from pilot p cross join cleanup c cross join health h cross join sample s;
