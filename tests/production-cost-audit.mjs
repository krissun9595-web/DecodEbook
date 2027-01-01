// Offline 056 acceptance tests. Local PostgreSQL, real 051/053 and Worker code.
// All identifiers, prompts, returned text and media are synthetic.
import assert from 'node:assert/strict';
import { createHash, randomUUID as uuid } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { build } from 'esbuild';
import { PGlite } from '@electric-sql/pglite';
import { fixture, migrations } from './billing-schema.mjs';
import { localWorker } from './fixtures/cost-audit-worker.mjs';
import { compareCoverage } from '../scripts/cost-audit-056-coverage.mjs';
import { reconcileCoreVideo } from '../scripts/reconcile-core-video.mjs';

const read=f=>readFileSync(new URL('../'+f,import.meta.url),'utf8');
const before=read('sql/_audit/production_cost_056_before.sql');
const after=read('sql/_audit/production_cost_056_after.sql');
const install=read('sql/_rollout/056_cost_audit_production.sql');
const daily=read('sql/_audit/production_cost_056_daily.sql');
const sampleQuery=read('sql/_audit/production_cost_056_sample.sql');
const sampleDetail=read('sql/_audit/production_cost_056_sample_detail.sql');
const operations=read('sql/_audit/production_cost_056_operations.sql');
const cfg={...JSON.parse(read('wrangler.production.json')).vars,AI_COST_AUDIT_RELEASE:'off'};
const owner=uuid(), other=uuid(), outsider=uuid();
const core='gemini-3.6-flash', ultra='gemini-3.1-pro-preview', index='models/gemini-embedding-2';
const sample='private synthetic 056 text', hash=x=>createHash('sha256').update(x).digest('hex');
const active={...cfg,AI_COST_AUDIT_RELEASE:'056'};
const bundle=await build({stdin:{resolveDir:process.cwd(),
  contents:'export * from "./worker/productionCostAudit"; export {createBookProvider} from "./worker/bookAnalysisProvider"; export {default as worker,RetrievalBudget} from "./worker/index"; export {createPreparedBookClient} from "./services/preparedBookClient";'},
  bundle:true,platform:'node',format:'esm',write:false});
const {productionCostObserver:observer,auditEnabled,costWindow,worker,RetrievalBudget,createPreparedBookClient,createBookProvider}=await import('data:text/javascript;base64,'+
  Buffer.from(bundle.outputFiles[0].contents).toString('base64'));
const db=new PGlite();
const scopeFor=(user,opens=Date.now()-60000)=>({owner:user,opens,closes:opens+7*86400000});
active[costWindow]=scopeFor(owner);
const query=async(sql,params=[])=> (await db.query(sql,params)).rows;
const one=async(...args)=>(await query(...args))[0];
const value=async(...args)=>Object.values(await one(...args))[0];
const exec=sql=>db.exec(sql);
let checks=0;
async function test(name,check) {
  await check();
  console.log('PASS',++checks,name);
}
async function readOnly(sql) {
  await exec('begin read only');
  try { return await query(sql); } finally { await exec('rollback'); }
}
async function asRole(role,fn) {
  await exec('set role '+role);
  try { return await fn(); } finally { await exec('reset role'); }
}
const savedInfo=console.info, savedFetch=globalThis.fetch;
const metrics=[];
// Operator-only replay of historical clocks and intentionally mixed identities.
const rpc=(user,rows)=>value('select cost_audit_056.store($1,$2::jsonb)',[user,JSON.stringify(rows)]);
const guarded=(user,rows)=>value('select public.billing_record_cost_audit_056($1,$2::jsonb)',[user,JSON.stringify(rows)]);
const receiptCount=()=>value('select count(*) from cost_audit_056.receipts');
const tasks=[];
const ctx={waitUntil:p=>tasks.push(p)};
const drain=async()=>{while(tasks.length) await Promise.all(tasks.splice(0));};
const write=async(user,rows)=>asRole('service_role',()=>guarded(user,rows));
const capture=[];
const snap=async(user,rows)=>{capture.push(...rows);return true;};
const usage=(input,output,thought,cached)=>({usageMetadata:{promptTokenCount:input,candidatesTokenCount:output,
  thoughtsTokenCount:thought,cachedContentTokenCount:cached,totalTokenCount:input+output+(thought??0)},
  candidates:[{content:{parts:[{text:sample,thought:true},{text:sample}]}}]});
const tag={source:'sdk',action:'translate',model:ultra,reference:uuid(),purpose:'page',
  textHold:{limit:100,mediumFull:true,fixed:false},thinkingLevel:'MEDIUM',session:'Translation#'+uuid()};
