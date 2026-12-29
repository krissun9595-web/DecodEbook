// Replay numeric receipts through the unmodified chat Worker and real 051 RPCs
// in a disposable in-memory PGlite instance. Network calls are simulated.
import {build} from 'esbuild';
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import assert from 'node:assert/strict';
import {parse,measure} from './analyze.mjs';
import {oneInstance} from './run.mjs';
import {PGlite} from '@electric-sql/pglite';
import {randomUUID} from 'node:crypto';
import {fixture,migrations} from '../billing-schema.mjs';

const here=fileURLToPath(new URL('../../',import.meta.url));
const source=await build({
  stdin:{resolveDir:here,contents:`
    export {handleChat,chatPrefixVersion} from './worker/chat';
    export {chatDocumentVersion} from './utils/chatDocument';
  `},
  bundle:true,platform:'node',format:'esm',write:false,
});
const {handleChat,chatPrefixVersion,chatDocumentVersion}=await import('data:text/javascript;base64,'+Buffer.from(source.outputFiles[0].contents).toString('base64'));
const active=parse(readFileSync(process.argv[2],'utf8'));
const partial=process.argv.includes('--checkpoint');
const who=randomUUID(),model='gemini-3.6-flash',bookId='book-1';
const part={text:'Synthetic placeholder. Only the counts are replayed.'};
const document={role:'user',parts:[part]};
const tag=async(owner,book=bookId,extractor='v1',content=part)=>({bookId:book,extractor,hash:await chatDocumentVersion(owner,book,extractor,content)});
const revision=await tag(who);
const payload={model,source:revision,book:'Local',contents:[document,{role:'user',parts:[{text:'Fixture'}]}]};
const original=globalThis.fetch;
let instruction;
const replays=[];
const db=new PGlite();
const query=async (sql,values=[])=>(await db.query(sql,values)).rows;
const scalar=async (...args)=>Object.values((await query(...args))[0])[0];
const balance=()=>scalar('select public.get_available_with_holds($1)',[who]);
const billing=async(name,args)=>{
  const keys=Object.keys(args);
  assert.match(name,/^billing_chat_(quote|start|status|finish)$/);
  assert.ok(keys.every(k=>/^p_[a-z_]+$/.test(k)));
  return scalar('select public.'+name+'('+keys.map((k,i)=>k+'=> $'+(i+1)).join(',')+')',
    Object.values(args).map(v=>v!==null && typeof v==='object'?JSON.stringify(v):v));
};
const wallet={opening:5000};
try {
  await db.exec(fixture);
  for(const path of migrations) {
    const sql=readFileSync(here+path,'utf8').replace('CREATE SCHEMA public;', 'CREATE SCHEMA IF NOT EXISTS public;');
    await db.exec(sql);
    if(path==='schema.sql')await db.exec('reset search_path; set row_security=on; set check_function_bodies=true;');
  }
  await query('insert into auth.users(id) values($1)',[who]);
  await query('insert into profiles(id,first_seen_at,free_carried_over) values($1,now(),true)',[who]);
  await query("insert into subscriptions(user_id,tier,status,stripe_subscription_id,current_period_start,current_period_end) values($1,'pro','active','sub_fixture',now()-interval '1 day',now()+interval '29 days')",[who]);
  assert.equal(await balance(),wallet.opening);
  for(const [step,r] of Object.entries(active)) {
    if(!/^(ordinary|explicit)-([1-5]|after-expiry)$/.test(step)) continue;
    const logical=measure(r);
    const i=step.split('-')[1];
    const pre=i==='after' ? active.size.last : step.startsWith('ordinary') ?
      (i==='1'?active.size.first:active['count-ordinary-'+i]) :
      active['count-cached-'+(i==='1'?'first':i)];
    assert.equal(pre.tokens,r.input);
    const events=[];
    let binding,started=false;
    globalThis.fetch=async(url,init)=>{
      assert.ok(String(url).startsWith('https://generativelanguage.googleapis.com/'));
      const body=JSON.parse(init.body);
      if(url.endsWith(':countTokens')){
        events.push('count');
        instruction=body.generateContentRequest.systemInstruction;
        assert.equal(body.generateContentRequest.generationConfig.maxOutputTokens,2048);
        return Response.json({totalTokens:pre.tokens,cachedContentTokenCount:pre.cached});
      }
      assert.ok(url.endsWith(':generateContent'));
      events.push('dispatch');
      assert.ok(started);
      assert.deepEqual(body.contents,payload.contents);
      assert.ok(!body.cachedContent);
      return Response.json({
        candidates:[{content:{role:'model',parts:[{text:'Test completed'}]},finishReason:'STOP'}],
        usageMetadata:{promptTokenCount:r.input,candidatesTokenCount:r.output,
          ...(r.cached==null?{}:{cachedContentTokenCount:r.cached}),
          ...(r.thoughts==null?{}:{thoughtsTokenCount:r.thoughts}),totalTokenCount:r.total},
      });
    };
    const rpc=async(name,args)=>{
      assert.equal(args.p_user,who);
      assert.ok(!JSON.stringify(args).includes('Synthetic placeholder'));
      if(name==='billing_chat_quote'){
        events.push('quote');
        assert.equal(args.p_input,r.input);
        assert.equal(args.p_output,2048);
        assert.equal(args.p_max,logical.maximum);
        binding=args;
        return billing(name,args);
      }
      assert.equal(args.p_quote,binding.p_quote);
      if(name==='billing_chat_start') {
        if(started)return billing(name,args);
        events.push('start');started=true;
        assert.equal(binding.p_fingerprint,args.p_fingerprint);
        return billing(name,args);
      }
      assert.equal(name,'billing_chat_finish');
      events.push('finish');
      assert.equal(args.p_result.cached,r.cached);
      assert.equal(args.p_result.credits,logical.credits);
      return billing(name,args);
    };
    const request=(route,body)=>handleChat(new Request('https://local.invalid/api/chat/'+route,{
      method:'POST',body:JSON.stringify(body)}),route,who,'fixture-only',rpc,{waitUntil(){}});
    const before=await balance();
    const q=await (await request('quote',payload)).json();
    assert.equal(await balance(),before);
    assert.equal(q.state,'quoted');
    assert.equal(started,false);
    const s=await (await request('send',{...payload,id:q.id,maximum:q.maximum})).json();
    assert.equal(s.state,'settled');
    assert.equal(s.maximum,q.maximum);
    assert.equal(s.charged,logical.credits);
    const again=await (await request('send',{...payload,id:q.id,maximum:q.maximum})).json();
    assert.equal(again.charged,s.charged);
    assert.equal(await balance(),before-logical.credits);
    const rows=await query(`select r.cached_tokens,r.input_tokens,r.output_tokens,r.charged,
      l.credits_cost,a.cost,a.uncovered from billing_chat_requests r
      join usage_logs l using(usage_id) join credit_usage_allocations a using(usage_id)
      where r.quote_id=$1 and r.state='settled'`,[q.id]);
    assert.deepEqual(rows,[{cached_tokens:r.cached,input_tokens:r.input,output_tokens:r.output,charged:logical.credits,
      credits_cost:logical.credits,cost:logical.credits,uncovered:0}]);
    assert.deepEqual(events,['count','quote','start','dispatch','finish']);
    replays.push({step,limit:q.maximum,settled:s.charged});
  }
  wallet.closing=await balance();
  wallet.debits=Number(await scalar('select count(*) from usage_logs'));
  wallet.holds=Number(await scalar('select count(*) from credit_reservations'));
  wallet.review=Number(await scalar("select count(*) from billing_chat_requests where state='review'"));
  assert.equal(wallet.opening-wallet.closing,replays.reduce((a,r)=>a+r.settled,0));
  assert.equal(wallet.debits,replays.length);
  assert.equal(wallet.holds,0);
  assert.equal(wallet.review,0);
} finally {
  globalThis.fetch=original;
  await db.close();
}
if(!partial)assert.equal(replays.length,active.limit.generations);
assert.ok(instruction);
const scope=async(owner=who,src=revision,mode=model,doc=document,sys=instruction)=>chatPrefixVersion(owner,src,mode,sys,doc);
const key=await scope();
assert.ok(key);
assert.equal(await scope('fixture-b'),null);
assert.equal(await scope(who,revision,model,{role:'user',parts:[{text:'new body'}]}),null);
const keys=await Promise.all([scope(),scope('fixture-b',await tag('fixture-b')),scope(who,await tag(who,'book-2')),
  scope(who,await tag(who,bookId,'v2')),scope(who,revision,'gemini-3.1-pro-preview'),
  scope(who,revision,model,document,{parts:[{text:'new instruction'}]})]);
assert.equal(new Set(keys).size,6);
let creations=0;
const lookup=oneInstance(async()=>++creations);
const trials=await Promise.all([...Array(20).fill(key),...keys].map(lookup));
assert.equal(creations,6);
assert.equal(new Set(trials.slice(0,21)).size,1);
console.log(JSON.stringify({replays,localWallet:wallet,duplicateSends:replays.length,isolatedScopes:creations,simultaneousSameKey:21}));
