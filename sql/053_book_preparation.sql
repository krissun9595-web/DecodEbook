-- Candidate for staging. No background jobs or automatic activation.
-- Only the authenticated Worker can use these RPCs with its service role.
-- No dependency on the optional 052 client cache. Never import client receipts.
begin;
set local lock_timeout='5s';
do $$
begin
  if to_regclass('public.billing_chat_requests') is null
    or to_regclass('public.credit_usage_allocations') is null
    or to_regprocedure('public.reserve_credits(uuid,uuid,integer)') is null
    or to_regprocedure('public.billing_release_reservation(uuid,uuid)') is null
    or to_regprocedure('public.get_user_credits(uuid)') is null
    or to_regprocedure('public.get_available_with_holds(uuid)') is null
    or not has_function_privilege('service_role','public.get_available_with_holds(uuid)','execute')
    or exists(select 1 from public.billing_events where livemode)
    or not exists(select 1 from pg_attrdef d join pg_attribute a on a.attrelid=d.adrelid and a.attnum=d.adnum
         where d.adrelid='public.usage_logs'::regclass and a.attname='wallet_version'
         and pg_get_expr(d.adbin,d.adrelid) in ('2','2::smallint'))
    or not exists(select 1 from pg_class where oid='public.user_books'::regclass and relrowsecurity)
    or (select count(*) from pg_trigger where tgrelid='public.usage_logs'::regclass and not tgisinternal
      and tgfoid='public.deplete_wallet_on_usage()'::regprocedure and tgenabled in ('O','A'))<>1
    then raise exception 'Book preparation prerequisites missing'; end if;
end $$;

-- After settlement keep only numeric proofs and owner-bound digests. Never
-- keep a second source copy, prompts, generated prose or model responses here.
create table public.book_preparations (
  job uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  usage_id uuid not null unique default gen_random_uuid(),
  restored_from uuid references public.book_preparations(job),
  book_id text not null default gen_random_uuid()::text,
  edition text not null check(edition ~ '^[a-f0-9]{64}$'),
  coverage text not null check(coverage ~ '^[a-f0-9]{64}$'),
  source_digest text not null check(source_digest ~ '^[a-f0-9]{64}$'),
  revision text not null check(revision ~ '^[a-f0-9]{64}$'),
  profile text not null check(profile='text-v2-768-s1'),
  extractor text not null check(extractor ~ '^[A-Za-z0-9._:-]{1,100}$'),
  fingerprint text not null check(fingerprint ~ '^[a-f0-9]{64}$'),
  expected int[] not null check(cardinality(expected) between 1 and 4096),
  analysis_cap int not null check(analysis_cap between 1 and 100000),
  index_cap int not null check(index_cap between 0 and 100000),
  index_budget int not null check(index_budget between 1 and 33554432),
  state text not null check(state in ('analyzing','indexing','ready','settled','analysis_only','released','review','removed')),
  completed int not null default 0 check(completed between 0 and cardinality(expected)),
  lease uuid, lease_until timestamptz,
  created_at timestamptz not null default clock_timestamp(), deadline timestamptz not null,
  finished_at timestamptz, charged int check(charged between 0 and analysis_cap+index_cap),
  analysis_credits int check(analysis_credits between 1 and analysis_cap),
  input_tokens int, output_tokens int, cached_tokens int, index_tokens int,
  needs_review boolean not null default false,
  review_code text check(review_code in ('truncated','ambiguous','repair_ambiguous','meter')),
  repaired_at timestamptz,
  reviewed_at timestamptz,
  unique(user_id,book_id), check((lease is null)=(lease_until is null))
);
create unique index book_preparations_edition on public.book_preparations(user_id,edition) where state not in ('released','removed');
create unique index book_preparations_running_coverage on public.book_preparations(user_id,coverage)
  where state in ('analyzing','indexing','ready','review');
