import assert from 'node:assert/strict';
import test from 'node:test';
import {build} from 'esbuild';
import {fileURLToPath} from 'node:url';
import {budget,oneInstance,run} from './run.mjs';
import {preview} from './preview.mjs';
import {readFileSync} from 'node:fs';
import {analyze,measure,parse,reconcile} from './analyze.mjs';
import {scenarios} from '../../scripts/chat-cache-costs.mjs';

const token='fixture-authorized',start=Date.UTC(2026,11,22,16);
async function runtime(paid=true) {
  const built=await build({entryPoints:[fileURLToPath(new URL('worker.mjs',import.meta.url))],
    bundle:true,platform:'browser',format:'esm',write:false,define:{
      __LAB_TOKEN__:JSON.stringify(token),__LAB_ID__:'"12345678abcdefff"',__LAB_EXPIRES__:String(start+2000000),
      __LAB_PAID__:String(paid),__LAB_LARGE__:'false',
    }});
  return (await import('data:text/javascript;base64,'+Buffer.from(built.outputFiles[0].contents).toString('base64'))).default;
}
const on=await runtime(),off=await runtime(false);
test('paid previews refuse to start without the dedicated local test key',async()=>{
  const prior=process.env.DECODEBOOK_P2_TEST_GEMINI_API_KEY;
  delete process.env.DECODEBOOK_P2_TEST_GEMINI_API_KEY;
  try {await assert.rejects(preview(async()=>{}, {paid:true}),/dedicated local test key/);}
  finally {if(prior!==undefined)process.env.DECODEBOOK_P2_TEST_GEMINI_API_KEY=prior;}
});
function fake({paid=true}={}) {
  const env={ENVIRONMENT:'staging',GEMINI_API_KEY:'fixture-credential'};
  const rpc=async(body,permission=token)=> {
    const res=await (paid?on:off).fetch(new Request('https://local.invalid/probe',{method:'POST',
      headers:{'x-lab-session':permission},body:JSON.stringify(body)}),env);
    if(res.status!==200)return {ok:false,status:res.status};
    const data=await res.json();
    delete data.session;
    return data;
  };
  return {env,rpc};
}
async function isolated(fn) {
  const originalDate=Date.now,originalFetch=globalThis.fetch;
  let now=start;
  const resources=new Map(),calls=[],requests=[],saved=[],failures=[];
  const opts={clock:()=>now,delay:async ms=>{now+=ms}};
  const {rpc}=fake();
  const save=async row=>saved.push(row);
  const handler={};
  try {
    Date.now=()=>now;
    globalThis.fetch=async(url,init)=>{
      try {
        assert.ok(url.startsWith('https://generativelanguage.googleapis.com/v1beta/'));
        assert.ok(!url.includes('credential'));
        assert.equal(init.redirect,'manual');
        assert.equal(init.headers['x-goog-api-key'],'fixture-credential');
        const path=url.split('/v1beta/')[1], body=init.body?JSON.parse(init.body):null;
        calls.push([init.method,path]);now+=10;
        if(handler.error?.(path,init))return Response.json({error:{status:'RESOURCE_EXHAUSTED',message:'private upstream content'}},{status:429});
        if(path.endsWith(':countTokens')){
          const req=body.generateContentRequest;
          const size=10000+(req.contents.length-(req.cachedContent?0:1))*13;
          return Response.json({totalTokens:size,...(req.cachedContent?{cachedContentTokenCount:10000}:{})});
        }
        if(path==='cachedContents'){
          assert.equal(body.ttl,'900s');
          assert.equal(body.contents.length,1);
          assert.equal(body.model,'models/gemini-3.6-flash');
          assert.ok(body.systemInstruction.parts[0].text.length>50);
          assert.ok(!body.contents[0].parts[0].text.includes('What is the seal code'));
          const resource={name:'cachedContents/instance'+calls.length,displayName:body.displayName,
            model:body.model,createTime:new Date(now).toISOString(),expireTime:new Date(now+(handler.life??900000)).toISOString(),
            usageMetadata:{totalTokenCount:10000}};
          resources.set(resource.name,{resource,doc:body.contents[0],sys:body.systemInstruction});
          return Response.json(resource);
        }
        if(path.startsWith('cachedContents/')){
          const item=resources.get(path);
          if(!item || Date.parse(item.resource.expireTime)<=now){
            resources.delete(path);
            return Response.json({error:{status:'NOT_FOUND'}},{status:404});
          }
          if(init.method==='DELETE')resources.delete(path);
          return Response.json(item.resource);
        }
        assert.ok(/:(streamGenerateContent|generateContent)/.test(path));
        const cache=body.cachedContent && resources.get(body.cachedContent);
        if(cache) assert.ok(!body.systemInstruction);
        const doc=cache?.doc||body.contents[0],history=cache?body.contents:body.contents.slice(1);
        requests.push({doc,sys:cache?.sys||body.systemInstruction,history,config:body.generationConfig,explicit:!!cache});
        const index=Number(history.at(-1).parts[0].text.match(/entry (\d+)/)[1]);
        const answer=doc.parts[0].text.split('\n')[index].match(/SL\d+/)[0];
        const input=10000+history.length*13;
        const usageMetadata={promptTokenCount:input,candidatesTokenCount:3,totalTokenCount:input+3,
          ...(cache?{cachedContentTokenCount:10000}:{})};
        const result={candidates:[{content:{parts:[{text:answer}]},finishReason:'STOP'}],usageMetadata,modelVersion:'gemini-3.6-flash'};
        if(!path.includes('streamGenerate'))return Response.json(result);
        const first={candidates:[{content:{parts:[{thought:true,text:'private thought'},{text:answer.slice(0,2)}]}}],
          usageMetadata:{promptTokenCount:1,candidatesTokenCount:1}};
        result.candidates[0].content.parts[0].text=answer.slice(2);
        const bytes=new TextEncoder().encode('data: '+JSON.stringify(first)+'\r\n\r\ndata: '+JSON.stringify(result)+'\n\ndata: [DONE]');
        return new Response(new ReadableStream({start(c){c.enqueue(bytes.slice(0,31));c.enqueue(bytes.slice(31));c.close()}}));
      } catch(error) {failures.push(error);throw error;}
    };
    await fn({rpc,opts,save,calls,requests,saved,resources,handler});
    assert.equal(failures.length,0,failures[0]?.message);
  } finally { Date.now=originalDate; globalThis.fetch=originalFetch; }
}

