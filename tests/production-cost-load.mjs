// Run under tests/book-analysis/concurrent.mjs --cost-audit on a new socket-only
// PostgreSQL instance, or --pairs for just the Worker matrix in memory.
import assert from 'node:assert/strict';
import { readFileSync, realpathSync } from 'node:fs';
import { randomUUID as uuid, createHash } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { build } from 'esbuild';
import pg from 'pg';
import { fixture, migrations } from './billing-schema.mjs';
import { localWorker } from './fixtures/cost-audit-worker.mjs';
import { compareCoverage } from '../scripts/cost-audit-056-coverage.mjs';

const host=process.argv[2];
const portable=host==='--pairs';
if(!portable){
  assert.match(host,/^\/tmp\/dbk-testpg\.[a-zA-Z0-9]+\/data$/);
  assert.equal(realpathSync(host),host);
}
const file=path=>readFileSync(path,'utf8');
const dbs=portable?[new (await import('@electric-sql/pglite')).PGlite()]:Array.from({length:8},()=>new pg.Client({host,port:55472,user:'offline_qa',
  database:'postgres',ssl:false,connectionTimeoutMillis:5000,statement_timeout:30000}));
pg.types.setTypeParser(20,n=>{assert(Number.isSafeInteger(+n));return +n;});
pg.types.setTypeParser(1082,s=>s);
const [a,b=a]=dbs;
// waitUntil tasks may issue overlapping calls on the same connection in this
// mock. Queue per socket explicitly, while independent sockets still race.
const queues=new WeakMap();
const rows=(c,sql,params=[])=>{
  const op=(queues.get(c)??Promise.resolve()).then(async()=>(await c.query(sql,params)).rows);
  queues.set(c,op.then(()=>{},()=>{}));
  return op;
};
const query=(...args)=>rows(a,...args);
const get=async(c,...args)=>Object.values((await rows(c,...args))[0])[0];
const value=(...args)=>get(a,...args);
const rootQuery=sql=>portable?a.exec(sql):a.query(sql);
const readOnly=async sql=>{
  await rootQuery('begin read only');
  try {return await query(sql);}finally{await rootQuery('rollback');}
};
const cfg={...JSON.parse(file('wrangler.production.json')).vars,AI_COST_AUDIT_RELEASE:'off'};
const core='gemini-3.6-flash',ultra='gemini-3.1-pro-preview',vector='models/gemini-embedding-2';
const daily=file('sql/_audit/production_cost_056_daily.sql');
const operations=file('sql/_audit/production_cost_056_operations.sql');
const enc=v=>createHash('sha256').update(v).digest('hex');
const auditCfg=user=>{
  const opens=Date.now()-60000;
  return {...cfg,AI_COST_AUDIT_RELEASE:'056',[costWindow]:{owner:user,opens,closes:opens+7*86400000}};
};
const selectWindow=user=>query("insert into cost_audit_056.pilot(user_id,opens_at,closes_at) values($1,now()-interval '1 hour',now()+interval '167 hours') on conflict(singleton) do update set user_id=excluded.user_id",[user]);
const sample='privately held test words';
const bundle=await build({stdin:{resolveDir:process.cwd(),contents:
  'export {default as worker,RetrievalBudget} from "./worker/index"; export {productionCostObserver as observer,costWindow} from "./worker/productionCostAudit"; export {createPreparedBookClient} from "./services/preparedBookClient";'},
  platform:'node',bundle:true,format:'esm',write:false});
const {worker,RetrievalBudget,observer,costWindow,createPreparedBookClient}=await import(
  'data:text/javascript;base64,'+Buffer.from(bundle.outputFiles[0].contents).toString('base64'));
const report={scope:'offline_056',workers:{},concurrency:{},capacity:[]};
const emit=(name,obj)=>console.log('QA056 '+JSON.stringify({name,...obj}));
const savedFetch=globalThis.fetch, savedInfo=console.info;
const metrics=[];
const sum=(rs,k)=>rs.reduce((total,r)=>total+Number(r[k]||0),0);
const ms=n=>Number(n.toFixed(3));
const elapsed=at=>ms(performance.now()-at);
const stats=samples=>{
  const s=[...samples].sort((a,b)=>a-b),p=f=>ms(s[Math.ceil(s.length*f)-1]);
  return {n:s.length,median_ms:p(.5),p95_ms:p(.95),max_ms:p(1)};
};
const info=e=>{
  if(e?.event==='cost_audit_056'){
    assert.deepEqual(Object.keys(e).sort(),['day','event','source','state']);
    metrics.push(e);
  }
};
const rpc=(c,user,items)=>get(c,'select public.billing_record_cost_audit_056($1,$2::jsonb)',[user,JSON.stringify(items)]);
const balance=user=>value('select get_available_with_holds($1)',[user]);
const post=(user,n,action='initial')=>query(
  'insert into usage_logs(user_id,usage_id,action,credits_cost) values ($1,gen_random_uuid(),$2,$3)',[user,action,n]);