create index book_preparations_expiry on public.book_preparations(deadline) where state in ('analyzing','indexing','ready');
create table public.book_preparation_inputs (
  job uuid primary key references public.book_preparations(job) on delete cascade,
  content text not null check(octet_length(content) between 1 and 20971520),
  kind text not null check(kind in ('epub','pdf','text')),
  extractor text not null check(extractor ~ '^[A-Za-z0-9._:-]{1,100}$'),
  structure jsonb
);
create table public.book_preparation_blocks (
  job uuid not null references public.book_preparations(job) on delete cascade,
  ordinal int not null check(ordinal between 1 and 4096),
  units int not null check(units between 1 and 96),
  tokens int not null check(tokens between units and 8192*units),
  checksum text not null check(checksum ~ '^[a-f0-9]{64}$'),
  payload bytea not null check(octet_length(payload)=units*3072),
  primary key(job,ordinal)
);
alter table public.book_preparations enable row level security;
alter table public.book_preparation_inputs enable row level security;
alter table public.book_preparation_blocks enable row level security;
revoke all on public.book_preparations,public.book_preparation_inputs,public.book_preparation_blocks
  from public,anon,authenticated,service_role;

-- Public status contains no dispatch capability, original book, or wallet key.
create function public.book_prepare_status(p_user uuid,p_job uuid)
returns jsonb language sql stable security definer set search_path=pg_catalog,pg_temp as $$
  select coalesce((select jsonb_build_object('job',j.job,'state',j.state,'bookId',j.book_id,
    'completed',j.completed,'total',cardinality(j.expected),'busy',j.lease is not null,
    'deadline',j.deadline,'charged',j.charged,'dispatch',false,
    'incomplete',j.state='review' and j.review_code='truncated',
    'structure',case when j.state in ('indexing','ready') then i.structure
      when j.state in ('settled','analysis_only') then
        (select jsonb_build_object('id',b.id,'title',b.title,'author',b.author,'chapters',b.chapters,'bookmarks',b.bookmarks)
         from public.user_books b where b.user_id=j.user_id and b.id=j.book_id and b.is_text
           and encode(sha256(convert_to(b.content,'UTF8')),'hex')=j.source_digest) end)
    from public.book_preparations j left join public.book_preparation_inputs i using(job)
    where j.user_id=p_user and j.job=p_job),jsonb_build_object('state','unknown','dispatch',false));
$$;

-- The caller derives every identifier and cap from the authenticated session
-- and the exact Worker-compiled edition. No client-generated usage IDs.
create function public.book_prepare_find(p_user uuid,p_edition text,p_coverage text,p_source text)
returns jsonb language plpgsql security definer set search_path=pg_catalog,pg_temp as $$
declare
  j public.book_preparations%rowtype;
  old_book text;
begin
  if p_user is null or coalesce(p_edition,'') !~ '^[a-f0-9]{64}$' or coalesce(p_coverage,'') !~ '^[a-f0-9]{64}$'
      or coalesce(p_source,'') !~ '^[a-f0-9]{64}$' then raise exception 'Missing book identity'; end if;
  select * into j from public.book_preparations where user_id=p_user and edition=p_edition and state not in ('released','removed');
  if found then
    if j.source_digest<>p_source then
      -- A normalized equivalent can reuse the paid entitlement without
      -- replacing a different format's page locations.
      return jsonb_build_object('state','equivalent','bookId',j.book_id,'dispatch',false);
    end if;
    return public.book_prepare_status(p_user,j.job);
  end if;
  if exists(select 1 from public.book_preparations where user_id=p_user and coverage=p_coverage
      and state in ('analyzing','indexing','ready','review')) then
    return jsonb_build_object('state','busy','dispatch',false);
  end if;
  -- A pre-existing book only prevents a charge. It never authorizes a new
  -- free provider dispatch or proves the validity of client-uploaded vectors.
  select b.id into old_book from public.user_books b where b.user_id=p_user and b.is_text
    and encode(sha256(convert_to(b.content,'UTF8')),'hex')=p_source limit 1;
  if found then return jsonb_build_object('state','existing','bookId',old_book,'dispatch',false); end if;
  return jsonb_build_object('state','new','dispatch',false,'available',public.get_available_with_holds(p_user),
    'tier',public.get_user_credits(p_user)->>'tier',
    'prepaid',exists(select 1 from public.book_preparations prev join public.usage_logs l
      on l.usage_id=prev.usage_id and l.user_id=prev.user_id and l.credits_cost=prev.charged
      where prev.user_id=p_user and prev.edition=p_edition and prev.state='removed'
        and prev.charged>0 and l.action='analyzeBookStructure'),
    'covered',exists(select 1 from public.book_preparations where user_id=p_user and coverage=p_coverage
      and state in ('settled','analysis_only','removed')));
end $$;

