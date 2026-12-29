// Offline guard verification. Counts in cost examples are fixtures unless
// identified as the captured bilingual preview receipts.
import {build} from 'esbuild';
import {scoreQuality} from './chat-retrieval/quality-review.mjs';
import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';
const bundle=await build({
  stdin:{contents:`export * from './worker/bookIndexPlan';export * from './worker/bookIndexUsage';
    export {splitBook} from './utils/chatPassages';`,resolveDir:process.cwd()},
  platform:'node',format:'esm',bundle:true,write:false,
});
const {authorizeIndex,creditsForMeasuredIndex,indexCharge,inspectIndexResponse,compileIndex,planIndex,splitBook,
  textInput,upperBoundNanoUSD}=await import('data:text/javascript;base64,'+Buffer.from(bundle.outputFiles[0].contents).toString('base64'));
const qa=JSON.parse(readFileSync('tests/fixtures/metering/evidence.json','utf8'));
const receipt=Object.fromEntries(qa.temporaryPreview.events.map(event=>[event.stage,event]));
const quoted=['en','zh'].map(k=>receipt['preflight-'+k].tokens);
const captured=receipt['batch-en-zh'];
assert.ok(captured.ordered);
assert.equal(quoted[0],receipt['single-en'].tokens);
assert.equal(quoted[1],receipt['single-zh'].tokens);
assert.equal(quoted[0]+quoted[1],captured.tokens);
assert.equal(receipt.complete.recordedTokens,2*captured.tokens);
assert.equal(receipt.complete.expectedNanoUSD,431600);
assert.equal(receipt.complete.invoiceVerified,false);
assert.equal(upperBoundNanoUSD(6),9830400);
const quality=JSON.parse(readFileSync('tests/fixtures/metering/quality.json','utf8'));
const scores=scoreQuality(quality.events);
for(const r of [scores.old,scores.candidate]){
  assert.deepEqual([r.withEvidence,r.hit3,r.hit8,r.selected],[8,8,8,8]);
  assert.equal(r.generated,r.answerChecks);
}
assert.equal(scores.candidate.abstention,true);
assert.equal(scores.candidate.generated,9);
assert.equal(quality.invoiceVerified,false);
assert.equal(scores.vectorTokens+scores.queryTokens,7423);
assert.equal(scores.vectorTokens+scores.queryTokens+captured.tokens*2,9581);
console.log('PASS captured bilingual recall, abstention and two independent usage windows');
const max=Number.MAX_SAFE_INTEGER;
const vectors=[{values:Array(768).fill(.001)},{values:Array(768).fill(.002)}];
const check=usageMetadata=>inspectIndexResponse({embeddings:vectors,usageMetadata},2,true).meter;
const metadata={promptTokenCount:1079};
assert.equal(check(metadata).tokens,captured.tokens);
for(const v of [undefined,null,{},-1,1.2,NaN,Infinity,16385,'1',true,0]) {
  assert.equal(check({promptTokenCount:v}).tokens,null);
}
for(const v of [[metadata],{...metadata,promptTokenDetails:[{modality:'AUDIO',tokenCount:1079}]},
  {...metadata,promptTokenDetails:[{modality:'TEXT',tokenCount:1078}]}])assert.equal(check(v).tokens,null);
assert.throws(()=>inspectIndexResponse({embeddings:vectors.slice(0,1)},2,true));
assert.throws(()=>inspectIndexResponse({embeddings:[vectors[0],{values:Array(768).fill(0)}]},2,true));
assert.throws(()=>inspectIndexResponse({embedding:{...vectors[0],truncated:true}},1,false));
console.log('PASS captured counts, invalid/missing/mixed usage and vector validation');

