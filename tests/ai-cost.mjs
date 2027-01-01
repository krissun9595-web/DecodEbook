// Offline only. Real Worker + disposable PostgreSQL, no provider keys or network.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { randomUUID as uuid } from 'node:crypto';
import { build } from 'esbuild';
import { PGlite } from '@electric-sql/pglite';
import { budgetFixture } from './chat-retrieval/budget-fixture.mjs';
import { verifyAttributionStorage, verifyRetrievalAttribution } from './chat-retrieval/cost-attribution.mjs';
import { fixture,migrations } from './billing-schema.mjs';
const read=f=>readFileSync(f,'utf8');
const db=new PGlite();
const exec=s=>db.exec(s);
const rows=async(s,p=[])=> (await db.query(s,p)).rows;
const row=async(...a)=>(await rows(...a))[0];
const value=async(...a)=>Object.values(await row(...a))[0];
const check=async f=>{
  await exec('begin read only');
  try {return await rows(read(f));} finally {await exec('rollback');}
};
const report=async name=>check('sql/_audit/billing_054_staging_'+name+'.sql');
const event=live=>db.query("insert into public.billing_events(account_scope, livemode, event_id, event_type, object_id, state) values('offline',$1,$2,'local_case','offline','processed')",[live,uuid()]);
const installBase=async()=>{
  await exec(fixture);
  for (const f of migrations) {
    await exec(read(f).replace('CREATE SCHEMA public;', 'CREATE SCHEMA IF NOT EXISTS public;'));
    if (f==='schema.sql') await exec('reset search_path;set row_security=on;set check_function_bodies=true;');
  }
};
const loadWorker=async()=>{
 const code=(await build({stdin:{contents:'export {default as worker,RetrievalBudget} from "./worker/index";export {batchesPerBookRequest} from "./worker/bookPreparationRoute";export {createPreparedBookClient} from "./services/preparedBookClient";export * from "./utils/translationBatch";export * from "./worker/aiCost";export * from "./worker/aiCostObserver";export {createBookTasks} from "./worker/bookPreparation";export {createBookProvider} from "./worker/bookAnalysisProvider";export {creditsForAction} from "./services/pricing";',resolveDir:process.cwd()},bundle:true,platform:'node',format:'esm',write:false})).outputFiles[0].text;
 return import('data:text/javascript;base64,'+Buffer.from(code).toString('base64'));
};
const {worker,RetrievalBudget,createPreparedBookClient,batchesPerBookRequest,translateBatch,INVALID_BATCH,makeCostReceipt,createCostObserver,readMediaProof,outputState,createBookTasks,createBookProvider,creditsForAction}=await loadWorker();
const U=uuid(), V=uuid(), PRO='gemini-3.1-pro-preview',CORE='gemini-3.6-flash', DEEP='deepseek-flash';
const addOwner=async id=>db.query("insert into auth.users(id,email,email_confirmed_at) values($1,$2,now())",[id,id+'@example.invalid']);
const sql=read('sql/054_ai_cost_receipts.sql');
const write=async (owner,proof)=>value("select public.billing_record_ai_cost($1,$2::jsonb)",[owner,JSON.stringify(proof)]);
const meta=(input,output,thought,cached=0)=>({usageMetadata:{promptTokenCount:input,candidatesTokenCount:output,thoughtsTokenCount:thought,cachedContentTokenCount:cached,totalTokenCount:input+output+(thought??0)}});
const receipt=(tag={},data=meta(1000,200,1380),outcome='output',o={})=>({...makeCostReceipt({action:'translate',source:'sdk',model:PRO,reference:uuid(),...tag},{outcome,data,...o},Date.now(),uuid()),video_key:null,delivery_guard:false});
const schema='sql/053_book_preparation.sql';
const start=Date.UTC(2026,11,27,10);
const make=(tag,obs,at=start)=>makeCostReceipt({source:'sdk',model:PRO,action:'translate',...tag},obs,at,uuid());
const proof=(tag,data,at=start)=>make(tag,{data,outcome:'output'},at);
let passed=0;
const test=async(name,run)=>{
  await run();
  console.log('PASS '+(++passed)+' '+name);
};
const noShadow=p=>assert.deepEqual([p.zero_fee,p.half_fee,p.full_fee],[null,null,null]);
const costly=meta(194799,72,1086);
const ds={model:DEEP,choices:[{message:{content:'Useful',reasoning_content:'DO-NOT-STORE'},finish_reason:'stop'}],
  usage:{prompt_tokens:2000,prompt_cache_hit_tokens:500,prompt_cache_miss_tokens:1500,
    completion_tokens:2200,completion_tokens_details:{reasoning_tokens:2100},total_tokens:4200}};
const key='DO-NOT-STORE';
const bookText='DO-NOT-STORE: private book body';
const userMessage={role:'user',parts:[{text:bookText}]};
const audio='AQID'.repeat(16);
const imageModel='gemini-3.1-flash-image';
const imageBytes=Buffer.alloc(70000);
imageBytes.writeUInt32BE(0x89504e47); imageBytes.writeUInt32BE(0x0d0a1a0a,4);
imageBytes.write('IHDR',12); imageBytes.writeUInt32BE(4096,16); imageBytes.writeUInt32BE(3072,20);
const img={candidates:[{content:{parts:[{text:key},{inlineData:{mimeType:'image/png',data:imageBytes.toString('base64')}}]}}],
  usageMetadata:{promptTokenCount:200,thoughtsTokenCount:20,candidatesTokenCount:404,totalTokenCount:624,
    candidatesTokensDetails:[{modality:'TEXT',tokenCount:4},{modality:'IMAGE',tokenCount:400}]}};
const talk={steps:[{content:[{type:'audio',data:audio}]}],output_audio:{data:audio},
  usage:{total_input_tokens:18,total_output_tokens:410,total_thought_tokens:0,total_tokens:428,total_tool_use_tokens:0,
    output_tokens_by_modality:[{modality:'audio',tokens:410}]}};