create function public.book_prepare_begin(p_user uuid,p_plan jsonb,p_content text)
returns jsonb language plpgsql security definer set search_path=pg_catalog,pg_temp as $$
declare
  j public.book_preparations%rowtype;
  probe jsonb;
  h json;
  raw_key text:=encode(sha256(convert_to(p_content,'UTF8')),'hex');
  pieces int[];
  units int;
  cap_a int:=(p_plan->>'analysisCap')::int;
  cap_i int:=(p_plan->>'indexCap')::int;
  budget int:=(p_plan->>'indexTokens')::int;
  ticket uuid:=gen_random_uuid();
  prior uuid;
  expires timestamptz;
begin
  if p_user is null or raw_key is distinct from p_plan->>'source' or coalesce(octet_length(p_content),0) not between 1 and 20971520
    or coalesce(cap_a,0) not between 1 and 100000 or coalesce(cap_i,-1)<0
    or jsonb_typeof(p_plan->'sizes') is distinct from 'array' then raise exception 'Invalid book plan'; end if;
  select array_agg(x::int order by n),sum(x::int) into pieces,units
    from jsonb_array_elements_text(p_plan->'sizes') with ordinality s(x,n);
  if coalesce(units,0) not between 1 and 4096 or exists(select 1 from unnest(pieces) x where x is null or x not between 1 and 96)
    or coalesce(budget,0) not between units and units*8192 then raise exception 'Invalid book sizing'; end if;
  perform pg_advisory_xact_lock(hashtextextended(p_user::text,42));
  probe:=public.book_prepare_find(p_user,p_plan->>'edition',p_plan->>'coverage',raw_key);
  if probe->>'state'<>'new' then return probe; end if;
  if (probe->>'covered')::boolean then cap_i:=0;
  elsif cap_i<>ceil(budget*0.00006)::int then raise exception 'Invalid index budget'; end if;
  if (probe->>'prepaid')::boolean then
    -- Re-importing a removed paid edition still consumes the platform
    -- allowance, but never creates a customer hold or a new usage record.
    select prev.job into strict prior from public.book_preparations prev join public.usage_logs l
      on l.usage_id=prev.usage_id and l.user_id=prev.user_id and l.credits_cost=prev.charged
      where prev.user_id=p_user and prev.edition=p_plan->>'edition' and prev.state='removed'
        and prev.charged>0 and l.action='analyzeBookStructure' limit 1;
    cap_i:=0;
    expires:=clock_timestamp()+interval '10 minutes';
  else
    if coalesce((p_plan->>'prepaid')::boolean,false) then raise exception 'Book proof changed'; end if;
    h:=public.reserve_credits(p_user,ticket,cap_a+cap_i);
    if (h->>'ok')::boolean is distinct from true then
      return jsonb_build_object('state','insufficient','tier',probe->>'tier','dispatch',false);
    end if;
    select expires_at into strict expires from public.credit_reservations
      where usage_id=ticket and user_id=p_user and credits=cap_a+cap_i for update;
  end if;
  if expires<=clock_timestamp()+interval '2 minutes' then raise exception 'Short book reservation'; end if;
  insert into public.book_preparations(user_id,usage_id,restored_from,edition,coverage,source_digest,revision,profile,extractor,
    fingerprint,expected,analysis_cap,index_cap,index_budget,state,lease,lease_until,deadline)
    values(p_user,ticket,prior,p_plan->>'edition',p_plan->>'coverage',raw_key,p_plan->>'revision',p_plan->>'profile',
      p_plan->>'extractor',p_plan->>'fingerprint',pieces,cap_a,cap_i,budget,'analyzing',gen_random_uuid(),
      clock_timestamp()+interval '115 seconds',expires-interval '30 seconds') returning * into j;
  insert into public.book_preparation_inputs(job,content,kind,extractor)
    values(j.job,p_content,p_plan->>'kind',p_plan->>'extractor');
  return public.book_prepare_status(p_user,j.job)||jsonb_build_object('lease',j.lease,'dispatch',true);
end $$;

-- End a known failed operation or quarantine an uncertain dispatch. Once a
-- hold has expired no old result may dispatch again or charge a new period.
create function public.book_prepare_stop(p_user uuid,p_job uuid,p_reason text,p_lease uuid)
returns jsonb language plpgsql security definer set search_path=pg_catalog,pg_temp as $$
declare
  j public.book_preparations%rowtype;
  unclear boolean;
