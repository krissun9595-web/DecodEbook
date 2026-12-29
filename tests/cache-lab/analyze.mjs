// Reconcile a complete run or a checkpoint without any network calls.
// Raw inputs are the probe's redacted JSONL. No billing-account or user credentials.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import assert from 'node:assert/strict';
import {scenarios, responseCost, estimate, dollarsPerCredit} from '../../scripts/chat-cache-costs.mjs';

const million=1e6;
const sum=(rows,key)=>rows.reduce((n,r)=>n+r[key],0);
const median=(rows,key)=>{
  const values=rows.map(r=>r[key]).filter(Number.isFinite).sort((a,b)=>a-b);
  const n=values.length;
  return n ? (values[Math.floor((n-1)/2)] + values[Math.floor(n/2)])/2 : null;
};
const round=n=>Math.round(n*1e9)/1e9;
const size=n=>Number.isSafeInteger(n) && n>=0;
const price=scenario=>scenario.year===2026 ? .75 : 1.50;
const fields=new Set(('at ok tokens cached ms elapsed generations caches ceiling max large pairedOnly '+
  'firstMs match stop modelMatch input output thoughts tools total created expires observed status '+
  'calls copies expiredAccessDenied pending secondary').split(' '));
function redacted(record,depth=0) {
  assert.ok(record && typeof record==='object' && !Array.isArray(record));
  for(const [k,v] of Object.entries(record)){
    if(depth===0 && k==='step') continue;
    if(depth===0 && ['fixed','first','last'].includes(k)) {redacted(v,1);continue;}
    if(depth===0 && k==='code' && ['NOT_FOUND','PERMISSION_DENIED'].includes(v))continue;
    if(depth===0 && k==='reason' && [null,'absent'].includes(v))continue;
    assert.ok(fields.has(k) && (v===null || typeof v==='boolean' || Number.isFinite(v)),'unexpected receipt field or type');
  }
}

export function parse(log) {
  const events=log.trim().split('\n').map(line=>JSON.parse(line));
  assert.ok(events.length>0);
  assert.equal(new Set(events.map(r=>r.step)).size,events.length,'repeated step');
  for (const r of events) {
    assert.ok(typeof r.step==='string' && /^(?:size|limit|create|complete|cleanup-(?:main|spare)|unused-(?:create|delete|after)|get-(?:start|middle|before-expiry|after-expiry)|count-(?:ordinary|cached)-(?:first|[2-5])|(?:ordinary|explicit)-(?:[1-5]|after-expiry|product))$/.test(r.step));
    assert.ok(size(r.at));
    redacted(r);
  }
  return Object.fromEntries(events.map(r=>[r.step,r]));
}

// Token counts are integers. The pricing model for a missing counter is explicitly
// no reported discount. Preserve the missing value and its uncertainty in the result.
export function measure(r,scenario=scenarios['Core 2026']) {
  assert.ok(r?.ok && size(r.input) && r.input>0 && size(r.output) && r.output<=64,'Missing response measurement');
  for (const key of ['thoughts','cached','tools']) assert.ok(r[key]===null || size(r[key]));
  assert.ok((r.cached??0)<=r.input && !r.tools);
  assert.equal(r.total,r.input+r.output+(r.thoughts??0),'unexplained output or reasoning');
  assert.ok(r.match && r.stop && r.modelMatch===true,'failed retrieval');
  const discounted=r.cached??0;
  const rate=price(scenario);
  const reading=(r.input-discounted)*rate/million+discounted*rate*.1/million;
  const answer=(r.output+(r.thoughts??0))*rate*5/million;
  const {credits,maximum,usd}=responseCost(scenario,r,discounted);
  // Keep precision before aggregating, check against Worker's per-turn rounding.
  assert.ok(Math.abs(usd-(reading+answer))<=.500001/million);
  return {input:r.input,cached:r.cached,output:r.output,thoughts:r.thoughts,credits,maximum,
    reading:round(reading),answer:round(answer),usd:round(reading+answer),ms:r.ms,
    firstMs:r.firstMs,elapsed:r.elapsed,ok:r.match};
}

