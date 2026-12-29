-- Staging operator only. Read-only. Internal job IDs stay in SQL Editor.
-- No user IDs, source text, book titles, credentials, requests or vectors.
select j.job, j.state, j.review_code, j.needs_review, j.created_at, j.finished_at, j.reviewed_at,
  j.completed, cardinality(j.expected) as total, j.charged, j.analysis_credits,
  j.index_tokens, j.index_budget, j.repaired_at, j.lease_until,
  exists(select 1 from public.user_books b where b.user_id=j.user_id and b.id=j.book_id and b.is_text
    and encode(sha256(convert_to(b.content,'UTF8')),'hex')=j.source_digest) as delivered,
  exists(select 1 from public.credit_reservations r where r.usage_id=j.usage_id) as reservation,
  exists(select 1 from public.usage_logs l where l.usage_id=j.usage_id) as logged,
  exists(select 1 from public.credit_usage_allocations a where a.usage_id=j.usage_id) as allocated,
  exists(select 1 from public.book_preparation_inputs i where i.job=j.job) as temporary_source
from public.book_preparations j
where j.needs_review or j.state in ('review','analysis_only') or
   (j.state in ('analyzing','indexing','ready') and (j.deadline<=now() or j.lease_until<=now()))
order by j.created_at,j.job limit 100;
