// Offline only. Produce paste-ready SQL for a separately approved release.
// 051 and 053 remain the sources of truth. No DB client, URLs or credentials.
import {readFileSync,writeFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';

const write=process.argv[2]==='--write';
assert.ok(process.argv.length===2 || (process.argv.length===3 && write));
const path=name=>new URL('../sql/'+name,import.meta.url);
const read=name=>readFileSync(path(name),'utf8').replaceAll('\r','').trimEnd();
const source=read('053_book_preparation.sql');
const selectFrom=(name,marker)=>{
  const sql=read('_audit/'+name+'.sql');
  const i=sql.indexOf(marker);
  assert.ok(i!==-1 && sql.endsWith(';'),name);
  return sql.slice(i,-1);
};
const billing=selectFrom('billing_051_production_after','with target as (');
const before=selectFrom('book_preparation_053_before',"select 'before_053'");
const after=selectFrom('book_preparation_053_after','with tables as (');
assert.match(billing,/select true as expect_live/);
assert.match(billing,/select 'after_051' as stage/);
assert.match(before,/as live_events/);
const start=source.indexOf('-- After settlement');
assert.ok(start>0 && start===source.lastIndexOf('-- After settlement') && source.endsWith('commit;'));
const ddl=source.slice(start,-'commit;'.length).trimEnd();
// The staged and Production packages must install exactly the same objects.
assert.equal(ddl.includes('livemode'),false);
assert.equal(ddl.includes('begin;'),false);
const signatures=[...ddl.matchAll(/'public\.(book_prepare_\w+\([^']*\))'::regprocedure/g)].map(m=>m[1]);
signatures.push('book_prepare_detach()');
const digests=signatures.map(signature=>{
  const name=signature.split('(')[0];
  const i=ddl.indexOf('create function public.'+name+'(');
  const a=ddl.indexOf(' as $$',i);
  const b=ddl.indexOf('$$;',a+6);
  assert.ok(i>=0 && a>i && b>a);
  const digest=createHash('sha256').update(ddl.slice(a+6,b)).digest('hex');
  return "    ('"+signature+"','"+digest+"')";
});
assert.equal(new Set(signatures).size,11);
assert.equal(ddl.match(/create function public\.book_prepare_/g).length,11);