const output={outcome:'output',data:usage(475,362,1186)};
async function bootstrap(){
  await exec(fixture);
  for (const f of migrations) {
    // The production 053 gate requires the known legacy Plus wallet.
    if (f.includes('/047b_')) {
      await query('insert into auth.users(id) values ($1)',[outsider]);
      await query('insert into profiles(id,first_seen_at,free_carried_over) values ($1,now(),true)',[outsider]);
      await query("insert into subscriptions(user_id,stripe_customer_id,tier,status,current_period_start) values ($1,'synthetic','plus','active',now()-interval '1 day')",[outsider]);
      await query("insert into usage_logs(action,user_id,usage_id,credits_cost) values ('fixture',$1,gen_random_uuid(),116)",[outsider]);
    }
    await exec(read(f).replace('CREATE SCHEMA public;', 'CREATE SCHEMA IF NOT EXISTS public;'));
    if (f==='schema.sql') await exec('reset search_path; set row_security=on; set check_function_bodies=true;');
  }
  assert.equal((await readOnly(before))[0].compatible,false);
  await exec(read('sql/_rollout/053_book_preparation_production.sql'));
  for (const id of [owner,other]) {
    await query('insert into auth.users(id) values ($1)',[id]);
    await query('insert into profiles(id,first_seen_at,free_carried_over) values ($1,now(),false)',[id]);
  }
}
async function schemaChecks(){
  await test('preflight and postflight are read-only and embedded verbatim in the single transaction',async()=>{
    assert.ok(install.includes(before.trim().slice(0,-1)));
    assert.ok(install.includes(after.trim().slice(0,-1)));
    const [p]=await readOnly(before);
    assert.equal(p.compatible,true,JSON.stringify(p));
    assert.equal(p.live_events,0);
    for (const table of ['book_search_cache','ai_cost_receipts','ai_retrieval_events']) {
      await exec('create table public.'+table+'(id int)');
      assert.equal((await readOnly(before))[0].compatible,false);
      await assert.rejects(exec(install),/prerequisites/);
      await exec('rollback');
      assert.equal(await value("select to_regnamespace('cost_audit_056')"),null);
      await exec('drop table public.'+table);
    }
    await exec(install);
    const [q]=await readOnly(after);
    assert.equal(q.ready,true,JSON.stringify(q));
    for (const k of ['usage_rows','allocations','active_holds','active_wallet_triggers']) assert.equal(q[k],p[k]);
    assert.equal(q.receipts,0);
    assert.equal((await readOnly(before))[0].names_available,false);
    for(const sql of [daily,operations]) assert.equal((await readOnly(sql))[0].result,'waiting');
    await assert.rejects(exec(install),/prerequisites/);
    await exec('rollback');
  });
  await test('only the service RPC can submit proofs, no client or service can read/update the private table',async()=>{
    for (const role of ['anon','authenticated','service_role']) {
      await asRole(role,async()=>{
        if(role!=='service_role') {
          await assert.rejects(guarded(owner,[]),/permission denied/);
          await assert.rejects(value('select public.billing_cost_window_056()'),/permission denied/);
        }
        await assert.rejects(rpc(owner,[]),/permission denied/);
        await assert.rejects(exec('delete from cost_audit_056.pilot'),/permission denied/);
        await assert.rejects(value('select cost_audit_056.expire()'),/permission denied/);
        await assert.rejects(receiptCount(),/permission denied/);
        await assert.rejects(exec('delete from cost_audit_056.receipts'),/permission denied/);
      });
    }
  });
  await test('independent release and exact authenticated account, fail closed on mixed settings',async()=>{
    assert.equal(auditEnabled(active,owner),true);
    for(const env of [cfg,{...active,ENVIRONMENT:'staging'},{...active,AI_COST_RECEIPTS:'054'},
      {...active,AI_RETRIEVAL_LINKS:'055'},{...active,AI_DELIVERY_RELEASE:'off'},
      {...active,AI_COST_AUDIT_RELEASE:'off'},{...active,[costWindow]:scopeFor(owner+',*')},{...active,[costWindow]:scopeFor(owner,Date.now()+10000)},
      {...active,[costWindow]:scopeFor(owner,Date.now()-7*86400000)},{...active,[costWindow]:undefined}])
      assert.equal(observer(env,owner,ctx,snap),undefined);
    assert.equal(observer(active,outsider,ctx,snap),undefined);
    assert.equal(observer(active,owner,undefined,snap),undefined);
    assert.doesNotMatch(read('wrangler.production.json')+read('wrangler.jsonc'),/AI_COST_AUDIT_USERS/);
    assert.doesNotMatch(read('wrangler.jsonc'),/AI_COST_AUDIT_RELEASE/);
  });
  await test('a real measured proof is idempotent, strictly typed, atomic and cannot carry content',async()=>{
    const observe=observer(active,owner,ctx,snap);
    const finish=observe(tag);
    finish(output); finish(output);
    await drain();
    assert.equal(capture.length,1);
    const [proof]=capture;
    assert.equal(proof.measured_credits,6);
    assert.equal(proof.cap_credits,100);
    assert.equal(proof.estimate,'partial');
    assert.equal(proof.cached_tokens,null);
    assert.equal(proof.thought_tokens,1186);
    assert.equal(proof.supplier_nano,475*2000+(362+1186)*12000);
    assert.ok(!JSON.stringify(proof).includes(sample));
    assert.ok(!('tariff_version' in proof || 'baseline' in proof));
    assert.equal(await write(owner,[proof]),false);
    await query("insert into cost_audit_056.pilot(user_id,opens_at,closes_at) values ($1,now()-interval '1 hour',now()+interval '167 hours')",[owner]);
    assert.equal(await write(owner,[proof]),true);
    assert.equal(await write(owner,[proof]),true);
    assert.equal(await write(other,[proof]),false);
    await assert.rejects(write(owner,[{...proof,elapsed_ms:2001}]));
    for(const patch of [{user_id:other},{error:sample},{session_hint:sample},{reference_id:'secret'},
      {output_tokens:'335'},{started_at:'now'},{input_tokens:-1},{input_tokens:null},{output_tokens:null},{cached_tokens:[sample]},
      {model:sample},{reported_model:sample},{supplier_version:sample},{action:sample},
      {outcome:sample},{purpose:sample},{supplier_nano:null},{thought_tokens:{}},{group_key:sample}]) {
      await assert.rejects(write(owner,[{...proof,attempt_id:uuid()},{...proof,attempt_id:uuid(),...patch}]),JSON.stringify(patch));
    }
    assert.equal(await receiptCount(),1);
    assert.equal(await value('select count(*) from usage_logs where wallet_version=2'),0);
    assert.equal((await readOnly(operations))[0].result,'review');
    await exec('delete from cost_audit_056.receipts');
  });
}
async function pilotChecks(){
  const start=read('sql/_ops/production_cost_056_start.sql');
  const stop=read('sql/_ops/production_cost_056_stop.sql');
  const status=read('sql/_audit/production_cost_056_status.sql');
  const replacement='REPLACE_WITH_VERIFIED_PRODUCTION_EMAIL';
  const activate=start.replace(replacement,' QA-PILOT@example.invalid ');
  const email='qa-pilot@example.invalid';
  const reject=async(sql,why)=>{await assert.rejects(exec(sql),why);await exec('rollback');};
  const statusRow=async()=> (await readOnly(status))[0];
  const newProof=(started_at=new Date().toISOString())=>({...capture[0],attempt_id:uuid(),started_at});
  await exec('delete from cost_audit_056.pilot');
  await test('no activation with an empty selection, unknown, unverified or ambiguous owner or without cleanup',async()=>{
    assert.equal((await readOnly(sampleQuery))[0].book_chat_check,'inactive');
    assert.equal((await readOnly(sampleDetail))[0].scope,'inactive');
    await reject(start,/Enter exactly one/);
    await reject(activate,/Expected exactly one/);
    await query('update auth.users set email=$1 where id=$2',[email,owner]);
    await reject(activate,/Expected exactly one/);
    await query('update auth.users set email=$1,email_confirmed_at=now() where id in ($2,$3)',[email,owner,other]);
    await reject(activate,/Expected exactly one/);
    await query('update auth.users set email=null where id=$1',[other]);
    await reject(activate,/Cron unavailable/);
    assert.deepEqual(await value('select public.billing_cost_window_056()'),{});
  });
  // Only the scheduler interface is simulated. Execute the operator transaction
  // and the real cleanup function under the same roles and private schema.
  await exec(`create schema cron;
    create table cron.job(jobid bigint default 1,jobname name primary key,schedule text,command text,
      database text default current_database(),username text default current_user,active boolean default true);
    create table cron.job_run_details(jobid bigint,command text,database text,username text,
      start_time timestamptz,end_time timestamptz,status text);
    create function cron.schedule(text,text,text) returns bigint language plpgsql as $c$
      begin insert into cron.job(jobname,schedule,command) values($1,$2,$3); return 1; end $c$;
    insert into cron.job(jobname,schedule,command) values ('decodebook-cost-audit-056-expire','* * * * *','select 0');`);
  await test('an existing unrelated or disabled cleanup job is never overwritten',async()=>{
    await reject(activate,/Cleanup job/);
    assert.equal(await value('select command from cron.job'),'select 0');
    await exec('delete from cron.job');
  });
  await test('activation selects one confirmed account for 168 hours and never returns its identity',async()=>{
    const answer=(await exec(activate)).flatMap(v=>v.rows)[0];
    assert.equal(answer.active,true);
    assert.equal(answer.selected_accounts,1);
    assert.equal(answer.cleanup_scheduled,true);
    assert.equal(answer.receipts,0);
    assert.equal((await statusRow()).status,'waiting');
    assert.equal((await readOnly(sampleQuery))[0].book_chat_check,'waiting');
    assert.equal((await readOnly(sampleDetail))[0].scope,'waiting');
    assert.ok(!JSON.stringify([answer,await statusRow()]).match(new RegExp(owner+'|qa-pilot','i')));
    const w=await value('select public.billing_cost_window_056()');
    assert.equal(w.owner,owner);
    assert.equal(w.closes-w.opens,168*3600000);
    await reject(activate,/already started/);
    assert.equal(await write(other,[newProof()]),false);
    assert.equal(await write(owner,[newProof(),newProof(new Date(w.opens-1).toISOString())]),false);
    assert.equal(await write(owner,[newProof(new Date(w.closes).toISOString())]),false);
    assert.equal(await receiptCount(),0);
    assert.equal(await write(owner,[newProof()]),true);
    assert.equal((await statusRow()).status,'collecting');
    assert.equal((await statusRow()).cleanup_status,'awaiting_first_run');
    await exec("insert into cron.job_run_details select jobid,command,database,username,now(),now(),'failed' from cron.job");
    assert.equal((await statusRow()).status,'review');
    assert.equal((await statusRow()).cleanup_status,'failed');
    await exec("update cron.job_run_details set status='succeeded'");
    assert.equal((await statusRow()).cleanup_status,'succeeded');
    assert.equal((await statusRow()).status,'collecting');
    await exec('update cron.job set active=false');
    assert.equal((await statusRow()).status,'review');
    await exec('update cron.job set active=true');
  });
  await test('stop is immediate even for a worker with a cached scope, expiry leaves billing unchanged',async()=>{
    const pre=await value('select count(*) from usage_logs');
    for(let i=0;i<2;i++) {
      const answer=(await exec(stop)).flatMap(v=>v.rows)[0];
      assert.equal(answer.active,false);
      assert.equal(answer.retained_receipts,1);
    }
    assert.equal((await statusRow()).status,'inactive');
    assert.equal(await write(owner,[newProof()]),false);
    await reject(activate,/already started/);
    await exec("update cost_audit_056.receipts set started_at=now()-interval '698 hours'");
    assert.equal((await statusRow()).status,'review');
    assert.equal(await value('select cost_audit_056.expire()'),1);
    assert.equal(await receiptCount(),0);
    await exec("update cost_audit_056.pilot set opens_at=now()-interval '700 hours',closes_at=now()-interval '532 hours'");
    await exec('select cost_audit_056.expire()');
    assert.equal(await value('select count(*) from cost_audit_056.pilot'),0);
    assert.equal(await value('select count(*) from usage_logs'),pre);
  });
  await test('a closed window and deletion of the selected account cannot leave active collection',async()=>{
    await exec(activate);
    await exec("update cost_audit_056.pilot set opens_at=now()-interval '169 hours',closes_at=now()-interval '1 hour'");
    assert.deepEqual(await value('select public.billing_cost_window_056()'),{});
    assert.equal(await write(owner,[newProof()]),false);
    await exec('select cost_audit_056.expire()');
    assert.equal(await value('select user_id from cost_audit_056.pilot'),null);
    await exec('delete from cost_audit_056.pilot');
    const temporary=uuid();
    await query("insert into auth.users(id,email,email_confirmed_at) values ($1,'ephemeral@example.invalid',now())",[temporary]);
    await exec(start.replace(replacement,'ephemeral@example.invalid'));
    assert.equal(await write(temporary,[newProof()]),true);
    await query('delete from auth.users where id=$1',[temporary]);
    assert.equal(await value('select user_id from cost_audit_056.pilot'),null);
    assert.equal(await receiptCount(),0);
    await exec("delete from cost_audit_056.pilot");
    await exec(activate);
  });
}
async function main(){
  await bootstrap();
  console.info=r=>metrics.push(r);
  globalThis.fetch=()=>{throw Error('Unexpected network request');};
  await schemaChecks();
  await pilotChecks();
  await controls();
  await exceptionChecks();
  await routeChecks();
  await mediaChecks();
  await videoChecks();
  await settlementChecks();
  await bookRoutes();
  await lifecycleChecks();
  await walletChecks();
  await metadataChecks();
  await coverageChecks();
  if(process.argv.includes('--browser')) await browserChecks();
  console.log('TOTAL',checks,'isolated production cost checks passed.');
}
// A transaction per scenario. Only synthetic user data is visible to these tests.
async function isolated(label,run) {
  await test(label,async()=>{
    const time=Date.now;
    const saved=globalThis.fetch;
    metrics.length=0;
    capture.length=0;
    await exec('begin');
    try {
      await run();
      await drain();
    } finally {
      Date.now=time;globalThis.fetch=saved;
      await exec('rollback');
      capture.length=0;
      metrics.length=0;
    }
  });
}
function instrument(user=owner,route,hint,writer=rpc){
  const req=new Request('https://test.invalid/',{method:'POST',headers:hint?{'X-Db-Retrieval':hint}:{}});
  return observer({...active,[costWindow]:scopeFor(user)},user,ctx,writer,req,route);
}
async function result(kind,sql=operations){
  await drain();
  const rows=await query(sql);
  for (const secret of [owner,other,sample,'unwanted_secret']) assert(!JSON.stringify(rows).includes(secret));
  const matches=rows.filter(r=>r.kind===kind);
  assert.equal(matches.length,1,JSON.stringify(rows));
  return matches[0];
}
const amount=(row,...keys)=>keys.map(k=>row[k]===null?null:Number(row[k]));
const funds=(r,credits)=>assert.deepEqual(amount(r,'charged','allocated','monthly_or_free','bonus','pack'),[credits,credits,credits,0,0]);
const balance=()=>value('select get_available_with_holds($1)',[owner]);
async function startQuote(id,max=6){
  const quote=await value("select billing_chat_quote($1,$2,repeat('a',64),$3,'offline',1539,2048,$4)",[owner,id,core,max]);
  assert.equal(quote.state,'quoted');
}
async function answerQuote(id,max=6,measured=1,counts={}){
  const start=()=>value("select billing_chat_start($1,$2,repeat('a',64),$3)",[owner,id,max]);
  assert.equal((await start()).dispatch,true);
  assert.notEqual((await start()).dispatch,true);
  const reply={outcome:'measured',input:1016,output:30,supplier:875,extra:0,credits:measured,book:sample,...counts};
  for(let i=0;i<2;i++) assert.equal((await value('select billing_chat_finish($1,$2,$3)',[owner,id,reply])).charged,Math.min(max,measured));
}
async function queryVector(user=owner){
  const request=instrument(user,'query',uuid());
  request({source:'query',action:'bookQuery',model:index})({outcome:'output',indexTokens:20});
  const token=request.response(new Response()).headers.get('X-Db-Retrieval');
  assert.match(token,/^[0-9a-f-]{36}$/);
  await drain();
  return token;
}
function quoteCount(id,token,state='quoted',user=owner,limit=['quoted','insufficient'].includes(state)?6:undefined){
  const proof=instrument(user,'quote',token);
  proof.quoteCount(core)(1539);
  proof.quoteResult(id,state,limit);
}
async function controls(){
  await isolated('053 long book: 11 counts and 11 calls, 10 verified blocks, one 26-credit allocation',async()=>{
    const b0=await balance();
    const sizes=[...Array(9).fill(96),42];
    const content=sample+' book';
    const plan={source:hash(content),edition:hash('a'),coverage:hash('b'),revision:hash('c'),fingerprint:hash('d'),
      profile:'text-v2-768-s1',extractor:'test',kind:'text',sizes,analysisCap:20,indexCap:15,indexTokens:233690};
    const packets=[];
    const observe=instrument(owner,undefined,undefined,async(user,rows)=>{
      packets.push(rows.length);
      return rpc(user,rows);
    });
    observe.bookCount(core)(13922);
    for (const n of sizes) observe.bookCount(index)(23369);
    const j=await value('select book_prepare_begin($1,$2,$3)',[owner,plan,content]);
    assert.ok(j.dispatch);
    observe({source:'structure',action:'analyzeBookStructure',model:core,reference:j.job,budget:0})
      ({outcome:'output',data:usage(13922,1710)});
    const first=await value('select book_prepare_structure($1,$2,$3,$4)',[owner,j.job,j.lease,{
      structure:{id:j.bookId,title:sample,chapters:[{title:'chapter'}]},receipt:{credits:11,input:13922,output:1710}
    }]);
    observe.bookResult(first);
    await drain();
    assert.deepEqual(packets,[12]);
    for(const [i,count] of sizes.entries()){
      const part=await value('select book_prepare_claim($1,$2,$3)',[owner,j.job,i+1]);
      const payload=Buffer.alloc(3072*count,1);
      observe({source:'index',action:'bookIndex',model:index,reference:j.job,ordinal:i+1})
        ({outcome:'output',indexTokens:23369});
      await drain();
      await value('select book_prepare_store($1,$2,$3,$4)',[owner,j.job,part.lease,{
        ordinal:i+1,count,tokens:23369,revision:plan.revision,body:payload.toString('base64'),checksum:hash(payload)
      }]);
    }
    const waiting=await result('book');
    assert.equal(waiting.result,'pending',JSON.stringify(waiting));
    assert.equal(waiting.charged,null);
    for(let i=0;i<2;i++) assert.equal((await value('select book_prepare_commit($1,$2,$3)',[owner,j.job,{}])).charged,26);
    const r=await result('book');
    assert.equal(r.result,'matched',JSON.stringify(r));
    assert.deepEqual(amount(r,'observations','preflights','analyses','index_calls','cost_calls','usage_rows','holds'),[22,11,1,10,11,1,0]);
    funds(r,26);
    assert.equal(b0-await balance(),26);
    assert.equal(Number(r.index_component_usd),0.046738);
    assert.equal(r.cost_status,'partial');
    assert.equal(r.verified_invoice_usd,null);
    const a=await query(daily);
    assert.equal(a.reduce((n,t)=>n+Number(t.preflights),0),11);
    assert.equal(a.reduce((n,t)=>n+Number(t.cost_calls),0),11);
    assert.equal(+a.find(t=>t.source==='index').input_tokens,233690);
    assert.equal(metrics.filter(m=>m.state==='confirmed').length,22);
    // An extra provider attempt costs money, but cannot book the same debit twice.
    observe({source:'index',action:'bookIndex',model:index,reference:j.job,ordinal:2})({outcome:'unknown'});
    const retry=await result('book');
    assert.equal(+retry.unknown_calls,1);
    funds(retry,26);
    const bookOnly=await one(sampleQuery);
    assert.equal(bookOnly.book_chat_check,'waiting',JSON.stringify(bookOnly));
    const quoteId=uuid(),token=await queryVector();
    await startQuote(quoteId);
    quoteCount(quoteId,token);
    await answerQuote(quoteId);
    await drain();
    assert.equal((await one(sampleQuery)).book_chat_check,'review');
    instrument()({source:'chat',action:'chat',model:core,reference:quoteId,budget:0})
      ({outcome:'output',data:usage(1016,30)});
    await drain();
    const joined=await one(sampleQuery);
    assert.equal(joined.book_chat_check,'matched',JSON.stringify(joined));
    assert.deepEqual(amount(joined,'books','chats','usage_rows','charged','allocated','book_credits','chat_credits',
      'active_holds','missing_or_mismatched','allocation_issues','available_now','queries','answers','index_blocks'),
      [1,1,2,27,27,26,1,0,0,0,b0-27,1,1,10]);
    for (const privateText of [owner,sample,quoteId,token,j.job]) assert(!JSON.stringify(joined).includes(privateText));
    const detail=await one(sampleDetail);
    assert.equal(detail.scope,'observed');
    assert.deepEqual(detail.book,{analysis:11,index:15,charged:26,index_tokens:233690});
    assert.deepEqual(detail.chat,{charged:1,measured:1,max:6});
    assert.deepEqual(amount(detail,'cost_calls','partial_calls','unknown_calls','metadata_issues'),[14,2,1,0]);
    assert.deepEqual(detail.vector_costs,[
      {source:'index',attempts:11,tokens:233690,standard_usd:0.046738},
      {source:'query',attempts:1,tokens:20,standard_usd:0.000004},
    ]);
    for (const source of ['structure','chat']) {
      const cost=detail.text_costs.find(row=>row.source===source);
      assert.equal(cost.thought,null);
      assert.equal(cost.cached,null);
      assert.deepEqual(cost.flags,['cache_not_reported','thought_not_reported']);
      assert.equal(cost.estimate,'partial');
    }
    for (const privateText of [owner,sample,quoteId,token,j.job]) assert(!JSON.stringify(detail).includes(privateText));
    await exec("update cost_audit_056.receipts set input_tokens=input_tokens+case ordinal when 1 then 1 else -1 end where source='index' and ordinal in (1,2) and outcome='output'");
    const mismatch=await result('book');
    assert.equal(mismatch.result,'review');
    assert.equal(+mismatch.block_issues,2);
    assert.equal((await one(sampleQuery)).book_chat_check,'review');
  });
  await isolated('Ultra Medium: two independent reservations charged 6 and 5, 2,084 thoughts included once',async()=>{
    const b0=await balance(),session='Translation#'+uuid();
    const {batches}=JSON.parse(read('tests/fixtures/metering/medium-staging.json'));
    const packets=[];
    for (const b of batches){
      const id=uuid(),at=Date.parse(b.loggedAt);
      Date.now=()=>at-b.elapsedMs;
      const proof=instrument()({...tag,reference:id,session});
      Date.now=()=>at;
      proof({outcome:'output',data:usage(b.input,b.output,b.thought)});
      await drain();
      const row=await one('select * from cost_audit_056.receipts where reference_id=$1',[id]);
      assert.equal(row.measured_credits,b.posted);
      packets.push(row.measured_credits);
      assert.ok((await value('select reserve_credits($1,$2,100)',[owner,id])).ok);
      await query("insert into usage_logs(user_id,usage_id,action,model,session_id,book_title,input_tokens,output_tokens,credits_cost) values ($1,$2,'translate',$3,$4,$5,$6,$7,$8)",
        [owner,id,ultra,session,sample,b.input,b.output,b.posted]);
    }
    assert.deepEqual(packets,[6,5]);
    const r=await result('posting');
    assert.equal(r.result,'matched',JSON.stringify(r));
    funds(r,11);
    assert.equal(b0-await balance(),11);
    assert.deepEqual(amount(r,'cost_calls','usage_rows','pages','measured','holds','elapsed_ms'),[2,2,2,11,0,19411]);
    assert.equal(Number(r.thought_component_usd),2084*12000/1e9);
    assert.equal(Number(r.estimated_subtotal_usd),((475+423)*2000+(362+286+2084)*12000)/1e9);
    assert.equal(r.standard_usd,null);
    assert.equal(r.cost_status,'partial');
    const [day]=await query(daily);
    assert.deepEqual(amount(day,'thought_tokens','cache_not_reported','reported_output_tokens','p95_ms'),[2084,2,648,9794]);
    await exec("delete from cost_audit_056.receipts where input_tokens=423");
    const missing=await result('posting');
    assert.equal(missing.result,'review');
    assert.deepEqual(amount(missing,'history_batches','missing_batches','history_credits','charged'),[2,1,11,6]);
  });
  for(const [stamp,band,expected] of [['2026-12-31T23:59:59.999Z','promo',0.0008785],['2027-01-01T00:00:00.000Z','standard',0.001753]]){
    await isolated('051 Core: linked retrieval, late receipt, repeated start/finish and '+band+' price boundary',async()=>{
      const b0=await balance(),id=uuid();
      await startQuote(id);
      await answerQuote(id);
      Date.now=()=>Date.parse(stamp);
      const token=await queryVector();
      const unlinked=await result('search');
      assert.equal(unlinked.result,'no_quote');
      assert.equal(unlinked.charged,null);
      assert.equal(unlinked.platform_standard_usd,null);
      quoteCount(id,token,'quoted',owner,6);
      await drain();
      assert.equal((await result('chat')).result,'review');
      instrument()({source:'chat',action:'chat',model:core,reference:id,budget:0})
        ({outcome:'output',data:usage(1016,30)});
      const r=await result('chat');
      assert.equal(r.result,'matched',JSON.stringify(r));
      assert.deepEqual(amount(r,'observations','preflights','searches','answers','cost_calls','usage_rows','max_credits','holds'),[3,1,1,1,2,1,6,0]);
      assert.equal(+r.reserved_credits,6);
      assert.equal(b0-await balance(),1);
      funds(r,1);
      assert.equal(r.cost_status,'partial');
      assert.equal(Number(r.estimated_subtotal_usd),expected);
      assert.equal(Number(r.retrieval_component_usd),0.000004);
      assert.equal(r.thought_component_usd,null);
      assert.equal(r.verified_invoice_usd,null);
      const chat=(await query(daily)).find(t=>t.source==='chat');
      assert.equal(chat.band,band);
      assert.equal(chat.cached_tokens,null);
      assert.equal(chat.thought_tokens,null);
      assert.equal(chat.standard_usd,null);
      assert.equal(chat.partial_calls,1);
      assert.ok(!JSON.stringify(await query('select * from cost_audit_056.receipts')).includes(token));
    });
  }
}