const two=await planIndex('A','A'.repeat(1111)+'文'.repeat(1120),'plain');
assert.equal(two.count,2);
const permit=authorizeIndex(two,quoted,1,max);
assert.equal(permit.maxCredits,1);
assert.equal(permit.maxTokens,1079);
const item={...two.batches[0],tokens:1079};
assert.deepEqual(indexCharge(two,permit,[item,item],true),{credits:1,measuredTokens:1079,capped:false,review:false});
for(const nums of [[],[241],[241,0],[241,null],[241,NaN],[241,8193]])assert.throws(()=>authorizeIndex(two,nums,2,max));
assert.throws(()=>authorizeIndex(two,quoted,0,max),/Balance/);
assert.throws(()=>authorizeIndex(two,quoted,1,upperBoundNanoUSD(2)-1),/budget/);
for(const bad of [null,0,16385,.4,'1',Infinity,NaN]){
  assert.equal(indexCharge(two,permit,[{...item,tokens:bad}],true).credits,0);
}
assert.equal(indexCharge(two,permit,[{...item,count:1}],true).credits,0);
assert.equal(indexCharge(two,permit,[{...item,key:'unrelated'}],true).credits,0);
assert.equal(indexCharge(two,permit,[item],false).credits,0);
assert.equal(indexCharge(two,permit,[item,{...item,tokens:1078}],true).credits,0);
assert.equal(indexCharge(two,{...permit,maxCredits:2},[item],true).credits,0);
assert.equal(indexCharge(two,{...permit,revision:'wrong'},[item],true).credits,0);
for(const [n,expected] of [[0,0],[1,1],[16666,1],[16667,2],[100000,6],[100001,7],[215659,13]]){
  assert.equal(creditsForMeasuredIndex(n),expected);
}
console.log('PASS no charge without complete delivery, single rounding, no duplicate or untrusted usage');

const empty=await planIndex('A',' \n\t','pdf');
assert.equal(empty.count,0);
assert.throws(()=>authorizeIndex(empty,[],100,max));
const ids=await Promise.all([['A','E\u0301\r\n1','v1'],['A','É\n1','v1'],['A','É\n2','v1'],
  ['B','É\n1','v1'],['A','É\n1','v2']].map(x=>planIndex(...x)));
assert.equal(ids[0].edition,ids[1].edition);
assert.equal(ids[0].revision,ids[1].revision);
assert.notEqual(ids[0].edition,ids[2].edition);
assert.notEqual(ids[0].edition,ids[3].edition);
assert.equal(ids[0].edition,ids[4].edition);
assert.notEqual(ids[0].revision,ids[4].revision);
console.log('PASS no text, Unicode and newline normalization, separate owners, editions and extraction versions');

const scenarios=[['en',('A chapter about fictional research. '.repeat(25000)).slice(0,726438)],
  ['zh',('在北方小镇的旧书店里，一直挂着一张褪色的地图。'.repeat(100000)).slice(0,2000000)],
  ['edge','a'.repeat(1999999)+'🌕 after limit']];
for(const [label,source] of scenarios) {
  const {plan,batchRequest}=await compileIndex('reader',source,'v2');
  assert.throws(()=>batchRequest(0));assert.throws(()=>batchRequest(plan.batches.length+1));
  const batches=plan.batches;
  const passages=splitBook(source.slice(0,plan.coveredUnits));
  assert.equal(plan.count,passages.length);
  assert.equal(plan.partial,label==='edge');
  if(label==='edge'){
    assert.equal(plan.coveredUnits,1999999);
    const tail=await planIndex('reader',source+' end','v2');
    assert.notEqual(tail.edition,plan.edition);
    assert.equal(tail.revision,plan.revision);
    assert.equal(tail.coverage,plan.coverage);
  }
  let done=0;
  for(const [i,b] of batches.entries()){
    assert.ok(b.bytes<=250000&&b.count<=96&&b.count>0);
    const requests=passages.slice(b.first,b.first+b.count).map(p=>textInput(p.text));
    const request=batchRequest(i+1);
    assert.deepEqual(JSON.parse(request),{requests});
    assert.equal(b.bytes,Buffer.byteLength(request));
    assert.equal(b.first,done);done+=b.count;
  }
  assert.equal(done,plan.count);
  const allowance=authorizeIndex(plan,Array(plan.count).fill(100),500,max);
  assert.throws(()=>authorizeIndex(plan,Array(plan.count).fill(100),allowance.maxCredits-1,max),/Balance/);
  const fulfilled=batches.map(b=>({...b,tokens:b.count*60}));
  assert.equal(indexCharge(plan,allowance,fulfilled.slice(1),true).credits,0);
  const adjusted=indexCharge(plan,allowance,fulfilled.reverse().concat(fulfilled),true);
  assert.equal(adjusted.credits,creditsForMeasuredIndex(plan.count*60));
  const over=indexCharge(plan,allowance,fulfilled.map(r=>({...r,tokens:r.count*200})),true);
  assert.ok(over.capped&&over.review);
  assert.equal(over.credits,allowance.maxCredits);
  console.log('PASS',label,JSON.stringify({coveredUnits:plan.coveredUnits,partial:plan.partial,segments:plan.count,batches:batches.length,
    largestBatch:Math.max(...batches.map(b=>b.bytes)),lowBalanceDenied:true,missingBatchCredited:0,overrunCapped:true}));
}