begin
  perform pg_advisory_xact_lock(hashtextextended(p_user::text,42));
  select * into j from public.book_preparations where user_id=p_user and job=p_job for update;
  if found and j.state='analysis_only' and j.lease is not null then
    -- Already delivered. Never touch the original payment or existing blocks.
    if (p_reason='expired' and j.lease_until<=clock_timestamp())
       or (p_reason in ('unknown','failed') and j.lease=p_lease) then
      update public.book_preparations set lease=null,lease_until=null,
        needs_review=needs_review or p_reason<>'failed',
        review_code=case when p_reason='failed' then review_code else 'repair_ambiguous' end
        where job=p_job;
    end if;
    return public.book_prepare_status(p_user,p_job);
  end if;
  if not found or j.state not in ('analyzing','indexing','ready') then return public.book_prepare_status(p_user,p_job); end if;
  if p_reason='expired' then
    if clock_timestamp()<j.deadline and (j.lease is null or j.lease_until>clock_timestamp())
      and (j.restored_from is not null or exists(select 1 from public.credit_reservations where usage_id=j.usage_id and user_id=p_user
        and credits=j.analysis_cap+j.index_cap and expires_at>clock_timestamp())) then
      return public.book_prepare_status(p_user,p_job);
    end if;
    unclear:=j.lease is not null;
  elsif p_reason='cancel' and j.lease is null then unclear:=false;
  elsif p_reason in ('failed','unknown','truncated') and p_lease is not null and p_lease=j.lease then unclear:=p_reason<>'failed';
  else return public.book_prepare_status(p_user,p_job);
  end if;
  perform public.billing_release_reservation(p_user,j.usage_id);
  delete from public.book_preparation_inputs where job=j.job;
  delete from public.book_preparation_blocks where job=j.job;
  update public.book_preparations set state=case when unclear then 'review' else 'released' end,
    review_code=case when p_reason='truncated' then 'truncated' when unclear then 'ambiguous' end,
    finished_at=clock_timestamp(),needs_review=unclear,charged=0,lease=null,lease_until=null where job=j.job;
  return public.book_prepare_status(p_user,p_job);
end $$;

create function public.book_prepare_structure(p_user uuid,p_job uuid,p_lease uuid,p_result jsonb)
returns jsonb language plpgsql security definer set search_path=pg_catalog,pg_temp as $$
declare
  j public.book_preparations%rowtype;
  doc jsonb:=p_result->'structure';
  receipt jsonb:=p_result->'receipt';
  measured int:=(receipt->>'credits')::int;
  tokens_in int:=(receipt->>'input')::int;
  tokens_out int:=(receipt->>'output')::int;
  cached int:=(receipt->>'cached')::int;
begin
  perform pg_advisory_xact_lock(hashtextextended(p_user::text,42));
  select * into j from public.book_preparations where user_id=p_user and job=p_job for update;
  if not found or j.state<>'analyzing' or p_lease is distinct from j.lease or p_lease is null then
    return public.book_prepare_status(p_user,p_job);
  end if;
  if clock_timestamp()>=least(j.deadline,j.lease_until) then return public.book_prepare_stop(p_user,p_job,'expired',null); end if;
  if doc->>'id' is distinct from j.book_id or coalesce(length(doc->>'title'),0) not between 1 and 1024
    or jsonb_typeof(doc->'chapters') is distinct from 'array' or jsonb_array_length(doc->'chapters') not between 1 and 1500
    or coalesce(measured,0) not between 1 and j.analysis_cap or coalesce(tokens_in,0) not between 1 and 1048576
    or coalesce(tokens_out,0) not between 1 and 65536 or coalesce(cached,0) not between 0 and tokens_in
    then raise exception 'Invalid book receipt'; end if;
  update public.book_preparation_inputs set structure=doc where job=p_job;
  if not found then raise exception 'Missing book source'; end if;
  update public.book_preparations set state='indexing',analysis_credits=measured,input_tokens=tokens_in,
    review_code=case when (receipt->>'review')::boolean then 'meter' end,
    output_tokens=tokens_out,cached_tokens=cached,needs_review=coalesce((receipt->>'review')::boolean,false),
    lease=null,lease_until=null where job=p_job;
  return public.book_prepare_status(p_user,p_job);
end $$;