async function exceptionChecks(){
  await isolated('lost ACKs resend only the identical proof, actual generation retries retain independent attempt IDs',async()=>{
    const bodies=[];
    const f=instrument(owner,undefined,undefined,async(u,rows)=>{
      const json=JSON.stringify(rows);
      bodies.push(json);
      await rpc(u,rows);
      if(bodies.length===1) throw Error(sample);
      return true;
    });
    const finish=f(tag);
    finish(output);finish(output);
    await drain();
    assert.equal(bodies.length,2);
    assert.equal(bodies[0],bodies[1]);
    assert.equal(await receiptCount(),1);
    assert.deepEqual(metrics.map(m=>m.state),['expected','retry','confirmed']);
    const broken=instrument(owner,undefined,undefined,async()=>{throw Error(sample);});
    broken(tag)(output);
    await drain();
    assert.deepEqual(metrics.slice(-3).map(m=>m.state),['expected','retry','unconfirmed']);
    assert(!JSON.stringify(metrics).includes(sample));
    f(tag)(output);
    await drain();
    assert.equal(await receiptCount(),2);
    assert.equal(await value('select count(*) from credit_usage_allocations'),0);
    const r=await result('posting');
    assert.equal(+r.cost_calls,2);
    assert.equal(r.charged,null);
  });
  await isolated('32 preflight requests + one analysis fit a single write, no extra subrequest on upload',async()=>{
    const writes=[];
    const f=instrument(owner,undefined,undefined,async(u,rows)=>{
      writes.push(JSON.stringify(rows));
      await rpc(u,rows);
      if(writes.length===1) throw Error(sample);
      return true;
    });
    f.bookCount(core)(100);
    for(let i=0;i<31;i++) f.bookCount(index)(22000);
    const ref=uuid();
    f({source:'structure',action:'analyzeBookStructure',model:core,reference:ref,budget:0})
      ({outcome:'unknown'});
    f.bookResult({state:'review',job:ref});
    f.bookResult();
    await drain();
    assert.equal(writes.length,2);
    assert.equal(writes[0],writes[1]);
    assert.equal(await receiptCount(),33);
    assert.equal(metrics.filter(m=>m.state==='confirmed').length,33);
    const r=await result('book');
    assert.equal(r.result,'review');
    assert.deepEqual(amount(r,'preflights','cost_calls','standard_usd','partial_scenario_usd'),[32,1,null,null]);
  });
  await isolated('maintenance and insufficient book budget cannot post a debit, counts are excluded from generation costs',async()=>{
    const f=instrument();
    f.bookResult({state:'paused'});
    await drain();
    assert.equal(await receiptCount(),0);
    assert.equal(metrics[0].state,'maintenance');
    const g=instrument();
    g.bookCount(core)(2000);g.bookCount(index)(10000);
    g.bookResult({state:'insufficient'});
    const r=await result('book');
    assert.equal(r.result,'no_debit',JSON.stringify(r));
    assert.deepEqual(amount(r,'cost_calls','preflights','charged','estimated_subtotal_usd'),[0,2,null,null]);
    assert.equal(r.cost_status,'excluded');
  });
  for(const outcome of ['insufficient','unsupported','failed','expired','cancelled']){
    await isolated('retrieval with '+outcome+' evidence has no implied user charge or false cancellation',async()=>{
      const token=await queryVector();
      const id=uuid();
      if(outcome==='expired'||outcome==='cancelled'){
        await startQuote(id);
        if(outcome==='expired') await query("update billing_chat_requests set valid_until=now()-interval '1 second' where quote_id=$1",[id]);
        await value('select billing_chat_status($1,$2,true)',[owner,id]);
        quoteCount(id,token);
      }else quoteCount(id,token,outcome);
      const r=await result('chat');
      assert.equal(r.result,outcome==='failed'?'unlinked':'no_debit',JSON.stringify(r));
      assert.deepEqual(r.reasons,[outcome]);
      assert.equal(r.reserved_credits,null);
      assert.deepEqual(amount(r,'cost_calls','preflights','usage_rows','charged','retrieval_component_usd'),[1,1,0,null,0.000004]);
      if(outcome!=='failed')assert.equal(+r.platform_standard_usd,0.000004);
      assert.equal(await value('select count(*) from credit_reservations'),0);
    });
  }
  await isolated('same retrieval header under a second authenticated owner cannot inherit the first quote',async()=>{
    const t=await queryVector(),id=uuid();
    await startQuote(id);
    await answerQuote(id);
    quoteCount(id,t,'quoted',other);
    const a=await result('chat');
    assert.equal(a.result,'review');
    assert.deepEqual(a.reasons,['foreign_reference']);
    assert.equal(a.charged,null);
    assert.deepEqual(amount(a,'searches'),[0]);
    const s=await result('search');
    assert.equal(s.result,'no_quote');
    assert.equal(s.charged,null);
  });
  await isolated('ambiguous quote hint remains detached from both operations, missing retrieval units stay unknown',async()=>{
    const legacy=instrument(owner,'legacy');
    legacy({source:'legacy_index',action:'bookIndex',model:'gemini-embedding-001'})({outcome:'output'});
    const t=legacy.response(new Response()).headers.get('X-Db-Retrieval');
    await drain();
    const query=instrument(owner,'legacy',t);
    query({source:'legacy_query',action:'bookQuery',model:'gemini-embedding-001'})({outcome:'output',indexTokens:10});
    await drain();
    for(let i=0;i<2;i++){quoteCount(uuid(),t,'insufficient');await drain();}
    const r=await result('search');
    assert.equal(r.result,'review');
    assert.deepEqual(r.reasons,['ambiguous_search']);
    assert.deepEqual(amount(r,'cost_calls','unknown_calls','charged','standard_usd'),[2,1,null,0.0000015]);
    assert.equal((await result('search')).cost_status,'partial');
  });
  await isolated('cap, incorrect allocation, foreign usage and active hold are distinguishable even with a missing hint',async()=>{
    const id=uuid();
    await startQuote(id,1);await answerQuote(id,1,2,{cached:0,thoughts:0});
    quoteCount(id,undefined,'quoted',owner,1);await drain();
    instrument()({source:'chat',model:core,reference:id,action:'chat',budget:0})({outcome:'output',data:usage(1016,30,0,0)});
    const r=await result('chat');
    assert.equal(r.result,'matched',JSON.stringify(r));
    assert.equal(r.cost_status,'standard');
    assert.deepEqual(amount(r,'max_credits','measured','charged','capped_batches'),[1,2,1,1]);
    const wallet=await value('select usage_id from billing_chat_requests where quote_id=$1',[id]);
    await query('insert into credit_reservations(user_id,usage_id,credits) values($1,$2,1)',[owner,wallet]);
    assert.equal((await result('chat')).result,'review');
    await query('delete from credit_reservations where usage_id=$1',[wallet]);
    await query('update credit_usage_allocations set user_id=$1 where usage_id=$2',[other,wallet]);
    const mismatch=await result('chat');
    assert.equal(mismatch.result,'review');
    assert.equal(mismatch.allocated,null);
    instrument(other)({...tag,reference:wallet})(output);
    const foreign=await result('posting');
    assert.equal(foreign.result,'review');
    assert.equal(foreign.charged,null);
    assert.deepEqual(foreign.reasons,['foreign_reference']);
  });
}


