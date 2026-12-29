// Offline reconciliation of the 2026-12-25/26 operator receipts.
// All USD math uses nano-USD. No credentials, provider calls or personal data.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {build} from 'esbuild';

const receipt = name => JSON.parse(readFileSync(
  new URL('../docs/qa/book-analysis-restore-2026-12-26/'+name+'.json', import.meta.url), 'utf8'));
const app = await build({stdin:{resolveDir:fileURLToPath(new URL('..',import.meta.url)),contents:`
  export {creditsForAction} from './services/pricing';
  export {STRUCTURE_MODEL} from './worker/bookAnalysisBudget';
  export {creditsForMeasuredIndex,NANO_USD_PER_TOKEN} from './worker/bookIndexUsage';
`},platform:'node',bundle:true,format:'esm',write:false});
const {creditsForAction,STRUCTURE_MODEL,creditsForMeasuredIndex,NANO_USD_PER_TOKEN} =
  await import('data:text/javascript;base64,'+Buffer.from(app.outputFiles[0].contents).toString('base64'));

const trial = receipt('structure-and-96');
const rates = trial.estimatedNanoUSD;
assert.equal(NANO_USD_PER_TOKEN,rates.embeddingInput);
assert.equal(STRUCTURE_MODEL,'gemini-3.6-flash');
const now = {input:750,cached:75,output:3750,embedding:200};
const jan = {input:1500,cached:150,output:7500,embedding:200};
assert.deepEqual(Object.values(now),[rates.uncachedInput,rates.cachedInput,rates.output,rates.embeddingInput]);
const sum=(items,key)=>items.reduce((total,x)=>total+x[key],0);
const usd=n=>{assert(Number.isSafeInteger(n)&&n>=0);return n/1e9};
function tokens(x) { assert(Number.isSafeInteger(x)&&x>=0); return x; }
const cost=(rate,input,output,cached)=>{
  const hit=tokens(cached??0);
  assert(hit<=tokens(input));
  return (input-hit)*rate.input+hit*rate.cached+tokens(output)*rate.output;
};
const utcHour=ms=>new Date(ms).toISOString().slice(0,13);
const pacificHour=ms=>utcHour(ms-8*3600000); // December 2026 only
const run=receipt('staging-release');
const samples=[run.stagingShortBookAudit.row,run.stagingLongBookAudit.row];
const checks=samples.map((s,i)=>{
  const c=s.same_title_chats_since_upload;
  assert.deepEqual([s.state,s.full_upload_ok,s.jobs,s.owners,c.count,c.mode,c.issues],['settled',true,1,1,1,'Core',0]);
  const measured=(action,input,output,cached)=>creditsForAction(action,STRUCTURE_MODEL,
    {inTok:input,outTok:output,cachedTok:cached??0});
  assert.equal(measured('analyzeBookStructure',s.analysis_input,s.analysis_output,s.analysis_cached),s.analysis_credits);
  assert.equal(creditsForMeasuredIndex(s.index_tokens),s.index_credits);
  assert.equal(measured('chat',c.input,c.output,c.cached),c.credits);
  for (const k of ['charged','logged','allocated']) assert.equal(s[k],s.analysis_credits+s.index_credits);
  const instant=Date.parse(s.finished_beijing.replace(' ','T')+'+08:00');
  const chatTime=Date.parse(c.last_beijing.replace(' ','T')+'+08:00');
  assert.equal(utcHour(instant),utcHour(chatTime));
  assert.equal(pacificHour(instant).slice(0,10),'2026-12-26');
  const model=rate=>{
    const a=cost(rate,s.analysis_input,s.analysis_output,s.analysis_cached);
    const b=tokens(s.index_tokens)*rate.embedding;
    const cst=cost(rate,c.input,c.output,c.cached);
    return {structure:usd(a),index:usd(b),book:usd(a+b),reply:usd(cst),total:usd(a+b+cst)};
  };
  return {sample:i?'Alder':'Qingwan',utcHour:utcHour(instant),pacificHour:pacificHour(instant),
    inputs:{book:s.analysis_input,bookCached:s.analysis_cached,chat:c.input,chatCached:c.cached,documentEmbedding:s.index_tokens,queryEmbedding:null},
    outputs:{book:s.analysis_output,chat:c.output},credits:{book:s.charged,chat:c.credits},
    usdDecember:model(now),usdJanuaryScenario:model(jan)};
});
function addSamples(field) {
  return Object.fromEntries(Object.keys(checks[0][field]).map(k=>[k,
    usd(checks.reduce((n,c)=>n+Math.round(c[field][k]*1e9),0))]));
}
const first=receipt('evidence').temporaryPreview;
const quality=receipt('quality').events;
const queries=quality.filter(x=>x.stage.startsWith('candidate-') && x.queryTokens!=null);
assert.equal(queries.length,9);
const preview=[
  [Date.parse(first.startUTC),first.events.find(x=>x.stage==='complete').recordedTokens,'Single and synchronous multi-input comparison'],
  [quality[0].started,quality.find(x=>x.stage==='candidate-index').tokens+sum(queries,'queryTokens'),'Candidate text and nine queries'],
  [trial.events[0].at,trial.events.find(x=>x.stage==='index').actual,'One delivered batch, 96 passages']
].map(([at,noteTokens,note])=>({utcHour:utcHour(at),pacificHour:pacificHour(at),tokens:tokens(noteTokens),note}));
assert(preview.every(w=>w.pacificHour.startsWith('2026-12-25')));
const documentTokens=sum(samples,'index_tokens');
const generationInput=sum(samples,'analysis_input')+sum(samples.map(x=>x.same_title_chats_since_upload),'input');
const generationOutput=sum(samples,'analysis_output')+sum(samples.map(x=>x.same_title_chats_since_upload),'output');
const estimates={
  scope:'Standard list rates. Unreported cached input gets no assumed discount. Missing quantities stay unknown. No invoice data used.',
  excluded:['query embeddings in both UAT sessions','translation','hidden or unobserved usage','other traffic and adjustments','currency conversion and tax'],
  ratesNanoUSDPerToken:{december:now,januaryScenario:jan},
  pacificDec25:{scope:'Embedding 2 only, three historical trials. No preflight or ungenerated batches.',preview,knownTokens:sum(preview,'tokens'),knownUsd:usd(sum(preview,'tokens')*now.embedding)},
  pacificDec26:{scope:'Two Book uploads and their two Core replies. Known document tokens exclude query embeddings.',checks,
    documentTokens,generationInput,generationOutput,bookAndChatCredits:sum(checks.map(x=>x.credits),'book')+sum(checks.map(x=>x.credits),'chat'),
    usdDecember:addSamples('usdDecember'),usdJanuaryScenario:addSamples('usdJanuaryScenario')}
};
console.log(JSON.stringify(estimates,null,2));