-- The next ordinal can be leased exactly once. Timeouts of an in-flight
-- provider operation go to review. Only acknowledged rows can be skipped.
create function public.book_prepare_claim(p_user uuid,p_job uuid,p_ordinal int,p_cached_revision text default null,
  p_repair boolean default false)
returns jsonb language plpgsql security definer set search_path=pg_catalog,pg_temp as $$
declare
  j public.book_preparations%rowtype;
  i public.book_preparation_inputs%rowtype;
begin
  perform pg_advisory_xact_lock(hashtextextended(p_user::text,42));
  select * into j from public.book_preparations where user_id=p_user and job=p_job for update;
  if found and p_repair is true and j.state='analysis_only' then
    if j.lease_until<=clock_timestamp() then return public.book_prepare_stop(p_user,p_job,'expired',null); end if;
    if j.lease is not null or j.needs_review or p_ordinal is distinct from j.completed+1
       or p_ordinal>cardinality(j.expected) or not exists (
         select 1 from public.book_preparations paid join public.usage_logs l
           on l.user_id=paid.user_id and l.usage_id=paid.usage_id and l.action='analyzeBookStructure'
             and l.credits_cost=paid.charged and paid.charged>0
         where paid.job=coalesce(j.restored_from,j.job) and paid.user_id=p_user and paid.edition=j.edition
       ) then return public.book_prepare_status(p_user,p_job); end if;
    select case when p_cached_revision is distinct from j.revision then content end into i.content
      from public.user_books where user_id=p_user and id=j.book_id and is_text
        and encode(sha256(convert_to(content,'UTF8')),'hex')=j.source_digest;
    if not found then return public.book_prepare_status(p_user,p_job); end if;
    update public.book_preparations set lease=gen_random_uuid(),lease_until=clock_timestamp()+interval '45 seconds'
      where job=p_job returning * into j;
    return jsonb_build_object('dispatch',true,'job',p_job,'state','analysis_only','lease',j.lease,'ordinal',p_ordinal,
      'content',i.content,'extractor',j.extractor,'source',j.source_digest,'revision',j.revision,'units',j.expected[p_ordinal]);
  end if;
  if p_repair is not false then return public.book_prepare_status(p_user,p_job); end if;
  if not found or j.state not in ('analyzing','indexing','ready') then return public.book_prepare_status(p_user,p_job); end if;
  if clock_timestamp()>=least(j.deadline,j.lease_until) or (j.restored_from is null and not exists(select 1 from public.credit_reservations
      where usage_id=j.usage_id and user_id=p_user and expires_at>clock_timestamp() and credits=j.analysis_cap+j.index_cap))
    then return public.book_prepare_stop(p_user,p_job,'expired',null); end if;
  if j.state<>'indexing' or p_ordinal is distinct from j.completed+1 or j.lease is not null
    or j.deadline<=clock_timestamp()+interval '45 seconds' then return public.book_prepare_status(p_user,p_job); end if;
  if p_cached_revision is distinct from j.revision then
    select * into strict i from public.book_preparation_inputs where job=p_job;
  end if;
  update public.book_preparations set lease=gen_random_uuid(),lease_until=clock_timestamp()+interval '45 seconds'
    where job=p_job returning * into j;
  -- Private Worker response. Never forward the input or lease in a client response.
  return jsonb_build_object('dispatch',true,'job',p_job,'state','indexing','lease',j.lease,'ordinal',p_ordinal,
    'content',i.content,'extractor',i.extractor,'source',j.source_digest,'revision',j.revision,'units',j.expected[p_ordinal]);
end $$;

create function public.book_prepare_store(p_user uuid,p_job uuid,p_lease uuid,p_part jsonb)
returns jsonb language plpgsql security definer set search_path=pg_catalog,pg_temp as $$
declare
  j public.book_preparations%rowtype;
  n int:=(p_part->>'ordinal')::int;
  used int:=(p_part->>'tokens')::int;
  payload bytea;