async function account(allowance=500,bonus=0,pack=0,plus=false){
  const user=uuid();
  await query('insert into auth.users(id) values ($1)',[user]);
  await selectWindow(user);
  await query("insert into profiles(id,first_seen_at,free_carried_over) values($1,now()-interval '2 months',$2)",[user,plus]);
  if(plus) await query(`insert into subscriptions(user_id,tier,status,stripe_subscription_id,current_period_start,current_period_end,
    pack_credits_balance,pack_credits_purchased) values ($1,'plus','active',$2,now()-interval '1 day',now()+interval '29 days',$3,$3)`,[user,'local_'+user,pack]);
  if(bonus) await query('insert into bonus_credits(user_id,balance) values ($1,$2)',[user,bonus]);
  const used=(plus?1000:500)-allowance;
  if(used) await post(user,used);
  assert.equal(await balance(user),allowance+bonus+pack);
  return user;
}
async function snapshot(user){
  const w=await value('select get_user_credits($1)',[user]);
  const debits=await query(`select l.action,l.credits_cost as charged,c.cost,c.allowance_used,c.bonus_used,c.pack_used,c.uncovered
    from usage_logs l left join credit_usage_allocations c on c.usage_log_id=l.id
    where l.user_id=$1 and action<>'initial' order by l.id`,[user]);
  for(const d of debits) {
    assert.equal(d.charged,d.cost);
    assert.equal(d.uncovered,0);
    assert.equal(d.cost,d.allowance_used+d.bonus_used+d.pack_used);
  }
  return {available:await balance(user),held:w.credits_held,used:w.credits_used,bonus:w.bonus_credits,pack:w.pack_credits,
    holds:await value('select count(*) from credit_reservations where user_id=$1',[user]),debits};
}
async function setup(){
  if(!portable)await Promise.all(dbs.map(c=>c.connect()));
  assert.equal(new Set(dbs.map(c=>c.processID)).size,dbs.length);
  for(const c of portable?[]:dbs){
    assert.equal(await get(c,'show listen_addresses'),'');
    assert.equal(await get(c,'show data_directory'),host);
    assert.equal(await get(c,"select current_setting('qa.book_sandbox',true)"),'offline');
    assert.equal(await get(c,"select to_regclass('public.usage_logs')"),null);
    await c.query("set lock_timeout='5s';set work_mem='32MB';set temp_file_limit='4GB';set max_parallel_workers_per_gather=0");
  }
  const version=Number(await value('show server_version_num'));
  report.postgres=version;
  if(!portable)await rootQuery('create role postgres');
  await rootQuery(fixture);
  for(const f of migrations){
    if(f.includes('/047b_')){
      const id=uuid();
      await query('insert into auth.users(id) values ($1)',[id]);
      await query('insert into profiles(id,first_seen_at,free_carried_over) values ($1,now(),true)',[id]);
      await query("insert into subscriptions(user_id,stripe_customer_id,tier,status,current_period_start) values ($1,'local','plus','active',now()-interval '1 day')",[id]);
      await post(id,116);
    }
    let sql=file(f).replace('CREATE SCHEMA public;', 'CREATE SCHEMA IF NOT EXISTS public;');
    if(f==='schema.sql'&&version<170000)sql=sql.replace('SET transaction_timeout = 0;', '');
    await rootQuery(sql);
    if(f==='schema.sql') await rootQuery('reset search_path;set row_security=on;set check_function_bodies=true;');
  }
  await rootQuery(file('sql/_rollout/053_book_preparation_production.sql'));
  assert((await readOnly(file('sql/_audit/production_cost_056_before.sql')))[0].compatible);
  await rootQuery(file('sql/_rollout/056_cost_audit_production.sql'));
  assert((await readOnly(file('sql/_audit/production_cost_056_after.sql')))[0].ready);
  emit('setup',{version,connections:dbs.length});
}

const tokens=(input,output,thought)=>({promptTokenCount:input,candidatesTokenCount:output,
  totalTokenCount:input+output+(thought??0),thoughtsTokenCount:thought});
const reply=(usageMetadata,text)=>({usageMetadata,candidates:[{finishReason:'STOP',content:{parts:[{text}]}}]});
const headers=(action,session='Translation#'+uuid())=>({'X-Db-Action':action,'X-Db-Usage-Id':uuid(),
  'X-Db-Session':session,'X-Db-Purpose':'page','X-Db-Book':encodeURIComponent(sample)});
