// Offline workerd integration. Use --bundle=.../index.js to exercise Wrangler's
// dry-run output. All auth and embedding traffic is intercepted in-process.
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { build } from 'esbuild';
import ts from 'typescript';
import { Miniflare, Response } from 'miniflare';

const config=ts.parseConfigFileTextToJson('wrangler.jsonc',await readFile('wrangler.jsonc','utf8')).config;
const staging=config.env.staging;
for(const other of [config,config.env.preview]) {
  assert.ok(!other.vars?.RETRIEVAL_DAILY_LIMITS);
  assert.ok(!other.durable_objects?.bindings.some(x=>x.name==='RETRIEVAL_BUDGET'));
  assert.ok(!other.migrations?.some(m=>m.new_sqlite_classes?.includes('RetrievalBudget')));
}
const {name,class_name:className}=staging.durable_objects.bindings.find(x=>x.name==='RETRIEVAL_BUDGET');
assert.ok(staging.migrations.some(m=>m.new_sqlite_classes?.includes(className)));
const trial=staging.vars.RETRIEVAL_DAILY_LIMITS;
assert.ok(trial.account.document>=4080 && trial.site.document>=trial.account.document);
assert.equal(trial.account.query,200);
assert.deepEqual(trial.site.query,{mode:'monitor',recordAt:800,alertAbove:10000});
const filename=process.argv.find(x=>x.startsWith('--bundle='))?.slice('--bundle='.length);
const script=filename ? await readFile(filename,'utf8') : (await build({
  entryPoints:[config.main],platform:'browser',format:'esm',target:'es2022',bundle:true,write:false,
})).outputFiles[0].text;

