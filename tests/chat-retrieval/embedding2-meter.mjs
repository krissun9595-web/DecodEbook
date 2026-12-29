// No network by default. A separate explicit command runs the same fixed probe once.
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import assert from 'node:assert/strict';
import { read, runStagingPreview } from './staging-preview.mjs';

const mode=process.argv[2]??'offline';
if(process.argv.length>3 || !['offline','--staging-once-usd-0.01','--check-staging-transport'].includes(mode))throw Error('Invalid mode');
const id=randomUUID(), access=randomUUID();
const headers={'X-Preview-Key':access,'X-Run':id};
const bundle=async ()=>(await build({
  entryPoints:[fileURLToPath(new URL('./embedding2-probe.mjs',import.meta.url))],
  platform:'browser',format:'esm',target:'es2022',bundle:true,write:false,logLevel:'silent',
  define:{__ACCESS__:JSON.stringify(access),__ID__:JSON.stringify(id),__END__:String(Date.now()+180_000)},
})).outputFiles[0].text;

async function dry(scenario) {
  const {default:worker}=await import('data:text/javascript;base64,'+Buffer.from(await bundle()).toString('base64')+'#'+randomUUID());
  const env={ENVIRONMENT:'staging',GEMINI_API_KEY:'fixture-chat',GEMINI_EMBEDDING_API_KEY:'fixture-index'};
  const req=(method='POST',body)=>new Request('https://offline.invalid/synthetic',{method,headers,body});
  const original=globalThis.fetch;
  const seen=[];
  let single=0;
  globalThis.fetch=async (opt)=>{
    const path=opt.url;
    assert.ok(path.startsWith('https://generativelanguage.googleapis.com/v1beta/models/gemini-embedding-2:'));
    assert.equal(opt.headers.get('x-goog-api-key'),'fixture-index');
    assert.equal(opt.redirect,'manual');
    const request=await opt.json(), method=path.split(':').pop();
    seen.push(method);
    if(method==='countTokens'){
      if(scenario==='unsupported count')return Response.json({},{status:404});
      return Response.json({totalTokens:seen.length*150});
    }
    if(scenario==='denied')return Response.json({message:'DO-NOT-LOG-THIS'},{status:429});
    if(scenario==='timeout')throw Error('DO-NOT-LOG-THIS');
    const vec=i=>({values:Array.from({length:768},(_,j)=>Number(i===j))});
    const usage=n=>({promptTokenCount:n,promptTokenDetails:[{modality:'TEXT',tokenCount:n}]});
    for(const item of (request.requests||[request])){
      assert.equal(item.model,'models/gemini-embedding-2');
      assert.equal(item.outputDimensionality,768);
      assert.equal(item.taskType,undefined);
      assert.match(item.content.parts[0].text,/^title: none \| text: /);
    }
    if(method==='embedContent'){
      const embedding=vec(single++);
      return Response.json({embedding,usageMetadata:scenario==='missing single'?undefined:usage(single*150)});
    }
    assert.equal(method,'batchEmbedContents');
    assert.equal(request.requests.length,2);
    const embeddings=scenario==='reordered'?[vec(1),vec(0)]:[vec(0),vec(1)];
    if(scenario==='incomplete')embeddings.pop();
    if(scenario==='conflict')embeddings[0].usageMetadata=usage(222);
    return Response.json({embeddings,usageMetadata:scenario==='missing batch'?undefined:
      scenario==='per row'?[usage(150),usage(300)]:scenario==='mismatch'?usage(449):usage(450)});
  };
  try{
    assert.equal((await worker.fetch(req(),{...env,ENVIRONMENT:'production'})).status,404);
    assert.equal((await worker.fetch(new Request('https://offline.invalid/synthetic'),env)).status,404);
    assert.equal((await worker.fetch(req('POST','external text'),env)).status,409);
    assert.equal((await worker.fetch(req(),{...env,GEMINI_API_KEY:env.GEMINI_EMBEDDING_API_KEY})).status,409);
    assert.equal((await (await worker.fetch(req('GET'),env)).json()).ready,true);
    assert.equal(seen.length,0);
    const empty=req('POST',new Uint8Array());
    assert.ok(empty.body);
    const events=await read(await worker.fetch(empty,env),false,id);
    assert.equal((await worker.fetch(req(),env)).status,409);
    const last=events.at(-1);
    assert.doesNotMatch(JSON.stringify(events),/fixture-index|fixture-chat|DO-NOT-LOG|gallery|馆员|values/);
    assert.ok(last.ceilingNanoUSD<=10_000_000);
    assert.equal(last.requestCount,seen.length);
    if(['timeout','denied','incomplete'].includes(scenario)){
      assert.equal(last.stopped,true);
      assert.equal(seen.length,scenario==='incomplete'?5:3);
    }else{
      assert.equal(last.ok,scenario!=='reordered');
      assert.equal(seen.length,5);
      assert.equal(last.preflightMatches,!['unsupported count','missing single'].includes(scenario));
      const matched=!['mismatch','missing single','missing batch','conflict'].includes(scenario);
      assert.equal(last.batchMatches,matched);
      assert.equal(last.recordedTokens,matched?900:null);
      assert.equal(last.invoiceVerified,false);
    }
  }finally{globalThis.fetch=original;}
}

const scenarios=['match','missing batch','per row','missing single','unsupported count','conflict','mismatch',
  'reordered','denied','timeout','incomplete'];
for(const scenario of scenarios) await dry(scenario);
console.log(JSON.stringify({offline:true,checks:scenarios.length,externalRequests:0}));
if(mode==='--staging-once-usd-0.01') await runStagingPreview({bundle,id,headers});
if(mode==='--check-staging-transport'){
  // An independent echo handler. No outbound fetch, imports, keys or probe in this bundle.
  const diagnostic=async()=>`export default {
    async fetch(req,env) {
      if(env.ENVIRONMENT!=='staging'||req.headers.get('X-Preview-Key')!==${JSON.stringify(access)}||
         req.headers.get('X-Run')!==${JSON.stringify(id)}||Date.now()>=${Date.now()+100_000})return new Response(null,{status:404});
      const id=${JSON.stringify(id)};
      if(req.method==='GET')return Response.json({id,ready:true});
      const stream=req.body!==null;
      const bytes=(await req.arrayBuffer()).byteLength;
      return new Response(JSON.stringify({id,ok:true,stream,bytes,legacyRejects:stream,providerRequests:0})+'\\n',
        {headers:{'Content-Type':'application/x-ndjson','Cache-Control':'no-store'}});
    }
  };`;
  await runStagingPreview({bundle:diagnostic,id,headers});
}
