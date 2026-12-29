import {build} from 'esbuild';
import {randomUUID} from 'node:crypto';
import assert from 'node:assert/strict';
import {read,runStagingPreview} from '../chat-retrieval/staging-preview.mjs';
const mode=process.argv[2]??'offline';
assert.ok(['offline','--count-only-staging'].includes(mode)&&process.argv.length<=3);
const id=randomUUID(),access=randomUUID(),headers={'X-Preview-Key':access,'X-Run':id};
const bundle=async()=>(await build({entryPoints:['tests/book-analysis/count-probe.mjs'],bundle:true,write:false,format:'esm',
  platform:'browser',target:'es2022',define:{__ID__:JSON.stringify(id),__ACCESS__:JSON.stringify(access),__END__:String(Date.now()+180000)}
})).outputFiles[0].text;
const script=await bundle();
assert.doesNotMatch(script,/batchEmbedContents|generateContent|:embedContent|supabase|user_books/);
const {default:probe}=await import('data:text/javascript;base64,'+Buffer.from(script).toString('base64'));
const env={ENVIRONMENT:'staging',GEMINI_API_KEY:'fixture-A',GEMINI_EMBEDDING_API_KEY:'fixture-B'};
const req=body=>new Request('https://test.invalid/synthetic',{method:'POST',headers,body});
const original=globalThis.fetch;
let n=0;
try{
  globalThis.fetch=async (url,init)=>{
    assert.equal(url,'https://generativelanguage.googleapis.com/v1beta/models/gemini-embedding-2:countTokens');
    assert.equal(init.headers['x-goog-api-key'],'fixture-B');
    assert.equal(init.redirect,'manual');
    const {contents}=JSON.parse(init.body);
    assert.ok(contents.flatMap(v=>v.parts).every(p=>p.text.startsWith('title: none | text: ')));
    n++;return Response.json({totalTokens:234});
  };
  assert.equal((await probe.fetch(req('input'),env)).status,409);
  assert.equal((await probe.fetch(req(),{...env,ENVIRONMENT:'production'})).status,404);
  assert.equal(n,0);
  const rows=await read(await probe.fetch(req(),env),false,id);
  assert.equal(rows.at(-1).ok,true);assert.equal(n,14);
  assert.equal((await probe.fetch(req(),env)).status,409);
  assert.doesNotMatch(JSON.stringify(rows),/fixture-|gallery|馆员|Reef/);
  console.log('PASS offline fixed synthetic counter, 14 calls maximum, no live generation');
}finally{globalThis.fetch=original;}
if(mode==='--count-only-staging')await runStagingPreview({bundle,id,headers});
