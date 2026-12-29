// Run only inside verify.mjs's disposable cluster or in-memory database.
// Use named arguments through the same RPC contract as the real Worker.
import {build} from 'esbuild';
import {existsSync,readFileSync} from 'node:fs';
import * as alder from './alder-fixture.mjs';
import {verifyPause} from './pause.mjs';
import {budgetFixture} from '../chat-retrieval/budget-fixture.mjs';
import {randomUUID,createHash} from 'node:crypto';
import assert from 'node:assert/strict';
const bundle=await build({stdin:{contents:`
  export {default as worker,RetrievalBudget} from './worker/index';
  export * from './services/preparedBookClient';
  export * from './worker/bookPreparation';
  export * from './worker/bookAnalysisProvider';
  export * from './worker/bookAnalysisBudget';
  export * from './worker/bookIndexPlan';
  export * from './utils/sourceVersion';
`,resolveDir:process.cwd()},platform:'node',format:'esm',write:false,bundle:true});
const {worker,RetrievalBudget,createPreparedBookClient,createBookTasks,createBookProvider,prepareBookBudget,BOOK_TRIAL_POLICY,EPUB_TEXT_EXTRACTION_VERSION}=
  await import('data:text/javascript;base64,'+Buffer.from(bundle.outputFiles[0].contents).toString('base64'));