// These extra checks also catch column-only grants, wrong overloads and a
// trigger that is present but no longer bound to the intended table or event.
const installation=`expected_book(signature,body_digest) as (
  values
${digests.join(',\n')}
), book_installation as (
  select
    (select count(*)=3 and bool_and(c.relkind='r' and c.relrowsecurity and not exists (
      select 1 from unnest(array['anon','authenticated','service_role']) r
      where has_table_privilege(r,c.oid,'select,insert,update,delete,truncate,references,trigger')
        or has_any_column_privilege(r,c.oid,'select,insert,update,references')))
     from pg_class c where c.relnamespace='public'::regnamespace
      and c.relname in ('book_preparations','book_preparation_inputs','book_preparation_blocks')) as books_private,
    (select coalesce(jsonb_agg(split_part(e.signature,'(',1) order by signature)
      filter(where f.oid is null or f.prosecdef is not true
        or f.proconfig is distinct from array['search_path=pg_catalog, pg_temp']
        or encode(sha256(convert_to(replace(f.prosrc,chr(13),''),'UTF8')),'hex') is distinct from e.body_digest
        or has_function_privilege('anon',f.oid,'execute') or has_function_privilege('authenticated',f.oid,'execute')
        or has_function_privilege('service_role',f.oid,'execute') is distinct from (e.signature<>'book_prepare_detach()')),
      '[]'::jsonb) from expected_book e left join pg_proc f on f.oid=to_regprocedure('public.'||e.signature)) as book_routine_drift,
    (select count(*)=3 and bool_and(indisvalid and indisready and indpred is not null
        and indisunique=(indexrelid<>to_regclass('public.book_preparations_expiry')))
      from pg_index where indrelid='public.book_preparations'::regclass
        and indexrelid in (to_regclass('public.book_preparations_edition'),
          to_regclass('public.book_preparations_running_coverage'),to_regclass('public.book_preparations_expiry'))) as book_indexes,
    (select count(*)=2 and bool_and(tgenabled in ('O','A') and not tgisinternal and
      ((tgname='book_prepare_removed' and tgtype=9 and tgqual is null)
        or (tgname='book_prepare_edited' and tgtype=17 and tgqual is not null
          and (select array_agg(attname::text order by attname) from pg_attribute
             where attrelid=tgrelid and attnum=any(tgattr))=array['content','id','is_text','user_id'])))
     from pg_trigger where tgrelid='public.user_books'::regclass
       and tgfoid='public.book_prepare_detach()'::regprocedure) as cleanup_ready,
    (select count(*) from public.book_preparations) as book_jobs,
    (select count(*) from public.book_preparation_inputs) as temporary_inputs,
    (select count(*) from public.book_preparation_blocks) as index_blocks
)`;
const installed="i.books_private and i.book_routine_drift='[]'::jsonb and i.book_indexes and i.cleanup_ready";
const boundary=`-- Generated by scripts/book-053-production.mjs from the reviewed 051 and 053 sources.
-- Production only, after 051. Confirm the project independently. Zero events cannot identify it.
-- Staging 052 is not required. 054 remains a separate Staging trial.`;
const audit=post=>`${boundary}
-- Read-only. Single aggregate row. Never rerun migrations on an error, review, or pending state.
with billing as (
${billing}
), prerequisites053 as (
${before}
), deployment as (
  select to_regclass('public.ai_cost_receipts') is null
     and to_regprocedure('public.billing_record_ai_cost(uuid,jsonb)') is null as no_trial_054,
    (select count(*) from public.billing_events where livemode is not true) as nonlive_events,
    (select count(*) from public.payment_reversals where livemode is not true) as nonlive_reversals
)${post?`, ${installation}, outcomes as (
${after}
)`:''}
select '${post?'after':'before'}_053_production' as stage,
  case
    when b.assessment='stop' or (d.no_trial_054 and d.nonlive_events=0 and d.nonlive_reversals=0
      and p.wallet_ready and p.usage_id_unique and p.version_2_default and p.wallet_columns
      and p.books_rls and p.book_columns and p.owner_key and p.active_wallet_triggers=1
      and ${post?`${installed}
      and o.private_tables and o.worker_only and o.cleanup_triggers=2 and o.active_wallet_triggers=1
      and o.charge_issues=0 and o.block_issues=0`:'p.names_available'}) is not true then 'stop'
    when b.assessment='review'${post?' or o.review+o.stalled+o.expired_repairs>0':''} then 'review'
    when b.assessment='in_flight'${post?' or o.running+o.repairing>0':''} then 'in_flight'
    when b.assessment='ready_for_review' then 'ready_for_review'
    else 'stop'
  end as assessment,
  b.assessment as billing_051,b.blocks,b.reviews,b.history,b.routine_drift,
  b.known_plus_preserved,b.manual_plus,b.active_wallet_triggers,b.active_holds,b.allocation_issues,
  b.legacy_rows,b.metered_rows,b.bonus_balance,b.pack_balance,
  p.books,p.analysis_rows,p.live_events,d.*,
  (to_jsonb(p)-array['stage','active_holds','active_wallet_triggers','books','analysis_rows','live_events'${post?",'names_available'":""}]) as prerequisites,
  ${post?`i.*,to_jsonb(o)-array['books','analysis_rows','active_wallet_triggers','active_holds'] as outcomes,`:''}
  to_jsonb(b)-array['stage','assessment','blocks','reviews','history','routine_drift','known_plus_preserved',
    'manual_plus','active_wallet_triggers','active_holds','allocation_issues','legacy_rows','metered_rows',
    'bonus_balance','pack_balance'] as billing_detail
from billing b cross join prerequisites053 p cross join deployment d${post?' cross join book_installation i cross join outcomes o':''};`;
const pre=audit(false);
const post=audit(true);
const installer=`${boundary}
-- WRITE. Only during an approved maintenance window after the matching read-only check.
-- Never change the guards to skip reviews. No user backfill, grant to clients or new scheduler.
begin;
set local lock_timeout='5s';
do $pre$
declare gate text;
begin
  if to_regclass('public.billing_chat_requests') is null or to_regclass('public.billing_usage_adjustments') is null
    then raise exception 'Verify Production 051 before 053'; end if;
  select result.assessment into strict gate from (
${pre.slice(pre.indexOf('with billing as ('),-1)}
  ) as result;
  if gate is distinct from 'ready_for_review' then
    raise exception 'Production 053 preflight: %. Stop and inspect the read-only report.',gate;
  end if;
end $pre$;

${ddl}

-- Fail the entire transaction if objects, grants or the verified routines drift.
do $post$
declare verified boolean;
begin
  with ${installation}
  select ${installed} and i.book_jobs+i.temporary_inputs+i.index_blocks=0
    into strict verified from book_installation i;
  if verified is not true then raise exception 'Production 053 self-check failed'; end if;
end $post$;
commit;`;
for(const [name,sql] of [
  ['_audit/book_preparation_053_production_before.sql',pre],
  ['_rollout/053_book_preparation_production.sql',installer],
  ['_audit/book_preparation_053_production_after.sql',post],
]) {
  if(write)writeFileSync(path(name),sql+'\n');
  assert.ok(read(name)===sql,'Review source changes and regenerate the SQL package: '+name);
}
console.log('PASS Production 053 offline package, 051 checks, 3 SQL files, 11 verified functions');
