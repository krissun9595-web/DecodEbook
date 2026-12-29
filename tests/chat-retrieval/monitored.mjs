// Full Staging policy, local SQLite, frozen UTC time. The only outbound
// transport is an in-memory stub. No production credentials, traffic or writes.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {build} from 'esbuild';
import ts from 'typescript';
import {budgetFixture} from './budget-fixture.mjs';

const staging=ts.parseConfigFileTextToJson('wrangler.jsonc',readFileSync('wrangler.jsonc','utf8')).config.env.staging;
const limits=staging.vars.RETRIEVAL_DAILY_LIMITS;
assert.deepEqual(limits,{account:{document:5000,query:200},site:{document:20000,query:{mode:'monitor',recordAt:800,alertAbove:10000}}});
const bundle=await build({stdin:{contents:'export * from "./worker/retrievalBudget"; export * from "./services/searchLimit";',resolveDir:process.cwd()},bundle:true,write:false,platform:'node',format:'esm'});
const {reserveRetrieval,RetrievalBudget,positiveLimits,reportRetrieval,limitResponse,SearchLimitError,checkSearchLimit}=
  await import('data:text/javascript;base64,'+Buffer.from(bundle.outputFiles[0].contents).toString('base64'));
const day=86400000;
const now=Date.now,network=globalThis.fetch,info=console.info,warn=console.warn;
let clock=Date.UTC(2026,11,28,23,58),response;
Date.now=()=>clock;
const midnight=()=>Math.floor(clock/day)*day+day;
const messages=[],events=[],fixtures=[];
globalThis.fetch=async(url,init)=>{
  assert.equal(url,'https://api.resend.com/emails');
  assert.equal(init.redirect,'manual');
  assert.equal(init.method,'POST');
  assert.equal(init.headers.Authorization,'Bearer re_fixture_secret');
  messages.push({id:init.headers['Idempotency-Key'],body:init.body});
  return response();
};
console.warn=console.info=event=>events.push(event);
const byType=type=>events.filter(e=>e.event===type);
const secrets={RETRIEVAL_ALERT_KEY:'re_fixture_secret',RETRIEVAL_ALERT_FROM:'alerts@example.invalid',
  RETRIEVAL_ALERT_TO:'operator+search@example.invalid'};
