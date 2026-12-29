import {questions} from './quality-fixture.mjs';
import assert from 'node:assert/strict';

// Validate completeness and distinguish retrieval, selected context and
// generation. Unanswerable prompts are excluded from evidence recall.
export function scoreQuality(events){
  const record=stage=>{
    const rows=events.filter(v=>v.stage===stage);
    assert.equal(rows.length,1,stage);
    return rows[0];
  };
  const final=record('complete');
  assert.ok(final.ok&&final.micro<=120000);
  assert.equal(final.old,39);assert.equal(final.candidate,39);
  const summary={};
  for(const model of ['old','candidate']){
    const index=record(model+'-index');
    const rows=questions.map(q=>record(model+'-'+q.id));
    const positive=rows.filter((r,i)=>questions[i].evidence.length>0);
    const failedBy=key=>positive.filter(r=>r[key]!==true).map(r=>r.stage);
    const generated=rows.filter(r=>!r.skipped);
    summary[model]={
      inputCases:rows.length,withEvidence:positive.length,hit3:positive.length-failedBy('hit3').length,
      hit8:positive.length-failedBy('hit8').length,selected:positive.length-failedBy('evidence').length,
      misses:{top3:failedBy('hit3'),top8:failedBy('hit8'),selected:failedBy('evidence')},
      generated:generated.length,answerChecks:generated.filter(r=>r.correct).length,
      failedAnswerChecks:generated.filter(r=>r.correct!==true).map(r=>r.stage),
      abstention:rows.find(r=>r.stage.endsWith('-missing'))?.correct??null,
      indexMs:index.indexMs,firstMs:rows[0].firstMs??null,
    };
  }
  const vectorTokens=record('candidate-index').tokens;
  const queries=questions.map(q=>record('candidate-'+q.id));
  assert.equal(vectorTokens,final.observedIndex);
  assert.equal(queries.reduce((a,r)=>a+r.queryTokens,0),final.observedQuery);
  assert.equal(summary.candidate.generated+summary.old.generated,final.answers);
  return {...summary,vectorTokens,queryTokens:final.observedQuery};
}
