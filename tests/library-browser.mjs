// Full app, fresh browser storage, network and WebSockets intercepted.
// Run after a frontend build. No live accounts or provider traffic.
import { chromium } from 'playwright-core';
import { statSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { resolve, sep } from 'node:path';
import assert from 'node:assert/strict';
import {jsPDF} from 'jspdf';

const root = resolve(process.argv.find(x => x.startsWith('--assets='))?.slice(9) || 'dist');
assert.ok(statSync(resolve(root,'index.html')).isFile());
const origin = 'https://decodebook.test', api = 'https://fixture.supabase.test';
const makeUser = name => ({id:randomUUID(),email:name+'@example.invalid',created_at:new Date().toISOString(),
  app_metadata:{},user_metadata:{name,terms_version:'test',first_touch:'test'},identities:[],aud:'authenticated'});
const a = makeUser('first'), b = makeUser('second');
const sessionFor = user => ({access_token:'test.'+user.id+'.token',refresh_token:'refresh',token_type:'bearer',
  expires_at:Math.floor(Date.now()/1000)+3600,expires_in:3600,user});
const book = (user, title, body) => ({id:'same-book-id',user_id:user.id,title,author:'QA',
  chapters:[{id:1,title:'Introduction',sourceStart:0,sourceEnd:body.length}],
  is_text:true,content:body,bookmarks:[],mime_type:'text/plain;sourceKind=text',upload_date:123});
const forA = book(a,'First library','Only in the first library. '.repeat(50));
const forB = book(b,'Second library','另一个账号的正文。'.repeat(80));
const browser = await chromium.launch({headless:true,executablePath:process.env.QA_CHROME});
const failures=[];
async function run(label, fn) {
  const ctx = await browser.newContext({viewport:{width:1366,height:900},locale:'en-US',serviceWorkers:'block',reducedMotion:'reduce'});
  const state={owner:a,books:[forA,forB],reads:[],writes:[],deletes:[],notes:[],imports:0,errors:[],auth:0,
    readFail:false,writeFail:false,lag:null,omitScope:false};
  try {
    await ctx.routeWebSocket(/.*/,socket=>socket.close());
    await ctx.route('**/*',async route=>{
      const req=route.request(), url=new URL(req.url()), path=url.pathname;
      const json=(data,status=200)=>route.fulfill({json:data,status});
      try {
        if (url.origin===api) {
          if (path==='/auth/v1/token') {
            const {email}=req.postDataJSON();
            state.owner=email===b.email ? b : a;
            state.auth++;
            return json(sessionFor(state.owner));
          }
          if (path==='/auth/v1/logout') return route.fulfill({status:204,body:''});
          if (path==='/auth/v1/user') return json(state.owner);
          if (path.startsWith('/storage/')) return json({},404);
          if (path==='/rest/v1/user_books') {
            if (req.method()==='POST') {
              const body=req.postDataJSON(), item=Array.isArray(body)?body[0]:body;
              state.writes.push(item);
              if (item.user_id!==state.owner.id) state.errors.push('old owner write');
              if (state.writeFail) return json({message:'simulated failure'},403);
              state.books=state.books.filter(r=>r.user_id!==item.user_id || r.id!==item.id).concat(item);
              return route.fulfill({status:201,body:''});
            }
            const uid=url.searchParams.get('user_id')?.slice(3);
            if (req.method()==='DELETE') {state.deletes.push(uid); return json([]);}
            state.reads.push(uid);
            if (uid!==state.owner.id) state.errors.push('wrong owner read');
            if (state.lag && uid===a.id) await state.lag;
            if (state.readFail) return json({message:'injected read failure'},403);
            return json(state.omitScope?state.books:state.books.filter(row=>row.user_id===uid));
          }
          if (path==='/rest/v1/user_notebook') {
            if (req.method()!=='GET') state.notes.push(req.method());
            return json([]);
          }
          return json(req.headers().accept?.includes('object')?null:[]);
        }
        if (url.origin!==origin) return route.abort();
        if (path.startsWith('/qa/book-analysis/') && state.prepare) {
          const result=await state.prepare(path.split('/').at(-1),req.postDataJSON());
          return json(result.body,result.status??200);
        }
        if(path.startsWith('/qa/book-search/') && state.search){
          if(req.headers().authorization!=='Bearer '+sessionFor(state.owner).access_token)return json({},401);
          const result=await state.search(path.split('/').at(-1),req.postDataJSON(),state.owner.id);
          return json(result.body,result.status??200);
        }
        if(path.startsWith('/api/chat/') && state.chat){
          const result=await state.chat(path.split('/').at(-1),req.postDataJSON());
          return json(result.body,result.status??200);
        }
        if(path.startsWith('/api/book-preparation/') && state.server) {
          const response=await state.server(new Request(req.url(),{method:req.method(),headers:req.headers(),body:req.postData()}));
          return route.fulfill({status:response.status,contentType:response.headers.get('Content-Type')||'application/json',
            body:await response.text()});
        }
        if (path==='/api/config') return json({supabaseUrl:api,supabaseAnonKey:'fixture',bookIndexSync:!!state.search,bookPreparation:!!state.server});
        if (path==='/api/user/tier') return json({tier:'pro',credits_used:state.noBalance?5000:0,credits_held:0,
          period_start:new Date().toISOString(),period_end:new Date(Date.now()+86400000).toISOString(),
          pack_credits:0,pack_purchased:0,bonus_credits:state.noBalance?0:500,cancel_at_period_end:false});
        if (path==='/api/ref/code') return json({code:'abc123'});
        if (path.startsWith('/api/gemini/')) {
          state.imports++;
          if (state.pauseUploads) return json({code:'BOOK_UPLOAD_PAUSED',error:'Maintenance'},503);
          return json({candidates:[{content:{role:'model',parts:[{text:JSON.stringify({
            title:'Shared title',author:'QA',chapters:[{id:1,title:'Intro'}]})}]},finishReason:'STOP'}],
            usageMetadata:{promptTokenCount:1,candidatesTokenCount:1,totalTokenCount:2}});
        }
        if (path.startsWith('/api/chat/')) state.errors.push('unexpected chat dispatch');
        if (path.startsWith('/api/')) return json({});
        const file=resolve(root,path==='/'?'index.html':path.slice(1));
        if(!file.startsWith(root+sep)||!statSync(file,{throwIfNoEntry:false})?.isFile()) return route.abort();
        return route.fulfill({path:file});
      } catch(error) {
        if (!/closed|aborted|handled/i.test(error.message)) state.errors.push(error.name);
        await route.abort().catch(()=>{});
      }
    });
    const page=await ctx.newPage();
    page.setDefaultTimeout(7000);
    page.on('pageerror', e=>state.errors.push(e.name+': '+e.message.slice(0,110)));
    const visit=async (mode='stored')=>{
      await page.addInitScript(({mode,session})=>{
        if (sessionStorage.getItem('seeded')) return;
        sessionStorage.setItem('seeded','yes');
        localStorage.setItem('supabase_url','https://fixture.supabase.test');
        localStorage.setItem('supabase_anon_key','fixture');
        localStorage.setItem('db_has_account','1');
        localStorage.setItem('library',JSON.stringify([{book:{title:'Unknown owner',id:'unsafe',chapters:[]},
          fileContext:{content:'Unconfirmed owner',sourceKind:'text',isText:true}}]));
        localStorage.setItem('notebook',JSON.stringify([{id:'private',text:'Unowned note'}]));
        if(mode==='stored'||mode==='recovery')localStorage.setItem('sb-fixture-auth-token',JSON.stringify(session));
        if(mode==='oauth')localStorage.setItem('sb-fixture-auth-token-code-verifier',JSON.stringify('local-verifier'));
        if(mode==='recovery')localStorage.setItem('decode_password_recovery',session.user.id);
      },{mode,session:sessionFor(a)});
      await page.goto(origin+(mode==='oauth'?'/?code=qa-code':'/?auth=login'),{waitUntil:'networkidle'});
    };
    const login=async user=>{
      await page.locator('#gate-auth-email').fill(user.email);
      await page.locator('#gate-auth-password').fill('local-only-test');
      await page.locator('#gate-auth-password').press('Enter');
      await page.locator('#gate-auth-password').waitFor({state:'detached'});
    };
    const logout=async()=>{
      await page.locator('aside button').filter({hasText:'MY_ACCOUNT'}).click();
      await page.getByRole('button',{name:/sign out/i}).first().click();
      await page.locator('#gate-auth-email').waitFor();
    };
    const active=async title=>{
      await page.locator('aside h1').filter({hasText:title}).waitFor();
      assert.doesNotMatch(await page.locator('body').innerText(),/Unknown owner|Unowned note/i);
    };
    const event=()=>page.evaluate(()=>window.dispatchEvent(new Event('online')));
    const upload=async(name,content,expectNew=true)=>{
      await page.getByTitle('Upload New').click();
      await page.locator('#book-upload').setInputFiles({name,mimeType:'text/plain',buffer:Buffer.from(content)});
      if (expectNew) await page.getByRole('button',{name:'Continue',exact:true}).click();
      await active('Shared title');
    };
    const wait=async check=>{for(let i=0;i<120;i++){if(await check())return;await page.waitForTimeout(50);}throw new Error('condition timed out');};
    await fn({page,state,visit,login,logout,active,event,upload,wait});
    assert.equal(state.deletes.length,0);
    assert.equal(state.notes.length,0);
    assert.deepEqual(state.errors,[]);
    console.log('PASS',label,{reads:state.reads.length,writes:state.writes.length,imports:state.imports});
  } catch(e) {
    failures.push(label);
    console.error('FAIL',label,e.message.slice(0,490),state.errors.slice(0,3),
      {reads:state.reads.length,writes:state.writes.length,imports:state.imports});
  } finally { await ctx.close(); }
}
try {
  const samples=process.argv.find(arg=>arg.startsWith('--measure-samples='));
  if(samples){
    const {measureSamples}=await import('./book-analysis/samples.mjs');
    await measureSamples(run,samples.slice('--measure-samples='.length));
  }else if (process.argv.includes('--book-server')) {
    const {verifyBookServer}=await import('./book-analysis/server-browser.mjs');
    await verifyBookServer(run,process.argv.filter(x=>x.startsWith('--book=')).map(x=>x.slice(7)));
  }else if (process.argv.includes('--combined')) {
    const {verifyCombinedUpload}=await import('./book-analysis/browser.mjs');
    await verifyCombinedUpload(run,process.argv.filter(x=>x.startsWith('--book=')).map(x=>x.slice(7)));
  } else {
  await run('password login, logout and account switch', async({visit,login,logout,active,state,page})=>{
    await visit('empty');
    assert.equal(state.reads.length,0);
    await login(a); await active(forA.title);
    await logout(); await login(b); await active(forB.title);
    await page.getByLabel('Open data banks',{exact:true}).click();
    await page.getByTitle('Second library (TEXT)').waitFor();
    assert.equal(await page.getByTitle('First library (TEXT)').count(),0);
    await page.getByLabel('Close data banks',{exact:true}).click();
    await logout(); await login(a); await active(forA.title);
    assert.deepEqual(state.reads,[a.id,b.id,a.id]);
    assert.equal(state.writes.length+state.imports,0);
  });
  await run('OAuth callback and persisted session reload', async({visit,active,state,page})=>{
    await visit('oauth'); await active(forA.title);
    assert.equal(state.auth,1);
    await page.reload({waitUntil:'networkidle'}); await active(forA.title);
    assert.deepEqual(state.reads,[a.id,a.id]);
    assert.equal(state.writes.length+state.imports,0);
  });
  await run('recovery remains locked',async({visit,state,page})=>{
    await visit('recovery');
    assert.equal(state.reads.length+state.writes.length+state.imports,0);
    assert.equal(await page.locator('aside h1').count(),0);
  });
  await run('late response cannot replace the next library',async({visit,page,state,login,active,wait})=>{
    let release;
    state.lag=new Promise(done=>{release=done;});
    try {
      await visit('empty');await login(a);await wait(()=>state.reads.length===1);
      await page.evaluate(async session=>{
        localStorage.setItem('sb-fixture-auth-token',JSON.stringify(session));
        const bus=new BroadcastChannel('sb-fixture-auth-token');
        bus.postMessage({event:'SIGNED_IN',session});bus.close();
      },sessionFor(state.owner=b));
      await active(forB.title);
    }finally{release();}
    await page.waitForTimeout(250);await active(forB.title);
    assert.equal(state.writes.length,0);
  });
  await run('read failure retains local copy and retries on reconnect',async({visit,state,page,active,event,wait})=>{
    await visit();await active(forA.title);
    state.readFail=true;
    await page.reload({waitUntil:'networkidle'});
    await active(forA.title);
    await page.getByText(/Cloud library unavailable/).waitFor();
    assert.equal(state.writes.length,0);
    state.readFail=false;
    await event();await wait(()=>state.reads.length===3);
    await page.getByText(/Cloud library unavailable/).waitFor({state:'detached'});
    assert.equal(state.writes.length+state.imports,0);
  });
  await run('mixed owner responses fail closed',async({visit,state,active,page,event})=>{
    state.omitScope=true;
    await visit();
    await page.getByText(/Cloud library unavailable/).waitFor();
    assert.doesNotMatch(await page.locator('body').innerText(),/Second library|First library/i);
    state.omitScope=false;await event();await active(forA.title);
    assert.equal(state.writes.length,0);
  });
  await run('an unavailable library cannot initiate duplicate paid analysis',async({visit,state,page,active})=>{
    state.readFail=true;
    await visit();
    await active('Welcome to DecodEbook');
    await page.getByTitle('Upload New').click();
    await page.locator('#book-upload').setInputFiles({name:'sample.txt',mimeType:'text/plain',
      buffer:Buffer.from('First test chapter. '.repeat(100))});
    await page.getByText(/We could not check for an existing copy/).waitFor();
    assert.equal(state.writes.length+state.imports,0);
  });
  await run('a vector drawing PDF without text cannot start analysis or indexing',async({visit,state,page,active})=>{
    await visit();await active(forA.title);
    const pdf=new jsPDF();
    pdf.rect(12,15,110,100,'F');
    await page.getByTitle('Upload New').click();
    await page.locator('#book-upload').setInputFiles({name:'drawing.pdf',mimeType:'application/pdf',
      buffer:Buffer.from(pdf.output('arraybuffer'))});
    await page.getByText(/Could not extract text from this PDF/).waitFor({timeout:20000});
    assert.equal(state.imports+state.writes.length,0);
  });
  await run('empty text is rejected before analysis',async({visit,state,page,active})=>{
    await visit();await active(forA.title);
    await page.getByTitle('Upload New').click();
    await page.locator('#book-upload').setInputFiles({name:'blank.txt',mimeType:'text/plain',buffer:Buffer.from(' \n\t')});
    await page.getByText(/No readable text was found/).waitFor();
    await page.getByRole('button',{name:/^try another file$/i}).waitFor();
    assert.equal(await page.getByText(/system maintenance/i).count(),0);
    assert.equal(state.imports+state.writes.length,0);
  });
  await run('legacy analysis shows maintenance immediately without automatic retries',async({visit,state,page,active})=>{
    state.pauseUploads=true;
    await visit();await active(forA.title);
    await page.getByTitle('Upload New').click();
    await page.locator('#book-upload').setInputFiles({name:'paused.txt',mimeType:'text/plain',
      buffer:Buffer.from('A new chapter waiting for maintenance to end. '.repeat(100))});
    const notice=page.getByRole('status').filter({hasText:/system maintenance/});
    await notice.getByText(/a few minutes. No credits were used. Please try again later/).waitFor({timeout:8000});
    await notice.getByRole('button',{name:/^got it$/i}).click();
    await page.locator('#book-upload').waitFor({state:'attached'});
    assert.equal(state.imports,1);
    assert.equal(state.writes.length,0);
  });
  await run('no balance prevents a new analysis, including before the first import',async({visit,state,page,active})=>{
    state.noBalance=true;
    await visit();await active(forA.title);
    await page.getByTitle('Upload New').click();
    await page.locator('#book-upload').setInputFiles({name:'new.txt',mimeType:'text/plain',
      buffer:Buffer.from('New edition. '.repeat(100))});
    await page.getByText(/out of credits|not enough credits/i).first().waitFor();
    assert.equal(state.imports+state.writes.length,0);
  });
  await run('remote removal does not resurrect a cached book',async({visit,state,page,active})=>{
    await visit();await active(forA.title);
    state.books=[forB];
    await page.reload({waitUntil:'networkidle'});
    await active('Welcome to DecodEbook');
    await page.getByLabel('Open data banks',{exact:true}).click();
    assert.equal(await page.getByTitle('First library (TEXT)').count(),0);
    assert.equal(state.writes.length+state.imports,0);
  });
  await run('save failure survives reload without paid reanalysis',async({visit,state,page,upload,wait,active})=>{
    await visit();await active(forA.title);
    state.writeFail=true;
    await upload('sample.txt','First test chapter. '.repeat(100));
    await page.getByText(/waiting to sync/).waitFor();
    state.writeFail=false;
    await page.reload({waitUntil:'networkidle'});
    await active('Shared title');
    await wait(()=>state.books.some(x=>x.title==='Shared title'));
    assert.equal(state.imports,1);assert.equal(state.writes.length,2);
    assert.equal(state.writes[0].id,state.writes[1].id);
    assert.equal(state.writes[0].content,state.writes[1].content);
  });
  await run('renames reuse work and different editions keep distinct IDs',async({visit,state,page,upload,wait,active})=>{
    await visit();await active(forA.title);
    const text='First test chapter. '.repeat(100);
    await upload('sample.txt',text);
    await upload('renamed.txt',text,false);
    await upload('sample.txt','This is a different edition. '.repeat(100));
    await wait(()=>state.writes.length>=2);
    assert.equal(state.imports,2);
    assert.equal(state.writes.length,2);
    assert.notEqual(state.writes[0].id,state.writes[1].id);
    await page.reload({waitUntil:'networkidle'});
    await active('Shared title');
    await page.getByLabel('Open data banks',{exact:true}).click();
    await wait(async()=>await page.locator('aside h4').filter({hasText:'Shared title'}).count()===2);
  });
  }
} finally {await browser.close();}
assert.deepEqual(failures,[]);
