// Offline Staging counter replay. Synthetic owners only. No deployment, API calls or wallet writes.
import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';
import {build} from 'esbuild';
import {budgetFixture} from './budget-fixture.mjs';

const json=f=>JSON.parse(readFileSync(f,'utf8'));
const dir='tests/fixtures/metering/';
const sample=json(dir+'core-staging.json');
const diagnostic=json(dir+'core-answer.json');
const book=json('tests/fixtures/metering/long-book.json');
const {report}=sample;
assert.ok(sample.codeMatched);
assert.equal(report.status,'settled');
assert.equal(report.operations,1);
assert.equal(report.retrieval_attempts,1);
assert.equal(report.legacy_index_batches,0);
assert.equal(report.incomplete_retrievals,0);
assert.equal(report.unknown_retrieval_costs,0);
assert.equal(report.completed_queries,1);
assert.equal(report.answer_attempts,1);
assert.equal(report.unverified_answer_costs,1);
assert.equal(report.known_answer_usd,null);
assert.equal(report.verified_chat_credits,sample.availableBefore-sample.availableAfter);
assert.equal(report.verified_chat_credits,1);
assert.equal(book.passages,906);
assert.equal(book.index_tokens,233690);
assert.ok(book.full_upload_ok);
// Historical control for the pre-monitoring replay. The live Staging
// configuration is exercised in monitored.mjs and budget-runtime.mjs.
const limits={account:{document:5000,query:200},site:{document:20000,query:800}};
const {outputFiles:[bundle]}=await build({
  stdin:{contents:'export * from "./worker/retrievalBudget"; export {makeCostReceipt} from "./worker/aiCost"; export {chatMeasurement} from "./worker/chat";',
    resolveDir:process.cwd()},bundle:true,write:false,platform:'node',format:'esm'});
const {reserveRetrieval,RetrievalBudget,makeCostReceipt,chatMeasurement}=await import('data:text/javascript;base64,'+Buffer.from(bundle.contents).toString('base64'));
const quote=(source,tokens)=>makeCostReceipt({
  model:'gemini-embedding-2',source,action:source==='query'?'bookQuery':'bookIndex'},
  {outcome:'output',indexTokens:tokens},Date.parse('2026-12-28T03:43:50Z'),'00000000-0000-4000-b000-000000000001').supplier_nano;
const queryNano=quote('query',report.reported_input),bookNano=quote('index',book.index_tokens);
assert.equal(queryNano,Number(report.known_retrieval_usd)*1e9);
assert.equal(bookNano,46738000);
const usd=n=>n/1e9;
const db=budgetFixture(RetrievalBudget);
const admit=(who,kind='query',n=1)=>reserveRetrieval({RETRIEVAL_BUDGET:db.binding},who,kind,n);
const site=()=>db.daily().find(r=>r.subject==='site');
const result={scope:'Offline replay of the current daily counter, no real traffic or wallet. Separate vector and conditional full-turn scenarios.',
  limits,observed:{queryTokens:report.reported_input,queryUsd:usd(queryNano),verifiedCharge:report.verified_chat_credits,
    knownAnswerUsd:report.known_answer_usd,knownTotalUsd:null},book:{passages:book.passages,indexTokens:book.index_tokens,
    indexUsd:usd(bookNano),indexCredits:book.index_credits},queryOnlyUsd:{},observations:{}};
