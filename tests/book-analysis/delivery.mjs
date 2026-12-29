// Verify the real batch codec, query/reader logic, wallet trigger and database
// even on test machines with no browser. All replies here are synthetic.
import {build} from 'esbuild';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';

const js=await build({
  stdin:{contents:`
    export * from './worker/bookAnalysisBudget';
    export * from './worker/bookIndexDelivery';
    export * from './services/preparedBookSearch';
  `,resolveDir:process.cwd()},platform:'node',format:'esm',bundle:true,write:false,
});
const {prepareBookBudget,measureBookStructure,verifiedIndexBlock,createPreparedSearch}=await import('data:text/javascript;base64,'+
  Buffer.from(js.outputFiles[0].contents).toString('base64'));
export async function verifyDelivery({db,value,make,account,hash,begin,save,expect}){
  const get=(sql,params)=>value(db,sql,params);
  const owner=await account(),book=make(owner);
  book.source='The blue lantern is on Indigo Reef.\r\n'+'A sailing boat crosses the bay. '.repeat(4800);
  book.raw=hash(book.source);
  const policy={available:100,outputLimit:4096,indexBudgetNanoUSD:1_000_000_000,maxCountRequests:500};
  const controller=new AbortController();
  let structure,vectorInputs=[],calls=0;
  const counter=async(model,data)=>{
    calls++;
    if (data.generateContentRequest){
      const {model:actual,...request}=data.generateContentRequest;
      assert.equal(actual,model);
      assert.ok(request.systemInstruction.parts[0].text.length>0);
      assert.ok(!request.systemInstruction.parts[0].text.startsWith('@@DBP@@'));
      assert.equal(request.generationConfig.candidateCount,1);
      assert.equal(request.generationConfig.maxOutputTokens,4096);
      assert.equal(request.contents[0].parts[0].text,book.source);
      structure=JSON.stringify(request);
      return {totalTokens:27000};
    }
    assert.equal(model,'models/gemini-embedding-2');
    vectorInputs.push(...data.contents);
    return {totalTokens:260*data.contents.length};
  };
  const quote=(p={},fn=counter)=>prepareBookBudget(owner,book.source,'text',{...policy,...p},fn,controller.signal);
  await assert.rejects(quote({available:1}),/Balance/);
  await assert.rejects(quote({indexBudgetNanoUSD:1}),/Platform budget/);
  await assert.rejects(quote({maxCountRequests:2}),/Preflight budget/);
  assert.equal(calls,0);
  await assert.rejects(quote({available:22}),/Balance/);
  assert.equal(calls,1);
  await assert.rejects(quote({},async()=>({totalTokens:null})),/Analysis preflight/);
  await assert.rejects(quote({},async(_,v)=>({totalTokens:v.generateContentRequest?27000:0})),/Index preflight/);
  const priced=await quote({maxCountRequests:3});
  assert.equal(calls,4); // one denied structure count, then one structure and two index counts
  const {plan,batchRequest,index,analysis,maximum}=priced;
  assert.equal(analysis.cap,22);
  assert.equal(analysis.body,structure);
  assert.equal(maximum,analysis.cap+index.maxCredits);
  assert.equal(index.maxCredits,3);
  assert.equal(maximum,25);
  assert.equal(plan.batches.length,2);
  assert.deepEqual(vectorInputs,plan.batches.flatMap((b,i)=>JSON.parse(batchRequest(i+1)).requests.map(r=>r.content)));
  await assert.rejects(quote({available:maximum-1}),/Balance/);
  assert.equal((await quote({available:maximum})).fingerprint,priced.fingerprint);
  controller.abort();
  await assert.rejects(quote(),{name:'AbortError'});
  const measurement={promptTokenCount:27000,candidatesTokenCount:1100};
  const actual=measureBookStructure(analysis,measurement,true);
  assert.deepEqual(actual,{credits:15,review:false});
  assert.equal(measureBookStructure(analysis,{...measurement,cachedContentTokenCount:20000},true).credits,7);
  for(const bad of [null,{}, {...measurement,cachedContentTokenCount:27001},{...measurement,toolUsePromptTokenCount:1}]){
    assert.deepEqual(measureBookStructure(analysis,bad,true),{credits:0,review:true});
  }
  assert.equal(measureBookStructure(analysis,measurement,false).credits,0);
  assert.deepEqual(measureBookStructure(analysis,{...measurement,candidatesTokenCount:5000},true),{credits:22,review:true});
  console.log('PASS exact count requests, combined ceiling, insufficient joint balance, cache and failed measurement');
  Object.assign(book,{a:analysis.cap,i:index.maxCredits,edition:plan.edition,coverage:plan.coverage,sizes:plan.batches.map(b=>b.count)});
  assert.ok((await begin(book)).dispatch);
  await db.query('insert into qa_books.manifests values($1,$2,$3)',[book.id,plan.revision,plan.profile]);
  const commit=()=>get('select qa_books.commit_index($1,$2,$3)',[owner,book.id,actual.credits]);
  const open=(user=owner,raw=book.raw)=>get('select qa_books.open_index($1,$2,$3)',[user,book.book,raw]);
  const store=params=>get('select qa_books.store_block($1,$2,$3,$4,$5,$6,$7,$8)',params);
  const vector=i=>Array.from({length:768},(_,k)=>Number(k===i));
  for(const [idx,b] of plan.batches.entries()){
    const n=idx+1,requests=JSON.parse(batchRequest(n)).requests;
    const reply={usageMetadata:{promptTokenCount:200*b.count},
      embeddings:requests.map((_,i)=>({values:vector(b.first+i)}))};
    await assert.rejects(verifiedIndexBlock(plan,n,{...reply,usageMetadata:null}));
    const packet=await verifiedIndexBlock(plan,n,reply);
    const bytes=Buffer.from(packet.body,'base64');
    const args=[owner,book.id,plan.revision,n,b.count,packet.receipt.tokens,bytes,packet.checksum];
    assert.equal(await store([randomUUID(),...args.slice(1)]),false);
    assert.equal(await store([...args.slice(0,-1),'1'.repeat(64)]),false);
    assert.ok(await store(args));assert.ok(await store(args));
    assert.equal(await open(),null);
    assert.equal((await commit()).state,n===1?'awaiting_index':'awaiting_book');
  }
  await save(book);
  await db.query('begin');
  await db.query("update qa_books.blocks set checksum=repeat('1',64) where job=$1 and ordinal=2",[book.id]);
  assert.equal((await commit()).state,'awaiting_index');
  assert.equal(await open(),null);
  await db.query('rollback');
  await expect(book,100-maximum,0,1);
  const charged=actual.credits+Math.ceil(plan.count*200*.00006);
  assert.equal((await commit()).charge,charged);
  assert.equal((await commit()).charge,charged);
  await expect(book,100-charged,1);
  assert.equal(await open(randomUUID()),null);
  assert.equal(await open(owner,hash('another')),null);
  assert.equal((await open()).parts.length,2);
  let fault='',queries=0;
  const search=createPreparedSearch({
    async manifest({source}){
      const meta=await open(owner,source);
      if(fault==='missing')meta.parts.pop();
      if(fault==='old')meta.profile='text-v1-768-s1';
      if(fault==='reordered')meta.parts.reverse();
      return meta;
    },
    async block({revision,ordinal}){
      const part=await get('select qa_books.open_index($1,$2,$3,$4,$5)',[owner,book.book,book.raw,revision,ordinal]);
      if(fault==='damaged')part.body='////'+part.body.slice(4);
      if(fault==='wrong')part.revision=hash('mismatch');
      return part;
    },
    async query({profile,revision}){
      queries++;
      return {profile,revision:fault==='query'?hash('mismatch'):revision,vector:vector(0)};
    },
  });
  const ask=()=>search(owner,book.book,book.source,new AbortController().signal,'Where is the blue lantern?');
  for(fault of ['missing','old','reordered','damaged','wrong'])await assert.rejects(ask());
  assert.equal(queries,0);
  fault='query';await assert.rejects(ask());
  fault='';assert.ok((await ask()).includes('Indigo Reef'));
  assert.equal(queries,2);
  await db.query("update user_books set bookmarks='[]' where user_id=$1 and id=$2",[owner,book.book]);
  assert.ok(await open());
  await db.query("update user_books set content='revised' where user_id=$1 and id=$2",[owner,book.book]);
  assert.equal(await open(),null);
  assert.equal(await get('select count(*)::int from qa_books.blocks where job=$1',[book.id]),0);
  await expect(book,100-charged,1);
  console.log('PASS stored vector bytes, receipt replay, damaged blocks, different profile, exact owner and edition, read and cleanup');
}