async function measurement(){
  await test('054 operator sample: balance deltas, included and split thought costs, no invented cache hit or per-batch rounding',()=>{
    const sample=JSON.parse(read('tests/fixtures/metering/translation-staging.json'));
    const {balances:b,result:groups}=sample;
    assert.equal(groups.length,3);
    const posted=[...groups].sort((a,b)=>a.history_beijing.localeCompare(b.history_beijing));
    let available=b.before;
    for(const g of posted){
      assert.equal(g.result,'comparable');assert.equal(g.delivery_guard,true);
      assert.equal(g.history_lines,groups.length);assert.equal(g.matched_books,1);
      assert.equal(g.available_now,b.afterUltra);assert.equal(g.charged,g.page_credits);
      for(const field of ['other_credits','other_unlinked_attempts','active_holds','wallet_checks','missing','repeated','fallback_credits','prefetch_credits'])
        assert.equal(g[field],0,field);
      available-=g.charged;
      assert.equal(available,sample.history_balances[g.history_beijing.slice(-8)]);
    }
    const sum=k=>groups.reduce((n,g)=>n+g[k],0);
    assert.equal(sum('usage_rows'),5);assert.equal(sum('charged'),7);
    assert.deepEqual([0,1,2].map(i=>groups.reduce((n,g)=>n+g.preview_credits[i],0)),[7,16,25]);
    assert.equal(b.afterCore,b.afterOriginal);assert.equal(b.afterCore,b.afterFrenchReopen);
    const core=groups.filter(g=>g.mode==='core');
    assert.equal(core.length,2);
    assert.equal(b.before-b.afterCore,core.reduce((n,g)=>n+g.charged,0));
    for(const g of core){
      const r=proof({model:DEEP,source:'compatible'},{usage:{prompt_tokens:g.input_tokens,
        prompt_cache_hit_tokens:g.cached_tokens,completion_tokens:g.reported_output,
        completion_tokens_details:{reasoning_tokens:g.thought_tokens},
        total_tokens:g.input_tokens+g.reported_output}},
        Date.parse(g.history_beijing.replace(' ','T')+'+08:00'));
      assert.equal(g.usage_rows,1);assert.equal(g.output_basis,'included');
      assert.equal(r.supplier_nano,Math.round(g.estimated_usd*1e9));
      assert.equal(r.thought_nano,Math.round(g.thought_component_usd*1e9));
      assert.deepEqual([r.zero_fee,r.half_fee,r.full_fee],g.preview_credits);
    }
    const u=groups.find(g=>g.mode==='ultra');
    assert.equal(u.charged,b.afterCore-b.afterUltra);assert.equal(u.usage_rows,3);
    assert.equal(u.cached_tokens,null);assert.equal(u.estimated_usd,null);
    assert.equal(u.cost_basis,'partial');assert.equal(u.output_basis,'split');
    // This row is a sum over three calls, so only linear USD components
    // can be checked by aggregating. Credits use each batch's own ceiling.
    const byCache=n=>proof({},meta(u.input_tokens,u.reported_output,u.thought_tokens,n));
    const partial=byCache(null);
    assert.equal(partial.estimate,'partial');
    assert.equal(partial.thought_nano,Math.round(u.thought_component_usd*1e9));
    assert.equal(byCache(u.input_tokens).supplier_nano,71285800);
    assert.equal(byCache(0).supplier_nano,73282000);
    assert.deepEqual(u.preview_credits,[5,14,23]);
  });
  await test('Staging Medium reader: per-batch full charges match both confirmed writes and History under every cache split',()=>{
    const sample=JSON.parse(read('tests/fixtures/metering/medium-staging.json'));
    const sums=k=>sample.batches.reduce((n,b)=>n+b[k],0);
    assert.deepEqual(['input','output','thought','old','full','posted'].map(sums),[898,648,2084,4,11,11]);
    assert.equal(sample.balanceBefore-sample.balanceAfter,sums('posted'));
    let min=0,max=0,thought=0;
    for(const b of sample.batches){
      assert.equal(b.capped,false);assert.equal(b.posted,b.full);
      // The price is monotonic in cached input. Both extremes give
      // identical rounded debits even though the supplier cost can differ.
      const replay=cached=>proof({thinkingLevel:'MEDIUM',purpose:'page'},
        meta(b.input,b.output,b.thought,cached),Date.parse(b.loggedAt));
      const lo=replay(b.input),hi=replay(0);
      for(const r of [lo,hi]){
        assert.equal(r.thinking_setting,sample.thinking);
        assert.deepEqual([r.baseline,r.full_fee],[b.old,b.full]);
      }
      min+=lo.supplier_nano;max+=hi.supplier_nano;thought+=hi.thought_nano;
    }
    assert.deepEqual([min,max,thought],[32963600,34580000,25008000]);
    assert.equal(sums('elapsedMs'),19411);
    const [a,b]=sample.batches;
    assert.equal(Date.parse(b.loggedAt)-Date.parse(a.loggedAt)+a.elapsedMs,23255);
  });
  await test('Pacific Dec 27 Ultra SKU rows reconcile to three reader operations, including the later Medium pair',()=>{
    const file=name=>JSON.parse(read('tests/fixtures/metering/'+name+'.json'));
    const [high]=file('translation-staging').result.filter(g=>g.mode==='ultra');
    const first=file('medium-staging');
    const {report:r,requestCheck:check,additionalMedium:later}=file('ultra-sku-2026-12-27');
    const medium=[...first.batches,...later.batches];
    const highCalls=first.invocationComparison.high.calls;
    const times=[...highCalls.map(c=>c.eventAt),...medium.map(b=>b.loggedAt)];
    const pacific=new Intl.DateTimeFormat('sv-SE',{timeZone:'America/Los_Angeles',dateStyle:'short'});
    for(const t of times){
      assert.ok(check.startUTC<=t && t<check.asOfUTC);
      assert.equal(pacific.format(new Date(t)),r.expectedPacificDay);
    }
    assert.equal(new Set(times).size,7);
    assert.deepEqual(check.successfulCallsByGroup,[high.usage_rows,first.batches.length,later.batches.length]);
    assert.equal(high.output_basis,'split');
    const sum=k=>medium.reduce((n,b)=>n+b[k],0);
    const visible=high.reported_output+sum('output'),thoughts=high.thought_tokens+sum('thought');
    assert.deepEqual([visible,thoughts],[1895,8821]);
    assert.equal(high.input_tokens+sum('input'),r.input.tokens);
    assert.equal(visible+thoughts,r.output.tokens);
    // Only costs are prorated. All credits come from confirmed, per-batch writes.
    assert.equal(r.input.subtotalMicros+r.output.subtotalMicros-r.discountsMicros+r.taxMicros,r.totalMicros);
    assert.equal(Math.round(r.output.subtotalMicros*thoughts/r.output.tokens),150737);
    assert.equal(Math.round(r.input.subtotalMicros*sum('input')/r.input.tokens+
      r.output.subtotalMicros*(sum('output')+sum('thought'))/r.output.tokens),87048);
    for(const b of medium){
      assert.equal(b.capped,false);
      for(const cached of [0,b.input]){
        const replay=proof({thinkingLevel:'MEDIUM',purpose:'page'},meta(b.input,b.output,b.thought,cached),Date.parse(b.loggedAt));
        assert.equal(replay.full_fee,b.posted);
      }
    }
    assert.deepEqual(medium.map(b=>b.posted),[6,5,5,4]);
    assert.equal(high.charged+sum('posted'),25);
  });
  await test('same Worker timing boundary for historical default and Medium, no second count for application logs',()=>{
    const base=JSON.parse(read('tests/fixtures/metering/translation-staging.json'));
    const trial=JSON.parse(read('tests/fixtures/metering/medium-staging.json'));
    const {high,medium}=trial.invocationComparison;
    assert.equal(high.worker,base.workerAtTest);
    assert.equal(medium.worker,trial.workerAtTest);
    assert.equal(high.calls.length,base.result.find(g=>g.mode==='ultra').usage_rows);
    assert.equal(medium.calls.length,trial.batches.length);
    const breakdown=({calls})=>{
      const sum=calls.reduce((ms,r)=>ms+r.wallMs,0);
      const gaps=calls.slice(1).map((r,i)=>Date.parse(r.eventAt)-r.wallMs-Date.parse(calls[i].eventAt));
      return [sum,gaps,sum+gaps.reduce((n,t)=>n+t,0)];
    };
    assert.deepEqual(breakdown(high),[40175,[478,519],41172]);
    assert.deepEqual(breakdown(medium),[20322,[3331],23653]);
    assert.equal(trial.browserElapsedMs,null);
  });
  await test('Ultra separate counts and split price bands, including the known 118-credit case',()=>{
    const p=proof({action:'chat',source:'chat'},costly);
    assert.equal(p.output_basis,'split');
    assert.deepEqual([p.baseline,p.zero_fee,p.half_fee,p.full_fee],[118,118,120,122]);
    assert.equal(p.supplier_nano,194799*2000+(72+1086)*12000);
    assert.equal(p.thought_nano,1086*12000);
    assert.equal(proof({},meta(200000,5,9)).band,'standard');
    assert.equal(proof({},meta(200001,5,9)).supplier_nano,200001*4000+14*18000);
    assert.equal(proof({model:CORE},meta(1000,50,0),Date.UTC(2027,0,1)-1).output_rate,3750);
    assert.equal(proof({model:CORE},meta(1000,50,0),Date.UTC(2027,0,1)).output_rate,7500);
  });
  await test('Core compatible completion includes reasoning once, cache subset has no second input debit',()=>{
    const p=proof({source:'compatible',model:DEEP},ds);
    assert.equal(p.output_basis,'included');assert.equal(p.api_version,'chat_completions_v1');
    assert.equal(p.supplier_nano,500*3+1500*150+2200*600);
    assert.equal(p.thought_nano,2100*600);
    assert.equal(p.cache_saved_nano,500*(150-3));
    assert.equal(p.baseline,p.full_fee);
    assert.equal(p.zero_fee,creditsForAction('translate',DEEP,{inTok:2000,outTok:100}));
    assert.equal(p.full_fee,p.zero_fee); // Both still round to the one-credit minimum.
    const larger=proof({source:'compatible',model:DEEP},{...ds,usage:{...ds.usage,completion_tokens:3200,total_tokens:5200}});
    assert.equal(larger.full_fee,2); assert.equal(larger.zero_fee,1); assert.equal(larger.baseline,2);
    const peak=proof({source:'compatible',model:DEEP},ds,Date.UTC(2026,11,28,2));
    assert.equal(peak.estimate,'partial');
    assert.equal(peak.band,'possible_peak');
    assert.equal(peak.baseline,p.baseline);
    assert.equal(peak.supplier_nano,2*p.supplier_nano);
  });
  await test('missing, explicit zero, invalid, budget zero, unknown release and unpriced models stay distinct',()=>{
    const missing=proof({},meta(1300,350,undefined,null)), zero=proof({},meta(1300,350,0));
    assert.equal(missing.thought_tokens,null);
    assert.equal(missing.cached_tokens,null);
    assert.equal(missing.estimate,'partial');
    noShadow(missing);
    assert.equal(zero.thought_tokens,0);
    assert.equal(zero.cached_tokens,0);
    assert.equal(zero.zero_fee,zero.full_fee);
    assert.equal(zero.estimate,'standard');
    const forbidden=proof({model:CORE,budget:0},meta(15,13,9));
    assert.equal(forbidden.unexpected,true);noShadow(forbidden);
    assert.equal(forbidden.thinking_setting,'disabled');assert.equal(zero.thinking_setting,'default');
    assert.equal(proof({thinkingLevel:'LOW'},costly).thinking_setting,'low');
    assert.equal(proof({budget:-1},costly).thinking_setting,'dynamic');
    assert.equal(proof({thinkingLevel:key},costly).thinking_setting,'unknown');
    assert.equal(proof({budget:320},costly).thinking_setting,'budget');
    for(const mismatch of [{totalTokenCount:1500},{candidatesTokenCount:2.5},{promptTokenCount:true},
      {cachedContentTokenCount:1301},{thoughtsTokenCount:-1},{thoughtsTokenCount:'17'},
      {candidatesTokensDetails:[{modality:'IMAGE',tokenCount:6}]}]){
      const input=meta(1300,350,9);
      Object.assign(input.usageMetadata,mismatch);
      const p=proof({},input);
      assert(p.conflict); noShadow(p);
      assert.equal(p.supplier_nano,null);
    }
    const tool=meta(10,2,0); Object.assign(tool.usageMetadata,{toolUsePromptTokenCount:3,totalTokenCount:15});
    const p=proof({},tool); assert.equal(p.unexpected,true); noShadow(p);
    assert.equal(p.supplier_nano,null);
    for(const wrong of [
      {...ds,usage:{...ds.usage,prompt_cache_miss_tokens:111}},
      {...ds,usage:{...ds.usage,completion_tokens_details:{reasoning_tokens:2222}}}
    ])assert.equal(proof({model:DEEP,source:'compatible'},wrong).conflict,true);
    assert.equal(proof({}, {...costly,modelVersion:PRO+'-001'}).reported_model,PRO+'-001');
    const safe=proof({model:key,action:key,purpose:key,requestedSize:key,reference:key},{...costly,modelVersion:key});
    assert(!JSON.stringify(safe).includes(key)); assert.equal(safe.supplier_nano,null); noShadow(safe);
    const changed=proof({}, {...costly,modelVersion:CORE});noShadow(changed);
    assert.equal(changed.reported_model,'unknown');
  });
  await test('no reprice for partial response, replay, prefetch, tools, fixed or conflicting output',()=>{
    for (const outcome of ['unknown','invalid','failed','truncated','empty']) {
      const p=make({},{outcome,data:costly});noShadow(p);assert.ok(p.supplier_nano>0);
    }
    for (const purpose of ['prefetch','fallback']) noShadow(proof({purpose},costly));
    for (const action of ['quickDefinition','translateFigureText','generateImage','tts']) noShadow(proof({action},costly));
    assert.equal(proof({action:'quickDefinition',model:CORE},costly).mode,'ultra');
    assert.equal(proof({action:'quickDefinition',model:'gemini-2.5-flash-lite'},costly).mode,'core');
    assert.equal(outputState({candidates:[{content:{parts:[{thought:true,text:key}]}}]},'sdk'),'empty');
    assert.equal(outputState({candidates:[{finishReason:'MAX_TOKENS',content:{parts:[{text:'only part'}]}}]},'sdk'),'truncated');
    assert.equal(outputState({choices:[{message:{content:'x'},finish_reason:'length'}]},'compatible'),'truncated');
    const multi=proof({},{...costly,candidates:[{},{}]});assert(multi.unexpected);noShadow(multi);
  });
  await test('large media metadata, speech, separate image subcounts and bounded reads, original bytes unchanged',async()=>{
    const raw=JSON.stringify({...img,key,description:'text 日本語 " \\ 🔑'.repeat(1300)});
    const src=new Response(raw);
    const parsed=await readMediaProof(src.clone());
    assert.equal(await src.text(),raw);
    const payload=parsed.candidates[0].content.parts[1].inlineData.data;
    assert(payload.length<=4096);
    assert.equal(outputState(parsed,'image'),'output');
    const p=proof({source:'image',action:'generateImage',model:imageModel,requestedSize:'4K'},parsed);
    assert.deepEqual([p.width_px,p.height_px,p.image_count,p.requested_size],[4096,3072,1,'4K']);
    assert.equal(p.supplier_nano,200*500+24*3000+400*60000);
    assert(!JSON.stringify(p).includes(key));
    assert.equal(outputState({candidates:[{content:{parts:[{text:key}]}}]},'image'),'empty');
    assert.equal(outputState(talk,'speech'),'output');
    const a=proof({source:'speech',action:'tts',model:'gemini-3.8-flash-tts'},talk);
    assert.equal(a.audio_tokens,410);assert.equal(a.supplier_nano,18*500+410*9000);
    assert.equal(proof({source:'speech',action:'tts',model:'gemini-3.8-flash-tts'},
      {...talk,usage:{...talk.usage,output_tokens_by_modality:undefined}}).audio_tokens,null);
    const escaped={str:'你😀◯"\\'.repeat(5),text:'a'.repeat(4094)+'\u0001'.repeat(10),tail:1};
    const bytes=new TextEncoder().encode(JSON.stringify(escaped));
    const split=new Response(new ReadableStream({start(c){
      for(let i=0;i<bytes.length;i+=7)c.enqueue(bytes.slice(i,i+7));
      c.close();
    }}));
    const small=await readMediaProof(split);
    assert.equal(small.str,escaped.str);
    assert.equal(small.tail,1);
    await assert.rejects(()=>readMediaProof(new Response('{bad')),/Invalid media/);
    await assert.rejects(()=>readMediaProof(new Response('['+'0,'.repeat(200000)+'1]')),/Invalid media/);
  });
  await test('staging opt-in, exact retry and isolated failure with diagnostic metadata only',async()=>{
    const cfg={AI_COST_RECEIPTS:'054',ENVIRONMENT:'staging'};
    const seen=[],pending=[];
    const ctx={waitUntil:p=>pending.push(p)};
    const send=async(owner,e)=>{seen.push([owner,e]); if(seen.length===1) throw Error(key); return true;};
    for(const env of [{},{...cfg,ENVIRONMENT:'production'},{ENVIRONMENT:'staging'},{...cfg,AI_COST_RECEIPTS:'yes'}])
      assert.equal(createCostObserver(env,U,ctx,send),undefined);
    assert.equal(createCostObserver(cfg,key,ctx,send),undefined);
    const observe=createCostObserver(cfg,U,ctx,send);
    const record=observe({source:'compatible',model:DEEP,action:'translate',reference:uuid(),purpose:key});
    record({outcome:'output',data:ds,task:key});record({outcome:'failed'});
    await Promise.all(pending);
    assert.equal(seen.length,2);assert.deepEqual(seen[0],seen[1]);assert(!JSON.stringify(seen).includes(key));
    const tag={source:'video_end',model:'veo-3.1-fast',action:'videoVeo',reference:uuid()};
    for(const u of [U,U,V])createCostObserver(cfg,u,ctx,send)(tag)({outcome:'output',task:key});
    await Promise.all(pending);
    // Digest promises can settle out of order. Compare the actual owners.
    const keys=owner=>seen.slice(2).filter(([id])=>id===owner).map(([,r])=>r.video_key);
    const mine=keys(U),other=keys(V);
    assert.deepEqual([seen.length,mine.length,other.length],[5,2,1]);
    for(const hash of [...mine,...other])assert.match(hash,/^[0-9a-f]{64}$/);
    assert.equal(mine[0],mine[1]);assert.notEqual(mine[0],other[0]);
    assert(!JSON.stringify(seen).includes(key));
  });
}

async function storage(){
  await installBase();
  await test('staging-only migration refuses missing prerequisites, no evidence and mixed environments',async()=>{
    const blocked=async()=>{
      const [p]=await report('before');
      assert.equal(p.ready,false);
      await assert.rejects(()=>exec(sql),/054 requires/);
      await exec('rollback');
      assert.equal(await value("select to_regclass('public.ai_cost_receipts')"),null);
    };
    await blocked();
    await exec(read(schema));
    await blocked();
    await event(false); await event(true); await blocked();
    await exec('delete from public.billing_events where livemode');
    await addOwner(U);await addOwner(V);
  });
  await test('preflight rejects schema drift, missing wallet uniqueness and disabled RLS before creating any object',async()=>{
    for(const [fault,marker] of [
      ['alter table public.billing_chat_requests rename thought_tokens to missing_counter','required_columns'],
      ['alter table public.book_preparations disable row level security','protected_tables'],
      ['drop index public.usage_logs_usage_id_key','usage_id_unique']
    ]) {
      await exec('begin;'+fault);
      const q=await row(read('sql/_audit/billing_054_staging_before.sql'));
      assert.equal(q[marker],false);assert.equal(q.ready,false);
      const guard=sql.slice(sql.indexOf('do $$'),sql.indexOf('create table public.ai_cost_receipts'));
      assert.match(guard,/054 requires/);
      await assert.rejects(()=>exec(guard),/054 requires/);
      await exec('rollback');
      assert.equal(await value("select to_regclass('public.ai_cost_receipts')"),null);
    }
  });
  await test('no dependency on 052, wallet unchanged, no client rights and no direct service-role table access',async()=>{
    const [p]=await report('before');assert.equal(p.ready,true);
    await exec(sql);
    const [a]=await report('after');
    for(const name of ['private_table','worker_only','sandbox_only','no_debit_trigger']) assert.equal(a[name],true,name);
    for(const name of ['usage_rows','allocations','active_holds','active_wallet_triggers','bonus_balance','pack_balance']) assert.equal(p[name],a[name],name);
    assert.equal(a.attempts,0);
    assert.equal((await report('before'))[0].names_available,false);
    assert.equal((await report('compare'))[0].result,'no_receipts');
    assert.equal((await report('costs'))[0].result,'no_receipts');
    await assert.rejects(()=>exec(sql),/054 requires/);await exec('rollback');
    for(const role of ['authenticated','anon','service_role']){
      await exec('set role '+role);
      try{
        await assert.rejects(()=>rows('select * from public.ai_cost_receipts'),/permission denied/);
        if(role!=='service_role')await assert.rejects(()=>write(U,receipt()),/permission denied/);
      } finally {await exec('reset role');}
    }
  });
  await test('strict flat numeric schema, owner isolation, immutable retry, no content or ledger rows',async()=>{
    const a=receipt();
    await exec('set role service_role');
    try {
      assert.equal(await write(U,a),true);
      assert.equal(await write(U,a),true);
      assert.equal(await write(V,a),false);
      assert.equal(await write(U,{...a,budget:7}),false);
      for (const change of [{raw:key},{user_id:V},{usage_id:uuid()},{received_at:new Date().toISOString()},
        {model:{response:key}},{source:undefined},{raw_error:key},{reasoning_content:key}]) {
        assert.equal(await write(U,{...receipt(),...change}),false);
      }
      for (const change of [{model:key},{reported_model:key},{action:key},{purpose:key},{video_key:key},{input_tokens:-1}]) {
        await assert.rejects(()=>write(U,{...receipt(),...change}),/violates check constraint/);
      }
      for (const source of ['chat','index','structure','repair'])assert.equal(await write(U,receipt({source})),false);
    } finally {await exec('reset role');}
    const [r]=await rows('select * from public.ai_cost_receipts');
    assert.equal(r.attempt_id,a.attempt_id);
    assert.equal(r.user_id,U);
    assert(!JSON.stringify(r).includes(key));
    assert.equal(await value('select count(*) from public.ai_cost_receipts'),1);
    assert.equal(await value('select count(*) from public.usage_logs'),0);
    assert.equal((await report('compare'))[0].result,'no_usage');
    assert.equal((await report('costs'))[0].no_matching_charge,1);
  });
  await test('video repeated completion has a single receipt per owner, an unrelated attempt is retained',async()=>{
    const a={...receipt({source:'video_end',model:'veo-3.1-fast',action:'videoVeo'},{durationSeconds:8}),video_key:'a'.repeat(64)};
    assert.equal(await write(U,a),true);
    assert.equal(await write(U,{...a,attempt_id:uuid()}),true);
    assert.equal(await write(U,{...a,attempt_id:uuid(),outcome:'empty'}),false);
    assert.equal(await write(U,{...a,attempt_id:uuid(),video_key:'b'.repeat(64)}),true);
    assert.equal(await value("select count(*) from public.ai_cost_receipts where source='video_end'"),2);
    await event(true);
    for(const name of ['costs','compare']) assert.equal((await report(name))[0].result,'check_staging');
    await exec('delete from public.billing_events where livemode');
    await db.query('delete from auth.users where id=$1',[U]);
    assert.equal(await value('select count(*) from public.ai_cost_receipts'),0);
    await addOwner(U);
  });
  await verifyAttributionStorage({test,read,check,exec,rows,value,event,receipt,owner:U,other:V,write,snapshot});
}