function totals(items) {
  return {input:sum(items,'input'),reportedCached:sum(items,'cached'),unknown:items.filter(r=>r.cached===null).length,
    output:sum(items,'output'),thoughts:sum(items,'thoughts'),credits:sum(items,'credits'),reading:round(sum(items,'reading')),
    answer:round(sum(items,'answer')),usd:round(sum(items,'usd')),
    medianFirstMs:median(items,'firstMs'),medianTotalMs:median(items,'ms'),medianRoundTripMs:median(items,'elapsed')};
}
function checkCount(actual,count) {
  assert.ok(count.ok);
  assert.equal(actual.input,count.tokens,'count and generation have different total inputs');
}
export function analyze(data,{partial=false,scenario=scenarios['Core 2026']}={}) {
  const size=data.size,creation=data.create;
  assert.ok(creation?.ok && creation.modelMatch);
  assert.equal(creation.tokens,size.fixed.tokens);
  const fixed=creation.tokens;
  const ordinary=[],explicit=[],windows=[];
  const storage=round(fixed*scenario.storage*.25/million);
  const write=round(fixed*price(scenario)/million);
  for(let i=1;i<=5;i++) {
    if (partial && (!data['ordinary-'+i] || !data['explicit-'+i]))break;
    const a=measure(data['ordinary-'+i],scenario), b=measure(data['explicit-'+i],scenario);
    const pre=i===1 ? size.first : data['count-ordinary-'+i];
    const cached=i===1 ? data['count-cached-first'] : data['count-cached-'+i];
    checkCount(a,pre);checkCount(b,cached);
    assert.equal(a.input,b.input);
    assert.equal(cached.cached,fixed);
    assert.equal(b.cached,fixed);
    assert.equal(a.maximum,estimate(scenario,a.input));
    assert.equal(a.maximum,b.maximum);
    ordinary.push(a);explicit.push(b);
    {
      const control=totals(ordinary),using=totals(explicit),base=round(using.usd+storage);
      // Counterfactual. Keep the first ordinary result. For a second confirmed
      // question only, switch to a fresh 15 min instance for reads two onward.
      const fromSecond=i===1 ? control.usd : round(ordinary[0].usd+base-explicit[0].usd);
      const gross=round(base+write);
      const marginAtList=Object.fromEntries(Object.entries(dollarsPerCredit).map(([plan,rate])=>[plan,{
        ordinary:round(rate*control.credits-control.usd),
        explicit:round(rate*using.credits-base),
        explicitPlusWrite:round(rate*using.credits-gross),
      }]));
      windows.push({questions:i,control,using,explicitWithStorage:base,explicitPlusWrite:gross,
        marginAtList,fromSecond,fromSecondPlusWrite:round(fromSecond+(i===1?0:write)),
        savedWithoutWrite:round(control.usd-base),savedWithWrite:round(control.usd-gross),
        controlPerAnswer:round(control.usd/i),basePerAnswer:round(base/i),plusWritePerAnswer:round(gross/i)});
    }
  }
  const conclusion=data.complete;
  let expiry=null,post=null;
  if(!partial || conclusion) {
    for(const step of ['get-start','get-middle','get-before-expiry']) {
      const status=data[step];assert.ok(status.ok && status.observed<creation.expires);
      assert.equal(status.expires,creation.expires);assert.equal(status.tokens,fixed);
    }
    const after=data['get-after-expiry'];
    assert.ok(after.at>=creation.expires && after.ok===false && [403,404].includes(after.status));
    assert.ok(conclusion.expiredAccessDenied && conclusion.pending===0);
    const last=data['get-before-expiry'];
    expiry={deadline:new Date(creation.expires).toISOString(),
      beforeMs:creation.expires-last.observed,afterMs:after.at-creation.expires,status:after.status,code:after.code};
    if(!data.limit.large){
      post=measure(data['ordinary-after-expiry'],scenario);
      assert.ok(data['ordinary-after-expiry'].at>=after.at);
      checkCount(post,size.last);
    }
    assert.equal(conclusion.copies,data.limit.caches);
    assert.equal(conclusion.calls,data.limit.generations);
    assert.equal(ordinary.length,5);
    assert.equal(explicit.length,5);
  }
  // An optimistic necessary condition. The existing quote is valid for 120s.
  // Use the local time at the end of pre-counting only as a simulation.
  // No safety margin or provider guarantee is implied.
  const quotes=explicit.map((_,i)=>{
    const first=i===0;
    const remainingMs=creation.expires-(first?size.at:data['count-cached-'+(i+1)].at);
    return {turn:i+1,remainingMs:first?null:remainingMs,
      coversQuote:!first && remainingMs>120000};
  });
  return {fixed,storage,write,quotes,creationMs:creation.ms,lifeMs:creation.expires-creation.created,
    remainingMs:creation.expires-creation.observed,ordinary,explicit,windows,expiry,post};
}

