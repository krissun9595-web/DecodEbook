// React component tests with production CSS. The only mocked boundaries are identity,
// model responses and PostgREST transport. The actual Worker and SQL run on every chat action.
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { build } from 'esbuild';
import { chromium } from 'playwright-core';
import { jsPDF } from 'jspdf';
import { text as syntheticSource } from './chat-retrieval/fixture.mjs';
import { assertNeutralCopy } from '../scripts/product-copy.mjs';

const option=name=>process.argv.find(x=>x.startsWith('--'+name+'='))?.split('=').slice(1).join('=');
const assetDir=resolve(option('assets') || 'dist');
const shots=option('screenshots');
const entry=`
  import React,{useState} from 'react';
  import {createRoot} from 'react-dom/client';
  import {deleteBookFromCloud} from './services/librarySync';
  import {AIAssistant} from './components/AIAssistant';
  import {SettingsModal} from './components/SettingsModal';
  import {CreditHistory} from './components/CreditHistory';
  import {setGenerationMode,setGeminiApiKey} from './services/gemini';
  import {GlobalWorkerOptions} from 'pdfjs-dist';
  import {clearChatRetrievalOwner} from './services/chatIndex';
  GlobalWorkerOptions.workerSrc='/pdf.worker.mjs';
  window.clearOwner=()=>clearChatRetrievalOwner(window.reader);
  function Screen(){
    const [mode,changeMode]=useState('balanced');
    const [file,changeFile]=useState({content:'A sample document.',isText:true,mimeType:'text/plain',sourceHash:'rev1'});
    const [view,changeView]=useState('chat');
    window.show=(view)=>changeView(view);
    window.switchMode=m=>{setGenerationMode(m);changeMode(m)};
    window.personal=enabled=>setGeminiApiKey(enabled?'offline-example':'');
    window.removeBook=()=>deleteBookFromCloud(window.reader,'one');
    window.editSource=()=>changeFile({...file,content:'A revised document.',sourceHash:'rev2'});
    window.replaceBook=b=>changeFile(b && {content:'A sample document.',isText:true,mimeType:'text/plain',sourceHash:'rev1',...b});
    const refresh=async()=>{window.refreshes=(window.refreshes||0)+1};
    return view==='chat' ? <AIAssistant owner={window.reader} fileContext={file} mode={mode} refreshBalance={refresh}
      bookId="one" bookTitle="The Reading Sample"/> :
      view==='settings' ? <SettingsModal settings={{targetLanguage:'English'}} onUpdate={()=>{}}
        isOpen={true} onClose={()=>changeView('chat')} genMode={mode} onModeChange={window.switchMode}/> :
      <div className="mx-auto mt-5 max-w-xl p-3"><CreditHistory userId={window.reader}
        account={{tier:'free',used:500,monthly:500,bonus:window.remaining,pack:0}}/></div>;
  }
  createRoot(document.querySelector('main')).render(<React.StrictMode><Screen/></React.StrictMode>);
`;
const bundle=async()=> (await build({
  stdin:{contents:entry,loader:'tsx',resolveDir:process.cwd()},bundle:true,write:false,platform:'browser',jsx:'automatic',loader:{'.css':'empty'},
  define:{'process.env.NODE_ENV':'"production"'},plugins:[{name:'offline-session',setup(b) {
    b.onResolve({filter:/\/supabase$/},()=>({path:'supabase',namespace:'mock'}));
    b.onLoad({filter:/.*/,namespace:'mock'},()=>({contents:`
      export const getSession=async()=>({access_token:window.reader,user:{id:window.reader}});
      export const getUser=async()=>({id:window.reader});
      export const getSupabase=()=>null;
      export const logUsage=()=>{window.clientWrites=(window.clientWrites||0)+1};
      export const fetchCreditHistory=async()=>window.entries;
    `}));
  }}],
})).outputFiles[0].contents;

