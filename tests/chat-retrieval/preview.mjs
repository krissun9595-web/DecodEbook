// With no flags, all requests target an in-memory stub. The optional live trial has one
// fixed synthetic source, a short lifetime, aggregate-only output and no deploy or DB.
import { randomUUID } from 'node:crypto';
import {join, dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {read,runStagingPreview} from './staging-preview.mjs';
import { build } from 'esbuild';
import assert from 'node:assert/strict';
import { cases } from './fixture.mjs';

const root=dirname(fileURLToPath(import.meta.url));
const id=randomUUID(), access=randomUUID();
const headers={'X-Preview-Key':access,'X-Run':id};
async function bundle() {
  const result=await build({
    entryPoints:[join(root,'worker.mjs')],format:'esm',platform:'browser',target:'es2022',
    write:false,bundle:true,logLevel:'silent',inject:[join(root,'provider.mjs')],
    define:{__ACCESS__:JSON.stringify(access),__ID__:JSON.stringify(id),__END__:String(Date.now()+180000),__ENABLED__:'true'},
  });
  return result.outputFiles[0].text;
}
async function dryRun(limit=false) {
  const {default:worker}=await import('data:text/javascript;base64,'+Buffer.from(await bundle()).toString('base64')+'#'+randomUUID());
  const env={ENVIRONMENT:'staging',GEMINI_API_KEY:'mockChat',GEMINI_EMBEDDING_API_KEY:'mockIndex'};
  const make=(method='POST')=>new Request('https://offline.invalid/synthetic',{method,headers});
  const old=globalThis.fetch;
  let sent=0, embedded=0;
  const answers=['QX7291','The cork path was quiet. It kept the nesting herons calm.','17, 43, 26','NOT STATED','青瓷茶罐，旧钟楼第三层。','海水毁了电池，需要手摇。'];
  globalThis.fetch=async (path,opt)=>{
    const body=JSON.parse(opt.body);
    if(path.endsWith(':batchEmbedContents')) {
      const batch=body.requests;
      const queries=batch[0].taskType==='RETRIEVAL_QUERY';
      const index=queries?cases.findIndex(q=>q.question===batch[0].content.parts[0].text):-1;
      embedded+=batch.length;
      return Response.json({embeddings:batch.map(p=>{
        const v=Array(768).fill(0);
        v[100]=0.01;
        if(queries)v[index]=1;
        else for(const [i,item] of cases.entries())
          if(item.evidence.some(piece=>p.content.parts[0].text.includes(piece)))v[i]=1;
        return {values:v};
      })});
    }
    if(path.endsWith(':countTokens'))return Response.json({totalTokens:body.generateContentRequest.contents.length===2?9321:1520});
    assert.ok(path.endsWith(':generateContent'));
    const i=cases.findIndex(q=>q.question===body.contents.at(-1).parts[0].text);
    sent++;
    return Response.json({modelVersion:'gemini-3.6-flash',usageMetadata:{promptTokenCount:1520,candidatesTokenCount:limit?2048:18},
      candidates:[{content:{parts:[{text:answers[i]}]},finishReason:'STOP'}]});
  };
  try {
    assert.equal(worker.fetch(make('GET'),{...env,ENVIRONMENT:'production'}).status,404);
    assert.equal(worker.fetch(new Request('https://offline.invalid/synthetic'),env).status,404);
    assert.equal(worker.fetch(make(),{...env,GEMINI_API_KEY:env.GEMINI_EMBEDDING_API_KEY}).status,409);
    const events=await read(worker.fetch(make(),env),false,id), last=events.at(-1);
    assert.equal(worker.fetch(make(),env).status,409);
    assert.equal(last.embeddings,embedded);
    assert.equal(last.generations,sent);
    assert.ok(last.micro<50000);
    if(limit) {
      assert.ok(last.stopped && sent>0 && sent<6,JSON.stringify(last));
    } else {
      assert.equal(last.ok,true,JSON.stringify(events));
      assert.equal(sent,6);
    }
    console.log(JSON.stringify({fixture:true,limit,passages:events[0].passages,sent,embedded,stop:last.stopped===true,
      singleRun:true,samePrompt:last.samePrompt,withinBudget:last.micro<=46000}));
  } finally {globalThis.fetch=old;}
}
await dryRun();
await dryRun(true);
if(process.argv.length===3 && process.argv[2]==='--staging-once-usd-0.05') await runStagingPreview({bundle,id,headers});
else if(process.argv.length!==2) throw Error('invalid arguments');
