import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { statSync } from 'node:fs';
import { resolve, sep } from 'node:path';
import { chromium } from 'playwright-core';

// Opt-in local integration check. The book, simulated cloud row and prompts stay in memory.
// The full built app runs in fresh browser profiles. No live auth, models or storage.
const arg = name => process.argv.find(v => v.startsWith('--' + name + '='))?.slice(name.length + 3);
const file = arg('book');
if (file) assert.ok(statSync(file).isFile(), 'Provide a local --book= path');
const sync = process.argv.includes('--cloud-index');
const testFile = file || {name:'test.txt',mimeType:'text/plain',
  buffer:Buffer.from('A quiet mountain. 雨停了之后，向导从石桥向东出发。\n\n'.repeat(4500))};
const root = resolve(arg('assets') || 'dist');
assert.ok(statSync(resolve(root, 'index.html')).isFile());
const origin = 'https://decodebook.test';
const user = { id: randomUUID(), email: 'fixture@example.invalid', created_at: new Date().toISOString(),
  app_metadata: {}, user_metadata: {name:'Reader'}, identities: [], aud:'authenticated' };
const browser = await chromium.launch({headless:true, executablePath:process.env.QA_CHROME});
const errors = [];
let row, reads = 0, imports = 0, stage = 'start', documentBatches = 0, queries = 0, sends = 0;
let index, writes=0, cacheWrites=0, cacheHits=0;
let cacheFault = '', cacheAttempts=0;
const withFaults = sync && !file;
const quotes=new Map();
async function openDevice(remote) {
  const ctx = await browser.newContext({viewport:{width:1366,height:900}, locale:'en-US',
    timezoneId:'Asia/Shanghai', serviceWorkers:'block', reducedMotion:'reduce'});
  await ctx.addInitScript(user => {
    localStorage.setItem('supabase_url','https://fixture.supabase.test');
    localStorage.setItem('supabase_anon_key','fixture');
    localStorage.setItem('sb-fixture-auth-token',JSON.stringify({access_token:'fixture.token.local',
      refresh_token:'fixture',token_type:'bearer',expires_at:Math.floor(Date.now()/1000)+3600,expires_in:3600,user}));
    localStorage.setItem('db_has_account','1');
  }, user);
  await ctx.routeWebSocket(/.*/, socket => socket.close());
  await ctx.route('**/*',async route=>{
    const req=route.request(), url=new URL(req.url()), p=url.pathname;
    const json = data => route.fulfill({json:data});
    if (url.hostname==='fixture.supabase.test') {
      if (p.endsWith('_my_book_search_cache')) {
        const b=req.postDataJSON();
        if (!sync || b.p_owner!==user.id || (row && b.p_book_id!==row.id)) errors.push('wrong cache scope');
        if (p.endsWith('/save_my_book_search_cache')) {
          cacheAttempts++;
          if (cacheFault==='write') return route.fulfill({status:403,json:{message:'fixture'}});
          if (!row || b.p_source_digest!==createHash('sha256').update(row.content).digest('hex') ||
              b.p_body.length!==b.p_count*4096 || b.p_checksum!==createHash('sha256').update(Buffer.from(b.p_body,'base64')).digest('hex')) {
            errors.push('invalid cloud index');
            return json(false);
          }
          cacheWrites++;
          index={body:b.p_body,profile:b.p_profile,revision:b.p_revision,count:b.p_count,checksum:b.p_checksum};
          return json(true);
        }
        if (index && remote && cacheFault==='corrupt') return json({...index,body:index.body.slice(0,-4096)});
        if (index && remote && cacheFault==='read') return route.fulfill({status:403,json:{message:'fixture'}});
        if (index && remote) cacheHits++;
        if (index && b.p_revision!==index.revision) errors.push('wrong revision');
        return json(index || null);
      }
      if (p==='/auth/v1/user') return json(user);
      if (p.startsWith('/storage/')) return route.fulfill({status:404,json:{error:'Local only'}});
      if (p==='/rest/v1/user_books') {
        if (req.method()==='POST') {
          writes++;
          const data=req.postDataJSON(), item=Array.isArray(data) ? data[0] : data;
          if (item.user_id!==user.id) errors.push('owner on upload');
          if (!row && !remote) row=item;
          return route.fulfill({status:201,body:''});
        }
        if (url.searchParams.get('user_id')!=='eq.'+user.id) errors.push('owner on restore');
        if (remote) reads++;
        // The first device also sees an acknowledged upload on subsequent reads.
        // Returning [] on reload simulates a deletion on another device.
        return json(row ? [row] : []);
      }
      return json(req.headers().accept?.includes('object') ? null : []);
    }
    if (url.origin!==origin) return route.abort();
    if (p==='/api/config') return json({supabaseUrl:'https://fixture.supabase.test',supabaseAnonKey:'fixture',bookIndexSync:sync,
      stripePlusPriceId:'price_plus',stripeProPriceId:'price_pro'});
    if (p==='/api/user/tier') return json({tier:'pro',credits_used:0,credits_held:0,
      period_start:new Date().toISOString(),period_end:new Date(Date.now()+86400000).toISOString(),
      pack_credits:0,pack_purchased:0,bonus_credits:500,cancel_at_period_end:false});
    if (p==='/api/ref/code') return json({code:'abc123'});
    if (p.startsWith('/api/gemini/')) {
      imports++;
      return json({candidates:[{content:{role:'model',parts:[{text:JSON.stringify({title:'Local test',
        author:'Test',chapters:[{id:1,title:'Intro'}]})}]},finishReason:'STOP'}],
        usageMetadata:{promptTokenCount:1,candidatesTokenCount:1,totalTokenCount:2}});
    }
    if (p==='/api/chat/embeddings') {
      const {texts,task}=req.postDataJSON();
      if(task==='document')documentBatches++;
      if(task==='query')queries++;
      return json({vectors:texts.map(()=>[1,...Array(767).fill(0)])});
    }
    if (p==='/api/chat/quote') {
      const id=randomUUID();
      quotes.set(id,req.postDataJSON());
      return json({state:'quoted',maximum:6,available:5000,id,expires:new Date(Date.now()+120000).toISOString()});
    }
    if (p==='/api/chat/send') {
      const {id,maximum,...prompt}=req.postDataJSON();
      if(maximum!==6 || JSON.stringify(prompt)!==JSON.stringify(quotes.get(id)))errors.push('quote changed');
      quotes.delete(id);
      sends++;
      return json({state:'settled',maximum:6,charged:1,text:'Offline reply '+sends});
    }
    if (p==='/api/chat/cancel') return json({state:'released'});
    if (p.startsWith('/api/chat/')) errors.push('unexpected chat request');
    if (p.startsWith('/api/')) return json({});
    const path=resolve(root,p==='/' ? 'index.html' : p.slice(1));
    if (!path.startsWith(root+sep) || !statSync(path,{throwIfNoEntry:false})?.isFile()) return route.abort();
    return route.fulfill({path});
  });
  const page=await ctx.newPage();
  page.setDefaultTimeout(12000);
  page.on('pageerror',e=>errors.push(e.name));
  await page.goto(origin+'/?auth=login',{waitUntil:'networkidle'});
  return page;
}
async function check(page,i) {
  const button=name=>page.getByRole('button',{name,exact:true});
  await button('Open AI Assistant').focus();
  await page.keyboard.press('Enter');
  const question='Local comparison '+i;
  await page.getByPlaceholder('Input command...').fill(question);
  const request=page.waitForRequest(origin+'/api/chat/quote');
  await button('Send').click();
  const prompt=(await request).postDataJSON();
  await page.getByText('Offline reply '+i,{exact:true}).waitFor();
  assert.equal(await button('Confirm send').count(),0);
  assert.ok(row?.is_text && row.content?.length>0,'Expected a synced text book');
  assert.ok(prompt.source?.bookId===row.id,'Quoted another book');
  assert.ok(/^doc1:[a-f0-9]{64}$/.test(prompt.source?.hash));
  const expected=row.content.slice(0,2000000).replace(/\r/g,'').trim();
  const excerpts=prompt.contents[1].parts[0].text;
  assert.ok(excerpts.startsWith('Selected book excerpts:') && excerpts.length<10500);
  assert.ok(!JSON.stringify(prompt.contents).includes('inlineData'));
  const matches=Array.from(excerpts.matchAll(/\[Excerpt \d+; source characters (\d+)-(\d+)\]\n/g));
  assert.ok(matches.length>0 && matches.length<=8);
  for(const [,a,b] of matches)assert.ok(excerpts.includes(expected.slice(Number(a),Number(b)).trim()),'Excerpt absent from book');
  assert.ok(prompt.contents.at(-1).parts.at(-1).text===question,'Unexpected suffix');
  assert.equal(prompt.contents.length,i===2?5:3,'Unexpected prior conversation or greeting');
  return prompt.source.hash;
}
try {
  const local=await openDevice(false);
  stage='import';
  if (await local.getByTitle('Upload New').count()) await local.getByTitle('Upload New').click();
  await local.locator('#book-upload').setInputFiles(testFile);
  await local.getByRole('button',{name:'Continue',exact:true}).click({timeout:60000});
  stage='first quote';
  if (withFaults) cacheFault='write';
  const initial=await check(local,1);
  const firstBatches=documentBatches;
  assert.ok(firstBatches>0);
  if (withFaults) {
    stage='automatic index retry';
    assert.equal(cacheWrites,0);
    await local.getByText(/Book search sync is delayed/).waitFor();
    cacheFault='';
    await local.evaluate(()=>window.dispatchEvent(new Event('online')));
    await local.getByText(/Book search sync is delayed/).waitFor({state:'detached'});
    assert.equal(cacheAttempts,2);
    assert.equal(documentBatches,firstBatches);
    assert.equal(queries,1);
    assert.equal(sends,1);
  }
  assert.equal(cacheWrites,sync ? 1 : 0);
  const initialCalls=imports;
  stage='reopen';
  await local.reload({waitUntil:'networkidle'});
  assert.ok(await check(local,2)===initial,'Changed on local restore');
  assert.equal(documentBatches,firstBatches,'A local reload rebuilt an existing index');
  await local.context().close();
  if (withFaults) {
    for (const failure of ['read','corrupt']) {
      stage='remote cache '+failure;
      cacheFault=failure;
      const offline=await openDevice(true);
      await offline.getByText(/Book search sync is delayed/).waitFor();
      await offline.getByRole('button',{name:'Open AI Assistant',exact:true}).focus();
      await offline.keyboard.press('Enter');
      await offline.getByPlaceholder('Input command...').fill('Keep this draft');
      await offline.getByRole('button',{name:'Send',exact:true}).click();
      await offline.getByText(/Could not search this book. No credits used/).waitFor();
      assert.equal(await offline.getByPlaceholder('Input command...').inputValue(),'Keep this draft');
      assert.equal(documentBatches,firstBatches);
      assert.equal(imports,initialCalls);
      assert.equal(queries,2);
      assert.equal(quotes.size,0);
      assert.equal(sends,2);
      await offline.context().close();
      cacheFault='';
    }
    console.log('PASS index retry and read failures, incomplete index, draft and no extra requests');
  }
  stage='cloud';
  const other=await openDevice(true);
  if (sync) assert.equal(cacheHits,1,'Book open should restore the index before a question');
  assert.ok(await check(other,3)===initial,'Changed on cloud restore');
  assert.ok(reads>0,'No cloud read');
  assert.equal(imports,initialCalls,'Re-analysis on restore');
  assert.deepEqual(errors,[]);
  assert.equal(documentBatches,(sync?1:2)*firstBatches,'Unexpected document rebuild');
  assert.equal(cacheWrites,sync ? 1 : 0);
  assert.equal(writes,1,'A restore must not write the book back to the cloud');
  assert.equal(queries,3);
  assert.equal(sends,3);
  assert.equal(quotes.size,0);
  console.log('PASS offline import, reopen and isolated cloud restore',{chars:row.content.length,chapters:row.chapters.length,imports,writes,
    firstBatches,secondDevice:documentBatches-firstBatches,cacheWrites,cacheHits,queries,sends});
} catch (error) {
  const page=browser.contexts().at(-1)?.pages().at(-1);
  console.error({stage,reads,imports,uploaded:!!row,errors,ui:await page?.evaluate(()=>
    ['#book-upload','[title="Upload New"]','[aria-label="Open AI Assistant"]','[role=alert]','textarea'].filter(x=>document.querySelector(x)))});
  throw error;
} finally {
  await browser.close();
}
