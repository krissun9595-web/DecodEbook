// Local scenario calculator, deliberately outside the app and the Worker.
// Inputs are anonymized aggregate counts, never prompts, receipts or credentials.
// Sources and assumptions in docs/qa/chat-input-2026-12-22.md.
import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';

const code = await build({
  stdin: { resolveDir: fileURLToPath(new URL('..',import.meta.url)), contents: `
    export {creditsForAction} from './services/pricing';
    export {CREDIT_PACKS, PLAN_CATALOG} from './services/planCatalog';
    export {chatMeasurement} from './worker/chat';
  ` },
  platform:'node', format:'esm', bundle:true, write:false,
});
const {creditsForAction, CREDIT_PACKS, PLAN_CATALOG, chatMeasurement} =
  await import('data:text/javascript;base64,' + Buffer.from(code.outputFiles[0].contents).toString('base64'));

export const receipts = {
  Core:  {input:192933, output:35, thoughts:null, cached:null},
  Ultra: {input:194799, output:72, thoughts:1086, cached:null},
};
export const scenarios = {
  'Core 2026': {mode:'Core',model:'gemini-3.6-flash',budget:2048,year:2026,storage:0.50},
  'Core 2027': {mode:'Core',model:'gemini-3.6-flash',budget:2048,year:2027,storage:1},
  'Ultra':     {mode:'Ultra',model:'gemini-3.1-pro-preview',budget:8192,year:2026,storage:4.50},
};
export const dollarsPerCredit = Object.fromEntries([PLAN_CATALOG.plus,PLAN_CATALOG.pro,
  ...CREDIT_PACKS.pro.filter(p=>p.type==='L')].map(p=>[p.id || 'pro-L',p.priceCents / 100 / p.credits]));
export const TTL = 15*60;
const million = 1e6;
const count = n => Number.isSafeInteger(n) && n>=0 && n<=2000000;
const valid = (condition,message) => { if(!condition) throw new RangeError(message); };

// The current quote always passes zero here. A hypothetical discount is only available
// in this offline model with a bound, unexpired, cache-only request. Never infer it from hits.
export function estimate(scenario,input,confirmedPrefix=0) {
  valid(count(input) && input>0 && count(confirmedPrefix) && confirmedPrefix<=input,'invalid input');
  return creditsForAction('chat',scenario.model,{inTok:input,outTok:scenario.budget,cachedTok:confirmedPrefix});
}
export function proposedQuote(scenario,input,context,proof) {
  const {key,validUntil,request} = context;
  const ok = !!key && !!request && proof?.key===key && proof.model===scenario.model && proof.cacheOnly===true &&
    proof.ready===true && Number.isSafeInteger(validUntil) && Number.isSafeInteger(proof.expires) &&
    proof.expires>validUntil && typeof proof.id==='string' && !!proof.id && count(proof.tokens) && proof.tokens>0 && proof.tokens<=input;
  const maximum=estimate(scenario,input,ok ? proof.tokens : 0);
  return {maximum, binding:ok ? {key,request,input,validUntil,id:proof.id,model:proof.model,tokens:proof.tokens,expires:proof.expires} : null};
}
export function confirmDiscount(offer,scenario,input,context,proof,now) {
  if (!offer.binding || !Number.isSafeInteger(now) || now>=context.validUntil) return 'requote';
  const fresh=proposedQuote(scenario,input,context,proof);
  return fresh.maximum===offer.maximum && JSON.stringify(fresh.binding)===JSON.stringify(offer.binding)
    ? 'cache-only' : 'requote';
}

// Use the real metering code for each response, including the Ultra 200k tier and
// the Core price change. The storage and possible extra write are added just once.
export function responseCost(scenario,receipt,cached) {
  const {input,output,thoughts} = receipt;
  valid(count(input) && count(output) && (thoughts==null || count(thoughts)) &&
    count(cached) && cached<=input,'invalid token counts');
  const maximum=estimate(scenario,input);
  const result=chatMeasurement(scenario.model,{promptTokenCount:input,candidatesTokenCount:output,
    thoughtsTokenCount:thoughts,cachedContentTokenCount:cached},maximum,Date.UTC(scenario.year,11,22));
  valid(!!result,'unmetered sample');
  return {usd:result.supplier/million,credits:Math.min(maximum,result.credits),maximum,unknownThoughts:thoughts==null};
}

