// Local-only rehearsal. An in-memory database, or concurrent.mjs's isolated
// Unix socket. Neither reads a connection URL or executes a remote migration.
import {PGlite} from '@electric-sql/pglite';
import pg from 'pg';
import {readFileSync,realpathSync} from 'node:fs';
import {randomUUID} from 'node:crypto';
import assert from 'node:assert/strict';
import {fixture,migrations} from '../billing-schema.mjs';

const read=path=>readFileSync(new URL('../../'+path,import.meta.url),'utf8');
const before=read('sql/_audit/book_preparation_053_production_before.sql');
const install=read('sql/_rollout/053_book_preparation_production.sql');
const after=read('sql/_audit/book_preparation_053_production_after.sql');
const staging=read('sql/053_book_preparation.sql');
const m51=read('sql/051_chat_credit_protection.sql');
const socket=process.argv[2];
assert.ok(process.argv.length<=3);
const manual=randomUUID(),other=randomUUID(),sample=randomUUID();
const sensitive=[manual,other,sample,'private title','fixture_event','only for the offline test','cus_fixture'];
let db,cases=0;
const exec=sql=>socket?db.query(sql):db.exec(sql);
const row=async(sql,args=[])=> (await db.query(sql,args)).rows[0];
const value=async(...args)=>Object.values(await row(...args))[0];
const snapshot=async()=>row(`select
  (select jsonb_agg(to_jsonb(e) order by event_id) from public.billing_events e) events,
  (select jsonb_agg(to_jsonb(b) order by user_id,id) from public.user_books b) books,
  (select jsonb_agg(to_jsonb(b) order by user_id) from public.bonus_credits b) bonus,
  (select jsonb_agg(to_jsonb(s) order by user_id) from public.subscriptions s) subscriptions,
  (select jsonb_agg(to_jsonb(l) order by id) from public.usage_logs l) logs,
  (select count(*)::int from public.credit_usage_allocations) allocations,
  public.get_available_with_holds($1) available`,[manual]);
async function audit(when,want) {
  await exec('begin read only');
  try{
    const {rows}=await db.query(when==='before'?before:after);
    assert.equal(rows.length,1);
    const result=rows[0];
    for(const secret of sensitive)assert.equal(JSON.stringify(result).includes(secret),false);
    assert.equal(result.stage,when+'_053_production');
    assert.equal(result.assessment,want,JSON.stringify(result));
    cases++;
    return result;
  }finally{await exec('rollback');}
}
async function denied(sql,reason) {
  try {await assert.rejects(exec(sql),reason);}
  finally {await exec('rollback');}
  cases++;
}
async function anomaly(when,patch,undo,want,verify) {
  await exec(patch);
  try{
    verify(await audit(when,want));
    if(when==='before')await denied(install,new RegExp('053 preflight: '+want));
  }finally{await exec(undo);}
}

