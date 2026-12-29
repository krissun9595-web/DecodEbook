import assert from 'node:assert/strict';
import { text } from './fixture.mjs';

const dayMs=86_400_000;
const docs=(n=1)=>({task:'document',texts:Array(n).fill('private 文本')});
const query={task:'query',texts:['private search']};
const limited={code:429,data:{state:'search_limit'}};
const down={code:503,data:{state:'unavailable'}};

export async function runBudgetChecks({
  account, balance, usage, value, wallet, route, model, env, test, search, splitBook, documentBatch,
}) {
  const send=(u,p,custom=env)=>route(u,'chat/embeddings',p,{},custom);
  const site=()=>search.daily().find(row=>row.subject==='site');
  const untouched=async (...users)=>{
    for (const u of users) {
      assert.equal(await balance(u),100);
      assert.equal((await wallet(u)).credits_held,0);
      assert.equal((await usage(u)).length,0);
      assert.equal(await value('select count(*)::int from billing_chat_requests where user_id=$1',[u]),0);
      assert.equal(await value('select count(*)::int from credit_reservations where user_id=$1',[u]),0);
    }
    assert.equal(model.quotes+model.calls,0);
  };

  await test('invalid inputs and untrusted counts never reach the budget or provider',async()=>{
    const u=await account(100);
    for (const extra of [{count:0},{account:'other'},{day:1},{userId:'other'},{site:99},{limits:{}}]) {
      assert.equal((await send(u,{...docs(),...extra})).code,400);
    }
    assert.equal((await send(u,{...docs(2),task:'query'})).code,400);
    assert.equal((await send(u,docs(97))).code,400);
    assert.equal((await send(u,docs(0))).code,400);
    assert.equal((await send(u,{task:'document',texts:Array(96).fill('x'.repeat(2000))})).code,400);
    assert.equal((await send(u,{task:'document',texts:Array(96).fill('文'.repeat(1000))})).code,413);
    assert.deepEqual(search.requests,[]);
    assert.deepEqual(search.daily(),[]);
    assert.equal(model.embeddings.length,0);
    await untouched(u);
  });

  await test('account and site limits apply independently to whole batches and queries',async()=>{
    const a=await account(100),b=await account(100),c=await account(100);
    search.configure(4,1,5,2);
    assert.equal((await send(a,docs(3))).code,200);
    assert.deepEqual(await send(a,docs(2)),limited);
    assert.equal(site().document,3);
    assert.equal((await send(a,docs(1))).code,200);
    assert.deepEqual(await send(b,docs(2)),limited);
    assert.equal((await send(b,docs())).code,200);
    assert.deepEqual(await send(c,docs()),limited);
    assert.equal((await send(a,query)).code,200);
    assert.deepEqual(await send(a,query),limited);
    assert.equal((await send(b,query)).code,200);
    assert.deepEqual(await send(c,query),limited);
    assert.equal(site().document,5);
    assert.equal(site().query,2);
    assert.equal(search.daily().length,3); // A denial did not create a row.
    assert.deepEqual(model.embeddings.map(batch=>batch.length),[3,1,1,1,1]);
    await untouched(a,b,c);
  });

  await test('same-account and cross-account races admit only the last available unit',async()=>{
    const a=await account(100),b=await account(100);
    search.configure(2,1,3,1);
    const first=await Promise.all(Array.from({length:12},()=>send(a,docs(2))));
    assert.equal(first.filter(r=>r.code===200).length,1);
    assert.equal(first.filter(r=>r.code===429).length,11);
    assert.equal((await send(b,docs())).code,200);
    const last=await Promise.all(Array.from({length:12},(_,i)=>send(i%2?a:b,query)));
    assert.equal(last.filter(r=>r.code===200).length,1);
    assert.equal(last.filter(r=>r.code===429).length,11);
    assert.equal(site().document,3);
    assert.equal(site().query,1);
    assert.equal(model.embeddings.length,3);
    await untouched(a,b);
  });

  await test('missing binding, invalid config, storage and transport failures refuse all forwards',async()=>{
    const u=await account(100);
    for(const backend of [undefined,{},...([200,404,500,503].map(status=>({
      idFromName:()=>1, get:()=>({fetch:async()=>new Response(null,{status})}),
    })))]) assert.deepEqual(await send(u,docs(),{...env,RETRIEVAL_BUDGET:backend}),down);
    search.outage(true);
    assert.deepEqual(await send(u,query),down);
    search.outage(false);
    for (const bad of [null,undefined,-1,1.5,NaN,Infinity,1e30,'5',true]) {
      search.settings.site.document=bad;
      assert.deepEqual(await send(u,docs()),down);
    }
    search.configure();
    const sql=search.storage.sql, exec=sql.exec;
    try {
      sql.exec=(stmt,...values)=>{
        const result=exec(stmt,...values);
        if (/INSERT INTO daily/.test(stmt)) throw Error('simulated interrupted write');
        return result;
      };
      assert.deepEqual(await send(u,docs(2)),down);
    } finally { sql.exec=exec; }
    assert.deepEqual(search.daily(),[]);
    assert.equal(model.embeddings.length,0);
    search.configure(0,1);
    assert.deepEqual(await send(u,docs()),limited);
    assert.equal((await send(u,query)).code,200);
    assert.equal(site().document,0);
    await untouched(u);
  });

  await test('a known question limit stops indexing before sending new book text',async()=>{
    const a=await account(100),b=await account(100),c=await account(100);
    search.configure(100,1,200,2);
    assert.equal((await send(a,query)).code,200);
    assert.deepEqual(await send(a,docs(96)),limited);
    assert.equal((await send(b,docs(2))).code,200);
    assert.equal(site().query,1);
    assert.equal((await send(b,query)).code,200);
    assert.deepEqual(await send(c,docs(96)),limited);
    assert.equal(site().document,2);
    assert.equal(model.embeddings.length,3);
    await untouched(a,b,c);
  });

  await test('an ambiguous committed decision, hung binding and cleanup failure all stop before dispatch',async()=>{
    const u=await account(100);
    const setAlarm=search.storage.setAlarm;
    try {
      search.storage.setAlarm=async()=>{throw Error('storage outage');};
      assert.deepEqual(await send(u,query),down);
      assert.deepEqual(search.daily(),[]);
    } finally { search.storage.setAlarm=setAlarm; }
    const lost={idFromName:()=>1,get:()=>({fetch:async req=>{
      await search.instance.fetch(req);
      throw Error('lost counter response');
    }})};
    search.configure(2,1);
    assert.deepEqual(await send(u,docs(2),{...env,RETRIEVAL_BUDGET:lost}),down);
    assert.equal(site().document,2);
    assert.deepEqual(await send(u,docs()),limited);
    const stalled={idFromName:()=>1,get:()=>({fetch:()=>new Promise(()=>{})})};
    let timer;
    try {
      const guard=new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('unbounded wait')),8000);});
      assert.deepEqual(await Promise.race([send(u,query,{...env,RETRIEVAL_BUDGET:stalled}),guard]),down);
    } finally { clearTimeout(timer); }
    assert.equal(model.embeddings.length,0);
    await untouched(u);
  });

  await test('each forwarded retry consumes budget, even on upstream timeouts or invalid vectors',async()=>{
    const u=await account(100);
    search.configure(8,1);
    const payload=docs(2);
    for(const fault of ['timeout','bad','unavailable']) {
      model.vectorFault=fault;
      assert.deepEqual(await send(u,payload),down);
    }
    model.vectorFault='';
    assert.equal((await send(u,payload)).code,200);
    assert.deepEqual(await send(u,payload),limited);
    assert.equal(site().document,8);
    assert.equal(model.embeddings.length,4);
    await untouched(u);
  });

  await test('two 2M-character fixtures and one retry use 4080 of 4096 test units, 17 denied and 16 fit',async()=>{
    const u=await account(100);
    search.configure(4096,1,4096,2);
    const inputs=[];
    for(const fragment of [text,'到达山顶以后，向导建议先查看地图。过了小桥再沿河道向东走。']) {
      const passages=splitBook(fragment.repeat(Math.ceil(2e6/fragment.length)).slice(0,2e6));
      inputs.push(passages.length);
      for(let i=0;i<passages.length;) {
        const batch=documentBatch(passages,i);
        assert.ok(batch.length);
        if(i===0 && inputs.length===1) {
          assert.equal(batch.length,96);
          model.vectorFault='timeout';
          assert.deepEqual(await send(u,{task:'document',texts:batch}),down);
          model.vectorFault='';
        }
        assert.equal((await send(u,{task:'document',texts:batch})).code,200);
        i+=batch.length;
      }
    }
    assert.deepEqual(inputs,[2041,1943]);
    assert.equal(site().document,4080);
    assert.deepEqual(await send(u,docs(17)),limited);
    assert.equal(site().document,4080);
    assert.equal((await send(u,docs(16))).code,200);
    assert.deepEqual(await send(u,docs()),limited);
    assert.equal(site().document,4096);
    assert.equal((await send(u,query)).code,200);
    assert.equal(model.embeddings.reduce((n,batch)=>n+batch.length,0),4097);
    await untouched(u);
  });

  await test('daily private counters rotate at UTC midnight, stale requests and late cleanup are safe',async()=>{
    const u=await account(100),now=Date.now,logs=[],info=console.info;
    const day=Math.floor(now()/dayMs);
    search.configure(1,1,1,1);
    try {
      console.info=(...data)=>logs.push(data);
      Date.now=()=>(day+1)*dayMs-500;
      assert.equal((await send(u,docs())).code,200);
      assert.equal((await send(u,query)).code,200);
      assert.deepEqual(await send(u,query),limited);
      assert.deepEqual(search.alarms,[(day+1)*dayMs]);
      const first=search.requests[0];
      assert.equal(search.requests[1].account,first.account);
      Date.now=()=>(day+1)*dayMs;
      const bad=[first,{...first,day:day+1,account:u},{...first,day:day+1,task:'query',count:2},
        {...first,day:day+1,limit:10},{...first,day:day+1,count:-1}];
      for(const payload of bad) {
        const req=new Request('https://retrieval.internal/reserve',{method:'POST',body:JSON.stringify(payload)});
        assert.equal((await search.instance.fetch(req)).status,400);
      }
      assert.equal((await send(u,query)).code,200);
      assert.notEqual(search.requests.at(-1).account,first.account);
      await search.instance.alarm();
      assert.equal(search.daily().length,2);
      assert.equal(site().day,day+1);
      assert.equal(site().document,0);
      assert.deepEqual(await send(u,query),limited);
      assert.deepEqual(await send(u,docs()),limited);
      assert.equal(site().document,0);
      Date.now=()=>(day+2)*dayMs;
      await search.instance.alarm();
      assert.deepEqual(search.daily(),[]);
    } finally { Date.now=now; console.info=info; }
    assert.equal(logs.length,6);
    for(const [name,data] of logs) {
      assert.equal(name,'book_search');
      assert.deepEqual(Object.keys(data).sort(),['bytes','characters','count','ms','result','task']);
    }
    assert.equal(logs[0][1].bytes,Buffer.byteLength(JSON.stringify(docs())));
    assert.equal(logs[0][1].characters,docs().texts[0].length);
    for(const p of search.requests) {
      assert.deepEqual(Object.keys(p).sort(),['account','count','day','task']);
      assert.match(p.account,/^[0-9a-f]{64}$/);
      assert.ok(!JSON.stringify(logs).includes(p.account));
    }
    const serialized=JSON.stringify([search.requests,logs]);
    assert.ok(!serialized.includes(u));
    assert.doesNotMatch(serialized,/private|local-vector|Bearer|vectors|bookId/);
    await untouched(u);
  });
}