const usageFixture=JSON.parse(file('tests/fixtures/metering/medium-staging.json')).batches;
const modes=['off','normal','lost','no_ack','missing'];
const templates={};
async function measureCoverage(mode) {
  const counters=metrics.map(({day,source,state})=>({day,source,state,count:1}));
  const inputs={from:'2020-01-01',until:'2050-01-01',counters,daily:await query(daily)};
  const {rows:groups,result}=compareCoverage({...inputs,complete:true});
  const t=Object.fromEntries(['expected','confirmed','retry','unconfirmed','received'].map(k=>[k,sum(groups,k)]));
  assert.equal(compareCoverage(inputs).result,'unverified');
  assert.equal(t.received,await value('select count(*) from cost_audit_056.receipts'));
  assert.equal(t.expected,t.confirmed+t.unconfirmed);
  assert.equal(t.received,mode==='missing'?0:t.expected);
  assert.equal(t.retry,['missing','no_ack','lost'].includes(mode)?t.expected:0);
  assert.equal(t.unconfirmed,['missing','no_ack'].includes(mode)?t.expected:0);
  assert.equal(result,mode==='off'?'waiting':t.unconfirmed?'review':'matched');
  return {...t,coverage:result};
}
async function pairedWorkers(){
  let reference;
  for (const mode of modes) {
    metrics.length=0;
    await rootQuery('begin');
    const owner=await account();
    const embedding={values:[1,...Array(767).fill(0)]};
    let stage='book',batch=0,polls=0;
    const provider=(path,p)=>{
      if(path.endsWith(':countTokens'))return {totalTokens:stage==='book'?(p.generateContentRequest?13922:23369):1539};
      if(path.endsWith(':batchEmbedContents'))return {embeddings:p.requests.map(()=>embedding),usageMetadata:{promptTokenCount:23369}};
      if(path.endsWith(':embedContent'))return {embedding,usageMetadata:{promptTokenCount:20}};
      if(path.endsWith('/tasks')){
        assert.deepEqual([p.duration,p.resolution,p.ratio,p.generate_audio],[5,'720p','16:9',true]);
        assert.match(p.content[0].text,/natural ambient sounds synchronized with the scene/);
        return {id:'example_task'};
      }
      if(path.endsWith('/tasks/example_task')){
        polls++;
        if(polls===1) return {status:'running'};
        return {status:'succeeded',duration:5,resolution:'720p',framespersecond:24,
          usage:{completion_tokens:108900,total_tokens:108900},content:{video_url:'https://example.invalid/video'}};
      }
      assert(path.endsWith(':generateContent'));
      if(stage==='book')return reply(tokens(13922,1710,0),JSON.stringify({title:sample,author:'Test',chapters:[{id:1,title:'Coast'}]}));
      if(stage==='translate'){
        assert.equal(p.generationConfig.thinkingConfig.thinkingLevel,'MEDIUM');
        const m=usageFixture[batch++];
        return reply(tokens(m.input,m.output,m.thought),'Test '+batch);
      }
      assert.equal(stage,'chat');
      return reply(tokens(1016,30),'Earlier result.');
    };
    const w=localWorker({worker,RetrievalBudget,query,value,dbOwner:owner,provider,
      settings:mode==='off'?cfg:auditCfg(owner),writeMode:mode});
    const checkpoints=[];
    const save=async label=>checkpoints.push({label,...await snapshot(owner)});
    const api=async (path,data,h)=>{
      const res=await w.request(path,data,h);
      assert.equal(res.status,200,path+' HTTP '+res.status);
      return res;
    };
    try {
      const client=createPreparedBookClient((u,action,body)=>w.request('book-preparation/'+action,body));
      const book={content:'One long coastal survey. '.repeat(40000).slice(0,911089),sourceKind:'text',isText:true,mimeType:'text/plain'};
      const signal=new AbortController().signal,progress=[];
      const j=await client.prepare(owner,book,signal,(n,total)=>progress.push([n,total]));
      assert.equal(j.state,'prepared');
      assert.equal(progress.at(-1)[1],10);
      await save('before book commit');
      for(let n=0;n<2;n++)await j.commit({book:j.structure,fileContext:book,uploadDate:Date.now()},signal);
      await save('book');
      assert.equal(await balance(owner),474);
      const [ref]=await query('select book_id as "bookId",source_digest as source,revision,profile from book_preparations where user_id=$1',[owner]);
      stage='translate';
      const session='Translation#'+uuid(),answers=[];
      for (const item of usageFixture){
        const res=await api('gemini/v1beta/models/'+ultra+':generateContent',
          {contents:[{parts:[{text:'@@DBP@@'+JSON.stringify({k:'passage',v:{lang:'French',passage:'Source.',tokenPrefix:'P'}})}]}]},
          headers('translate',session));
        answers.push(await res.text());
        await save('translation '+answers.length);
        assert.equal(w.posted.at(-1).credits_cost,item.posted);
      }
      stage='chat';
      const search=async()=>{
        const result=await api('book-preparation/query',{...ref,question:'Where is it?'});
        assert.equal((await result.json()).vector.length,768);
        const token=result.headers.get('X-Db-Retrieval');
        return token?{'X-Db-Retrieval':token}:{};
      };
      const body={model:core,source:{bookId:ref.bookId,hash:'local-fixture',extractor:'v1'},book:sample,
        contents:[{role:'user',parts:[{text:sample}]},{role:'model',parts:[{text:'Earlier.'}]},{role:'user',parts:[{text:'Question?'}]}]};
      const quote=async()=> (await (await api('chat/quote',body,await search())).json());
      const q=await quote();
      assert.equal(q.maximum,6);
      await save('quote');
      const sent=await (await api('chat/send',{...body,id:q.id,maximum:q.maximum})).json();
      assert.equal(sent.charged,1);
      assert(JSON.stringify(sent).includes('Earlier result.'));
      const repeated=await (await api('chat/send',{...body,id:q.id,maximum:q.maximum})).json();
      assert.equal(repeated.charged,1);
      await save('settled and replayed');
      const cancel=await quote();
      const stopped=await (await api('chat/cancel',{id:cancel.id})).json();
      assert.equal(stopped.charged,0);
      await search(); // user left after search, with no quote
      await save('cancelled and no quote');
      assert.equal(await balance(owner),462);
      stage='video';
      const h=headers('videoSeedance','Video generation#'+uuid());
      await api('seedance/generate',{prompt:sample,duration:5,resolution:'720p'},h);
      const statuses=[];
      for(let n=0;n<5;n++){
        const r=await (await api('seedance/poll',{taskId:'example_task'},h)).json();
        statuses.push(r.status);
        await save('poll '+n);
      }
      const end=checkpoints.at(-1);
      assert.deepEqual(end.debits.map(d=>d.charged),[26,6,5,1,195]);
      assert.deepEqual([end.available,end.holds,end.held],[267,0,0]);
      const state={answers,progress,title:j.structure.title,statuses,checkpoints,answer:sent.charged,
        providerCalls:w.sent.map(x=>x.pathname)};
      if(mode==='off')reference=state;
      else assert.deepEqual(state,reference);
      const coverage=await measureCoverage(mode);
      const reportRows=await query(operations);
      const verified=mode!=='off'&&mode!=='missing';
      if(verified){
        assert.equal(sum(reportRows,'observations'),coverage.received);
        assert.equal(sum(reportRows,'charged'),233);
        assert.equal(sum(reportRows,'allocated'),233);
        assert.equal(sum(reportRows,'usage_rows'),5);
        assert.equal(reportRows.filter(r=>r.result==='no_quote').length,1);
        assert.equal(reportRows.filter(r=>r.result==='review').length,0);
        assert(!JSON.stringify(reportRows).includes(owner));
        assert(!JSON.stringify(w.writes).includes(sample));
      }else assert.equal(reportRows[0].result,'waiting');
      assert(w.traces.every(t=>t.requests<=50));
      const peaks={};
      for(const t of w.traces) {
        const path=t.path.replace(/^gemini.*/,'translate');
        peaks[path]=Math.max(peaks[path]||0,t.requests);
      }
      if(mode==='normal') {
        for(const packet of w.writes)for(const r of packet) templates[r.source]??=r;
        assert(templates.query && templates.quote_count && templates.chat && templates.sdk);
      }
      report.workers[mode]={...coverage,checks:checkpoints.length,account_debits:end.debits.map(d=>d.charged),
        charged:500-end.available,provider_calls:w.sent.length,subrequests_peak:Math.max(...Object.values(peaks)),peaks,
        no_quote:reportRows.filter(r=>r.result==='no_quote').length,writes:w.writes.length,
        max_packet:Math.max(0,...w.writes.map(x=>x.length)),holds:end.holds};
      emit('worker_'+mode,report.workers[mode]);
    } finally {w.close();await rootQuery('rollback');}
  }
}