const env={SUPABASE_URL:'https://db.invalid',SUPABASE_SERVICE_ROLE_KEY:'local-service',
  SUPABASE_ANON_KEY:'anon',GEMINI_API_KEY:'local-fake',GEMINI_EMBEDDING_API_KEY:'local-vector',
  FAL_API_KEY:'local-fake',DEEPSEEK_API_KEY:'local-fake',BYTEPLUS_API_KEY:'local-fake',
  AI_COST_RECEIPTS:'054',ENVIRONMENT:'staging'};
const disabled={...env,AI_COST_RECEIPTS:undefined};
const balance=owner=>value('select get_available_with_holds($1)',[owner]);
const response=(data,status=200)=>new Response(JSON.stringify(data),{status,headers:{'Content-Type':'application/json'}});
const getProof=id=>row("select * from ai_cost_receipts where usage_id=$1 and source<>'video_start'",[id]);
const getUsage=id=>row("select * from usage_logs where usage_id=$1",[id]);
const snapshot=async()=>row(`select (select count(*) from usage_logs) as usages,
  (select count(*) from credit_usage_allocations) as allocations,
  (select count(*) from ai_cost_receipts) as proofs,
  (select count(*) from credit_reservations) as holds,
  (select sum(credits_cost) from usage_logs) as credits`);
const account=async user=>{
  await rows("insert into profiles(id,first_seen_at,free_carried_over) values($1,now()-interval '2 months',true)",[user]);
  await rows("insert into subscriptions(user_id,tier,status,stripe_subscription_id,current_period_start,current_period_end) values($1,'pro','active',$2,now()-interval '1 day',now()+interval '29 days')",[user,'sub_'+user]);
  assert.equal(await balance(user),5000);
};
const model={calls:0,writes:0,mode:'ok',count:194799,answer:null};
const ordinary=(data=meta(1000,100,1380))=>({...data,candidates:[{content:{parts:[{thought:true,text:key},{text:'public result'}]},finishReason:'STOP'}]});
const observed=[];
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
      model.logPosts?.push(p);
      if(model.rejectDebit)return response({},400);
      const cols=Object.keys(p);
      assert.ok(cols.every(k=>/^[a-z_]+$/.test(k)));
      const inserted=await rows('insert into usage_logs('+cols.join()+') values('+cols.map((_,i)=>'$'+(i+1)).join()+') on conflict(usage_id) do nothing returning credits_cost',Object.values(p));
      if(model.loseDebit){model.loseDebit=false;throw new TypeError('lost acknowledgement');}
      if(headers.get('prefer')?.includes('return=representation')){
        assert.equal(new URLSearchParams(search).get('select'),'credits_cost');
        return response(inserted);
      }
      return response({});
    }
    assert.match(pathname,/^\/rest\/v1\/rpc\/(book_prepare_[a-z_]+|billing_record_ai_cost|billing_record_retrieval_event|billing_chat_(quote|start|status|finish)|reserve_credits|billing_release_reservation|get_user_credits|get_available_with_holds)$/);
    const fn=pathname.split('/').at(-1),names=Object.keys(p);
    if (fn==='billing_record_retrieval_event') {
      assert.deepEqual([...names].sort(),['p_event','p_kind','p_operation','p_user']);
      assert.match(p.p_operation,/^[0-9a-f]{64}$/);
      model.links.push(p);
      if (model.linkFault==='missing') return response({},404);
      if (model.linkFault==='refused') return response(false);
    }
    assert.ok(names.every(k=>/^p_[a-z_]+$/.test(k)));
    if(fn==='reserve_credits' && model.noReserve)return response({},503);
    if(fn==='billing_record_ai_cost'){
      assert.equal(p.p_receipt.user_id,undefined);
      assert(!JSON.stringify(p).includes(key));
      assert.ok(options.signal);
      model.writes++;
      observed.push(p.p_receipt);
      if(model.mode==='unavailable') return response({},503);
    }
    const r=await value('select '+fn+'('+names.map((k,i)=>k+'=> $'+(i+1)).join(',')+')',
      Object.values(p).map(v=>v!==null && typeof v==='object'?JSON.stringify(v):v));
    if (fn==='billing_record_retrieval_event' && model.linkFault==='lost') {
      model.linkFault=null;
      throw new TypeError('lost acknowledgement');
    }
    if (fn==='billing_record_ai_cost' && model.mode==='lost') {
      model.mode='ok';
      throw new TypeError('lost acknowledgement');
    }
    if (model.mode==='book' && model.loseBookAcks && (fn==='book_prepare_structure' || fn==='book_prepare_store' ||
      (fn==='billing_record_ai_cost' && !model.seen.has(p.p_receipt.attempt_id)))) {
      if(fn==='billing_record_ai_cost')model.seen.add(p.p_receipt.attempt_id);
      throw new TypeError('lost acknowledgement');
    }
    return response(r);
  }
  assert.ok(['api.deepseek.com','fal.run','ark.ap-southeast.bytepluses.com','generativelanguage.googleapis.com'].includes(hostname),hostname);
  assert.ok(!headers.has('X-Db-Retrieval'));
  if(model.links && /:(batchEmbedContents|embedContent)$/.test(pathname)){
    model.embeddings++;
    if(model.vectorFault==='network')return response({},503);
    const embedding={values:[1,...Array(767).fill(0)]};
    const usageMetadata=model.vectorFault==='unknown'?undefined:{promptTokenCount:p.requests?17:(model.queryTokens??31)};
    return response(p.requests?{embeddings:p.requests.map(()=>embedding),usageMetadata}:{embedding,usageMetadata});
  }
  if(model.mode==='book'){
    if(pathname.endsWith(':countTokens'))return response({totalTokens:p.generateContentRequest?27000:p.contents.length*260});
    if(pathname.endsWith(':generateContent'))return response({candidates:[{finishReason:'STOP',content:{parts:[{text:JSON.stringify({
      title:'Long upload',author:'Test',chapters:[{id:1,title:'The coast'}]})}]}}],...meta(27000,1100,0,null)});
    assert(pathname.endsWith(':batchEmbedContents'));
    return response({embeddings:p.requests.map(()=>({values:[1,...Array(767).fill(0)]})),
      usageMetadata:{promptTokenCount:p.requests.length*200}});
  }
  if(pathname.endsWith(':countTokens'))return response({totalTokens:model.count,cachedContentTokenCount:model.count});
  model.requestBodies?.push(p);
  model.calls++;
  if(model.pause)await model.pause();
  if(model.mode==='disconnect')throw new TypeError('Upstream unreachable');
  if(model.mode==='failed')return response({error:{message:key}},503);
  return response(model.answer || ordinary());
};
const realFetch=globalThis.fetch;
const useMocks=()=>{
  globalThis.fetch=async(...args)=>{
    try{return await offlineFetch(...args);}
    catch(e){
      if(!['lost acknowledgement','Upstream unreachable'].includes(e.message)) failures.push(e);
      throw e;
    }
  };
};
const route=async (uid,path,payload,extra={},custom=env)=>{
  const promises=[];
  const req=new Request('https://test.invalid/api/'+path,{
    method:'POST',headers:{...(uid?{Authorization:'Bearer '+uid}:{}),'Content-Type':'application/json',...extra},
    body:JSON.stringify(payload),
  });
  const res=await worker.fetch(req,custom,{waitUntil:p=>promises.push(p)});
  for(const task of promises) await task;
  if (failures.length) throw failures.shift();
  const hint=res.headers.get('X-Db-Retrieval');
  return {code:res.status,data:await res.json(),...(hint?{hint}:{})};
};
const headers=(id=uuid(),sid='Translation#'+uuid(),purpose='page',action='translate')=>({
  'X-Db-Action':action,'X-Db-Usage-Id':id,'X-Db-Session':sid,'X-Db-Purpose':purpose,'X-Db-Book':encodeURIComponent(bookText),
});
const sdk=(user=U,h=headers(),custom=env,m=PRO,extra={})=>route(user,'gemini/v1beta/models/'+m+':generateContent',
  {contents:[userMessage],...extra},h,custom);
const comparable=async(mode='ultra',action='translate')=>(await report('compare')).find(p=>p.mode===mode && p.action===action);

async function integration(){
  await account(U);await account(V);useMocks();
  await test('real Worker, toggled on/off, same call and charge, response has no reasoning text',async()=>{
    const sample=ordinary(meta(1500,415,2300,700));
    model.answer=sample;
    const price=creditsForAction('translate',PRO,{inTok:1500,outTok:415,cachedTok:700});
    // Run the unobserved requests first so the initial comparison window is clean.
    for(const cfg of [disabled,{...env,ENVIRONMENT:'production'},env]){
      const id=uuid(),x=await snapshot(),amount=await balance(U);
      const res=await sdk(U,headers(id),cfg);
      assert.equal(res.code,200);
      assert.equal(JSON.stringify(res.data).includes(key),false);
      assert.equal((await getUsage(id)).credits_cost,price);
      assert.equal(await balance(U),amount-price);
      const y=await snapshot();
      assert.equal(y.proofs-x.proofs,cfg===env?1:0);
      assert.equal(y.usages-x.usages,1);assert.equal(y.allocations-x.allocations,1);
      if(cfg===env){
        const p=await getProof(id);
        assert.equal(p.thought_tokens,2300);assert.equal(p.cached_tokens,700);
        assert.equal(p.baseline,price);
        assert(!JSON.stringify(p).includes(key));
        assert.equal(await write(V,{...p,attempt_id:uuid()}),false);
      }
    }
    assert.equal(model.calls,3);
    const line=await comparable();
    assert.equal(line.compared,1);assert.equal(Number(line.actual_credits),price);
    assert.equal(line.thought_priced_groups,1);
    assert.equal(Number(line.thought_component_usd),0.0276);
    assert.equal(Number(line.outside_baseline_thought_usd),0.0276);
    assert.equal(Number(line.above_page_pct),Number(line.full_credits)>15?100:0);
  });
  await test('same History ID with two bills, sum per-attempt rounding, owner isolation and no second supplier request on lost ACK',async()=>{
    const sid='Translation#'+uuid();
    model.mode='lost';
    const before=await snapshot(),old=model.calls,n=model.writes;
    let total=0,half=0,full=0;
    const earlier=await comparable();
    for (let i=0;i<2;i++) {
      const id=uuid();
      model.answer=ordinary(meta(1033+i,43,2048));
      assert.equal((await sdk(U,headers(id,sid))).code,200);
      const p=await getProof(id);
      assert.equal(p.baseline,(await getUsage(id)).credits_cost);
      total+=p.baseline;half+=p.half_fee;full+=p.full_fee;
    }
    const now=await snapshot();
    assert.equal(model.writes-n,3);assert.deepEqual(observed[n],observed[n+1]);
    assert.equal(model.calls-old,2);assert.equal(now.usages-before.usages,2);
    assert.equal(now.proofs-before.proofs,2);assert.equal(now.allocations-before.allocations,2);
    const later=await comparable();
    assert.equal(later.compared-earlier.compared,1);
    assert.equal(later.thought_priced_groups-earlier.thought_priced_groups,1);
    assert.equal(Number(later.thought_component_usd),(2300+2048*2)*12000/1e9);
    assert.equal(Number(later.actual_credits)-Number(earlier.actual_credits),total);
    assert.equal(Number(later.half_credits)-Number(earlier.half_credits),half);
    assert.equal(Number(later.full_credits)-Number(earlier.full_credits),full);
    assert.equal(await write(V,observed[n]),false);
    assert.equal((await sdk(V,headers(uuid(),sid))).code,200);
    assert.equal((await comparable()).compared-later.compared,1);
  });
  await test('both writes unavailable still returns the answer and charges once, failed generation records no debit',async()=>{
    const before=await snapshot(),calls=model.calls,n=model.writes,id=uuid();
    model.mode='unavailable';
    assert.equal((await sdk(U,headers(id))).code,200);
    assert.equal(model.calls-calls,1);assert.equal(model.writes-n,2);
    assert.equal(await getProof(id),undefined);
    assert((await getUsage(id)).credits_cost>0);
    for(const [mode,code] of [['failed',503],['disconnect',502]]){
      model.mode=mode;const bad=uuid();const r=await sdk(U,headers(bad));
      assert.equal(r.code,code);assert(!JSON.stringify(r.data).includes(key));
      assert.equal((await getProof(bad)).outcome,mode==='failed'?'failed':'unknown');
      assert.equal(await getUsage(bad),undefined);
    }
    model.mode='ok';
    const now=await snapshot();
    assert.equal(now.proofs-before.proofs,2);assert.equal(now.usages-before.usages,1);
    assert((await report('compare')).some(x=>x.missing===1 && x.actual_credits==null));
  });
  await test('Core compatible private response, estimate uses the original cache basis, unique proof even for failed attempts',async()=>{
    const id=uuid();
    model.answer=ds;
    const call=()=>route(U,'llm/generate',{model:DEEP,creditAction:'translate',contents:[userMessage]},headers(id));
    const result=await call();
    assert.deepEqual(result.data,{text:'Useful',usage:{prompt_tokens:2000,completion_tokens:2200,total_tokens:4200}});
    assert.equal((await getProof(id)).thought_tokens,2100);
    assert.equal((await getUsage(id)).output_tokens,2200);
    const coreLine=await comparable('core');
    assert.equal(coreLine.compared,1);
    if (coreLine.thought_priced_groups) {
      assert(Number(coreLine.thought_component_usd)>0);
      assert.equal(Number(coreLine.outside_baseline_thought_usd),0);
    } else {
      assert.equal(coreLine.thought_component_usd,null);
      assert.equal(coreLine.outside_baseline_thought_usd,null);
    }
    model.mode='failed';
    const error=await call();assert.equal(error.code,503);assert(!JSON.stringify(error).includes(key));
    model.mode='ok';
    assert.equal((await comparable('core')).duplicate,1);
    assert.equal((await comparable('core')).full_credits,null);
    await exec('begin');
    await db.query('update usage_logs set action=$1 where usage_id=$2',[key,id]);
    const overview=await report('compare');
    assert(overview.some(it=>it.action==='other'));
    assert(!JSON.stringify(overview).includes(key));
    await exec('rollback');
    model.answer={...ds,choices:[{message:{content:{reasoning:key}}}]};
    const malformed=await call();
    assert.equal(malformed.data.text,'');
    assert(!JSON.stringify(malformed.data).includes(key));
  });
  await test('unreported thoughts, budget violation, empty output, prefetch, fallback and mixed lines never enter price totals',async()=>{
    const previous=await comparable();
    model.answer=ordinary(meta(500,33,undefined));await sdk();
    model.answer=ordinary(meta(500,33,550));
    await sdk(U,headers(),env,PRO,{generationConfig:{thinkingConfig:{thinkingBudget:0}}});
    const sid='Translation#'+uuid();
    await sdk(U,headers(uuid(),sid));
    await sdk(U,headers(uuid(),sid,'prefetch'));
    await sdk(U,headers(uuid(),undefined,'fallback'));
    const mixed='Translation#'+uuid();
    await sdk(U,headers(uuid(),mixed));
    await sdk(U,headers(uuid(),mixed),env,CORE);
    // 054 only observes the pre-existing debit. A delivery correction needs a separate switch.
    const empty=uuid();
    model.answer={...meta(111,0,100),candidates:[{content:{parts:[{thought:true,text:key}]}}]};
    await sdk(U,headers(empty));
    assert.equal((await getProof(empty)).outcome,'empty');
    assert.ok((await getUsage(empty)).credits_cost>0);
    const a=await comparable();
    assert.equal(a.full_credits,previous.full_credits);assert.equal(a.compared,previous.compared);
    assert.equal(a.unknown_thoughts,1);assert.equal(a.prefetch_or_fallback,2);
    assert.equal(Number(a.compared_pct),Number((a.compared*100/a.groups).toFixed(2)));
    assert.equal(Number(a.unknown_thoughts_pct),Number((100/a.groups).toFixed(2)));
    assert.equal(a.check_delivery,1);assert.equal(a.check_receipt,1);
    assert.equal((await comparable('mixed')).mixed,1);
    const cost=(await report('costs')).find(r=>r.action==='translate' && r.purpose==='page' && r.mode==='ultra');
    assert.equal(cost.check_charge,1);
  });
}

