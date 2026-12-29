-- ============================================================================
-- 044: Dedicated private bucket for profile avatars.
--
-- WHY: the avatar used to live at {uid}/avatar inside 'book-media', so saving it ran through
-- the book-media quota trigger (sql/039, raises P0001 STORAGE_QUOTA_EXCEEDED) and a profile
-- picture could be refused because of book storage. Avatars now get their own bucket that the
-- quota trigger ignores (it returns early for any bucket other than 'book-media').
--
-- This migration does NOT touch the 'book-media' bucket, its RLS policies (sql/026) or the
-- quota trigger (sql/039). Legacy {uid}/avatar objects in 'book-media' are left in place; the
-- client reads them as a fallback and deletes them on the next avatar save/remove.
--
-- Idempotent: safe to re-run. RUN ON STAGING FIRST.
-- ============================================================================

-- 1) Private bucket with backend-enforced limits. The client always uploads a 256x256 square
--    re-encoded to WebP (JPEG where the browser has no WebP encoder) — utils/avatar.ts — which
--    is a few tens of KB; 256 KB leaves headroom while keeping abuse bounded. Re-running
--    re-asserts private + limits in case they were changed by hand.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('profile-avatars', 'profile-avatars', false, 262144, array['image/webp', 'image/jpeg'])
on conflict (id) do update
  set public             = false,
      file_size_limit    = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

-- 2) Owner-only object policies. Exactly ONE object per user, named '{auth.uid()}/avatar' —
--    an exact-name match (not a folder-prefix match), so nothing else can be stored here.
--    upsert (used by the client) needs select + insert + update.
drop policy if exists "Users read own profile avatar"   on storage.objects;
drop policy if exists "Users insert own profile avatar" on storage.objects;
drop policy if exists "Users update own profile avatar" on storage.objects;
drop policy if exists "Users delete own profile avatar" on storage.objects;

create policy "Users read own profile avatar" on storage.objects
  for select to authenticated
  using (bucket_id = 'profile-avatars' and name = auth.uid()::text || '/avatar');

create policy "Users insert own profile avatar" on storage.objects
  for insert to authenticated
  with check (bucket_id = 'profile-avatars' and name = auth.uid()::text || '/avatar');

create policy "Users update own profile avatar" on storage.objects
  for update to authenticated
  using (bucket_id = 'profile-avatars' and name = auth.uid()::text || '/avatar')
  with check (bucket_id = 'profile-avatars' and name = auth.uid()::text || '/avatar');

create policy "Users delete own profile avatar" on storage.objects
  for delete to authenticated
  using (bucket_id = 'profile-avatars' and name = auth.uid()::text || '/avatar');

-- ----------------------------------------------------------------------------
-- VERIFY on staging:
--   select id, public, file_size_limit, allowed_mime_types
--     from storage.buckets where id = 'profile-avatars';
--       -> profile-avatars | f | 262144 | {image/webp,image/jpeg}
--   select policyname, cmd from pg_policies
--    where schemaname = 'storage' and tablename = 'objects'
--      and policyname like '%profile avatar%';          -> 4 rows (SELECT/INSERT/UPDATE/DELETE)
-- As an authenticated end-user (app client):
--   * upload '<your-uid>/avatar' (webp, upsert)          -> ok, also when book-media is over quota
--   * upload '<your-uid>/other' or '<other-uid>/avatar'  -> denied (RLS)
--   * upload a PNG, or anything > 256 KB                 -> rejected by the bucket
--   * download '<other-uid>/avatar'                      -> denied
-- ----------------------------------------------------------------------------