begin
  perform pg_advisory_xact_lock(hashtextextended(p_user::text,42));
  select * into j from public.book_preparations where user_id=p_user and job=p_job for update;
  if not found or j.state not in ('indexing','analysis_only') or j.lease is distinct from p_lease or p_lease is null then
    return public.book_prepare_status(p_user,p_job);
  end if;
  if clock_timestamp()>=j.lease_until or (j.state='indexing' and clock_timestamp()>=j.deadline)
    then return public.book_prepare_stop(p_user,p_job,'expired',null); end if;
  if n is distinct from j.completed+1 or p_part->>'revision' is distinct from j.revision
    or (p_part->>'count')::int is distinct from j.expected[n] or coalesce(used,0) not between j.expected[n] and j.expected[n]*8192
    or length(p_part->>'body') is distinct from j.expected[n]*4096 then raise exception 'Invalid book block'; end if;
  payload:=decode(p_part->>'body','base64');
  if octet_length(payload)<>j.expected[n]*3072 or encode(sha256(payload),'hex') is distinct from p_part->>'checksum'
    then raise exception 'Damaged book block'; end if;
  insert into public.book_preparation_blocks(job,ordinal,units,tokens,checksum,payload)
    values(p_job,n,j.expected[n],used,p_part->>'checksum',payload);
  if j.state='analysis_only' then
    -- No wallet write here. The previous settlement waived the entire index fee.
    if n=cardinality(j.expected) and (select count(*) from public.book_preparation_blocks b
       where b.job=p_job and b.units=j.expected[b.ordinal] and b.checksum=encode(sha256(b.payload),'hex'))<>n
       then raise exception 'Missing repair blocks'; end if;
    update public.book_preparations set completed=n,lease=null,lease_until=null,
      index_tokens=index_tokens+used,needs_review=index_tokens+used>index_budget,
      review_code=case when index_tokens+used>index_budget then 'meter' end,
      state=case when n=cardinality(expected) then 'settled' else 'analysis_only' end,
      repaired_at=case when n=cardinality(expected) then clock_timestamp() end where job=p_job;
    return public.book_prepare_status(p_user,p_job);
  end if;
  update public.book_preparations set completed=n,lease=null,lease_until=null,
    state=case when n=cardinality(j.expected) then 'ready' else 'indexing' end where job=p_job;
  return public.book_prepare_status(p_user,p_job);
end $$;

-- Publish the readable book, index and charge in one transaction. A recovered
-- client can safely retry the same commit after a lost response.
create function public.book_prepare_commit(p_user uuid,p_job uuid,p_display jsonb)
returns jsonb language plpgsql security definer set search_path=pg_catalog,pg_temp as $$
declare
  j public.book_preparations%rowtype;
  i public.book_preparation_inputs%rowtype;
  complete boolean;
  n int;
  used int;
  fee int:=0;
  actual int;
  b_title text;
  sections jsonb;
  fmt text;