try{
  if(socket){
    assert.match(socket,/^\/tmp\/dbk-testpg\.[a-zA-Z0-9]+\/data$/);
    assert.equal(realpathSync(socket),socket);
    db=new pg.Client({host:socket,port:55472,user:'offline_qa',database:'postgres',ssl:false,connectionTimeoutMillis:4000});
    await db.connect();
    assert.equal(await value('show listen_addresses'),'');
    assert.equal(await value('show data_directory'),socket);
    assert.equal(await value("select current_setting('qa.book_sandbox',true)"),'offline');
    assert.equal(await value("select to_regclass('public.usage_logs')"),null);
    await exec('create role postgres');
  }else db=new PGlite();
  await exec(fixture);
  const pgVersion=Number(await value('show server_version_num'));
  for(const f of migrations) {
    if(f.includes('/051_'))break;
    if(f.includes('/047b_')){
      await db.query('insert into auth.users(id) values($1),($2)',[manual,other]);
      await db.query("insert into profiles(id,first_seen_at,free_carried_over) values($1,now()-interval '8 months',true),($2,now(),false)",[manual,other]);
      await db.query("insert into subscriptions(user_id,stripe_customer_id,tier,status,current_period_start) values($1,'cus_fixture','plus','active',now()-interval '7 months')",[manual]);
      await db.query("insert into usage_logs(action,user_id,usage_id,credits_cost) select 'fixture',$1,gen_random_uuid(),case when i<=116 then 1 else 0 end from generate_series(1,328) i",[manual]);
      await db.query('insert into bonus_credits(user_id,balance) values($1,9940)',[other]);
      await db.query("insert into user_books(id,user_id,title,content,is_text,upload_date) values($1,$2,'private title','only for the offline test',true,1)",[sample,manual]);
    }
    let source=read(f).replace('CREATE SCHEMA public;', 'CREATE SCHEMA IF NOT EXISTS public;');
    if(f==='schema.sql'&&pgVersion<170000)source=source.replace('SET transaction_timeout = 0;','');
    await exec(source);
    if (f==='schema.sql')await exec('reset search_path; set row_security=on; set check_function_bodies=true;');
  }
  await denied(install,/Verify Production 051/);
  const base=await snapshot();
  assert.equal(Number(base.available),884);
  await exec(m51);
  assert.deepEqual(await snapshot(),base);
  const empty=await audit('before','ready_for_review');
  assert.equal(Number(empty.live_events),0);
  assert.ok(empty.known_plus_preserved && empty.prerequisites.names_available);
  assert.equal(Number(empty.legacy_rows),328);
  assert.equal(Number(empty.bonus_balance),9940);
  assert.equal(Number(empty.books),1);
  assert.deepEqual(empty.manual_plus,{allowance:1000,basis_used:116,expected_basis:116,new_allowance_used:0});
  const event=(live,state)=>"insert into billing_events(account_scope,livemode,event_id,event_type,object_id,state) values ('direct',"+live+",'fixture_event','synthetic','fixture','"+state+"')";
  const remove="delete from billing_events where event_id='fixture_event'";
  await anomaly('before',event(false,'processed'),remove,'stop',a=>assert.equal(a.blocks['05 test_in_production'],1));
  await anomaly('before',event(true,'retry'),remove,'review',a=>assert.equal(a.reviews['12 expired_or_retrying_events'],1));
  await anomaly('before','update subscriptions set basis_used=117','update subscriptions set basis_used=116',
    'review',a=>assert.equal(a.known_plus_preserved,false));
  await anomaly('before','alter table user_books disable row level security','alter table user_books enable row level security',
    'stop',a=>assert.equal(a.prerequisites.books_rls,false));
  await anomaly('before','alter table user_books rename pdf_figures to old_figures',
    'alter table user_books rename old_figures to pdf_figures','stop',a=>assert.equal(a.prerequisites.book_columns,false));
  await anomaly('before','create table book_preparation_inputs (job uuid)','drop table book_preparation_inputs',
    'stop',a=>assert.equal(a.prerequisites.names_available,false));
  await anomaly('before','create table ai_cost_receipts (id uuid)','drop table ai_cost_receipts',
    'stop',a=>assert.equal(a.no_trial_054,false));
  await anomaly('before','revoke execute on function billing_chat_status(uuid,uuid,boolean) from service_role',
    'grant execute on function billing_chat_status(uuid,uuid,boolean) to service_role','stop',
    a=>assert.deepEqual(a.routine_drift,['billing_chat_status']));
  const hold=randomUUID();
  assert.equal((await value('select public.reserve_credits($1,$2,17)',[manual,hold])).ok,true);
  assert.equal(Number((await audit('before','in_flight')).active_holds),1);
  await denied(install,/053 preflight: in_flight/);
  assert.equal(Number(await value('select public.get_available_with_holds($1)',[manual])),867);
  await db.query('select public.billing_release_reservation($1,$2)',[manual,hold]);
  // The deliberate basis update in the negative case touched updated_at.
  // Compare every column, including that timestamp, across the migration itself.
  const restored=await snapshot();
  assert.deepEqual(restored,{...base,subscriptions:[{...base.subscriptions[0],updated_at:restored.subscriptions[0].updated_at}]});
  // A malformed grant in the migration must abort the entire transaction.
  const corrupted=install.replace('do $post$', 'grant select(content) on book_preparation_inputs to anon;\ndo $post$');
  await denied(corrupted,/self-check failed/);
  assert.equal(await value("select to_regclass('public.book_preparations')"),null);
  assert.deepEqual(await snapshot(),restored);
  console.log('PASS 053 candidate rejects mixed modes, active work, unexpected basis, permission drift and partial installs');
  // A zero-event instance and one with an existing processed Live event are
  // valid. Test an empty install inside a rollback, then the committed case.
  assert.match(install,/commit;\s*$/);
  await exec(install.replace(/commit;\s*$/,'rollback;'));
  assert.equal(await value("select to_regclass('public.book_preparations')"),null);
  await exec(event(true,'processed'));
  const preserved=await snapshot();
  await denied(staging,/prerequisites missing/);
  assert.deepEqual(await snapshot(),preserved);
  assert.equal(Number((await audit('before','ready_for_review')).live_events),1);
  await exec(install);
  assert.deepEqual(await snapshot(),preserved);
  const saved=await audit('after','ready_for_review');
  assert.ok(saved.books_private && saved.cleanup_ready && saved.book_indexes);
  assert.deepEqual(saved.book_routine_drift,[]);
  assert.equal(Number(saved.outcomes.charge_issues)+Number(saved.outcomes.block_issues),0);
  await denied(install,/053 preflight: stop/);
  assert.equal(Number(saved.live_events),1);
  assert.equal(saved.history['23 processed_events'],1);
  for(const k of ['legacy_rows','metered_rows','known_plus_preserved','manual_plus','bonus_balance','pack_balance','books','analysis_rows'])
    assert.deepEqual(saved[k],empty[k],k);
  await anomaly('after','grant select(content) on book_preparation_inputs to authenticated',
    'revoke select(content) on book_preparation_inputs from authenticated','stop',a=>assert.equal(a.books_private,false));
  await anomaly('after','alter table book_preparation_blocks disable row level security',
    'alter table book_preparation_blocks enable row level security','stop',a=>assert.equal(a.books_private,false));
  await anomaly('after','grant execute on function book_prepare_cleanup(uuid) to anon',
    'revoke execute on function book_prepare_cleanup(uuid) from anon','stop',
    a=>assert.deepEqual(a.book_routine_drift,['book_prepare_cleanup']));
  await anomaly('after','alter function book_prepare_find(uuid,text,text,text) set search_path=public',
    'alter function book_prepare_find(uuid,text,text,text) set search_path=pg_catalog,pg_temp','stop',
    a=>assert.deepEqual(a.book_routine_drift,['book_prepare_find']));
  await anomaly('after','alter table user_books disable trigger book_prepare_removed',
    'alter table user_books enable trigger book_prepare_removed','stop',a=>assert.equal(a.cleanup_ready,false));
  await anomaly('after','alter index book_preparations_running_coverage rename to hidden_index',
    'alter index hidden_index rename to book_preparations_running_coverage','stop',a=>assert.equal(a.book_indexes,false));
  const legacy=await value("select book_prepare_open($1,$2,encode(sha256(convert_to(content,'UTF8')),'hex'),null,null) from user_books where id=$2",
    [manual,sample]);
  assert.deepEqual(legacy,{state:'legacy'});
  assert.deepEqual(await snapshot(),preserved);
  await db.query("insert into usage_logs(action,user_id,usage_id,credits_cost) values('fixture',$1,gen_random_uuid(),17)",[manual]);
  const active=await audit('after','ready_for_review');
  assert.equal(active.manual_plus.basis_used,116);
  assert.equal(active.manual_plus.new_allowance_used,17);
  assert.equal(Number(await value('select public.get_available_with_holds($1)',[manual])),867);
  console.log('PASS 053 Production candidate, empty and processed Live history, preserved manual account, old book and real allocation logic, checks',cases);
}finally{
  if(socket)await db?.end();
  else await db?.close();
}
