import assert from 'node:assert/strict';
import test from 'node:test';
import {breakEven, confirmDiscount, dollarsPerCredit, estimate, proposedQuote, receipts, responseCost, scenarios,
  simulate, TTL} from '../scripts/chat-cache-costs.mjs';

const core=scenarios['Core 2026'], future=scenarios['Core 2027'], ultra=scenarios.Ultra;
const near=(a,b)=>assert.ok(Math.abs(a-b)<1e-8, a+' != '+b);
const once=[{at:0}], five=Array.from({length:5},(_,i)=>({at:i*120}));

test('current product ceilings and settlement reproduce the two reference receipts',()=>{
  for(const [s,max,charged,cold,thoughtsUnknown] of [
    [core,92,87,0.144831,true],[future,92,87,0.289662,true],[ultra,147,118,0.403494,false],
  ]){
    const r=receipts[s.mode];
    assert.equal(r.cached,null);
    const cost=responseCost(s,r,0);
    assert.equal(cost.maximum,max);
    assert.equal(cost.credits,charged);
    assert.equal(cost.unknownThoughts,thoughtsUnknown);
    near(cost.usd,cold);
  }
});

test('implicit reads reduce settlement without changing the current limit',()=>{
  for (const [s,max,partial,charged,bound] of [[core,92,47,10,14],[ultra,147,64,14,43]]) {
    const r=receipts[s.mode];
    assert.equal(responseCost(s,r,100000).credits,partial);
    const read=responseCost(s,r,192000);
    assert.equal(read.maximum,max);
    assert.equal(read.credits,charged);
    assert.equal(estimate(s,r.input,192000),bound);
  }
});

test('storage lasts 15 minutes once per allocation even if there are no reads',()=>{
  for(const [s,storage,write] of [[core,0.024,0.144],[future,0.048,0.288],[ultra,0.216,0.384]]) {
    assert.equal(simulate(s,[]).total,0);
    const unused=simulate(s,[],{createAt:0,extraWrite:1});
    near(unused.total,storage+write);
    assert.equal(unused.credits,0);
    const all=simulate(s,five,{createAt:0,extraWrite:1});
    assert.equal(all.reads,5);
    near(all.total,5*responseCost(s,receipts[s.mode],192000).usd+storage+write);
  }
});

test('one cold call, one late read, expiry without automatic renewal or implicit hit',()=>{
  const c=simulate(ultra,[{at:0},{at:5},{at:5+TTL-1},{at:5+TTL}],{createAt:5});
  assert.equal(c.reads,2);
  assert.equal(c.credits,118*2+14*2);
  near(c.total,0.216+0.403494*2+0.057894*2);
  const later=simulate(ultra,[{at:TTL,implicit:192000}],{createAt:0});
  assert.equal(later.reads,0);
  assert.equal(later.credits,14);
});

test('implicit and explicit discounts never stack, and a version mismatch cannot read the prefix',()=>{
  const hit=simulate(core,[{at:0,implicit:192933}],{createAt:0});
  assert.equal(hit.credits,10);
  near(hit.total,0.039231);
  const miss=simulate(core,[{at:0,matches:false}],{createAt:0});
  assert.equal(miss.reads,0);
  assert.equal(miss.credits,87);
  near(miss.total,0.168831);
});

test('Ultra tier is determined by full input, including cached tokens, while thoughts affect costs only',()=>{
  for(const [input,usd] of [[200000,0.068296],[200001,0.129648]]){
    const r={...receipts.Ultra,input};
    const cost=responseCost(ultra,r,192000);
    near(cost.usd,usd);
    const without=responseCost(ultra,{...r,thoughts:0},192000);
    assert.ok(cost.usd>without.usd);
    assert.equal(cost.credits,without.credits);
    assert.equal(cost.credits,17);
    assert.equal(cost.maximum,150);
  }
});

test('impossible totals or negative measurements cannot lower a limit',()=>{
  for(const n of [1.1,-1,300000,NaN,Infinity]) {
    assert.throws(()=>estimate(core,192933,n),RangeError);
    assert.throws(()=>responseCost(ultra,receipts.Ultra,n),RangeError);
  }
  assert.throws(()=>simulate(core,once,{createAt:0,prefix:200000}),RangeError);
  assert.throws(()=>simulate(core,[{at:2},{at:1}]),RangeError);
  assert.throws(()=>simulate(core,once,{extraWrite:-1}),RangeError);
});

test('break-even uses catalog amounts and treats a negative contribution as unrecoverable',()=>{
  assert.equal(dollarsPerCredit.pro,0.005998);
  near(dollarsPerCredit['pro-L'],0.0044995);
  const value=dollarsPerCredit.pro;
  assert.equal(breakEven(0.216,responseCost(ultra,receipts.Ultra,192000),value),9);
  assert.equal(breakEven(0.216,responseCost(ultra,{...receipts.Ultra,input:200001},192000),value),null);
  assert.equal(breakEven(0.048,responseCost(future,receipts.Core,192000),value),2);
});

const context={key:'owner/book/revision/model/instruction',request:'request and pricing binding',validUntil:140};
const proof={key:context.key,model:ultra.model,id:'instance',cacheOnly:true,ready:true,tokens:192000,expires:900};
const input=receipts.Ultra.input;
test('hypothetical discount needs a verified cache for the full validity window',()=>{
  for(const invalid of [null,{},...[
    {cacheOnly:false},{ready:false},{id:''},{key:'other account'},{model:core.model},
    {expires:140},{tokens:null},{tokens:0},{tokens:input+1},
  ].map(x=>({...proof,...x}))]) {
    assert.deepEqual(proposedQuote(ultra,input,context,invalid),{maximum:147,binding:null});
  }
  const valid=proposedQuote(ultra,input,context,proof);
  assert.equal(valid.maximum,43);
  assert.equal(confirmDiscount(valid,ultra,input,context,proof,139),'cache-only');
});

test('confirmation rechecks the exact input, model, instance, validity and price even when rounding hides changes',()=>{
  const offer=proposedQuote(ultra,input,context,proof);
  const confirm=(c,p,i=input,now=139,s=ultra)=>confirmDiscount(offer,s,i,c,p,now);
  for(const change of [{ready:false},{id:'replacement'},{tokens:191999},{expires:800},{cacheOnly:false}])
    assert.equal(confirm(context,{...proof,...change}),'requote');
  assert.equal(confirm(context,null),'requote');
  assert.equal(confirm({...context,request:'new question'},proof),'requote');
  assert.equal(confirm({...context,key:'other owner'},proof),'requote');
  assert.equal(confirm(context,proof,input+1),'requote');
  assert.equal(confirm(context,proof,input,140),'requote');
  assert.equal(confirm({...context,validUntil:200},proof,input,150),'requote');
  assert.equal(confirm(context,proof,input,139,core),'requote');
});
