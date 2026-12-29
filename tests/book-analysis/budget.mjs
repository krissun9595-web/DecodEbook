// Offline. Exercise the same request builder and receipt checks used by the
// candidate Worker. The fixture counter never estimates real prices.
import {readFileSync} from 'node:fs';
import {build} from 'esbuild';
import {setTimeout as wait} from 'node:timers/promises';
import assert from 'node:assert/strict';
import {text} from '../chat-retrieval/fixture.mjs';
import {source as syntheticBook} from './structure-fixture.mjs';
const modules=await build({stdin:{contents:`
  export * from './worker/bookAnalysisBudget';
  export * from './worker/bookIndexPlan';
  export * from './worker/bookIndexUsage';
`,resolveDir:process.cwd()},platform:'node',format:'esm',bundle:true,write:false});
const {prepareBookBudget,authorizeIndexBatches,authorizeIndex,indexCharge,INDEX_MODEL,creditsForMeasuredIndex,
  BOOK_TRIAL_POLICY,measureBookStructure}=
  await import('data:text/javascript;base64,'+Buffer.from(modules.outputFiles[0].contents).toString('base64'));
const data=file=>JSON.parse(readFileSync('tests/fixtures/metering/'+file+'.json','utf8'));
const {events}=data('batch-counts');
const results=events.filter(v=>v.label);
assert.equal(results.length,14);
assert.ok(results.every(r=>r.status===200 && r.tokens===r.expected));
const captured=label=>results.find(r=>r.format==='contents'&&r.label===label);
const previous=data('evidence').temporaryPreview.events;
assert.equal(captured('pair').tokens,previous.find(e=>e.stage==='batch-en-zh').tokens);
const structure={totalTokens:27000};
const policy={available:5000,outputLimit:4096,indexBudgetNanoUSD:8_000_000_000,maxCountRequests:64};
const quote=(source,count,p={},signal=new AbortController().signal)=>prepareBookBudget(
  'offline-owner',source,'text',{...policy,...p},(model,body,active)=>{
    if(body.generateContentRequest)return Promise.resolve(structure);
    assert.equal(model,INDEX_MODEL);
    const {contents}=body;
    assert.ok(contents.length>0&&contents.length<=96);
    assert.ok(Buffer.byteLength(JSON.stringify(body))<=250000);
    return count(contents,active);
  },signal);
const replay=await quote(text,async contents=>{
  assert.equal(contents.length,captured('chapters').units);
  const totalTokens=captured('chapters').tokens;
  return {totalTokens,promptTokensDetails:[{modality:'TEXT',tokenCount:totalTokens}]};
},{maxCountRequests:2});
assert.equal(replay.index.maxTokens,7101);
assert.equal(replay.index.maxCredits,1);
console.log('PASS 14 synthetic preview counts, bilingual receipt and 30-passage quote replay');

const recorded=data('structure-and-96');
const [short,full]=recorded.events.filter(e=>e.stage==='structure');
const batch=recorded.events.find(e=>e.stage==='index');
const counts82=recorded.events.find(e=>e.stage==='preflight'&&e.outputLimit===BOOK_TRIAL_POLICY.outputLimit);
assert.equal(short.stop,'MAX_TOKENS');
assert.equal(short.delivered,false);
assert.ok(full.delivered&&full.stop==='STOP'&&full.exactOrder&&full.hits===82&&full.returned===82);
assert.ok(full.output>short.outputLimit && full.output<=BOOK_TRIAL_POLICY.outputLimit);
assert.ok(batch.matches&&batch.units===96&&batch.actual===counts82.firstBatch&&batch.actual===24445);
const confirmed=await prepareBookBudget('synthetic',syntheticBook,'text',{...BOOK_TRIAL_POLICY,available:1000},
  async (model,b)=>({totalTokens:model!==INDEX_MODEL?counts82.structureIn:
      b.contents.length===96?batch.actual:counts82.indexIn-batch.actual}),new AbortController().signal);