const headers=(action,usage=uuid(),session='Translation#'+uuid())=>({
  'X-Db-Action':action,'X-Db-Usage-Id':usage,'X-Db-Session':session,'X-Db-Purpose':'page',
  'X-Db-Book':encodeURIComponent(sample),
});
async function harness(options,run){
  const w=localWorker({worker,RetrievalBudget,query,value,dbOwner:owner,settings:active,...options});
  try{await run(w);}finally{w.close();}
  for(const secret of [sample,'unwanted_secret','local-fake','local-service','local-vector','privateTask']){
    assert(!JSON.stringify(w.writes).includes(secret));
    assert(!JSON.stringify(metrics.filter(m=>m?.event==='cost_audit_056')).includes(secret));
  }
}
const answer=(data,text='Une traduction.')=>({...data,candidates:[{finishReason:'STOP',
  content:{parts:[{thought:true,text:'unwanted_secret'},{text}]}}]});
const passage={contents:[{parts:[{text:'@@DBP@@'+JSON.stringify({k:'passage',v:{lang:'French',passage:'Source.',tokenPrefix:'P'}})}]}]};
async function routeChecks(){
  await isolated('Worker, missing credentials never counted, failed upstream still carries cost and no debit',async()=>{
    const args={...passage,model:'deepseek-flash',creditAction:'translate'};
    const reported={usage:{prompt_tokens:2000,prompt_cache_hit_tokens:500,prompt_cache_miss_tokens:1500,
      completion_tokens:2200,total_tokens:4200,completion_tokens_details:{reasoning_tokens:2100}},
      error:{message:'unwanted_secret'}};
    await harness({provider:()=>Response.json(reported,{status:503})},async w=>{
      const b0=await balance();
      w.env.DEEPSEEK_API_KEY='';
      assert.equal((await w.request('llm/generate',args,headers('translate'))).status,500);
      assert.equal(w.sent.length,0);
      assert.equal(w.writes.length,0);
      w.env.DEEPSEEK_API_KEY='local-fake';
      const res=await w.request('llm/generate',args,headers('translate'));
      assert.equal(res.status,503);
      assert.doesNotMatch(await res.text(),/unwanted_secret/);
      assert.equal(w.sent.length,1);
      const r=await result('posting');
      assert.equal(r.charged,null);
      assert.equal(r.result,'unlinked');
      const d=await one(daily);
      assert.deepEqual([d.output_basis,d.failed],['included',1]);
      assert.equal(Number(r.estimated_subtotal_usd),(d.input_rate*1500+d.cached_rate*500+d.output_rate*2200)/1e9);
      assert.equal(Number(r.thought_component_usd),d.output_rate*2100/1e9);
      assert.equal(b0,await balance());
    });
  });
  let control;
  for(const mode of ['off','normal','lost','missing']){
    await isolated('Worker, text delivery with '+mode+' audit writes: same bytes, upstream, reservation, history and split',async()=>{
      const settings=mode==='off'?cfg:active;
      await harness({settings,writeMode:mode,provider:()=>answer(usage(475,362,1186))},async w=>{
        const b0=await balance();
        const res=await w.request('gemini/v1beta/models/'+ultra+':generateContent',passage,headers('translate'));
        const body=await res.text();
        assert.equal(res.status,200,body);
        assert.equal(w.sent.length,1);
        assert.deepEqual(w.sent[0].p.generationConfig.thinkingConfig,{thinkingLevel:'MEDIUM'});
        assert.equal(w.posted.length,1);
        const posted=await one('select l.credits_cost,a.cost,a.allowance_used,a.bonus_used,a.pack_used,a.uncovered from usage_logs l join credit_usage_allocations a on a.usage_log_id=l.id');
        const holds=await value('select count(*) from credit_reservations');
        const run={body,posted,holds,used:b0-await balance()};
        assert.equal(run.used,6);
        assert.equal(holds,0);
        if(!control)control=run;
        else assert.deepEqual(run,control);
        assert.equal(w.writes.length,mode==='off'?0:mode==='normal'?1:2);
        if (w.writes.length===2) assert.deepEqual(...w.writes);
        const r=await one(operations);
        if(mode==='missing'||mode==='off'){
          assert.equal(r.result,'waiting');
          if(mode==='missing')assert.equal(metrics.filter(m=>m.state==='unconfirmed').length,1);
        }else{
          assert.equal(r.result,'matched',JSON.stringify(r));
          funds(r,6);
          assert.equal(+r.observations,1);
        }
      });
    });
  }
  await isolated('Worker, 051 counted quote, generation and replay with no search header',async()=>{
    await harness({provider:path=>path.endsWith(':countTokens')?{totalTokens:1016}:answer(usage(1016,30),'Example.')},async w=>{
      const b={model:core,source:{bookId:'fixture',hash:'local-fixture',extractor:'v1'},book:sample,
        contents:[{role:'user',parts:[{text:sample}]},{role:'model',parts:[{text:'Earlier.'}]},{role:'user',parts:[{text:'Question?'}]}]};
      const res=await w.request('chat/quote',b);
      const q=await res.json();
      assert.equal(res.status,200,JSON.stringify(q));
      assert.equal(await receiptCount(),1);
      for(let i=0;i<2;i++){
        const reply=await w.request('chat/send',{...b,id:q.id,maximum:q.maximum});
        const a=await reply.json();
        assert.equal(reply.status,200,JSON.stringify(a));
        assert.equal(a.charged,1);
        assert(!JSON.stringify(a).includes('unwanted_secret'));
      }
      assert.equal(w.sent.length,2);
      const r=await result('chat');
      assert.equal(r.result,'matched',JSON.stringify(r));
      funds(r,1);
      assert.deepEqual(amount(r,'answers','preflights','cost_calls'),[1,1,1]);
      assert.deepEqual(amount(r,'max_credits','reserved_credits','charged'),[q.maximum,q.maximum,1]);
    });
  });
}


