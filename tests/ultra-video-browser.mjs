// Offline interaction tests use the same SDK, Worker, and ledger as the
// app. Synthetic MP4 is fed through the real browser decoder.
import assert from 'node:assert/strict';
import {existsSync,readFileSync,readdirSync} from 'node:fs';
import {build} from 'esbuild';
import {chromium} from 'playwright-core';
const app=`
import React from 'react';
import {createRoot} from 'react-dom/client';
import {VideoSummary} from './components/VideoSummary';
import {configureDeliveryChecks} from './utils/deliveryConfig';
import {setCurrentBook,setGenerationMode} from './services/gemini';
import {fetchUserTier} from './services/stripe';
import {ULTRA_VIDEO_FORMAT} from './services/pricing';
configureDeliveryChecks(true);
setCurrentBook('Local test');
const root=createRoot(document.querySelector('#root'));
window.files=new Map();
fetchUserTier().then(tier=>{
  window.show=(chapterId=1,mode='premium')=>{
    const chapter={id:chapterId,title:'Local fixture',content:'Test only.'};
    setGenerationMode(mode);
    root.render(<VideoSummary chapter={chapter} allChapters={[chapter]}
      fileContext={{isText:true,content:'Test only.'}} bookId="local-test" bookTitle="Local test"
      ultraOwner={tier.ultraVideoPreview===ULTRA_VIDEO_FORMAT ? window.owner : undefined}/>);
  };
  window.show();
});
`;
const replacements={
  supabase:`export const getSession=async()=>({access_token:'local-only',user:{id:window.owner}}),getUser=async()=>null,logUsage=()=>{throw Error('Unexpected client debit')},getSupabase=()=>null;`,
  fileCache:`export const buildCacheKey=(...parts)=>parts.join(':'),saveFile=async (key,blob,metadata)=>{window.files.set(key,{blob,metadata})},getFile=async key=>window.files.get(key);`,
  figureSync:`export const getFileOrCloud=async key=>window.files.get(key) || null;`,
  analytics:"export const trackGeneration=()=>{},trackError=()=>{},trackShare=()=>{};",
};
export async function browserChecks({isolated,owner,provider,rows,holds,balance,format}) {
  const code=(await build({stdin:{resolveDir:process.cwd(),loader:'tsx',contents:app},platform:'browser',format:'iife',
    bundle:true,outdir:'ignored',write:false,define:{'process.env.NODE_ENV':'"production"'},
    plugins:[{name:'local',setup(b){
      b.onResolve({filter:/\/(supabase|fileCache|figureSync|analytics)$/},a=>({path:a.path.split('/').pop(),namespace:'mock'}));
      b.onLoad({filter:/.*/,namespace:'mock'},a=>({contents:replacements[a.path]}));
    }}]})).outputFiles[0].text;
  const dir=['.wrangler/book-053-dist/assets','dist/assets'].find(x=>existsSync(x));
  const css=dir?readFileSync(dir+'/'+readdirSync(dir).find(x=>/^index-.*\.css$/.test(x)),'utf8'):'';
  const browser=await chromium.launch({headless:true,executablePath:process.env.QA_CHROME});
  try {
    for(const mobile of [false,true]){
      let release;
      const waiting=new Promise(resolve=>{release=resolve;});
      let attempts=0;
      const controlled=async (...args)=>{
        if(args[0]==='/v1beta/interactions'){
          attempts++;
          if(mobile && attempts===1) return Response.json({}, {status:429});
          await waiting;
        }
        return provider(...args);
      };
      await isolated(mobile?'mobile manual resume and playback with no new scene fee':'desktop double-click, leave and reopen, playback and owner-specific cache',{provider:controlled},async w=>{
        const page=await browser.newPage({serviceWorkers:'block',viewport:mobile?{width:375,height:625}:{width:1100,height:750}});
        page.setDefaultTimeout(8000);
        const errors=[],seen=[];
        page.on('pageerror',e=>errors.push(e));
        try {
          await page.route('**/*',async r=>{
            const req=r.request(), u=new URL(req.url());
            if(u.origin!=='https://test.invalid')return r.abort();
            if(u.pathname==='/')return r.fulfill({contentType:'text/html',body:'<!doctype html><html><head></head><body><div id="root" style="height:90vh"></div></body></html>'});
            if(!u.pathname.startsWith('/api/'))return r.abort();
            const path=u.pathname.slice(5);
            seen.push(path);
            try {
              assert.equal(req.headers().authorization,'Bearer local-only');
              const h=Object.fromEntries(Object.entries(req.headers()).filter(([k])=>k.startsWith('x-db-')));
              const response=await w.request(path,req.postData()?req.postDataJSON():undefined,h);
              return r.fulfill({status:response.status,contentType:response.headers.get('content-type'),body:Buffer.from(await response.arrayBuffer())});
            } catch(e) { errors.push(e);return r.abort(); }
          });
          await page.goto('https://test.invalid/');
          await page.evaluate(id=>{window.owner=id;},owner);
          if(css)await page.addStyleTag({content:css});
          await page.addScriptTag({content:code});
          const action=page.locator('button.btn-action');
          const note=page.locator('p[role="status"]');
          const waitForLabel=label=>action.filter({hasText:label}).waitFor();
          const layout=async stage=>{
            assert(await page.evaluate(()=>[document.querySelector('.btn-action'),document.querySelector('p[role=status]')].every(
              el=>el.getBoundingClientRect().right<=innerWidth+1&&el.getBoundingClientRect().left>=0&&el.scrollWidth<=el.clientWidth+1)));
            assert.doesNotMatch(await page.locator('#root').innerText(),/gemini|omni|veo|seedance|google|dreamina|videoUltra/i);
            const dir=process.env.VIDEO_QA_SCREENSHOTS || process.argv.find(a=>a.startsWith('--screenshots='))?.slice(14);
            if(dir)await page.screenshot({animations:'disabled',
              path:dir+'/ultra-'+stage+'-'+(mobile?'mobile':'desktop')+'.png'});
          };
          await waitForLabel('INITIATE');
          assert.match(await note.innerText(),/8 seconds · 720p · Ambient sound · 285 credits to render/);
          assert.match(await note.innerText(),/new scene description uses extra credits/i);
          await layout('offer');
          await action.evaluate(el=>{el.click();el.click();});
          if(mobile) {
            await waitForLabel('RESUME');
            assert.equal(await balance(),498);
            assert.equal(await holds(),0);
            assert.equal(attempts,1);
            assert.match(await note.innerText(),/No extra credits for your saved description/);
            await layout('resume');
            await action.click();
          }
          await waitForLabel('RENDERING');
          assert(await action.isDisabled());
          assert.match(await note.innerText(),/Keep this tab open/);
          await layout('rendering');
          if(!mobile){
            await page.evaluate(()=>window.show(2));
            await waitForLabel('INITIATE');
            await page.evaluate(()=>window.show(1));
            await waitForLabel('RENDERING');
            assert(await action.isDisabled());
          }
          release();
          await page.waitForFunction(()=>Number.isFinite(document.querySelector('video')?.duration));
          await waitForLabel('REGENERATE');
          assert.match(await note.innerText(),/new scene description uses extra credits/i);
          const metadata=await page.locator('video').evaluate(async v=>{
            v.muted=true;
            await v.play();
            return [v.duration,v.videoWidth,v.videoHeight];
          });
          await page.waitForFunction(()=>document.querySelector('video').currentTime>0.1);
          await page.locator('video').evaluate(v=>v.pause());
          assert.deepEqual(metadata,[8,1280,720]);
          await layout('result');
          await page.evaluate(()=>window.show(1,'balanced'));
          await page.getByText(/5 seconds · 720p · Ambient sound · 195 credits/).waitFor();
          await waitForLabel('INITIATE');
          assert.equal(await page.locator('video').count(),0);
          await page.evaluate(()=>window.show());
          await waitForLabel('REGENERATE');
          await page.waitForFunction(()=>Number.isFinite(document.querySelector('video')?.duration));
          assert.equal(await page.locator('video').evaluate(v=>v.duration),8);
          assert.equal(seen.filter(path=>path.endsWith(':generateContent')).length,1);
          assert.equal(seen.filter(path=>path==='video/ultra').length,mobile?2:1);
          const saved=await page.evaluate(()=>[...window.files.keys()]);
          assert.equal(saved.length,2);
          assert(saved.every(key=>key.endsWith(':'+format+':'+owner)));
          const charged=await rows();
          assert.deepEqual(charged.map(x=>[x.action,x.credits_cost,x.book_title]),[['videoPrompt',2,'Local test'],['videoUltra',285,'Local test']]);
          assert.equal(await balance(),213);
          assert.equal(await holds(),0);
          assert.deepEqual(errors,[]);
        } catch (error) {
          console.error('Scenario',mobile?'mobile':'desktop',seen,errors.map(e=>e.message.slice(0,120)),(await page.locator('#root').innerText()).slice(-230));
          throw error;
        } finally {release();await page.close();}
      });
    }
  } finally {await browser.close();}
}
