// Offline test of the real reader, IndexedDB, browser locks and translation client.
// A fresh browser profile, local source and synthetic answers only. No external requests.
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { build } from 'esbuild';
import { chromium } from 'playwright-core';
import { assertNeutralCopy } from '../scripts/product-copy.mjs';

const assets=process.argv.find(x=>x.startsWith('--assets='))?.slice(9) || '.wrangler/book-053-dist';
const css=readFileSync(join(assets,'assets',readdirSync(join(assets,'assets')).find(n=>/^index-.*\.css$/.test(n))),'utf8');
const app=(await build({
  stdin:{loader:'tsx',resolveDir:process.cwd(),contents:`
    import React,{useState} from 'react';
    import {createRoot} from 'react-dom/client';
    import {AudioBook} from './components/AudioBook';
    import {configureDeliveryChecks} from './utils/deliveryConfig';
    import {setGenerationMode} from './services/gemini';
    configureDeliveryChecks(true);
    setGenerationMode('balanced');
    const content = 'Chapter One\\n\\n'+Array.from({length:95},(_,i)=>
      'Observation '+(i+1)+' at the pier measured the tide against a post on the sheltered side of the lighthouse.').join('\\n\\n');
    const fileContext={isText:true,mimeType:'text/plain',sourceHash:'same-version',content};
    const chapter={id:1,title:'Chapter One',sourceStart:0,sourceEnd:content.length};
    const allChapters=[chapter];
    const initial={theme:'cyber',targetLanguage:'Original',textSize:'base',lineHeight:'normal',inkLine:'full',highlightColor:'indigo',letterSpacing:'normal',textAlign:'auto',font:'Inter'};
    function Reader(){
      const [settings,change]=useState(initial);
      const [paused,pause]=useState(true);
      window.blockReader=pause;
      window.mode=value=>{setGenerationMode(value);change(previous=>({...previous}));};
      window.language=lang=>change(v=>({...v,targetLanguage:lang}));
      return <AudioBook owner="reader" translationPaused={paused} chapter={chapter} allChapters={allChapters} fileContext={fileContext} bookId="same-book" bookTitle="Pier" settings={settings} onSettingsUpdate={change}/>;
    }
    createRoot(document.querySelector('main')).render(<Reader/>);
  `},
  define:{'process.env.NODE_ENV':'"production"'},bundle:true,write:false,platform:'browser',jsx:'automatic',loader:{'.css':'empty'},
  plugins:[{name:'test-account',setup(b){
    b.onResolve({filter:/\/supabase$/},()=>({path:'supabase',namespace:'mock'}));
    b.onLoad({filter:/.*/,namespace:'mock'},()=>({contents:`
      export const getSession=async()=>({access_token:'local',user:{id:'reader'}});
      export const getUser=async()=>({id:'reader'}),getSupabase=()=>null;
      export const fetchCreditLedger=async()=>[],logUsage=()=>{window.browserDebit=true};
      export const fetchGenFileFromCloud=async()=>null,uploadGenFileToCloud=async()=>false;
      export const getSyncedFileMeta=async()=>null,uploadSidecar=async()=>false,fetchSidecar=async()=>null;
      export const uploadFigureToCloud=async()=>false,fetchFigureFromCloud=async()=>null;
    `}));
  }}],
})).outputFiles[0].contents;
if (process.argv.includes('--compile-only')) {
  console.log('PASS reader fixture compiled');process.exit(0);
}
const browser=await chromium.launch({headless:true,executablePath:process.env.QA_CHROME});
const context=await browser.newContext({viewport:{width:1366,height:830},locale:'en-US',reducedMotion:'reduce'});
const sent=[],errors=[];
let interceptNext;
const pages=[];
const start='https://reader.invalid';
try {
  await context.route('**/*',async r=>{
    const req=r.request(),url=new URL(req.url());
    if (url.origin!==start) return r.abort();
    if(url.pathname==='/')return r.fulfill({contentType:'text/html',body:'<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/ui.css"><main style="height:800px;width:1120px"></main><script src="/ui.js"></script>'});
    if(url.pathname==='/ui.css')return r.fulfill({contentType:'text/css',body:css});
    if(url.pathname==='/ui.js')return r.fulfill({contentType:'application/javascript; charset=utf-8',body:Buffer.from(app)});
    const ultra=url.pathname.startsWith('/api/gemini/') && url.pathname.endsWith(':generateContent');
    if(!ultra && url.pathname!=='/api/llm/generate')return r.abort();
    const h=req.headers();
    const data=req.postDataJSON();
    const prompt=JSON.parse(data.contents[0].parts[0].text.slice(7));
    const batch=JSON.parse(prompt.v.batchJson);
    sent.push({id:h['x-db-usage-id'],session:h['x-db-session'],purpose:h['x-db-purpose'],book:h['x-db-book'],batch,ultra});
    if (interceptNext) { const stop=interceptNext;interceptNext=undefined;await stop(); }
    await new Promise(ok=>setTimeout(ok,70));
    const text=JSON.stringify(batch.map((s,i)=>({id:s.id,translation:'Traduction locale '+(i+1)})));
    if(ultra)return r.fulfill({json:{candidates:[{content:{role:'model',parts:[{text}]},finishReason:'STOP'}],
      usageMetadata:{promptTokenCount:100,candidatesTokenCount:80,totalTokenCount:180}}});
    return r.fulfill({json:{text,
      usage:{prompt_tokens:100,completion_tokens:80,total_tokens:180}}});
  });
  const ready=p=>p.waitForFunction(()=>typeof window.language==='function' && document.body.innerText.includes('Observation 1 '),undefined,{timeout:6500});
  const set=(p,lang)=>p.evaluate(l=>window.language(l),lang);
  const translated=p=>p.waitForFunction(()=>document.body.innerText.includes('Traduction locale'),undefined,{timeout:9000});
  for(let i=0;i<2;i++){
    const page=await context.newPage();
    page.on('pageerror',error=>errors.push(error.message));
    pages.push(page);
    await page.goto(start+'/');
    await ready(page);
  }
  assert.equal(sent.length,0);
  await Promise.all(pages.map(page=>set(page,'French')));
  await pages[0].waitForTimeout(600);
  assert.equal(sent.length,0,'covered pages must not start paid work');
  console.log('PASS a reader covered by account or settings does not spend on translation');
  await Promise.all(pages.map(page=>page.evaluate(()=>window.blockReader(false))));
  await Promise.all(pages.map(translated));
  const first=sent.length;
  assert.ok(first>1,'fixture must exercise more than one paid batch');
  assert.equal(new Set(sent.map(c=>c.session)).size,1);
  assert.equal(new Set(sent.map(c=>c.id)).size,first);
  assert(sent.every(c=>c.purpose==='page'&&c.book==='Pier'));
  const originals=sent.flatMap(c=>c.batch.map(i=>i.text));
  assert.equal(new Set(originals).size,originals.length);
  assert(!originals.join(' ').includes('Observation 95 '));
  console.log('PASS two tabs opened the same book page, one translation session,',first,'batches,',originals.length,'unique sentences');
  await pages[0].reload();
  await ready(pages[0]);
  await pages[0].evaluate(()=>window.blockReader(false));
  await set(pages[0],'French');await translated(pages[0]);
  await set(pages[1],'Original');
  await pages[1].waitForFunction(()=>!document.body.innerText.includes('Traduction locale'),undefined,{timeout:4000});
  await set(pages[1],'French');await translated(pages[1]);
  await pages[0].waitForTimeout(450);
  assert.equal(sent.length,first);
  // An account panel or a background tab can interrupt a page between paid
  // batches. Hold the first response so the pause is deterministic.
  const resumeGroups=[];
  for (const [language,scenario] of [['German','account'],['Italian','visibility'],['Spanish','change-mode']]){
    const begin=sent.length;
    const tag=Promise.withResolvers(),allow=Promise.withResolvers();
    const page=pages[0];
    const pause=async covered=>page.evaluate(async ({covered,scenario})=>{
      if(scenario!=='visibility')window.blockReader(covered);
      else {
        Object.defineProperty(document,'hidden',{configurable:true,value:covered});
        document.dispatchEvent(new Event('visibilitychange'));
      }
      await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
    },{covered,scenario});
    interceptNext=async()=>{tag.resolve();await allow.promise};
    try {
      await set(page,language);
      await Promise.race([tag.promise,page.waitForTimeout(5500).then(()=>{throw Error('missing first batch')})]);
      await pause(true);
    } finally { allow.resolve(); }
    await page.waitForTimeout(500);
    assert.equal(sent.length-begin,1,'covered reader dispatched a new batch');
    if(scenario==='change-mode')await page.evaluate(()=>window.mode('premium'));
    await pause(false);
    await translated(page);
    const resumed=sent.slice(begin);
    const groups=new Set(resumed.map(row=>row.session));
    const phrases=resumed.flatMap(row=>row.batch.map(item=>item.text));
    assert.deepEqual(phrases,originals);
    assert.equal(new Set(resumed.map(row=>row.id)).size,first);
    assert.ok(resumed.every(row=>row.purpose==='page'&&row.session.startsWith('Translation#')));
    console.log('RESUME',scenario,'batches',resumed.length,'sessions',groups.size,'unique sentences',new Set(phrases).size);
    if(scenario==='change-mode'){
      assert.equal(groups.size,2,'a mode change must not attach new work to an earlier mode');
      assert.equal(resumed[0].ultra,false);assert.ok(resumed.slice(1).every(row=>row.ultra));
    }else assert.equal(groups.size,1,'same page split into two History groups after '+scenario);
    resumeGroups.push(...groups);
  }
  assert.equal(new Set([sent[0].session,...resumeGroups]).size,5,'a different language or mode must get a fresh group');
  console.log('PASS same-page recovery preserves a group, a change of mode starts a new one, no delivered sentences repeated');
  assert.deepEqual(errors,[]);
  for (const page of pages) {
    assertNeutralCopy(await page.locator('body').innerText(),'reader');
    assert.equal(await page.evaluate(()=>Boolean(window.browserDebit)),false);
  }
  console.log('PASS reload and re-open reuse stored translations, no prefetch and no client-side debit');
} catch(error) {
  console.error('Synthetic reader diagnostics',errors.slice(0,3),sent.map(t=>[t.purpose,t.batch.length]));
  for(const page of pages)console.error((await page.locator('body').innerText()).slice(0,275));
  throw error;
} finally { await browser.close(); }