async function mediaChecks(){
  await isolated('Worker, valid and missing audio, actual dimensions, redraw and image without verified rates',async()=>{
    const audio='AQID'.repeat(16);
    const image=Buffer.alloc(384);
    image.writeUInt32BE(0x89504e47);image.writeUInt32BE(0x0d0a1a0a,4);
    image.write('IHDR',12); image.writeUInt32BE(2048,16);image.writeUInt32BE(1024,20);
    const talk={output_audio:{data:audio},usage:{total_input_tokens:18,total_output_tokens:410,total_thought_tokens:0,
      total_tokens:428,total_tool_use_tokens:0,output_tokens_by_modality:[{modality:'audio',tokens:410}]}};
    const img={candidates:[{content:{parts:[{inlineData:{mimeType:'image/png',data:image.toString('base64')}}]}}],
      usageMetadata:{promptTokenCount:200,thoughtsTokenCount:20,candidatesTokenCount:404,totalTokenCount:624,
        candidatesTokensDetails:[{modality:'TEXT',tokenCount:4},{modality:'IMAGE',tokenCount:400}]}};
    let response=talk;
    await harness({provider:()=>response},async w=>{
      const speak=action=>w.request('gemini/v1beta/interactions',
        {model:'gemini-3.8-flash-tts',input:[{content:[{text:'Audio. 汉字'}]}]},headers(action,uuid(),'Audio#'+uuid()));
      for(const action of ['tts','podcastAudio'])assert.deepEqual(await (await speak(action)).json(),talk);
      response={steps:[],usage:talk.usage};
      await speak('tts');
      response=img;
      assert.deepEqual(await (await w.request('gemini/v1beta/models/gemini-3.1-flash-image:generateContent',
        {contents:[{parts:[{text:sample}]}],generationConfig:{imageConfig:{imageSize:'4K'}}},
        headers('redrawFigureTranslated',uuid(),'Figure redraw#'+uuid()))).json(),img);
      response={images:[{url:'https://example.invalid/unwanted_secret',width:1536,height:1024}]};
      assert.equal((await w.request('fal/image',{prompt:sample},headers('generateImage',uuid(),'Images#'+uuid()))).status,200);
      assert.equal(w.sent.length,5);
      assert.equal(w.posted.length,4);
      const groups=await query(operations);
      assert.equal(groups.length,5);
      const missing=groups.find(r=>+r.other_outcomes===1);
      assert.equal(missing.result,'unlinked',JSON.stringify(missing));
      assert.equal(missing.charged,null);
      for(const r of groups.filter(r=>r!==missing)) {
        assert.equal(r.result,'matched',JSON.stringify(r));
        assert.equal(+r.charged,+r.allocated);
        assert(+r.charged>0);
      }
      const receipts=await query('select * from cost_audit_056.receipts');
      for(const r of receipts.filter(r=>r.source==='speech')){
        assert.deepEqual([r.characters,r.cjk_characters,r.audio_tokens],[9,2,410]);
        assert.equal(r.supplier_nano,18*r.input_rate+410*r.media_rate);
      }
      const redraw=receipts.find(r=>r.source==='image');
      assert.deepEqual([redraw.image_tokens,redraw.image_count,redraw.width_px,redraw.height_px,redraw.requested_size],[400,1,2048,1024,'4K']);
      assert.equal(redraw.supplier_nano,200*500+(20+4)*3000+400*60000);
      const otherImage=groups.find(r=>r.action==='generateImage');
      assert.equal(otherImage.cost_status,'unknown');
      assert.equal(otherImage.estimated_subtotal_usd,null);
      assert.equal(await value('select count(*) from credit_reservations'),0);
      assert(!JSON.stringify(w.writes).includes(audio));
    });
  });
  for(const alt of [false,true]){
    await isolated('Worker, '+(alt?'long-running operation':'task')+': pending, failed read, repeated completion and conflicting references',async()=>{
      const task=alt?'models/veo-3.1-fast-generate-preview/operations/privateTask':'privateTask';
      const name=alt?'videoVeo':'videoSeedance';
      const h=headers(name,uuid(),'Video#'+uuid());
      const start=alt?'gemini/v1beta/models/veo-3.1-fast-generate-preview:predictLongRunning':'seedance/generate';
      const poll=alt?'gemini/v1beta/'+task:'seedance/poll';
      let response=alt?{name:task}:{id:task};
      await harness({provider:()=>response},async w=>{
        const send=()=>w.request(poll,alt?undefined:{taskId:task},h);
        const b0=await balance();
        if (alt) {
          // Outstanding jobs can still be polled. Recreate the pre-retirement
          // receipt without reopening the retired endpoint to new orders.
          assert.equal((await w.request(start,{parameters:{durationSeconds:8}},h)).status,410);
          assert.equal(w.sent.length,0);
          instrument()({source:'video_start',action:name,model:'veo-3.1-fast-generate-preview',
            reference:h['X-Db-Usage-Id'],requestedSeconds:8})({outcome:'accepted',task,data:response});
          await drain();
        } else {
          assert.equal((await w.request(start,{duration:5,resolution:'720p',prompt:sample},h)).status,200);
        }
        response=alt?{name:task,done:false}:{status:'running'};
        assert.equal((await send()).status,200);
        response=Response.json({error:sample},{status:503});
        assert.equal((await send()).status,503);
        assert.equal(await balance(),b0);
        response=alt?{name:task,done:true,response:{generatedVideos:[{video:{uri:'https://storage.googleapis.com/unwanted_secret'}}]}}:
          {status:'succeeded',content:{video_url:'https://example.invalid/unwanted_secret'},
            usage:{completion_tokens:108000,total_tokens:108000},duration:5,resolution:'720p',framespersecond:24};
        for(let n=0;n<2;n++)assert.equal((await send()).status,200);
        const r=await result('video');
        assert.equal(r.result,'matched',JSON.stringify(r));
        assert.equal(r.cost_status,'unknown');
        assert.equal(r.estimated_subtotal_usd,null);
        assert.deepEqual(amount(r,'observations','cost_calls','polls','completion_polls','videos','usage_rows'),[5,1,4,2,1,1]);
        assert(+r.charged>0);
        assert.equal(+r.charged,b0-await balance());
        assert.deepEqual(amount(r,'requested_seconds','video_seconds','pricing_seconds'),[alt?8:5,alt?null:5,null]);
        assert.deepEqual(amount(r,'charged','clip_price_credits'),alt?[340,340]:[195,195]);
        assert.deepEqual(amount(r,'video_fps','video_completion_tokens','video_list_usd_20261231','verified_invoice_usd'),
          alt?[null,null,null,null]:[24,108000,0.378,null]);
        if(!alt){
          assert.equal(r.unit_difference,false);
          assert.equal(r.video_size,'720p');
          assert.equal(r.requested_video_size,'720p');
        }
        const totals=await query(daily);
        assert.equal(totals.reduce((n,d)=>n+d.cost_calls,0),1);
        assert.equal(totals.reduce((n,d)=>n+d.polls,0),4);
        assert.equal(totals.filter(d=>d.coverage_source==='video_poll').reduce((n,d)=>n+d.received,0),4);
        for (const state of ['expected','confirmed'])
          assert.equal(metrics.filter(m=>m.source==='video_poll' && m.state===state).length,4);
        instrument()({source:'video_end',action:name,model:alt?'veo-3.1-fast':'dreamina-seedance-2-0-mini',
          reference:uuid()})({outcome:'output',task,data:response});
        const conflict=await result('video');
        assert.equal(conflict.result,'review');
        assert.deepEqual(conflict.reasons,['multiple_video_references']);
        assert.equal(conflict.charged,null);
        assert.equal(conflict.allocated,null);
        assert.equal(await value('select count(*) from credit_usage_allocations'),1);
      });
    });
  }
}


async function videoChecks(){
  const clip='dreamina-seedance-2-0-mini-260615', premium='veo-3.1-fast-generate-preview';
  const prompt=(videoModel=clip,options={resolution:'720p'})=>({contents:[{role:'user',parts:[
    {text:sample},{text:'@@DBP@@'+JSON.stringify({k:'videoScene',v:{videoModel,...options,title:'fixture',style:'Cinematic'}})}
  ]}],generationConfig:{thinkingConfig:{thinkingBudget:0}}});
  const setBalance=async remaining=>{
    await query("insert into usage_logs(action,user_id,usage_id,credits_cost) values('fixture',$1,gen_random_uuid(),$2)",[owner,500-remaining]);
    assert.equal(await balance(),remaining);
  };
  const path='gemini/v1beta/models/'+core+':generateContent';
  const ph=()=>headers('videoPrompt',uuid(),'Video prompt#'+uuid());
  const holds=()=>value('select count(*) from credit_reservations where user_id=$1',[owner]);
  for(const settings of [cfg,active]) await isolated('unavailable video options rejected before credits, audit '+(settings===cfg?'off':'on'), async()=>{
    await harness({settings,provider:()=>assert.fail('unexpected dispatch')},async w=>{
      const b=await balance();
      const generate='seedance/generate';
      const h=headers('videoSeedance',uuid(),'Video generation#'+uuid());
      for(const [endpoint,body,meta,code,copy] of [
        [path,prompt(premium),ph(),410,/Ultra video/],
        [path,prompt(premium,{}),ph(),410,/Ultra video/],
        [path,prompt(clip,{}),ph(),409,/Refresh/],
        [path,prompt(clip,{resolution:'1080p'}),ph(),400,/720p/],
        [generate,{model:clip,prompt:sample,duration:8},h,400,/5-second/],
        [generate,{model:clip,prompt:sample,resolution:'1080p'},h,400,/720p/],
        [generate,{prompt:sample,duration:0},h,400,/5-second/],
        [generate,{model:clip,prompt:' '},h,400,/scene description/],
        [generate,{model:clip},h,400,/scene description/],
        ['gemini/v1beta/models/'+premium+':predictLongRunning',{},headers('videoVeo'),410,/Ultra video/]
      ]){
        const res=await w.request(endpoint,body,meta);
        assert.equal(res.status,code);
        const error=await res.text();
        assert.match(error,copy);
        assert.doesNotMatch(error,/seedance|veo\b|gemini|dreamina/i);
        assert.equal(await holds(),0);
      }
      assert.deepEqual([w.sent.length,w.posted.length,w.writes.length,await balance()],[0,0,0,b]);
    });
  });
  for(const [cash,model,input,code,charged,counted] of [
    [195,clip,2500,429,0,0],[196,clip,2500,429,0,1],
    [197,clip,2500,200,2,1],[197,clip,22000,429,0,1],[359,clip,2500,200,2,0],
    [340,premium,2500,410,0,0],[342,premium,2500,410,0,0],[350,premium,2500,410,0,0],
  ]){
    const render=model===clip?195:340;
    await isolated(model===premium?'retired Ultra blocks paid scene at '+cash:'scene and '+render+' credit clip checked together at '+cash+' with '+input+' input tokens',async()=>{
      await setBalance(cash);
      let checkBody,actual,held;
      await harness({provider:async(p,b)=>{
        held=await value('select credits from credit_reservations where user_id=$1',[owner]);
        if(p.endsWith(':countTokens')){checkBody=b.generateContentRequest;return {totalTokens:input};}
        actual=b;
        return answer(usage(input,60,0,0),'Synthetic scene');
      }},async w=>{
        const res=await w.request(path,prompt(model),ph());
        assert.equal(res.status,code);
        assert.equal(w.sent.length,counted+Number(charged>0));
        assert.equal(await holds(),0);
        assert.equal(await balance(),cash-charged);
        if (code===410) {
          assert.match(await res.text(),/Ultra video/);
          assert.deepEqual([w.posted.length,w.writes.length],[0,0]);
          return;
        }
        if(counted){
          assert.equal(held,cash);
          assert(!JSON.stringify(checkBody).includes('@@DBP@@'));
          assert(checkBody.contents[0].parts[1].text.startsWith('Create a cinematic visual description'));
        }
        if(charged){
          const guidance=actual.contents[0].parts.at(-1).text;
          assert.match(guidance,/5-second widescreen shot/);
          assert.match(guidance,/natural ambient sounds/);
          assert.match(guidance,/No dialogue, narration, singing or music/);
          if(counted) {
            assert.deepEqual(checkBody.contents,actual.contents);
            assert(actual.generationConfig.maxOutputTokens>=200);
          }else assert.equal(actual.generationConfig.maxOutputTokens,undefined);
          assert.equal(w.posted[0].credits_cost,charged);
          const r=await result('posting');
          assert.equal(r.result,'matched',JSON.stringify(r));
          assert.equal(+r.preflights,counted);
          assert.equal(+r.max_credits,held-render);
          assert.equal(+r.cost_calls,1);
          assert.equal(+r.charged,charged);
        } else {
          const denied=await res.json();
          assert.equal(denied.credits_available,cash);
          assert(denied.credits_required>cash);
          assert.equal(w.posted.length,0);
          if(counted){
            const r=await result('posting');
            assert.equal(r.result,'no_debit',JSON.stringify(r));
            assert.equal(+r.cost_calls,0);
          }
        }
      });
    });
  }
  const staging={ENVIRONMENT:'staging',AI_DELIVERY_GUARD:'054',AI_COST_RECEIPTS:'off',AI_RETRIEVAL_LINKS:'off'};
  for(const settings of [staging,cfg]) {
    await isolated('196 covers a short scene and one Core render with observations off in '+settings.ENVIRONMENT,async()=>{
      await setBalance(196);
      await harness({settings,provider:p=>{
        if(p.endsWith(':countTokens'))return {totalTokens:250};
        if(p.endsWith(':generateContent'))return answer(usage(250,60,0,0),'Synthetic scene');
        if(p.endsWith('/tasks'))return {id:'privateTask'};
        return {model:clip,status:'succeeded',duration:5,resolution:'720p',
          usage:{completion_tokens:108000,total_tokens:108000},content:{video_url:'https://example.invalid/file'}};
      }},async w=>{
        assert.equal((await w.request(path,prompt(),ph())).status,200);
        assert.equal(await balance(),195);
        const h=headers('videoSeedance',uuid(),'Video generation#'+uuid());
        assert.equal((await w.request('seedance/generate',{model:clip,prompt:sample},h)).status,200);
        assert.equal((await w.request('seedance/poll',{taskId:'privateTask'},h)).status,200);
        assert.equal(await balance(),0);
        assert.equal(await holds(),0);
        assert.deepEqual(w.posted.map(p=>p.credits_cost),[1,195]);
        assert.equal(w.writes.length,0);
      });
    });
  }
  await isolated('combined hold protects the scene budget against a second render until settlement',async()=>{
    await setBalance(197);
    let secondStart;
    await harness({provider:async p=>{
      if(p.endsWith(':countTokens'))return {totalTokens:2500};
      assert(p.endsWith(':generateContent'));
      assert.equal(await value('select credits from credit_reservations where user_id=$1',[owner]),197);
      const blocked=await secondStart();
      assert.equal(blocked.status,429);
      assert.equal((await blocked.json()).credits_available,0);
      return answer(usage(2500,60,0,0),'Synthetic scene');
    }},async w=>{
      secondStart=()=>w.request('seedance/generate',{model:clip,prompt:sample},headers('videoSeedance'));
      assert.equal((await w.request(path,prompt(),ph())).status,200);
      assert.equal(await holds(),0);
      assert.equal(await balance(),195);
      assert.equal(w.sent.length,2);
      assert.equal(w.posted.length,1);
      assert.equal(w.posted[0].credits_cost,2);
    });
  });
  for(const bad of ['invalid','failed','truncated']){
    await isolated('scene '+bad+' releases combined funds and skips rendering',async()=>{
      await setBalance(197);
      await harness({provider:p=>p.endsWith(':countTokens')?
        bad==='failed'?Response.json({error:sample},{status:503}):{totalTokens:bad==='invalid'?0:2500}:
        {...usage(2500,380,0,0),candidates:[{finishReason:'MAX_TOKENS',content:{parts:[{text:sample}]}}]}},async w=>{
        const r=await w.request(path,prompt(),ph());
        assert.equal(r.status,bad==='truncated'?422:503);
        assert.equal(await holds(),0);
        assert.equal(await balance(),197);
        assert.equal(w.posted.length,0);
        assert.equal(w.sent.length,bad==='truncated'?2:1);
      });
    });
  }
  await isolated('reused scene at exact balance, contradictory receipts do not fabricate a supplier cost',async()=>{
    await setBalance(195);
    const h=headers('videoSeedance',uuid(),'Video generation#'+uuid());
    const task='privateTask';
    let units;
    await harness({provider:p=>p.endsWith('/tasks')?{id:task}:{status:'succeeded',duration:5,resolution:'720p',
      usage:{total_tokens:108000,completion_tokens:units},content:{video_url:'https://example.invalid/file'}}},async w=>{
      assert.equal((await w.request('seedance/generate',{model:clip,prompt:sample,resolution:'720p',duration:5},h)).status,200);
      for(const n of [undefined,108000,107999]){
        units=n;
        assert.equal((await w.request('seedance/poll',{taskId:task},h)).status,200);
        const r=await result('video');
        assert.equal(+r.charged,195);
        assert.equal(r.verified_invoice_usd,null);
        assert.equal(r.result,n===107999?'review':'matched');
        assert.equal(r.video_completion_tokens,n===108000?108000:null);
        if(n!==108000)assert.equal(r.video_list_usd_20261231,null);
      }
      assert.equal(await balance(),0);
      assert.equal(await holds(),0);
      assert.equal(await value("select count(*) from usage_logs where action='videoSeedance' and user_id=$1",[owner]),1);
    });
  });
  for(const [field,value] of [['model','private-model'],['usage',{completion_tokens:108000,total_tokens:110000}],
    ['resolution','480p'],['duration',6]]) {
    await isolated('receipts with a different '+field+' cannot be priced as the requested Core render',async()=>{
      const h=headers('videoSeedance',uuid(),'Video generation#'+uuid());
      await harness({provider:(p,b)=>{
        if (p.endsWith('/tasks')) {
          assert.equal(b.resolution,'720p');
          assert.equal(b.duration,5);
          return {id:'privateTask'};
        }
        return {model:clip,status:'succeeded',duration:5,resolution:'720p',
          usage:{completion_tokens:108000,total_tokens:108000},[field]:value,content:{video_url:'https://example.invalid/file'}};
      }},async w=>{
        assert.equal((await w.request('seedance/generate',{model:clip,prompt:sample},h)).status,200);
        assert.equal((await w.request('seedance/poll',{taskId:'privateTask'},h)).status,200);
        const r=await result('video');
        assert.equal(r.video_list_usd_20261231,null);
        assert.equal(r.verified_invoice_usd,null);
        if(field==='model'||field==='usage'){
          assert.equal(r.result,'review');
          assert.equal(r.video_completion_tokens,null);
        } else assert.equal(r.unit_difference,true);
        assert.equal(+r.charged,195);
        assert.equal(await balance(),305);
        assert(!JSON.stringify(w.writes).includes('private-model'));
      });
    });
  }
}

