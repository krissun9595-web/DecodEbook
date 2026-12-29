// Two cumulative operator snapshots, both confirmed as CAD. Offline and read-only.
// Match by SKU, never by presentation order. Use integer millionths until formatting.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

const read=file=>JSON.parse(readFileSync(new URL('../docs/qa/'+file+'.json',import.meta.url),'utf8'));
const report=name=>read('book-cost-and-production-2026-12-26/'+name);
const first=report('initial-sku-report');
const latest=report('updated-sku-report');
const run=read('book-analysis-restore-2026-12-26/staging-release');
const q=run.stagingShortBookAudit.row;
const a=run.stagingLongBookAudit.row;
const keys={flashIn:'2F9F-F0E4-699C',flashOut:'90DC-1471-C3D3',vector:'13B8-087F-4762',
  proIn:'FB70-0CFB-9533',proOut:'530B-F4DF-9814'};

function micros(s){
  assert.match(s,/^\d+\.\d{6}$/);
  const n=Number(s.replace('.',''));
  assert(Number.isSafeInteger(n));
  return n;
}
const cad=n=>(n/1e6).toFixed(6);

function snapshot(data){
  assert.equal(data.serviceId,latest.serviceId);
  assert.equal(data.requestedPacificDate,'2026-12-26');
  assert.deepEqual([data.reportedTax,data.reportedDiscounts],[0,0]);
  assert.deepEqual(data.rows.map(r=>r.skuId).sort(),Object.values(keys).sort());
  const rows=new Map(data.rows.map(row=>[row.skuId,row]));
  const counts={};
  const costs={};
  for (const [k,id] of Object.entries(keys)) {
    const r=rows.get(id);
    assert.equal(r.usageUnit,'count');
    assert.equal(r.description,first.rows.find(s=>s.skuId===id).description);
    assert(Number.isSafeInteger(r.usageAmount)&&r.usageAmount>=0);
    counts[k]=r.usageAmount;
    costs[k]=micros(r.unroundedSubtotal);
  }
  const total=Object.values(costs).reduce((n,x)=>n+x,0);
  assert.equal(total,micros(data.reportedUnroundedSubtotal));
  assert.equal((total/1e6).toFixed(2),data.reportedDisplayedSubtotal);
  return {counts,costs,total};
}

assert.equal(latest.currencyCode,'CAD');
const prev=snapshot(first);
const curr=snapshot(latest);
const comparison={};
for(const k of Object.keys(keys)){
  comparison[k]={before:prev.counts[k],updated:curr.counts[k],delta:curr.counts[k]-prev.counts[k],
    deltaCAD:cad(curr.costs[k]-prev.costs[k])};
}
for(const k of ['proIn','proOut']){
  assert.equal(comparison[k].delta,0);
  assert.equal(comparison[k].deltaCAD,'0.000000');
}
function check(sample,period){
  const chat=sample.same_title_chats_since_upload;
  assert.deepEqual([sample.full_upload_ok,chat.count,chat.mode,chat.issues],[true,1,'Core',0]);
  assert.equal(comparison.flashIn[period],sample.analysis_input+chat.input);
  assert.equal(comparison.flashOut[period],sample.analysis_output+chat.output);
  return comparison.vector[period]-sample.index_tokens;
}
const vectorResiduals=[check(q,'before'),check(a,'delta')];
const residual=curr.counts.vector-q.index_tokens-a.index_tokens;
assert.equal(residual,vectorResiduals[0]+vectorResiduals[1]);
const flash=curr.costs.flashIn+curr.costs.flashOut;
const combined=flash+curr.costs.vector;
const pro=curr.costs.proIn+curr.costs.proOut;
assert.equal(pro+combined,curr.total);
// The translation window is wider than the two known book tests. Keep their
// wallet movements separate, and treat missing usage dimensions as unknown.
const {history:h,totals:t}=report('translation-audit');
const six=t.six_translations, other=t.other_log, lines=q.same_title_translations_since_upload;
assert.deepEqual([h.result,t.result],['matched_history','compared']);
assert.deepEqual([h.matching_lines,h.translation_credits,lines.issues],[lines.count,lines.credits,0]);
assert.equal(lines.first_six_beijing.reduce((sum,[,fee])=>sum+fee,0),h.translation_credits);
assert.equal(six.calls_per_line.length,lines.count);
assert.equal(six.calls_per_line.reduce((sum,n)=>sum+n,0),h.translation_calls);
assert.equal(six.pro_3_1,h.translation_calls);
assert.deepEqual([six.no_cache_credits,six.different_from_no_cache,six.adjustments],[h.translation_credits,0,0]);
assert.equal(h.matches_report_input,h.translation_input===curr.counts.proIn);
assert.deepEqual([h.other_staging_pro_text_rows,other.action,other.same_account,
  other.same_book_title,other.before_first_report],[1,'translate',true,false,true]);
assert.deepEqual([other.thought,other.cached,other.tools],[null,null,null]);
assert.equal(h.translation_input+other.input,t.pro_input);
assert.equal(h.candidate_output+other.candidate,t.candidate_output);
assert.equal(curr.counts.proIn-t.pro_input,t.input_gap);
assert.equal(curr.counts.proOut-t.candidate_output,t.unassigned_output);
assert.equal(t.input_gap,0);
assert(t.unassigned_output>0&&t.unassigned_output<curr.counts.proOut);
// Illustrate materiality with the SKU's average unit rate. Not a measured
// thought count, a separate charge or a per-request attribution.
const outputGapMicros=Math.round(curr.costs.proOut*t.unassigned_output/curr.counts.proOut);
const result={
  scope:'Two pasted project totals, treated as the same Pacific 2026-12-26 filter. No per-request invoice matching.',
  currency:latest.currencyCode,comparison,
  totalsCAD:{previous:cad(prev.total),updated:cad(curr.total),increase:cad(curr.total-prev.total),
    flash:cad(flash),embedding:cad(curr.costs.vector),flashPlusEmbedding:cad(combined),pro:cad(pro)},
  proSharePercent:Number((100*pro/curr.total).toFixed(2)),
  documentTokens:q.index_tokens+a.index_tokens,embeddingResiduals:vectorResiduals,
  totalEmbeddingResidual:residual,perQueryAttributionConfirmed:false,proTranslationAttributionConfirmed:false,
  bookAndChatCredits:q.charged+a.charged+q.same_title_chats_since_upload.credits+a.same_title_chats_since_upload.credits,
  separateTranslationCredits:lines.credits,
  proTextWindow:{
    translationLogs:h.translation_calls+h.other_staging_pro_text_rows,
    credits:h.translation_credits+other.credits,
    input:t.pro_input,inputGap:t.input_gap,candidateOutput:t.candidate_output,
    unassignedOutput:t.unassigned_output,
    unassignedOutputPercent:Number((100*t.unassigned_output/curr.counts.proOut).toFixed(2)),
    estimatedUnassignedAtAverageOutputRateCAD:cad(outputGapMicros),
    measuredThoughtTokens:null
  }
};
console.log(JSON.stringify(result,null,2));