// All races use independent PostgreSQL connections. Only the control below
// can issue both a wallet RPC and a receipt RPC. Production keeps them apart.
const quote=(u,q,limit=6)=>value("select billing_chat_quote($1,$2,repeat('a',64),$3,'offline',1539,2048,$4)",[u,q,core,limit]);
const dispatch=(c,u,q,max=6)=>get(c,"select billing_chat_start($1,$2,repeat('a',64),$3)",[u,q,max]);
const done=(c,u,q,amount=1)=>get(c,'select billing_chat_finish($1,$2,$3)',[u,q,
  {outcome:'measured',input:1016,output:30,supplier:875,extra:0,credits:amount}]);
const stop=(c,u,q)=>get(c,'select billing_chat_status($1,$2,true)',[u,q]);
const remove=async user=>{
  // Follow the application's explicit non-cascading deletions for the
  // populated fixture tables. The new receipts must cascade by themselves.
  await query('delete from usage_logs where user_id=$1',[user]);
  await query('delete from bonus_credits where user_id=$1',[user]);
  await query('delete from auth.users where id=$1',[user]);
  assert.equal(await value('select count(*) from cost_audit_056.receipts where user_id=$1',[user]),0);
};
function chatRows(q,limit=6){
  // Copy the projected fields from the actual Worker above, never its IDs.
  const key=enc(uuid());
  return ['query','quote_count','chat'].map(source=>{
    const r={...templates[source],attempt_id:uuid()};
    if(source!=='chat')r.group_key=key;
    if(source!=='query')r.reference_id=q;
    if(source==='quote_count')r.quoted_limit=limit;
    return r;
  });
}
async function walletCases(enabled){
  const list=[];
  const keep=async(user,name,holding,credits,expected)=>{
    const state=await snapshot(user);
    assert.equal(state.holds,0,name);
    assert.equal(state.held,0,name);
    assert.equal(state.available,expected,name);
    assert.deepEqual(state.debits.map(d=>d.charged),credits,name);
    const rr=await readOnly(operations);
    if(enabled) {
      assert.equal(sum(rr,'charged'),sum(state.debits.filter(r=>r.action==='chat'),'charged'),name);
      if(name==='renewal')assert.equal(sum(rr,'previous_period_rows'),1);
      if(name==='late')assert.equal(rr[0].result,'review');
    }else assert.equal(rr[0].result,'waiting');
    list.push({name,holding,...state});
    await remove(user);
  };
  for(const kind of ['duplicate','renewal','late','cancel','low','cap','abandoned']){
    const user=kind==='renewal'?await account(50,20,30,true):kind==='low'?await account(5):await account(100,0,0,true);
    const q=uuid(),limit=kind==='renewal'?92:6;
    const entries=chatRows(q,limit);
    const issued=await quote(user,q,limit);
    if(kind==='low')entries[1].decision='insufficient';
    if(enabled)await rpc(b,user,entries.slice(0,2));
    if(kind==='low'){
      assert.equal(issued.state,'insufficient');
      assert.equal((await dispatch(b,user,q)).state,'unknown');
      await keep(user,kind,0,[],5);
      continue;
    }
    assert.equal(issued.state,'quoted');
    if(kind==='cancel'){
      // Cancel gets the row lock first. A second device cannot start it.
      await a.query('begin');
      assert.equal((await stop(a,user,q)).state,'released');
      const pending=dispatch(b,user,q);
      await a.query('commit');
      assert.equal((await pending).state,'released');
      await keep(user,kind,0,[],100);
      continue;
    }
    if(kind==='abandoned'){
      await query("update billing_chat_requests set valid_until=now()-interval '1 second' where quote_id=$1",[q]);
      assert.equal((await dispatch(b,user,q)).state,'requote');
      await keep(user,kind,0,[],100);
      continue;
    }
    const results=await Promise.all(dbs.map(c=>dispatch(c,user,q,limit)));
    assert.equal(results.filter(r=>r.dispatch).length,1);
    const pre=await snapshot(user);
    assert.deepEqual([pre.held,pre.holds],[limit,1]);
    if(kind==='late'||kind==='renewal'){
      if(kind==='late'){
        await query("update credit_reservations set expires_at=now()-interval '1 second' where user_id=$1",[user]);
        await query("update billing_chat_requests set hold_until=now()-interval '1 second' where quote_id=$1",[q]);
      }
      await query(`update subscriptions set current_period_start=current_period_end,
        current_period_end=current_period_end+interval '1 month',paid_invoice_id='in_local_2' where user_id=$1`,[user]);
      if(kind==='renewal'){
        assert.equal(await balance(user),1008);
        await post(user,1020,'competing');
        assert.equal(await balance(user),0);
      }
    }
    if(kind==='duplicate'){
      const v=await stop(b,user,q); // stopping the wait cannot revoke already dispatched work
      assert.equal(v.state,'running');
    }
    const amount=kind==='renewal'?89:kind==='cap'?9:1;
    const charge=kind==='late'?0:Math.min(amount,limit);
    const jobs=dbs.map(c=>done(c,user,q,amount));
    if(enabled)jobs.push(rpc(a,user,[entries[2]]));
    const settled=await Promise.all(jobs);
    assert(settled.slice(0,dbs.length).every(r=>r.charged===charge));
    if(kind==='renewal'){
      const d=(await snapshot(user)).debits.at(-1);
      assert.deepEqual([d.allowance_used,d.bonus_used,d.pack_used],[50,12,27]);
      await keep(user,kind,pre.held,[1008,89],3);
    }else if(kind==='late'){
      await keep(user,kind,pre.held,[],1000);
    }else await keep(user,kind,pre.held,[charge],100-charge);
  }
  return list;
}
async function repairCase(enabled){
  const user=await account();
  const plan={source:enc(sample),edition:enc('edition'),coverage:enc('coverage'),revision:enc('revision'),
    fingerprint:enc('offline'),profile:'text-v2-768-s1',extractor:'test',kind:'text',
    sizes:[2,1],analysisCap:8,indexCap:1,indexTokens:10000};
  const j=await value('select book_prepare_begin($1,$2,$3)',[user,plan,sample]);
  assert(j.dispatch);
  const pending=[];
  const f=observer(enabled?auditCfg(user):cfg,user,{waitUntil:p=>pending.push(p)},(u,rs)=>rpc(b,u,rs));
  f?.({source:'structure',model:core,action:'analyzeBookStructure',reference:j.job,budget:0})(
    {outcome:'output',data:reply({...tokens(1484,386,0),cachedContentTokenCount:0},'OK')});
  await value('select book_prepare_structure($1,$2,$3,$4)',[user,j.job,j.lease,
    {structure:{id:j.bookId,title:sample,chapters:[{title:'Part'}]},receipt:{input:1484,output:386,credits:2,cached:0}}]);
  async function block(ordinal,repair){
    const all=await Promise.all(dbs.map(c=>get(c,'select book_prepare_claim($1,$2,$3,null,$4)',[user,j.job,ordinal,repair])));
    const claims=all.filter(r=>r.dispatch);
    assert.equal(claims.length,1);
    const count=plan.sizes[ordinal-1],body=Buffer.alloc(3072*count,1);
    f?.({source:repair?'repair':'index',model:vector,action:'bookIndex',reference:j.job,ordinal})
      ({outcome:'output',indexTokens:650*count});
    return value('select book_prepare_store($1,$2,$3,$4)',[user,j.job,claims[0].lease,
      {ordinal,count,revision:plan.revision,tokens:650*count,checksum:enc(body),body:body.toString('base64')}]);
  }
  await block(1,false);
  await query("update book_preparations set deadline=clock_timestamp()+interval '20 seconds' where job=$1",[j.job]);
  const commits=await Promise.all(dbs.map(c=>get(c,'select book_prepare_commit($1,$2,$3)',[user,j.job,{}])));
  assert(commits.every(r=>r.state==='analysis_only' && r.charged===2));
  const before=await snapshot(user);
  assert.equal((await block(2,true)).state,'settled');
  await Promise.all(pending);
  const after=await snapshot(user);
  assert.deepEqual(after,before);
  assert.equal(after.available,498);
  if(enabled){
    const rr=await readOnly(operations);
    assert.equal(rr.find(r=>r.kind==='repair').result,'no_debit');
    assert.equal(sum(rr,'charged'),2);
  }
  await remove(user);
  return after;
}
async function races(){
  const control=await walletCases(false);
  const observed=await walletCases(true);
  assert.deepEqual(observed,control);
  const repair=await repairCase(false);
  assert.deepEqual(await repairCase(true),repair);
  if(portable){
    emit('sequential_lifecycle',{pairs:control.length+1,parity:true});
    return;
  }
  const u=await account(),v=await account();
  await selectWindow(u);
  const replay=(user,entry)=>Promise.all(dbs.map(c=>rpc(c,user,[entry])));
  let replays=0;
  for(let i=0;i<32;i++){
    const item=chatRows(uuid())[2];
    assert((await replay(u,item)).every(Boolean));
    replays+=dbs.length;
    if(!i){
      assert.equal(await rpc(a,v,[item]),false);
      await assert.rejects(rpc(a,u,[{...item,elapsed_ms:item.elapsed_ms+1}]),/Conflicting 056 replay/);
      await assert.rejects(rpc(b,u,[chatRows(uuid())[0],{...item,book:sample}]),/Invalid 056 fields/);
    }
  }
  assert.equal(await value('select count(*) from cost_audit_056.receipts'),32);
  const item=chatRows(uuid())[0];
  await a.query('begin');
  await rpc(a,u,[item]);
  const waiting=rpc(b,u,[item]);
  await a.query('rollback');
  assert.equal(await waiting,true);
  assert.equal(await value('select count(*) from cost_audit_056.receipts'),33);
  assert.equal(await balance(u),500);
  // Delete races with an outstanding write. A late observation must not
  // recreate an account or leave detached data.
  await a.query('begin');
  await remove(u);
  const late=rpc(b,u,[chatRows(uuid())[2]]);
  await a.query('commit');
  assert.equal(await late,false);
  assert.equal(await value('select count(*) from cost_audit_056.receipts'),0);
  await remove(v);
  report.concurrency={connections:dbs.length,pairs:control.length+1,parity:true,replays,unique:32,conflicts:2,
    concurrent_rollback:true,late_write_after_deletion:'rejected',orphan_receipts:0,
    cases:control.map(({name,holding,available,debits})=>({name,holding,available,
      allocation:debits.map(d=>[d.allowance_used,d.bonus_used,d.pack_used])})),
    repair_cost:repair.debits[0].charged,repair_increment:0};
  emit('races',report.concurrency);
}



