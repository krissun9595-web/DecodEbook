// Offline UI and SDK against the actual Worker and temporary wallet. Only
// identity, saved files, analytics and the upstream responses are simulated.
import assert from 'node:assert/strict';
import {existsSync,readdirSync,readFileSync} from 'node:fs';
import {build} from 'esbuild';
import {chromium} from 'playwright-core';

const entry=`
import React from 'react';
import {createRoot} from 'react-dom/client';
import {VideoSummary} from './components/VideoSummary';
import {configureDeliveryChecks} from './utils/deliveryConfig';
import {setGenerationMode} from './services/gemini';
const chapter={id:1,title:'Local fixture',content:'Test only.'};
configureDeliveryChecks(true);
const root=createRoot(document.getElementById('root'));
window.changeMode=(mode)=>{
setGenerationMode(mode);
root.render(
  <VideoSummary chapter={chapter} allChapters={[chapter]} fileContext={{isText:true,content:'Test only.'}}
    bookId="local-test" bookTitle="Local test"/>);
};
window.changeMode('balanced');
`;
const substitutes={
  supabase:"export const getSession=async()=>({access_token:'local-only',user:{id:'fixture'}}),getUser=async()=>null,logUsage=()=>{throw Error('browser posting')},getSupabase=()=>null",
  fileCache:"export const saveFile=async key=>{window.saved.push(key)},getFile=async()=>null,buildCacheKey=(_book,_chapter,kind)=>kind;",
  figureSync:`export const getFileOrCloud=async key=>{
    if(key==='video'&&window.entry==='REGENERATE')return {blob:window.oldClip || new Blob(['old'],{type:'video/mp4'})};
    if(key==='video-prompt'&&window.entry==='RESUME'){
      if(window.expireScene) return null;
      return {blob:new Blob(['Paid scene'])};
    }
    return null;
  };`,
  analytics:"export const trackGeneration=()=>{},trackShare=()=>{},trackError=()=>{};"
};
export async function videoBrowser(){
  const code=(await build({stdin:{resolveDir:process.cwd(),contents:entry,loader:'tsx'},
    bundle:true,outdir:'ignored',write:false,platform:'browser',format:'iife',define:{'process.env.NODE_ENV':'"production"'},
    plugins:[{name:'local',setup(b){
      b.onResolve({filter:/\/(supabase|figureSync|fileCache|analytics)$/},args=>({path:args.path.split('/').pop(),namespace:'fixture'}));
      b.onLoad({filter:/.*/,namespace:'fixture'},args=>({contents:substitutes[args.path]}));
    }}]})).outputFiles[0].text;
  const dir=['.wrangler/book-053-dist/assets','dist/assets'].find(p=>existsSync(p));
  const cssName=dir && readdirSync(dir).find(x=>/^index-.*\.css$/.test(x));
  const css=cssName?readFileSync(dir+'/'+cssName,'utf8'):'';
  const browser=await chromium.launch({headless:true,executablePath:process.env.QA_CHROME});
  async function exercise({label,cash,charged,mobile,expireScene,availability,demo},call){
    const page=await browser.newPage({serviceWorkers:'block',viewport:mobile?{width:375,height:625}:{width:1100,height:750}});
    const errors=[],seen=[];
    page.on('pageerror',e=>errors.push(e));
    page.setDefaultTimeout(6000);
    try{
      await page.route('**/*',async r=>{
        const req=r.request(),u=new URL(req.url());
        if(u.origin!=='https://test.invalid')return r.abort();
        if(u.pathname==='/')return r.fulfill({contentType:'text/html',
          body:'<html><head></head><body><div id="root" style="height:90vh"></div></body></html>'});
        if(!u.pathname.startsWith('/api/'))return r.abort();
        const path=u.pathname.slice(5);
        seen.push(path);
        if(path==='seedance/download')return r.fulfill({body:demo||Buffer.alloc(2048),contentType:'video/mp4'});
        try{
          const h=Object.fromEntries(Object.entries(req.headers()).filter(([k])=>k.startsWith('x-db-')));
          if(path==='seedance/generate'||path==='seedance/poll') assert.equal(h['x-db-seconds'],'5');
          const response=await call(path,req.postData()?req.postDataJSON():undefined,h);
          return r.fulfill({status:response.status,body:await response.text(),contentType:'application/json'});
        }catch(e){ errors.push(e);return r.abort(); }
      });
      await page.goto('https://test.invalid/');
      await page.evaluate(label=>{
        window.entry=label;window.saved=[];
        const timer=window.setTimeout;
        window.setTimeout=(fn,ms,...args)=>timer(fn,ms===5000?1:ms,...args);
      },label);
      if(availability && label==='REGENERATE') {
        // A pre-existing local movie of a different length. No video service.
        await page.evaluate(encoded=>{
          window.oldClip=new Blob([Uint8Array.from(atob(encoded),c=>c.charCodeAt(0))],{type:'video/webm'});
        },readFileSync('public/part04.webm','base64'));
      }
      if(css) await page.addStyleTag({content:css});
      await page.addScriptTag({content:code});
      const button=page.locator('.btn-action').filter({hasText:label});
      await button.waitFor();
      const before=await page.locator('video').count()?await page.locator('video').getAttribute('src'):null;
      const note=page.locator('p[role="status"]');
      assert.match(await note.innerText(),/5 seconds · 720p · Ambient sound · 195 credits to render/);
      assert.match(await note.innerText(),label==='RESUME' ? /No extra credits for your saved description/ : /A new scene description uses extra credits/);
      const screenshots=process.env.VIDEO_QA_SCREENSHOTS || process.argv.find(a=>a.startsWith('--screenshots='))?.slice(14);
      const capture=async label=>{
        if(screenshots)await page.screenshot({path:screenshots+'/core-'+label+'-'+(mobile?'mobile':'desktop')+'.png',animations:'disabled'});
      };
      if(demo)await capture('offer');
      if(availability) {
        const action=page.locator('.btn-action');
        const layout=async()=>{
          const ok=await page.evaluate(()=>[document.querySelector('.btn-action'),document.querySelector('p[role=status]')].every(
            el=>el.getBoundingClientRect().right<=innerWidth && el.getBoundingClientRect().left>=0 && el.scrollWidth<=el.clientWidth+1));
          assert.equal(ok,true);
        };
        const snap=async stage=>{
          await layout();
          if(process.env.VIDEO_QA_SCREENSHOTS) await page.screenshot({animations:'disabled',
            path:process.env.VIDEO_QA_SCREENSHOTS+'/'+stage+'-'+label+'-'+(mobile?'mobile':'desktop')+'.png'});
        };
        await snap('core');
        await page.evaluate(()=>window.changeMode('premium'));
        await page.getByText(/Ultra video is unavailable for new clips/).waitFor();
        assert.equal(await action.isDisabled(),true);
        await action.evaluate(b=>b.click());
        assert.doesNotMatch(await note.innerText(),/195|340|seconds|veo\b|gemini|dreamina|seedance/i);
        await snap('unavailable');
        if(label==='REGENERATE'){
          assert(before);
          assert.equal(await page.locator('video').getAttribute('src'),before);
          await page.waitForFunction(()=>Number.isFinite(document.querySelector('video').duration));
          const duration=await page.locator('video').evaluate(async v=>{
            v.muted=true;
            await v.play();
            return v.duration;
          });
          await page.waitForFunction(()=>document.querySelector('video').currentTime>0.1);
          await page.locator('video').evaluate(v=>v.pause());
          assert(duration>5);
          const time='00:'+String(Math.floor(duration)).padStart(2,'0');
          assert((await page.locator('#root').innerText()).includes(time));
        }
        await page.evaluate(()=>window.changeMode('balanced'));
        await button.waitFor();
        if(before)assert.equal(await page.locator('video').getAttribute('src'),before);
        const resolution=page.getByRole('combobox',{name:'Video resolution'});
        await resolution.click();
        await page.getByRole('option',{name:'1080p'}).click();
        await page.getByText(/1080p is for saved clips only\. Select 720p/).waitFor();
        assert.equal(await action.isDisabled(),true);
        await action.evaluate(b=>b.click());
        if (label==='REGENERATE') {
          await page.waitForFunction(()=>Number.isFinite(document.querySelector('video')?.duration));
          assert.equal(await action.innerText(),'VIEW ONLY');
        }
        await snap('archived');
        await resolution.click();
        await page.getByRole('option',{name:'720p'}).click();
        await button.waitFor();
        assert(await button.isEnabled());
        assert.deepEqual(seen,[]);
        assert.deepEqual(errors,[]);
        return;
      }
      if(expireScene)await page.evaluate(()=>{window.expireScene=true;});
      // Two click events in one frame may only authorize one operation.
      await button.evaluate(b=>{b.click();b.click();});
      if(expireScene) {
        await page.getByText(/Saved scene unavailable/i).waitFor();
        assert.equal(await page.locator('.btn-action').filter({hasText:'INITIATE'}).count(),1);
        assert.deepEqual(seen,[]);
      }else if(!charged){
        const notice=page.getByRole('alert');
        await notice.waitFor({state:'visible'});
        const message=await notice.innerText();
        assert.match(message,/not enough credits/i);
        assert.match(message,new RegExp(String(cash)));
        assert.match(message,/195 credits/);
        assert.equal(message.includes('new scene'),label!=='RESUME');
        assert.doesNotMatch(message,/byteplus|seedance|veo\b|gemini|dreamina/i);
        assert(!seen.includes('seedance/generate'));
        assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
        if(label==='REGENERATE'){
          assert(before);
          assert.equal(await page.locator('video').getAttribute('src'),before);
          const dismiss=page.getByRole('button',{name:'Dismiss notice'});
          assert(await dismiss.isVisible());
          if(process.env.VIDEO_QA_SCREENSHOTS)await page.screenshot({path:process.env.VIDEO_QA_SCREENSHOTS+'/preserved-'+(mobile?'mobile':'desktop')+'.png'});
          await dismiss.click();
          assert.equal(await notice.count(),0);
          assert.equal(await page.locator('video').getAttribute('src'),before);
        }
      }else{
        await page.waitForFunction(()=>window.saved.includes('video'));
        assert.deepEqual(await page.evaluate(()=>window.saved),label==='RESUME'?['video']:['video-prompt','video']);
        assert.equal(seen.filter(x=>x==='seedance/generate').length,1);
        assert.equal(await page.getByRole('alert').count(),0);
        if(demo) {
          const control=name=>page.getByRole('button',{name,exact:true});
          const clip=page.locator('video');
          await page.waitForFunction(()=>Number.isFinite(document.querySelector('video')?.duration));
          assert.deepEqual(await clip.evaluate(v=>[v.duration,v.videoWidth,v.videoHeight,v.muted]),[5,1280,720,false]);
          const initial=[...seen];
          await control('Play').click();
          await page.waitForFunction(()=>document.querySelector('video')?.currentTime>0.15);
          assert.equal(await clip.evaluate(v=>v.captureStream().getAudioTracks().length),1);
          await control('Mute').click();
          assert.equal(await clip.evaluate(v=>v.muted),true);
          await control('Unmute').click();
          assert.equal(await clip.evaluate(v=>v.muted),false);
          await control('Pause').click();
          await capture('result');
          await clip.evaluate(v=>{v.currentTime=0;});
          await control('Play').click();
          await page.waitForFunction(()=>document.querySelector('video')?.currentTime>0.15);
          await control('Pause').click();
          assert.deepEqual(seen,initial);
        }
      }
      assert.deepEqual(errors,[]);
    }catch(error){
      console.error('Video case:',label,cash,seen,errors.map(e=>e.message.slice(0,110)),
        (await page.locator('#root').innerText()).slice(-280));
      throw error;
    }finally{await page.close();}
  }
  return {exercise,close:()=>browser.close()};
}