async function joined(){
  await test('051 quote and replay have zero new generation attempts, settlement and replay use the original wallet cap',async()=>{
    model.answer=ordinary(costly);
    const body={model:PRO,source:{bookId:'offline-book',hash:'local-fixture',extractor:'v1'},book:'Reading sample',
  contents:[{role:'user',parts:[{text:'Synthetic document.'}]},{role:'model',parts:[{text:'Earlier answer.'}]},
    {role:'user',parts:[{text:'What does the author conclude?'}]}]};
    const before=await snapshot(),calls=model.calls;
    const quote=await route(U,'chat/quote',body);
    assert.equal(quote.code,200);assert.equal(quote.data.maximum,147);
    const {id,maximum}=quote.data;
    assert.equal((await snapshot()).proofs,before.proofs);
    const start=await balance(U);
    for(let i=0;i<2;i++){
      const answer=await route(U,'chat/send',{...body,id,maximum});
      assert.equal(answer.code,200);assert.equal(answer.data.charged,118);
      assert(!JSON.stringify(answer).includes(key));
    }
    const r=await row("select * from billing_chat_requests where quote_id=$1",[id]);
    const p=await getProof(r.usage_id);
    assert.equal(p.reference_id,id);
    assert.equal(p.thought_tokens,1086);
    assert.equal(p.thought_nano,1086*12000);
    assert.equal(await write(V,observed.at(-1)),false);
    assert.equal(await balance(U),start-118);
    const now=await snapshot();
    assert.equal(now.proofs-before.proofs,1);assert.equal(model.calls-calls,1);
    assert.equal(now.allocations-before.allocations,1);assert.equal(now.holds,0);
    const t=await comparable('ultra','chat');
    assert.equal(t.compared,1);assert.deepEqual([t.actual_credits,t.zero_credits,t.half_credits,t.full_credits].map(Number),[118,118,120,122]);
    await exec('begin');
    assert.equal(Number(t.outside_baseline_thought_usd),0.013032);
    assert.equal(t.thought_priced_groups,1);assert.equal(t.above_page_pct,null);
    await db.query("update billing_chat_requests set price_version='unrecognized' where quote_id=$1",[id]);
    const mismatch=await comparable('ultra','chat');
    assert.equal(mismatch.check_receipt,1);assert.equal(mismatch.thought_component_usd,null);
    assert.equal(mismatch.outside_baseline_thought_usd,null);
    await exec('rollback');
    const noAnswer=await route(U,'chat/quote',body);
    model.answer={...meta(194799,0,40),candidates:[{content:{parts:[{thought:true,text:key}]}}]};
    await route(U,'chat/send',{...body,id:noAnswer.data.id,maximum:noAnswer.data.maximum});
    const empty=await row('select * from ai_cost_receipts where reference_id=$1',[noAnswer.data.id]);
    assert.equal(empty.thought_tokens,40);
    assert.equal(empty.outcome,'empty');
    assert.equal(await balance(U),start-118);assert.equal((await snapshot()).holds,0);
  });
  await test('053 analysis + two embedded blocks = one Book entry, standalone query kept off the wallet',async()=>{
    const queue=[];
    const meter=createCostObserver(env,U,{waitUntil:p=>queue.push(p)},write);
    const vector=()=>[1,...Array(767).fill(0)];
    const simulate=async(url,init)=>{
      const body=JSON.parse(init.body);
      if(url.endsWith(':countTokens'))return response({totalTokens:body.generateContentRequest?27000:body.contents.length*260});
      if(url.endsWith(':generateContent'))return response({candidates:[{finishReason:'STOP',content:{parts:[{text:JSON.stringify({
        title:'The Lighthouse',author:key,chapters:[{id:1,title:'Signals'}]})}]}}],...meta(27000,1100,0,null)});
      if(url.endsWith(':embedContent'))return response({embedding:{values:vector()},usageMetadata:{promptTokenCount:37}});
      assert.ok(url.endsWith(':batchEmbedContents'));
      return response({embeddings:body.requests.map(()=>({values:vector()})),usageMetadata:{promptTokenCount:body.requests.length*200}});
    };
    const provider=createBookProvider(env,simulate,meter);
    const rpc=async(name,args)=>{
      assert.match(name,/^(get_available_with_holds|book_prepare_[a-z_]+)$/);
      const params=Object.keys(args).map((k,i)=>k+'=> $'+(i+1));
      return value('select '+name+'('+params.join(',')+')',Object.values(args));
    };
    const tasks=createBookTasks(U,rpc,provider,async()=>true,{outputLimit:4096,indexBudgetNanoUSD:1_000_000_000,maxCountRequests:32});
    const signal=new AbortController().signal;
    const old=await snapshot();
    const a=await tasks.begin('The blue lighthouse sends a signal. '.repeat(4200),'text',undefined,signal);
    assert.equal(a.total,2);assert.equal(a.state,'indexing');
    await tasks.batch(a.job,1,signal);
    await tasks.batch(a.job,1,signal);
    await tasks.batch(a.job,2,signal);
    const done=await tasks.finish(a.job);
    assert.equal(done.state,'settled');assert.equal(done.charged,17);
    await tasks.finish(a.job);
    await provider.query('Where is the lighthouse?',signal);
    await Promise.all(queue);
    const now=await snapshot();
    assert.equal(now.usages-old.usages,1);
    assert.equal(now.credits-old.credits,17);assert.equal(now.holds,0);
    assert.equal(now.proofs-old.proofs,4);
    const observed=await rows('select * from ai_cost_receipts where reference_id=$1',[a.job]);
    assert.equal(observed.length,3);
    assert.equal(new Set(observed.map(r=>r.usage_id)).size,1);
    assert(!JSON.stringify(observed).includes(key));
    const query=await row("select * from ai_cost_receipts where source='query'");
    assert.equal(query.usage_id,null);
    assert.equal(query.input_tokens,37);
    assert.equal(query.supplier_nano,7400);
    const result=await comparable('fixed','analyzeBookStructure');
    assert.equal(result.compared,1);
    assert.equal(Number(result.full_credits),17);
    assert.equal(Number(result.actual_credits),17);
  });
  await verifyRetrievalAttribution({test,owner:U,other:V,rows,row,exec,read,event,value,balance,snapshot,model,
    answer:ordinary(costly),route,worker,env,PRO,counter:budgetFixture(RetrievalBudget)});
  await test('Staging sample reconciles two modes and suppresses unverified prices, mixed scopes or private fields',async()=>{
    await exec('begin');
    try {
      const sample=async()=>rows(read('sql/_audit/billing_054_staging_translation.sql'));
      assert.equal((await sample())[0].result,'check_book');
      const title='Synthetic '+key;
      const time='2026-12-27T11:45:00Z';
      const anchored=await row("update book_preparations set finished_at=timestamptz '2026-12-26 22:45:17+08', source_digest='38d464ecf760723b113fac0c1f56b5d48553b45a2f4bde5f31fd7e084d9e0987', analysis_cap=30, charged=26,index_tokens=233690 where user_id=$1 and state='settled' returning usage_id",[U]);
      await rows("update usage_logs set book_title=$1,credits_cost=26 where usage_id=$2",[title,anchored.usage_id]);
      const beforeAttempt=(await sample())[0];
      assert.equal(beforeAttempt.result,'no_translation');
      const orphan=receipt({reference:null,purpose:'page'});
      assert(await write(U,{...orphan,started_at:time}));
      const withoutUsage=(await sample())[0];
      assert.equal(withoutUsage.other_unlinked_attempts,beforeAttempt.other_unlinked_attempts+1);
      assert.equal(withoutUsage.result,'no_translation');
      assert.equal(withoutUsage.estimated_usd,null);
      const emit=async(owner,m,data,purpose='page',sid='Translation#'+uuid(),tag={})=>{
        const usage=uuid();
        const p={...proof({model:m,source:m===DEEP?'compatible':'sdk',reference:usage,purpose,...tag},data,Date.parse(time)),
          video_key:null,delivery_guard:false};
        const amount=creditsForAction('translate',m,{inTok:p.input_tokens,outTok:p.output_tokens,cachedTok:0});
        await rows("insert into usage_logs(user_id,action,credits_cost,model,usage_id,input_tokens,output_tokens,book_title,created_at,session_id) values ($1,'translate',$2,$3,$4,$5,$6,$7,$8,$9)",[owner,amount,m,usage,p.input_tokens,p.output_tokens,title,time,sid]);
        assert(await write(owner,p));
        return {p,usage,sid,amount};
      };
      const core=await emit(U,DEEP,ds);
      await emit(V,PRO,costly,'page',core.sid);
      const ultra=await emit(U,PRO,costly);
      const lines=await sample();
      assert.equal(lines.length,2);
      assert(!JSON.stringify(lines).includes(key));assert(!JSON.stringify(lines).includes(U));
      assert(!JSON.stringify(lines).includes(ultra.usage));
      assert(lines.every(l=>l.result==='comparable'&&l.history_lines===2&&l.wallet_checks===0));
      const c=lines.find(l=>l.mode==='core'),p=lines.find(l=>l.mode==='ultra');
      assert.equal(c.output_basis,'included');assert.equal(c.preview_credits[2],core.amount);
      assert.equal(p.output_basis,'split');assert.equal(p.thought_tokens,1086);
      assert.deepEqual(p.preview_credits,[118,120,122]);
      assert.equal(p.cost_basis,'standard');assert.equal(Number(p.estimated_usd),0.403494);
      assert.equal(Number(p.thought_component_usd),0.013032);
      assert.equal(c.cost_basis,'standard');assert.equal(Number(c.estimated_usd),0.0015465);
      assert.equal(Number(c.thought_component_usd),0.00126);
      const find=async mode=>(await sample()).find(x=>x.mode===mode);
      // A second batch shares the History line. Vary only the receipt context.
      for (const [detail,tag,expected] of [
        [{...costly,modelVersion:PRO+'-001'}, {}, 'mixed'],
        [costly, {api:'v1'}, 'mixed'],
        [costly, {budget:1024}, 'mixed'],
        [costly, {source:'compatible'}, 'mixed'],
        [meta(120,22,undefined),{},'unreported'],
        [costly, {api:'unknown'}, 'mixed'],
        [costly, {},'comparable'],
      ]) {
        await exec('savepoint batch');
        await emit(U,PRO,detail,'page',ultra.sid,tag);
        const repeatedLine=await find('ultra');
        assert.equal(repeatedLine.usage_rows,2);assert.equal(repeatedLine.result,expected);
        if(expected==='comparable'){
          assert.equal(Number(repeatedLine.estimated_usd),0.806988);
          assert.deepEqual(repeatedLine.preview_credits,[236,240,244]);
        } else {
          assert.equal(repeatedLine.estimated_usd,null);assert.equal(repeatedLine.thought_component_usd,null);
          assert.equal(repeatedLine.preview_credits,null);
        }
        await exec('rollback to savepoint batch;release savepoint batch');
      }
      await exec('savepoint unreportedCache');
      const partial=meta(400,45,0);
      delete partial.usageMetadata.cachedContentTokenCount;
      await emit(U,PRO,partial,'page',ultra.sid);
      const incomplete=await find('ultra');
      assert.equal(incomplete.cached_tokens,null);
      assert.equal(incomplete.cost_basis,'partial');
      assert.equal(incomplete.estimated_usd,null);
      assert.equal(Number(incomplete.thought_component_usd),0.013032);
      await exec('rollback to savepoint unreportedCache;release savepoint unreportedCache');
      await exec('savepoint guard');
      assert.equal((await find('ultra')).delivery_guard,false);
      await rows('update ai_cost_receipts set delivery_guard=true where usage_id=$1',[ultra.usage]);
      const protectedLine=await find('ultra');
      assert.equal(protectedLine.result,'comparable');
      assert.equal(protectedLine.delivery_guard,true);
      assert.equal(protectedLine.available_now,await balance(U));
      assert.deepEqual(protectedLine.preview_credits,p.preview_credits);
      await emit(U,PRO,costly,'page',ultra.sid);
      const mixedGuard=await find('ultra');
      assert.equal(mixedGuard.result,'check_guard');
      assert.equal(mixedGuard.delivery_guard,null);
      assert.equal(mixedGuard.preview_credits,null);
      await exec('rollback to savepoint guard;release savepoint guard');
      const pf=await emit(U,PRO,meta(400,45,0),'prefetch',ultra.sid);
      const joined=await find('ultra');
      assert.equal(joined.result,'includes_automatic');assert.equal(joined.preview_credits,null);
      assert.equal(joined.page_credits,118);assert.equal(joined.prefetch_credits,pf.amount);
      assert.equal(joined.charged,118+pf.amount);
      assert(await write(U,{...core.p,attempt_id:uuid()}));
      assert.equal((await find('core')).result,'check_attempts');
      assert.equal((await find('core')).charged,core.amount);
      await rows('delete from ai_cost_receipts where usage_id=$1',[core.usage]);
      // Missing proof cannot establish a mode. The report must not invent one.
      const missing=await find('check');
      assert.equal(missing.missing,1);
      assert.equal(missing.thought_tokens,null);assert.equal(missing.preview_credits,null);
      await rows('delete from credit_usage_allocations where usage_id=$1',[ultra.usage]);
      assert.equal((await find('ultra')).result,'check_wallet');
      await event(true);assert.equal((await sample())[0].result,'check_staging');
    } finally {await exec('rollback');}
  });
}

