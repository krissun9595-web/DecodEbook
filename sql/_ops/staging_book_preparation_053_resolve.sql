-- Staging operator only. The unchanged file refuses to run.
-- Use the internal job UUID and expected reason from the read-only review.
-- Only after verifying no outstanding provider dispatch and no lost delivery.
-- A previous ambiguous provider cost may be absorbed by the platform.
-- No provider call, debit, credit, book deletion, adjustment or new permission.
begin;
set local lock_timeout='3s';
do $$
declare
  target uuid := null;       -- internal job UUID
  expected text := null;     -- truncated, ambiguous, or repair_ambiguous
  approved boolean := false; -- only after investigation by the operator
  j public.book_preparations%rowtype;
  owner_id uuid;
begin
  if approved is not true or target is null or expected is null
    or expected not in ('truncated','ambiguous','repair_ambiguous')
    or exists (select 1 from public.billing_events where livemode)
    then raise exception 'Staging review evidence required'; end if;
  select user_id into strict owner_id from public.book_preparations where job=target;
  perform pg_advisory_xact_lock(hashtextextended(owner_id::text,42));
  select * into strict j from public.book_preparations where job=target and user_id=owner_id for update;
  if j.needs_review is not true or j.review_code is distinct from expected or j.lease is not null
     or exists(select 1 from public.credit_reservations where usage_id=j.usage_id)
     or exists(select 1 from public.book_preparation_inputs where job=j.job)
     then raise exception 'Review state changed'; end if;
  if j.state='review' and expected in ('truncated','ambiguous') and j.charged=0
     and not exists(select 1 from public.user_books where user_id=j.user_id and id=j.book_id)
     and not exists(select 1 from public.book_preparation_blocks where job=j.job)
     and not exists(select 1 from public.usage_logs where usage_id=j.usage_id)
     and not exists(select 1 from public.credit_usage_allocations where usage_id=j.usage_id) then
    update public.book_preparations set state='released',needs_review=false,reviewed_at=clock_timestamp()
      where job=target;
  elsif j.state='analysis_only' and expected='repair_ambiguous' and j.completed<cardinality(j.expected)
     and exists(select 1 from public.user_books where user_id=j.user_id and id=j.book_id and is_text
       and encode(sha256(convert_to(content,'UTF8')),'hex')=j.source_digest)
     and exists(select 1 from public.book_preparations paid join public.usage_logs l
       on l.user_id=paid.user_id and l.usage_id=paid.usage_id and l.credits_cost=paid.charged and paid.charged>0
       join public.credit_usage_allocations a on a.usage_id=l.usage_id and a.user_id=l.user_id
         and a.cost=l.credits_cost and a.uncovered=0
       where paid.job=coalesce(j.restored_from,j.job) and paid.user_id=j.user_id and paid.edition=j.edition
         and l.action='analyzeBookStructure') then
    update public.book_preparations set needs_review=false,reviewed_at=clock_timestamp() where job=target;
  else raise exception 'Manual reconciliation required'; end if;
end $$;
commit;