// Missing counters must stay missing even when the recorded total balances.
// Explore every possible cache count separately without changing the receipt.
assert.equal(diagnostic.historyBeijing,sample.historyBeijing);
const {report:d}=diagnostic;
assert.equal(d.matched_lines,1);
assert.deepEqual(d.flags,['cache_not_reported','thought_not_reported']);
assert.ok(d.counters_agree && d.allocated && d.agrees_with_051_rounding);
assert.deepEqual([d.measured,d.charged,d.max_credits],[1,report.verified_chat_credits,6]);
assert.equal(d.standard_answer_usd,null);
assert.equal(Number(d.retrieval_usd),usd(queryNano));
const {input,output,total}=d.counts;
assert.equal(total,input+output);
const meta={promptTokenCount:input,candidatesTokenCount:output,totalTokenCount:total};
const tag={source:'chat',model:'gemini-3.6-flash',action:'chat',budget:0};
function scenario(at){
  const cost=usageMetadata=>makeCostReceipt(tag,{outcome:'output',data:{usageMetadata}},at,'offline');
  const price=usage=>chatMeasurement(tag.model,usage,d.max_credits,at);
  const answer=cost(meta),measurement=price(meta);
  assert.equal(answer.estimate,d.result);
  assert.equal(answer.thought_nano,null);
  assert.equal(answer.cache_saved_nano,null);
  assert.equal(measurement.credits,d.charged);
  assert.equal(measurement.supplier,Math.round(answer.supplier_nano/1000));
  const combined=answer.supplier_nano+queryNano;
  const totals={};
  for(const n of [1,200,800,1000,10000,100000])totals[n]=usd(combined*n);
  for(let cached=0;cached<=input;cached++){
    assert.equal(price({...meta,cachedContentTokenCount:cached}).credits,d.charged);
  }
  return {band:answer.band,answerUsd:usd(answer.supplier_nano),includingOneQueryUsd:totals,
    cacheCountsChecked:input+1,creditsForEveryCacheCount:d.charged};
}
const december=scenario(Date.parse('2026-12-28T03:43:50Z'));
assert.equal(december.band,d.counts.band);
assert.equal(december.answerUsd,Number(d.partial_answer_scenario_usd));
assert.equal(december.includingOneQueryUsd[1],Number(d.combined_scenario_usd));
const january=scenario(Date.UTC(2027,0,1));
assert.equal(january.includingOneQueryUsd[1],0.001753);
result.conditional={assumption:'No cache discount or additional unreported thoughts. Fixed sample length, internal rates only.',december,january};
const now=Date.now;
try{
  Date.now=()=>Date.parse('2026-12-28T03:43:50Z');
  const {account,site:all}=limits;
  assert.deepEqual(limits,{account:{document:5000,query:200},site:{document:20000,query:800}});
  const setup=()=>{db.reset();db.configure(account.document,account.query,all.document,all.query);};
  setup();
  // One account across tabs, then four different accounts and an unrelated reader.
  for(let i=0;i<4;i++){
    for(let n=0;n<account.query-1;n++)assert.equal(await admit('reader'+i),'allow');
    const atLimit=await Promise.all([admit('reader'+i),admit('reader'+i)]);
    assert.deepEqual(atLimit.sort(),['allow','limit']);
  }
  assert.equal(site().query,800);
  const fifth=await admit('unrelated');
  assert.equal(fifth,'limit');
  assert.equal(await admit('unrelated','document',1),'limit');
  assert.equal(await admit('unrelated','prepare',book.passages),'allow');
  assert.equal(site().document,book.passages);
  assert.equal(site().query,800);
  result.observations.fourFullAccounts={queries:site().query,nextReader:fifth,
    legacyDocument:'limit',preparedUpload:'allow'};
  setup();
  for(let n=0;n<22;n++)assert.equal(await admit('reader'+Math.floor(n/5),'prepare',book.passages),'allow');
  assert.equal(await admit('reader0','prepare',book.passages),'limit');
  assert.equal(await admit('unrelated','prepare',book.passages),'limit');
  assert.equal(await admit('unrelated'),'allow');
  assert.equal(site().document,19932);
  result.observations.longBooks={perAccount:Math.floor(account.document/book.passages),
    site:Math.floor(all.document/book.passages),remainingUnits:all.document-site().document,
    nextEquivalentUpload:'limit',existingBookQuery:'allow'};
  setup();
  for(let i=0;i<5;i++)assert.equal(await admit('reader','prepare',book.passages),'allow');
  assert.equal(await admit('reader','prepare',book.passages),'limit');
  assert.equal(await admit('another','prepare',book.passages),'allow');
  db.outage(true);
  await assert.rejects(()=>admit('reader'),/offline counter fixture/);
  db.outage(false);
  delete db.settings.site;
  assert.equal(await admit('reader'),'unavailable');
  result.observations.counterFailure={transportOutage:'rejected',missingSiteConfiguration:'unavailable'};
  for(const n of [1,account.query,all.query,10000,100000])result.queryOnlyUsd[n]=usd(n*queryNano);
  result.indexToQuestionRatio=bookNano/queryNano;
  assert.equal(result.queryOnlyUsd[800],0.0032);
  assert.equal(result.indexToQuestionRatio,11684.5);
  console.log(JSON.stringify(result,null,2));
}finally{Date.now=now;db.close();}
