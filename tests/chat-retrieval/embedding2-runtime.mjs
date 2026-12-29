// No network, keys or deployed code. Use the same Workers compatibility date as the app.
import {Miniflare,Response} from 'miniflare';
import {build} from 'esbuild';
import {fileURLToPath} from 'node:url';
import assert from 'node:assert/strict';
const code=(await build({
  entryPoints:[fileURLToPath(new URL('./embedding2-probe.mjs',import.meta.url))],
  platform:'browser',format:'esm',target:'es2022',bundle:true,write:false,
  define:{__ACCESS__:'"private"',__ID__:'"fixture"',__END__:String(Date.now()+240000)},
})).outputFiles[0].text;
const headers={'X-Preview-Key':'private','X-Run':'fixture'};
const address='https://example.invalid/synthetic';
async function exercise(script){
  let called=0;
  const local=new Miniflare({
    compatibilityDate:'2024-11-01',modules:true,script,
    bindings:{ENVIRONMENT:'staging',GEMINI_API_KEY:'fixture-a',GEMINI_EMBEDDING_API_KEY:'fixture-b'},
    outboundService:async req=>{
      called++;
      assert.ok(req.url.startsWith('https://generativelanguage.googleapis.com/v1beta/models/gemini-embedding-2:'));
      assert.equal(req.headers.get('x-goog-api-key'),'fixture-b');
      const input=await req.json();
      const texts=input.requests?.map(x=>x.content)||input.contents||[input.content];
      const records=texts.map(x=>{
        const t=x.parts[0].text;
        const i=/馆员/.test(t)?1:0;
        return {count:[179,902][i],embedding:{values:Array.from({length:768},(_,j)=>Number(i===j))}};
      });
      const tokens=records.reduce((a,b)=>a+b.count,0);
      const usageMetadata={promptTokenCount:tokens};
      return Response.json(input.requests?{embeddings:records.map(x=>x.embedding),usageMetadata}:
        input.contents?{totalTokens:tokens}:{embedding:records[0].embedding,usageMetadata});
    },
  });
  try{
    const response=await local.dispatchFetch(address,{method:'POST',headers,body:''});
    const events=(await response.text()).trim().split('\n').map(s=>JSON.parse(s));
    const last=events.at(-1);
    const repeat=await local.dispatchFetch(address,{method:'POST',headers});
    assert.equal(repeat.status,409);
    return {called,last};
  }finally{await local.dispose();}
}
const old=await exercise(code.replace('redirect: "manual"','redirect: "error"'));
assert.equal(old.called,0, 'Worker implementation of redirect options changed');
assert.equal(old.last.checkpoint,'prepare');
const current=await exercise(code);
assert.equal(current.called,5);
assert.equal(current.last.batchMatches,true);
assert.equal(current.last.preflightMatches,true);
assert.equal(current.last.recordedTokens,2162);
console.log(JSON.stringify({localWorker:true,oldDispatched:old.called,acceptedFixtureCalls:current.called,externalRequests:0,blockedReplay:true}));