// Time actual service-role RPCs against durable, indexed tables using Unix
// sockets. Do not include fixture construction, API latency or cloud costs.
async function writeBench(user){
  const before=await snapshot(user);
  const write=async (c,size)=>{
    const ref=uuid();
    const entries=Array.from({length:size},(_,i)=>({
      ...(size===1?templates.chat:i===size-1?templates.structure:templates.book_count),
      attempt_id:uuid(),reference_id:ref,
    }));
    const t=performance.now();
    assert.equal(await rpc(c,user,entries),true);
    return elapsed(t);
  };
  const run=async(workers,n,packet)=>{
    const samples=(await Promise.all(workers.map(async c=>{
      const times=[];
      for(let i=0;i<n;i++) times.push(await write(c,packet));
      return times;
    }))).flat();
    return stats(samples);
  };
  const result={};
  try {
    for (const c of dbs)await c.query('set role service_role');
    for (const c of dbs)await write(c,1);
    result.single=await run([a],180,1);
    result.concurrent=await run(dbs,60,1);
    result.max_batch=await run([a],40,33);
  }finally {
    for (const c of dbs)await c.query('reset role');
  }
  assert.deepEqual(await snapshot(user),before);
  const count=await value('select count(*) from cost_audit_056.receipts where user_id=$1',[user]);
  assert.equal(count,dbs.length+180+dbs.length*60+40*33);
  await remove(user);
  return result;
}
const receiptTable='cost_audit_056.receipts';
async function reportBench(days) {
  const expected=days*10000;
  // Consume all result columns inside the database. No private rows are
  // serialized across a network and the optimizer cannot prune report logic.
  const run=async(sql,check)=>{
    const t=performance.now();
    const records=await readOnly('with report as materialized ('+sql.trim().replace(/;$/,'')+') '+check);
    return {ms:elapsed(t),data:records[0]};
  };
  const results={};
  for (const [kind,sql,check] of [
    ['daily',daily,`select sum(received)::int n,count(distinct day_utc)::int days,
      count(*) filter(where result<>'observed')::int bad,sum(cost_calls)::int calls from report`],
    ['operations',operations,`select count(*)::int n, sum(observations)::int observations,sum(charged)::int charged,
      sum(allocated)::int allocated,count(*) filter(where result is distinct from 'matched')::int bad from report`],
  ]){
    const timings=[];
    const repeats=days===1?3:2;
    for(let i=0;i<repeats;i++){
      const measured=await run(sql,check);
      if(kind==='daily')assert.deepEqual(measured.data,{n:3*expected,days,bad:0,calls:2*expected});
      else assert.deepEqual(measured.data,{n:expected,observations:3*expected,charged:expected,allocated:expected,bad:0});
      timings.push(measured.ms);
    }
    results[kind+'_ms']=timings;
    emit('report',{days,kind,ms:timings});
  }
  return results;
}

