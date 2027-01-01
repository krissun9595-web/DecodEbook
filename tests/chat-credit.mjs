// Offline Worker + disposable PostgreSQL. No provider, Supabase or Stripe traffic.
// node tests/chat-credit.mjs [--browser] [--assets=/path/to/dist] [--screenshots=/tmp/...]
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { build } from 'esbuild';
import { budgetFixture } from './chat-retrieval/budget-fixture.mjs';
import { runBudgetChecks } from './chat-retrieval/budget-checks.mjs';
import { PGlite } from '@electric-sql/pglite';
import { fixture, migrations } from './billing-schema.mjs';

const read=name=>readFileSync(new URL('../'+name,import.meta.url),'utf8');
const db=new PGlite();
const rows=async (sql,args=[]) => (await db.query(sql,args)).rows;
const row=async (...a)=>(await rows(...a))[0];
const value=async (...a)=>Object.values(await row(...a))[0];
const before=read('sql/_audit/billing_051_before.sql'),after=read('sql/_audit/billing_051_after.sql');
const inspectUsage=read('sql/_audit/billing_051_usage_check.sql');
const check=async sql=>{
  await db.exec('begin read only');
  try { return await row(sql); } finally { await db.exec('rollback'); }
};
const code=(await build({stdin:{contents:'export { default as worker, RetrievalBudget } from "./worker/index"; export {chatMeasurement,chatPrefixVersion} from "./worker/chat"; export {chatDocumentVersion,retrievedChatPrompt} from "./utils/chatDocument"; export {documentBatch,splitBook,selectBookPassages} from "./utils/chatPassages";',resolveDir:process.cwd()},
  bundle:true,platform:'node',format:'esm',write:false})).outputFiles[0].contents;
const {worker,RetrievalBudget,chatMeasurement,chatPrefixVersion,chatDocumentVersion,retrievedChatPrompt,documentBatch,splitBook,selectBookPassages}=await import('data:text/javascript;base64,'+Buffer.from(code).toString('base64'));
const search=budgetFixture(RetrievalBudget);
const env={RETRIEVAL_BUDGET:search.binding,SUPABASE_URL:'https://db.invalid',SUPABASE_SERVICE_ROLE_KEY:'local-service',
  SUPABASE_ANON_KEY:'anon',GEMINI_API_KEY:'local-fake',GEMINI_EMBEDDING_API_KEY:'local-vector',FAL_API_KEY:'local-fake',DEEPSEEK_API_KEY:'local-fake'};
const core='gemini-3.6-flash',ultra='gemini-3.1-pro-preview';
const body={model:core,source:{bookId:'offline-book',hash:'local-fixture',extractor:'v1'},book:'Reading sample',
  contents:[{role:'user',parts:[{text:'Synthetic document.'}]},{role:'model',parts:[{text:'Earlier answer.'}]},
    {role:'user',parts:[{text:'What does the author conclude?'}]}]};