export async function runBrowser({account,balance,route,model,usage,wallet,rows,waitFor,test,search}) {
  const css=readFileSync(join(assetDir,'assets',readdirSync(join(assetDir,'assets')).find(x=>/^index-.*\.css$/.test(x))),'utf8');
  const app=await bundle();
  const errors=[];
  const browser=await chromium.launch({headless:true,executablePath:process.env.QA_CHROME});
  if (shots) mkdirSync(shots,{recursive:true});
  // Only controlled fixtures here. Reader content must never be rewritten in the app.
  const checkCopy=async (page,name)=>{
    const copy=await page.evaluate(()=>{
      const labels=['title','aria-label','placeholder','alt'];
      return [document.title,document.body.innerText,...labels.flatMap(attr=>
        [...document.querySelectorAll('['+attr+']')].map(el=>el.getAttribute(attr)))].join('\n');
    });
    assertNeutralCopy(copy,name);
  };
  const picture=async (page,name)=>{
    if (!name.startsWith('failed-')) await checkCopy(page,name);
    if(shots) await page.screenshot({path:join(shots,name+'.png'),animations:'disabled'});
  };
  const origin='https://chat.invalid';
  const screen=async (u,width=390,sharedContext)=>{
    const context=sharedContext ?? await browser.newContext({viewport:{width,height:width>600?850:780},locale:'en-US',reducedMotion:'reduce'});
    const page=await context.newPage();
    page.setDefaultTimeout(5000);
    page.on('pageerror',e=>errors.push(e.message));
    await page.route('**/*',async r=>{
      const req=r.request(),url=new URL(req.url()),path=url.pathname;
      if(url.origin!==origin) return r.abort();
      if(path==='/')return r.fulfill({contentType:'text/html',body:'<!doctype html><meta charset=utf-8><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="/app.css"><body class="bg-void-0 text-zinc-200"><main></main><script>window.reader="'+u+'"</script><script src="/app.js"></script></body>'});
      if(path==='/app.css') return r.fulfill({contentType:'text/css',body:css});
      if(path==='/app.js')return r.fulfill({contentType:'application/javascript; charset=utf-8',body:Buffer.from(app)});
      if(path==='/pdf.worker.mjs')return r.fulfill({contentType:'application/javascript',path:resolve('node_modules/pdfjs-dist/build/pdf.worker.mjs')});
      if(path==='/docs/core-vs-ultra')return r.fulfill({contentType:'text/html',body:readFileSync(join(assetDir,'docs/core-vs-ultra.html'),'utf8')});
      if(path==='/faq')return r.fulfill({contentType:'text/html',body:readFileSync(join(assetDir,'faq.html'),'utf8')});
      if(path==='/decodebook-logo.png')return r.fulfill({contentType:'image/png',body:readFileSync(join(assetDir,'decodebook-logo.png'))});
      if(path.startsWith('/api/chat/')){
        assert.equal(req.headers().authorization,'Bearer '+u);
        const result=await route(u,path.slice(5),req.postDataJSON());
        return r.fulfill({status:result.code,json:result.data}).catch(()=>{});
      }
      return r.abort();
    });
    await page.addInitScript(()=>{
      new MutationObserver(()=>{
        if (document.querySelector('[aria-label="Confirm send"],[aria-label="Confirm chat"]') ||
            /Confirm send|Confirm to reserve/.test(document.body?.innerText||'')) window.seenConfirm=true;
      }).observe(document,{subtree:true,childList:true});
    });
    await page.goto(origin+'/');
    await open(page);
    return page;
  };
  const button=(page,name)=>page.getByRole('button',{name,exact:true});
  const open=async page=>{
    await button(page,'Open AI Assistant').focus();
    await page.keyboard.press('Enter');
    await input(page).waitFor();
  };
  const input=page=>page.getByPlaceholder('Input command...');
  const prepare=async(page,text='What is the main idea?',double=false)=>{
    await input(page).fill(text);
    const send=button(page,'Send');
    if(double) {
      await send.click({trial:true});
      await send.evaluate(b=>{b.click();b.click();});
    } else await send.click();
  };
  const ask=async(page,text)=>{
    const q=page.waitForRequest(r=>r.url().endsWith('/api/chat/quote'));
    const s=page.waitForRequest(r=>r.url().endsWith('/api/chat/send'));
    await prepare(page,text);
    const payload=(await q).postDataJSON();
    const {id,maximum,...sent}=(await s).postDataJSON();
    assert.deepEqual(sent,payload);
    assert.ok(id && maximum>0);
    await page.waitForFunction(()=>document.querySelector('input[placeholder="Input command..."]')?.value==='');
    assert.equal(await page.evaluate(()=>!!window.seenConfirm),false);
    return payload;
  };
  const indexes=page=>page.evaluate(async()=>{
    const db=await new Promise((resolve,reject)=>{
      const opening=indexedDB.open('decodebook-chat-index-v1');
      opening.onsuccess=()=>resolve(opening.result);
      opening.onerror=()=>reject(opening.error);
    });
    const records=await new Promise((resolve,reject)=>{
      const request=db.transaction('vectors','readonly').objectStore('vectors').getAll();
      request.onsuccess=()=>resolve(request.result.map(x=>({key:x.key,count:x.count,vectors:x.vectors.length,fields:Object.keys(x).sort()})));
      request.onerror=()=>reject(request.error);
    });
    db.close();
    return records;
  });
  const assertVisible=async (page,loc)=>{
    await loc.waitFor();
    const bounds=await loc.boundingBox(),size=page.viewportSize();
    assert.ok(bounds && bounds.x>=-1 && bounds.y>=-1 && bounds.x+bounds.width<=size.width+1 &&
      bounds.y+bounds.height<=size.height+1,JSON.stringify({bounds,size}));
  };
  const visibleText=page=>page.locator('body').innerText();
  try {
    for(const width of [320,390,1366]){
      await test('Chromium '+width+'px one-click send, double-click guard, history, mode controls and Compare',async()=>{
        const u=await account(100);
        const page=await screen(u,width);
        await assertVisible(page,button(page,'Send'));
        assert.doesNotMatch(await visibleText(page),/maximum cost|[Cc]onfirm send|credit use varies/i);
        await picture(page,'start-'+width);
        await prepare(page,undefined,true);
        await assertVisible(page,page.getByText('89 credits used',{exact:true}));
        assert.equal(await page.evaluate(()=>!!window.seenConfirm),false);
        assert.equal(model.quotes,1);
        assert.equal(model.calls,1);
        assert.equal(await balance(u),11);
        assert.equal(await page.evaluate(()=>window.clientWrites||0),0);
        assert.equal(await page.evaluate(()=>window.refreshes),1);
        assert.equal(await input(page).inputValue(),'');
        await picture(page,'charged-'+width);
        await prepare(page,'Ask again');
        await assertVisible(page,page.getByText('Not enough credits',{exact:true}));
        assert.match(await visibleText(page),/11 available/);
        assert.equal(await input(page).inputValue(),'Ask again');
        assert.equal(model.calls,1);
        await picture(page,'denied-'+width);
        const entries=(await usage(u)).map(e=>({delta:-e.credits_cost,type:'consume',reason:e.action,book:e.book_title,
          created_at:new Date(e.created_at).toISOString(),session:e.session_id,model:e.model}));
        await page.evaluate(({entries,remaining})=>{window.entries=entries;window.remaining=remaining;window.show('history');},
          {entries,remaining:await balance(u)});
        await page.getByText('Chat',{exact:true}).filter({visible:true}).first().waitFor();
        const history=await visibleText(page);
        assert.match(history,/Credit History/i);
        assert.equal(history.match(/\bChat\b/g)?.length,1,history);
        assert.match(history,/89/);
        assert.match(history,/\b11\b/);
        await picture(page,'history-'+width);
        // One page has two paid batches interleaved with another operation.
        // Show each real posted balance in both responsive layouts.
        await page.evaluate(()=>window.show('settings'));
        await page.getByRole('link',{name:/Compare/i}).waitFor();
        await page.evaluate(()=>{
          const sid='Translation#'+crypto.randomUUID();
          const row=(i,delta,reason,session,model)=>({delta,reason,session,model,
            created_at:new Date(Date.now()-3000+1000*i).toISOString(),usageRowId:String(i),
            type:'consume',book:'The Reading Sample'});
          window.entries=[row(3,-1,'translate',sid,'deepseek-flash'),
            row(2,-6,'chat','Chat#'+crypto.randomUUID(),'gemini-3.1-pro-preview'),
            row(1,-2,'translate',sid,'deepseek-flash')];
          window.remaining=991;window.show('history');
        });
        const expand=page.getByRole('button',{name:/Translation.*2 batches/i});
        await assertVisible(page,expand);
        const grouped=await visibleText(page);
        assert.match(grouped,/\b991\b/);assert.match(grouped,/\b992\b/);assert.doesNotMatch(grouped,/\b998\b/);
        await expand.click();
        const detailed=await visibleText(page);
        assert.match(detailed,/\b998\b/);
        assert.doesNotMatch(detailed,/Batch amounts are included in the action total\./);
        assert.equal(detailed.match(/↳ Batch/g)?.length,2);
        assert.equal(await expand.getAttribute('aria-expanded'),'true');
        assert.equal(await page.evaluate(()=>document.body.scrollWidth>innerWidth),false);
        await picture(page,'history-expanded-'+width);
        await expand.click();
        assert.doesNotMatch(await visibleText(page),/\b998\b/);
        await page.evaluate(()=>window.show('settings'));
        const compare=page.getByRole('link',{name:/Compare/i});
        await assertVisible(page,compare);
        assert.match(await visibleText(page),/day reading with lower credit use/i);
        await page.getByRole('switch',{name:'Ultra generation mode'}).click();
        assert.match(await visibleText(page),/deeper analysis/i);
        await picture(page,'settings-'+width);
        assert.equal(await compare.getAttribute('href'),'/docs/core-vs-ultra');
        await page.goto(origin+'/docs/core-vs-ultra');
        assert.match(await visibleText(page),/selected book passages/);
        assert.match(await visibleText(page),/reserves credits/);
        assert.doesNotMatch(await visibleText(page),/two minutes to confirm|Confirm send|confirm an estimate/);
        assert.doesNotMatch(await visibleText(page),/1–[34] per message/);
        assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
        await picture(page,'compare-'+width);
        if (process.argv.includes('--monitor')) {
          const daily=/200 times a day on any plan.*across devices.*00:00 UTC/;
          assert.match(await visibleText(page),daily);
          await page.locator('#chat-credits').scrollIntoViewIfNeeded();
          await picture(page,'compare-search-'+width);
          await page.goto(origin+'/faq');
          const answer=page.getByText(/5,000 passages per account/);
          await answer.scrollIntoViewIfNeeded();
          assert.match(await answer.innerText(),daily);
          assert.doesNotMatch(await answer.innerText(),/10,000|800 times|[Ee]mail|[Aa]lert/);
          assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),true);
          await picture(page,'faq-search-'+width);
        }
        await page.context().close();
      });
    }

    await test('two separate Chromium contexts attempt 92 on the same 100-credit account',async()=>{
      const u=await account(100);
      const pages=await Promise.all([screen(u,390),screen(u,1366)]);
      let resume;
      model.pause=new Promise(r=>{resume=r;});
      await Promise.all(pages.map(p=>prepare(p)));
      await waitFor(()=>model.calls===1);
      await Promise.any(pages.map(p=>p.getByText('Not enough credits',{exact:true}).waitFor()));
      assert.equal(await balance(u),8);
      assert.equal((await usage(u)).length,0);
      resume();
      await Promise.any(pages.map(p=>p.getByText('89 credits used',{exact:true}).waitFor()));
      assert.equal(await balance(u),11);
      assert.equal((await usage(u)).length,1);
      assert.equal(model.calls,1);
      await Promise.all(pages.map(p=>p.context().close()));
    });

    await test('two devices reuse one document version, without reusing a question, transcript or quote',async()=>{
      const u=await account(1000);
      const first=await screen(u,1366), second=await screen(u,390);
      const a=await ask(first,'Question only on the first device');
      await first.getByText('89 credits used',{exact:true}).waitFor();
      const b=await ask(second,'Independent question');
      assert.deepEqual(a.source,b.source);
      assert.match(a.source.hash,/^doc1:[a-f0-9]{64}$/);
      assert.equal(a.contents.length,3);
      assert.deepEqual(a.contents[0],b.contents[0]);
      assert.ok(!JSON.stringify(b.contents).includes('first device'));
      assert.ok(!JSON.stringify(b.contents).includes(model.text));
      await first.reload();
      await open(first);
      await first.getByText('89 credits used',{exact:true}).waitFor();
      const c=await ask(first,'A follow-up');
      assert.deepEqual(a.source,c.source);
      assert.equal(c.contents.length,5);
      assert.ok(JSON.stringify(c.contents).includes('only on the first device'));
      assert.equal(c.contents.filter(m=>m.parts[0].text.startsWith('Selected book excerpts:')).length,1);
      await first.getByTitle('New chat',{exact:true}).click();
      const d=await ask(first,'New conversation');
      assert.deepEqual(d.source,c.source);
      assert.equal(d.contents.length,3);
      assert.deepEqual(d.contents.slice(0,-1),a.contents.slice(0,-1));
      assert.match(d.contents[1].parts[0].text,/A sample document\./);
      assert.equal(model.calls,4);
      assert.equal(model.embeddings.filter(b=>b[0].taskType==='RETRIEVAL_DOCUMENT').length,2);
      assert.equal((await usage(u)).length,4);
      assert.equal(await balance(u),644);
      await first.context().close();
      await second.context().close();
    });

    await test('account and content revisions cannot attach old transcripts or pending estimates',async()=>{
      const u=await account(1000),v=await account(1000);
      const page=await screen(u);
      await page.evaluate(()=>{
        const legacy=[{role:'user',text:'Unverified legacy transcript'}];
        localStorage.setItem('decode_chat_one',JSON.stringify(legacy));
        localStorage.setItem('decode_chats_one',JSON.stringify([{id:'unknown',messages:legacy}]));
      });
      await page.reload();
      await open(page);
      assert.doesNotMatch(await visibleText(page),/Unverified legacy|older chats|verified account/i);
      const a=await ask(page,'Account A only');
      assert.doesNotMatch(JSON.stringify(a),/Unverified legacy transcript/);
      await page.evaluate(()=>window.replaceBook({content:'Revised body',sourceHash:'rev1'}));
      await page.getByText('89 credits used',{exact:true}).waitFor({state:'hidden'});
      const changed=await ask(page,'New edition');
      assert.match(changed.contents[1].parts[0].text,/Revised body/);
      assert.notEqual(changed.source.hash,a.source.hash);
      assert.doesNotMatch(JSON.stringify(changed.contents),/Account A only/);
      await page.evaluate(()=>window.replaceBook({content:'A sample document.',sourceExtractorVersion:'v2'}));
      const updated=await ask(page,'Re-extracted');
      assert.notEqual(updated.source.hash,a.source.hash);
      assert.equal((await indexes(page)).length,1);
      await page.evaluate(()=>window.replaceBook(null));
      await input(page).waitFor({state:'detached'});
      await page.evaluate(()=>window.replaceBook({}));
      await page.getByText('89 credits used',{exact:true}).waitFor();
      const shared=await screen(v,390,page.context());
      const other=await ask(shared,'Account B only');
      assert.notEqual(a.source.hash,other.source.hash);
      assert.notDeepEqual(a.contents[0],other.contents[0]);
      assert.deepEqual(a.contents[1],other.contents[1]);
      assert.doesNotMatch(JSON.stringify(other.contents),/Account A only|Unverified legacy/);
      assert.equal(await shared.evaluate(()=>!!localStorage.getItem('decode_chat_one') && !!localStorage.getItem('decode_chats_one')),true);
      assert.equal(await balance(v),911);
      assert.equal(model.calls,4);
      await shared.context().close();
    });

    await test('metadata refresh keeps the draft, deleting a book clears only its owner’s index and active prompt',async()=>{
      const u=await account(1000), v=await account(1000);
      const first=await screen(u,1366);
      const second=await screen(u,390,first.context()),other=await screen(v,390,first.context());
      await Promise.all([ask(first,'One'),ask(second,'Two'),ask(other,'Three')]);
      const keys=await indexes(first);
      assert.equal(keys.length,2);
      assert.deepEqual(keys[0].fields,['count','key','updatedAt','vectors']);
      assert.equal(model.embeddings.filter(b=>b[0].taskType==='RETRIEVAL_DOCUMENT').length,2);
      for(const page of [first,second,other])await input(page).fill('Local draft');
      await first.evaluate(()=>window.replaceBook({sourceHash:'metadata-only',docTitle:'Retitled'}));
      await first.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))));
      assert.equal(await input(first).inputValue(),'Local draft');
      let resume;
      model.pauseCount=new Promise(r=>{resume=r;});
      try{
        await prepare(first,'Do not charge');
        await waitFor(()=>model.quotes===4);
        await second.evaluate(()=>window.removeBook());
        for(const p of [first,second]){
          await p.getByText(/removed in another tab/).waitFor();
          assert.equal(await input(p).inputValue(),'');
          assert.ok(await button(p,'Send').isDisabled());
          await checkCopy(p,'Removed book');
        }
      } finally { resume(); }
      assert.equal(await input(other).inputValue(),'Local draft');
      const after=await indexes(other);
      assert.equal(after.length,1);
      assert.ok(after[0].key.startsWith(v+':'));
      assert.equal(await balance(u),822);
      assert.equal(await balance(v),911);
      assert.equal(model.calls,3);
      await first.context().close();
    });
    await test('two tabs with independent conversations retain both replies under the same document',async()=>{
      const u=await account(1000);
      const first=await screen(u,1366),second=await screen(u,390,first.context());
      for(const [page,question] of [[first,'First tab question'],[second,'Second tab question']]){
        await prepare(page,question);
        await page.getByText('89 credits used',{exact:true}).waitFor();
      }
      await second.waitForFunction(()=>Object.keys(localStorage).some(key=>
        key.startsWith('decode_chats_v2.') && JSON.parse(localStorage.getItem(key)).length===2));
      const stored=await second.evaluate(()=>Object.keys(localStorage).filter(k=>k.startsWith('decode_chats_v2.'))
        .map(k=>JSON.parse(localStorage[k])));
      assert.equal(stored.length,1);
      assert.deepEqual(stored[0].map(s=>s.messages.find(m=>m.role==='user').text).sort(),
        ['First tab question','Second tab question']);
      assert.ok(!JSON.stringify(stored).includes('A sample document.'));
      assert.equal(model.calls,2);
      assert.equal(await balance(u),822);
      assert.equal((await usage(u)).length,2);
      await first.context().close();
    });

    await test('two tabs following up from the same previous turn keep both branches',async()=>{
      const u=await account(1000),first=await screen(u,1366);
      const answer=async (page,q,count)=>{
        await prepare(page,q);
        await page.getByText('89 credits used',{exact:true}).nth(count-1).waitFor();
        await page.waitForFunction(q => Object.keys(localStorage).some(key=>
          key.startsWith('decode_chats_v2.') && localStorage.getItem(key).includes(q)),q);
      };
      await answer(first,'Shared start',1);
      const second=await screen(u,390,first.context());
      await second.getByText('Shared start',{exact:true}).waitFor();
      await answer(first,'First branch',2);
      await answer(second,'Second branch',2);
      await first.waitForFunction(()=>{
        const key=Object.keys(localStorage).find(k=>k.startsWith('decode_chats_v2.'));
        return key && JSON.parse(localStorage[key]).length===2;
      });
      const history=await first.evaluate(()=>{
        const key=Object.keys(localStorage).find(k=>k.startsWith('decode_chats_v2.'));
        return JSON.parse(localStorage[key]).map(s=>s.messages.filter(m=>m.role==='user').map(m=>m.text)).sort();
      });
      assert.deepEqual(history,[['Shared start','First branch'],['Shared start','Second branch']]);
      assert.equal(model.calls,3);
      assert.equal(await balance(u),733);
      await first.context().close();
    });

    await test('a late reply cannot attach to a replacement edition or trigger another charge',async()=>{
      const u=await account(1000),page=await screen(u,390);
      let resume;
      model.pause=new Promise(r=>{resume=r;});
      try{
        await prepare(page,'Old edition only');
        await waitFor(()=>model.calls===1);
        await page.evaluate(()=>window.editSource());
        await button(page,'Check status').waitFor();
      } finally { resume(); }
      await page.getByText(/89 credits used.*interrupted/).waitFor({timeout:11000});
      assert.doesNotMatch(await visibleText(page),/Old edition only|A synthetic reply/);
      const data=await ask(page,'New edition question');
      assert.match(data.contents[1].parts[0].text,/A revised document/);
      assert.doesNotMatch(JSON.stringify(data.contents),/Old edition only|A synthetic reply/);
      assert.equal(model.calls,2);
      assert.equal((await usage(u)).length,2);
      await page.context().close();
    });

    await test('cancel or change mode during a quote, then send, edit and regenerate exactly once',async()=>{
      const u=await account(1000);
      const page=await screen(u,390);
      let resume;
      model.pauseCount=new Promise(r=>{resume=r;});
      try {
        await prepare(page,'Revised question');
        await waitFor(()=>model.quotes===1);
        await page.evaluate(()=>window.switchMode('premium'));
        await page.getByText(/Mode changed/).waitFor();
      } finally {resume();}
      assert.equal(await input(page).inputValue(),'Revised question');
      assert.equal(model.calls,0);
      assert.equal(await balance(u),1000);
      model.pauseCount=new Promise(r=>{resume=r;});
      try {
        await input(page).press('Enter');
        await waitFor(()=>model.quotes===2);
        await button(page,'Stop waiting').click();
        await button(page,'Send').waitFor();
      } finally {resume();}
      assert.equal(await input(page).inputValue(),'Revised question');
      assert.equal(await balance(u),1000);
      assert.equal(model.calls,0);
      const premium=await ask(page,'Ultra question');
      assert.match(premium.model,/pro-preview/);
      assert.equal(model.calls,1);
      await checkCopy(page,'Ultra charged');
      await page.evaluate(()=>window.switchMode('balanced'));
      model.measured={promptTokenCount:193313,candidatesTokenCount:643,cachedContentTokenCount:192000};
      const remaining=await balance(u);
      await page.getByTitle('Edit',{exact:true}).click();
      await page.locator('textarea').fill('An edited question');
      await page.locator('textarea').press('Enter');
      await page.getByText('An edited question',{exact:true}).waitFor();
      await page.getByText('11 credits used',{exact:true}).waitFor();
      assert.equal(model.calls,2);
      await page.getByTitle('Regenerate',{exact:true}).click();
      await waitFor(()=>model.calls===3);
      await button(page,'Send').waitFor();
      assert.equal((await usage(u)).length,3);
      assert.equal(await balance(u),remaining-22);
      assert.equal(await page.evaluate(()=>!!window.seenConfirm),false);
      await page.context().close();
    });
    await test('indexing failure preserves the question, uses no credits and never falls back to a full book',async()=>{
      const u=await account(100),page=await screen(u);
      model.vectorFault='unavailable';
      await prepare(page,'Keep this draft');
      await page.getByText(/Could not search this book/).waitFor();
      assert.equal(await input(page).inputValue(),'Keep this draft');
      assert.equal(model.quotes+model.calls,0);
      assert.equal(await balance(u),100);
      assert.doesNotMatch(await visibleText(page),/Private provider detail/);
      model.vectorFault='';
      await input(page).press('Enter');
      await page.getByText('89 credits used',{exact:true}).waitFor();
      assert.equal(model.calls,1);
      assert.equal(await balance(u),11);
      await page.context().close();
    });
    await test('daily indexing pause keeps the draft and saved batch, then resumes without blocking indexed follow-ups',async()=>{
      const u=await account(1000),page=await screen(u,320);
      const calls=[];
      page.on('request',r=>{if(r.url().includes('/api/chat/')) calls.push(r.url().split('/').pop());});
      await page.evaluate(content=>window.replaceBook({content}),syntheticSource.repeat(5));
      // Reuse the input and output counts from the earlier synthetic paraphrase example.
      model.count=2113;
      model.measured={promptTokenCount:2113,candidatesTokenCount:79,cachedContentTokenCount:0};
      search.configure(96,2);
      await prepare(page,'Keep my draft',true);
      await assertVisible(page,page.getByText(/Book indexing paused at a daily limit/));
      await picture(page,'search-limit-indexing-320');
      assert.equal(await input(page).inputValue(),'Keep my draft');
      assert.equal(await page.evaluate(()=>!!window.seenConfirm),false);
      assert.deepEqual(calls,['embeddings','embeddings']);
      const [partial]=await indexes(page);
      assert.equal(partial.vectors,96);
      assert.ok(partial.count>96 && partial.count<192);
      assert.equal(model.embeddings.length,1);
      assert.equal(model.quotes+model.calls,0);
      assert.equal(await balance(u),1000);
      assert.equal((await wallet(u)).credits_held,0);
      assert.equal((await usage(u)).length,0);
      // Restore room for exactly the missing passages, then exhaust document capacity.
      search.configure(partial.count,2);
      await input(page).press('Enter');
      await page.getByText('2 credits used',{exact:true}).waitFor();
      const [full]=await indexes(page);
      assert.equal(full.vectors,partial.count);
      assert.deepEqual(model.embeddings.map(b=>b.length),[96,partial.count-96,1]);
      await ask(page,'Another question');
      assert.deepEqual(model.embeddings.map(b=>b.length),[96,partial.count-96,1,1]);
      assert.equal(await balance(u),996);
      await prepare(page,'No more searches');
      await assertVisible(page,page.getByText(/Daily book search limit reached/));
      await picture(page,'search-limit-query-320');
      assert.equal(await input(page).inputValue(),'No more searches');
      // Switch from the legacy denial to the current policy, preserving the
      // existing index. Only the counter is seeded. No user credits change.
      search.env.ENVIRONMENT='staging';
      search.configure(5000,200,20000,{mode:'monitor',recordAt:800,alertAbove:10000});
      search.reopen();
      search.storage.sql.exec('UPDATE daily SET query=200');
      await input(page).press('Enter');
      await assertVisible(page,page.getByText(/daily limit of 200 book searches.*No credits used/));
      assert.equal(await input(page).inputValue(),'No more searches');
      await picture(page,'search-limit-200-320');
      assert.equal((await indexes(page))[0].vectors,full.vectors);
      assert.equal(model.embeddings.length,4);
      assert.equal(model.quotes,2);
      assert.equal(model.calls,2);
      assert.equal((await usage(u)).length,2);
      assert.equal((await wallet(u)).credits_held,0);
      assert.equal(await balance(u),996);
      assert.equal(await page.evaluate(()=>!!window.seenConfirm),false);
      await page.context().close();
    });
    await test('a counter outage, shared rate limit and restored service preserve one-click behavior',async()=>{
      const u=await account(100),page=await screen(u,1366);
      search.outage(true);
      await prepare(page,'Still here');
      await assertVisible(page,page.getByText(/Could not search this book/));
      assert.equal(await input(page).inputValue(),'Still here');
      assert.equal(model.embeddings.length,0);
      assert.equal(model.quotes+model.calls,0);
      assert.equal((await indexes(page)).length,0);
      assert.equal((await wallet(u)).credits_held,0);
      assert.equal(await balance(u),100);
      await picture(page,'search-unavailable-1366');
      search.outage(false);
      await page.route('**/api/chat/embeddings',r=>r.fulfill({status:429,json:{error:'Private provider detail'}}),{times:1});
      const failed=page.waitForResponse(r=>r.status()===429);
      await input(page).press('Enter');
      await failed;
      await page.getByText(/Could not search this book/).waitFor();
      assert.doesNotMatch(await visibleText(page),/Private provider detail|daily limit|00:00 UTC/i);
      assert.equal(await input(page).inputValue(),'Still here');
      assert.equal(model.quotes+model.calls,0);
      await page.route('**/api/chat/embeddings',r=>r.fulfill({status:429,headers:{'Retry-After':'60'},json:{error:'Private detail'}}),{times:1});
      await input(page).press('Enter');
      await assertVisible(page,page.getByText(/Too many requests.*in a minute/));
      assert.doesNotMatch(await visibleText(page),/Private detail|daily limit|00:00 UTC/i);
      assert.equal(await input(page).inputValue(),'Still here');
      await input(page).press('Enter');
      await page.getByText('89 credits used',{exact:true}).waitFor();
      assert.equal(model.calls,1);
      assert.equal(await balance(u),11);
      assert.equal(await page.evaluate(()=>!!window.seenConfirm),false);
      await page.context().close();
    });
    await test('expired auto-quote cannot send or lose the draft',async()=>{
      const u=await account(100),page=await screen(u);
      await page.route('**/api/chat/quote',async r=>{
        const result=await route(u,'chat/quote',r.request().postDataJSON());
        await rows("update billing_chat_requests set valid_until=now()-interval '1 second' where user_id=$1",[u]);
        await r.fulfill({json:result.data});
      });
      await prepare(page,'Retry the estimate');
      await page.getByText(/changed before it could be sent/).waitFor();
      await checkCopy(page,'Expired quote');
      assert.equal(model.calls,0);
      assert.equal(await input(page).inputValue(),'Retry the estimate');
      assert.equal(await balance(u),100);
      await page.context().close();
    });
    await test('interrupted reply survives reload as a ticket, status query cannot resend',async()=>{
      const u=await account(100),page=await screen(u);
      let resume;
      model.pause=new Promise(r=>{resume=r;});
      await prepare(page,'Interrupt once');
      await waitFor(()=>model.calls===1);
      await checkCopy(page,'Waiting for reply');
      await button(page,'Stop waiting').click();
      await button(page,'Check status').waitFor();
      assert.equal(await balance(u),8);
      assert.equal(model.calls,1);
      assert.ok(!(await page.evaluate(()=>JSON.stringify(sessionStorage))).includes('Interrupt once'));
      await page.reload();
      await open(page);
      await button(page,'Check status').waitFor();
      resume();
      await page.getByText(/89 credits used.*interrupted/).waitFor({timeout:11000});
      await checkCopy(page,'Interrupted reply');
      assert.equal(model.calls,1);
      assert.equal((await usage(u)).length,1);
      assert.equal(await balance(u),11);
      await page.context().close();
    });
    await test('reconnect after a timed-out hold restores the draft and balance without resending',async()=>{
      const u=await account(100),page=await screen(u,320);
      model.behavior='timeout';
      await prepare(page,'Keep this question');
      await button(page,'Check status').waitFor();
      assert.equal(await balance(u),8);
      await picture(page,'pending-320');
      await rows("update credit_reservations set expires_at=now()-interval '1 second' where user_id=$1",[u]);
      await rows("update billing_chat_requests set hold_until=now()-interval '1 second' where user_id=$1",[u]);
      await page.evaluate(()=>window.dispatchEvent(new Event('online')));
      await page.getByText(/No credits used/).waitFor();
      await checkCopy(page,'Released hold');
      assert.equal(await input(page).inputValue(),'Keep this question');
      assert.equal(await balance(u),100);
      assert.equal((await usage(u)).length,0);
      assert.equal(model.calls,1);
      await page.context().close();
    });
    await test('a personal key stays direct without indexing or debiting through the platform',async()=>{
      const u=await account(100),page=await screen(u);
      let direct=0;
      await page.route('https://generativelanguage.googleapis.com/**',async r=>{
        if (r.request().method()==='OPTIONS') return r.fulfill({status:204,headers:{
          'Access-Control-Allow-Origin':origin,'Access-Control-Allow-Methods':'POST',
          'Access-Control-Allow-Headers':'*',
        }});
        const req=r.request();
        assert.match(req.url(),/gemini-3\.6-flash:generateContent/);
        assert.equal(req.headers()['x-goog-api-key'],'offline-example');
        assert.equal(req.postDataJSON().contents.at(-1).parts[0].text,'Personal example');
        direct++;
        await r.fulfill({status:200,headers:{'Access-Control-Allow-Origin':origin},
          json:{candidates:[{content:{role:'model',parts:[{text:'Offline personal answer'}]},finishReason:'STOP'}]}});
      });
      await page.evaluate(()=>window.personal(true));
      await prepare(page,'Personal example');
      await page.getByText('Offline personal answer',{exact:true}).waitFor();
      assert.equal(direct,1);
      assert.equal(model.calls,0);
      assert.equal(model.quotes,0);
      assert.equal(model.embeddings.length,0);
      assert.equal(await page.evaluate(()=>!!window.seenConfirm),false);
      assert.equal(await balance(u),100);
      assert.equal((await usage(u)).length,0);
      assert.equal(await page.evaluate(()=>window.clientWrites||0),0);
      await page.context().close();
    });
    await test('734k-character book resumes the interrupted batch, reuses a complete index and removes local vectors',async()=>{
      const u=await account(1000),page=await screen(u,1366);
      page.setDefaultTimeout(30000);
      const book=syntheticSource.repeat(25);
      await page.evaluate(content=>window.replaceBook({content}),book);
      let documents=0;
      await page.route('**/api/chat/embeddings',r=>{
        const req=r.request(),data=req.postDataJSON();
        if (data.task==='document' && ++documents===2) return r.fulfill({status:503,json:{state:'unavailable'}});
        return r.fallback();
      });
      await prepare(page,'What did the report say?');
      await page.getByText(/Could not search this book/).waitFor();
      const [partial]=await indexes(page);
      assert.equal(partial.vectors,96);
      assert.ok(partial.count>700);
      assert.equal(model.quotes+model.calls,0);
      const prompt=await ask(page,'Retry on the same book');
      const [complete]=await indexes(page);
      assert.equal(complete.count,complete.vectors);
      assert.equal(model.embeddings.filter(b=>b[0].taskType==='RETRIEVAL_DOCUMENT')
        .reduce((n,b)=>n+b.length,0),complete.count);
      assert.ok(prompt.contents[1].parts[0].text.length<10500);
      assert.ok(JSON.stringify(prompt).length<12000);
      const n=documents;
      await ask(page,'Another question');
      assert.equal(documents,n);
      await page.evaluate(()=>window.clearOwner());
      assert.equal((await indexes(page)).length,0);
      assert.equal(model.calls,2);
      console.log('Offline synthetic long book', {characters:book.length,vectors:complete.count,requests:n,failed:1,
        recoveredBatches:1,followUpDocumentRequests:documents-n});
      await page.context().close();
    });
    await test('a synthetic PDF is extracted locally, only text excerpts enter the quote and no PDF attachment is sent',async()=>{
      const u=await account(1000),page=await screen(u,1366);
      const pdf=new jsPDF();
      pdf.text('Logbook: The first pier was closed on Tuesday.',12,22);
      pdf.addPage();
      pdf.text('The copper beacon flashed twice at midnight.',12,22);
      const content=Buffer.from(pdf.output('arraybuffer')).toString('base64');
      await page.evaluate(content=>window.replaceBook({isText:false,mimeType:'application/pdf',sourceKind:'pdf',content}),content);
      const prompt=await ask(page,'How often did the beacon flash?');
      assert.match(prompt.contents[1].parts[0].text,/copper beacon flashed twice/);
      assert.match(prompt.contents[1].parts[0].text,/\[Page 2\]/);
      assert.ok(!JSON.stringify(prompt).includes('inlineData'));
      assert.ok(!JSON.stringify(prompt).includes(content));
      assert.equal(model.calls,1);
      await page.context().close();
    });
    await test('a long conversation keeps only five recent pairs and excludes repeated prior excerpts',async()=>{
      const u=await account(1000),page=await screen(u,390);
      model.count=1200;
      model.measured={promptTokenCount:1200,candidatesTokenCount:20};
      for(let i=1;i<=6;i++)await ask(page,'Small question '+i);
      const payload=await ask(page,'Ask seven');
      assert.equal(payload.contents.length,13);
      assert.equal(payload.contents[2].parts[0].text,'Small question 2');
      assert.equal(payload.contents[11].role,'model');
      assert.ok(!JSON.stringify(payload).includes('Small question 1'));
      assert.equal(payload.contents.filter(m=>m.parts[0].text.includes('[Excerpt 1')).length,1);
      assert.equal(model.embeddings.filter(b=>b[0].taskType==='RETRIEVAL_DOCUMENT').length,1);
      assert.equal(model.calls,7);
      await page.context().close();
    });
    await test('short follow-ups use the user topic once, while a new subject and a new chat stay independent',async()=>{
      const u=await account(1000),page=await screen(u,390);
      await page.evaluate(content=>window.replaceBook({content}),syntheticSource);
      const topic='ZK-418 QX7291';
      await ask(page,topic);
      const next=await ask(page,'What did it carry?');
      assert.match(next.contents[1].parts[0].text,/cedar compass/);
      assert.equal(next.contents.at(-1).parts[0].text,'What did it carry?');
      assert.equal(JSON.stringify(next.contents.slice(2)).split(topic).length,2);
      await ask(page,'它们有什么关系？');
      await ask(page,'Indigo Reef');
      await page.getByTitle('New chat',{exact:true}).click();
      await ask(page,'Why?');
      const queries=model.embeddings.filter(b=>b[0].taskType==='RETRIEVAL_QUERY').map(b=>b[0].content.parts[0].text);
      assert.deepEqual(queries,[topic,'What did it carry?\n'+topic,'它们有什么关系？\n'+topic,'Indigo Reef','Why?']);
      assert.equal(model.embeddings.filter(b=>b[0].taskType==='RETRIEVAL_DOCUMENT').length,1);
      assert.equal(model.quotes,5);
      assert.equal(model.calls,5);
      assert.equal((await usage(u)).length,5);
      await page.context().close();
    });
    await test('no browser dictation uses bounded audio context without indexing or regenerating placeholder text',async()=>{
      const u=await account(1000),page=await screen(u,390);
      await page.evaluate(content=>{
        window.replaceBook({content});
        window.SpeechRecognition=window.webkitSpeechRecognition=undefined;
        Object.defineProperty(navigator,'mediaDevices',{value:{getUserMedia:async()=>({getTracks:()=>[{stop(){window.released=true;}}]})}});
        window.MediaRecorder=class {
          constructor(stream){this.stream=stream;}
          start(){this.state='recording';}
          stop(){
            this.state='inactive';
            this.ondataavailable({data:new Blob(['offline-audio'])});
            this.onstop();
          }
        };
      },syntheticSource);
      const pending=page.waitForRequest(r=>r.url().endsWith('/api/chat/send'));
      await page.getByTitle('Voice Input',{exact:true}).click();
      await page.getByTitle('Stop Recording',{exact:true}).click();
      const payload=(await pending).postDataJSON();
      await page.getByText('89 credits used',{exact:true}).waitFor();
      assert.equal(model.embeddings.length,0);
      assert.equal((payload.contents[1].parts[0].text.match(/\[Excerpt /g)||[]).length,8);
      assert.ok(payload.contents[1].parts[0].text.length<10500);
      assert.equal(payload.contents.at(-1).parts[0].inlineData.mimeType,'audio/webm');
      assert.equal(await page.getByTitle('Regenerate',{exact:true}).count(),0);
      assert.equal(await page.evaluate(()=>!!window.released),true);
      await page.getByTitle('Edit',{exact:true}).click();
      assert.equal(await page.locator('textarea').inputValue(),'');
      await button(page,'Cancel').click();
      const next=await ask(page,'Why?');
      assert.ok(!JSON.stringify(next).includes('inlineData'));
      assert.equal(model.embeddings.at(-1)[0].content.parts[0].text,'Why?');
      assert.equal(model.calls,2);
      await page.context().close();
    });
    await test('concurrent first questions in two tabs wait for one document index',async()=>{
      const u=await account(1000),first=await screen(u,1366),second=await screen(u,390,first.context());
      let resume;
      model.pauseVector=new Promise(resolve=>{resume=resolve;});
      const jobs=[ask(first,'First tab'),ask(second,'Other tab')];
      try {
        await waitFor(()=>model.embeddings.length>0);
        await Promise.all([first,second].map(p=>p.getByText('Searching the book…').waitFor()));
        await first.waitForFunction(async()=> (await navigator.locks.query()).pending.some(l=>l.name.startsWith('decodebook-chat-')));
      } finally {resume();}
      await Promise.all(jobs);
      assert.equal(model.embeddings.filter(b=>b[0].taskType==='RETRIEVAL_DOCUMENT').length,1);
      assert.equal(model.embeddings.filter(b=>b[0].taskType==='RETRIEVAL_QUERY').length,2);
      assert.equal(model.calls,2);
      assert.equal((await usage(u)).length,2);
      await first.context().close();
    });
    assert.deepEqual(errors,[]);
  } catch (err) {
    for (const c of browser.contexts()) for (const page of c.pages()) {
      console.error('Last visible fixture', (await visibleText(page)).slice(0,540),errors.slice(-3));
      await picture(page,'failed-'+page.viewportSize().width);
    }
    throw err;
  } finally { await browser.close(); }
  if(process.argv.includes('--synthetic-books')) {
    const {syntheticBookImports}=await import('./chat-retrieval/books.mjs');
    await test('offline EPUB and PDF import, local reopen, and second-device restore',()=>syntheticBookImports(assetDir));
  }
}
