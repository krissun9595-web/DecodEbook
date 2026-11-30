-- ============================================================================
-- 039: Pricing tiers v2 — add `plus`, raise per-tier credits, per-tier cloud
-- storage quota WITH real server-side enforcement.
--
--   Free : 500 one-time credits · 200 MB cloud
--   Plus : 1,000 credits / month · 1 GB cloud   ($9.99/mo)
--   Pro  : 5,000 credits / month · 5 GB cloud   ($29.99/mo)
--
-- RUN ON STAGING FIRST. The storage trigger below gates EVERY upload to the
-- 'book-media' bucket — a bug here blocks figure/gen-file sync for all users, so
-- verify real uploads (under-quota passes, over-quota raises) on staging before prod.
-- ============================================================================

-- 0) Allow the new 'plus' tier value. The check from sql/008 listed only free/pro/byok/unlimited,
--    so an UPDATE/INSERT with tier='plus' was rejected (23514).
alter table public.subscriptions drop constraint if exists subscriptions_tier_check;
alter table public.subscriptions add constraint subscriptions_tier_check
  check (tier in ('free', 'plus', 'pro', 'byok', 'unlimited'));

-- 1) Per-tier MONTHLY credit allowance. This is the single source of truth the
--    depletion trigger (deplete_wallet_on_usage) and the client/worker TIER_CREDITS
--    maps mirror. `else` = free = 500 (a one-time lifetime grant; see credit_period_start).
create or replace function public.tier_monthly_credits(p_tier text)
returns int language sql immutable as $$
  select case p_tier
    when 'pro'  then 5000
    when 'plus' then 1000
    else              500   -- free (one-time)
  end;
$$;

-- 2) Per-tier CLOUD storage quota (bytes). 200 MB / 1 GB / 5 GB. Local device cache
--    is unlimited and NOT counted here — only the 'book-media' bucket is metered.
create or replace function public.tier_storage_bytes(p_tier text)
returns bigint language sql immutable as $$
  select case p_tier
    when 'pro'  then 5368709120::bigint   -- 5 GB
    when 'plus' then 1073741824::bigint   -- 1 GB
    else              209715200::bigint   -- 200 MB (free)
  end;
$$;

-- 3) SERVER-SIDE storage enforcement. Uploads go browser -> Supabase Storage with
--    the anon key (bypassing the worker), so a client check is trivially bypassable.
--    This BEFORE trigger sums the uploader's existing 'book-media' bytes + the new
--    object and rejects when it would exceed their tier quota. The owner is the first
--    path segment ({uid}/…), matching the RLS policy in sql/026.
create or replace function public.enforce_book_media_quota()
returns trigger
language plpgsql
security definer
set search_path = public, storage
as $$
declare
  v_uid_text text;
  v_tier     text;
  v_quota    bigint;
  v_used     bigint;
  v_new      bigint;
begin
  if NEW.bucket_id is distinct from 'book-media' then
    return NEW;                      -- other buckets are unaffected
  end if;

  v_uid_text := (storage.foldername(NEW.name))[1];
  if v_uid_text is null then
    return NEW;
  end if;

  -- Tier (no active subscription row => free). Cast can throw if the first path
  -- segment isn't a uuid; the handler below treats that as "not a standard object".
  select tier into v_tier
    from public.subscriptions
   where user_id = v_uid_text::uuid and status in ('active', 'trialing')
   order by created_at desc
   limit 1;
  v_quota := public.tier_storage_bytes(coalesce(v_tier, 'free'));

  -- Current usage in this user's folder, excluding the row being replaced (upsert).
  select coalesce(sum((metadata ->> 'size')::bigint), 0)
    into v_used
    from storage.objects
   where bucket_id = 'book-media'
     and name like v_uid_text || '/%'
     and id is distinct from NEW.id;

  v_new := coalesce((NEW.metadata ->> 'size')::bigint, 0);

  if v_used + v_new > v_quota then
    raise exception 'STORAGE_QUOTA_EXCEEDED'
      using detail = format('used %s + new %s > quota %s bytes (tier %s)',
                            v_used, v_new, v_quota, coalesce(v_tier, 'free')),
            errcode = 'P0001';
  end if;

  return NEW;
exception
  when invalid_text_representation then
    return NEW;                      -- first path segment isn't a uuid -> don't block
end;
$$;

drop trigger if exists trg_enforce_book_media_quota on storage.objects;
create trigger trg_enforce_book_media_quota
  before insert or update on storage.objects
  for each row execute function public.enforce_book_media_quota();

-- NOTE: get_user_credits / credit_period_start need NO change — `plus` already falls
-- into the paid (monthly) branch, and free stays one-time. The display-side clamp that
-- stops an over-used monthly allowance from eating pack/bonus credits (relevant after a
-- cancel -> free) is a worker + client fix (max(0, monthly - used)), not SQL.

-- ----------------------------------------------------------------------------
-- VERIFY on staging (authenticated client):
--   * upload a small figure under {your-uid}/…            -> ok
--   * as a free user, upload until > 200 MB               -> raises STORAGE_QUOTA_EXCEEDED
--   * select public.tier_monthly_credits('plus');          -> 1000
--   * select public.tier_storage_bytes('pro');             -> 5368709120
-- ----------------------------------------------------------------------------