test('a preview cannot use other environments or accept unknown callers and routes',()=>isolated(async({calls})=>{
  const {rpc,env}=fake();
  assert.equal((await rpc({op:'create'},'incorrect')).status,404);
  env.ENVIRONMENT='production';
  assert.equal((await rpc({op:'create'})).code,'CONFIG');
  assert.equal((await fake({paid:false}).rpc({op:'create'})).code,'DISABLED');
  assert.equal((await fake().rpc({op:'get',cache:'cachedContents/../elsewhere'})).code,'INVALID');
  assert.equal((await fake().rpc({op:'list'})).code,'INVALID');
  assert.equal(calls.length,0);
}));

test('identical prompts, no repeated cached body, expected answer, 900s TTL and deletion',()=>isolated(async o=>{
  await run(o.rpc,o.save,o.opts);
  assert.equal(o.saved.at(-1).expiredAccessDenied,true);
  assert.equal(o.saved.at(-1).pending,0);
  assert.equal(o.resources.size,0);
  assert.equal(o.requests.length,13);
  assert.equal(o.saved.filter(r=>r.match===true).length,13);
  assert.equal(o.saved.filter(r=>r.cached===10000 && r.match).length,6);
  assert.equal(o.saved.filter(r=>r.cached===10000 && r.step.startsWith('count-')).length,5);
  assert.equal(o.saved.filter(r=>r.firstMs!=null).length,11);
  assert.equal(o.saved.filter(r=>r.match===true && r.output===3).length,13);
  assert.equal(o.saved.find(r=>r.step==='ordinary-1').cached,null);
  assert.ok(o.saved.find(r=>r.step==='unused-after').status===404);
  assert.doesNotMatch(JSON.stringify(o.saved),/credential|catalogue|cachedContents|what is the seal|SL\d+|private/i);
  for(const data of o.requests.filter(r=>r.explicit)) {
    const {explicit,...actual}=data;
    const expected=o.requests.find(r=>!r.explicit && r.history.length===data.history.length);
    assert.deepEqual({...actual,explicit:false},expected);
  }
}));
test('a 2.318-second creation can leave 897.942 seconds, then still expires exactly on its deadline',()=>isolated(async o=>{
  o.handler.life=897942;
  await run(o.rpc,o.save,{...o.opts,pairedOnly:true});
  const at=step=>o.saved.find(e=>e.step===step);
  assert.equal(at('limit').caches,1);
  assert.equal(at('limit').generations,11);
  assert.equal(at('complete').calls,11);
  assert.equal(at('complete').copies,1);
  assert.equal(at('complete').expiredAccessDenied,true);
  assert.ok(at('get-before-expiry').at<at('create').expires);
  assert.ok(at('get-after-expiry').at>at('create').expires);
  assert.equal(at('ordinary-5').firstMs,null);
  assert.equal(at('explicit-5').firstMs,null);
  assert.equal(o.resources.size,0);
}));

