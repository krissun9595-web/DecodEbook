-- LOCAL TEST FIXTURE ONLY. The temporary server is the sole caller.
do $$ begin
  if current_setting('qa.book_sandbox',true) is distinct from 'offline' then
    raise exception 'Offline delivery fixture only';
  end if;
end $$;
create table qa_books.manifests(
  job uuid primary key references qa_books.jobs(id) on delete cascade,
  revision text not null check(revision ~ '^[a-f0-9]{64}$'),
  profile text not null check(profile='text-v2-768-s1')
);
create table qa_books.blocks(
  job uuid references qa_books.manifests(job) on delete cascade,
  ordinal int not null check(ordinal between 1 and 4096),
  payload bytea not null check(octet_length(payload) between 3072 and 294912),
  checksum text not null check(checksum ~ '^[a-f0-9]{64}$'),
  primary key(job,ordinal)
);
-- Test receipt and vector persistence in the same statement.
create function qa_books.store_block(u uuid,op uuid,rev text,position_no int,pieces int,
    used_tokens int,bytes bytea,expected_hash text) returns boolean language plpgsql as $$
declare
  prev text;
begin
  perform pg_advisory_xact_lock(hashtextextended(u::text,42));
  if not exists (select 1 from qa_books.manifests m join qa_books.jobs j on m.job=j.id
      where j.id=op and j.owner=u and j.state='running' and m.revision=rev) or
     bytes is null or octet_length(bytes) is distinct from pieces*3072 or
     encode(sha256(bytes),'hex') is distinct from expected_hash then return false; end if;
  if not qa_books.batch_done(u,op,position_no,pieces,used_tokens) then return false; end if;
  insert into qa_books.blocks values(op,position_no,bytes,expected_hash) on conflict do nothing;
  select checksum into strict prev from qa_books.blocks where job=op and ordinal=position_no;
  if prev<>expected_hash then
    update qa_books.jobs set state='review' where id=op;
    return false;
  end if;
  return true;
end $$;

-- Never infer delivery from a token count or a matching number of rows alone.
create function qa_books.complete_index(op uuid) returns boolean language sql stable as $$
  select exists(
    select 1 from qa_books.jobs j join qa_books.manifests m on m.job=j.id
      where j.id=op and j.state in ('running','settled') and
      not exists(
        select 1 from generate_subscripts(j.expected,1) as s(i)
        left join qa_books.parts p on p.job=j.id and p.ordinal=s.i
        left join qa_books.blocks b on b.job=j.id and b.ordinal=s.i
        where p.n is distinct from j.expected[s.i] or b.checksum is null
          or octet_length(b.payload) is distinct from 3072*j.expected[s.i]
          or b.checksum is distinct from encode(sha256(b.payload),'hex')
      ) and cardinality(j.expected)=(select count(*) from qa_books.blocks where job=j.id)
  );
$$;

create function qa_books.commit_index(u uuid,op uuid,analysis int)
returns jsonb language plpgsql as $$
begin
  perform pg_advisory_xact_lock(hashtextextended(u::text,42));
  if not exists(select 1 from qa_books.jobs where id=op and owner=u) then
    return jsonb_build_object('state','unknown');
  end if;
  if not qa_books.complete_index(op) then return jsonb_build_object('state','awaiting_index'); end if;
  return qa_books.finish_book(u,op,'complete',analysis);
end $$;

-- Re-check the authenticated user's current readable copy on every request.
create function qa_books.open_index(u uuid,b text,raw_key text,rev text default null,position_no int default null)
returns jsonb language plpgsql stable as $$
declare
  result jsonb;
  item record;
begin
  select j.id,m.revision,m.profile into item
  from qa_books.jobs j join qa_books.manifests m on m.job=j.id
  join public.user_books k on k.user_id=j.owner and k.id=j.book
  where j.owner=u and j.book=b and j.state='settled' and k.is_text
    and j.raw_digest=raw_key and encode(sha256(convert_to(k.content,'UTF8')),'hex')=raw_key
    and (rev is null or rev=m.revision);
  if not found then return null; end if;
  if not qa_books.complete_index(item.id) then raise exception 'Incomplete index'; end if;
  if position_no is null then
    select jsonb_build_object('source',raw_key,'bookId',b,'revision',item.revision,'profile',item.profile,
      'parts',jsonb_agg(jsonb_build_object('ordinal',p.ordinal,'count',p.n,'checksum',v.checksum) order by p.ordinal))
    into result from qa_books.parts p join qa_books.blocks v using(job,ordinal) where p.job=item.id;
  else
    if rev is null then return null; end if;
    select jsonb_build_object('revision',item.revision,'profile',item.profile,'ordinal',p.ordinal,
      'count',p.n,'checksum',v.checksum,'body',translate(encode(v.payload,'base64'),E'\n\r',''))
    into result from qa_books.parts p join qa_books.blocks v using(job,ordinal)
    where p.job=item.id and p.ordinal=position_no;
  end if;
  return result;
end $$;

create function qa_books.detach_book() returns trigger language plpgsql as $$
begin
  delete from qa_books.manifests m using qa_books.jobs j
    where m.job=j.id and j.owner=old.user_id and j.book=old.id;
  return null;
end $$;
create trigger drop_changed_index after update of content,is_text on public.user_books
for each row when(old.content is distinct from new.content or old.is_text is distinct from new.is_text)
execute function qa_books.detach_book();
create trigger drop_deleted_index after delete on public.user_books
for each row execute function qa_books.detach_book();
create function qa_books.discard_blocks() returns trigger language plpgsql as $$
begin
  delete from qa_books.manifests where job=new.id;
  return null;
end $$;
create trigger discard_unavailable after update of state on qa_books.jobs
for each row when(new.state in ('released','analysis_only')) execute function qa_books.discard_blocks();
revoke all on all tables in schema qa_books from public,anon,authenticated,service_role;
revoke all on all functions in schema qa_books from public,anon,authenticated,service_role;
