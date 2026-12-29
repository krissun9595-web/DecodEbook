-- Production/Staging read-only check for migration 044 (profile avatars).
-- The billing production baseline does not inspect this bucket or its policies.
-- Expected: one private bucket row with a 262144-byte limit and WebP/JPEG types,
-- plus four owner-only policies for SELECT, INSERT, UPDATE, and DELETE.

select id, public, file_size_limit, allowed_mime_types
from storage.buckets
where id = 'profile-avatars';

select policyname, cmd, roles, qual, with_check
from pg_policies
where schemaname = 'storage'
  and tablename = 'objects'
  and policyname in (
    'Users read own profile avatar',
    'Users insert own profile avatar',
    'Users update own profile avatar',
    'Users delete own profile avatar'
  )
order by policyname;
