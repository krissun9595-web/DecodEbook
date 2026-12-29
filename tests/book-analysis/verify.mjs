// Only in-memory PGlite or the fresh, socket-only local PostgreSQL fixture.
// Requests, model results and books here are synthetic. No external clients.
import {randomUUID,createHash} from 'node:crypto';
import {realpathSync,readFileSync} from 'node:fs';
import {setTimeout as wait} from 'node:timers/promises';
import {PGlite} from '@electric-sql/pglite';
import pg from 'pg';
import assert from 'node:assert/strict';
import {fixture,migrations} from '../billing-schema.mjs';
import {verifyDelivery} from './delivery.mjs';
import {verifyTasks} from './tasks.mjs';

const file=p=>readFileSync(p,'utf8');
const hash=s=>createHash('sha256').update(s).digest('hex');
const inSocket=process.argv[2];
assert.ok(process.argv.length<=3);
const value=async(c,sql,p=[])=>Object.values((await c.query(sql,p)).rows[0])[0];
let first,second;
const exec=async sql=>inSocket?first.query(sql):first.exec(sql);
const make=(owner,extras={})=>{
  const source='An invented book '+randomUUID()+'\nA chapter about the lighthouse.';
  const v={owner,source,id:randomUUID(),book:randomUUID(),a:22,i:13,sizes:[96,96,96,96,96,96,96,82],...extras};
  v.raw=hash(v.source);
  v.edition=hash(v.source.replace(/\r\n?/g,'\n').normalize('NFC'));
  v.coverage=v.coverage??v.edition;
  return v;
};
async function account(balance=100){
  const u=randomUUID();
  await first.query('insert into auth.users(id) values ($1)',[u]);
  await first.query("insert into profiles(id,first_seen_at,free_carried_over) values ($1,now()-interval '3 months',true)",[u]);
  await first.query("insert into subscriptions(user_id,tier,status,stripe_subscription_id,current_period_start,current_period_end) values ($1,'plus','active',$2,now()-interval '1 day',now()+interval '29 days')",[u,'sub_'+u]);
  if(balance<1000)await first.query("insert into usage_logs(user_id,usage_id,action,credits_cost) values ($1,$2,'seed',$3)",[u,randomUUID(),1000-balance]);
  assert.equal(await available(u),balance);
  return u;
}
const available=u=>value(first,'select public.get_available_with_holds($1)',[u]);
const history=u=>value(first,"select count(*)::int from usage_logs where action='analyzeBookStructure' and user_id=$1",[u]);
const holds=u=>value(first,"select count(*)::int from credit_reservations where user_id=$1",[u]);
const begin=(j,c=first)=>value(c,'select qa_books.begin_book($1,$2,$3,$4,$5,$6,$7,$8,$9)',
  [j.owner,j.id,j.book,j.edition,j.coverage,j.raw,j.a,j.i,j.sizes]);
const batch=(j,n,t=26000,c=first)=>value(c,'select qa_books.batch_done($1,$2,$3,$4,$5)',[j.owner,j.id,n,j.sizes[n-1],t]);
const finish=(j,stage='complete',a=15,c=first)=>value(c,'select qa_books.finish_book($1,$2,$3,$4)',[j.owner,j.id,stage,a]);
const save=(j,s=j.source)=>first.query(`insert into user_books(id,user_id,title,content,chapters,upload_date)
  values($1,$2,'Fixture book',$3,'[{"id":1,"title":"One"}]',123)
  on conflict (id,user_id) do update set content=excluded.content`,[j.book,j.owner,s]);