async function settlementChecks(){
  const model='dreamina-seedance-2-0-mini-260615',resolution='720p';
  const bill={settled:true,from_utc:'2026-12-30T12:00:00Z',until_utc:'2026-12-30T13:00:00Z',
    model,resolution,online:true,input_video:false,usage_tokens:108000,pre_tax_amount:'0.31751900',currency:'USD'};
  const receipt={ref:1,consumed_utc:bill.from_utc,model,resolution,status:'succeeded',duration:5,
    completion_tokens:108000,total_tokens:108000};
  const compare=(b={},t={},extra={})=>reconcileCoreVideo({scope_confirmed:true,bill:{...bill,...b},tasks:[{...receipt,...t}],...extra});
  await test('only a single settled USD clip can fill the per-clip invoice amount, including explicit zero',()=>{
    for(const amount of ['0.31751900','0','0.00000000000001']){
      const r=compare({pre_tax_amount:amount});
      assert.equal(r.status,'single_match');
      assert.equal(r.verified_invoice_usd,amount);
      assert.equal(r.settled_amount,amount);
    }
    assert.equal(compare({},{total_tokens:null}).verified_invoice_usd,bill.pre_tax_amount);
  });
  await test('grouped billing and non-USD settlement never manufacture a per-clip USD price',()=>{
    const cad=compare({currency:'CAD'});
    assert.equal(cad.status,'single_match');
    assert.equal(cad.currency,'CAD');
    assert.equal(cad.settled_amount,bill.pre_tax_amount);
    assert.equal(cad.verified_invoice_usd,null);
    const group=compare({usage_tokens:216000},{},{tasks:[receipt,{...receipt,ref:2}]});
    assert.equal(group.status,'group_match');
    assert.equal(group.clips,2);
    assert.equal(group.settled_amount,bill.pre_tax_amount);
    assert.equal(group.verified_invoice_usd,null);
  });
  await test('missing bill, mixed scope, duplicate tasks, invalid dates, models or units leave settlement unknown',()=>{
    for(const r of [compare({settled:false}),compare({},{},{scope_confirmed:false}),compare({},{},{tasks:[]}),
      compare({usage_tokens:216000},{},{tasks:[receipt,receipt]}),compare({online:false}),compare({model:sample}),
      compare({input_video:true}),compare({from_utc:'2026-02-30T00:00:00Z'}),compare({usage_tokens:108001}),
      compare({pre_tax_amount:0}),compare({pre_tax_amount:null}),compare({currency:''}),compare({},{model:sample}),
      compare({},{completion_tokens:null}),compare({},{total_tokens:108001}),compare({},{duration:8}),
      compare({},{status:'failed'}),compare({},{resolution:'1080p'}),compare({},{consumed_utc:bill.until_utc}),
      compare({},{id:sample}),compare({secret:sample}),compare({},{},{unrecognized:sample})]){
      assert(['pending','review'].includes(r.status));
      assert.equal(r.settled_amount,null);
      assert.equal(r.verified_invoice_usd,null);
      assert(!JSON.stringify(r).includes(sample));
    }
  });
}

async function bookRoutes(){
  let initial;
  for(const recording of [false,true]){
    await isolated('Worker, 17 real index batches, all 053 acknowledgements lost, audit '+(recording?'on, acknowledgements lost':'off'),async()=>{
      const embedding={values:[1,...Array(767).fill(0)]};
      const provider=(path,p)=>{
        if(path.endsWith(':countTokens'))return {totalTokens:p.generateContentRequest?27000:p.contents.length*260};
        if(path.endsWith(':generateContent'))return answer(usage(27000,1100,0),JSON.stringify({
          title:sample,author:'Test',chapters:[{id:1,title:'The coast'}]}));
        if(path.endsWith(':embedContent'))return {embedding,usageMetadata:{promptTokenCount:20}};
        assert(path.endsWith(':batchEmbedContents'));
        return {embeddings:p.requests.map(()=>embedding),usageMetadata:{promptTokenCount:p.requests.length*200}};
      };
      await harness({settings:recording?active:cfg,provider,loseStore:true,writeMode:'lost'},async w=>{
        const client=createPreparedBookClient((u,action,body)=>w.request('book-preparation/'+action,body));
        const file={content:'One long coastal survey. '.repeat(70000).slice(0,1616628),sourceKind:'text',isText:true,mimeType:'text/plain'};
        const signal=new AbortController().signal,progress=[];
        const b0=await balance();
        const job=await client.prepare(owner,file,signal,(n,total)=>progress.push([n,total]));
        assert.equal(job.state,'prepared');
        const batches=progress.at(-1)[1];
        assert.equal(batches,17);
        assert.deepEqual(progress,Array.from({length:batches+1},(_,i)=>[i,batches]));
        const item={book:job.structure,fileContext:file,uploadDate:Date.now()};
        for(let i=0;i<2;i++)await job.commit(item,signal);
        const statement=await one('select l.credits_cost,a.cost,a.allowance_used,a.bonus_used,a.pack_used,a.uncovered from usage_logs l join credit_usage_allocations a on a.usage_log_id=l.id');
        const state={progress,statement,calls:w.sent.length,used:b0-await balance(),posted:await value('select count(*) from credit_usage_allocations')};
        assert.equal(state.calls,36);
        assert.equal(state.posted,1);
        assert.equal(state.used,statement.cost);
        if(!recording) initial=state;
        else assert.deepEqual(state,initial);
        assert.equal(w.writes.length,recording?36:0);
        assert(w.traces.every(t=>t.requests<=50),JSON.stringify(w.traces));
        console.log('Book subrequests',recording?'observed':'off',w.traces.map(t=>t.requests));
        const r=await one(operations);
        assert.equal(r.result,recording?'matched':'waiting',JSON.stringify(r));
        if(recording){
          assert.deepEqual(amount(r,'preflights','cost_calls','holds','usage_rows'),[18,18,0,1]);
          funds(r,state.used);
          assert.equal(metrics.filter(m=>m.state==='expected').length,36);
          assert.equal(metrics.filter(m=>m.state==='confirmed').length,36);
          assert.equal(metrics.filter(m=>m.state==='retry').length,36);
        }
        const {id:bookId}=job.structure;
        const {revision,profile,source_digest:source}=await one('select revision,profile,source_digest from book_preparations');
        const res=await w.request('book-preparation/query',{bookId,source,revision,profile,question:sample});
        assert.equal(res.status,200);
        assert.deepEqual((await res.json()).vector,embedding.values);
        const token=res.headers.get('X-Db-Retrieval');
        assert.equal(!!token,recording);
        if(recording){
          quoteCount(uuid(),token,'insufficient');
          const qa=await result('chat');
          assert.equal(qa.result,'no_debit');
          assert.equal(+qa.retrieval_component_usd,0.000004);
        }
        assert.equal(b0-await balance(),state.used);
      });
    });
  }
}