test('invalid TTL or unexpectedly long allocations are released without an explicit read',()=>isolated(async o=>{
  o.handler.life=3600000;
  await assert.rejects(run(o.rpc,o.save,o.opts),/invalid cache receipt/);
  assert.equal(o.resources.size,0);
  assert.equal(o.requests.length,1);
}));

test('a failed generation is not retried and the created instance is cleaned up',()=>isolated(async o=>{
  let calls=0;
  o.handler.error=path=>path.includes('streamGenerate') && ++calls===2;
  await assert.rejects(run(o.rpc,o.save,o.opts),/explicit-1/);
  assert.equal(calls,2);
  assert.equal(o.resources.size,0);
  assert.equal(o.saved.at(-1).step,'cleanup-main');
  assert.doesNotMatch(JSON.stringify(o.saved),/private upstream/);
}));

test('interruption after a real create never schedules another generation',()=>isolated(async o=>{
  await assert.rejects(run(o.rpc,o.save,{...o.opts,delay:async()=>{throw new Error('interrupted')}}),/interrupted/);
  assert.equal(o.requests.length,2);
  assert.equal(o.resources.size,0);
}));

test('check metering limits before creating caches and fail closed on a new price period',()=>isolated(async o=>{
  const probe=await o.rpc({op:'probe'});
  assert.ok(budget(probe).ceiling<.2);
  assert.throws(()=>budget({...probe,last:{tokens:200000}}),/oversized/);
  assert.throws(()=>budget({...probe,fixed:{tokens:null}}),/oversized/);
  await assert.rejects(run(o.rpc,o.save,{clock:()=>Date.UTC(2027,0,1)}),/rate card/);
  assert.equal(o.requests.length,0);
  assert.equal(o.resources.size,0);
}));

test('one local creator per identical prefix, and failed entries are removable',async()=>{
  let made=0;
  const get=oneInstance(async key=>{
    if(++made===1)throw new Error('failed');
    return {made,key};
  });
  await assert.rejects(get('initial'),/failed/);
  const [a,b,c,d]=await Promise.all(['initial','initial','other-account','other-version'].map(get));
  assert.equal(a,b);
  assert.notEqual(a,c);
  assert.notEqual(a,d);
  assert.equal(made,4);
});

test('a different preview cannot reuse or delete an otherwise well-formed reference',()=>isolated(async o=>{
  const created=await o.rpc({op:'create'});
  const item=o.resources.get(created.name);
  const original=item.resource.displayName;
  item.resource.displayName='another-owner';
  const invoke=op=>o.rpc({op,cache:created.name,index:1});
  for(const op of ['get','generate','stream','count','delete']){
    assert.equal((await invoke(op)).code,'DIFFERENT_CACHE');
  }
  assert.equal(o.requests.length,0);
  assert.equal(o.resources.size,1);
  item.resource.displayName=original;
  assert.equal((await invoke('delete')).status,200);
  assert.equal((await invoke('generate')).status,404);
  assert.equal(o.requests.length,0);
  assert.equal(o.resources.size,0);
}));

test('expired reference cannot silently become an ordinary full-price turn',()=>isolated(async o=>{
  const created=await o.rpc({op:'create'});
  await o.opts.delay(900001);
  for(const op of ['count','generate','stream']){
    assert.equal((await o.rpc({op,cache:created.name})).status,404);
  }
  assert.equal(o.requests.length,0);
  assert.equal(o.resources.size,0);
}));