// All events are confirmed requests at offsets in seconds. "createAt" is a time,
// not a question number. A failed or abandoned window may have storage and no reads.
// An explicit read never also receives an implicit discount on the changing suffix.
export function simulate(scenario,events,{prefix=192000,createAt=null,extraWrite=0}={}) {
  const created=createAt!=null;
  valid(count(prefix) && prefix>0 && (!created || (Number.isSafeInteger(createAt) && createAt>=0)) &&
    Number.isFinite(extraWrite) && extraWrite>=0,'invalid cache parameters');
  const storage=created ? prefix/million*scenario.storage*TTL/3600 : 0;
  const write=created ? responseCost(scenario,{input:prefix,output:0,thoughts:0},0).usd*extraWrite : 0;
  let credits=0, generation=0, reads=0, previous=-1,unknownThoughts=false;
  for(const event of events) {
    const {at,receipt=receipts[scenario.mode],implicit=0} = event;
    valid(Number.isSafeInteger(at) && at>=0 && at>=previous,'invalid time');
    previous=at;
    const hit=created && at>=createAt && at<createAt+TTL && event.matches!==false;
    if (hit) reads++;
    const cost=responseCost(scenario,receipt,hit ? prefix : implicit);
    credits+=cost.credits;
    generation+=cost.usd;
    unknownThoughts ||= cost.unknownThoughts;
  }
  return {credits,reads,storage,write,generation,total:generation+write+storage,unknownThoughts};
}

// USD list-price value at 100% utilization, before payment costs, tax or other
// overhead. null means each additional use costs more than its credit value.
export function breakEven(fixed,reading,value) {
  const surplus=reading.credits*value-reading.usd;
  return surplus<=0 ? null : Math.max(1,Math.ceil(fixed/surplus));
}
export function report() {
  const format=n=>n.toFixed(5);
  const rows=[];
  for(const [name,scenario] of Object.entries(scenarios)) {
    const sample=receipts[scenario.mode];
    const warm=responseCost(scenario,sample,192000);
    const cold=responseCost(scenario,sample,0);
    const {storage,write}=simulate(scenario,[],{createAt:0,extraWrite:1});
    rows.push([name,'full max',cold.maximum,'charged',cold.credits,'conditional max',estimate(scenario,sample.input,192000),
      'charged',warm.credits,'storage',format(storage),'write sensitivity',format(write)].join(' '));
    rows.push('questions | cold USD | implicit after first | explicit | explicit + 1x write | create on 2nd | charged cold / explicit');
    for (const n of [1,2,5]) {
      const events=Array.from({length:n},(_,i)=>({at:i*120}));
      const plain=simulate(scenario,events);
      const implicit=simulate(scenario,events.map((e,i)=>({...e,implicit:i ? 192000 : 0})));
      const explicit=simulate(scenario,events,{createAt:0});
      const second=simulate(scenario,events,{createAt:n>=2 ? 120 : null});
      rows.push([n,...[plain.total,implicit.total,explicit.total,explicit.total+write,second.total].map(format),
        plain.credits+' / '+explicit.credits].join(' | '));
    }
    for(const [plan,value] of Object.entries(dollarsPerCredit)) {
      rows.push([plan,'minimum reads to cover generation and storage (0x / 1x write)',
        breakEven(storage,warm,value) ?? 'never','/',breakEven(storage+write,warm,value) ?? 'never'].join(' '));
    }
  }
  rows.push('Core thought count is unknown. USD is a lower bound at each specified cache assumption. No real cache was created.');
  return rows.join('\n');
}

if (process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url)) console.log(report());