async function lifecycleChecks(){
  await isolated('053 analysis-only, free repair, deletion and exact-edition restore leave a single book charge',async()=>{
    const b0=await balance();
    const plan={source:hash(sample),edition:hash('edition'),coverage:hash('coverage'),revision:hash('revision'),
      fingerprint:hash('offline'),profile:'text-v2-768-s1',extractor:'test',kind:'text',
      sizes:[2,1],analysisCap:8,indexCap:1,indexTokens:10000};
    async function begin(restore=false){
      const j=await value('select book_prepare_begin($1,$2,$3)',[owner,{...plan,prepaid:restore},sample]);
      assert(j.dispatch);
      instrument()({source:'structure',model:core,reference:j.job,action:'analyzeBookStructure',budget:0})
        ({outcome:'output',data:usage(1484,386,0,0)});
      await drain();
      await value('select book_prepare_structure($1,$2,$3,$4)',[owner,j.job,j.lease,{
        structure:{id:j.bookId,title:sample,chapters:[{title:'Section'}]},receipt:{input:1484,output:386,credits:2,cached:0}
      }]);
      return j;
    }
    async function part(j,ordinal,repair=false){
      const count=plan.sizes[ordinal-1],packet=Buffer.alloc(3072*count,1);
      const claim=await value('select book_prepare_claim($1,$2,$3,null,$4)',[owner,j.job,ordinal,repair]);
      assert(claim.dispatch,JSON.stringify(claim));
      instrument()({source:repair?'repair':'index',action:'bookIndex',model:index,reference:j.job,ordinal})
        ({outcome:'output',indexTokens:count*650});
      await drain();
      return await value('select book_prepare_store($1,$2,$3,$4)',[owner,j.job,claim.lease,{
        ordinal,count,revision:plan.revision,tokens:650*count,checksum:hash(packet),body:packet.toString('base64')
      }]);
    }
    const j=await begin();
    await part(j,1);
    await query("update book_preparations set deadline=clock_timestamp()+interval '20 seconds' where job=$1",[j.job]);
    const partial=await value('select book_prepare_commit($1,$2,$3)',[owner,j.job,{}]);
    assert.deepEqual([partial.state,partial.charged],['analysis_only',2]);
    const original=await result('book');
    assert.equal(original.result,'matched',JSON.stringify(original));
    assert.equal(Number(original.platform_standard_usd),0.00026);
    assert.deepEqual(original.reasons,['analysis_only']);
    funds(original,2);
    assert.equal((await part(j,2,true)).state,'settled');
    const repaired=await result('repair');
    assert.equal(repaired.result,'no_debit');
    assert.equal(Number(repaired.platform_standard_usd),0.00013);
    assert.equal(repaired.charged,null);
    const afterRepair=await result('book');
    assert.deepEqual(afterRepair.reasons,['analysis_then_repair']);
    funds(afterRepair,2);
    await query('delete from user_books where user_id=$1 and id=$2',[owner,j.bookId]);
    const restored=await begin(true);
    await part(restored,1);await part(restored,2);
    const r=await value('select book_prepare_commit($1,$2,$3)',[owner,restored.job,{}]);
    assert.equal(r.charged,0);
    const lines=await query(operations);
    assert.equal(lines.length,3);
    const gratis=lines.find(g=>g.reasons.includes('restore'));
    assert.equal(gratis.result,'no_debit',JSON.stringify(gratis));
    assert.equal(gratis.charged,null);
    assert.equal(gratis.platform_standard_usd,gratis.estimated_subtotal_usd);
    assert.equal(lines.reduce((n,l)=>n+Number(l.charged),0),2);
    assert.equal(b0-await balance(),2);
    assert.equal(await value('select count(*) from credit_reservations'),0);
  });
  await isolated('owner deletion cascades only its receipts and never creates a log or reservation',async()=>{
    const id=uuid();
    await query('insert into auth.users(id) values ($1)',[id]);
    for(const who of [owner,id]){
      const f=observer({...active,[costWindow]:scopeFor(who)},who,ctx,rpc);
      f(tag)(output);
      await drain();
    }
    assert.equal(await receiptCount(),2);
    await query('delete from auth.users where id=$1',[id]);
    assert.equal(await receiptCount(),1);
    assert.equal(await value('select user_id from cost_audit_056.receipts'),owner);
    assert.equal(await value('select count(*) from credit_reservations'),0);
    assert.equal(await value('select count(*) from credit_usage_allocations'),0);
  });
  await isolated('a sandbox marker blocks both reports and the postcheck even if live events exist',async()=>{
    const event=mode=>query("insert into billing_events(account_scope,livemode,event_id,event_type,object_id,state) values('direct',$1,$2,'fixture','synthetic','retry')",[mode,uuid()]);
    await event(true);
    assert.equal((await one(after)).ready,true);
    await event(false);
    assert.equal((await one(after)).ready,false);
    for(const sql of [daily,operations])assert.equal((await one(sql)).result,'check_environment');
  });
}



async function walletChecks(){
  await isolated('private rollout controls never enter public config or affect a local, uncalled path',async()=>{
    const readConfig=async settings=>{
      let result;
      await harness({settings},async w=>{
        const response=await w.request('config');
        assert.equal(response.status,200);
        result=await response.text();
        assert.equal(w.sent.length+w.writes.length+w.posted.length,0);
        assert(!result.includes(owner) && !result.includes(other) && !result.includes('AI_COST_AUDIT'));
      });
      return result;
    };
    assert.equal(await readConfig(cfg),await readConfig(active));
  });
  await isolated('Worker, insufficient balance records a quoted ceiling without any actual hold or answer',async()=>{
    await query("insert into usage_logs(action,user_id,usage_id,credits_cost) values ('fixture',$1,gen_random_uuid(),500)",[owner]);
    assert.equal(await balance(),0);
    await harness({provider:()=>({totalTokens:1016})},async w=>{
      const b={model:core,source:{bookId:'fixture',hash:'local-fixture',extractor:'v1'},book:sample,
        contents:[{role:'user',parts:[{text:sample}]},{role:'model',parts:[{text:'Earlier.'}]},{role:'user',parts:[{text:'Question?'}]}]};
      const res=await w.request('chat/quote',b);
      const q=await res.json();
      assert.equal(res.status,429,JSON.stringify(q));
      assert(q.maximum>0);
      assert.equal(w.sent.length,1);
      assert.equal(await value('select count(*) from credit_reservations'),0);
      const r=await result('chat');
      assert.equal(r.result,'no_debit',JSON.stringify(r));
      assert.deepEqual(amount(r,'max_credits','reserved_credits','charged','holds','answers'),[q.maximum,null,null,0,0]);
      assert.equal(await balance(),0);
    });
  });
  async function settle(expire=false){
    const id=uuid(),limit=6;
    const reservation=await value('select reserve_credits($1,$2,$3)',[owner,id,limit]);
    assert.equal(reservation.ok,true,JSON.stringify(reservation));
    if(expire)await query("update credit_reservations set expires_at=now()-interval '1 second' where usage_id=$1",[id]);
    instrument()({...tag,reference:id,textHold:{...tag.textHold,limit}})(output);
    await drain();
    await query("insert into usage_logs(user_id,usage_id,action,model,session_id,book_title,input_tokens,output_tokens,credits_cost) values ($1,$2,'translate',$3,$4,$5,475,362,6)",[owner,id,ultra,tag.session,sample]);
    return result('posting');
  }
  await isolated('a single six-credit action split across allowance, bonus and pack is still only six',async()=>{
    await query("insert into subscriptions(user_id,tier,status,pack_credits_purchased,pack_credits_balance) values ($1,'free','active',8,8)",[owner]);
    await query("insert into bonus_credits(user_id,balance) values ($1,2) on conflict(user_id) do update set balance=2",[owner]);
    await query("insert into usage_logs(action,user_id,usage_id,credits_cost) values ('fixture',$1,gen_random_uuid(),499)",[owner]);
    const b0=await balance(),r=await settle();
    assert.equal(r.result,'matched',JSON.stringify(r));
    assert.deepEqual(amount(r,'charged','allocated','monthly_or_free','bonus','pack','holds'),[6,6,1,2,3,0]);
    assert.equal(b0-await balance(),6);
  });
  await isolated('an expired text hold records an adjusted zero without claiming a six-credit debit',async()=>{
    const b0=await balance(),r=await settle(true);
    assert.equal(r.result,'adjusted',JSON.stringify(r));
    assert.deepEqual(r.reasons,['expired_reservation']);
    assert.deepEqual(amount(r,'adjustments','measured','charged','allocated','holds','history_batches'),[1,6,0,null,0,0]);
    assert.equal(+r.adjustment_credits,6);
    assert.equal(+r.platform_partial_scenario_usd,+r.partial_scenario_usd);
    assert.equal(b0,await balance());
  });
}