test('reconcile the recorded pilot and five pairs, including both writes and early removal',()=>{
  const read=name=>parse(readFileSync(new URL('../../tests/fixtures/metering/'+name+'.jsonl',import.meta.url),'utf8'));
  const pilot=read('pilot'),data=read('paired');
  const r=reconcile(pilot,data);
  const y=reconcile(pilot,data,{scenario:scenarios['Core 2027']});
  assert.equal(r.attempts,12);
  assert.equal(r.totalsAll.unknown,2);
  assert.equal(r.report.expiry.status,403);
  assert.equal(r.report.post.cached,8163);
  assert.equal(r.report.windows.at(-1).control.credits,13);
  assert.equal(r.report.windows.at(-1).using.credits,5);
  assert.equal(r.report.windows.at(-1).savedWithWrite,.0029628);
  assert.equal(r.sensitivity.extraFirstReadTokensErasingSavings,4390);
  assert.equal(r.sensitivity.ordinaryIfFirstAsWarmAsSecond,.01034625);
  assert.deepEqual(r.invoiceQuantities,{regularIfUnknownUndiscounted:29917,regularIncludingBothWrites:49818,
    reportedCached:90347,visibleOutput:86,storageTokenHoursProrated:2498.197125,storageTokenHoursFull:4975.25});
  assert.ok(r.withoutWrite<r.plusWrite && r.plusWrite<r.plusWriteFullTTL && r.plusWriteFullTTL<=r.maxSmall && r.maxSmall<=.20);
  assert.equal(y.plusWriteFullTTL,r.plusWriteFullTTL*2);
  assert.deepEqual(r.sensitivity.extraFirstReadTokensErasingSavings,y.sensitivity.extraFirstReadTokensErasingSavings);
  const atCreate={create:data.create,size:data.size,limit:data.limit};
  assert.equal(reconcile(pilot,atCreate,{partial:true}).sensitivity,null);
  assert.throws(()=>reconcile(pilot,atCreate));
});

const sample={ok:true,match:true,stop:true,modelMatch:true,input:9967,output:9,total:9976,
  cached:9948,tools:null,thoughts:null};
test('a cached count is a subset of the total, not extra input, and never discounts the current quote',()=>{
  const one=measure(sample);
  assert.equal(one.reading,.00076035);
  assert.equal(one.usd,.0007941);
  assert.equal(one.credits,1);
  assert.equal(one.maximum,10);
  const future=measure(sample,scenarios['Core 2027']);
  assert.equal(future.usd,one.usd*2);
  assert.equal(future.maximum,one.maximum);
  assert.equal(future.credits,one.credits);
  const missing=measure({...sample,cached:null,output:7,total:9974});
  const zero=measure({...sample,cached:0,output:7,total:9974});
  assert.equal(missing.usd,.0075015);
  assert.equal(zero.usd,missing.usd);
  assert.equal(missing.cached,null);
  assert.equal(zero.cached,0);
  assert.equal(missing.credits,5);
});

test('invalid telemetry, model mismatches, repeated steps, text and cache references cannot be published',()=>{
  for(const invalid of [{cached:-1},{cached:9968},{cached:1.2},{tools:3},{output:null},{total:9999},
    {modelMatch:null},{modelMatch:false},{match:false},{stop:false}]){
    assert.throws(()=>measure({...sample,...invalid}));
  }
  const row={step:'ordinary-1',at:start,...sample};
  const line=JSON.stringify(row);
  assert.throws(()=>parse(line+'\n'+line),/repeated/);
  for(const extra of [{name:'cachedContents/xyz'},{message:'message'},{cached:'private text'},
    {last:{answer:'private'}},{reason:'unknown'},{step:'private-name'}]){
    assert.throws(()=>parse(JSON.stringify({...row,...extra})));
  }
});

test('the offline reconciliation rejects expiry, stale model, hit and missing-count errors',()=>isolated(async o=>{
  await run(o.rpc,o.save,{...o.opts,pairedOnly:true});
  const data=parse(o.saved.map(row=>JSON.stringify(row)).join('\n'));
  const report=analyze(data);
  assert.equal(report.expiry.status,404);
  assert.equal(report.storage,.00125);
  assert.equal(report.write,.0075);
  assert.equal(report.windows.at(-1).using.reportedCached,50000);
  assert.equal(report.windows.at(-1).control.unknown,5);
  assert.deepEqual(report.quotes.map(turn=>turn.coversQuote),[false,true,true,true,false]);
  assert.equal(report.windows[0].fromSecondPlusWrite,report.windows[0].control.usd);
  assert.equal(report.windows[1].fromSecondPlusWrite,
    Number((report.ordinary[0].usd+report.explicit[1].usd+report.storage+report.write).toFixed(9)));
  for(const [name,patch] of [
    ['get-after-expiry',{ok:true,status:200}],['get-before-expiry',{expires:data.create.expires+1}],
    ['count-cached-2',{cached:1}],['explicit-3',{cached:null}],['count-ordinary-4',{tokens:1}],
    ['ordinary-5',{modelMatch:false}],['complete',{pending:1}],
  ]){
    assert.throws(()=>analyze({...data,[name]:{...data[name],...patch}}));
  }
}));
