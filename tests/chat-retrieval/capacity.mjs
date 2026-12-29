// Offline only. Use the real chunking and serialization rules with synthetic documents.
// Dollar figures are sensitivity cases, never receipts or a change to the credit tariff.
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { text } from './fixture.mjs';

const {outputFiles:[bundle]} = await build({
  stdin:{contents:'export * from "./utils/chatPassages"; export * from "./utils/chatEmbeddingLimits";',
    resolveDir:process.cwd()}, bundle:true, platform:'node', format:'esm', write:false,
});
const {splitBook,documentBatch,searchQuery,MAX_EMBEDDING_BYTES,MAX_EMBEDDING_TEXTS,
  MAX_EMBEDDING_CHARS,EMBEDDING_DIMENSIONS} = await import('data:text/javascript;base64,'+Buffer.from(bundle.contents).toString('base64'));
const inputLimit = 2048, usdPerMillion = 0.15;
const usd = tokens => +(tokens * usdPerMillion / 1e6).toFixed(8);
const maxSource = 2_000_000;
function measure(label,book,charsPerToken) {
  const passages = splitBook(book.slice(0,maxSource));
  let i=0,requests=0,chars=0,largestBytes=0;
  const inputs = [];
  while(i<passages.length) {
    const texts=documentBatch(passages,i);
    const bytes=Buffer.byteLength(JSON.stringify({texts,task:'document'}));
    const units=texts.reduce((n,s)=>n+s.length,0);
    assert.ok(bytes<=MAX_EMBEDDING_BYTES && units<=MAX_EMBEDDING_CHARS);
    assert.ok(texts.length>0 && texts.length<=MAX_EMBEDDING_TEXTS);
    assert.deepEqual(texts,passages.slice(i,i+texts.length).map(p=>p.text));
    largestBytes=Math.max(largestBytes,bytes);
    requests++;
    chars+=units;
    i+=texts.length;
    inputs.push(...texts);
  }
  assert.equal(passages.at(-1).end,book.slice(0,maxSource).replace(/\r/g,'').trim().length);
  assert.equal(searchQuery('A'.repeat(2000)).length,1200);
  const estimate=inputs.reduce((n,s)=>n+Math.ceil(s.length/charsPerToken),0);
  return {label,sourceUnits:Math.min(book.length,maxSource),inputs:i,submittedUnits:chars,
    coldDocumentRequests:requests,maxRequestBytes:largestBytes,vectorNumbers:i*EMBEDDING_DIMENSIONS,
    scenarioUnitsPerToken:charsPerToken,scenarioDocumentUsd:usd(estimate),
    documentUsdAtLimit:usd(i*inputLimit)};
}
const repeatToLimit = s=>s.repeat(Math.ceil(maxSource/s.length)+1);
const samples=[
  measure('synthetic-control',text,4),
  measure('browser-long',text.repeat(25),4),
  measure('mixed-limit',repeatToLimit(text),4),
  measure('cjk-limit',repeatToLimit('到达山顶以后，向导建议先查看地图。过了小桥再沿河道向东走。'),1),
];
assert.deepEqual(samples.slice(0,2).map(s=>[s.sourceUnits,s.inputs,s.coldDocumentRequests]),
  [[29387,30,1],[734675,749,8]]);
console.log(JSON.stringify({offline:true,unit:'UTF-16 code units',usdPerMillion,inputLimit,
  queryUsdAtLimit:usd(inputLimit),samples},null,2));