// Each Free balance lookup also checks for pre-047b usage. The baseline
// schema has no matching index. Keep the normal query plans for measurements,
// and test a temporary, partial index separately inside a rolled-back trial.
const seedIndex=`create index qa056_seed_only on public.usage_logs(user_id,created_at)
  where wallet_version=1`;
async function legacyProbe(days){
  const user=await value('select u from qa_owners where n=0');
  const available=500-10*days;
  const run=async()=>{
    const [record]=await query(`explain (analyze,buffers,format json)
      select coalesce(sum(credits_cost),0) from public.usage_logs
      where user_id=$1 and created_at >= now()-interval '2 months' and wallet_version=1`,[user]);
    const plan=record['QUERY PLAN'][0].Plan;
    assert.equal(await balance(user),available);
    const reads=[];
    for(let i=0;i<15;i++){
      const t=performance.now();
      assert.equal(await balance(user),available);
      reads.push(elapsed(t));
    }
    return {scan:plan.Plans[0]['Node Type'],buffers:plan['Shared Hit Blocks']+plan['Shared Read Blocks'],
      wallet:stats(reads)};
  };
  const base=await run();
  let trial;
  await rootQuery('begin');
  try{
    await rootQuery(seedIndex);
    trial=await run();
  }finally{await rootQuery('rollback');}
  assert.equal(await value("select to_regclass('public.qa056_seed_only')"),null);
  assert.equal(await balance(user),available);
  const result={days,base,trial,available,rolled_back:true};
  emit('legacy_read',result);
  return result;
}