begin
  perform pg_advisory_xact_lock(hashtextextended(p_user::text,42));
  select * into j from public.book_preparations where user_id=p_user and job=p_job for update;
  if not found or j.state not in ('ready','indexing') or j.lease is not null then
    return public.book_prepare_status(p_user,p_job); end if;
  if j.deadline<=clock_timestamp() or (j.restored_from is null and not exists(select 1 from public.credit_reservations where user_id=p_user
      and usage_id=j.usage_id and credits=j.analysis_cap+j.index_cap and expires_at>clock_timestamp() for update)) then
    return public.book_prepare_stop(p_user,p_job,'expired',null);
  end if;
  complete:=j.state='ready';
  if not complete and j.deadline>clock_timestamp()+interval '45 seconds' then
    return public.book_prepare_status(p_user,p_job); end if;
  select * into strict i from public.book_preparation_inputs where job=p_job;
  if j.analysis_credits is null or i.structure->>'id' is distinct from j.book_id
      or encode(sha256(convert_to(i.content,'UTF8')),'hex')<>j.source_digest then raise exception 'Missing verified source'; end if;
  -- The client may supply local chapter locations. It cannot supply usage,
  -- source text, book ownership, vector data or an analysis receipt.
  b_title:=coalesce(nullif(btrim(p_display->>'title'),''),i.structure->>'title');
  sections:=coalesce(p_display->'chapters',i.structure->'chapters');
  if length(b_title) not between 1 and 1024 or jsonb_typeof(sections) is distinct from 'array'
     or jsonb_array_length(sections) not between 1 and 5000 or octet_length(sections::text)>4194304
     or exists(select 1 from jsonb_array_elements(sections) x where jsonb_typeof(x->'title') is distinct from 'string'
       or coalesce(length(btrim(x->>'title')),0) not between 1 and 2048) then raise exception 'Invalid readable book'; end if;
  select count(*),coalesce(sum(b.tokens),0) into n,used from public.book_preparation_blocks b where job=p_job
    and ordinal<=cardinality(j.expected) and units=j.expected[ordinal] and checksum=encode(sha256(payload),'hex');
  if (complete and n<>cardinality(j.expected)) or n<>j.completed then raise exception 'Incomplete book blocks'; end if;
  if complete then fee:=least(j.index_cap,ceil(used*0.00006)::int);
  end if;
  fmt:='text/plain;sourceKind='||i.kind||case when i.kind='text' then '' else ';sourceExtractorVersion='||i.extractor end;
  insert into public.user_books(id,user_id,title,author,chapters,content,mime_type,is_text,upload_date,pdf_outline,pdf_figures)
    values(j.book_id,p_user,b_title,coalesce(i.structure->>'author','Unknown Author'),sections,i.content,fmt,true,
      floor(extract(epoch from clock_timestamp())*1000)::bigint,p_display->'outline',p_display->'figures');
  if j.restored_from is not null then
    actual:=0;
  else
    actual:=j.analysis_credits+fee;
    insert into public.usage_logs(user_id,usage_id,action,model,session_id,book_title,input_tokens,output_tokens,tokens_used,credits_cost)
      values(p_user,j.usage_id,'analyzeBookStructure','gemini-3.6-flash','Book#'||j.job,left(b_title,300),
        j.input_tokens,j.output_tokens,j.input_tokens+j.output_tokens,actual);
    if not exists(select 1 from public.credit_usage_allocations where user_id=p_user and usage_id=j.usage_id
         and cost=actual and uncovered=0) or exists(select 1 from public.credit_reservations where usage_id=j.usage_id)
         or not exists(select 1 from public.usage_logs where user_id=p_user and usage_id=j.usage_id and credits_cost=actual)
      then raise exception 'Unexpected book allocation'; end if;
  end if;
  update public.book_preparations set state=case when complete then 'settled' else 'analysis_only' end,
    needs_review=j.needs_review or used>j.index_budget,
    review_code=case when j.needs_review or used>j.index_budget then 'meter' end,
    charged=actual,index_tokens=used,finished_at=clock_timestamp() where job=p_job;
  delete from public.book_preparation_inputs where job=p_job;
  return public.book_prepare_status(p_user,p_job);
end $$;

-- No client-facing read policy. Re-check the owned source before manifest,
-- block and query access. Reading a single block hashes only that block.
create function public.book_prepare_open(p_user uuid,p_book text,p_source text,p_revision text,p_ordinal int)
returns jsonb language plpgsql stable security definer set search_path=pg_catalog,pg_temp as $$
declare
  j public.book_preparations%rowtype;
  value jsonb;
begin
  select q.* into j from public.book_preparations q join public.user_books b on b.user_id=q.user_id and b.id=q.book_id
    where q.user_id=p_user and q.book_id=p_book and b.is_text and q.state='settled'
      and q.source_digest=p_source and encode(sha256(convert_to(b.content,'UTF8')),'hex')=p_source
      and (p_revision is null or p_revision=q.revision);
  if not found then
    if p_revision is null and p_ordinal is null then
      select jsonb_build_object('state','repairable','job',q.job,'completed',q.completed,'total',cardinality(q.expected))
        into value from public.book_preparations q join public.user_books b on b.user_id=q.user_id and b.id=q.book_id
        where q.user_id=p_user and q.book_id=p_book and b.is_text and q.state='analysis_only' and not q.needs_review
          and q.source_digest=p_source and encode(sha256(convert_to(b.content,'UTF8')),'hex')=p_source;
      if found then return value; end if;
    end if;
    -- Fall back to normal legacy retrieval only for an existing owned source.
    -- A missing or damaged prepared index never starts full-book processing.
    if p_revision is null and p_ordinal is null and exists(select 1 from public.user_books b
      where b.user_id=p_user and b.id=p_book and b.is_text and encode(sha256(convert_to(b.content,'UTF8')),'hex')=p_source)
      and not exists(select 1 from public.book_preparations q where q.user_id=p_user and q.book_id=p_book and q.state<>'removed')
      then return jsonb_build_object('state','legacy'); end if;
    return jsonb_build_object('state','missing');
  end if;
  if p_ordinal is null then
    select jsonb_build_object('bookId',j.book_id,'source',j.source_digest,'revision',j.revision,'profile',j.profile,
      'parts',jsonb_agg(jsonb_build_object('ordinal',ordinal,'count',units,'checksum',checksum) order by ordinal))
    into value from public.book_preparation_blocks where job=j.job and units=j.expected[ordinal]
      having count(*)=cardinality(j.expected);
  elsif p_revision=j.revision then
    select jsonb_build_object('revision',j.revision,'profile',j.profile,'ordinal',ordinal,'count',units,
      'checksum',checksum,'body',translate(encode(payload,'base64'),E'\n\r',''))
    into value from public.book_preparation_blocks where job=j.job and ordinal=p_ordinal
      and units=j.expected[ordinal] and encode(sha256(payload),'hex')=checksum;
  end if;
  return coalesce(value,jsonb_build_object('state','missing'));
