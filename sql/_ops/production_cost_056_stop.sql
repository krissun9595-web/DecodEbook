-- Operator only. Emergency stop or end this pilot early. Idempotent.
-- Keep the cleanup job running. Historical accounting and the app are unaffected.
begin;
set local lock_timeout='5s';
update cost_audit_056.pilot set user_id=null where user_id is not null;
select '056' as migration, public.billing_cost_window_056() ? 'owner' as active,
  (select count(*) from cost_audit_056.receipts) as retained_receipts;
commit;