async function volume(){
  await rootQuery("set statement_timeout='140s'");
  // Build normal settled 051 rows and their real wallet allocations. Generate
  // 056 data from one actual set of projected fields, bulk-loaded for the
  // storage test only. No triggers or constraints are disabled.
  assert.equal(await value('select count(*) from cost_audit_056.receipts'),0);
  await rootQuery(`create temporary table qa_owners as select n,gen_random_uuid() u from generate_series(0,999) n;
    insert into auth.users(id) select u from qa_owners;
    insert into profiles(id,first_seen_at,free_carried_over) select u,now()-interval '2 months',false from qa_owners;
    create temporary table qa_cases(u uuid,q uuid,id uuid,at_utc timestamptz);
    create temporary table qa_fields as select * from cost_audit_056.receipts limit 0;`);
  const payload=[templates.query,templates.quote_count,templates.chat];
  await query(`insert into qa_fields select * from jsonb_populate_recordset(null::cost_audit_056.receipts,$1::jsonb)`,
    [JSON.stringify(payload)]);
  const fields=await query(`select attname from pg_attribute where attrelid='cost_audit_056.receipts'::regclass
    and attnum>0 and not attisdropped order by attnum`);
  const substitutions={user_id:'s.u',attempt_id:'gen_random_uuid()',
    started_at:`s.at_utc+case f.source when 'query' then interval '0' when 'quote_count' then interval '1 second' else interval '2 seconds' end`,
    received_at:"s.at_utc+interval '3 seconds'",
    group_key:"case when f.source<>'chat' then repeat(replace(s.q::text,'-',''),2) end",
    reference_id:"case when f.source<>'query' then s.q end"};
  const columns=fields.map(({attname})=>{
    assert.match(attname,/^[a-z_]+$/);
    return substitutions[attname]??('f."'+attname+'"');
  });
  const insert='insert into cost_audit_056.receipts select '+columns.join(',')+' from qa_cases s cross join qa_fields f';
  const at=performance.now();
  // 1,000 synthetic active readers. 10 successful questions per reader
  // per day, 300 credits in total per account. The accelerated loader only
  // changes how the legacy lookup finds rows. Drop the helper before timings.
  for(let day=1;day<=30;day++){
    if(day===2)await rootQuery(seedIndex);
    await rootQuery('truncate qa_cases');
    await query(`insert into qa_cases select u,gen_random_uuid(),gen_random_uuid(),
      timestamptz '2026-12-01 00:00:00+00'+($1::int-1)*interval '1 day'+(n*10+j)*interval '8 seconds'
      from qa_owners cross join generate_series(0,9) j order by n,j`,[day]);
    await rootQuery(`insert into billing_chat_requests(quote_id,usage_id,user_id,model,price_version,input_budget,output_budget,
      max_credits,state,created_at,valid_until,hold_until,finished_at,input_tokens,output_tokens,
      cached_tokens,thought_tokens,measured,charged,supplier_microusd,extra_microusd)
      select s.q,s.id,s.u,f.model,'offline',1539,2048,6,'settled',s.at_utc,s.at_utc+interval '2 minutes',
      s.at_utc+interval '10 minutes',s.at_utc+interval '3 seconds',f.input_tokens,f.output_tokens,
      f.cached_tokens,f.thought_tokens,1,1,875,0 from qa_cases s cross join qa_fields f where f.source='chat'`);
    await rootQuery(`insert into usage_logs(user_id,usage_id,action,model,session_id,input_tokens,output_tokens,tokens_used,credits_cost,cost_cents,created_at)
      select s.u,s.id,'chat',f.model,'Chat#'||s.id,f.input_tokens,f.output_tokens,
      f.input_tokens+f.output_tokens,1,0,s.at_utc+interval '3 seconds' from qa_cases s cross join qa_fields f where f.source='chat'`);
    await rootQuery(insert);
    if(day%5===0)emit('seed',{days:day,elapsed_ms:elapsed(at)});
    if(day===1||day===30){
      if(day===30)await rootQuery('drop index public.qa056_seed_only');
      assert.equal(await value("select to_regclass('public.qa056_seed_only')"),null);
      await rootQuery('analyze cost_audit_056.receipts;analyze usage_logs;analyze billing_chat_requests;analyze credit_usage_allocations;');
      const [storage]=await query(`select count(*)::int as receipts,round(avg(pg_column_size(r)),1)::float8 as mean_tuple_bytes,
        pg_table_size($1) as table_bytes,pg_indexes_size($1) as index_bytes,
        pg_total_relation_size($1) as total_bytes from cost_audit_056.receipts r`,[receiptTable]);
      assert.equal(storage.receipts,day*30000);
      assert.equal(storage.total_bytes,storage.table_bytes+storage.index_bytes);
      const line={days:day,...storage,bytes_per_receipt:ms(storage.total_bytes/storage.receipts)};
      emit('storage',line);
      Object.assign(line,await reportBench(day));
      line.rpc=await writeBench(await account());
      assert.equal(await value('select count(*) from cost_audit_056.receipts'),day*30000);
      line.legacy=await legacyProbe(day);
      report.capacity.push(line);
      emit('capacity',line);
    }
  }
}

async function main(){
  globalThis.fetch=async()=>{throw Error('External requests are disabled');};
  console.info=info;
  try {
    await setup();
    await pairedWorkers();
    await races();
    if(!portable)await volume();
    emit('passed',{ok:true});
  } finally {
    globalThis.fetch=savedFetch;
    console.info=savedInfo;
    if(portable)await a.close();
    else await Promise.allSettled(dbs.map(c=>c.end()));
  }
}
main().catch(e=>{
  console.error('FAILED',String(e.message).slice(0,400),e.detail?.slice(0,200)||'',
    e.stack?.split('\n').filter(s=>!s.includes('base64,')).slice(1,6).join('\n'));
  process.exitCode=1;
});