async function metadataChecks(){
  await isolated('SDK HTTP errors may contain billed usage. Redact error text and bound the metadata read',async()=>{
    let bytes=10;
    await harness({provider:()=>Response.json({...usage(475,362,1186,0),error:{message:sample.repeat(bytes)}},{status:429})},async w=>{
      const b0=await balance();
      for (const size of [10,9000]) {
        bytes=size;
        const res=await w.request('gemini/v1beta/models/'+ultra+':generateContent',passage,headers('translate'));
        assert.equal(res.status,429);
        assert(!(await res.text()).includes(sample));
      }
      const rows=await query(operations);
      assert.equal(rows.length,2);
      assert.equal(rows.filter(r=>r.cost_status==='standard' && +r.estimated_subtotal_usd>0).length,1);
      assert.equal(rows.filter(r=>r.cost_status==='unknown' && r.estimated_subtotal_usd===null).length,1);
      assert(rows.every(r=>r.charged===null && +r.holds===0 && +r.reserved_credits>0));
      assert.equal(b0,await balance());
    });
  });
  await isolated('a measured empty reply keeps the 051 review, attributes platform cost, never charges the user',async()=>{
    const b0=await balance();
    await harness({provider:path=>path.endsWith(':countTokens')?{totalTokens:1016}:answer(usage(1016,30), '')},async w=>{
      const b={model:core,source:{bookId:'fixture',hash:'local-fixture',extractor:'v1'},book:sample,
        contents:[{role:'user',parts:[{text:sample}]},{role:'model',parts:[{text:'Earlier.'}]},{role:'user',parts:[{text:'Question?'}]}]};
      const quote=await (await w.request('chat/quote',b)).json();
      const reply=await w.request('chat/send',{...b,id:quote.id,maximum:quote.maximum});
      assert.equal(reply.status,202);
      const r=await result('chat');
      assert.equal(r.result,'review',JSON.stringify(r));
      assert.deepEqual(r.reasons,['no_answer']);
      assert.deepEqual(amount(r,'answers','charged','usage_rows','holds','reserved_credits'),[1,null,0,0,quote.maximum]);
      assert(+r.platform_partial_scenario_usd>0);
      assert.equal(+r.platform_partial_scenario_usd,+r.estimated_subtotal_usd);
      assert.equal(r.unresolved_partial_scenario_usd,null);
      assert.equal(await balance(),b0);
    });
  });
  await isolated('a one-token disagreement or a different maximum requires review even when the debits agree',async()=>{
    const id=uuid();
    await startQuote(id);await answerQuote(id,6,1,{thoughts:0,cached:0});
    quoteCount(id);await drain();
    instrument()({source:'chat',model:core,reference:id,action:'chat',budget:0})({outcome:'output',data:usage(1016,30,0,0)});
    assert.equal((await result('chat')).result,'matched');
    await query('update billing_chat_requests set cached_tokens=1 where quote_id=$1',[id]);
    assert.equal((await result('chat')).result,'review');
    await query('update billing_chat_requests set cached_tokens=0,max_credits=7 where quote_id=$1',[id]);
    assert.equal((await result('chat')).result,'review');
  });
  await isolated('both index paths separate an HTTP rejection, invalid data and unknown delivery, without fabricated token counts',async()=>{
    const config={GEMINI_API_KEY:'one',GEMINI_EMBEDDING_API_KEY:'two'};
    for(const reply of [()=>new Response(sample,{status:429}),()=>Response.json({}),()=>{throw Error(sample);}]){
      const provider=createBookProvider(config,async()=>reply(),instrument(owner,'query'));
      await assert.rejects(provider.query(sample,new AbortController().signal),e=>!e.message.includes(sample));
      await drain();
    }
    for (const provider of [()=>new Response(sample,{status:429}),()=>({})]) {
      await harness({provider},async w=>{
        const res=await w.request('chat/embeddings',{texts:[sample],task:'query'});
        assert.equal(res.status,503);
        assert(!(await res.text()).includes(sample));
        assert.equal(w.sent.length,1);
      });
    }
    const totals=await query(daily);
    assert.equal(totals.length,2);
    for(const row of totals){
      const unknown=row.source==='query'?1:0;
      assert.deepEqual(amount(row,'failed','invalid','unknown_outcome','unknown_calls','input_tokens','standard_usd'),[1,1,unknown,2+unknown,null,null]);
    }
    assert.equal(await value('select count(*) from credit_usage_allocations'),0);
  });
}



async function coverageChecks(){
  await isolated('independent dispatch totals detect failed writes, lost acknowledgements, sampling and UTC boundaries',async()=>{
    Date.now=()=>Date.UTC(2026,11,31,23,59,59);
    const run=async(writer,state=output)=>{
      instrument(owner,undefined,undefined,writer)(tag)(state);
      await drain();
    };
    const window={from:'2026-12-31',until:'2027-01-01',complete:true};
    async function measure(options={}){
      const grouped=new Map();
      for(const {day,source,state} of metrics){
        const key=day+source+state;
        const row=grouped.get(key)??{day,source,state,count:0};
        row.count++;
        grouped.set(key,row);
      }
      return compareCoverage({...window,daily:await query(daily),counters:[...grouped.values()],...options});
    }
    assert.equal((await measure()).result,'waiting');
    await run(rpc);
    const retry=async(user,rows)=>{
      await rpc(user,rows);
      if (metrics.filter(m=>m.state==='retry').length===0)throw Error(sample);
      return true;
    };
    await run(retry);
    const ok=await measure();
    assert.equal(ok.result,'matched');
    assert.deepEqual(amount(ok.rows[0],'expected','confirmed','unconfirmed','retry','received','delta'),[2,2,0,1,2,0]);
    assert.equal((await measure({complete:false})).result,'unverified');
    assert.equal((await measure({counters:[]})).rows[0].result,'check_extra');
    await run(async(user,rows)=>{await rpc(user,rows);throw Error(sample);});
    assert.equal((await measure()).rows[0].result,'check_ack');
    const attempts=metrics.filter(m=>m.state==='retry').length;
    await run(async()=>false);
    assert.equal(metrics.filter(m=>m.state==='retry').length,attempts,'explicit refusal never retried');
    Date.now=()=>Date.UTC(2027,0,1);
    await run(rpc);
    const incomplete=await measure();
    assert.equal(incomplete.result,'review');
    assert.deepEqual(amount(incomplete.rows[0],'expected','confirmed','unconfirmed','retry','received','delta'),[4,2,2,2,3,-1]);
    assert.equal(incomplete.rows[0].result,'check_missing');
    assert.equal((await measure({from:'2027-01-01',until:'2027-01-02'})).result,'matched');
    assert(!JSON.stringify(incomplete).includes(sample));
    await assert.rejects(measure({daily:[{result:'check_environment'}]}));
    await assert.rejects(measure({counters:[{day:'2026-12-31',source:'sdk',state:'expected',count:1,user:owner}]}));
  });
  await isolated('duplicate begin counts do not manufacture another debit or attach a past job',async()=>{
    const f=instrument();
    f.bookCount(core)(598);
    f.bookResult({state:'settled',job:uuid()});
    const r=await result('book');
    assert.deepEqual(r.reasons,['no_dispatch']);
    assert.equal(r.result,'no_debit');
    assert.equal(await value('select reference_id from cost_audit_056.receipts'),null);
    assert.deepEqual(amount(r,'cost_calls','preflights','reserved_credits','charged'),[0,1,null,null]);
  });
}



async function browserChecks(){
  const video = await (await import('./video-credit-browser.mjs')).videoBrowser();
  try {
    for(const mobile of [true,false])for(const label of ['INITIATE','RESUME','REGENERATE']){
      await isolated('duration and playback with new requests disabled for Ultra and 1080p, '+label+' '+(mobile?'mobile':'desktop'),async()=>{
        const b=await balance();
        await harness({provider:()=>assert.fail('unexpected dispatch')},async w=>{
          await video.exercise({label,mobile,availability:true},w.request);
          assert.deepEqual([w.sent.length,w.posted.length,w.writes.length,await balance()],[0,0,0,b]);
        });
      });
    }
    for(const [label,cash,charged,mobile,expireScene] of [
      ['RESUME',194,0,false],['RESUME',195,195,true],['RESUME',359,195,false],
      ['RESUME',359,0,true,true],
      ['INITIATE',195,0,true],['INITIATE',196,0,true],['INITIATE',197,197,false],
      ['REGENERATE',195,0,true],['REGENERATE',196,0,false],['REGENERATE',359,197,true],
    ]) await isolated('Core clip '+label+' wallet '+cash+' on '+(mobile?'mobile':'desktop'),async()=>{
      await query("insert into usage_logs(action,user_id,usage_id,credits_cost) values('fixture',$1,gen_random_uuid(),$2)",[owner,500-cash]);
      const provider=(path,b)=>{
        if(path.endsWith(':countTokens'))return {totalTokens:2500};
        if(path.endsWith(':generateContent'))return answer(usage(2500,60,0,0),'Synthetic scene');
        if(path.endsWith('/tasks')){
          assert.deepEqual([b.duration,b.resolution,b.ratio,b.generate_audio],[5,'720p','16:9',true]);
          assert.equal(b.content.length,1);
          assert.equal(b.content[0].type,'text');
          assert.equal(b.content[0].text.split('\n')[0],label==='RESUME'?'Paid scene':'Synthetic scene');
          assert.match(b.content[0].text,/Only natural ambient sounds synchronized with the scene/);
          assert.match(b.content[0].text,/No dialogue, narration, singing or music/);
          return {id:'privateTask'};
        }
        assert(path.endsWith('/tasks/privateTask'));
        return {status:'succeeded',content:{video_url:'https://example.invalid/asset'},duration:5,resolution:'720p',
          usage:{total_tokens:108000,completion_tokens:108000},framespersecond:24};
      };
      await harness({provider,settings:mobile?cfg:active},async w=>{
        await video.exercise({label,cash,charged,mobile,expireScene},w.request);
        assert.equal(await balance(),cash-charged);
        assert.equal(await value('select count(*) from credit_reservations where user_id=$1',[owner]),0);
        assert.equal(w.sent.filter(s=>s.pathname.endsWith(':generateContent')).length,Number(charged===197));
        assert.equal(w.posted.filter(s=>s.action==='videoSeedance').length,Number(charged>0));
      });
    });
  } finally { await video.close(); }
  const {exerciseBrowser}=await import('./chat-retrieval/cost-browser.mjs');
  for(const prepared of [true,false]){
    let comparison;
    for(const observed of [false,true]) {
      const name=(prepared?'053 prepared':'older local index')+' with 056 '+(observed?'on':'off');
      await isolated('offline browser, two questions, double click, daily limit and no persistence, '+name,async()=>{
        let preparing=prepared;
        const embedding={values:[1,...Array(767).fill(0)]};
        const provider=(path,p)=>{
          if(path.endsWith(':countTokens'))return {totalTokens:p.generateContentRequest?(preparing?27000:1016):p.contents.length*260};
          if(path.endsWith(':generateContent'))return preparing ?
            answer(usage(27000,1100,0),JSON.stringify({title:sample,author:'Test',chapters:[{id:1,title:'The coast'}]})):
            answer(usage(1016,30,0,0),'public result');
          if(path.endsWith(':embedContent'))return {embedding,usageMetadata:{promptTokenCount:20}};
          assert(path.endsWith(':batchEmbedContents'));
          return {embeddings:p.requests.map(()=>embedding),usageMetadata:{promptTokenCount:p.requests.length*200}};
        };
        await harness({settings:observed?active:cfg,provider},async w=>{
          let bookId=uuid();
          if(prepared) {
            const client=createPreparedBookClient((u,action,body)=>w.request('book-preparation/'+action,body));
            const file={content:'The blue lighthouse sends a signal. '.repeat(4200),sourceKind:'text',isText:true,mimeType:'text/plain'};
            const signal=new AbortController().signal,job=await client.prepare(owner,file,signal,()=>{});
            const entry={book:job.structure,fileContext:file,uploadDate:Date.now()};
            await job.commit(entry,signal);
            bookId=job.structure.id;
            preparing=false;
          }
          const b0=await balance(),before=w.sent.length;
          const run=await exerciseBrowser({owner,bookId,prepared,model:ultra,observed,fillBudget:w.fillBudget,
            call:async(user,path,body,token)=>{
              assert.equal(user,owner);
              const res=await w.request(path,body,token?{'X-Db-Retrieval':token}:{});
              return {code:res.status,data:await res.json(),hint:res.headers.get('X-Db-Retrieval')??undefined};
            }});
          const state={charged:run.charged,delta:b0-await balance(),sent:w.sent.slice(before).map(s=>s.pathname)};
          assert.equal(state.delta,state.charged);
          assert.equal(await value("select count(*) from usage_logs where action='chat'"),2);
          assert.equal(await value("select count(*) from credit_reservations"),0);
          if (!observed){
            comparison=state;
            assert.equal(await receiptCount(),0);
          } else {
            assert.deepEqual(state,comparison);
            const chat=(await query(operations)).filter(r=>r.kind!=='book');
            assert.equal(chat.length,2,JSON.stringify(chat));
            assert(chat.every(r=>r.kind==='chat' && r.result==='matched' && +r.answers===1),JSON.stringify(chat));
            assert.equal(chat.reduce((s,r)=>s+Number(r.searches),0),run.attempts);
            assert.equal(chat.reduce((s,r)=>s+Number(r.charged),0),run.charged);
          }
        });
      });
    }
  }
}

try{await main();}
catch(e){console.error(e.message,e.detail||'',e.where||'',e.stack?.split('\n').filter(x=>!x.includes('base64,')).slice(1,5));process.exitCode=1;}
finally{console.info=savedInfo;globalThis.fetch=savedFetch;await db.close();}
