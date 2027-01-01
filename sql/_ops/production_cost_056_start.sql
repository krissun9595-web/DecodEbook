-- Production only. Once 056 is installed, replace just the quoted email below
-- in the SQL Editor, using ONE approved and verified internal account.
-- This registers hourly deletion of audit data. It never calls a model or wallet.
begin;
set local lock_timeout='5s';
set local statement_timeout='30s';
set local search_path=pg_catalog,pg_temp;
do $start$
declare
  target text := 'REPLACE_WITH_VERIFIED_PRODUCTION_EMAIL';
  chosen uuid;
  t timestamptz;
  task constant text := 'decodebook-cost-audit-056-expire';
  spec constant text := '17 * * * *';
  run_sql constant text := 'select cost_audit_056.expire()';
begin
  target := lower(btrim(target));
  if target !~ '^[^@[:space:]]+@[^@[:space:]]+[.][^@[:space:]]+$' then
    raise exception 'Enter exactly one verified production email';
  end if;
  if to_regnamespace('cost_audit_056') is null or
     to_regprocedure('public.billing_record_cost_audit_056(uuid,jsonb)') is null or
     to_regprocedure('public.billing_cost_window_056()') is null or
     to_regprocedure('cost_audit_056.expire()') is null or
     to_regclass('public.ai_cost_receipts') is not null or
     to_regclass('public.ai_retrieval_events') is not null or
     to_regclass('public.book_search_cache') is not null or
     exists (select from public.billing_events where livemode is not true) or
     exists (select from public.payment_reversals where livemode is not true) then
    raise exception 'Check Production and the 056 installation';
  end if;
  lock table cost_audit_056.pilot in share row exclusive mode;
  if exists (select from cost_audit_056.pilot) or exists (select from cost_audit_056.receipts) then
    raise exception '056 already started or retained data exists. No extension or account change allowed';
  end if;
  begin
    select id into strict chosen from auth.users
      where lower(email)=target and email_confirmed_at is not null for share;
  exception when no_data_found or too_many_rows then
    raise exception 'Expected exactly one verified Production account';
  end;
  if to_regprocedure('cron.schedule(text,text,text)') is null then
    if not exists (select from pg_available_extensions where name='pg_cron') then
      raise exception 'Supabase Cron unavailable. Nothing activated';
    end if;
    -- Standard Supabase installation. Never drop or replace an existing job.
    execute 'create extension if not exists pg_cron with schema pg_catalog';
    if not has_schema_privilege(current_user,'cron','usage') then
      execute format('grant usage on schema cron to %I',current_user);
    end if;
    if not has_table_privilege(current_user,'cron.job','select') then
      execute format('grant select on table cron.job to %I',current_user);
    end if;
  end if;
  if not exists (select from cron.job where jobname=task) then
    perform cron.schedule(task,spec,run_sql);
  end if;
  if (select count(*) from cron.job where jobname=task)<>1 or not exists (
    select from cron.job where jobname=task and active and database=current_database()
      and username=current_user and schedule=spec and command=run_sql
  ) then raise exception 'Cleanup job missing or different. Nothing activated'; end if;
  perform cost_audit_056.expire();
  -- Multi-statement editors can submit the whole script as one command.
  -- Use the same boundary as the read-only scope check in this response.
  t:=statement_timestamp();
  insert into cost_audit_056.pilot(user_id,opens_at,closes_at) values(chosen,t,t+interval '168 hours');
end $start$;
select '056' as migration, count(*) as selected_accounts,
  public.billing_cost_window_056() ? 'owner' as active,
  min(opens_at) at time zone 'Asia/Shanghai' as starts_beijing,
  min(closes_at) at time zone 'Asia/Shanghai' as ends_beijing,
  true as cleanup_scheduled,(select count(*) from cost_audit_056.receipts) as receipts
from cost_audit_056.pilot where user_id is not null;
commit;
