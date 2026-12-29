-- Optional, rebuildable account cache. No changes to wallet, receipts or book text.
-- Only enable BOOK_INDEX_SYNC on a Worker after the post-check succeeds.
begin;
set local lock_timeout = '5s';
do $$
begin
  if to_regclass('public.user_books') is null or not exists (
    select 1 from pg_class where oid='public.user_books'::regclass and relrowsecurity
  ) then raise exception 'The account library with RLS is required'; end if;
end $$;

-- One complete index per owned book. Replacing the payload is a single commit.
-- The profile identifies both the vector space and the precise passage format.
create table public.book_search_cache (
  book_id text not null,
  user_id uuid not null,
  profile text not null check (profile in ('text-v1-768-s1')),
  revision text not null check (revision ~ '^doc1:[0-9a-f]{64}$'),
  source_digest text not null check (source_digest ~ '^[0-9a-f]{64}$'),
  part_count integer not null check (part_count between 1 and 4096),
  payload bytea not null check (octet_length(payload) = part_count * 768 * 4),
  payload_digest text not null check (payload_digest ~ '^[0-9a-f]{64}$'),
  updated_at timestamptz not null default now(),
  primary key (user_id, book_id),
  foreign key (book_id, user_id) references public.user_books(id, user_id) on delete cascade
);
alter table public.book_search_cache enable row level security;
revoke all on public.book_search_cache from public, anon, authenticated, service_role;

create function public.invalidate_book_search_cache() returns trigger
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
begin
  delete from public.book_search_cache where user_id = old.user_id and book_id = old.id;
  return new;
end $$;
revoke all on function public.invalidate_book_search_cache() from public, anon, authenticated, service_role;
create trigger invalidate_book_search_cache after update of content, is_text, mime_type
on public.user_books for each row
when (old.content is distinct from new.content or old.is_text is distinct from new.is_text
      or old.mime_type is distinct from new.mime_type)
execute function public.invalidate_book_search_cache();

-- These RPCs are an untrusted, owner-only cache. Neither user-provided vectors
-- nor the existence of a cache are proof of a paid analysis or usage.
create function public.save_my_book_search_cache(
  p_owner uuid, p_book_id text, p_profile text, p_revision text, p_source_digest text,
  p_count integer, p_body text, p_checksum text
) returns boolean language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  owner_id uuid := auth.uid();
  bytes bytea;
  source_bytes integer;
begin
  if owner_id is null or owner_id is distinct from p_owner or
     p_book_id is null or length(p_book_id) not between 1 and 128 or
     p_profile is distinct from 'text-v1-768-s1' or p_revision is null or p_revision !~ '^doc1:[0-9a-f]{64}$' or
     p_count is null or p_count not between 1 and 4096 or p_body is null or
     octet_length(p_body) <> p_count * 4096 then return false; end if;

  -- Prevent a simultaneous source change or deletion publishing a stale cache.
  select octet_length(b.content) into source_bytes from public.user_books b
    where b.id=p_book_id and b.user_id=owner_id and b.is_text and b.content is not null
      and encode(sha256(convert_to(b.content,'UTF8')),'hex') = p_source_digest
    for share;
  if not found or source_bytes = 0 or p_count > 1 + source_bytes / 500 then return false; end if;
  bytes := decode(p_body,'base64');
  if octet_length(bytes) <> p_count * 3072 or
      encode(sha256(bytes),'hex') is distinct from p_checksum then return false; end if;
  insert into public.book_search_cache (book_id, user_id, profile, revision, source_digest,
    part_count, payload, payload_digest)
  values (p_book_id, owner_id, p_profile, p_revision, p_source_digest, p_count, bytes, p_checksum)
  on conflict (user_id, book_id) do update set
    profile=excluded.profile, revision=excluded.revision, source_digest=excluded.source_digest,
    part_count=excluded.part_count, payload=excluded.payload, payload_digest=excluded.payload_digest, updated_at=now()
  where book_search_cache.revision is distinct from excluded.revision
     or book_search_cache.profile is distinct from excluded.profile
     or book_search_cache.payload_digest is distinct from excluded.payload_digest;
  return true;
exception when invalid_parameter_value then
  return false;
end $$;

create function public.read_my_book_search_cache(
  p_owner uuid, p_book_id text, p_profile text, p_revision text, p_source_digest text
) returns jsonb language plpgsql stable security definer set search_path = pg_catalog, pg_temp as $$
declare
  owner_id uuid := auth.uid();
  packet jsonb;
begin
  -- Only a verified, owned source can return a clean miss. Wrong owner,
  -- stale version and unsaved book all stop the caller before a rebuild.
  if owner_id is null or owner_id is distinct from p_owner or
     p_profile is distinct from 'text-v1-768-s1' or p_revision is null or p_revision !~ '^doc1:[0-9a-f]{64}$' or
     not exists (select 1 from public.user_books b
       where b.user_id=owner_id and b.id=p_book_id and b.is_text and b.content<>''
         and encode(sha256(convert_to(b.content,'UTF8')),'hex')=p_source_digest)
    then raise exception 'Source unavailable' using errcode='42501'; end if;
  select jsonb_build_object(
    'profile', c.profile, 'revision', c.revision, 'count', c.part_count,
    'body', translate(encode(c.payload,'base64'), E'\n\r',''), 'checksum', c.payload_digest)
  into packet from public.book_search_cache c
  where c.user_id=owner_id and c.book_id=p_book_id and c.revision=p_revision
    and c.profile=p_profile and c.source_digest=p_source_digest;
  return packet;
end;
$$;

revoke all on function public.save_my_book_search_cache(uuid,text,text,text,text,integer,text,text)
  from public, anon, authenticated, service_role;
revoke all on function public.read_my_book_search_cache(uuid,text,text,text,text)
  from public, anon, authenticated, service_role;
grant execute on function public.save_my_book_search_cache(uuid,text,text,text,text,integer,text,text)
  to authenticated;
grant execute on function public.read_my_book_search_cache(uuid,text,text,text,text)
  to authenticated;
commit;