const firstQuestion=body.contents.at(-1).parts[0].text;
const response=(data,status=200)=>new Response(JSON.stringify(data),{status,headers:{'Content-Type':'application/json'}});
const model={};
const reset=()=>Object.assign(model,{
  count:193963,calls:0,quotes:0,measured:{promptTokenCount:193963,candidatesTokenCount:724,cachedContentTokenCount:0},
  behavior:'ok',fault:'',faults:0,requests:[],pause:null,text:'A synthetic reply.',finish:'STOP',
  embeddings:[],vectorFault:'',pauseVector:null,pauseCount:null,
});
const wallet=owner=>value('select get_user_credits($1)',[owner]);
const balance=owner=>value('select get_available_with_holds($1)',[owner]);
const record=id=>row('select * from billing_chat_requests where quote_id=$1',[id]);
const usage=owner=>rows("select * from usage_logs where user_id=$1 and action='chat'",[owner]);
const failures=[];
const offlineFetch=async (url,options={})=>{
  const {hostname,pathname,search}=new URL(url);
  const headers=new Headers(options.headers);
  if (hostname==='db.invalid' && pathname==='/auth/v1/user') {
    const user=headers.get('authorization')?.split(' ')[1];
    if (user && await value('select exists(select 1 from auth.users where id=$1)',[user])) return response({id:user});
    return response({},401);
  }
  const p=options.body instanceof ReadableStream ? await new Response(options.body).json() : JSON.parse(options.body || '{}');
  if (hostname==='db.invalid') {
    assert.equal(headers.get('apikey'),'local-service');
    if (pathname==='/rest/v1/usage_logs') {
      const cols=Object.keys(p);
      assert.ok(cols.every(k=>/^[a-z_]+$/.test(k)));
      await rows('insert into usage_logs('+cols.join()+') values('+cols.map((_,i)=>'$'+(i+1)).join()+') on conflict(usage_id) do nothing',Object.values(p));
      return response({});
    }
    assert.match(pathname,/^\/rest\/v1\/rpc\/(billing_chat_(quote|start|status|finish)|reserve_credits|billing_release_reservation|get_user_credits)$/);
    const fn=pathname.split('/').at(-1),names=Object.keys(p);
    assert.ok(names.every(k=>/^p_[a-z_]+$/.test(k)));
    if (model.fault===fn && model.faults++<2) return response({},503);
    const r=await value('select '+fn+'('+names.map((k,i)=>k+'=> $'+(i+1)).join(',')+')',
      Object.values(p).map(v=>v!==null && typeof v==='object'?JSON.stringify(v):v));
    if (model.fault===fn+'_lost' && model.faults++===0) throw new TypeError('lost acknowledgement');
    return response(r);
  }
  if (hostname==='api.deepseek.com') {
    model.calls++;
    return response({choices:[{message:{content:'OK'}}],usage:{prompt_tokens:500,completion_tokens:50}});
  }
  if (hostname==='fal.run') { model.calls++; return response({images:[{url:'https://image.invalid/one'}]}); }
  assert.equal(hostname,'generativelanguage.googleapis.com');
  if(pathname.endsWith(':batchEmbedContents')) {
    assert.equal(pathname,'/v1beta/models/gemini-embedding-001:batchEmbedContents');
    assert.equal(headers.get('x-goog-api-key'),'local-vector');
    assert.equal(options.redirect,'manual');
    assert.equal(search,'');
    assert.ok(p.requests.every(r=>r.model==='models/gemini-embedding-001' && r.outputDimensionality===768));
    model.embeddings.push(p.requests);
    if(model.pauseVector)await model.pauseVector;
    if(model.vectorFault==='unavailable')return response({error:'Private provider detail'},503);
    if(model.vectorFault==='bad')return response({embeddings:[{values:[0.1]}]});
    if(model.vectorFault==='timeout')throw new DOMException('Timed out','TimeoutError');
    return response({embeddings:p.requests.map((r,index)=>{
      const values=Array(768).fill(0);
      values[0]=1;
      values[index%767+1]=0.1;
      return {values};
    })});
  }
  if (pathname.endsWith('/interactions')) {
    model.calls++;
    return response({steps:[]});
  }
  if (pathname.endsWith(':countTokens')) {
    model.quotes++;
    assert.equal(search,'');
    assert.equal(headers.get('x-goog-api-key'),'local-fake');
    assert.equal(p.generateContentRequest.model,'models/'+pathname.split('/').at(-1).split(':')[0]);
    assert.equal(p.contents,undefined);
    model.requests.push(p.generateContentRequest);
    if(model.pauseCount)await model.pauseCount;
    if (model.behavior==='bad_count') return response({totalTokens:'12'});
    if (model.behavior==='count_error') return response({},503);
    return response({totalTokens:model.count,cachedContentTokenCount:model.count});
  }
  assert.ok(pathname.endsWith(':generateContent'));
  model.calls++;
  model.requests.push(p);
  if (model.pause) await model.pause;
  switch (model.behavior) {
    case 'rejected':return response({error:{code:400,message:'no provider details in UI'}},400);
    case 'quota':return response({error:{code:429}},429);
    case 'ambiguous':return response({error:{code:500}},500);
    case 'timeout':throw new DOMException('Timed out','TimeoutError');
    case 'disconnect':throw new TypeError('Upstream unreachable');
    case 'empty':return response({});
  }
  return response({usageMetadata:model.measured,candidates:[{content:{parts:[{thought:true,text:'hidden'},{text:model.text}]},finishReason:model.finish}]});
};
const realFetch=globalThis.fetch;
globalThis.fetch=async (...args)=>{
  try {return await offlineFetch(...args);}
  catch(err) {
    if (!['lost acknowledgement','Timed out','Upstream unreachable'].includes(err.message)) failures.push(err);
    throw err;
  }
};
const route=async (uid,path,payload,extra={},custom=env)=>{
  const promises=[];
  const req=new Request('https://test.invalid/api/'+path,{
    method:'POST',headers:{...(uid?{Authorization:'Bearer '+uid}:{}),'Content-Type':'application/json',...extra},
    body:JSON.stringify(payload),
  });
  const res=await worker.fetch(req,custom,{waitUntil:p=>promises.push(p)});
  await Promise.all(promises);
  if (failures.length) throw failures.shift();
  return {code:res.status,data:await res.json()};
};
const post=async (u,path,p,code=200)=>{
  const r=await route(u,'chat/'+path,p);
  assert.equal(r.code,code,path+' '+JSON.stringify(r.data).slice(0,235));
  return r.data;
};
const quote=(u,p=body,code=200)=>post(u,'quote',p,code);
const send=(u,t,p=body,code=200)=>post(u,'send',{...p,id:t.id,maximum:t.maximum},code);
const inspect=(u,t,code=200)=>post(u,'status',{id:t.id},code);
const legacy=async (u,n,action='translate',id=randomUUID())=>{
  await rows('insert into usage_logs(user_id,usage_id,credits_cost,action) values ($1,$2,$3,$4) on conflict(usage_id) do nothing',[u,id,n,action]);
  return id;
};
const account=async (monthly=0,bonus=0,pack=0,tier='plus')=>{
  const u=randomUUID();
  await rows('insert into auth.users(id) values($1)',[u]);
  await rows("insert into profiles(id,first_seen_at,free_carried_over) values($1,now()-interval '2 months',$2)",[u,tier!=='free']);
  if (tier!=='free') {
    await rows("insert into subscriptions(user_id,tier,status,stripe_subscription_id,current_period_start,current_period_end,pack_credits_balance,pack_credits_purchased) values($1,$2,'active',$3,now()-interval '1 day',now()+interval '29 days',$4,$4)",[u,tier,'sub_'+u,pack]);
  }
  if (bonus) await rows('insert into bonus_credits(user_id,balance) values($1,$2)',[u,bonus]);
  const used=({plus:1000,pro:5000,free:500})[tier]-monthly;
  if (used) await legacy(u,used,'initial');
  assert.equal(await balance(u),monthly+bonus+pack);
  return u;
};
let total=0;
const test=async (name,run)=>{
  reset();
  search.reset();
  await run();
  if (failures.length) throw failures.shift();
  console.log('PASS',++total,name);
};
try {
  await db.exec(fixture);
  for (const file of migrations) {
    if (file.includes('/051_')) {
      const pre=await check(before);
      assert.ok(pre.prerequisites && pre.usage_id_unique && pre.names_available);
      assert.equal(pre.active_wallet_triggers,1);
    }
    await db.exec(read(file).replace('CREATE SCHEMA public;', 'CREATE SCHEMA IF NOT EXISTS public;'));
    if (file==='schema.sql') await db.exec('reset search_path; set row_security=on; set check_function_bodies=true;');
  }

  await test('051 preflight, RLS, owner-only tables, service RPCs, duplicate installation',async()=>{
    const audit=await check(after);
    assert.equal((await check(before)).names_available,false);
    assert.ok(audit.private_tables && audit.worker_only,JSON.stringify(audit));
    assert.equal(Number(audit.active_wallet_triggers),1);
    await db.exec(read(migrations.at(-1)));
    assert.deepEqual(await check(after),audit);
    for (const role of ['anon','authenticated','service_role']) {
      await db.exec('set role '+role);
      await assert.rejects(rows('select * from billing_chat_requests'),/permission denied/);
      await assert.rejects(rows('select * from billing_usage_adjustments'),/permission denied/);
      const sql='select billing_chat_status(gen_random_uuid(),gen_random_uuid(),false)';
      if (role!=='service_role') await assert.rejects(rows(sql),/permission denied/);
      else assert.equal((await value(sql)).state,'unknown');
      await db.exec('reset role');
    }
  });
  await test('no authentication or missing service keys, invalid and multi-turn legacy paths',async()=>{
    assert.equal((await route(null,'chat/quote',body)).code,401);
    const u=await account(100);
    for (const key of ['SUPABASE_SERVICE_ROLE_KEY','GEMINI_API_KEY']) {
      assert.equal((await route(u,'chat/quote',body,{},{...env,[key]:''})).code,503);
    }
    for (const extra of [{model:'unknown'},{tools:[{}]},{generationConfig:{maxOutputTokens:9999}},
      {systemInstruction:{}},{contents:[]},{contents:[body.contents[0],{role:'user',parts:[{functionCall:{}}]}]}]) {
      await quote(u,{...body,...extra},400);
    }
    for (const path of ['llm/generate','gemini/v1beta/models/'+core+':generateContent']) {
      for(const headers of [{},{'X-Db-Action':'chat'},{'X-Db-Action':'translate'}]) {
        assert.equal((await route(u,path,body,headers)).code,409);
      }
    }
    assert.equal((await route(u,'gemini/v1beta/models/'+core+':streamGenerateContent',body)).code,400);
    assert.equal(model.calls+model.quotes,0);
  });

  await test('60 cannot fund 92, a 40-credit balance admits a small uncached request',async()=>{
    const low=await account(60);
    assert.deepEqual(await quote(low,body,429),{state:'insufficient',available:60,maximum:92,tier:'plus'});
    assert.equal(model.calls,0);
    assert.equal(await balance(low),60);
    assert.equal((await usage(low)).length,0);
    const small=await account(40);
    model.count=20000;
    model.measured={promptTokenCount:20000,candidatesTokenCount:724};
    const t=await quote(small);
    assert.equal(t.maximum,14);
    assert.equal((await send(small,t)).charged,11);
    assert.equal((await record(t.id)).cached_tokens,null);
    assert.equal((await check(inspectUsage)).cached_tokens,null);
    assert.equal(await balance(small),29);
  });

  for (const [cached,input,output,charged] of [[0,193963,724,89],[192000,193313,643,11],[100000,193963,724,49]]) {
    await test('same input estimate, cache subset '+cached+' settles '+charged+' once',async()=>{
      const u=await account(100);
      model.measured={promptTokenCount:input,candidatesTokenCount:output,cachedContentTokenCount:cached};
      const t=await quote(u);
      assert.equal(t.maximum,92);
      assert.equal(await balance(u),100);
      assert.equal((await wallet(u)).credits_held,0);
      assert.equal((await usage(u)).length,0);
      const res=await send(u,t);
      assert.equal(res.text,model.text);
      assert.equal(res.charged,charged);
      const {model:name,...counted}=model.requests[0];
      assert.equal(name,'models/'+core);
      assert.deepEqual(counted,model.requests[1]);
      assert.deepEqual(counted.contents,body.contents);
      assert.match(counted.systemInstruction.parts[0].text,/reading assistant/);
      assert.equal(counted.generationConfig.maxOutputTokens,2048);
      assert.equal((await inspect(u,t)).charged,charged);
      assert.equal((await send(u,t)).charged,charged);
      assert.equal(model.calls,1);
      const receipt=await record(t.id);
      assert.equal(receipt.cached_tokens,cached);
      const trace=await check(inspectUsage);
      assert.deepEqual([trace.mode,trace.cached_tokens,trace.max_credits,trace.charged,trace.history_debit,
        trace.active_hold,trace.reconciled],['Core',cached,92,charged,charged,false,true]);
      for (const field of ['user_id','book_title','book','fingerprint','usage_id','quote_id']) assert.ok(!(field in trace));
      assert.equal(receipt.fingerprint,null);
      assert.equal((await wallet(u)).credits_held,0);
      assert.equal(await balance(u),100-charged);
      const debits=await usage(u);
      assert.equal(debits.length,1);
      assert.equal(debits[0].credits_cost,charged);
      assert.equal(debits[0].tokens_used,input+output);
      assert.equal(debits[0].usage_id,receipt.usage_id);
      assert.notEqual(receipt.usage_id,t.id);
      assert.ok(!JSON.stringify([receipt,debits]).includes(firstQuestion));
      assert.ok(!JSON.stringify([receipt,debits]).includes(model.text));
    });
  }
  await test('unknown count or stale pricing fails closed before generation',async()=>{
    const u=await account(1000);
    for (const behavior of ['bad_count','count_error']) {
      model.behavior=behavior;
      await quote(u,body,503);
    }
    model.behavior='ok';
    model.count=1048577;
    await quote(u,body,413);
    model.count=193963;
    model.fault='billing_chat_quote';
    await quote(u,body,503);
    model.fault="";
    const t=await quote(u);
    await rows("update billing_chat_requests set valid_until=now()-interval '1 second' where quote_id=$1",[t.id]);
    assert.equal((await send(u,t,body,409)).state,'requote');
    assert.equal(model.calls,0);
    assert.equal(await balance(u),1000);
  });

  await test('prompt, source, title, history, question, tariff, model, limit and owner are bound',async()=>{
    const u=await account(1000),other=await account(1000);
    const t=await quote(u);
    assert.equal((await send(other,t,body,409)).state,'requote');
    assert.equal((await post(other,'cancel',{id:t.id},409)).state,'requote');
    assert.equal((await record(t.id)).state,'quoted');
    for (const changed of [
      {...body,model:ultra},{...body,book:'New title'},
      ...['bookId','hash','extractor'].map(k=>({...body,source:{...body.source,[k]:'new'}})),
      ...[0,1,2].map(i=>{ const p=structuredClone(body); p.contents[i].parts[0].text+=' changed';return p; }),
    ]) {
      assert.equal((await send(u,await quote(u),changed,409)).state,'requote');
    }
    // Simulate a different instruction/rate snapshot on a Worker replacement.
    await rows("update billing_chat_requests set fingerprint=repeat('f',64) where quote_id=$1",[t.id]);
    assert.equal((await send(u,t,body,409)).state,'requote');
    assert.equal((await send(u,{...await quote(u),maximum:3},body,409)).state,'requote');
    assert.equal(model.calls,0);
    assert.equal(await balance(u),1000);
  });
  await test('stable document version across devices and questions, isolated by owner, book, extraction, instructions and mode',async()=>{
    const user=await account(1000),other=await account(1000);
    const part={text:'Page 1\r\n\uE013第四章 & Ω\nPage 2\u0000'};
    const sourceFor=async (u=user,bookId='same-book',extractor='e1',p=part)=>({
      bookId,extractor,hash:await chatDocumentVersion(u,bookId,extractor,p),
    });
    const instruction={parts:[{text:'Fixed instruction'}]};
    const document={role:'user',parts:[part]};
    const key=async (source,owner=user,mode=core,doc=document,sys=instruction)=>
      chatPrefixVersion(owner,source,mode,sys,doc);
    const s=await sourceFor(),prefix=await key(s);
    assert.ok(prefix && prefix!==s.hash);
    assert.equal(await key(JSON.parse(JSON.stringify(s))),prefix);
    assert.equal(await key(s,other),null);
    assert.equal(await key(s,user,core,{...document,parts:[{text:'Changed'}]}),null);
    assert.notEqual(await key(await sourceFor(other),other),prefix);
    assert.notEqual(await key(await sourceFor(user,'same-title')),prefix);
    assert.notEqual(await key(await sourceFor(user,'same-book','e2')),prefix);
    assert.notEqual(await key(s,user,ultra),prefix);
    assert.notEqual(await key(s,user,core,document,{parts:[{text:'Updated'}]}),prefix);
    const raw={inlineData:{mimeType:'application/pdf',data:'YQ=='}};
    const binary=await sourceFor(user,'same-book','e1',raw);
    assert.ok(await key(binary,user,core,{...document,parts:[raw]}));
    assert.equal(await key(binary,user,core,{...document,parts:[{inlineData:{data:'YQ==',mimeType:'image/png'}}]}),null);

    const a={...body,source:s,contents:[document,...body.contents.slice(1)]};
    const b={...a,contents:[document,{role:'user',parts:[{text:'A different chat'}]}]};
    const qa=await quote(user,a), qb=await quote(user,b);
    assert.notEqual(qa.id,qb.id);
    assert.equal(qa.maximum,92);
    assert.equal(qb.maximum,92);
    assert.deepEqual(model.requests[0].contents[0],model.requests[1].contents[0]);
    assert.deepEqual(model.requests[0].systemInstruction,model.requests[1].systemInstruction);
    assert.deepEqual(model.requests[1].contents,b.contents);
    assert.equal(model.requests[0].cachedContent,undefined);
    assert.equal(JSON.stringify(qa).includes(s.hash),false);
    assert.equal((await record(qa.id)).fingerprint===prefix,false);
    assert.equal((await send(user,qa,b,409)).state,'requote');
    assert.equal(model.calls,0);
    assert.equal((await wallet(user)).credits_held,0);
    assert.equal((await send(user,qb,b)).charged,89);
    assert.equal((await record(qb.id)).fingerprint,null);
    assert.equal(await balance(user),911);
  });

  await test('version mismatch cannot reserve, count a changed document or send stale content',async()=>{
    const user=await account(1000),other=await account(1000);
    const {bookId,extractor}=body.source;
    const hash=await chatDocumentVersion(user,bookId,extractor,body.contents[0].parts[0]);
    const a={...body,source:{bookId,extractor,hash}};
    for (const [u,p] of [[other,a],[user,{...a,source:{...a.source,bookId:'other'}}],
        [user,{...a,source:{...a.source,extractor:'e2'}}],
        [user,{...a,contents:[{role:'user',parts:[{text:'Revised'}]},...a.contents.slice(1)]}]]) {
      assert.equal((await quote(u,p,409)).state,'invalid');
    }
    assert.equal(model.quotes,0);
    const t=await quote(user,a);
    const doc={role:'user',parts:[{text:'Revised'}]};
    const b={...a,contents:[doc,...a.contents.slice(1)]};
    assert.equal((await send(user,t,b,409)).state,'requote');
    b.source={...a.source,hash:await chatDocumentVersion(user,bookId,extractor,doc.parts[0])};
    assert.equal((await send(user,t,b,409)).state,'requote');
    const u=await quote(user,b);
    assert.equal((await send(user,u,{...b,model:ultra},409)).state,'requote');
    assert.equal(model.calls,0);
    assert.equal((await wallet(user)).credits_held,0);
    assert.equal(await balance(user),1000);
  });

  await test('account changed after quote and two separate confirmations on 100 credits',async()=>{
    const u=await account(100),t=await quote(u),other=await quote(u);
    let resume;
    model.pause=new Promise(r=>{resume=r;});
    const job=send(u,t);
    await waitFor(()=>model.calls===1);
    assert.equal((await wallet(u)).credits_held,92);
    assert.equal(await balance(u),8);
    assert.equal((await usage(u)).length,0);
    assert.equal((await send(u,t,body,202)).state,'running');
    assert.equal((await send(u,other,body,429)).available,8);
    assert.equal((await post(u,'cancel',{id:t.id},202)).held,true);
    assert.equal(model.calls,1);
    resume();
    assert.equal((await job).charged,89);
    assert.equal(await balance(u),11);
  });
  await test('cancellation wins before dispatch, expired quotes are lazily removed',async()=>{
    const u=await account(100),t=await quote(u);
    assert.equal((await post(u,'cancel',{id:t.id})).charged,0);
    assert.equal((await send(u,t)).state,'released');
    assert.equal(model.calls,0);
    const old=await quote(u);
    await rows("update billing_chat_requests set valid_until=now()-interval '1 hour' where quote_id=$1",[old.id]);
    await quote(u);
    assert.equal(await record(old.id),undefined);
    assert.equal(await balance(u),100);
  });
  for (const [monthly,bonus,pack,split] of [[100,0,0,[89,0,0]],[0,100,0,[0,89,0]],
      [0,0,100,[0,0,89]],[40,60,0,[40,49,0]],[20,0,80,[20,0,69]],[20,30,50,[20,30,39]]]) {
    await test('wallet split '+[monthly,bonus,pack].join('/'),async()=>{
      const u=await account(monthly,bonus,pack),t=await quote(u);
      await send(u,t);
      const entry=await row('select allowance_used,bonus_used,pack_used,uncovered from credit_usage_allocations where usage_id=$1',[(await record(t.id)).usage_id]);
      assert.deepEqual(Object.values(entry),[...split,0]);
      assert.equal(await balance(u),11);
    });
  }

  await test('old unreserved usage cannot consume another job’s allowance or permanent credits',async()=>{
    for(const [i,action] of ['chat','translate','generateImage','tts','videoVeo','videoSeedance','analyzeBookStructure','extractConcepts','podcastScript'].entries()){
      const u=i%2 ? await account(40,30,30) : await account(100);
      const t=await quote(u);
      const prior=model.calls;
      let resume;
      model.pause=new Promise(r=>{resume=r;});
      const job=send(u,t);
      await waitFor(()=>model.calls>prior);
      const id=await legacy(u,60,action);
      await legacy(u,60,action,id);
      assert.equal(await value('select credits_cost from usage_logs where usage_id=$1',[id]),8);
      assert.equal(await value('select requested-charged from billing_usage_adjustments where user_id=$1',[u]),52);
      assert.equal(await balance(u),0);
      assert.equal((await wallet(u)).credits_held,92);
      resume();
      assert.equal((await job).charged,89);
      assert.equal(await balance(u),3);
    }
  });
  await test('another live media hold blocks a chat and a chat hold blocks competing routes',async()=>{
    const u=await account(100),id=randomUUID();
    assert.equal((await value('select reserve_credits($1,$2,14)',[u,id])).ok,true);
    assert.equal((await quote(u,body,429)).available,86);
    assert.equal(await value('select billing_release_reservation($1,$2)',[u,id]),true);
    const t=await quote(u);
    let resume;
    model.pause=new Promise(r=>{resume=r;});
    const job=send(u,t);
    await waitFor(()=>model.calls===1);
    const missingPrompt=await route(u,'seedance/generate',{model:'dreamina-seedance-2-0-mini-260615'});
    assert.equal(missingPrompt.code,400);
    assert.equal(await balance(u),8);
    for (const [path,payload,h={}] of [
      ['gemini/v1beta/models/'+core+':generateContent',{contents:[body.contents[0]]},{'X-Db-Action':'extractConcepts'}],
      ['fal/image',{model:'fal-ai/nano-banana-2',prompt:'fixture'}],
      ['seedance/generate',{model:'dreamina-seedance-2-0-mini-260615',prompt:'Synthetic scene',duration:5,resolution:'720p'}],
      ['gemini/v1beta/interactions',{model:'gemini-3.8-flash-tts',input:[{content:[{text:'a'.repeat(5000)}]}]}],
    ]) {
      const x=await route(u,path,payload,h);
      assert.equal(x.code,429,path+' '+JSON.stringify(x.data));
      assert.equal(x.data.credits_available,8);
    }
    // Retired video cannot be offered even with a valid wallet.
    const retired=await route(u,'gemini/v1beta/models/veo-3.1-fast:predictLongRunning',{});
    assert.equal(retired.code,410);
    assert.equal(await balance(u),8);
    model.pause=null;
    const translate=await route(u,'llm/generate',{model:'deepseek-flash',contents:[body.contents[0]],creditAction:'translate'});
    assert.equal(translate.code,200);
    assert.equal(await balance(u),7);
    resume();
    await job;
    assert.equal(await balance(u),10);
    assert.equal(model.calls,2);
  });

  await test('old allowance retained through renewal and old permanent portion remains held',async()=>{
    const u=await account(50,20,30),t=await quote(u);
    let resume;
    model.pause=new Promise(r=>{resume=r;});
    const job=send(u,t);
    await waitFor(()=>model.calls===1);
    await rows("update subscriptions set current_period_start=current_period_end,current_period_end=current_period_end+interval '1 month',paid_invoice_id='in_local_2' where user_id=$1",[u]);
    assert.equal((await wallet(u)).credits_held,42);
    assert.equal(await balance(u),1008);
    await legacy(u,1020);
    assert.equal(await balance(u),0);
    assert.equal((await wallet(u)).pack_credits,30);
    resume();
    assert.equal((await job).charged,89);
    assert.equal(await balance(u),3);
    assert.equal((await wallet(u)).credits_used,1000);
    assert.deepEqual(await row("select allowance_used,bonus_used,pack_used,uncovered from credit_usage_allocations where usage_id=$1",[(await record(t.id)).usage_id]),
      {allowance_used:50,bonus_used:12,pack_used:27,uncovered:0});
  });

  await test('Free hold crossing first activation uses the carried balance once',async()=>{
    const u=await account(100,0,0,'free'),t=await quote(u);
    let resume;
    model.pause=new Promise(r=>{resume=r;});
    const job=send(u,t);
    await waitFor(()=>model.calls===1);
    assert.equal(await value("select carry_over_free_credits($1)",[u]),100);
    await rows("insert into subscriptions(user_id,tier,status,stripe_subscription_id,current_period_start,current_period_end) values($1,'plus','active',$2,now(),now()+interval '1 month')",[u,'new_'+u]);
    assert.equal(await balance(u),1008);
    resume();
    await job;
    assert.equal(await balance(u),1011);
    assert.equal((await wallet(u)).credits_used,0);
    assert.equal((await wallet(u)).bonus_credits,11);
  });

  await test('measured overrun stops at the confirmed price, partial answer carries a receipt',async()=>{
    const u=await account(100),t=await quote(u);
    model.measured={promptTokenCount:243000,candidatesTokenCount:4096,thoughtsTokenCount:5000,toolUsePromptTokenCount:22};
    model.finish='MAX_TOKENS';
    const reply=await send(u,t);
    assert.equal(reply.partial,true);
    assert.equal(reply.charged,92);
    assert.equal(await balance(u),8);
    const saved=await record(t.id);
    assert.equal(saved.measured,119);
    assert.equal(saved.reason,'capped');
    assert.equal(saved.thought_tokens,5000);
    assert.equal(saved.tool_tokens,22);
    assert.equal((await usage(u))[0].output_tokens,4096);
    assert.equal((await usage(u))[0].credits_cost,92);
  });

  await test('Ultra 200k price boundary and thinking cost are independent of end-user tariff',async()=>{
    for(const input of [199999,200000,200001]){
      const u=await account(500),p={...body,model:ultra};
      model.count=input;
      model.measured={promptTokenCount:input,candidatesTokenCount:500,thoughtsTokenCount:7000,cachedContentTokenCount:10000};
      const t=await quote(u,p);
      assert.equal(t.maximum,150);
      assert.equal(model.requests.at(-1).generationConfig.maxOutputTokens,8192);
      assert.equal(model.requests.at(-1).generationConfig.thinkingConfig,undefined);
      assert.equal((await send(u,t,p)).charged,117);
      const saved=await record(t.id);
      const supplier=(input-9000)*(input>200000?4:2)+7500*(input>200000?18:12);
      assert.equal(Number(saved.supplier_microusd),supplier);
      assert.equal(Number(saved.extra_microusd),Math.max(0,supplier-500000));
    }
    const sample={promptTokenCount:193963,candidatesTokenCount:724};
    for (const [at,supplier] of [[Date.UTC(2026,11,30),148187],[Date.UTC(2027,0,1),296375]]) {
      const m=chatMeasurement(core,sample,92,at);
      assert.equal(m.credits,89);
      assert.equal(m.supplier,supplier);
    }
  });

  await test('document and audio parts survive both calls without client tools',async()=>{
    const u=await account(100);
    const file={role:'user',parts:[{inlineData:{mimeType:'application/pdf',data:'YQ=='}}]};
    const voice={role:'user',parts:[{inlineData:{mimeType:'audio/webm',data:'Yg=='}},{text:'Respond to this audio input.'}]};
    const prompt={...body,contents:[file,body.contents[1],voice]};
    await send(u,await quote(u,prompt),prompt);
    assert.deepEqual(model.requests[0].contents,model.requests[1].contents);
    assert.deepEqual(model.requests[1].contents,prompt.contents);
    assert.equal(JSON.stringify(await record((await row("select quote_id from billing_chat_requests where user_id=$1",[u])).quote_id)).includes('Yg=='),false);
  });

  for (const reason of ['rejected','quota','ambiguous','disconnect','timeout','empty','malformed','bad_cache','zero_output_with_text','no_answer']) {
    await test('upstream '+reason+' cannot trigger a second generation',async()=>{
      const u=await account(100),t=await quote(u);
      model.behavior=reason;
      if(reason==='malformed') model.measured={promptTokenCount:'1000',candidatesTokenCount:-15};
      if(reason==='bad_cache') model.measured.cachedContentTokenCount=200000;
      if(reason==='zero_output_with_text') model.measured.candidatesTokenCount=0;
      if(reason==='no_answer') model.text='';
      const rejected=['rejected','quota'].includes(reason);
      const code=rejected?200:202;
      const r=await send(u,t,body,code);
      assert.equal(r.state,rejected?'released':'review');
      assert.equal(await balance(u),rejected || reason==='no_answer'?100:8);
      if (reason==='no_answer') assert.equal((await record(t.id)).measured,89);
      assert.equal((await send(u,t,body,code)).state,r.state);
      assert.equal(model.calls,1);
      if(!rejected){
        await rows("update credit_reservations set expires_at=now()-interval '1 minute' where user_id=$1",[u]);
        assert.equal(await balance(u),100);
        const checked=await inspect(u,t,202);
        assert.equal(checked.held,false);
        assert.equal(checked.charged,0);
        assert.equal(await value('select count(*)::int from credit_reservations where user_id=$1',[u]),0);
      }
      assert.equal((await usage(u)).length,0);
    });
  }
  await test('database errors before dispatch, lost claim and crash recovery remain fail closed',async()=>{
    for(const fault of ['billing_chat_start','billing_chat_start_lost']){
      const u=await account(100),t=await quote(u);
      model.fault=fault;
      model.faults=0;
      assert.equal((await send(u,t,body,202)).state,'pending');
      model.fault='';
      const held=fault.endsWith('_lost');
      const cancel=await post(u,'cancel',{id:t.id},held?202:200);
      assert.equal(cancel.held===true,held);
      assert.equal(await balance(u),held?8:100);
      if (held) {
        await rows("update credit_reservations set expires_at=now()-interval '1 second' where user_id=$1",[u]);
        assert.equal(Number((await check(after)).expired_running),1);
        assert.equal((await inspect(u,t,202)).charged,0);
      }
    }
    assert.equal(model.calls,0);
  });
  await test('lost settlement acknowledgement retries the same write, no duplicate charge',async()=>{
    const u=await account(100),t=await quote(u);
    model.fault='billing_chat_finish_lost';
    const reply=await send(u,t);
    assert.equal(reply.charged,89);
    assert.equal(reply.text,model.text);
    assert.equal(model.faults,2);
    assert.equal(model.calls,1);
    assert.equal(await balance(u),11);
    assert.equal((await usage(u)).length,1);
  });
  await test('write outage after generation is traceable, cannot trigger another payment',async()=>{
    const u=await account(100),t=await quote(u);
    model.fault='billing_chat_finish';
    const r=await send(u,t,body,202);
    assert.equal(r.state,'pending');
    assert.equal(r.text,undefined);
    assert.equal((await inspect(u,t,202)).held,true);
    assert.equal((await send(u,t,body,202)).state,'running');
    assert.equal(model.calls,1);
    assert.equal(model.faults,2);
    assert.equal((await usage(u)).length,0);
  });
  await test('a failed allocation rolls back the debit but preserves the numeric proof',async()=>{
    const u=await account(0,0,100),t=await quote(u);
    await rows('alter table credit_usage_allocations add constraint chat_allocation_error check (pack_used=0) not valid');
    try {
      assert.equal((await send(u,t,body,202)).state,'review');
      assert.equal(await balance(u),8);
      assert.equal((await wallet(u)).pack_credits,100);
      assert.equal((await record(t.id)).measured,89);
      assert.equal((await record(t.id)).reason,'allocation');
      assert.equal((await usage(u)).length,0);
    } finally { await rows('alter table credit_usage_allocations drop constraint chat_allocation_error'); }
    const result=await value("select billing_chat_finish($1,$2,$3)",[u,t.id,JSON.stringify({outcome:'measured',credits:999})]);
    assert.equal(result.charged,89);
    assert.equal(await balance(u),11);
    assert.equal(model.calls,1);
  });
  await test('late result after hold expiry and renewal cannot consume fresh credits',async()=>{
    const u=await account(100),t=await quote(u);
    let resume;
    model.pause=new Promise(r=>{resume=r;});
    const job=send(u,t,body,202);
    await waitFor(()=>model.calls===1);
    await rows("update credit_reservations set expires_at=now()-interval '1 second' where user_id=$1",[u]);
    await rows("update subscriptions set current_period_start=current_period_end,current_period_end=current_period_end+interval '1 month' where user_id=$1",[u]);
    const id=randomUUID();
    assert.ok((await value('select reserve_credits($1,$2,1)',[u,id])).ok);
    resume();
    assert.equal((await job).charged,0);
    assert.equal(await balance(u),999);
    assert.equal((await usage(u)).length,0);
    const saved=await record(t.id);
    assert.equal(saved.reason,'late_result');
    assert.equal(saved.measured,89);
  });
  await test('aggregates mask IDs and distinguish capped and review cases from missing debits',async()=>{
    const audit=await check(after);
    assert.equal(Number(audit.allocation_issues),0);
    assert.equal(Number(audit.chat_issues),0);
    assert.equal(Number(audit.capped),1);
    assert.ok(Number(audit.review)>0 && Number(audit.adjustments)>0);
    assert.ok(Object.values(audit).every(x=>typeof x==='boolean' || Number.isFinite(Number(x))));
    const original=await rows(read('sql/_audit/billing_release_check.sql'));
    for(const r of original.filter(x=>x.level==='block')) assert.equal(Number(r.n),0,r.metric);
  });

  await test('both read-only audits flag a missing allocation and a debit discrepancy',async()=>{
    const u=await account(100),t=await quote(u);
    await send(u,t);
    const {usage_id}=await record(t.id);
    await db.exec('begin');
    try {
      await rows('update usage_logs set credits_cost=17 where usage_id=$1',[usage_id]);
      for(const sql of [before,after]) assert.equal(Number((await row(sql)).allocation_issues),1);
      await rows('delete from credit_usage_allocations where usage_id=$1',[usage_id]);
      for(const sql of [before,after]) assert.equal(Number((await row(sql)).allocation_issues),1);
      assert.equal(Number((await row(after)).chat_issues),1);
    } finally { await db.exec('rollback'); }
    assert.equal(Number((await check(after)).allocation_issues),0);
  });
  await test('timeout cleanup retains evidence on next quote, late numeric proof never debits',async()=>{
    const u=await account(100),t=await quote(u);
    model.behavior='timeout';
    await send(u,t,body,202);
    await rows("update credit_reservations set expires_at=now()-interval '1 second' where user_id=$1",[u]);
    await rows("update billing_chat_requests set hold_until=now()-interval '1 second' where quote_id=$1",[t.id]);
    await quote(u);
    const r=await record(t.id);
    assert.equal(r.reason,'timeout');
    assert.equal(r.charged,0);
    assert.equal(await value('select count(*)::int from credit_reservations where user_id=$1',[u]),0);
    const late=JSON.stringify({outcome:'measured',input:193963,output:724,credits:89,supplier:296375,extra:0});
    await value("select billing_chat_finish($1,$2,$3)",[u,t.id,late]);
    assert.equal((await record(t.id)).measured,89);
    assert.equal((await record(t.id)).charged,0);
    assert.equal(await balance(u),100);
  });
  await test('Plus hold survives a same-cycle Pro upgrade, deep spend and a subsequent renewal',async()=>{
    const u=await account(100),t=await quote(u);
    let resume;
    model.pause=new Promise(r=>{resume=r;});
    const job=send(u,t);
    await waitFor(()=>model.calls===1);
    await rows("update subscriptions set tier='pro',paid_invoice_id='in_local_upgrade' where user_id=$1",[u]);
    assert.equal(await balance(u),4008);
    await legacy(u,4008);
    assert.equal(await balance(u),0);
    await rows("update subscriptions set current_period_start=current_period_end,current_period_end=current_period_end+interval '1 month',paid_invoice_id='in_local_3' where user_id=$1",[u]);
    assert.equal(await balance(u),5000);
    resume();
    assert.equal((await job).charged,89);
    assert.equal(await balance(u),5000);
    assert.equal(await value("select sum(delta)::int from credit_ledger where user_id=$1 and billing_key like 'settle:%'",[u]),89);
  });
  await test('only authenticated requests with a dedicated secret can embed, never a generation or wallet debit',async()=>{
    const u=await account(100);
    const path='chat/embeddings',payload={task:'document',texts:['one','two']};
    assert.equal((await route(null,path,payload)).code,401);
    assert.equal((await route(u,path,payload,{},{...env,GEMINI_EMBEDDING_API_KEY:''})).code,503);
    for(const data of [{...payload,task:'bad'}, {...payload,task:'query'}, {...payload,model:'other'},
      {...payload,texts:[]},{...payload,texts:[' ']},{...payload,texts:Array(97).fill('xx')},
      {...payload,texts:['x'.repeat(4001)]}])assert.equal((await route(u,path,data)).code,400);
    const oversized={...payload,texts:Array(90).fill('文'.repeat(1100))};
    assert.equal((await route(u,path,oversized)).code,413);
    assert.equal((await route(u,path,oversized,{'content-length':'10'})).code,413);
    assert.equal(model.embeddings.length,0);
    const a=await route(u,path,payload);
    assert.deepEqual(a.data.vectors.map(x=>x.length),[768,768]);
    assert.equal(model.embeddings[0][0].taskType,'RETRIEVAL_DOCUMENT');
    assert.equal((await route(u,path,{task:'query',texts:['where?']})).code,200);
    assert.equal(model.embeddings[1][0].taskType,'RETRIEVAL_QUERY');
    for(const fault of ['timeout','bad','unavailable']){
      model.vectorFault=fault;
      assert.deepEqual(await route(u,path,payload),{code:503,data:{state:'unavailable'}});
    }
    assert.equal(await balance(u),100);
    assert.equal(model.calls+model.quotes,0);
    assert.equal((await usage(u)).length,0);
    assert.equal((await wallet(u)).credits_held,0);
  });

  await test('UTF-8 and escaped long text batches resume at exactly the next passage',async()=>{
    const u=await account(100);
    const book=Array.from({length:120},(_,i)=>i+'. '+'中文😀"\\\t\n'.repeat(160)+'。').join('\n\n');
    const passages=splitBook(book);
    const texts=[];
    let batches=0;
    while(texts.length<passages.length) {
      const batch=documentBatch(passages,texts.length);
      assert.ok(batch.length>0 && batch.length<=96);
      const data={task:'document',texts:batch};
      assert.ok(Buffer.byteLength(JSON.stringify(data))<=250000);
      const r=await route(u,'chat/embeddings',data);
      assert.equal(r.code,200);
      assert.equal(r.data.vectors.length,batch.length);
      texts.push(...batch);
      batches++;
    }
    assert.ok(batches>1);
    assert.deepEqual(texts,passages.map(x=>x.text));
  });

  await test('synthetic Core counters settle once through 051, duplicate sends cannot generate twice',async()=>{
    const u=await account(100);
    const samples=JSON.parse(read('tests/fixtures/metering/synthetic.json')).events.filter(e=>e.ok && e.input);
    assert.equal(samples.length,6);
    const source={bookId:'synth',hash:await chatDocumentVersion(u,'synth','text',{text:'Fixture edition'}),extractor:'text'};
    for(const s of samples){
      model.count=s.retrievedTokens;
      model.measured={promptTokenCount:s.input,candidatesTokenCount:s.output};
      if(s.cached!=null)model.measured.cachedContentTokenCount=s.cached;
      const prompt=await retrievedChatPrompt(u,source,'Test',core,'Evidence: '+s.stage,[],[{text:'Question '+s.stage}]);
      const t=await quote(u,prompt);
      assert.equal(t.maximum,s.max);
      assert.equal((await send(u,t,prompt)).charged,s.credits);
      assert.equal((await send(u,t,prompt)).charged,s.credits);
      const rec=await record(t.id);
      assert.equal(rec.state,'settled');
      assert.equal(rec.cached_tokens,s.cached);
      assert.equal(rec.charged,s.credits);
      const allocation=await row('select * from credit_usage_allocations where usage_id=$1',[rec.usage_id]);
      assert.ok(allocation);
      assert.equal((await check(inspectUsage)).reconciled,true);
    }
    assert.equal(model.calls,6);
    assert.equal((await usage(u)).length,6);
    assert.equal((await wallet(u)).credits_held,0);
    assert.equal(await balance(u),92);
    assert.equal(Number((await check(after)).allocation_issues),0);
  });

  await test('retrieved requests bind owner, source revision, excerpts, mode and recent conversation before generation',async()=>{
    const u=await account(1000),v=await account(1000);
    const source={bookId:'synth',extractor:'v1',hash:await chatDocumentVersion(u,'synth','v1',{text:'Cold book'})};
    const p=await retrievedChatPrompt(u,source,'Sample',core,'Excerpt one.',body.contents.slice(0,2),[{text:'Question'}]);
    assert.ok(!JSON.stringify(p).includes('Cold book'));
    const q=await quote(u,p);
    await quote(v,p,409);
    assert.equal(model.quotes,1);
    for(const i of [0,1,2,3,4]) {
      const b=structuredClone(p);
      b.contents[i].parts[0].text+=' edited';
      const ticket=await quote(u,p);
      assert.equal((await send(u,ticket,b,409)).state,'requote');
      // A 051 fingerprint mismatch consumes the quote, without consuming credits.
      if(i>0)assert.equal((await send(u,ticket,p)).state,'released');
    }
    assert.equal((await send(u,await quote(u,p),{...p,model:ultra},409)).state,'requote');
    assert.equal(model.calls,0);
    assert.equal(await balance(u),1000);
    assert.equal((await send(u,q,p)).charged,89);
    assert.equal(model.calls,1);
  });
  await test('Staging retrieval audit: three exact samples, unrelated usage excluded and distinct cache states',async()=>{
    const audit=read('sql/_audit/billing_051_staging_rag_20261224.sql');
    const inspectSample=async()=>{
      await db.exec('begin read only');
      try { return await rows(audit); } finally { await db.exec('rollback'); }
    };
    const u=await account(4704,500,5000,'pro');
    await rows("update auth.users set email='reader+qa051@example.invalid' where id=$1",[u]);
    const insert=async(mode,time,input,output,cached,book='Offline book')=>{
      model.count=input;
      model.measured={promptTokenCount:input,candidatesTokenCount:output};
      if(cached!==null)model.measured.cachedContentTokenCount=cached;
      const request={...body,book,model:mode};
      const t=await quote(u,request);
      const result=await send(u,t,request);
      assert.equal(result.state,'settled');
      await rows("update usage_logs set created_at=$1 where usage_id=(select usage_id from billing_chat_requests where quote_id=$2)",
        ['2026-12-24 '+time+'+08',t.id]);
      return result.charged;
    };
    assert.equal(await balance(u),10204);
    // The three matching samples use Staging times (to the second), input, output and debits.
    // The fractional times, cache counters, reservations and unrelated rows are local fixtures.
    assert.equal(await insert(core,'17:32:16.0123',1539,143,null),2);
    assert.equal(await balance(u),10202);
    assert.equal(await insert(core,'17:33:21.9999',2622,314,0),2);
    assert.equal(await balance(u),10200);
    const a=await inspectSample();
    assert.deepEqual(a.map(r=>[r.sample,r.cache_status,r.cached_tokens,r.reconciled,r.monthly,r.bonus,r.pack]),
      [['Core 1','unreported',null,true,2,0,0],['Core 2','zero',0,true,2,0,0]]);
    // Even same-book activity before or after the sample must not be used as a substitute.
    await insert(ultra,'22:50:31.9999',1539,98,0);
    await insert(ultra,'22:50:33',1539,98,0);
    await insert(ultra,'22:50:32',1539,98,0,'Unrelated chapter');
    await insert(ultra,'22:50:32',1539,99,0);
    assert.deepEqual(await inspectSample(),a);
    assert.equal(await insert(ultra,'22:50:32.875',1539,98,256),2);
    const all=await inspectSample();
    assert.deepEqual(all.slice(0,2),a);
    assert.equal(all.length,3);
    assert.equal(all[2].sample,'Ultra 1');
    assert.equal(all[2].cache_status,'hit');
    assert.equal(all[2].cached_tokens,256);
    assert.equal(all[2].beijing,'2026-12-24 22:50:32');
    assert.deepEqual([all[2].input_tokens,all[2].output_tokens,all[2].charged,all[2].history,all[2].monthly],[1539,98,2,2,2]);
    assert.ok(all[2].reconciled);
    assert.doesNotMatch(JSON.stringify(all),/example\.invalid|Offline book|Unrelated chapter|gemini|quote_id|usage_id/);
    await rows("insert into auth.users(id,email) values($1,'other+qa051@example.invalid')",[randomUUID()]);
    assert.deepEqual(await inspectSample(),[]);
  });

  await runBudgetChecks({account,balance,usage,value,wallet,route,model,env,test,search,splitBook,documentBatch});

  if (process.argv.includes('--browser')) {
    const {runBrowser}=await import('./chat-browser.mjs');
    await runBrowser({account,balance,inspect,route,model,reset,usage,wallet,rows,waitFor,test,search});
  }
  console.log('TOTAL',total,'passed. All provider and database calls were local fixtures.');

} catch(e) {
  console.error(String(e.stack || e).split('\n').map(l=>l.slice(0,500)).join('\n'));
  if (e.detail) console.error(e.detail);
  process.exitCode=1;
} finally {
  globalThis.fetch=realFetch;
  search.close();
  await db.close();
}
async function waitFor(fn) {
  for(let i=0;i<500;i++) {
    if (fn()) return;
    await new Promise(r=>setTimeout(r,5));
  }
  throw new Error('No model invocation');
}
