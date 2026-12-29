-- Staging only. Manual sweep when there is no upload traffic.
-- One transaction, up to eight expired jobs. No new model or wallet charges.
-- Inspect the read-only review first. A nonzero result may leave other jobs.
begin;
set local lock_timeout='3s';
do $$ begin
  if exists (select 1 from public.billing_events where livemode) then
    raise exception 'Check the selected project';
  end if;
end $$;
select public.book_prepare_cleanup(null::uuid) as expired_examined;
commit;
