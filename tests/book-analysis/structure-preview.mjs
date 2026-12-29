// Default test is completely offline. The optional one-shot preview is
// restricted to a fixed synthetic book, no supplied inputs or wallet RPCs.
import {randomUUID} from 'node:crypto';
import {build} from 'esbuild';
import assert from 'node:assert/strict';
import {read,runStagingPreview} from '../chat-retrieval/staging-preview.mjs';
import {headings,source} from './structure-fixture.mjs';
const mode=process.argv[2]??'offline';
assert.ok(process.argv.length<=3&&['offline','--staging-once-usd-0.30'].includes(mode));
const id=randomUUID(),access=randomUUID(),headers={'X-Preview-Key':access,'X-Run':id};
const bundle=async(offline=false)=>(await build({entryPoints:['tests/book-analysis/structure-probe.mjs'],
  platform:'browser',target:'es2022',format:'esm',bundle:true,write:false,logLevel:'silent',
  define:{__END__:String(Date.now()+180000),__ACCESS__:JSON.stringify(access),__ID__:JSON.stringify(id),
    __DRY__:JSON.stringify(offline)}})).outputFiles[0].text;
const code=await bundle(true);
const offline=async scenario=>{
  const {default:probe}=await import('data:text/javascript;base64,'+Buffer.from(code).toString('base64')+'#'+randomUUID());
  const env={ENVIRONMENT:'staging',GEMINI_API_KEY:'dry-structure',GEMINI_EMBEDDING_API_KEY:'dry-index'};
  const req=body=>new Request('https://test.invalid/synthetic',{method:'POST',headers,body});
  const original=globalThis.fetch;
  let calls=0,paid=0,batches=0,serialized;
  const observed=[];
  try {
    globalThis.fetch=async(url,init)=>{
      calls++;
      assert.equal(init.redirect,'manual');
      assert.ok(!init.signal.aborted);
      assert.equal(init.headers['x-goog-api-key'],url.includes('embedding')?'dry-index':'dry-structure');
      const data=JSON.parse(init.body);
      if(url.endsWith(':countTokens')){
        if(data.contents)return Response.json({totalTokens:data.contents.length*220});
        const {model,...request}=data.generateContentRequest;
        assert.ok(request.contents[0].parts[0].text===source);
        assert.ok(url.endsWith(model+':countTokens'));
        serialized=JSON.stringify(request);
        return Response.json({totalTokens:scenario==='over'?40001:28000});
      }
      if(url.endsWith(':batchEmbedContents')){
        batches++;
        assert.equal(data.requests.length,96);
        return Response.json({usageMetadata:{promptTokenCount:96*220},
          embeddings:data.requests.map(()=>({values:[1,...Array(767).fill(0)]}))});
      }
      assert.ok(url.endsWith(':generateContent'));
      assert.ok(init.body===serialized);
      paid++;
      if(scenario==='redirect')return new Response(null,{status:307,headers:{Location:'https://test.invalid'}});
      if(scenario==='timeout')throw Error('dry-structure private data');
      const partial=scenario==='partial'&&paid===1;
      const chapters=headings.map((title,i)=>({id:i+1,title,sourceHeading:title}));
      const response={title:'Lantern Point',author:'Robin Lake',chapters};
      const stop=partial?'MAX_TOKENS':'STOP';
      const raw={modelVersion:'gemini-3.6-flash',candidates:[{finishReason:stop,content:{parts:[
        {text:scenario==='invalid'?'{':JSON.stringify(response)}]}}],
        usageMetadata:scenario==='unmetered'?null:{promptTokenCount:28000,candidatesTokenCount:partial?4096:3800}};
      return Response.json(raw);
    };
    assert.equal((await probe.fetch(req('untrusted'),env)).status,409);
    assert.equal((await probe.fetch(req(),{...env,ENVIRONMENT:'production'})).status,404);
    assert.equal((await probe.fetch(req(),{...env,GEMINI_API_KEY:'dry-index'})).status,409);
    assert.equal(calls,0);
    const rows=await read(await probe.fetch(req(),env),false,id);
    observed.push(...rows);
    const ok=['complete','partial'].includes(scenario);
    assert.equal(rows.at(-1).ok,ok);
    assert.equal((await probe.fetch(req(),env)).status,409);
    assert.doesNotMatch(JSON.stringify(rows),/dry-index|dry-structure|Lantern Point|Robin Lake|provider|upstream/);
    assert.ok(rows.at(-1).exposureNanoUSD<=300000000);
    assert.equal(paid,ok?2:scenario==='over'?0:1);
    assert.equal(batches,ok?1:0);
    if(ok){
      assert.equal(calls,9);
      assert.equal(rows.filter(r=>r.delivered&&r.exactOrder&&r.hits===82).length,scenario==='partial'?1:2);
      assert.equal(rows.at(-2).matches,true);
    }
    console.log('PASS synthetic book',scenario,'mock analysis',paid,'mock batch',batches);
  }catch(e){ console.error('Failed offline',scenario,observed.at(-1));throw e; }
  finally {globalThis.fetch=original;}
};
for(const mode of ['complete','partial','invalid','unmetered','redirect','timeout','over'])await offline(mode);
if(mode==='--staging-once-usd-0.30'){
  assert.ok(Date.now()<Date.UTC(2027,0,1));
  await runStagingPreview({bundle:()=>bundle(false),id,headers});
}
