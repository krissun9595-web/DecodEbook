-- LOCAL TEST FIXTURE ONLY. Requires a disposable database and an explicit
-- session marker. Deliberately not a migration or externally callable API.
do $$ begin
  if current_setting('qa.book_sandbox',true) is distinct from 'offline' then
    raise exception 'Offline settlement fixture only';
  end if;
end $$;
create schema qa_books;
revoke all on schema qa_books from public,anon,authenticated,service_role;

create table qa_books.jobs (
  id uuid primary key, owner uuid not null, book text not null,
  edition text not null, coverage text not null, raw_digest text not null,
  analysis_cap int not null, index_cap int not null,
  expected int[] not null, state text not null, charged int, measured_index bigint,
  capped boolean not null default false,
  check(state in ('running','review','released','settled','analysis_only','legacy'))
);
create unique index one_job on qa_books.jobs(owner,edition) where state<>'released';
create unique index one_coverage on qa_books.jobs(owner,coverage) where state in ('running','review');
-- A receipt here stands for an acknowledged durable batch from the trusted
-- model path. User-writable caches never establish that a batch was delivered.
create table qa_books.parts (
  job uuid references qa_books.jobs(id), ordinal int not null,
  n int not null, tokens int not null, primary key(job,ordinal)
);
create table qa_books.legacy (
  owner uuid, raw_digest text, primary key(owner,raw_digest)
);
create function qa_books.begin_book(u uuid, op uuid, b text, edition_key text, covered_key text, raw_key text,
    a int, i int, pieces int[]) returns jsonb language plpgsql as $$
declare
  j qa_books.jobs%rowtype;
  reserve json;
  inherited boolean;
begin
  if u is null or op is null or nullif(b,'') is null or a is null or i is null or a not between 1 and 100000
    or i not between 1 and 100000 or coalesce(cardinality(pieces),0) not between 1 and 4096
    or exists (select 1 from unnest(pieces) p where p is null or p not between 1 and 96)
    or (select sum(p) from unnest(pieces) p)>4096
    or raw_key !~ '^[a-f0-9]{64}$' or edition_key !~ '^[a-f0-9]{64}$' or covered_key !~ '^[a-f0-9]{64}$'
    then raise exception 'Invalid trusted plan'; end if;
  perform pg_advisory_xact_lock(hashtextextended(u::text,42));
  select * into j from qa_books.jobs where owner=u and id=op for update;
  if found and (j.edition<>edition_key or j.coverage<>covered_key) then raise exception 'Changed request'; end if;
  if not found then
    select * into j from qa_books.jobs where owner=u and
      ((edition=edition_key and state<>'released') or (coverage=covered_key and state in ('running','review')))
      order by (edition=edition_key) desc limit 1 for update;
  end if;
  if found then
    return jsonb_build_object('state',j.state,'job',j.id,'dispatch',false,'charge',j.charged);
  end if;
  -- Only a pre-existing verified old book is eligible for migration.
  if exists(select 1 from qa_books.legacy l join public.user_books k on k.user_id=l.owner
      where l.owner=u and l.raw_digest=raw_key and k.is_text and k.id=b
      and encode(sha256(convert_to(k.content,'UTF8')),'hex')=raw_key) then
    insert into qa_books.jobs values (op,u,b,edition_key,covered_key,raw_key,0,0,pieces,'legacy',0,null,false);
    return jsonb_build_object('state','legacy','job',op,'dispatch',false,'charge',0);
  end if;
  select exists(select 1 from qa_books.jobs where owner=u and coverage=covered_key
      and state in ('settled','analysis_only','legacy')) into inherited;
  if inherited then i:=0; end if;
  reserve:=public.reserve_credits(u,op,a+i);
  if (reserve->>'ok')::boolean is not true then
    return jsonb_build_object('state','denied','dispatch',false);
  end if;
  insert into qa_books.jobs values (op,u,b,edition_key,covered_key,raw_key,a,i,pieces,'running',null,null,false);
  return jsonb_build_object('state','running','dispatch',true,'job',op,'held',a+i);