const hash=s=>createHash('sha256').update(s).digest('hex');
const signal=new AbortController().signal;
const vector=()=>[1,...Array(767).fill(0)];
const policy={outputLimit:4096,indexBudgetNanoUSD:1_000_000_000,maxCountRequests:32};
const source='The blue lighthouse sends a signal. '.repeat(4200);
export async function verifyTasks({db,value,account,available,history,holds,race}){
  const get=(sql,args=[])=>value(db,sql,args);
  const sqlRpc=(conn,name,args)=>{
    assert.match(name,/^(get_available_with_holds|book_prepare_[a-z_]+)$/);
    const fields=Object.keys(args).map((k,i)=>{
      assert.match(k,/^p_[a-z_]+$/);
      return k+'=> $'+(i+1);
    });
    return value(conn,'select public.'+name+'('+fields.join(',')+')',Object.values(args));
  };
  const counts={price:0,structure:0,embed:0,query:0};
  let lost='',reject='',allow=true,sourceDownloads=0;
  const rpc=async(name,args)=>{
    const result=await sqlRpc(db,name,args);
    if(name==='book_prepare_claim' && result.content)sourceDownloads++;
    if(lost===name){lost='';throw Error('lost acknowledgement');}
    return result;
  };
  const simulated=async(url,init)=>{
    assert.equal(init.redirect,'manual');
    const body=JSON.parse(init.body);
    if(url.endsWith(':countTokens')){
      counts.price++;
      return Response.json({totalTokens:body.generateContentRequest?27000:body.contents.length*260});
    }
    if(url.endsWith(':generateContent')){
      counts.structure++;
      if(reject==='analysis')throw Error('private diagnostic');
      if(reject==='truncated')return Response.json({candidates:[{finishReason:'MAX_TOKENS'}]});
      return Response.json({candidates:[{finishReason:'STOP',content:{parts:[{text:JSON.stringify({
        title:'The Lighthouse',author:'Test',chapters:[{id:1,title:'Signals'}]})}]}}],
        usageMetadata:{promptTokenCount:27000,candidatesTokenCount:1100}});
    }
    if(url.endsWith(':embedContent')){
      counts.query++;
      return Response.json({embedding:{values:vector()},usageMetadata:{promptTokenCount:10}});
    }
    assert.ok(url.endsWith(':batchEmbedContents'));
    counts.embed++;
    if(reject==='batch')throw Error('unconfirmed');
    return Response.json({embeddings:body.requests.map(()=>({values:vector()})),
      usageMetadata:{promptTokenCount:body.requests.length*(reject==='over'?700:200)}});
  };
  const provider=createBookProvider({GEMINI_API_KEY:'S',GEMINI_EMBEDDING_API_KEY:'E'},simulated);
  const tasks=user=>createBookTasks(user,rpc,provider,async()=>allow,policy);
  const start=(t,s=source)=>t.begin(s,'text',undefined,signal);
  const expect=async(u,cost,h=0)=>{
    assert.equal(await history(u),Number(cost>0));
    assert.equal(await holds(u),h);
    assert.equal(await available(u),100-cost-h*25);
  };
  const owner=await account(),other=await account(),t=tasks(owner);
  const textKey=hash(source);
  const a=await start(t);
  assert.equal(a.state,'indexing');assert.equal(a.total,2);
  assert.deepEqual(counts,{price:3,structure:1,embed:0,query:0});
  const mirror=tasks(owner);
  assert.deepEqual(await start(mirror),a);
  assert.equal(await history(owner),0);
  assert.equal((await tasks(other).read(a.job)).state,'unknown');
  assert.equal((await tasks(other).batch(a.job,1,signal)).state,'unknown');
  assert.equal((await tasks(other).finish(a.job)).state,'unknown');
  await expect(owner,0,1);
  assert.equal((await t.batch(a.job,2,signal)).completed,0);
  assert.equal(counts.embed,0);
  lost='book_prepare_store';
  const saved=await t.batch(a.job,1,signal);
  assert.equal(sourceDownloads,0);
  assert.equal(saved.completed,1);
  assert.ok(!('content' in saved)&&!('lease' in saved)&&!('usage_id' in saved));
  assert.equal((await start(mirror)).completed,1);
  assert.equal((await mirror.batch(a.job,1,signal)).completed,1);
  assert.equal((await mirror.finish(a.job)).state,'indexing');
  assert.equal(await t.open(a.bookId,textKey),null);
  const final=await mirror.batch(a.job,2,signal);
  assert.equal(sourceDownloads,1);
  assert.equal(final.state,'ready');
  assert.deepEqual(counts,{price:3,structure:1,embed:2,query:0});
  await expect(owner,0,1);
  lost='book_prepare_commit';
  const done=await mirror.finish(a.job);
  assert.equal(done.state,'settled');
  assert.equal(done.charged,17);
  await expect(owner,17);
  assert.deepEqual(await t.finish(a.job),done);
  assert.deepEqual(await start(t),done);
  assert.equal((await t.cancel(a.job)).state,'settled');
  assert.equal(await get('select count(*)::int from book_preparation_inputs where job=$1',[a.job]),0);
  const meta=await t.open(a.bookId,textKey);
  assert.equal(meta.parts.length,2);
  assert.equal(await tasks(other).open(a.bookId,textKey),null);
  assert.equal(await t.open(a.bookId,hash('other')),null);
  assert.equal(await t.open(a.bookId,textKey,'1'.repeat(64)),null);
  const readBlock=await t.open(a.bookId,textKey,meta.revision,1);
  assert.equal(readBlock.checksum,hash(Buffer.from(readBlock.body,'base64')));
  await assert.rejects(tasks(other).query(a.bookId,textKey,meta.revision,'test',signal));
  assert.equal(counts.query,0);
  const answer=await t.query(a.bookId,textKey,meta.revision,'test',signal);
  assert.equal(answer.vector.length,768);
  await db.query("update user_books set bookmarks='[1]' where user_id=$1 and id=$2",[owner,a.bookId]);
  assert.deepEqual(await t.open(a.bookId,textKey),meta);
  await db.query("delete from user_books where user_id=$1 and id=$2",[owner,a.bookId]);
  assert.equal(await t.open(a.bookId,textKey),null);
  assert.equal((await t.read(a.job)).state,'removed');
  assert.equal(await get('select count(*)::int from book_preparation_blocks where job=$1',[a.job]),0);
  assert.deepEqual(counts,{price:3,structure:1,embed:2,query:1});
  await expect(owner,17);
  console.log('PASS 053 worker, one hold and charge, interrupted resume, lost write and commit replies, account isolation and deletion');
  await db.query("insert into usage_logs(user_id,usage_id,action,credits_cost) values ($1,$2,'seed',83)",[owner,randomUUID()]);
  assert.equal(await available(owner),0);
  const reopened=await start(t);
  assert.equal(reopened.state,'indexing');
  assert.equal(await holds(owner),0);
  await t.batch(reopened.job,1,signal);
  await t.batch(reopened.job,2,signal);
  assert.equal((await t.finish(reopened.job)).charged,0);
  assert.deepEqual([await history(owner),await available(owner),await holds(owner)],[1,0,0]);
  assert.ok(await t.open(reopened.bookId,textKey));
  await assert.rejects(t.query(reopened.bookId,textKey,meta.revision,'test',signal));
  assert.equal((await start(t,source+' new content')).state,'insufficient');
  console.log('PASS 053 re-import with verified previous charge and zero credits, no new hold or usage, new content still gated');

  // Service callers cannot read either table directly. Only the scoped RPCs
  // have EXECUTE and the trigger function is never a public endpoint.
  const privileges=await db.query(`select c.relname,c.relrowsecurity as rls,
      has_table_privilege('service_role',c.oid,'SELECT,UPDATE,INSERT,DELETE') or
      has_table_privilege('authenticated',c.oid,'SELECT,UPDATE,INSERT,DELETE') or
      has_table_privilege('anon',c.oid,'SELECT,UPDATE,INSERT,DELETE') as exposed
      from pg_class c where c.relnamespace='public'::regnamespace and c.relkind='r' and c.relname like 'book_preparation%'`);
  assert.equal(privileges.rows.length,3);
  assert.ok(privileges.rows.every(x=>!x.exposed&&x.rls));
  const grants=await db.query(`select proname,prosecdef as definer,
      has_function_privilege('service_role',oid,'EXECUTE') as service,
      has_function_privilege('authenticated',oid,'EXECUTE') or has_function_privilege('anon',oid,'EXECUTE') as exposed
      from pg_proc where pronamespace='public'::regnamespace and proname like 'book_prepare_%'`);
  assert.equal(grants.rows.length,11);
  assert.ok(grants.rows.every(x=>!x.exposed&&x.definer&&x.service===(x.proname!=='book_prepare_detach')));
  const snapshot={...counts};
  const low=tasks(await account(1));
  assert.equal((await start(low)).state,'insufficient');
  await assert.rejects(low.begin(source,'epub','wrong',signal));
  await assert.rejects(low.begin('  ','text',undefined,signal));
  assert.deepEqual(counts,snapshot);
  const old=await account();
  await db.query("insert into user_books(id,user_id,title,content,upload_date) values('legacy',$1,'Old book',$2,1)",[old,source]);
  assert.equal((await start(tasks(old))).state,'existing');
  assert.deepEqual(await tasks(old).open('legacy',textKey),{state:'legacy'});
  assert.equal(await tasks(other).open('legacy',textKey),null);
  assert.deepEqual(counts,snapshot);
  await expect(old,0);
  const denied=await account();
  allow=false;
  await assert.rejects(start(tasks(denied)),/unavailable/);
  allow=true;
  await expect(denied,0);
  assert.equal(counts.structure,snapshot.structure);
  const canceled=await account(),ct=tasks(canceled);
  const staged=await ct.begin(source,'epub',EPUB_TEXT_EXTRACTION_VERSION,signal);
  assert.equal((await ct.cancel(staged.job)).state,'released');
  assert.equal((await ct.batch(staged.job,1,signal)).state,'released');
  await expect(canceled,0);
  reject='analysis';
  const uncertain=await account(),ut=tasks(uncertain);
  await assert.rejects(start(ut),/Book preparation unavailable/);
  const before={...counts};
  assert.equal((await start(ut)).state,'review');
  assert.deepEqual(counts,before);
  await expect(uncertain,0);
  reject='batch';
  const interrupted=await account(),it=tasks(interrupted),paused=await start(it);
  await assert.rejects(it.batch(paused.job,1,signal));
  assert.equal((await start(it)).state,'review');
  await expect(interrupted,0);
  reject='';
  console.log('PASS 053 private tables and RPC access, low balance, legacy, cancellation, no retry after ambiguous replies');

  const clipped=await account(),clip=tasks(clipped),starts=counts.structure;
  reject='truncated';
  const failed=await start(clip);
  assert.ok(failed.incomplete&&failed.state==='review'&&failed.charged===0);
  reject='';
  assert.equal((await start(clip)).state,'review');
  assert.equal(counts.structure,starts+1);
  await expect(clipped,0);
  console.log('PASS 053 truncated directory has no delivery, debit, remaining hold or blind replay');

  const expired=await account(),et=tasks(expired);
  const e=await start(et);
  await db.query("update book_preparations set deadline=clock_timestamp()-interval '1s' where job=$1",[e.job]);
  assert.equal((await et.read(e.job)).state,'released');
  await expect(expired,0);
  const abandoned=await account(),buffer=await start(tasks(abandoned));
  await tasks(abandoned).batch(buffer.job,1,signal);
  await db.query("update book_preparations set deadline=clock_timestamp()-interval '1s' where job=$1",[buffer.job]);
  await rpc('book_prepare_cleanup',{p_user:other});
  assert.equal(await get('select count(*)::int from book_preparation_inputs where job=$1',[buffer.job]),0);
  assert.equal(await get('select count(*)::int from book_preparation_blocks where job=$1',[buffer.job]),0);
  await expect(abandoned,0);
  console.log('PASS 053 bounded cleanup removes inactive accounts’ expired temporary inputs and blocks');
  const late=await account(),lt=tasks(late);
  const p=await start(lt);
  await lt.batch(p.job,1,signal);
  await db.query("update book_preparations set deadline=clock_timestamp()+interval '35s' where job=$1",[p.job]);
  assert.equal((await lt.finish(p.job)).state,'analysis_only');
  assert.equal((await lt.finish(p.job)).charged,15);
  assert.equal((await lt.batch(p.job,2,signal)).state,'analysis_only');
  assert.equal(await lt.open(p.bookId,textKey),null);
  await expect(late,15);
  const repair=async (t,id,key=textKey)=>t.open(id,key,undefined,undefined,signal);
  const repairBefore={...counts};
  assert.equal(await repair(tasks(other),p.bookId),null);
  assert.equal(await repair(lt,p.bookId,hash('different')),null);
  assert.deepEqual(counts,repairBefore);
  lost='book_prepare_store';
  const repaired=await repair(tasks(late),p.bookId);
  assert.equal(repaired.parts.length,2);
  assert.deepEqual(await repair(lt,p.bookId),repaired);
  assert.deepEqual(counts,{...repairBefore,embed:repairBefore.embed+1});
  assert.equal((await lt.read(p.job)).charged,15);
  await expect(late,15);
  console.log('PASS 053 readable-only repair dispatches only the missing batch after a lost ACK, no second debit');
  const waiting=await account(),wt=tasks(waiting);
  const unfinished=await start(wt);
  await db.query("update book_preparations set deadline=clock_timestamp()+interval '35s' where job=$1",[unfinished.job]);
  assert.equal((await wt.finish(unfinished.job)).state,'analysis_only');
  reject='batch';
  await assert.rejects(repair(wt,unfinished.bookId));
  const callsAtFault={...counts};
  reject='';
  assert.equal(await repair(wt,unfinished.bookId),null);
  assert.deepEqual(counts,callsAtFault);
  assert.equal(await get("select review_code from book_preparations where job=$1",[unfinished.job]),'repair_ambiguous');
  await expect(waiting,15);
  console.log('PASS 053 uncertain repair holds the original charge constant and blocks duplicate work');
  const pair=await account(),pt=tasks(pair);
  const partial=await start(pt);
  await pt.batch(partial.job,1,signal);
  await db.query("update book_preparations set deadline=clock_timestamp()+interval '35s' where job=$1",[partial.job]);
  assert.equal((await pt.finish(partial.job)).state,'analysis_only');
  const requestRepair=c=>sqlRpc(c,'book_prepare_claim',{p_user:pair,p_job:partial.job,p_ordinal:2,p_repair:true});
  const [firstClaim,otherClaim]=await race(requestRepair,requestRepair);
  assert.ok(firstClaim.dispatch&&!otherClaim.dispatch&&otherClaim.busy);
  assert.equal(await repair(pt,partial.bookId),null);
  await db.query("update book_preparations set lease_until=clock_timestamp()-interval '1s' where job=$1",[partial.job]);
  assert.equal(await rpc('book_prepare_cleanup',{p_user:null}),1);
  assert.equal(await get('select review_code from book_preparations where job=$1',[partial.job]),'repair_ambiguous');
  assert.equal(await repair(pt,partial.bookId),null);
  await expect(pair,15);
  assert.equal(await get('select count(*)::int from book_preparation_blocks where job=$1',[partial.job]),1);
  await db.query("delete from user_books where id=$1 and user_id=$2",[partial.bookId,pair]);
  assert.equal(await get('select count(*)::int from book_preparation_blocks where job=$1',[partial.job]),0);
  assert.equal(await repair(pt,partial.bookId),null);
  console.log('PASS 053 concurrent repair lease, operator cleanup after inactivity, deletion during unfinished repair');
  reject='over';
  const capped=await account(),cap=tasks(capped),x=await start(cap);
  const downloads=sourceDownloads;
  await cap.batch(x.job,1,signal);
  await cap.batch(x.job,2,signal);
  assert.equal(sourceDownloads,downloads);
  const result=await cap.finish(x.job,{title:'Native title'});
  assert.equal(result.charged,18);
  assert.equal(await get('select needs_review from book_preparations where job=$1',[x.job]),true);
  await expect(capped,18);
  await db.query("update user_books set content='updated' where user_id=$1 and id=$2",[capped,x.bookId]);
  assert.equal(await cap.open(x.bookId,textKey),null);
  assert.equal(await get("select count(*)::int from book_preparation_blocks where job=$1",[x.job]),0);
  reject='';
  console.log('PASS 053 expired hold, readable-only deadline, component ceiling, edited source removes vectors');

  const parallel=await account();
  const q=await prepareBookBudget(parallel,source,'text',{...policy,available:100},provider.count,signal);
  const p_plan={kind:'text',extractor:'text',edition:q.plan.edition,coverage:q.plan.coverage,source:textKey,
    profile:q.plan.profile,revision:q.plan.revision,fingerprint:q.fingerprint,sizes:q.plan.batches.map(b=>b.count),
    analysisCap:q.analysis.cap,indexCap:q.index.maxCredits,indexTokens:q.index.maxTokens};
  const begin=c=>sqlRpc(c,'book_prepare_begin',{p_plan,p_user:parallel,p_content:source});
  const [one,two]=await race(begin,begin);
  assert.equal(one.dispatch,true);assert.equal(two.dispatch,false);assert.equal(one.job,two.job);
  await expect(parallel,0,1);
  const op={p_user:parallel,p_job:one.job};
  const receipt=await provider.analyze(q.analysis,one.bookId,signal);
  for(const lease of [randomUUID(),one.lease]){
    const reply=await rpc('book_prepare_structure',{...op,p_lease:lease,p_result:receipt});
    assert.equal(reply.state,lease===one.lease?'indexing':'analyzing');
  }
  const claim=c=>sqlRpc(c,'book_prepare_claim',{...op,p_ordinal:1});
  const [left,right]=await race(claim,claim);
  assert.ok(left.dispatch&&!right.dispatch&&right.busy);
  assert.ok(!right.content&&!right.lease);
  const packet=await provider.embed(q,1,signal);
  const part={...packet,count:packet.receipt.count,tokens:packet.receipt.tokens};
  const store=(lease,payload)=>rpc('book_prepare_store',{...op,p_lease:lease,p_part:payload});
  assert.equal((await store(randomUUID(),part)).completed,0);
  await assert.rejects(store(left.lease,{...part,checksum:hash('bad')}),/Damaged book block/);
  assert.equal((await store(left.lease,part)).completed,1);
  assert.equal((await store(left.lease,part)).completed,1);
  const p2=tasks(parallel);
  assert.equal((await p2.batch(one.job,2,signal)).state,'ready');
  await db.query('begin');
  await db.query("update book_preparation_blocks set checksum=repeat('0',64) where job=$1 and ordinal=1",[one.job]);
  const commit=c=>sqlRpc(c,'book_prepare_commit',{...op,p_display:{}});
  await assert.rejects(commit(db),/Incomplete book blocks/);
  await db.query('rollback');
  await expect(parallel,0,1);
  await db.query('begin');
  assert.equal((await commit(db)).charged,17);
  await db.query('rollback');
  await expect(parallel,0,1);
  assert.equal(await get('select count(*)::int from user_books where user_id=$1',[parallel]),0);
  const [first,second]=await race(commit,commit);
  assert.equal(first.charged,17);
  assert.deepEqual(second,first);
  await expect(parallel,17);
  assert.equal(await get('select count(*)::int from user_books where user_id=$1',[parallel]),1);
  assert.equal(await get('select count(*)::int from book_preparation_inputs'),0);
  assert.equal(await get('select count(*)::int from credit_usage_allocations where uncovered<>0'),0);
  assert.equal(await get('select count(*)::int from credit_reservations'),0);
  console.log('PASS 053 duplicate dispatch, exclusive lease, invalid receipt, failed transaction, one published book and allocation');

  const fixture=budgetFixture(RetrievalBudget);
  const named=await account(),stranger=await account();
  const authenticated=new Set([named,stranger]);
  const env={ENVIRONMENT:'staging',BOOK_PREPARATION_TRIAL:'053',SUPABASE_URL:'https://db.invalid',
    SUPABASE_ANON_KEY:'test-anon',SUPABASE_SERVICE_ROLE_KEY:'test-service',GEMINI_API_KEY:'S',
    GEMINI_EMBEDDING_API_KEY:'E',RETRIEVAL_BUDGET:fixture.binding};
  const original=globalThis.fetch;
  let missed=false,reads=0;
  try{
    globalThis.fetch=async(url,init)=>{
      const {hostname,pathname}=new URL(url);
      if(hostname==='generativelanguage.googleapis.com')return simulated(url,init);
      assert.equal(hostname,'db.invalid');
      const headers=new Headers(init.headers);
      if(pathname==='/auth/v1/user'){
        assert.equal(headers.get('apikey'),'test-anon');
        const id=headers.get('Authorization')?.slice(7);
        return authenticated.has(id)?Response.json({id}):Response.json({},{status:401});
      }
      assert.equal(headers.get('apikey'),'test-service');
      assert.equal(headers.get('Authorization'),'Bearer test-service');
      assert.ok(pathname.startsWith('/rest/v1/rpc/'));
      const f=pathname.split('/').at(-1);
      const output=await rpc(f,JSON.parse(init.body));
      if(f==='book_prepare_claim'&&output.content)reads++;
      return Response.json(output);
    };
    const simulate=async(id,action,data,active,config=env)=>{
      const request=new Request('https://app.invalid/api/book-preparation/'+action,{
        method:'POST',headers:{'Content-Type':'application/json',...(id?{Authorization:'Bearer '+id}:{})},
        body:JSON.stringify(data),signal:active});
      const response=await worker.fetch(request,config,{waitUntil(){}});
      if(action==='commit'&&missed){missed=false;throw Error('client lost reply');}
      return response;
    };
    const file={content:source,sourceKind:'text',isText:true,mimeType:'text/plain'};
    const data={content:source,kind:'text'};
    const baseline={...counts};
    assert.equal((await simulate(named,'begin',data,signal,{...env,ENVIRONMENT:'production'})).status,404);
    assert.equal((await simulate(named,'begin',data,signal,{...env,BOOK_PREPARATION_TRIAL:undefined})).status,404);
    assert.equal((await simulate(named,'begin',data,signal,{...env,BOOK_PREPARATION_TRIAL:'false'})).status,404);
    assert.equal((await simulate(null,'begin',data,signal)).status,401);
    assert.equal((await simulate(randomUUID(),'begin',data,signal)).status,401);
    for(const extra of [{user:named},{owner:named},{prepaid:true},{cap:1},{model:'other'},{receipt:1},{lease:randomUUID()},{tokens:2}])
      assert.equal((await simulate(named,'begin',{...data,...extra},signal)).status,400);
    assert.deepEqual(counts,baseline);
    const client=createPreparedBookClient(simulate);
    fixture.env.ENVIRONMENT='staging';
    for (const [personal,shared,notice] of [[1,20000,/your daily book indexing limit/],[5000,1,/capacity for today/]]) {
      fixture.configure(personal,200,shared,{mode:'monitor',recordAt:800,alertAbove:10000});
      fixture.reopen();
      await assert.rejects(client.prepare(named,file,signal,()=>{}),notice);
      await expect(named,0);
      assert.equal(counts.structure,baseline.structure);
      assert.equal(counts.embed,baseline.embed);
      assert.deepEqual(fixture.daily(),[]);
      assert.equal(await get("select count(*)::int from public.book_preparations where user_id=$1 and state<>'released'",[named]),0);
    }
    fixture.reset();
    fixture.configure(5000,0);
    const progress=[];
    const prepared=await client.prepare(named,file,signal,(n,total)=>progress.push([n,total]));
    assert.equal(prepared.state,'prepared');
    assert.deepEqual(progress,[[0,2],[1,2],[2,2]]);
    assert.equal(reads,0);
    assert.equal(await holds(named),1);
    assert.equal(await history(named),0);
    const site=fixture.daily().find(r=>r.subject==='site');
    assert.equal(site.document,q.plan.count);
    assert.equal(site.query,0);
    assert.deepEqual(fixture.requests.map(r=>r.task),['prepare']);
    const book={...prepared.structure,title:'From the native outline'};
    const item={book,fileContext:file,uploadDate:Date.now()};
    missed=true;
    await prepared.commit(item,signal);
    await prepared.commit(item,signal);
    const replay=await client.prepare(named,file,signal,()=>{throw Error('unexpected repeated work');});
    assert.equal(replay.structure.id,book.id);
    await replay.commit(item,signal);
    await expect(named,17);
    const fresh=client.search(named);
    const ref={bookId:book.id,source:textKey};
    assert.equal(await client.search(stranger).manifest(ref,signal),null);
    const {revision,profile,parts}=await fresh.manifest(ref,signal);
    assert.equal(parts.length,2);
    const lookup={...ref,profile,revision};
    assert.equal((await fresh.block({...lookup,ordinal:2},signal)).checksum,parts[1].checksum);
    await assert.rejects(fresh.query({...lookup,question:'lighthouse'},signal));
    fixture.configure();
    assert.equal((await fresh.query({...lookup,question:'lighthouse'},signal)).vector.length,768);
    assert.equal(counts.structure,baseline.structure+1);
    assert.equal(counts.embed,baseline.embed+2);
    assert.equal(counts.query,baseline.query+1);
    // An upload of the largest measured length needs multiple bounded Worker
    // requests. Each continuation contains only the authenticated job ID.
    const large={...file,content:source.repeat(11).slice(0,1616628)};
    const streamed=[],sessions=[];
    const beforeLong={...counts},sendLong=globalThis.fetch;
    globalThis.fetch=async(url,init)=>{
      sessions.at(-1).requests++;
      return sendLong(url,init);
    };
    const separate=createPreparedBookClient(async(id,action,body,signal)=>{
      if(action==='resume')assert.deepEqual(Object.keys(body),['job']);
      sessions.push({action,requests:0});
      // Switch intake off mid-upload. Only already reserved batches may run.
      return simulate(id,action,body,signal,action==='begin'?env:{...env,BOOK_PREPARATION_PAUSED:'true'});
    });
    const long=await separate.prepare(stranger,large,signal,(n,total)=>streamed.push([n,total]));
    assert.equal(long.state,'prepared');
    const total=streamed.at(-1)[1];
    assert.ok(total>12&&total<32);
    assert.deepEqual(streamed,Array.from({length:total+1},(_,i)=>[i,total]));
    assert.ok(sessions.length>1&&sessions[0].action==='begin'&&sessions.slice(1).every(s=>s.action==='resume'));
    assert.ok(sessions.every(x=>x.requests<=46));
    assert.equal(reads,sessions.length-1);
    await long.commit({book:long.structure,fileContext:large,uploadDate:Date.now()},signal);
    assert.equal(counts.structure,beforeLong.structure+1);
    assert.equal(counts.price,beforeLong.price+total+1);
    assert.equal(counts.embed,beforeLong.embed+total);
    assert.equal(await holds(stranger),0);
    assert.equal(await history(stranger),1);
    globalThis.fetch=sendLong;
    console.log('PASS 053 long upload, one charge, acknowledged continuations, fetches per request',JSON.stringify(sessions));
    await verifyPause({worker,env,fixture,simulate,createPreparedBookClient,counts,named,file,
      newOwner:async()=>{const id=await account();authenticated.add(id);return id;},
      tasks,start,get,db,rpc,expect,textKey,lookup,signal});
    const limited=await account();
    fixture.configure(1,1);
    const beforeDeny={...counts};
    // One more authenticated test user competes for too little document capacity.
    const snapshotSend=globalThis.fetch;
    globalThis.fetch=async(url,init)=>new URL(url).pathname==='/auth/v1/user'?
      Response.json({id:limited}):snapshotSend(url,init);
    await assert.rejects(client.prepare(limited,file,signal,()=>{}),/temporarily unavailable/);
    assert.equal(counts.structure,beforeDeny.structure);
    assert.equal(counts.embed,beforeDeny.embed);
    await expect(limited,0);
    console.log('PASS 053 client stream to Worker and SQL, auth, disabled in production, private budget, zero extra book downloads, lost client ACK');
  }finally{
    globalThis.fetch=original;
    fixture.close();
  }

  await verifyAlderAudit();
  async function verifyAlderAudit(){
    // Check the same one-row operator query before and after the last batch.
    const auditSql=readFileSync('sql/_audit/book_preparation_053_alder.sql','utf8');
    const audit=async()=>{
      await db.query('begin read only');
      try{
        const {rows}=await db.query(auditSql);
        assert.equal(rows.length,1);
        return rows[0];
      }finally{await db.query('rollback');}
    };
    const content=alder.extractedAlder();
    assert.ok(auditSql.includes(hash(content)));
    // Keep the exact sample check reproducible without a private QA directory.
    const epub=await alder.makeEpub();
    assert.equal(hash(epub),'a87b034da7bc36beb0d78f8e0ff9c4330781f88150476f6fde5823c6a4cc1b9e');
    if (existsSync(alder.file)) assert.ok(readFileSync(alder.file).equals(epub));
    assert.equal(Number((await audit()).jobs),0);
    const reader=await account(), workerForReader=()=>createBookTasks(reader,rpc,provider,async()=>true,BOOK_TRIAL_POLICY);
    const upload=workerForReader();
    const initial=await upload.begin(content,'epub',EPUB_TEXT_EXTRACTION_VERSION,signal);
    assert.equal(initial.total,10);
    for(let n=1;n<=9;n++)await upload.batch(initial.job,n,signal);
    const waiting=await audit();
    assert.equal(Number(waiting.checked_blocks),9);
    assert.equal(waiting.full_upload_ok,false);
    assert.equal(waiting.logged,null);
    assert.equal(waiting.reservation_remains,true);
    const resume=workerForReader();
    await resume.batch(initial.job,10,signal);
    const doneAlder=await resume.finish(initial.job,{title:alder.title,
      chapters:alder.headings.map((title,i)=>({id:i+1,title}))});
    assert.deepEqual(await upload.finish(initial.job),doneAlder);
    const savedAlder=await audit();
    assert.equal(savedAlder.full_upload_ok,true);
    assert.equal(savedAlder.available_now,await available(reader));
    assert.equal(Number(savedAlder.active_holds_now),0);
    assert.equal(await history(reader),1);
    console.log('PASS 053 Alder Coast, 24 chapters, 906 passages, pending ninth batch, tenth batch committed once, verified by read-only audit');
  }
}
