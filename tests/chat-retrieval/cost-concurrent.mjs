// Use only the fresh PostgreSQL cluster started by book-analysis/concurrent.mjs.
// Only synthetic data, no external connections, deployment or credentials.
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {readFileSync,realpathSync} from 'node:fs';
import {setTimeout as delay} from 'node:timers/promises';
import {build} from 'esbuild';
import pg from 'pg';
import {fixture,migrations} from '../billing-schema.mjs';

const host=process.argv[2];
assert.match(host,/^\/tmp\/dbk-testpg\.[a-zA-Z0-9]+\/data$/);
assert.equal(realpathSync(host),host);
const create=()=>new pg.Client({host,port:55472,user:'offline_qa',database:'postgres',ssl:false,
  connectionTimeoutMillis:4000,statement_timeout:15000});
const a=create(),b=create();
const file=path=>readFileSync(path,'utf8');
const first=async(db,sql,args=[])=>Object.values((await db.query(sql,args)).rows[0])[0];
const prefix='sql/_audit/billing_055_staging_';
const link=(c,id,op)=>first(c,'select public.billing_record_retrieval_event($1,$2,$3,$4)',[owner,op,id,'attempt']);
const owner=randomUUID(),key='a'.repeat(64);
try {
  await a.connect();await b.connect();
  assert.notEqual(a.processID,b.processID);
  for(const c of [a,b]){
    assert.equal(await first(c,'show listen_addresses'),'');
    assert.equal(await first(c,'show data_directory'),host);
    assert.equal(await first(c,"select current_setting('qa.book_sandbox',true)"),'offline');
    assert.equal(await first(c,"select to_regclass('public.usage_logs')"),null);
  }
  await a.query('create role postgres');
  await a.query(fixture);
  const version=Number(await first(a,'show server_version_num'));
  for(const f of [...migrations,'sql/053_book_preparation.sql']){
    let s=file(f).replace('CREATE SCHEMA public;', 'CREATE SCHEMA IF NOT EXISTS public;');
    if(f==='schema.sql' && version<170000)s=s.replace('SET transaction_timeout = 0;', '');
    await a.query(s);
    if(f==='schema.sql')await a.query('reset search_path; set row_security=on; set check_function_bodies=true;');
  }
  await a.query("insert into auth.users(id) values ($1)",[owner]);
  await a.query("insert into billing_events(account_scope,livemode,event_id,event_type,object_id,state) values ('offline',false,$1,'local_case','offline','processed')",[randomUUID()]);
  await a.query(file('sql/054_ai_cost_receipts.sql'));
  const check=async name=>{
    await a.query('begin read only');
    try{return (await a.query(file(prefix+name+'.sql'))).rows;}finally{await a.query('rollback');}
  };
  const [before]=await check('before');
  assert.equal(before.ready,true);
  await a.query(file('sql/055_retrieval_cost_events.sql'));
  const [after]=await check('after');
  for(const field of ['private_table','worker_only','sandbox_only','no_debit_trigger'])assert.equal(after[field],true,field);
  assert.equal(Number(after.link_events),0);
  const result=await build({entryPoints:['worker/aiCost.ts'],format:'esm',platform:'node',write:false,bundle:true});
  const {makeCostReceipt}=await import('data:text/javascript;base64,'+Buffer.from(result.outputFiles[0].contents).toString('base64'));
  for(const mode of ['replay','conflicting','rollback']){
    const id=randomUUID();
    const proof={...makeCostReceipt({source:'query',action:'bookQuery',model:'gemini-embedding-2',reference:null},
      {outcome:'output',data:null,indexTokens:57},Date.now(),id),delivery_guard:false,video_key:null};
    assert.equal(await first(a,'select public.billing_record_ai_cost($1,$2::jsonb)',[owner,JSON.stringify(proof)]),true);
    await a.query('begin;set local role service_role;');
    await b.query('set role service_role');
    assert.equal(await link(a,id,key),true);
    const other=mode==='replay'?key:'b'.repeat(64);
    const contender=link(b,id,other);
    contender.catch(()=>{});
    // Prove both writes overlapped. Poll real lock ownership rather than using a fixed sleep.
    await a.query('reset role');
    let waiting=false;
    for(let i=0;i<150&&!waiting;i++){
      waiting=await first(a,'select pg_backend_pid()=any(pg_blocking_pids($1))',[b.processID]);
      if(!waiting)await delay(5);
    }
    assert.ok(waiting);
    await a.query(mode==='rollback'?'rollback':'commit');
    assert.equal(await contender,mode!=='conflicting');
    await b.query('reset role');
    assert.equal(await first(a,'select operation_key from ai_retrieval_events where event_id=$1',[id]),mode==='rollback'?other:key);
    console.log('PASS PostgreSQL',version,mode,'two connections, exactly one stored attempt');
  }
  const [summary]=await check('costs');
  assert.equal(summary.status,'no_quote_evidence');
  assert.equal(Number(summary.operations),2);
  assert.equal(Number(summary.retrieval_attempts),3);
  assert.equal(Number(summary.known_retrieval_usd),57*3*200/1e9);
  assert.equal(summary.verified_chat_credits,null);
  const [end]=await check('after');
  assert.equal(Number(end.link_events),3);
  for(const field of ['active_wallet_triggers','usage_rows','active_holds','allocations','bonus_balance','pack_balance'])
    assert.equal(end[field],before[field],field);
  console.log('PASS read-only checks, 3 retrieval attempts, no duplicate costs or wallet changes');
}finally{await Promise.allSettled([a.end(),b.end()]);}