async function delivery(){
  const guarded={...env,AI_DELIVERY_GUARD:'054'};
  const sid='Translation#'+uuid();
  const batch=[{id:'a1',text:'one'},{id:'a2',text:'two'}];
  const input={contents:[{parts:[{text:'@@DBP@@'+JSON.stringify({k:'segments',v:{lang:'French',count:2,batchJson:JSON.stringify(batch)}})}]}]};
  const answer=text=>({...meta(555,33,42),candidates:[{content:{parts:[{text}]},finishReason:'STOP'}]});
  await test('Production reader pricing only, no trial RPC or logs, counts split thoughts once, wallet and delivery verified',async()=>{
    const prod={...disabled,ENVIRONMENT:'production',AI_DELIVERY_RELEASE:'v1',AI_TRANSLATION_RELEASE:'medium-full-v1'};
    const owner=uuid();
    const log=console.info, logs=[], saved=model.answer, requests=model.requestBodies;
    const priorWrites=model.writes;
    await exec('begin');
    try{
      await exec('alter table ai_cost_receipts rename to disabled_receipts; alter function billing_record_ai_cost(uuid,jsonb) rename to disabled_cost_rpc;');
      await addOwner(owner); await account(owner);
      console.info=(...args)=>logs.push(args);
      model.requestBodies=[];
      const initial=await balance(owner), sample='[{"id":"a1","translation":"un"},{"id":"a2","translation":"deux"}]';
      const full=creditsForAction('translate',PRO,{inTok:8000,outTok:5100,cachedTok:7000});
      const old=creditsForAction('translate',PRO,{inTok:8000,outTok:100,cachedTok:7000});
      assert.ok(full>old);
      const good={...answer(sample),...meta(8000,100,5000,7000)};
      let charged=0;
      for(const [kind,cfg,expected] of [['sdk',prod,full],['compatible',prod,full],
        ['sdk',{...prod,AI_TRANSLATION_RELEASE:undefined,AI_TRANSLATION_TRIAL:'medium-full-v1'},old],
        ['sdk',{...prod,AI_TRANSLATION_RELEASE:'off'},old]]){
        const id=uuid(),h=headers(id,sid),payload={...input,generationConfig:{responseMimeType:'application/json'}};
        model.answer=good;
        const call=()=>kind==='sdk' ? sdk(owner,h,cfg,PRO,payload):
          route(owner,'llm/generate',{...payload,model:PRO,creditAction:'translate'},h,cfg);
        assert.equal((await call()).code,200);
        const usage=await getUsage(id);
        assert.equal(usage.output_tokens,100);
        assert.equal(usage.credits_cost,expected);
        assert.deepEqual(model.requestBodies.at(-1).generationConfig.thinkingConfig,expected===full?{thinkingLevel:'MEDIUM'}:undefined);
        assert.equal((await call()).code,409);
        charged+=expected;
      }
      const core=uuid();
      model.answer={...ds,choices:[{message:{content:sample}}]};
      assert.equal((await route(owner,'llm/generate',{...input,model:DEEP,creditAction:'translate'},headers(core,sid),prod)).code,200);
      const coreCharge=creditsForAction('translate',DEEP,{inTok:2000,outTok:2200,cachedTok:500});
      assert.equal((await getUsage(core)).credits_cost,coreCharge);
      assert.equal(model.requestBodies.at(-1).generationConfig?.thinkingConfig,undefined);
      charged+=coreCharge;
      const unknown=uuid();
      model.answer={...answer(sample),...meta(8000,100,undefined,7000)};
      assert.equal((await sdk(owner,headers(unknown,sid),prod,PRO,input)).code,200);
      assert.equal((await getUsage(unknown)).credits_cost,old);
      charged+=old;
      const truncated=uuid();
      model.answer=structuredClone(good);model.answer.candidates[0].finishReason='MAX_TOKENS';
      assert.equal((await sdk(owner,headers(truncated,sid),prod,PRO,input)).code,422);
      assert.equal(await getUsage(truncated),undefined);
      assert.equal(initial-await balance(owner),charged);
      assert.equal(Number(await value('select count(*) from credit_reservations where user_id=$1',[owner])),0);
      assert.equal(Number(await value('select count(*) from credit_usage_allocations where user_id=$1',[owner])),6);
      assert.equal(model.writes,priorWrites);
      assert.ok(!logs.some(args=>String(args[0]).startsWith('reader-medium-v1 ')));
    } finally{
      model.answer=saved;model.requestBodies=requests;console.info=log;await exec('rollback');
    }
  });
  for(const release of [
    {...disabled,ENVIRONMENT:'production',AI_DELIVERY_RELEASE:'v1'},
    {...disabled,AI_DELIVERY_GUARD:'054'},
  ]) await test(release.ENVIRONMENT+' guard without a trial table or RPC protects translated text, media and the wallet',async()=>{
    const priorWrites=model.writes,beforeCalls=model.calls;
    const owner=uuid();
    await exec('begin');
    try {
      // Deliberately remove both entry points in this isolated transaction.
      await exec('alter table ai_cost_receipts rename to disabled_receipts; alter function billing_record_ai_cost(uuid,jsonb) rename to disabled_cost_rpc;');
      await addOwner(owner);await account(owner);
      const initial=await balance(owner);
      assert.equal((await sdk(owner,headers(uuid(),sid,'prefetch'),release)).code,409);
      assert.equal(model.calls,beforeCalls);
      let charged=0;
      for(const kind of ['sdk','compatible']){
        const translate=async(id,text)=>{
          model.answer=kind==='sdk'?answer(text):{...ds,choices:[{message:{content:text}}]};
          return kind==='sdk'?sdk(owner,headers(id,sid),release,PRO,input):
            route(owner,'llm/generate',{...input,model:DEEP,creditAction:'translate'},headers(id,sid),release);
        };
        const invalid=uuid();
        assert.equal((await translate(invalid,'[{"id":"a1","translation":"un"}]')).code,422);
        assert.equal(await getUsage(invalid),undefined);
        const ok=uuid();
        assert.equal((await translate(ok,'[{"id":"a1","translation":"un"},{"id":"a2","translation":"deux"}]')).code,200);
        const units=kind==='sdk'?{inTok:555,outTok:33}:{inTok:2000,outTok:2200,cachedTok:500};
        const expected=creditsForAction('translate',kind==='sdk'?PRO:DEEP,units);
        assert.equal((await getUsage(ok)).credits_cost,expected);
        charged+=expected;
      }
      const image=id=>sdk(owner,headers(id,'Images#'+uuid(),'direct','generateImage'),release,imageModel,
        {generationConfig:{imageConfig:{imageSize:'4K'}}});
      const speech=id=>route(owner,'gemini/v1beta/interactions',{model:'gemini-3.8-flash-tts',
        input:[{content:[{text:'Two words. 汉字'}]}]},headers(id,'Audio#'+uuid(),'direct','tts'),release);
      for(const send of [image,speech]){
        const bad=uuid(),good=uuid();
        model.answer=send===image?ordinary():{steps:[],usage:talk.usage};
        assert.equal((await send(bad)).code,200);
        assert.equal(await getUsage(bad),undefined);
        model.answer=send===image?img:talk;
        assert.deepEqual((await send(good)).data,model.answer);
        const cost=(await getUsage(good)).credits_cost;
        assert.ok(cost>0);
        charged+=cost;
      }
      assert.equal(await balance(owner),initial-charged);
      assert.equal(Number(await value('select count(*) from credit_reservations where user_id=$1',[owner])),0);
      assert.equal(Number(await value('select count(*) from credit_usage_allocations where user_id=$1',[owner])),4);
      assert.equal(model.writes,priorWrites);
    } finally {
      model.answer=null;await exec('rollback');
    }
  });
  await test('separate delivery opt-in: empty, textless, mismatched and malformed responses never debit, valid translations debit once',async()=>{
    const start=await balance(U);
    for(const [action,text] of [['translate',''],['podcastScript','{"script":" "}'],['extractConcepts','[]']]){
      model.answer=answer(text);
      const id=uuid(),r=await sdk(U,headers(id,sid,'direct',action),guarded,action==='extractConcepts'?CORE:PRO);
      assert.equal(r.code,422);assert.equal(await getUsage(id),undefined);
      const p=await getProof(id);
      assert.equal(p.outcome,text?'invalid':'empty');
      assert(p.supplier_nano>0 && p.delivery_guard);
    }
    for(const text of ['{','[]','[{"id":"a1","translation":"un"},{"id":"a1","translation":"deux"}]',
      '[{"id":"a1","translation":"un"},{"id":"a2","translation":""}]']){
      for(const source of ['sdk','compatible']){
        const id=uuid(),h=headers(id,sid);
        model.answer=source==='sdk'?answer(text):{...ds,choices:[{message:{content:text}}]};
        const r=source==='sdk'?await sdk(U,h,guarded,PRO,input):
          await route(U,'llm/generate',{...input,model:DEEP,creditAction:'translate'},h,guarded);
        assert.equal(r.code,422);assert.equal(r.data.error,INVALID_BATCH);
        assert.equal(await getUsage(id),undefined);assert.equal((await getProof(id)).outcome,'invalid');
      }
    }
    assert.equal(await balance(U),start);
    model.answer=answer('[{"id":"a2","translation":"deux"},{"id":"a1","translation":"un"}]');
    const id=uuid(),h=headers(id,sid);
    assert.equal((await sdk(U,h,guarded,PRO,input)).code,200);
    const usage=await getUsage(id);
    assert.equal(usage.credits_cost,creditsForAction('translate',PRO,{inTok:555,outTok:33}));
    assert.equal((await getProof(id)).outcome,'output');
    assert.equal(await balance(U),start-usage.credits_cost);
  });
  await test('completed fallback segments are not rerun when a sibling retries',async()=>{
    for(const missing of ['invalid','missing']){
      const calls=[0,0,0];
      const retry=async work=>{try{return await work();}catch{return await work();}};
      const result=await translateBatch(batch,async()=>{
        calls[0]++;
        if(missing==='invalid')throw Error('bad response '+INVALID_BATCH);
        return [{id:'a1',translation:'un'}];
      },async item=>{
        const i=item.id==='a1'?1:2;
        if (++calls[i]===1 && i===2)throw Error('temporary');
        return item.id;
      },retry,true);
      assert.deepEqual(result,['a1','a2']);assert.deepEqual(calls,[1,1,2]);
    }
  });
  await test('measurement alone leaves the prior retry policy intact and exposes no cost settings',async()=>{
    const settings=async cfg=>(await worker.fetch(new Request('https://test.invalid/api/config'),cfg,{waitUntil:()=>{}})).json();
    for(const [cfg,expected] of [[disabled,false],[env,false],[guarded,true],
      [{...disabled,AI_DELIVERY_GUARD:'054'},true],[{...guarded,AI_COST_RECEIPTS:'off'},true],
      [{...guarded,AI_DELIVERY_GUARD:'off'},false],[{...guarded,ENVIRONMENT:'preview'},false],
      [{...guarded,ENVIRONMENT:'production'},false]]){
      const cfgPublic=await settings(cfg);
      assert.equal(cfgPublic.deliveryChecks,expected);
      assert(!JSON.stringify(cfgPublic).includes('AI_COST_RECEIPTS'));
      assert(!JSON.stringify(cfgPublic).includes('054'));
    }
    const calls=[0,0,0];
    const items=await translateBatch(batch,async()=>{calls[0]++;return [];},async item=>{
      const n=item.id==='a1'?1:2;
      if(++calls[n]===1 && n===2)throw Error('temporary');
      return item.id;
    },async work=>{try{return await work();}catch{return work();}},false);
    assert.deepEqual(items,['a1','a2']);assert.deepEqual(calls,[2,2,2]);
  });
  await test('large media pass through unchanged, absent image and speech release holds with no user debit',async()=>{
    const image=id=>sdk(U,headers(id,'Images#'+uuid(),'direct','generateImage'),guarded,imageModel,
      {generationConfig:{imageConfig:{imageSize:'4K'}}});
    const speech=id=>route(U,'gemini/v1beta/interactions',{model:'gemini-3.8-flash-tts',
      input:[{content:[{text:'Two words. 汉字'}]}]},headers(id,'Audio#'+uuid(),'direct','tts'),guarded);
    for(const send of [image,speech]){
      const before=await snapshot(),start=await balance(U),empty=uuid();
      model.answer=send===image ? ordinary():{steps:[],usage:talk.usage};
      assert.equal((await send(empty)).code,200);
      assert.equal((await getProof(empty)).outcome,'empty');assert.equal(await getUsage(empty),undefined);
      assert.equal(await balance(U),start);assert.equal((await snapshot()).holds,0);
      const id=uuid();model.answer=send===image?img:talk;
      const res=await send(id);
      assert.equal(res.code,200);assert.deepEqual(res.data,model.answer);
      const p=await getProof(id);
      assert.equal(p.outcome,'output');assert.equal(p.delivery_guard,true);
      if(send===image)assert.deepEqual([p.requested_size,p.width_px,p.height_px],['4K',4096,3072]);
      else assert.deepEqual([p.audio_tokens,p.characters,p.cjk_characters],[410,13,2]);
      const after=await snapshot(),l=await getUsage(id);
      assert.equal(after.usages-before.usages,1);
      assert.equal(after.allocations-before.allocations,1);
      assert.equal(after.holds,0);assert.equal(await balance(U),start-l.credits_cost);
    }
  });
  await test('malformed image and speech prefixes and unusable image URLs release holds without charging',async()=>{
    const start=await balance(U);
    const image=uuid(),sound=uuid(),link=uuid();
    model.answer={...img,candidates:[{content:{parts:[{inlineData:{mimeType:'image/png',data:'AQID'}}]}}]};
    assert.equal((await sdk(U,headers(image,'Images#'+uuid(),'direct','generateImage'),guarded,imageModel,
      {generationConfig:{imageConfig:{imageSize:'4K'}}})).code,200);
    model.answer={steps:[{content:[{type:'audio',data:'not pcm!'}]}],usage:talk.usage};
    assert.equal((await route(U,'gemini/v1beta/interactions',{model:'gemini-3.8-flash-tts',
      input:[{content:[{text:'Two words.'}]}]},headers(sound,'Audio#'+uuid(),'direct','tts'),guarded)).code,200);
    model.answer={images:[{url:'  '}]};
    assert.equal((await route(U,'fal/image',{prompt:key},headers(link),guarded)).code,422);
    for(const id of [image,sound,link]){
      assert.equal((await getProof(id)).outcome,'invalid');
      assert.equal(await getUsage(id),undefined);
    }
    assert.equal(await balance(U),start);assert.equal((await snapshot()).holds,0);
  });
  await test('two successful video polls for the same operation settle one charge and one terminal receipt',async()=>{
    const before=await snapshot(),start=await balance(U);
    const video=uuid(),h=headers(video,'Video#'+uuid(),'direct','videoSeedance');
    model.answer={id:'validTask'};
    assert.equal((await route(U,'seedance/generate',{prompt:key,duration:5},h,guarded)).code,200);
    model.answer={status:'succeeded',content:{video_url:'https://example.invalid/result'},usage:{total_tokens:12}};
    for(let i=0;i<2;i++)assert.equal((await route(U,'seedance/poll',{taskId:'validTask'},h,guarded)).code,200);
    const pair=await rows("select * from ai_cost_receipts where usage_id=$1 order by received_at",[video]);
    assert.deepEqual(pair.map(p=>p.outcome),['accepted','output']);
    assert.equal(pair[0].video_key,pair[1].video_key);
    const debit=await getUsage(video),after=await snapshot();
    assert.ok(debit.credits_cost>0);assert.equal(await balance(U),start-debit.credits_cost);
    assert.equal(after.usages-before.usages,1);assert.equal(after.allocations-before.allocations,1);
    assert.equal(after.holds,0);
  });
  await test('non-streaming image, polling and delivery failures: no key in logs, no charge for an absent video',async()=>{
    const before=await balance(U);
    model.answer={images:[{url:'https://example.invalid/image',width:1536,height:1024}]};
    const id=uuid();
    assert.equal((await route(U,'fal/image',{prompt:key},headers(id),guarded)).code,200);
    const p=await getProof(id);
    assert.equal(p.width_px,1536);
    const charged=(await getUsage(id)).credits_cost;
    model.mode='disconnect';
    for(const endpoint of ['fal/image','seedance/generate']){
      const bad=uuid();
      assert.equal((await route(U,endpoint,{prompt:key},headers(bad),guarded)).code,502);
      const r=await row('select * from ai_cost_receipts where reference_id=$1',[bad]);
      assert.equal(r.outcome,'unknown');assert.equal(await getUsage(bad),undefined);
    }
    model.mode='ok';
    const video=uuid(),h=headers(video,'Video#'+uuid(),'direct','videoSeedance');
    model.answer={id:'privateTask'};
    assert.equal((await route(U,'seedance/generate',{prompt:key,duration:5},h,guarded)).code,200);
    model.answer={status:'succeeded',content:{},usage:{total_tokens:12}};
    for(let i=0;i<2;i++)assert.equal((await route(U,'seedance/poll',{taskId:'privateTask'},h,guarded)).code,200);
    const pair=await rows("select * from ai_cost_receipts where usage_id=$1 order by received_at",[video]);
    assert.deepEqual(pair.map(p=>p.outcome),['accepted','empty']);
    assert.equal(pair[0].video_key,pair[1].video_key);
    assert(!JSON.stringify(pair).includes('privateTask'));
    assert.equal(await getUsage(video),undefined);
    assert.equal(await balance(U),before-charged);
    const [post]=await report('after');
    assert.equal(post.active_holds,0);assert.equal(post.allocation_issues,0);
  });
}