export function reconcile(pilot,data,opts={}) {
  const scenario=opts.scenario??scenarios['Core 2026'];
  const report=analyze(data,opts);
  assert.ok(pilot['cleanup-main']?.ok && pilot['cleanup-main'].status===200);
  assert.equal(pilot.create.tokens,pilot.size.fixed.tokens);
  assert.ok(Object.keys(pilot).filter(x=>/^(ordinary|explicit)-/.test(x)).length===1);
  const unused=measure(pilot['ordinary-1'],scenario);
  checkCount(unused,pilot.size.first);
  const extraLife=pilot['cleanup-main'].at-pilot.create.observed+pilot.create.ms;
  assert.ok(extraLife>=0 && extraLife<900000);
  const spareStorage=round(pilot.create.tokens/million*scenario.storage*extraLife/3600000);
  const spareWrite=round(pilot.create.tokens*price(scenario)/million);
  const generated=[...report.ordinary,...report.explicit,...(report.post?[report.post]:[]),unused];
  const totalsAll=totals(generated);
  // Quantities for a later billing export comparison. No downloaded account data.
  const regular=totalsAll.input-totalsAll.reportedCached;
  const invoiceQuantities={
    regularIfUnknownUndiscounted:regular,
    regularIncludingBothWrites:regular+report.fixed+pilot.create.tokens,
    reportedCached:totalsAll.reportedCached,visibleOutput:totalsAll.output,
    storageTokenHoursProrated:round(report.fixed*.25+pilot.create.tokens*extraLife/3600000),
    storageTokenHoursFull:(report.fixed+pilot.create.tokens)*.25,
  };
  const withoutWrite=round(totalsAll.usd+report.storage+spareStorage);
  const plusWrite=round(withoutWrite+report.write+spareWrite);
  const spareFullStorage=round(pilot.create.tokens*scenario.storage*.25/million);
  const plusWriteFullTTL=round(plusWrite+spareFullStorage-spareStorage);
  // Sensitivity check only. This does not impute a missing counter. Keep the
  // measured later turns and ask how a warmer first ordinary read would compare.
  const last=report.windows.at(-1);
  const discount=price(scenario)*.9/million;
  const first=report.ordinary[0];
  const additional=last ? Math.max(0,Math.ceil(round(last.savedWithWrite)/discount-1e-8)):0;
  const sensitivity=!last ? null : {
    extraFirstReadTokensErasingSavings:additional<=first.input-(first.cached??0) ? additional:null,
    ordinaryIfFirstAsWarmAsSecond:report.ordinary[1]?.cached!=null ?
      round(last.control.usd-((report.ordinary[1].cached-(first.cached??0))*discount)):null,
  };
  const cap=round((pilot.size.last.tokens*.75+64*3.75+pilot.create.tokens*.875)/million+data.limit.ceiling);
  assert.ok(cap<=.20 && generated.length<=13);
  if(scenario.year===2026)assert.ok(plusWriteFullTTL<=cap);
  return {report,extraLife,spareStorage,spareFullStorage,spareWrite,attempts:generated.length,totalsAll,invoiceQuantities,sensitivity,
    withoutWrite,plusWrite,plusWriteFullTTL,...(scenario.year===2026 ? {maxSmall:cap}:{})};
}

if(process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  const [pilot,active]=process.argv.slice(2,4).map(path=>parse(readFileSync(path,'utf8')));
  const opts={partial:process.argv.includes('--checkpoint')};
  const actual=reconcile(pilot,active,opts);
  const next=reconcile(pilot,active,{...opts,scenario:scenarios['Core 2027']});
  console.log(JSON.stringify({estimatesOnly:true,rates2026:actual,rates2027:next},null,2));
}
