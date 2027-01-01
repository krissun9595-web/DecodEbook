// A synthetic audio+video file, the real Worker and actual reservation,
// debit and allocation functions. No credentials, network or model calls.
import assert from 'node:assert/strict';
import { randomUUID as uuid, createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtempSync,readFileSync,rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { build } from 'esbuild';
import ts from 'typescript';
import { PGlite } from '@electric-sql/pglite';
import { fixture,migrations } from './billing-schema.mjs';
import { localWorker } from './fixtures/cost-audit-worker.mjs';

const bundle=await build({stdin:{resolveDir:process.cwd(),
  contents:'export * from "./services/pricing"; export * from "./worker/ultraVideo"; export {default as worker,RetrievalBudget} from "./worker/index";'},
  bundle:true,platform:'node',format:'esm',write:false});
const {worker,RetrievalBudget,clipInfo,videoCounters,creditsForAction,gateCost,ULTRA_VIDEO_FORMAT:format,
  ULTRA_VIDEO_MODEL:model,ULTRA_VIDEO_SECONDS}=await import('data:text/javascript;base64,'+Buffer.from(bundle.outputFiles[0].contents).toString('base64'));
const file=f=>readFileSync(f,'utf8');
const cfg=ts.parseConfigFileTextToJson('wrangler.jsonc',file('wrangler.jsonc')).config;
const email='private-video-test@example.invalid';
const owner=uuid(),legacy=uuid();
const production=JSON.parse(file('wrangler.production.json')).vars;
const settings={...cfg.env.staging.vars,ULTRA_VIDEO_TRIAL_ACCOUNT:createHash('sha256').update(email).digest('hex')};
const identity={email:email.toUpperCase(),email_confirmed_at:'2025-01-01T00:00:00Z'};
const db=new PGlite();
const query=async(sql,args=[])=>(await db.query(sql,args)).rows;
const value=async(sql,args=[])=>Object.values((await query(sql,args))[0])[0];
const balance=()=>value('select get_available_with_holds($1)',[owner]);
const holds=()=>value('select count(*) from credit_reservations where user_id=$1',[owner]);
const rows=()=>query('select * from usage_logs where user_id=$1 and action<>$2 order by id',[owner,'fixture']);
const allocations=()=>query('select cost, allowance_used, bonus_used, pack_used, uncovered from credit_usage_allocations where user_id=$1 order by cost',[owner]);
const text='A synthetic private scene';
const scenePath='gemini/v1beta/models/gemini-3.6-flash:generateContent';
const textResult={usageMetadata:{promptTokenCount:2500,candidatesTokenCount:200,totalTokenCount:2700},
  candidates:[{finishReason:'STOP',content:{parts:[{text}]}}]};
const describe=(v={})=>({contents:[{role:'user',parts:[{text:'Only local test material'},
  {text:'@@DBP@@'+JSON.stringify({k:'videoScene',v:{title:'Book',style:'Cinematic',videoModel:model,resolution:'720p',format,...v}})}]}],
  generationConfig:{thinkingConfig:{thinkingBudget:0},maxOutputTokens:512}});
const route='video/ultra';
const body={format,scene:text};
const headers=(id=uuid(),isPrompt=false)=>({'X-Db-Action':isPrompt?'videoPrompt':'videoUltra','X-Db-Usage-Id':id,
  'X-Db-Session':(isPrompt?'Video prompt#':'Video generation#')+id,'X-Db-Book':encodeURIComponent('合成测试')});
async function syntheticMp4(seconds){
  const temp=mkdtempSync(resolve(tmpdir(),'video-offline-'));
  try {
    const output=resolve(temp,'synthetic.mp4');
    await promisify(execFile)('ffmpeg',['-loglevel','error','-nostdin','-f','lavfi','-i','color=c=blue:s=1280x720:r=24',
      '-f','lavfi','-i','sine=frequency=440:sample_rate=48000','-t',String(seconds),'-c:v','libvpx-vp9','-threads','2',
      '-speed','8','-deadline','realtime','-c:a','libopus','-movflags','+faststart',output]);
    return readFileSync(output);
  } finally { rmSync(temp,{recursive:true,force:true}); }
}
const bytes=await syntheticMp4(8);
const item=data=>({mime_type:'video/mp4',type:'video',data});
const video=item(bytes.toString('base64'));
const done=(parts=[video])=>({status:'completed',model,steps:[
  {type:'user_input',content:[{type:'text',text}]},
  {type:'thought',content:[{type:'thought',text:'private reasoning'}]},
  {type:'model_output',content:parts}],
  usage:{total_input_tokens:200,total_output_tokens:46336,total_thought_tokens:44,total_tokens:46580,
    output_tokens_by_modality:[{modality:'video',tokens:46336}]}});
const events=[];
const initialLog=console.info;
const savedFetch=globalThis.fetch;
let tests=0;
async function check(name,fn) {
  await fn();
  console.log('PASS',++tests,name);
}
async function isolated(name,options,fn) {
  return check(name,async()=>{
    await db.exec('begin');
    events.length=0;
    const w=localWorker({worker,RetrievalBudget,query,value,dbOwner:owner,settings,identity,
      provider:()=>{throw Error('Unexpected provider request');},...options});
    try {
      await fn(w);
      if(options.settings?.AI_COST_AUDIT_RELEASE!=='056') assert.equal(w.writes.length,0);
      if (options.settings?.ENVIRONMENT==='production') assert.doesNotMatch(JSON.stringify(events),/ultra_video_trial/);
      for(const line of events) for (const forbidden of [owner,email,'private reasoning',text,'合成测试','local-fake',model])
        assert(!JSON.stringify(line).includes(forbidden));
    } finally { w.close(); await db.exec('rollback'); }
  });
}
const setBalance=async cost=>{
  await query("insert into usage_logs(user_id,usage_id,credits_cost,action) values ($1,gen_random_uuid(),$2,'fixture')",[owner,500-cost]);
  assert.equal(await balance(),cost);
};
async function provider(path,p,init) {
  if(path.endsWith(':countTokens')) return {totalTokens:2500};
  if(path.endsWith(':generateContent')){
    assert.equal(path,'/v1beta/models/gemini-3.6-flash:generateContent');
    const instruction=p.contents[0].parts.at(-1).text;
    assert.match(instruction,/ambient sounds/);
    assert.match(instruction,/no recognizable people/i);
    assert(!instruction.includes('@@DBP@@'));
    return textResult;
  }
  assert.equal(path,'/v1beta/interactions');
  assert.equal(init.headers['x-goog-api-key'],'local-fake');
  assert.equal(init.redirect,'error');
  assert.deepEqual(p.response_format,{type:'video',duration:'8s',resolution:'720p',aspect_ratio:'16:9'});
  assert.deepEqual([p.stream,p.store,p.background],[false,false,false]);
  assert.equal(p.model,'gemini-omni-1.2-flash');
  assert.deepEqual(Object.keys(p).sort(),['background','input','model','response_format','store','stream']);
  assert.match(p.input,/ambient sounds/);
  assert(!p.input.includes('Only local test material'));
  assert.equal(await value('select credits from credit_reservations where user_id=$1',[owner]),285);
  return done();
}

async function run(){
  await db.exec(fixture);
  for(const f of migrations){
    if(f.includes('/047b_')){
      await query('insert into auth.users(id) values ($1)',[legacy]);
      await query('insert into profiles(id,first_seen_at,free_carried_over) values ($1,now(),true)',[legacy]);
      await query("insert into subscriptions(user_id,stripe_customer_id,tier,status,current_period_start) values ($1,'legacy','plus','active',now()-interval '1 day')",[legacy]);
      await query("insert into usage_logs(action,user_id,usage_id,credits_cost) values ('fixture',$1,gen_random_uuid(),116)",[legacy]);
    }
    await db.exec(file(f).replace('CREATE SCHEMA public;','CREATE SCHEMA IF NOT EXISTS public;'));
    if (f==='schema.sql') await db.exec('reset search_path; set row_security=on; set check_function_bodies=true;');
  }
  await db.exec(file('sql/_rollout/053_book_preparation_production.sql'));
  await db.exec(file('sql/_rollout/056_cost_audit_production.sql'));
  await query('insert into auth.users(id) values ($1)',[owner]);
  await query('insert into profiles(id,first_seen_at,free_carried_over) values ($1,now(),false)',[owner]);
  console.info=line=>events.push(line);
  globalThis.fetch=()=>{throw Error('Unexpected network request');};
  await check('model, price, generation duration and old tariffs stay distinct',async()=>{
    const {audio,...picture}=clipInfo(bytes);
    assert.deepEqual(picture,{duration:8,width:1280,height:720});
    assert(Math.abs(audio-8)<0.02); // Opus can add a few milliseconds of encoder delay.
    assert.equal(ULTRA_VIDEO_SECONDS,8);
    assert.equal(creditsForAction('videoUltra',model,{seconds:500}),285);
    assert.equal(creditsForAction('videoVeo','veo-3.1-fast-generate-preview'),340);
    assert.equal(creditsForAction('videoSeedance','dreamina-seedance-2-0-mini'),195);
    assert.deepEqual(['videoUltra','videoVeo','videoSeedance'].map(gateCost),[285,340,195]);
    assert.equal(videoCounters({total_output_tokens:300}).video,null);
    assert.equal(videoCounters({total_thought_tokens:0}).thoughts,0);
    assert.equal(videoCounters({}).input,null);
    assert.equal(videoCounters({output_tokens_by_modality:[{modality:'video',tokens:1},{modality:'video',tokens:1}]}).video,null);
  });
  for(const [name,opts] of [
    ['Production without a release',{settings:{...settings,ENVIRONMENT:'production',AI_DELIVERY_RELEASE:'v1'}}],
    ['unverified email',{identity:{email}}],
    ['other user',{identity:{...identity,email:'other@example.invalid'}}],
    ['missing delivery guard',{settings:{...settings,AI_DELIVERY_GUARD:'off'}}],
    ['no rollout',{settings:{...settings,ULTRA_VIDEO_TRIAL_ACCOUNT:undefined}}],
  ]) await isolated(name+' cannot prepare a paid Ultra scene or submit a render',opts,async w=>{
    assert.equal((await (await w.request('user/tier')).json()).ultraVideoPreview,undefined);
    assert.equal((await w.request(scenePath,describe(),headers(uuid(),true))).status,410);
    assert.equal((await w.request(route,body,headers())).status,410);
    assert.equal(w.sent.length,0);
    assert.equal(await balance(),500);
  });
  await isolated('wrong dimensions, stale format, missing id and proxy misuse fail before charging',{},async w=>{
    for(const v of [{resolution:'1080p'},{resolution:undefined},{format:'another'},{videoModel:'veo-3.1-fast-generate-preview'}])
      assert.ok((await w.request(scenePath,describe(v),headers(uuid(),true))).status>=400);
    for(const payload of [{...body,duration:'3s'},{...body,credits:1},{...body,model:'wrong'}, {format,scene:'  '},
      {format,scene:'x'.repeat(8100)}, {scene:text}])
      assert.equal((await w.request(route,payload,headers())).status,400);
    assert.equal((await w.request(route,body,{})).status,400);
    for (const [path,data] of [['seedance/generate',{model}],['gemini/v1beta/interactions',{model,input:text}],
      ['gemini/v1beta/models/'+model+':predictLongRunning',{}],['gemini/v1beta/models/'+model+':generateContent',{}]])
      assert.ok((await w.request(path,data,headers())).status>=400);
    assert.equal(w.sent.length,0);
    assert.equal(await holds(),0);
  });
  await isolated('fresh scene plus render, exact 287 balance, single confirmed allocation per step',{provider},async w=>{
    await setBalance(287);
    const tier=await w.request('user/tier');
    assert.equal((await tier.json()).ultraVideoPreview,format);
    const id=uuid();
    const prompt={...headers(uuid(),true),'X-Db-Session':'Video prompt#'+id};
    assert.equal((await w.request(scenePath,describe(),prompt)).status,200);
    assert.equal(await balance(),285);
    const result=await w.request(route,body,{...headers(id),'X-Db-Model':'spoof','X-Db-Seconds':'1'});
    assert.equal(result.status,200);
    assert.deepEqual(Buffer.from(await result.arrayBuffer()),bytes);
    assert.deepEqual((await rows()).map(r=>[r.action,r.credits_cost,r.book_title]),[['videoPrompt',2,'合成测试'],['videoUltra',285,'合成测试']]);
    assert.equal((await rows())[1].cost_cents,56);
    assert.deepEqual((await allocations()).filter(a=>a.cost===285),[{cost:285,allowance_used:285,bonus_used:0,pack_used:0,uncovered:0}]);
    assert.equal(await holds(),0);
    assert.equal(await balance(),0);
    const receipt=JSON.parse(events.find(x=>x.includes('ultra_video_trial')));
    assert.equal(receipt.counts.video,46336);
    assert.equal(receipt.counts.thoughts,44);
    assert.equal(receipt.credits,285);
  });
  await isolated('285 can reuse a finished description but cannot initiate both steps',{provider},async w=>{
    await setBalance(285);
    assert.equal((await w.request(scenePath,describe(),headers(uuid(),true))).status,429);
    assert.equal(w.sent.length,0);
    assert.equal((await w.request(route,body,headers())).status,200);
    assert.equal(await balance(),0);
    assert.equal(await holds(),0);
    assert.equal(w.sent.length,1);
  });
  await isolated('286 does not dispatch the paid steps if the scene alone needs two',{provider},async w=>{
    await setBalance(286);
    const res=await w.request(scenePath,describe(),headers(uuid(),true));
    assert.equal(res.status,429);
    assert.equal((await res.json()).credits_required,287);
    assert.equal(w.sent.length,1);
    assert.match(w.sent[0].pathname,/:countTokens$/);
    assert.equal(await balance(),286);
    assert.equal(await holds(),0);
  });
  await isolated('284 is insufficient even for a resume',{},async w=>{
    await setBalance(284);
    assert.equal((await w.request(route,body,headers())).status,429);
    assert.equal(w.sent.length,0);
    assert.equal(await holds(),0);
  });
  for(const duplicate of [true,false]) await isolated(duplicate?'duplicate and replay receive no second render':'two tabs cannot spend the same funds twice',{provider},async w=>{
    const h=headers();
    const statuses=(await Promise.all([w.request(route,body,h),w.request(route,body,duplicate?h:headers())])).map(r=>r.status).sort();
    assert.deepEqual(statuses,[200,duplicate?409:429]);
    assert.equal((await w.request(route,body,h)).status,409);
    assert.equal(w.sent.length,1);
    assert.equal((await rows()).length,1);
    assert.equal(await balance(),215);
    assert.equal(await holds(),0);
  });
  for(const usageWrite of ['lost','lost_both']) await isolated(usageWrite+' wallet response is read back with the same owner and no second rendering',{provider,usageWrite},async w=>{
    assert.equal((await w.request(route,body,headers())).status,200);
    assert.equal(w.sent.length,1);
    assert.equal((await rows()).length,1);
    assert.equal(await balance(),215);
    assert.equal(await holds(),0);
  });
  for(const prompt of [false,true]) await isolated('never deliver an unconfirmed '+(prompt?'description':'clip'),{provider,usageWrite:'unavailable'},async w=>{
    const result=prompt?await w.request(scenePath,describe(),headers(uuid(),true)):await w.request(route,body,headers());
    assert.equal(result.status,prompt?502:503);
    assert(!((await result.text()).includes(text)));
    assert.equal((await rows()).length,0);
    assert.equal(w.sent.length,1);
    assert.equal(await holds(),1);
  });
  function altered(tag,offset,n) {
    const b=Buffer.from(bytes);
    const p=b.indexOf(tag);
    assert(p>0);
    if (typeof n==='string') b.write(n,p+offset); else b.writeUInt32BE(n,p+offset);
    return item(b.toString('base64'));
  }
  for (const [name,result,status=502] of [
    ['rate limit',Response.json({error:'private'},{status:429}),503],
    ['upstream error',new Response('private',{status:503})],
    ['malformed response',new Response('{')],
    ['excessive response',new Response('{}',{headers:{'Content-Length':100000000}})],
    ['unfinished',{...done(),status:'in_progress'}],
    ['unrecognized model',{...done(),model:'other'}],
    ['filtered output',done([{type:'text',text}])],
    ['wrong content type',done([{...video,mime_type:'video/webm'}])],
    ['corrupt mp4',done([item('invalid')])],
    ['two clips',done([video,video])],
    ['truncated clip',done([item(bytes.subarray(0,120).toString('base64'))])],
    ['silent clip',done([altered('soun',0,'skip')])],
    ['wrong dimensions',done([altered('tkhd',80,1920*65536)])],
    ['short clip',done([altered('mdhd',20,24000)])],
  ]) await isolated(name+' does not charge or auto-retry',{provider:()=>result},async w=>{
    const response=await w.request(route,body,headers());
    assert.equal(response.status,status);
    assert.doesNotMatch(await response.text(),/private|synthetic|base64|api.key/i);
    assert.equal(w.sent.length,1);
    assert.equal((await rows()).length,0);
    assert.equal(await balance(),500);
    assert.equal(await holds(),0);
  });
  await isolated('valid clip without reported tokens keeps unknown counts separate from fixed price',{provider:()=>({...done(),usage:undefined})},async w=>{
    assert.equal((await w.request(route,body,headers())).status,200);
    const receipt=JSON.parse(events.find(line=>line.includes('ultra_video_trial')));
    assert(Object.values(receipt.counts).every(n=>n===null));
    assert.equal(await balance(),215);
    assert.equal(await holds(),0);
  });
  const selectAccount=async(user=owner,expired=false)=>{
    const offset=expired?169:1;
    await query("insert into cost_audit_056.pilot(user_id,opens_at,closes_at) values ($1,now()-$2*interval '1 hour',now()+(168-$2)*interval '1 hour')",[user,offset]);
  };
  const receipts=()=>query('select * from cost_audit_056.receipts');
  const op=()=>query(file('sql/_audit/production_cost_056_operations.sql'));
  const prod={settings:production,provider};
  for(const kind of ['unselected','another account','expired','unavailable','missing schema','off']) {
    const opt={...prod,writeMode:kind==='unavailable'?'scope_unavailable':kind==='missing schema'?'scope_missing':'normal'};
    if(kind==='off') opt.settings={...production,AI_COST_AUDIT_RELEASE:'off'};
    await isolated('Production '+kind+' still delivers for 285 without recording private receipts',opt,async w=>{
      if (kind!=='unselected') await selectAccount(kind==='another account'?legacy:owner,kind==='expired');
      const tier=await w.request('user/tier');
      assert.equal((await tier.json()).ultraVideoPreview,format);
      assert.equal((await w.request(route,body,headers())).status,200);
      assert.equal(w.sent.length,1);
      assert.equal(w.writes.length,0);
      assert.equal((await receipts()).length,0);
      assert.equal((await rows()).length,1);
      assert.equal(await balance(),215);
      assert.equal(await holds(),0);
    });
  }
  for(const [label,overrides] of [
    ['unverified',{identity:{...identity,email_confirmed_at:null}}],
    ['Staging trial mixed in',{settings:{...production,ULTRA_VIDEO_TRIAL_ACCOUNT:settings.ULTRA_VIDEO_TRIAL_ACCOUNT}}],
  ]) await isolated('Production rejects '+label+' before charging for either video step',{...prod,...overrides},async w=>{
    await selectAccount();
    assert.equal((await(w.request('user/tier').then(r=>r.json()))).ultraVideoPreview,undefined);
    assert.notEqual((await w.request(scenePath,describe(),headers(uuid(),true))).status,200);
    assert.notEqual((await w.request(route,body,headers())).status,200);
    assert.equal(w.sent.length,0);
    assert.equal(w.writes.length,0);
    assert.equal(await balance(),500);
    assert.equal(await holds(),0);
  });
  for(const writeMode of ['normal','lost','missing']) await isolated('Production '+writeMode+' settles one Ultra clip and keeps costs separate',{...prod,writeMode},async w=>{
    await selectAccount();
    const response=await w.request(route,body,headers());
    assert.equal(response.status,200);
    assert.deepEqual(Buffer.from(await response.arrayBuffer()),bytes);
    assert.equal(w.sent.length,1);
    assert.equal((await rows()).length,1);
    assert.equal(await balance(),215);
    assert.equal(await holds(),0);
    if(writeMode==='missing'){
      assert.equal((await receipts()).length,0);
      return;
    }
    const records=await receipts();
    assert.equal(records.length,1);
    const [r]=records;
    assert.equal(r.source,'video_inline');
    assert.equal(r.outcome,'output');
    assert.equal(r.estimate,'standard');
    assert.deepEqual([r.input_tokens,r.video_tokens,r.thought_tokens,r.total_tokens],[200,46336,44,46580]);
    assert.equal(Number(r.supplier_nano),556728000);
    assert.equal(w.writes.length,writeMode==='normal'?1:2);
    const audit=await op();
    assert.equal(audit.length,1);
    const [line]=audit;
    assert.equal(line.result,'matched',JSON.stringify(line));
    assert.equal(line.kind,'video');
    assert.equal(line.cost_status,'standard');
    assert.equal(Number(line.standard_usd),0.556728);
    assert.equal(line.verified_invoice_usd,null);
    assert.deepEqual(['charged','allocated','clip_price_credits','inline_clips','polls','videos','video_seconds'].map(k=>Number(line[k])),[285,285,285,1,0,1,8]);
    assert.ok(!JSON.stringify([line,w.writes]).includes(text));
  });
  for(const [name,providerReply,http] of [
    ['absent usage',{...done(),usage:undefined},200],
    ['refused',Response.json({error:'private'},{status:429}),503],
    ['invalid video',done([item('invalid')]),502],
  ]) await isolated('Production '+name+' never invents video consumption',{...prod,provider:()=>providerReply},async w=>{
    await selectAccount();
    assert.equal((await w.request(route,body,headers())).status,http);
    const records=await receipts();
    assert.equal(records.length,1);
    if(name!=='invalid video'){
      assert.equal(records[0].estimate,'unknown');
      assert.equal(records[0].supplier_nano,null);
    }
    if(http!==200) assert.notEqual(records[0].outcome,'output');
    assert.equal(await balance(),http===200?215:500);
    assert.equal(await holds(),0);
  });
  // Real Staging profile, synthetic responses. Core's audio is independent
  // of the restricted Ultra preview and never invokes a separate speech service.
  const coreVideo=async(path,p)=>{
    if(path.endsWith(':generateContent')){
      assert.match(p.contents[0].parts.at(-1).text,/natural ambient sounds/);
      return textResult;
    }
    if(path.endsWith('/tasks')){
      assert.deepEqual([p.duration,p.resolution,p.ratio,p.generate_audio],[5,'720p','16:9',true]);
      assert.match(p.content[0].text,/natural ambient sounds synchronized with the scene/);
      assert.match(p.content[0].text,/No dialogue, narration, singing or music/);
      return {id:p.model.endsWith('-260615')?'fixtureCore':'fixtureCoreAlias'};
    }
    assert(/\/tasks\/fixtureCore(Alias)?$/.test(path));
    return {status:'succeeded',content:{video_url:'https://example.invalid/test'},duration:5,resolution:'720p',
      generate_audio:true,usage:{total_tokens:108900,completion_tokens:108900},framespersecond:24};
  };
  const options={provider:coreVideo,identity:{...identity,email:'ordinary@example.invalid'}};
  await isolated('Core always requests sound for older clients and both model IDs, no extra charge on repeated completion',options,async w=>{
    for(const alias of ['dreamina-seedance-2-0-mini-260615','dreamina-seedance-2-0-mini']){
      const h={'X-Db-Usage-Id':uuid(),'X-Db-Session':'Video generation#'+uuid(),'X-Db-Action':'videoSeedance'};
      const start=await w.request('seedance/generate',{model:alias,prompt:'Old stored description',generate_audio:false},h);
      assert.equal(start.status,200);
      const {taskId}=await start.json();
      for(let n=0;n<2;n++)assert.equal((await w.request('seedance/poll',{taskId},h)).status,200);
    }
    assert.deepEqual((await rows()).map(r=>[r.action,r.credits_cost]),[['videoSeedance',195],['videoSeedance',195]]);
    assert.equal(await balance(),110);
    assert.equal(await holds(),0);
    assert.equal(w.sent.length,6);
  });
  if(process.argv.includes('--browser')){
    const demo=await syntheticMp4(5);
    const {videoBrowser}=await import('./video-credit-browser.mjs');
    const player=await videoBrowser();
    try {
      for(const mobile of [false,true]){
        const label=mobile?'RESUME':'INITIATE',charged=mobile?195:197;
        await isolated('Core audio, mute, unmute and replay on '+(mobile?'mobile':'desktop')+' '+label,options,async w=>{
          await player.exercise({label,mobile,cash:500,charged,demo},w.request);
          assert.equal(await balance(),500-charged);
          assert.deepEqual((await rows()).map(r=>r.credits_cost),mobile?[195]:[2,195]);
          assert.equal(await holds(),0);
          assert.equal(w.sent.length,mobile?2:3);
        });
      }
    } finally {await player.close();}
    const {browserChecks}=await import('./ultra-video-browser.mjs');
    await browserChecks({isolated,owner,provider,rows,holds,balance,format});
  }
}
try {
  await run();
  console.log('TOTAL',tests,'passed. Synthetic media and isolated wallets only.');
} catch(error) {
  console.error(error.message?.slice(0,450),String(error.stack).split('\n').filter(s=>s.includes('/tests/')).map(s=>s.slice(0,170)).join('\n'));
  process.exitCode=1;
} finally {
  globalThis.fetch=savedFetch;
  console.info=initialLog;
  await db.close();
}