async function textReservations() {
  const cfg = {...env, AI_DELIVERY_GUARD:'054'};
  await test('old-page prefetch, mismatched action/model, bad identifiers and unavailable gates stop before dispatch',async()=>{
    const b = await snapshot(), original=model.calls;
    assert.equal((await sdk(U,headers(uuid(),undefined,'prefetch'),cfg)).code,409);
    assert.equal((await sdk(U,headers('not-an-id'),cfg)).code,400);
    assert.equal((await sdk(U,headers(uuid(),undefined,'direct','quickDefinition'),cfg)).code,400);
    assert.equal((await sdk(U,headers(uuid(),undefined,'direct','quickDefinition'),cfg,CORE)).code,400);
    assert.equal((await route(U,'llm/generate',{model:DEEP,contents:[userMessage]},headers(uuid(),undefined,'direct','quickDefinition'),cfg)).code,400);
    assert.equal((await sdk(U,headers(),{...cfg,SUPABASE_SERVICE_ROLE_KEY:''})).code,503);
    model.noReserve=true;
    try {assert.equal((await sdk(U,headers(),cfg)).code,503);}
    finally {model.noReserve=false;}
    assert.equal(model.calls,original);
    assert.deepEqual(await snapshot(),b);
  });
  await test('one active reservation, owner isolation, duplicates, competing low balance, capped settlement, no retry after commit',async()=>{
    const owner=uuid(),id=uuid();
    await addOwner(owner);
    await account(owner);
    await rows("insert into usage_logs(user_id,action,credits_cost,model,usage_id) values ($1,'translate',4993,$2,$3)",[owner,PRO,uuid()]);
    assert.equal(await balance(owner),7);
    const begin=model.calls,old=await snapshot();
    let pause, release;
    const entered=new Promise(ok=>{pause=ok;});
    const resume=new Promise(ok=>{release=ok;});
    model.answer=ordinary(costly);
    model.pause=()=>{pause();return resume;};
    const pending=sdk(owner,headers(id),cfg);
    try {
      await Promise.race([entered,pending.then(r=>{throw Error('Premature reply '+r.code);})]);
      model.pause=null;
      assert.equal((await snapshot()).holds,old.holds+1);
      assert.equal(await balance(owner),0);
      for(const who of [owner,V])assert.equal((await sdk(who,headers(id),cfg)).code,409);
      const low=await sdk(owner,headers(),cfg);
      assert.equal(low.code,429);
      assert.equal(low.data.credits_available,0);
      assert.equal(low.data.credits_required,7);
      assert.equal(await balance(owner),0);
      assert.equal(model.calls,begin+1);
    } finally {model.pause=null;release();}
    assert.equal((await pending).code,200);
    assert.equal((await getUsage(id)).credits_cost,7);
    assert.equal((await getProof(id)).baseline,118);
    assert.equal((await sdk(owner,headers(id),cfg)).code,409);
    assert.equal(await balance(owner),0);
    assert.equal(model.calls,begin+1);
    const final=await snapshot();
    assert.equal(final.holds,old.holds);assert.equal(final.allocations,old.allocations+1);
    assert.equal(final.proofs,old.proofs+1);
  });
  await test('valid text with missing, conflicting or invalid usage returns without synthetic charges',async()=>{
    const prior=await snapshot();
    for(const data of [{},{usageMetadata:{}},meta(100,1,0,200),
        {usageMetadata:{promptTokenCount:-5,candidatesTokenCount:3}},
        {usageMetadata:{promptTokenCount:1,candidatesTokenCount:3,totalTokenCount:999}}]){
      model.answer=ordinary(data);
      const id=uuid(),result=await sdk(U,headers(id),cfg);
      assert.equal(result.code,200);assert(await getProof(id));assert.equal(await getUsage(id),undefined);
    }
    const after=await snapshot();
    assert.equal(after.holds,prior.holds);assert.equal(after.credits,prior.credits);
    assert.equal(after.proofs-prior.proofs,5);
  });
  await test('lost settlement acknowledgement reuses the full row, never reruns the model or strips History labels',async()=>{
    const id=uuid(),sid='Translation#'+uuid(),prior=await snapshot(),before=model.calls;
    model.answer=ordinary();
    model.logPosts=[];model.loseDebit=true;
    try {
      assert.equal((await sdk(U,headers(id,sid),cfg)).code,200);
      assert.equal(model.logPosts.length,2);assert.deepEqual(model.logPosts[0],model.logPosts[1]);
      assert.equal(model.calls,before+1);
      const debit=await getUsage(id);
      assert.equal(debit.book_title,bookText);assert.equal(debit.session_id,sid);
      assert.equal(debit.credits_cost,(await getProof(id)).baseline);
      const final=await snapshot();
      assert.equal(final.holds,prior.holds);assert.equal(final.allocations-prior.allocations,1);
      assert.equal(final.proofs-prior.proofs,1);
      assert.equal(final.usages-prior.usages,1);
    } finally {model.logPosts=null;model.loseDebit=false;}
  });
  await test('ambiguous failed writes retain the hold and evidence, repeated sends never bypass the prior operation',async()=>{
    await exec('begin');
    try {
      const prior=await snapshot(),id=uuid(),n=model.calls;
      model.rejectDebit=true;model.logPosts=[];
      assert.equal((await sdk(U,headers(id),cfg)).code,200);
      assert.equal(model.logPosts.length,1);
      assert.ok(model.logPosts[0].session_id);assert.ok(model.logPosts[0].book_title);
      assert.equal(await getUsage(id),undefined);assert(await getProof(id));
      assert.equal((await snapshot()).holds,prior.holds+1);
      assert.equal((await sdk(U,headers(id),cfg)).code,409);
      assert.equal(model.calls,n+1);
    } finally {model.rejectDebit=false;model.logPosts=null;await exec('rollback');}
  });
  await test('structured results validated before debit and fixed-price lookup uses the correct mode and label',async()=>{
    const start=await snapshot();
    const send=(action,body,text,id=uuid())=>{
      model.answer={...ordinary(),candidates:[{content:{parts:[{text:JSON.stringify(text)}]},finishReason:'STOP'}]};
      return sdk(U,headers(id,'Wrong label#'+uuid(),'direct',action),cfg,CORE,body);
    };
    const prompt=text=>({contents:[{parts:[{text}]}]});
    const def={...prompt('Act as a reading assistant. For the text "word", give two definitions'),
        generationConfig:{responseSchema:{properties:{translated:{type:'STRING'}}}}};
    const keys=prompt('Provide concise one-sentence definitions in French.\n\nItems: [{"id":"d1"},{"id":"d2"}]');
    for (const [action,body,out] of [
      ['quickDefinition',def,{original:'ok',translated:' '}],
      ['quickDefinition',keys,[{id:'d1',definition:'a'},{id:'d1',definition:'b'}]],
      ['translate',prompt('Translate the following dictionary entries to French.\n\nEntries: [{"word":"term"}]'),[]],
      ['analyzeBookStructure',prompt('Structure'),{author:'x',title:'y',chapters:[]}],
      ['translateFigureText',{contents:[{parts:[{inlineData:{mimeType:'image/png',data:'AQID'}}]}]},{labels:[]}],
    ]) assert.equal((await send(action,body,out)).code,422,action);
    const no=await snapshot();
    assert.equal(no.holds,start.holds);assert.equal(no.credits,start.credits);
    const id=uuid();
    assert.equal((await send('quickDefinition',def,{original:'word',translated:'mot'},id)).code,200);
    const usage=await getUsage(id);
    assert.match(usage.session_id,/^Definition#/);
    assert.equal(usage.credits_cost,creditsForAction('quickDefinition',CORE));
    assert.equal((await getProof(id)).mode,'ultra');
  });
  model.answer=null;
}

async function readerTrial() {
  const cfg={...env,AI_DELIVERY_GUARD:'054',AI_TRANSLATION_TRIAL:'medium-full-v1'};
  const prompt=(k,v={})=>({contents:[{parts:[{text:'@@DBP@@'+JSON.stringify({k,v:{lang:'French',...v}})}]}]});
  const passage=prompt('passage',{passage:'Source.',tokenPrefix:'P'});
  const phrase=prompt('phrase',{fragment:'A name'});
  const original=console.info,metrics=[];
  const saved=model.answer,owner=uuid();
  await exec('begin');
  try {
    await addOwner(owner);await account(owner);
    console.info=(...args)=>{
      if(String(args[0]).startsWith('reader-medium-v1 '))metrics.push(JSON.parse(args[0].slice('reader-medium-v1 '.length)));
      else original(...args);
    };
    model.requestBodies=[];
    await test('Medium replaces conflicting client settings, preserves schema, includes all split thoughts and cache discounts exactly once',async()=>{
      const sid='Translation#'+uuid(),balanceBefore=await balance(owner),before=await snapshot();
      let total=0;
      for (const [path,kind,input] of [['sdk','page',passage],['compatible','fragment',phrase],['sdk','fallback',passage]]){
        const id=uuid(),h=headers(id,sid,kind),payload={...input,generationConfig:{
          thinkingConfig:{thinkingBudget:0,thinkingLevel:'LOW',includeThoughts:true},responseMimeType:'text/plain'}};
        model.answer=ordinary(meta(8000,100,5000,7000));
        const calls=model.calls;
        const result=path==='sdk'?await sdk(owner,h,cfg,PRO,payload):
          await route(owner,'llm/generate',{...payload,creditAction:'translate',model:PRO},h,cfg);
        assert.equal(result.code,200);assert.equal(model.calls,calls+1);
        assert(!JSON.stringify(result.data).includes(key));
        const upstream=model.requestBodies.at(-1).generationConfig;
        assert.deepEqual(upstream.thinkingConfig,{thinkingLevel:'MEDIUM'});
        assert.equal(upstream.responseMimeType,'text/plain');
        const debit=await getUsage(id),receipt=await getProof(id);
        const full=creditsForAction('translate',PRO,{inTok:8000,outTok:5100,cachedTok:7000});
        const old=creditsForAction('translate',PRO,{inTok:8000,outTok:100,cachedTok:7000});
        assert.deepEqual([old,full],[2,20]);
        assert.deepEqual([debit.input_tokens,debit.output_tokens,debit.credits_cost,Number(debit.cost_cents)],[8000,100,full,6]);
        assert.deepEqual([receipt.thinking_setting,receipt.budget,receipt.thought_tokens,receipt.output_tokens],['medium',null,5000,100]);
        if(kind!=='fallback')assert.deepEqual([receipt.zero_fee,receipt.full_fee],[old,full]);
        const log=metrics.at(-1);
        assert.deepEqual([log.old,log.full,log.posted,log.capped],[old,full,full,false]);
        assert.equal(log.group,metrics[0].group);assert.match(log.group,/^[\da-f]{12}$/);
        for(const secret of [sid,id,owner,bookText,key,'Source.','public result'])assert(!JSON.stringify(log).includes(secret));
        assert.equal((await sdk(owner,h,cfg,PRO,payload)).code,409);
        assert.equal(model.calls,calls+1);
        total+=full;
      }
      assert.equal(balanceBefore-await balance(owner),total);
      const after=await snapshot();
      assert.equal(after.holds,before.holds);assert.equal(after.allocations-before.allocations,3);
      assert.equal(metrics.length,3);
    });
    await test('only Staging reader requests use the trial tariff, never a supplied purpose, setting or different action',async()=>{
      const logged=metrics.length;
      for(const [setting,body] of [
        [{...cfg,ENVIRONMENT:'production'},passage],
        [{...cfg,AI_TRANSLATION_TRIAL:'off'},passage],
        [{...cfg,AI_COST_RECEIPTS:undefined,AI_TRANSLATION_TRIAL:undefined},phrase],
        [{...cfg,AI_DELIVERY_GUARD:undefined},phrase],
        [cfg,prompt('translate',{text:'Standalone'})],
        [cfg,{contents:[userMessage],generationConfig:{thinkingConfig:{thinkingLevel:'MEDIUM'}}}],
      ]){
        model.answer=ordinary(meta(800,100,3000));
        const id=uuid(),result=await sdk(owner,headers(id),setting,PRO,body);
        assert.equal(result.code,200);
        assert.equal((await getUsage(id)).credits_cost,1);
        assert.deepEqual(model.requestBodies.at(-1).generationConfig,body.generationConfig);
      }
      model.answer={...meta(800,100,3000),candidates:[{finishReason:'STOP',content:{parts:[{text:JSON.stringify({script:'Host: line'})}]}}]};
      const id=uuid();
      assert.equal((await sdk(owner,headers(id,undefined,'page','podcastScript'),cfg,PRO,passage)).code,200);
      assert.equal((await getUsage(id)).credits_cost,(await getProof(id)).baseline);
      assert.equal(model.requestBodies.at(-1).generationConfig,undefined);
      assert.equal(metrics.length,logged);
    });
    await test('Medium missing thinking stays unknown, contradictory counters and invalid delivery never invent charges',async()=>{
      const holds=(await snapshot()).holds;
      for(const n of [0,undefined]){
        const id=uuid();model.answer=ordinary(meta(100,100,n));
        assert.equal((await sdk(owner,headers(id),cfg,PRO,phrase)).code,200);
        assert.equal((await getUsage(id)).credits_cost,1);
        assert.equal((await getProof(id)).thought_tokens,n??null);
        assert.equal(metrics.at(-1).full,n===0?1:null);
      }
      const count=metrics.length;
      for (const invalid of [false,true]){
        const id=uuid();model.answer=ordinary(meta(100,100,2000));
        if(invalid)model.answer.candidates[0].finishReason='MAX_TOKENS';
        else model.answer.usageMetadata.totalTokenCount++;
        assert.equal((await sdk(owner,headers(id),cfg,PRO,passage)).code,invalid?422:200);
        assert.equal(await getUsage(id),undefined);
      }
      assert.equal(metrics.length,count);assert.equal((await snapshot()).holds,holds);
    });
    await test('Medium retries a lost write acknowledgement once, never issues a second charge or reports it as confirmed',async()=>{
      const before=await snapshot(),id=uuid(),calls=model.calls;
      model.answer=ordinary(meta(800,100,3000));model.loseDebit=true;
      assert.equal((await sdk(owner,headers(id),cfg,PRO,phrase)).code,200);
      const after=await snapshot();
      assert.equal(after.allocations-before.allocations,1);
      assert.equal(after.usages-before.usages,1);assert.equal(model.calls-calls,1);
      assert.equal(metrics.at(-1).posted,null);
      assert.equal((await getUsage(id)).credits_cost,(await getProof(id)).full_fee);
    });
    await test('Medium near-empty wallet caps settlement and reports the uncapped full charge separately',async()=>{
      const low=uuid(),id=uuid();await addOwner(low);await account(low);
      await rows("insert into usage_logs(user_id,action,credits_cost,model,usage_id) values ($1,'translate',4993,$2,$3)",[low,PRO,uuid()]);
      model.answer=ordinary(meta(800,100,3000));
      assert.equal((await sdk(low,headers(id),cfg,PRO,phrase)).code,200);
      const log=metrics.at(-1);
      assert.deepEqual([log.posted,log.full,log.capped],[7,12,true]);
      assert.equal(await balance(low),0);assert.equal((await getUsage(id)).credits_cost,7);
      assert.equal((await sdk(low,headers(),cfg,PRO,phrase)).code,429);
    });
    await test('Staging reader replays 6 + 5 credits, including a lost debit ACK, unchanged when observers stop',async()=>{
      const {batches}=JSON.parse(read('tests/fixtures/metering/medium-staging.json'));
      const replay=async settings=>{
        const start=await snapshot(),before=await balance(owner),calls=model.calls,writes=model.writes;
        const sid='Translation#'+uuid(),logged=metrics.length,outputs=[];
        for(const [i,b] of batches.entries()){
          const id=uuid(),h=headers(id,sid);
          model.answer=ordinary(meta(b.input,b.output,b.thought,null));
          model.loseDebit=i===1;
          const res=i===0 ? await sdk(owner,h,settings,PRO,passage)
            : await route(owner,'llm/generate',{...passage,model:PRO,creditAction:'translate'},h,settings);
          assert.equal(res.code,200);
          assert.deepEqual(model.requestBodies.at(-1).generationConfig.thinkingConfig,{thinkingLevel:'MEDIUM'});
          const entry=await getUsage(id);
          assert.equal(entry.session_id,sid);
          assert.deepEqual([entry.credits_cost,entry.input_tokens,entry.output_tokens],[b.posted,b.input,b.output]);
          outputs.push(res.data);
        }
        const end=await snapshot();
        assert.deepEqual([model.calls-calls,end.usages-start.usages,end.allocations-start.allocations,
          end.holds-start.holds,before-await balance(owner)],[2,2,2,0,11]);
        const n=settings.AI_COST_RECEIPTS==='054'?2:0;
        assert.deepEqual([model.writes-writes,end.proofs-start.proofs,metrics.length-logged],[n,n,n]);
        return outputs;
      };
      const on=await replay(cfg);
      assert.deepEqual(await replay({...cfg,AI_COST_RECEIPTS:undefined}),on);
      assert.deepEqual(await replay({...cfg,AI_COST_RECEIPTS:'off',AI_RETRIEVAL_LINKS:'055'}),on);
    });
  }finally{
    model.requestBodies=null;model.loseDebit=false;model.answer=saved;console.info=original;await exec('rollback');
  }
}

async function longUpload(){
  await test('all 31 preflight sizes fit the request envelope for every pattern of lost store acknowledgements',()=>{
    for(let total=1;total<=31;total++){
      const first=Math.min(total,batchesPerBookRequest(total,true,true));
      assert(first>=1);
      assert(13+total+6*first<=50);
      assert(4+6*batchesPerBookRequest(total,false,true)<=50);
      assert.equal(batchesPerBookRequest(total,true,false),Math.min(9,Math.floor((38-total)/3)));
      for(const begin of [true,false])for(let mask=0;mask<512;mask++){
        let sent=0,reads=0,requests=begin?11+total:4;
        while(sent<total && sent<batchesPerBookRequest(total,begin,false,reads)){
          assert(sent<9 && requests+4<=50);
          const lost=(mask>>sent)&1;
          reads+=lost;requests+=3+lost;sent++;
        }
        assert(sent>0);
        if(sent<Math.min(9,total))assert(requests+4>50);
      }
    }
  });
  let observedSettlement;
  const {ENVIRONMENT,BOOK_PREPARATION_RELEASE,BOOK_PREPARATION_PAUSED,RETRIEVAL_DAILY_LIMITS}=
    JSON.parse(read('wrangler.production.json')).vars;
  const stage={...env,AI_DELIVERY_GUARD:'054',BOOK_PREPARATION_TRIAL:'053',AI_RETRIEVAL_LINKS:'055'};
  const stopped={...stage,AI_COST_RECEIPTS:undefined,AI_RETRIEVAL_LINKS:undefined};
  const release={...disabled,ENVIRONMENT,BOOK_PREPARATION_RELEASE,BOOK_PREPARATION_PAUSED,RETRIEVAL_DAILY_LIMITS};
  async function replayBook(settings,loseAcks){
    const collecting=settings===stage;
    const counter=budgetFixture(RetrievalBudget,{ENVIRONMENT:settings.ENVIRONMENT,RETRIEVAL_DAILY_LIMITS});
    const log=[],progress=[],signal=new AbortController().signal;
    const oldFetch=globalThis.fetch;
    const before=await snapshot(),writes=model.writes;
    const file={content:'One long coastal survey. '.repeat(70000).slice(0,1616628),sourceKind:'text',isText:true,mimeType:'text/plain'};
    model.mode='book';model.seen=new Set();model.loseBookAcks=loseAcks;
    const current=()=>log.at(-1);
    const count=()=>{current().requests++;};
    const cfg={...settings,RETRIEVAL_BUDGET:counter.binding,
      RATE_LIMIT:{get:async()=>{count();return '1';},put:async()=>{count();}}};
    // Each run needs a fresh import without coverage from a previous run.
    await exec('begin');
    globalThis.fetch=(...a)=>{count();return oldFetch(...a);};
    try {
      const send=async(user,action,body)=>{
        const n=counter.requests.length,work=[];
        log.push({action,requests:0});
        const req=new Request('https://test.invalid/api/book-preparation/'+action,{
          method:'POST',headers:{authorization:'Bearer '+user,'Content-Type':'application/json'},
          body:JSON.stringify(body),signal});
        const res=await worker.fetch(req,cfg,{waitUntil:p=>work.push(p)});
        const payload=await res.arrayBuffer();
        for(const task of work)await task;
        current().requests+=counter.requests.length-n;
        if(failures.length) throw failures.shift();
        return new Response(payload,{status:res.status,headers:res.headers});
      };
      const client=createPreparedBookClient(send);
      const book=await client.prepare(V,file,signal,(n,total)=>progress.push([n,total]));
      assert.equal(book.state,'prepared');
      const total=progress.at(-1)[1];
      assert(total>12 && total<=31);
      await book.commit({book:book.structure,fileContext:file,uploadDate:Date.now()},signal);
      assert.deepEqual(progress,Array.from({length:total+1},(_,i)=>[i,total]));
      const after=await snapshot();
      assert.equal(after.proofs-before.proofs,collecting?total+1:0);
      assert.equal(model.writes-writes,collecting?2*(total+1):0);
      assert.equal(after.usages-before.usages,1);
      assert.equal(after.allocations-before.allocations,1);
      assert.equal(after.holds,0);
      const settlement=await row(`select b.state,b.completed,b.index_tokens,b.analysis_credits,b.charged,
        l.credits_cost,a.cost,a.allowance_used,a.bonus_used,a.pack_used,a.uncovered
        from book_preparations b join usage_logs l using(user_id,usage_id)
        join credit_usage_allocations a on a.usage_log_id=l.id and a.user_id=b.user_id and a.usage_id=b.usage_id
        where b.user_id=$1 and b.book_id=$2`,[V,book.structure.id]);
      assert.equal(settlement.state,'settled');assert.equal(settlement.completed,total);
      assert.equal(settlement.uncovered,0);assert.equal(settlement.cost,settlement.charged);
      assert.equal(settlement.credits_cost,settlement.charged);
      if(collecting)observedSettlement=settlement;
      else assert.deepEqual(settlement,observedSettlement);
      assert(log.every(step=>step.requests<=50),JSON.stringify(log));
      if(!collecting && !loseAcks){
        const first=Math.min(total,9,Math.floor((38-total)/3));
        assert.equal(log[0].requests,10+total+3*first);
      }
      console.log('Long upload',total,'blocks, requests incl. rate limit and counters',log.map(s=>s.requests));
    } finally {
      counter.close();globalThis.fetch=oldFetch;model.mode='ok';model.loseBookAcks=false;await exec('rollback');
    }
  }
  for(const [settings,loseAcks] of [[stage,true],[stopped,true],[stopped,false],[release,true]]){
    const label='long upload in '+settings.ENVIRONMENT+', one identical debit, lost ACKs='+loseAcks+', observed='+(settings===stage);
    await test(label,()=>replayBook(settings,loseAcks));
  }
}
// Bundle the actual browser translation service and SDK, replacing only
// the account and optimistic credit adapters. The Worker and SQL are real.
async function clientTranslation() {
  const prev=globalThis.window,prevFetch=globalThis.fetch;
  const fake={location:{origin:'https://test.invalid'},viewer:U,charges:[],usage:[]};
  globalThis.window=fake;
  const entry='export * from "./utils/paidBatches";export * from "./utils/translationWork";export {setGenerationMode,beginUsageSession,generatePodcastAudio,translateSentences} from "./services/gemini";export {configureDeliveryChecks,deliveryChecksEnabled} from "./utils/deliveryConfig"';
  const settings={stdin:{contents:entry,resolveDir:process.cwd()},bundle:true,platform:'browser',format:'esm',write:false,
    plugins:[{name:'local-only',setup(b){
      b.onResolve({filter:/^\.\/(supabase|credits)$/},({path})=>({path,namespace:'mock'}));
      b.onLoad({filter:/.*/,namespace:'mock'},({path})=>({contents:path==='./supabase' ?
        'export const getSession=async()=>({access_token:window.viewer,user:{id:window.viewer}}),getUser=async()=>({id:window.viewer}),logUsage=(...x)=>window.usage.push(x);':
        'export const INSUFFICIENT_CREDITS="Insufficient",VIDEO_BLOCKED="Blocked",applyLocalCharge=x=>window.charges.push(x),isInsufficientCreditsError=()=>false;'}));
    }}]};
  try{
    const code=(await build(settings)).outputFiles[0].contents;
    const client=await import('data:text/javascript;base64,'+Buffer.from(code).toString('base64'));
    assert.equal(client.deliveryChecksEnabled(),false);
    for(const enabled of [false,true])
    for(const mode of ['balanced','premium'])await test(mode+(enabled?' guarded':' observed')+' translation client, real SDK or compatible adapter, invalid batch, fallback, prefetch',async()=>{
      const sid='Translation#'+uuid(),attempts=[];
      const cfg=enabled?{...env,AI_DELIVERY_GUARD:'054'}:env;
      const publicConfig=await (await worker.fetch(new Request('https://test.invalid/api/config'),cfg,{})).json();
      client.configureDeliveryChecks(publicConfig.deliveryChecks);
      assert.equal(client.deliveryChecksEnabled(),enabled);
      client.setGenerationMode(mode);
      const old=await snapshot(), charges=fake.charges.length;
      globalThis.fetch=async(input,init)=>{
        const url=new URL(input instanceof Request ? input.url : String(input),fake.location.origin);
        if(url.hostname!=='test.invalid')return prevFetch(input,init);
        const req=new Request(input instanceof Request?input:url,init);
        assert.equal(req.headers.get('authorization'),'Bearer '+U);
        const prompt=(await req.clone().json()).contents;
        const {k,v}=JSON.parse((Array.isArray(prompt)?prompt[0]:prompt).parts[0].text.slice('@@DBP@@'.length));
        const purpose=req.headers.get('x-db-purpose');
        const usage=req.headers.get('x-db-usage-id');
        attempts.push({purpose,usage,k});
        let text;
        if(k==='segments'){
          const batch=JSON.parse(v.batchJson);
          text=purpose==='prefetch'?JSON.stringify(batch.map(r=>({id:r.id,translation:'OK'}))):'[]';
        }else {assert.equal(k,'passage');text='translated';}
        model.answer=mode==='balanced'?{...ds,choices:[{message:{content:text}}]}:
          {...meta(800,46,27),candidates:[{finishReason:'STOP',content:{parts:[{text}]}}]};
        const pending=[];
        const res=await worker.fetch(req,cfg,{waitUntil:p=>pending.push(p)});
        for(const promise of pending)await promise;
        if(failures.length)throw failures.shift();
        return res;
      };
      const result=await client.translateSentences(['First.','Second.'],'French',sid);
      assert.deepEqual(result,['translated','translated']);
      const next=await client.translateSentences(['Third.'],'French',sid,true);
      assert.deepEqual(next,enabled ? [] : ['OK']);
      assert.deepEqual(attempts.map(x=>x.purpose),enabled ? ['page','fallback','fallback'] : ['page','fallback','fallback','prefetch']);
      const paid=await rows('select credits_cost,usage_id from usage_logs where user_id=$1 and session_id=$2',[U,sid]);
      assert.equal(paid.length,enabled?2:4);
      assert.equal(paid.some(r=>r.usage_id===attempts[0].usage),!enabled);
      for(const a of attempts) {
        const measurement=await getProof(a.usage);
        assert.equal(measurement.delivery_guard,enabled);
        assert.equal(measurement.purpose,a.purpose);
      }
      assert.equal((await getProof(attempts[0].usage)).outcome,'invalid');
      assert.equal(fake.charges.length-charges,enabled?0:4);
      assert.equal(fake.charges.slice(charges).reduce((n,k)=>n+k,0),enabled?0:paid.reduce((n,r)=>n+r.credits_cost,0));
      assert.equal((await snapshot()).proofs-old.proofs,enabled?3:4);
    });
    for(const trial of [false,true])await test('combined acceptance: guarded page batches, two-mode report and wallet, Medium trial='+trial,async()=>{
      // The existing synthetic purchase supplies the same report anchor as
      // the separately verified book. No billing or usage fixture is shared
      // outside this transaction. Only the upstream answer is synthetic.
      const savedFetch=globalThis.fetch;
      const cfg={...env,AI_DELIVERY_GUARD:'054',AI_TRANSLATION_TRIAL:trial?'medium-full-v1':undefined};
      const title='Synthetic '+key;
      const reportSQL=read('sql/_audit/billing_054_staging_translation.sql');
      const sample=()=>rows(reportSQL);
      const calls=[],localWrites=fake.usage.length,optimistic=fake.charges.length;
      let mode;
      await exec('begin');
      try {
        const anchor=await row("update book_preparations set finished_at=timestamptz '2026-12-26 22:45:17+08', source_digest='38d464ecf760723b113fac0c1f56b5d48553b45a2f4bde5f31fd7e084d9e0987', analysis_cap=30, charged=26,index_tokens=233690 where user_id=$1 and state='settled' returning usage_id",[U]);
        await rows("update usage_logs set book_title=$1,credits_cost=26 where usage_id=$2",[title,anchor.usage_id]);
        const empty=(await sample())[0];assert.equal(empty.result,'no_translation');
        const conf=await worker.fetch(new Request('https://test.invalid/api/config'),cfg,{});
        client.configureDeliveryChecks((await conf.json()).deliveryChecks);
        assert.equal(client.deliveryChecksEnabled(),true);
        fake.viewer=U;
        globalThis.fetch=async(input,init)=>{
          const url=new URL(input instanceof Request?input.url:String(input),fake.location.origin);
          if(url.hostname!=='test.invalid')return prevFetch(input,init);
          const req=new Request(input instanceof Request?input:url,init);
          assert.equal(req.headers.get('authorization'),'Bearer '+U);
          const content=(await req.clone().json()).contents;
          const {k,v}=JSON.parse((Array.isArray(content)?content[0]:content).parts[0].text.slice(7));
          assert.equal(k,'segments');
          const batch=JSON.parse(v.batchJson);
          const text=JSON.stringify(batch.map((item,i)=>({id:item.id,translation:'Traduction '+i})));
          const usage=req.headers.get('x-db-usage-id');
          assert.equal(req.headers.get('x-db-purpose'),'page');
          assert.equal(decodeURIComponent(req.headers.get('x-db-book')),title);
          calls.push({usage,session:req.headers.get('x-db-session'),mode});
          model.answer=mode==='balanced'?{...ds,choices:[{finish_reason:'stop',message:{content:text}}]}:
            {...meta(800,46,trial?3000:27),modelVersion:PRO,candidates:[{finishReason:'STOP',content:{parts:[{text}]}}]};
          const pending=[];
          const res=await worker.fetch(req,cfg,{waitUntil:p=>pending.push(p)});
          for(const promise of pending)await promise;
          if(failures.length)throw failures.shift();
          assert.equal(res.status,200);
          return res;
        };
        const balances=[await balance(U)];
        for (mode of ['balanced','premium']) {
          client.setGenerationMode(mode);
          const run=client.beginUsageSession('Translation',title),delivered=new Map();
          const sentences=Array.from({length:15},(_,i)=>'We measured the water level at location number '+(i+1)+' in this chapter.');
          const result=await client.translateSentences(sentences,'French',run.session,false,
            {run,owner:U,current:()=>true,delivered:(s,t)=>delivered.set(s,t)});
          assert.equal(result.length,15);assert.equal(delivered.size,15);
          assert.equal(calls.filter(c=>c.session===run.session && c.mode===mode).length,2);
          balances.push(await balance(U));
        }
        assert.equal(new Set(calls.map(c=>c.usage)).size,4);
        // Let this historical acceptance fixture also run on machines set
        // before its observation window. Only adjust the isolated clock fields.
        if(Date.now()<Date.parse('2026-12-27T11:29:02Z')){
          const ids=calls.map(c=>c.usage);
          await rows("update usage_logs set created_at=timestamptz '2026-12-27 11:45:01+00' where usage_id=any($1::uuid[])",[ids]);
          await rows("update ai_cost_receipts set started_at=timestamptz '2026-12-27 11:45:00+00' where reference_id=any($1::uuid[])",[ids]);
        }
        const lines=await sample();
        assert.equal(lines.length,2);
        assert.deepEqual(lines.map(l=>l.mode).sort(),['core','ultra']);
        for(const line of lines){
          const idx=line.mode==='core'?0:1;
          assert.equal(line.result,'comparable');
          assert.equal(line.delivery_guard,true);
          assert.equal(line.matched_books,1);assert.equal(line.history_lines,2);
          assert.equal(line.usage_rows,2);assert.equal(line.active_holds,0);
          assert.equal(line.missing+line.repeated+line.wallet_checks+line.prefetch_credits+line.fallback_credits,0);
          assert.equal(line.other_unlinked_attempts,empty.other_unlinked_attempts);
          assert.equal(line.available_now,balances[2]);
          assert.equal(line.charged,balances[idx]-balances[idx+1]);
          assert.equal(line.charged,line.page_credits);
          assert.equal(line.output_basis,idx===0?'included':'split');
          assert.equal(line.thought_tokens,idx===0?4200:trial?6000:54);
          assert.equal(line.charged,line.preview_credits[idx===0||trial?2:0]);
          assert.equal(line.thought_credits_added,idx===1&&trial?line.charged-line.preview_credits[0]:0);
          if(idx===1){
            assert.equal(line.thinking_setting,trial?'medium':'default');
            if(trial)assert.deepEqual([line.charged,line.thought_credits_added],[24,22]);
          }
        }
        assert.equal(fake.usage.length,localWrites);assert.equal(fake.charges.length,optimistic);
        assert(!JSON.stringify(lines).includes(key));
      } finally {
        globalThis.fetch=savedFetch;await exec('rollback');
      }
    });
    await test('a failed page keeps earlier batches, a navigation or account change stops new paid work',async()=>{
      fake.viewer=U;
      client.setGenerationMode('balanced');
      const view=client.beginUsageSession('Translation','Original title');
      client.setGenerationMode('premium');
      const saved=new Map(),work={run:view,owner:U,current:()=>true,delivered:(s,t)=>saved.set(s,t)};
      const items=Array.from({length:12},(_,i)=>'Example '+i);
      let sent=0,aborted=false;
      globalThis.fetch=async(input,init)=>{
        const req=new Request(new URL(String(input),fake.location.origin),init);
        assert.equal(req.headers.get('X-Db-Session'),view.session);
        assert.equal(req.headers.get('X-Db-Book'),encodeURIComponent('Original title'));
        const json=await req.json();
        assert.equal(json.model,DEEP);
        const prompt=Array.isArray(json.contents) ? json.contents[0]:json.contents;
        const batch=JSON.parse(JSON.parse(prompt.parts[0].text.slice(7)).v.batchJson);
        sent++;
        if(sent===2)return response({error:'Response unavailable.'},502);
        aborted=true;
        return response({text:JSON.stringify(batch.map(x=>({id:x.id,translation:'ok'})))});
      };
      await assert.rejects(client.translateSentences(items,'French',undefined,false,work),/unavailable/i);
      assert.equal(sent,2);assert.equal(saved.size,10);
      const remaining=items.filter(x=>!saved.has(x));
      assert.deepEqual(await client.translateSentences(remaining,'French',undefined,false,work),['ok','ok']);
      assert.equal(sent,3);assert.equal(saved.size,12);
      aborted=false;
      await assert.rejects(client.translateSentences(items,'French',undefined,false,{...work,current:()=>!aborted}),
        e=>e.name==='AbortError');
      assert.equal(sent,4);
      fake.viewer=V;
      await assert.rejects(client.translateSentences(items,'French',undefined,false,work),/Account changed/);
      assert.equal(sent,4);fake.viewer=U;
    });
    await test('cross-tab queue rechecks local memory, abort never redispatches, stale memory merges without clobbering',async()=>{
      const state=new Map(),decisions=[];
      const desc=Object.getOwnPropertyDescriptor(navigator,'locks');
      let locked=false;
      Object.defineProperty(navigator,'locks',{configurable:true,value:{request:async(name,fn)=>{
        assert.equal(locked,false);locked=true;
        try {return await fn();}finally{locked=false;}
      }}});
      try {
        const work=()=>client.translationWork('reader:chapter:language',true,async()=>{
          if(state.has('one'))return state.get('one');
          decisions.push('one');await new Promise(ok=>setTimeout(ok,3));
          client.mergeSentences(state,{one:'un'},s=>s);
          return 'un';
        });
        assert.deepEqual(await Promise.all([work(),work(),work()]),['un','un','un']);
        await assert.rejects(client.translationWork('reader:chapter:language',true,async()=>{
          decisions.push('fail');throw Error('rejected');
        }),/rejected/);
        assert.equal(await work(),'un');
        client.mergeSentences(state,{one:'stale',two:'deux',other:' ',invalid:[]},s=>s);
        assert.deepEqual([...state],[['one','un'],['two','deux']]);
        assert.deepEqual(decisions,['one','fail']);
      } finally {
        if(desc)Object.defineProperty(navigator,'locks',desc);else delete navigator.locks;
      }
    });
    await test('podcast speech interruption retains paid script, shares repeated lines and resumes only missing speech',async()=>{
      const saved=new Map(),calls=[];
      fake.atob=globalThis.atob;fake.btoa=globalThis.btoa;
      const speaker={host1:'Alex',voice1:'Kore',host2:'Bo',voice2:'Zephyr'};
      const ctx={content:'Sample text.',isText:true,mimeType:'text/plain'};
      const run=client.beginUsageSession('Audio generation','Title');
      let cachedScript,fail=true;
      const lineCache={
        get:async (v,t)=>saved.get(v+t)||null,
        set:async(v,t,data)=>{await new Promise(ok=>setTimeout(ok,2));saved.set(v+t,data);},
      };
      globalThis.fetch=async(input,init)=>{
        const request=new Request(input,init);
        const action=request.headers.get('X-Db-Action');
        const s=request.headers.get('X-Db-Session');
        const data=await request.json();
        if(action==='podcastScript'){
          assert.equal(s,'Podcast script#'+run.id);
          calls.push('script');
          return response({...meta(220,37,0),candidates:[{content:{parts:[{text:JSON.stringify({
            script:'Alex: First\nBo: Second\nAlex: First',episodeTitle:'Example',
          })}]},finishReason:'STOP'}]});
        }
        assert.equal(action,'tts');assert.equal(s,run.session);
        const line=data.input[0].content[0].text;
        calls.push(line);
        if(line==='Second'&&fail)return response({error:'No audio'},422);
        return response(talk);
      };
      const execute=()=>client.generatePodcastAudio(ctx,{id:1,title:'Sample'},'Style',speaker,'English',undefined,
        {run,cachedScript,lineCache,onScript:async(script,episodeTitle)=>{cachedScript={script,episodeTitle};}});
      await assert.rejects(execute(),/422/);
      assert.equal(saved.size,1);assert.equal(cachedScript.episodeTitle,'Example');
      fail=false;
      const result=await execute();
      assert(result.audio.length>0);assert.equal(saved.size,2);
      assert.deepEqual(calls,['script','First','Second','Second']);
    });
    await test('stopping dispatch preserves completed work and failed siblings settle before returning',async()=>{
      let stop=false;
      const successful=[];
      await client.runBatches([1,2,3],1,async i=>{successful.push(i);stop=true;},()=>stop);
      assert.deepEqual(successful,[1]);
      stop=false;
      await assert.rejects(client.runBatches([1,2,3],2,async i=>{
        if (i===1) throw Error('incomplete');
        await new Promise(ok=>setTimeout(ok,4));successful.push(i);
      },()=>stop),/incomplete/);
      assert.deepEqual(successful,[1,2]);
    });
  } finally {
    if(prev===undefined)delete globalThis.window;else globalThis.window=prev;
    globalThis.fetch=prevFetch;
  }
}
try {
  await measurement();
  await storage();
  await integration();
  await joined();
  await delivery();
  await textReservations();
  await readerTrial();
  await longUpload();
  await clientTranslation();
  console.log(`TOTAL ${passed} offline AI cost checks passed.`);
} catch(e) {
  console.error(e.message?.slice(0,400),e.code,e.where?.slice(0,250),e.stack?.split('\n').slice(-6).map(line=>line.slice(0,150)));
  process.exitCode=1;
} finally { globalThis.fetch=realFetch; await db.close(); }