assert.equal(confirmed.maximum,counts82.maximum);
assert.equal(confirmed.plan.count,counts82.passages);
assert.equal(confirmed.index.maxCredits,2);
const usage={promptTokenCount:full.input,candidatesTokenCount:full.output,cachedContentTokenCount:full.cached};
assert.deepEqual(measureBookStructure(confirmed.analysis,usage,true),{credits:12,review:false});
assert.deepEqual(measureBookStructure(confirmed.analysis,{...usage,cachedContentTokenCount:0},true),{credits:21,review:false});
assert.equal(measureBookStructure(confirmed.analysis,usage,false).credits,0);
assert.equal(recorded.events.at(-1).generations,2);
assert.equal(recorded.events.at(-1).batches,1);
assert.ok(recorded.events.at(-1).exposureNanoUSD<=recorded.approvedBudgetUSD*1e9);
const estimated=[short,full].reduce((sum,r)=>sum+(r.input-(r.cached||0))*750+(r.cached||0)*75+r.output*3750,batch.actual*200);
assert.equal(estimated,recorded.estimatedNanoUSD.total);
console.log('PASS 82-chapter receipt replay, 96-passage batch, cached and uncached fees, truncated response unpaid');

const source='A ship travels between the two islands. '.repeat(16600);
const counts=[];
let active=0,peak=0;
const priced=await quote(source,async contents=>{
  const totalTokens=contents.length*230;
  counts.push(contents);
  peak=Math.max(peak,++active);
  await wait(counts.length===1?25:1);
  active--;
  return {totalTokens};
});
const {plan,index,batchRequest}=priced;
assert.ok(plan.batches.length>6);
assert.equal(peak,3);
assert.equal(counts.length,plan.batches.length);
assert.equal(index.maxTokens,plan.count*230);
assert.deepEqual(index,authorizeIndex(plan,Array(plan.count).fill(230),4978,policy.indexBudgetNanoUSD));
assert.equal(index.maxCredits,creditsForMeasuredIndex(index.maxTokens));
const grouped=plan.batches.map((b,i)=>{
  assert.deepEqual(counts[i],JSON.parse(batchRequest(i+1)).requests.map(r=>r.content));
  return {key:b.key,count:b.count,tokens:230*b.count};
});
const authorize=rows=>authorizeIndexBatches(plan,rows,4978,policy.indexBudgetNanoUSD);
assert.deepEqual(authorize(grouped),index);
for(const wrong of [grouped.slice(1),[...grouped,grouped[0]],grouped.slice().reverse(),
  grouped.with(1,grouped[0]),grouped.with(0,{...grouped[0],tokens:null}),
  grouped.with(0,{...grouped[0],count:1}),grouped.with(0,{...grouped[0],tokens:8192*grouped[0].count+1})]){
  assert.throws(()=>authorize(wrong),/Preflight/);
}
const high=grouped.map(v=>({...v,tokens:v.tokens*3}));
const settled=indexCharge(plan,index,high,true);
assert.ok(settled.capped && settled.review && settled.credits===index.maxCredits);
assert.equal(indexCharge(plan,index,grouped.slice(1),true).credits,0);
const counter=async rows=>({totalTokens:rows.length*230});
const again=await quote(source,counter,{maxCountRequests:counts.length+1});
assert.equal(again.fingerprint,priced.fingerprint);
let i=0;
const changed=await quote(source,async rows=>({totalTokens:rows.length*230+([1,-1][i++]??0)}));
assert.equal(changed.maximum,priced.maximum);
assert.notEqual(changed.fingerprint,priced.fingerprint);
console.log('PASS three concurrent counts maximum, order independent replies, strict batch identity, single rounding and overrun cap');

for(const bad of [null,{}, {totalTokens:0},{totalTokens:'95'},{totalTokens:95},{totalTokens:100.25},
  {totalTokens:96*8192+1},{totalTokens:200,truncated:true},
  {totalTokens:200,promptTokensDetails:[{modality:'TEXT',tokenCount:199}]},
  {totalTokens:200,promptTokensDetails:[{modality:'IMAGE',tokenCount:200}]}]){
  let calls=0;
  await assert.rejects(quote(source,async()=>{calls++;return bad;}),/Index preflight/);
  assert.equal(calls,3);
}
let calls=0;
await assert.rejects(quote(source,async items=>{calls++;return counter(items);},{available:23}),/Balance/);
assert.equal(calls,3);
const ctl=new AbortController();
calls=0;
await assert.rejects(quote(source,async items=>{
  if(++calls===2)ctl.abort();
  return counter(items);
},{},ctl.signal),{name:'AbortError'});
assert.equal(calls,2);
let canceled=0;
calls=0;
await assert.rejects(quote(source,async (_,signal)=>{
  if(++calls===2)throw Error('synthetic outage');
  await wait(4000,undefined,{signal}).catch(()=>{canceled++;});
  return {totalTokens:400};
}),/synthetic outage/);
await wait(0);
assert.equal(canceled,2);
assert.equal(calls,3);
console.log('PASS invalid or incomplete counts, exhausted balance, in-flight cancellation and no fallback');
