// One fixed upload. Delays are synthetic, upstream access is forbidden.
import {randomUUID} from 'node:crypto';
import {build} from 'esbuild';
import assert from 'node:assert/strict';
import {read,runStagingPreview} from '../chat-retrieval/staging-preview.mjs';
const mode=process.argv[2]||'offline';
assert.ok(process.argv.length<=3&&['offline','--staging-transport'].includes(mode));
const id=randomUUID(),access=randomUUID();
const headers={'X-Run':id,'X-Preview-Key':access,'content-type':'application/json'};
async function bundle(dry=false){
  const js=(await build({entryPoints:['tests/book-analysis/gateway-probe.mjs'],bundle:true,
    write:false,platform:'browser',format:'esm',target:'es2022',define:{
      __ID__:JSON.stringify(id),__ACCESS__:JSON.stringify(access),__DRY__:JSON.stringify(dry),
      __END__:String(Date.now()+150000),
    }})).outputFiles[0].text;
  assert.doesNotMatch(js,/GEMINI_API_KEY|SUPABASE|api-key|generativelanguage\.googleapis\.com|https?:\/\//);
  assert.equal(js.match(/\bfetch\(/g)?.length,1);
  return js;
}
const url='https://gateway.invalid/synthetic';
const {default:probe}=await import('data:text/javascript;base64,'+Buffer.from(await bundle(true)).toString('base64'));
const env={ENVIRONMENT:'staging'};
const body=JSON.stringify({kind:'text',content:'The blue lighthouse sends a signal. '.repeat(45000).slice(0,1616628)});
const req=()=>new Request(url,{headers,method:'POST',body});
assert.equal((await probe.fetch(req(),{ENVIRONMENT:'production'})).status,404);
assert.equal((await probe.fetch(new Request(url),env)).status,404);
const events=await read(await probe.fetch(req(),env),false,id);
assert.equal(events.at(-1).ok,true);
assert.deepEqual(events.map(e=>e.completed),events.map((_,i)=>i));
assert.equal(events.at(-1).stage,'continue');
assert.equal((await probe.fetch(req(),env)).status,409);
console.log('PASS fixed gateway fixture',Buffer.byteLength(body),'bytes, first group',events.at(-1).completed,'of',events[0].total);
if(mode==='--staging-transport')await runStagingPreview({bundle,id,headers,transportOnly:true});