const ok=()=>Response.json({id:'simulated-id'});
response=ok;
function fixture(policy=limits,extra={},scope='staging') {
  const db=budgetFixture(RetrievalBudget,{ENVIRONMENT:scope,RETRIEVAL_DAILY_LIMITS:policy,...extra});
  fixtures.push(db);
  const env={...db.env,RETRIEVAL_BUDGET:db.binding};
  const signal=async(kind,who='reader')=>{
    const tasks=[];
    reportRetrieval(env,{waitUntil:p=>tasks.push(p)},who,kind);
    await Promise.all(tasks);
  };
  const run=(name='reader',task='query',count=1)=>reserveRetrieval(env,name,task,count);
  const table=name=>db.storage.sql.exec('SELECT * FROM '+name).toArray();
  return {db,run,signal,site:()=>db.daily().find(r=>r.subject==='site'),notices:()=>table('search_notices'),
    activity:()=>table('search_activity'),alarm:()=>db.instance.alarm()};
}
const tiny={account:{document:5,query:20},site:{document:6,query:{mode:'monitor',recordAt:1,alertAbove:2}}};
const sweep=async f=>{for(let n=0;n<3;n++)assert.equal(await f.run(),'allow');};
const evidence={offline:true,policy:limits};
try {
  const q=fixture(limits,secrets);
  // Run each admission through both the caller's hash and DO validation.
  for(let i=0;i<50;i++) {
    const name='offline-reader-'+i;
    for(let n=0;n<199;n++) assert.equal(await q.run(name),'allow');
    const race=await Promise.all(Array.from({length:6},()=>q.run(name)));
    assert.equal(race.filter(s=>s==='allow').length,1);
    assert.equal(race.filter(s=>s==='account_query').length,5);
    assert.equal(await q.run(name,'document',2),'account_query');
    if (i===3) {
      assert.equal(q.site().query,800);
      assert.equal(q.notices().length,0);
      assert.equal(byType('book_search_daily').length,1);
      assert.equal(byType('book_search_daily')[0].queries,800);
    }
    if (i===4) assert.equal(q.site().query,1000);
  }
  assert.equal(q.site().query,10000);
  assert.equal(q.notices().length,0);
  assert.equal(q.site().document,0);
  assert.equal(byType('book_search_daily_alert').length,0);
  const all=await Promise.all(Array.from({length:12},(_,i)=>q.run('another-reader-'+i)));
  assert.ok(all.every(s=>s==='allow'));
  assert.equal(q.site().query,10012);
  assert.deepEqual(byType('book_search_daily_alert').map(e=>e.queries),[10001]);
  assert.equal(q.notices().length,1);
  assert.equal(q.db.alarms.at(-1),clock);
  assert.equal(messages.length,0);
  q.db.reopen();
  await q.alarm();
  assert.equal(q.db.alarms.at(-1),midnight());
  assert.equal(q.notices()[0].state,'accepted');
  await q.alarm();
  assert.equal(await q.run('another-reader-0'),'allow');
  assert.equal(messages.length,1);
  assert.equal(messages[0].id,'decodebook-search/staging/day-2026-12-28');
  assert.match(messages[0].body,/10,001/);
  assert.equal(byType('book_search_burst').length,50);
  assert.equal(byType('book_search_settlement_gap').length,50);
  assert.equal(await q.run('offline-reader-0','prepare',4096),'allow');
  assert.equal(await q.run('offline-reader-0','prepare',905),'account_index');
  assert.equal(await q.run('offline-reader-0','prepare',904),'allow');
  for(let n=1;n<4;n++)for(const k of [4000,1000])assert.equal(await q.run('u'+n,'prepare',k),'allow');
  assert.equal(await q.run('reader','document',1),'site_index');
  assert.equal(q.site().document,20000);
  assert.equal(await q.run(),'allow');
  evidence.firstDay={searches:q.site().query,searchesBeforeFirstMail:10000,oneSlotRaces:50,concurrentAccepted:all.length,
    siteIndex:q.site().document,alarmsReplayed:2,acceptedNotices:messages.length,reader201:'account_query',
    site801:'allow',site10001:'allow',independentIndexCaps:true};
  clock=midnight();
  await q.alarm();
  assert.equal(q.db.daily().length+q.activity().length,0);
  assert.equal(await q.run('offline-reader-0'),'allow');
  assert.equal(q.site().query,1);
  assert.equal(q.db.alarms.at(-1),midnight());

  const a=fixture(tiny,{...secrets,RETRIEVAL_ALERT_TEST:'check-17'});
  await Promise.all([a.signal('test'),a.signal('test')]);
  assert.equal(a.db.daily().length,0);
  assert.equal(a.notices().length,1);
  await a.alarm();
  assert.equal(messages.length,2);
  assert.match(messages.at(-1).body,/delivery test/);
  a.db.reopen();
  await a.signal('test');
  await a.alarm();
  assert.equal(messages.length,2);
  for(let n=0;n<5;n++)assert.equal(await a.run(),'allow');
  assert.equal(a.activity()[0].pending,5);
  await a.signal('settled');
  assert.equal(a.activity()[0].pending,0);
  for(let n=0;n<5;n++)assert.equal(await a.run(),'allow');
  assert.equal(byType('book_search_settlement_gap').length,50);
  assert.equal(await a.run(),'allow');
  assert.equal(byType('book_search_settlement_gap').length,51);
  await a.alarm();
  assert.equal(messages.length,3);
  assert.equal(messages.at(-1).id,'decodebook-search/staging/day-2026-12-29');
  assert.equal(a.site().query,11);
  assert.equal(a.notices().length,2);
  const prod=fixture(tiny,{...secrets,RETRIEVAL_ALERT_TEST:'check-17'},'production');
  await prod.signal('test');
  assert.equal(prod.db.requests.length,0);
  await sweep(prod);
  await prod.alarm();
  assert.equal(messages.length,4);
  assert.match(messages.at(-1).id,/production\/day-/);
  const invalid=fixture(tiny,{...secrets,RETRIEVAL_ALERT_TEST:'check-abc'});
  await invalid.signal('test');
  assert.equal(invalid.db.requests.length,0);
  const forged=await a.db.instance.fetch(new Request('https://retrieval.internal/signal',{method:'POST',
    body:JSON.stringify({kind:'test',account:null,day:clock/day,recipient:'attacker'})}));
  assert.equal(forged.status,400);

  const r=fixture(tiny,secrets);
  clock=midnight()-30000;
  await sweep(r);
  response=()=>{throw Error('private transport detail')};
  await r.alarm();
  assert.equal(r.db.alarms.at(-1),midnight());
  clock=midnight();
  r.db.reopen();
  await r.alarm();
  assert.equal(r.db.alarms.at(-1),clock+30000);
  assert.deepEqual(r.db.daily(),[]);
  clock+=30000;
  response=()=>new Response('private transport detail',{status:429});
  await r.alarm();
  assert.equal(r.db.alarms.at(-1),clock+300000);
  clock+=300000;
  response=ok;
  await r.alarm();
  assert.deepEqual(messages.at(-1),messages.at(-2));
  assert.deepEqual(messages.at(-1),messages.at(-3));
  assert.equal(r.notices()[0].attempts,3);
  assert.equal(r.notices()[0].state,'accepted');
  await sweep(r);
  await r.alarm();
  assert.notEqual(messages.at(-1).id,messages.at(-2).id);
  const without=fixture(tiny);
  await sweep(without);
  for(let i=0;i<6;i++){
    await without.alarm();
    if(i<5)clock=without.db.alarms.at(-1);
  }
  assert.equal(without.notices()[0].state,'unconfigured');
  assert.equal(without.notices()[0].attempts,6);
  assert.equal(await without.run(),'allow');
  const bad=fixture(tiny,{...secrets,RETRIEVAL_ALERT_TO:'user@example.invalid\r\nBcc: attacker'});
  await sweep(bad);
  await bad.alarm();
  assert.equal(bad.notices()[0].state,'invalid_config');
  const expired=fixture(tiny,secrets);
  await sweep(expired);
  clock+=23*3600000;
  await expired.alarm();
  assert.equal(expired.notices()[0].state,'expired');
  const redirect=fixture(tiny,secrets);
  response=()=>new Response('',{status:302,headers:{location:'https://untrusted.invalid/'}});
  await sweep(redirect);
  await redirect.alarm();
  assert.equal(redirect.notices()[0].state,'rejected');
  assert.equal(messages.length,9);
  assert.doesNotMatch(JSON.stringify(events),/offline-reader-|another-reader-|private transport|@example|re_fixture|[a-f0-9]{64}/);
  assert.doesNotMatch(JSON.stringify(messages),/offline-reader-|another-reader-|private transport|re_fixture|[a-f0-9]{64}/);
  evidence.notifications={testOnce:true,productionTestBlocked:true,newDayIndependent:true,stableRetryAcrossMidnight:true,
    missingSecretsContinue:true,redactedLogs:true,invalidRecipientBlocked:true,redirectBlocked:true,settlementReset:true};
  assert.equal(positiveLimits(limits),true);
  for(const x of [null,-1,false,{},'monitor',1.7,{mode:'monitor',recordAt:0,alertAbove:5},{mode:'monitor',recordAt:5,alertAbove:1}]){
    const badPolicy={...tiny,site:{...tiny.site,query:x}};
    assert.equal(positiveLimits(badPolicy),false);
    assert.equal(await fixture(badPolicy).run(),'unavailable');
  }
  assert.equal(await fixture(tiny,{},'preview').run(),'unavailable');
  assert.equal(await fixture({...tiny,site:{...tiny.site,query:0}}).run(),'limit');
  for (const [reason,text] of [['account_query',/200 book searches/],['account_index',/your daily book indexing limit/],
    ['site_index',/capacity for today/],['limit',/00:00 UTC/]]) {
    const res=limitResponse(reason);
    assert.equal(res.status,429);
    assert.ok(Number(res.headers.get('Retry-After'))>0);
    await assert.rejects(checkSearchLimit(res,'query'),err=>err instanceof SearchLimitError &&
      text.test(err.message) && /No credits used/.test(err.message));
  }
  await assert.rejects(checkSearchLimit(Response.json({error:'hidden'},{status:429,headers:{'Retry-After':'60'}}),'query'),/Try again in a minute/);
  await checkSearchLimit(Response.json({error:'unknown'},{status:429}),'query');
  evidence.failClosed=true;
} finally {
  for (const db of fixtures)db.close();
  Date.now=now;globalThis.fetch=network;console.info=info;console.warn=warn;
}
console.log(JSON.stringify(evidence,null,2));