const directory=await mkdtemp(join(tmpdir(),'dbk-local-counters-'));
const sent=[],errors=[],mail=[];
let providerFails=false, mf;
const reply=(data,status=200)=>new Response(JSON.stringify(data),{status,headers:{'Content-Type':'application/json'}});
const outboundService=async req=>{
  try {
    if(req.url==='https://api.resend.com/emails') {
      const data=await req.json();
      mail.push({key:req.headers.get('Idempotency-Key'),data});
      assert.equal(req.headers.get('Authorization'),'Bearer re_fixture_fake_key');
      return reply({id:'offline-test-receipt'});
    }
    if(req.url==='https://identity.invalid/auth/v1/user') {
      const user=req.headers.get('Authorization')?.slice(7);
      return user && user!=='invalid' ? reply({id:user}) : reply({},401);
    }
    if(!req.url.endsWith(':batchEmbedContents')) throw Error('Unexpected outbound request');
    const batch=(await req.json()).requests;
    assert.equal(req.headers.get('x-goog-api-key'),'test-index');
    sent.push(batch.map(r=>r.taskType));
    return providerFails ? reply({error:'do not display'},503) :
      reply({embeddings:batch.map(()=>({values:Array(768).fill(0.01)}))});
  } catch(e) { errors.push(e); return reply({},503); }
};
const tight={account:{document:4,query:1},site:{document:6,query:2}};
async function start(limits,bound=true) {
  if(mf) await mf.dispose();
  mf=new Miniflare({
    host:'127.0.0.1', modules:true, script, compatibilityDate:config.compatibility_date,
    bindings:{SUPABASE_URL:'https://identity.invalid', SUPABASE_ANON_KEY:'test-public',ENVIRONMENT:'staging',
      RETRIEVAL_ALERT_KEY:'re_fixture_fake_key',RETRIEVAL_ALERT_FROM:'alerts@example.invalid',
      RETRIEVAL_ALERT_TO:'operator@example.invalid',
      GEMINI_EMBEDDING_API_KEY:'test-index',...(limits?{RETRIEVAL_DAILY_LIMITS:limits}:{})},
    durableObjects:bound?{[name]:{className,useSQLite:true}}:{}, durableObjectsPersist:directory,
    outboundService,verbose:false,
  });
  await mf.ready;
}
const origin='https://reader.invalid';
async function embed(user,task='document',count=1,reason) {
  const res=await mf.dispatchFetch(origin+'/api/chat/embeddings',{
    method:'POST',headers:{Authorization:'Bearer '+user,'Content-Type':'application/json'},
    body:JSON.stringify({task,texts:Array(count).fill('Local sample')}),
  });
  const data=await res.json();
  if(res.status===200) assert.equal(data.vectors.length,count);
  if(res.status===429) {
    if (reason) {
      assert.equal(data.reason,reason);
      assert.equal(data.state,'search_limit');
      assert.equal(data.reset%86400000,0);
    } else assert.deepEqual(data,{state:'search_limit'});
    const retry=Number(res.headers.get('retry-after'));
    assert.ok(retry>0 && retry<=86400);
    assert.equal(res.headers.get('cache-control'),'no-store');
  }
  if(res.status===503) assert.deepEqual(data,{state:'unavailable'});
  return res.status;
}
try {
  await start(tight);
  const publicConfig=await (await mf.dispatchFetch(origin+'/api/config')).json();
  assert.doesNotMatch(JSON.stringify(publicConfig),/RETRIEVAL|test-index|document|query|re_fixture|@example\.invalid/i);
  assert.equal(await embed('invalid'),401);
  assert.equal(await embed('one','query',2),400);
  assert.equal(sent.length,0);
  const burst=await Promise.all(Array.from({length:12},()=>embed('one','document',2)));
  assert.equal(burst.filter(status=>status===200).length,2);
  assert.equal(burst.filter(status=>status===429).length,10);
  assert.equal(await embed('one','query'),200);
  assert.equal(await embed('one','query'),429);
  const race=await Promise.all(Array.from({length:12},(_,i)=>embed('reader-'+i,'document',2)));
  assert.equal(race.filter(status=>status===200).length,1);
  assert.equal(race.filter(status=>status===429).length,11);
  assert.equal(await embed('two','document'),429);
  providerFails=true;
  assert.equal(await embed('two','query'),503);
  providerFails=false;
  assert.equal(await embed('three','query'),429);
  assert.equal(sent.length,5);
  assert.equal(sent.flat().filter(v=>v==='RETRIEVAL_DOCUMENT').length,6);
  assert.equal(sent.flat().filter(v=>v==='RETRIEVAL_QUERY').length,2);
  await start(tight);
  // Durable counters survive eviction / runtime restart.
  assert.equal(await embed('four'),429);
  assert.equal(await embed('other','query'),429);
  await start(undefined);
  assert.equal(await embed('two'),503);
  await start(trial,false);
  assert.equal(await embed('two'),503);
  assert.equal(sent.length,5);
  await start(trial);
  assert.equal(await embed('two'),200);
  assert.equal(await embed('two','query'),200);
  assert.equal(sent.length,7);
  // Same SQLite state as the old numeric policy. Cross a reduced threshold
  // with concurrent accounts and let the real workerd alarm deliver offline.
  const monitored={account:{document:4,query:2},site:{document:7,query:{mode:'monitor',recordAt:4,alertAbove:5}}};
  await start(monitored);
  assert.equal(await embed('two','query',1,'account_query'),429);
  assert.equal(await embed('another','document',1,'site_index'),429);
  assert.equal(await embed('next','query'),200);
  assert.equal(await embed('next','query'),200);
  assert.equal(mail.length,0);
  assert.deepEqual(await Promise.all(['a','b','c'].map(id=>embed(id,'query'))),[200,200,200]);
  for(let i=0;i<100 && !mail.length;i++) await new Promise(resolve=>setTimeout(resolve,50));
  if(errors.length) throw errors[0];
  assert.equal(mail.length,1);
  assert.match(mail[0].key,/^decodebook-search\/staging\/day-/);
  assert.match(mail[0].data.text,/admitted search 6 /);
  await start(monitored);
  assert.equal(await embed('d','query'),200);
  assert.equal(mail.length,1);
  if(errors.length) throw errors[0];
  console.log(JSON.stringify({offline:true,bundle:filename?'wrangler':'esbuild',sqlite:true,
    accountBatchRace:[2,10],siteBatchRace:[1,11],restart:true,unboundClosed:true,stagingConfig:true,
    migratedCounters:true,monitorNoStop:true,mockedAlarmMail:mail.length}));
} finally {
  try { await mf?.dispose(); } finally { await rm(directory,{recursive:true,force:true}); }
}
