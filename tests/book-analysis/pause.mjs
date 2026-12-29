// Reuse the real Worker, browser transport, private RPCs and isolated 053 wallet.
// No network or credentials. The normal and paused requests share one database.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

export async function verifyPause({worker,env,fixture,simulate,createPreparedBookClient,counts,named,file,
  newOwner,tasks,start,get,db,rpc,expect,textKey,lookup,signal}) {
  const paused={...env,BOOK_PREPARATION_PAUSED:'true'};
  const client=cfg=>createPreparedBookClient((owner,action,body,active)=>simulate(owner,action,body,active,cfg));
  const config=async cfg=>(await worker.fetch(new Request('https://app.invalid/api/config'),cfg,{})).json();
  const post=async(owner,action,body,cfg=paused)=>{
    const response=await simulate(owner,action,body,signal,cfg);
    assert.equal(response.status,200,action);
    return response.json();
  };
  const admission={content:file.content,kind:'text'};
  const notice='New book uploads are paused for system maintenance. This may take a few minutes. No credits were used. Please try again later.';
  const reader=await newOwner();
  const before={...counts},requests=fixture.requests.length;
  assert.equal((await config(paused)).bookPreparation,true);
  assert.equal((await simulate(null,'begin',admission,signal,paused)).status,401);
  assert.equal((await simulate(reader,'begin',{...admission,paused:false},signal,paused)).status,400);
  for(const cfg of [paused,{...paused,BOOK_PREPARATION_PAUSED:'unexpected'}]) {
    const blocked=await simulate(reader,'begin',admission,signal,cfg);
    assert.equal(blocked.status,503);
    assert.equal(blocked.headers.get('cache-control'),'no-store');
    assert.deepEqual(await blocked.json(),{state:'paused'});
    await assert.rejects(client(cfg).prepare(reader,file,signal,()=>assert.fail('no progress for new uploads')),
      {name:'BookUploadPausedError',message:notice});
  }
  const outage=createPreparedBookClient(async()=>Response.json({state:'unavailable'},{status:503}));
  await assert.rejects(outage.prepare(reader,file,signal,()=>assert.fail()),{name:'Error',
    message:'Book preparation is temporarily unavailable. Please try again.'});
  assert.equal(await get('select count(*)::int from book_preparations where user_id=$1',[reader]),0);
  await expect(reader,0);
  assert.equal(fixture.requests.length,requests);
  assert.deepEqual(counts,before);
  console.log('PASS 053 pause keeps prepared workflow, no new job, reservation, counter, token count or generation');

  // A stale page might try either legacy analysis path. Neither may bypass
  // the pause by spending through the old text gate.
  for(const [path,headers,body] of [
    ['/api/llm/generate',{},{creditAction:'analyzeBookStructure'}],
    ['/api/gemini/v1beta/models/gemini-3.6-flash:generateContent',{'X-Db-Action':'analyzeBookStructure'},{}],
  ]) {
    const response=await worker.fetch(new Request('https://app.invalid'+path,{
      method:'POST',headers:{...headers,Authorization:'Bearer '+reader,'Content-Type':'application/json'},
      body:JSON.stringify(body)}),paused,{waitUntil(){}});
    assert.equal(response.status,503);
    assert.equal(response.headers.get('cache-control'),'no-store');
    assert.deepEqual(await response.json(),{error:notice,code:'BOOK_UPLOAD_PAUSED'});
  }
  for(const cfg of [{...paused,ENVIRONMENT:'production'},{...paused,ENVIRONMENT:undefined},
    {...paused,BOOK_PREPARATION_TRIAL:undefined}]) {
    assert.equal((await config(cfg)).bookPreparation,false);
    for(const op of ['begin','resume','status','commit','cancel','manifest','block','query'])
      assert.equal((await simulate(reader,op,{},signal,cfg)).status,404);
  }
  assert.deepEqual(counts,before);
  console.log('PASS 053 no old analysis on paused clients, no routes on disabled or Production environments');

  // A dry Production candidate must drain by default, even if its trial
  // setting was copied, or an operator omitted the daily limits.
  const release={...env,ENVIRONMENT:'production',BOOK_PREPARATION_TRIAL:undefined,BOOK_PREPARATION_RELEASE:'053'};
  const limits={account:{document:1000,query:10},site:{document:4000,query:40}};
  for(const cfg of [release,{...release,RETRIEVAL_DAILY_LIMITS:limits},
    {...release,BOOK_PREPARATION_PAUSED:'false'},
    {...release,BOOK_PREPARATION_PAUSED:'false',RETRIEVAL_DAILY_LIMITS:{...limits,site:{document:0,query:40}}}]) {
    assert.equal((await config(cfg)).bookPreparation,true);
    await assert.rejects(client(cfg).prepare(reader,file,signal,()=>assert.fail()),/New book uploads are paused/);
  }
  assert.deepEqual(counts,before);
  assert.equal(fixture.requests.length,requests);
  const noProvider=[
    {...paused,RETRIEVAL_BUDGET:undefined},
    {...paused,GEMINI_API_KEY:''},
    {...paused,GEMINI_EMBEDDING_API_KEY:''},
    {...paused,GEMINI_EMBEDDING_API_KEY:' '+env.GEMINI_API_KEY+' '},
  ];
  const ready=await start(tasks(reader));
  const job={job:ready.job}, status=cfg=>post(reader,'status',job,cfg);
  assert.equal((await post(named,'status',job)).state,'unknown');
  assert.equal((await post(named,'cancel',job)).state,'unknown');
  assert.equal((await post(named,'commit',{...job,display:{}})).state,'unknown');
  assert.equal((await simulate(reader,'status',job,signal,{...paused,SUPABASE_SERVICE_ROLE_KEY:''})).status,503);
  const held={...counts};
  for(const cfg of noProvider) {
    assert.equal((await status(cfg)).state,'indexing');
    const response=await simulate(reader,'resume',job,signal,cfg);
    const last=(await response.text()).trim().split('\n').map(r=>JSON.parse(r)).at(-1);
    assert.equal(last.state,'unavailable');
    assert.equal((await status(cfg)).busy,false);
    assert.equal((await status(cfg)).completed,0);
    await expect(reader,0,1);
  }
  assert.deepEqual(counts,held);
  // There is no new document counter reservation when the original admission
  // already covered all blocks. An old page can submit the original file.
  const progress=[];
  const resumed=await client(paused).prepare(reader,file,signal,(n,total)=>progress.push([n,total]));
  assert.equal(resumed.state,'prepared');
  assert.equal(resumed.structure.id,ready.bookId);
  assert.deepEqual(progress,[[0,2],[1,2],[2,2]]);
  const completed={...held,embed:held.embed+2};
  assert.deepEqual(counts,completed);
  assert.equal(fixture.requests.length,requests);
  for(const cfg of noProvider)assert.equal((await status(cfg)).state,'ready');
  const commit={...job,display:{title:resumed.structure.title,chapters:resumed.structure.chapters}};
  for(const cfg of [{...release,RETRIEVAL_BUDGET:undefined},...noProvider,paused,env]) {
    const saved=await post(reader,'commit',commit,cfg);
    assert.equal(saved.state,'settled');
    assert.equal(saved.charged,17);
    assert.equal(saved.bookId,ready.bookId);
    await expect(reader,17);
  }
  const replay=await client(paused).prepare(reader,file,signal,()=>assert.fail('no new generation'));
  await replay.commit({book:replay.structure,fileContext:file},signal);
  assert.equal(await get('select count(*)::int from user_books where user_id=$1',[reader]),1);
  assert.equal(await get('select count(*)::int from book_preparation_inputs where job=$1',[job.job]),0);
  assert.deepEqual(counts,completed);
  console.log('PASS 053 interrupted upload, missing credentials or counter, exact replay, one commit, one charge');

  const ref={bookId:lookup.bookId,source:textKey};
  const question={...lookup,question:'lighthouse'};
  for(const cfg of [paused,...noProvider]) {
    const index=client(cfg).search(named);
    const manifest=await index.manifest(ref,signal);
    assert.equal(manifest.revision,lookup.revision);
    assert.equal((await index.block({...lookup,ordinal:2},signal)).checksum,manifest.parts[1].checksum);
    assert.equal(await client(cfg).search(reader).manifest(ref,signal),null);
    if(cfg!==paused)await assert.rejects(index.query(question,signal),/unavailable/);
  }
  assert.deepEqual(counts,completed);
  const search=client(paused).search(named);
  fixture.configure(5000,0);
  await assert.rejects(search.query(question,signal),/unavailable/);
  fixture.configure();
  fixture.outage(true);
  await assert.rejects(search.query(question,signal),/unavailable/);
  fixture.outage(false);
  assert.deepEqual(counts,completed);
  assert.equal((await search.query(question,signal)).vector.length,768);
  assert.deepEqual(counts,{...completed,query:completed.query+1});
  assert.deepEqual(fixture.requests.slice(requests).map(r=>r.task),['query','query','query']);
  await expect(named,17);
  console.log('PASS 053 owned manifest and checked blocks survive pause or missing keys, interactive queries remain bounded');

  const sourceJob=async()=>{
    const owner=await newOwner();
    const task=tasks(owner);
    const created=await start(task);
    assert.equal(created.state,'indexing');
    return {owner,task,created,ref:{job:created.job}};
  };
  const countInputs=ref=>get('select count(*)::int from book_preparation_inputs where job=$1',[ref.job]);
  const countBlocks=ref=>get('select count(*)::int from book_preparation_blocks where job=$1',[ref.job]);
  const clean=async({owner,ref})=>{
    await expect(owner,0);
    assert.equal(await countInputs(ref),0);
    assert.equal(await countBlocks(ref),0);
  };
  const failed=await sourceJob();
  await failed.task.batch(failed.ref.job,1,signal);
  for(const cfg of noProvider)assert.equal((await post(failed.owner,'cancel',failed.ref,cfg)).state,'released');
  await clean(failed);
  const expired=await sourceJob();
  await db.query("update book_preparations set deadline=clock_timestamp()-interval '1s' where job=$1",[expired.ref.job]);
  assert.equal((await post(expired.owner,'status',expired.ref,noProvider[0])).state,'released');
  await clean(expired);
  const unknown=await sourceJob();
  const claim=await rpc('book_prepare_claim',{p_user:unknown.owner,p_job:unknown.ref.job,p_ordinal:1});
  assert.equal(claim.dispatch,true);
  const busy=await post(unknown.owner,'cancel',unknown.ref,paused);
  assert.equal(busy.busy,true);
  assert.equal(busy.lease,undefined);
  await expect(unknown.owner,0,1);
  await db.query("update book_preparations set lease_until=clock_timestamp()-interval '1s' where job=$1",[unknown.ref.job]);
  assert.equal((await post(unknown.owner,'status',unknown.ref,noProvider[1])).state,'review');
  await clean(unknown);
  const afterExpiry={...counts};
  await assert.rejects(client(env).prepare(unknown.owner,file,signal,()=>assert.fail()),/needs a review/);
  assert.deepEqual(counts,afterExpiry);
  const abandoned=await sourceJob();
  await db.query("update book_preparations set deadline=clock_timestamp()-interval '1s' where job=$1",[abandoned.ref.job]);
  const cleanup=readFileSync('sql/_ops/staging_book_preparation_053_cleanup.sql','utf8');
  if(db.exec)await db.exec(cleanup);
  else await db.query(cleanup);
  await clean(abandoned);
  console.log('PASS 053 cancel and expiry release holds and drafts, ambiguous dispatch stays in review, idle sweep drains');

  const partial=await sourceJob();
  await partial.task.batch(partial.ref.job,1,signal);
  await db.query("update book_preparations set deadline=clock_timestamp()+interval '35s' where job=$1",[partial.ref.job]);
  assert.equal((await post(partial.owner,'commit',{...partial.ref,display:{}})).state,'analysis_only');
  await expect(partial.owner,15);
  const incomplete={bookId:partial.created.bookId,source:textKey};
  const beforeRepair={...counts};
  for(const cfg of [paused,...noProvider,{...env,RETRIEVAL_BUDGET:undefined}]) {
    assert.equal(await client(cfg).search(partial.owner).manifest(incomplete,signal),null);
    assert.equal(await countBlocks(partial.ref),1);
    assert.equal((await post(partial.owner,'status',partial.ref,cfg)).busy,false);
  }
  assert.deepEqual(counts,beforeRepair);
  const reopened={...env,BOOK_PREPARATION_PAUSED:'false'};
  const recovered=await client(reopened).search(partial.owner).manifest(incomplete,signal);
  assert.equal(recovered.parts.length,2);
  assert.deepEqual(await client(paused).search(partial.owner).manifest(incomplete,signal),recovered);
  assert.deepEqual(counts,{...beforeRepair,embed:beforeRepair.embed+1});
  await expect(partial.owner,15);
  const openRelease={...release,BOOK_PREPARATION_PAUSED:'false',RETRIEVAL_DAILY_LIMITS:limits};
  const fresh=await newOwner();
  const newBook=await client(openRelease).prepare(fresh,file,signal,()=>{});
  const latest={...counts};
  const saved={book:newBook.structure,fileContext:file};
  await newBook.commit(saved,signal);
  const recopy=await client(release).prepare(fresh,file,signal,()=>assert.fail('no repeat progress'));
  await recopy.commit(saved,signal);
  assert.deepEqual(counts,latest);
  await expect(fresh,17);
  console.log('PASS 053 pause defers optional repairs, reopening finishes only missing blocks without another debit');
}