end $$;

create function public.book_prepare_detach() returns trigger
language plpgsql security definer set search_path=pg_catalog,pg_temp as $$
declare
  target uuid;
begin
  update public.book_preparations set state='removed',lease=null,lease_until=null where user_id=old.user_id and book_id=old.id
    and state in ('settled','analysis_only') returning job into target;
  if target is not null then delete from public.book_preparation_blocks where job=target; end if;
  return null;
end $$;
create trigger book_prepare_removed after delete on public.user_books for each row execute function public.book_prepare_detach();
create trigger book_prepare_edited after update of user_id,id,content,is_text on public.user_books for each row
  when (old.user_id is distinct from new.user_id or old.id is distinct from new.id or
    old.content is distinct from new.content or old.is_text is distinct from new.is_text)
  execute function public.book_prepare_detach();

-- Bounded cleanup on demand. No scheduled work is installed.
create function public.book_prepare_cleanup(p_user uuid)
returns int language plpgsql security definer set search_path=pg_catalog,pg_temp as $$
declare
  op uuid;
  expired record;
  n int:=0;
begin
  perform pg_advisory_xact_lock(hashtextextended(p_user::text,42));
  for op in select job from public.book_preparations where user_id=p_user and (
    (state in ('analyzing','indexing','ready') and (deadline<=clock_timestamp() or lease_until<=clock_timestamp()))
    or (state='analysis_only' and lease_until<=clock_timestamp())) order by deadline limit 16
  loop
    perform public.book_prepare_stop(p_user,op,'expired',null);
    n:=n+1;
  end loop;
  -- An abandoned upload must not depend on the same reader returning.
  -- A bounded sweep may also be invoked with NULL by an operator. Never
  -- wait for a different account's wallet while holding our own lock.
  for expired in select job,user_id from public.book_preparations where user_id is distinct from p_user and (
      (state in ('analyzing','indexing','ready') and (deadline<=clock_timestamp() or lease_until<=clock_timestamp()))
      or (state='analysis_only' and lease_until<=clock_timestamp())) order by deadline limit 8
  loop
    if pg_try_advisory_xact_lock(hashtextextended(expired.user_id::text,42)) then
      perform public.book_prepare_stop(expired.user_id,expired.job,'expired',null);
      if p_user is null then n:=n+1; end if;
    end if;
  end loop;
  return n;
end $$;

revoke all on function public.book_prepare_detach() from public,anon,authenticated,service_role;
do $$
declare f regprocedure;
begin
  foreach f in array array[
    'public.book_prepare_find(uuid,text,text,text)'::regprocedure,
    'public.book_prepare_status(uuid,uuid)'::regprocedure,
    'public.book_prepare_begin(uuid,jsonb,text)'::regprocedure,
    'public.book_prepare_stop(uuid,uuid,text,uuid)'::regprocedure,
    'public.book_prepare_structure(uuid,uuid,uuid,jsonb)'::regprocedure,
    'public.book_prepare_claim(uuid,uuid,integer,text,boolean)'::regprocedure,
    'public.book_prepare_store(uuid,uuid,uuid,jsonb)'::regprocedure,
    'public.book_prepare_commit(uuid,uuid,jsonb)'::regprocedure,
    'public.book_prepare_open(uuid,text,text,text,integer)'::regprocedure,
    'public.book_prepare_cleanup(uuid)'::regprocedure
  ] loop
    execute format('revoke all on function %s from public,anon,authenticated,service_role',f);
    execute format('grant execute on function %s to service_role',f);
  end loop;
end $$;
commit;