end $$;

create function qa_books.batch_done(u uuid,op uuid,position_no int,pieces int,used_tokens int)
returns boolean language plpgsql as $$
declare
  j qa_books.jobs%rowtype;
  r qa_books.parts%rowtype;
begin
  perform pg_advisory_xact_lock(hashtextextended(u::text,42));
  select * into j from qa_books.jobs where owner=u and id=op for update;
  if not found or j.state<>'running' or used_tokens is null or pieces is null or
     j.expected[position_no] is distinct from pieces or used_tokens not between pieces and pieces*8192
    then return false; end if;
  insert into qa_books.parts values(op,position_no,pieces,used_tokens) on conflict do nothing;
  select * into strict r from qa_books.parts where job=op and ordinal=position_no;
  if r.n<>pieces or r.tokens<>used_tokens then
    update qa_books.jobs set state='review' where id=op;
    return false;
  end if;
  return true;
end $$;

create function qa_books.finish_book(u uuid,op uuid,outcome text,analysis int)
returns jsonb language plpgsql as $$
declare
  j qa_books.jobs%rowtype;
  actual int;
  from_index int:=0;
  n int;
  measured bigint;
  owned_title text;
  complete boolean;
begin
  perform pg_advisory_xact_lock(hashtextextended(u::text,42));
  select * into j from qa_books.jobs where owner=u and id=op for update;
  if not found then return jsonb_build_object('state','unknown'); end if;
  if j.state not in ('running','review') then
    return jsonb_build_object('state',j.state,'charge',j.charged);
  end if;
  if not exists(select 1 from public.credit_reservations h where h.user_id=u and h.usage_id=op
      and h.credits=j.analysis_cap+j.index_cap and h.expires_at>clock_timestamp() for update) then
    perform public.billing_release_reservation(u,op);
    update qa_books.jobs set state='review',charged=0 where id=op;
    return jsonb_build_object('state','review','charge',0);
  end if;
  if outcome='failed' then
    perform public.billing_release_reservation(u,op);
    update qa_books.jobs set state='released',charged=0 where id=op;
    return jsonb_build_object('state','released','charge',0);
  end if;
  if outcome='unknown' or j.state='review' then
    update qa_books.jobs set state='review' where id=op;
    return jsonb_build_object('state','review');
  end if;
  if outcome is null or outcome not in ('complete','deadline') or analysis is null or analysis<1 then
    raise exception 'Invalid settlement'; end if;
  select k.title into owned_title from public.user_books k where k.id=j.book and k.user_id=u and k.is_text
    and jsonb_typeof(k.chapters)='array' and jsonb_array_length(k.chapters)>0
    and encode(sha256(convert_to(k.content,'UTF8')),'hex')=j.raw_digest for share;
  if not found then return jsonb_build_object('state','awaiting_book'); end if;
  select count(*),sum(tokens) into n,measured from qa_books.parts where job=op;
  complete:=n=cardinality(j.expected);
  if not complete and outcome<>'deadline' then return jsonb_build_object('state','awaiting_index'); end if;
  if complete and j.index_cap>0 then from_index:=ceil(measured*0.00006)::integer; end if;
  actual:=least(analysis,j.analysis_cap)+least(from_index,j.index_cap);
  insert into public.usage_logs(user_id,usage_id,action,model,session_id,book_title,credits_cost)
    values (u,op,'analyzeBookStructure','gemini-3.6-flash','Book#'||op,owned_title,actual);
  if not exists(select 1 from public.credit_usage_allocations where user_id=u and usage_id=op and cost=actual and uncovered=0)
    or exists(select 1 from public.credit_reservations where user_id=u and usage_id=op)
    then raise exception 'Allocation mismatch'; end if;
  update qa_books.jobs set state=case when complete then 'settled' else 'analysis_only' end,
    capped=(analysis>analysis_cap or from_index>index_cap),measured_index=measured,charged=actual
    where id=op returning * into j;
  return jsonb_build_object('state',j.state,'charge',actual,'capped',j.capped);
end $$;
