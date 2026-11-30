-- Did sql/039 land in THIS Supabase project? Run in the SQL editor of each project.
-- 039's fingerprints: the tier_storage_bytes() function + the upload-quota trigger.
-- Expected where it ran: has_storage_fn = t, has_quota_trigger = t, storage_pro = 5368709120.
select
  to_regprocedure('public.tier_storage_bytes(text)') is not null                as has_storage_fn,
  exists(select 1 from pg_trigger where tgname = 'trg_enforce_book_media_quota') as has_quota_trigger,
  (select public.tier_monthly_credits('plus'))                                  as credits_plus,   -- want 1000
  (select public.tier_storage_bytes('pro'))                                     as storage_pro;    -- want 5368709120
