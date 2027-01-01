// No network by default. The optional comparison can only use a fixed synthetic
// book and questions through a single short-lived Staging preview.
import {randomUUID} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {build} from 'esbuild';
import assert from 'node:assert/strict';
import {read,runStagingPreview} from './staging-preview.mjs';
import {questions} from './quality-fixture.mjs';
import {scoreQuality} from './quality-review.mjs';
const mode=process.argv[2]??'offline';
if(process.argv.length>3 || !['offline','--staging-once-usd-0.12'].includes(mode))throw Error('Invalid mode');
const id=randomUUID(),access=randomUUID(),headers={'X-Preview-Key':access,'X-Run':id};
const bundle=async ()=>(await build({
  entryPoints:[fileURLToPath(new URL('./quality-worker.mjs',import.meta.url))],
  inject:[fileURLToPath(new URL('./quality-provider.mjs',import.meta.url))],
  platform:'browser',target:'es2022',format:'esm',bundle:true,write:false,logLevel:'silent',
  define:{__ENABLED__:'true',__ACCESS__:JSON.stringify(access),__ID__:JSON.stringify(id),__END__:String(Date.now()+180000)},
})).outputFiles[0].text;
const answers=['QX7291','The quiet cork path kept the nesting birds calm.','17, 43, 26',
  'NOT STATED','青瓷茶罐，旧钟楼第三层。','海水毁了电池，需要手摇。','Seawater damaged the batteries so they used a hand crank.',
  '17, 43, 26','青瓷茶罐，旧钟楼第三层。'];
async function dry(scenario){
  const {default:worker}=await import('data:text/javascript;base64,'+Buffer.from(await bundle()).toString('base64')+'#'+randomUUID());
  const env={ENVIRONMENT:'staging',GEMINI_API_KEY:'chat-secret',GEMINI_EMBEDDING_API_KEY:'index-secret'};
  const req=(method='POST',body='')=>new Request('https://offline.invalid/synthetic',{method,headers,body});
  const original=globalThis.fetch;
  let answered=0,vectorCalls=0;
  const queryIndex={candidate:0,old:0};
  globalThis.fetch=async(path,opt)=>{
    assert.equal(opt.redirect,'manual');
    const body=JSON.parse(opt.body);
    if(path.endsWith(':batchEmbedContents')){
      vectorCalls++;
      assert.equal(new Headers(opt.headers).get('x-goog-api-key'),'index-secret');
      const current=path.includes('embedding-2:');
      const rows=body.requests;
      const embeddings=rows.map(p=>{
        const v=Array(768).fill(0);
        v[100]=.01;
        const text=p.content.parts[0].text;
        if(current)assert.match(text,rows.length===1?/^task: question answering \| query:/ : /^title: none \| text:/);
        else assert.equal(p.taskType,rows.length===1?'RETRIEVAL_QUERY':'RETRIEVAL_DOCUMENT');
        if(rows.length===1){
          const i=queryIndex[current?'candidate':'old']++;
          if(questions[i].prior)assert.ok(text.includes(questions[i].prior));
          v[i]=1;
        }else{
          // Labelled mock embeddings check control flow only. They cannot
          // measure model quality and are excluded from the comparison.
          for(const [i,q] of questions.entries())if(q.evidence.some(piece=>text.includes(piece)))v[i]=1;
        }
        return {values:v};
      });
      return Response.json({embeddings,usageMetadata:current && scenario!=='missing'?{promptTokenCount:100*rows.length}:undefined});
    }
    assert.equal(new Headers(opt.headers).get('x-goog-api-key'),'chat-secret');
    if(path.endsWith(':countTokens'))return Response.json({totalTokens:1520});
    assert.ok(path.endsWith(':generateContent'));
    const index=questions.findIndex(q=>q.question===body.contents.at(-1).parts[0].text);
    assert.ok(index>=0 && (!questions[index].prior||body.contents.length===5));
    answered++;
    return Response.json({modelVersion:'gemini-3.6-flash',usageMetadata:{promptTokenCount:1520,
      candidatesTokenCount:scenario==='limit'?2048:19},candidates:[{content:{parts:[{text:answers[index]}]},finishReason:'STOP'}]});
  };
  try{
    assert.equal((await worker.fetch(req(),{...env,ENVIRONMENT:'production'})).status,404);
    assert.equal((await worker.fetch(req(),{...env,GEMINI_API_KEY:env.GEMINI_EMBEDDING_API_KEY})).status,409);
    assert.equal((await worker.fetch(req('POST','arbitrary'),env)).status,409);
    const events=await read(await worker.fetch(req(),env),false,id);
    assert.equal((await worker.fetch(req(),env)).status,409);
    const last=events.at(-1);
    assert.doesNotMatch(JSON.stringify(events),/secret|QX7291|钟楼|values/);
    assert.equal(last.answers,answered);
    assert.ok(last.micro<=120000);
    if(scenario==='ok'){
      assert.ok(last.ok,JSON.stringify(last));
      assert.equal(answered,10);
      assert.equal(vectorCalls,20);
      assert.equal(events.filter(row=>row.hit3===true).length,16);
      assert.equal(events.filter(row=>row.hit8===true).length,16);
      assert.equal(events.filter(row=>row.correct===true).length,10);
      const comparison=scoreQuality(events);
      assert.equal(comparison.candidate.hit3,8);
      assert.equal(comparison.candidate.selected,8);
      assert.equal(comparison.old.generated,1);
    }else if(scenario==='limit')assert.ok(last.stopped&&answered>0&&answered<10);
    else assert.ok(last.stopped&&last.reason==='usage'&&answered===1);
    console.log(JSON.stringify({offline:true,scenario,answered,vectorCalls,stop:last.stopped===true,externalRequests:0}));
  }finally{globalThis.fetch=original;}
}
// Replay the offline fixtures inside their original preview period. Keep the
// real, time-limited staging endpoint expired, including on future test runs.
const now=Date.now;
try {
  Date.now=()=>Date.UTC(2026,11,24,12);
  for(const scenario of ['ok','limit','missing'])await dry(scenario);
} finally { Date.now=now; }
if(mode==='--staging-once-usd-0.12'){
  assert.ok(Date.now()<Date.UTC(2027,0,1)-600000,'Staging preview expired');
  await runStagingPreview({bundle,id,headers});
}