const all=async j=>{
  for(let i=j.sizes.length;i>0;i--)assert.ok(await batch(j,i,i===1?33659:26000));
};
const expect=async(j,balance,entries,open=0)=>{
  assert.deepEqual([await available(j.owner),await history(j.owner),await holds(j.owner)],[balance,entries,open]);
};
async function race(lead,following){
  if (!inSocket) return [await lead(first),await following(first)];
  // Hold the first transaction open until the second independent connection
  // is actually waiting behind it, then commit and observe the replay.
  await first.query('begin');
  const result=await lead(first);
  const waiter=following(second);
  let blocked=false;
  try{
    for(let i=0;i<100;i++){
      blocked=await value(first,'select pg_backend_pid()=any(pg_blocking_pids($1))',[second.processID]);
      if(blocked)break;
      await wait(15);
    }
  }finally{await first.query('commit');}
  const replay=await waiter;
  assert.ok(blocked,'No real overlap');
  return [result,replay];
}
async function tests(){
  const u=await account(),other=await account();
  const job=make(u),mirror={...job,id:randomUUID(),book:randomUUID()};
  const [start,duplicate]=await race(c=>begin(job,c),c=>begin(mirror,c));
  assert.deepEqual(start,{state:'running',dispatch:true,job:job.id,held:35});
  assert.equal(duplicate.job,start.job);assert.equal(duplicate.dispatch,false);
  await expect(job,65,0,1);
  assert.equal((await begin(job)).dispatch,false);
  assert.equal((await begin(make(u,{a:66}))).state,'denied');
  assert.equal((await finish({...job,owner:other})).state,'unknown');
  assert.equal(await batch({...job,owner:other},1),false);
  assert.equal((await finish(job)).state,'awaiting_book');
  await save({...job,owner:other});
  assert.equal((await finish(job)).state,'awaiting_book');
  await save(job,'Wrong edition');
  assert.equal((await finish(job)).state,'awaiting_book');
  await save(job);await batch(job,2);
  assert.equal((await finish(job)).state,'awaiting_index');
  assert.equal(await batch(job,10),false);
  await all(job);
  assert.equal(await value(first,'select count(*)::int from qa_books.parts where job=$1',[job.id]),8);
  const [done,replay]=await race(c=>finish(job,'complete',15,c),c=>finish(job,'complete',15,c));
  assert.equal(done.charge,28);assert.equal(replay.charge,28);
  await expect(job,72,1);
  assert.equal((await finish(job,'failed',0)).charge,28);
  assert.equal((await begin(mirror)).dispatch,false);
  assert.equal((await begin({...mirror,id:randomUUID(),raw:hash(job.source.replace('\n','\r\n'))})).dispatch,false);
  const separate={...mirror,id:randomUUID(),owner:other};
  assert.equal((await begin(separate)).dispatch,true);
  assert.equal(await available(other),65);
  await finish(separate,'failed');
  await expect(separate,100,0);
  console.log('PASS duplicate starts, late replies, two finishes, 35 held, 28 settled once, 72 left');
  const due=make(await account());await begin(due);await save(due);await batch(due,1);
  assert.equal((await finish(due,'deadline')).charge,15);
  assert.equal(await batch(due,2),false);
  assert.equal((await finish(due)).charge,15);
  assert.equal((await begin({...due,id:randomUUID()})).dispatch,false);
  await expect(due,85,1);
  console.log('PASS partial delivery charges only analysis, no later debit');
  const failed=make(await account());await begin(failed);await batch(failed,1);
  assert.equal((await finish(failed,'failed')).charge,0);
  assert.equal((await finish(failed,'failed')).charge,0);
  await expect(failed,100,0);
  const retry={...failed,id:randomUUID()};
  assert.ok((await begin(retry)).dispatch);
  await finish(retry,'failed');
  await expect(failed,100,0);
  const insufficient=make(await account(34));
  assert.equal((await begin(insufficient)).dispatch,false);
  await expect(insufficient,34,0);
  console.log('PASS confirmed non-delivery, safe fresh attempt, insufficient balance');
  for(const conflicting of [false,true]){
    const j=make(await account());await begin(j);
    if(conflicting){await batch(j,1);assert.equal(await batch(j,1,31000),false);}
    else assert.equal((await finish(j,'unknown')).state,'review');
    assert.equal((await begin({...j,id:randomUUID()})).dispatch,false);
    await expect(j,65,0,1);
    await first.query("update credit_reservations set expires_at=now()-interval '1 second' where usage_id=$1",[j.id]);
    const late=await finish(j);assert.equal(late.state,'review');assert.equal(late.charge,0);
    await expect(j,100,0);
  }
  console.log('PASS ambiguous timeout and conflicting receipts block resubmission, expired holds released');
  const old=make(await account());await save(old);
  await first.query('insert into qa_books.legacy values ($1,$2)',[old.owner,old.raw]);
  assert.equal((await begin(old)).state,'legacy');
  assert.equal((await begin({...old,id:randomUUID()})).charge,0);
  await expect(old,100,0);
  const tail=make(u,{coverage:job.coverage});
  assert.equal((await begin(tail)).held,22);await save(tail);await all(tail);
  assert.equal((await finish(tail)).charge,15);await expect(tail,57,2);
  console.log('PASS verified legacy migration, out-of-coverage edits do not rebill the original index');
  const capped=make(await account(),{a:8,i:2});await begin(capped);await save(capped);await all(capped);
  assert.deepEqual(await finish(capped),{state:'settled',charge:10,capped:true});await expect(capped,90,1);
  const rollback=make(await account());await begin(rollback);await save(rollback);await all(rollback);
  await exec('begin');assert.equal((await finish(rollback)).charge,28);await exec('rollback');await expect(rollback,65,0,1);
  assert.equal((await finish(rollback)).charge,28);await expect(rollback,72,1);
  assert.equal(await value(first,'select count(*)::int from credit_usage_allocations where uncovered<>0'),0);
  assert.equal(await value(first,'select count(*)::int from credit_reservations'),0);
  console.log('PASS component ceilings, rollback recovery, committed allocation matches history');
}
try{
  if(inSocket){
    assert.match(inSocket,/^\/tmp\/dbk-testpg\.[a-zA-Z0-9]+\/data$/);
    assert.equal(realpathSync(inSocket),inSocket);
    const opts={host:inSocket,port:55472,user:'offline_qa',database:'postgres',ssl:false,connectionTimeoutMillis:4000};
    first=new pg.Client(opts);second=new pg.Client(opts);
    await first.connect();await second.connect();
    assert.equal(await value(first,'show listen_addresses'),'');
    assert.equal(await value(first,'show data_directory'),inSocket);
    assert.notEqual(first.processID,second.processID);
    assert.equal(await value(first,'select current_setting(\'qa.book_sandbox\',true)'),'offline');
    assert.equal(await value(first,"select to_regclass('public.usage_logs')"),null);
    await first.query('create role postgres');
    console.log('Local database',await value(first,'show server_version'),'two real backends');
  }else first=second=new PGlite();
  await exec(fixture);
  const pgVersion=Number(await value(first,'show server_version_num'));
  for(const f of [...migrations,'sql/052_book_search_cache.sql']){
    let source=file(f).replace('CREATE SCHEMA public;', 'CREATE SCHEMA IF NOT EXISTS public;');
    if(f==='schema.sql' && pgVersion<170000)source=source.replace('SET transaction_timeout = 0;', '');
    await exec(source);
    if(f==='schema.sql')await exec('reset search_path; set row_security=on; set check_function_bodies=true;');
  }
  await exec("set qa.book_sandbox='offline';set statement_timeout='30s';");
  const audit053=async stage=>(await first.query(file('sql/_audit/book_preparation_053_'+stage+'.sql'))).rows[0];
  const before=await audit053('before');
  for(const k of ['wallet_ready','usage_id_unique','version_2_default','wallet_columns','books_rls','book_columns',
      'owner_key','names_available']) assert.equal(before[k],true,k);
  assert.equal(Number(before.live_events),0);
  await exec(file('sql/053_book_preparation.sql'));
  const after=await audit053('after');
  assert.ok(after.private_tables&&after.worker_only);
  assert.equal(Number(after.cleanup_triggers),2);
  assert.equal(Number(after.active_wallet_triggers),1);
  for(const k of ['active_holds','books','analysis_rows'])assert.equal(after[k],before[k]);
  for(const k of ['running','stalled','review','settled','analysis_only','charge_issues','block_issues'])assert.equal(Number(after[k]),0);
  assert.equal((await audit053('before')).names_available,false);
  console.log('PASS 053 read-only pre/post audit and no book or wallet changes on install');
  await exec(file('tests/book-analysis/transactions.sql'));
  await tests();
  await exec(file('tests/book-analysis/index-storage.sql'));
  await verifyDelivery({db:first,value,make,account,hash,begin,save,expect});
  await verifyTasks({db:first,value,account,available,history,holds,race});
  const checked=await audit053('after');
  for(const k of ['active_holds','running','stalled','charge_issues','block_issues'])assert.equal(Number(checked[k]),0,k);
  assert.ok(Number(checked.review)>=4&&Number(checked.settled)>0&&Number(checked.analysis_only)>0);
  console.log('PASS 053 post-exercise audit, faults visible, zero unexpected charge or allocation issues');
  const report=async()=> (await first.query(file('sql/_audit/book_preparation_053_review.sql'))).rows;
  const cases=await report();
  const snapshots=async()=>value(first,`select jsonb_build_array(
    (select count(*) from usage_logs),(select sum(credits_cost) from usage_logs),
    (select count(*) from credit_usage_allocations),(select count(*) from credit_reservations),
    (select count(*) from user_books),(select count(*) from book_preparation_blocks))`);
  const original=await snapshots();
  const review=file('sql/_ops/staging_book_preparation_053_resolve.sql');
  async function denied(sql){
    await assert.rejects(exec(sql),/review evidence|state changed|reconciliation required/i);
    await exec('rollback');
  }
  await denied(review);
  for(const code of ['truncated','ambiguous','repair_ambiguous']){
    const row=cases.find(c=>c.review_code===code&&c.state!=='removed');
    assert.ok(row&&row.needs_review&&!row.reservation&&!row.temporary_source);
    const sql=review.replace('target uuid := null',"target uuid := '"+row.job+"'")
      .replace('expected text := null',"expected text := '"+code+"'")
      .replace('approved boolean := false','approved boolean := true');
    await denied(sql.replace("expected text := '"+code+"'","expected text := '"+(code==='ambiguous'?'truncated':'ambiguous')+"'"));
    await exec(sql);
    await denied(sql);
    assert.equal(await value(first,"select state from book_preparations where job=$1",[row.job]),
      code==='repair_ambiguous'?'analysis_only':'released');
  }
  await exec(file('sql/_ops/staging_book_preparation_053_cleanup.sql'));
  assert.deepEqual(await snapshots(),original);
  assert.equal(Number((await audit053('after')).charge_issues),0);
  console.log('PASS 053 operator review, empty, mismatched and replayed decisions rejected, book and wallet unchanged');
}finally{
  if(inSocket){await second?.end();await first?.end();}else await first?.close();
}
