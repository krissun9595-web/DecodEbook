// Render both landing copy variants and the built help pages without live
// analytics, storage, authentication, browser extensions or external assets.
import assert from 'node:assert/strict';
import { mkdir, readFile, readdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { build } from 'esbuild';
import { chromium } from 'playwright-core';
import { assertNeutralCopy } from '../../scripts/product-copy.mjs';

const option=name=>process.argv.find(arg=>arg.startsWith('--'+name+'='))?.split('=')[1];
const assets=resolve(option('assets') || 'dist');
const shots=option('screenshots');
const base='https://help.invalid';
const css=(await readdir(join(assets,'assets'))).find(f=>/^index-.*\.css$/.test(f));
const app=await build({
  stdin:{contents:`
    import { createRoot } from 'react-dom/client';
    import { LandingPage } from './components/LandingPage';
    const noop=()=>{};
    createRoot(document.getElementById('root')).render(<LandingPage variant={location.search==='?a'?'A':'I'}
      onEnterApp={noop} onSignIn={noop} onSignUp={noop} />);
  `,loader:'tsx',resolveDir:process.cwd()},
  bundle:true,write:false,platform:'browser',format:'esm',jsx:'automatic',loader:{'.css':'empty'},
  define:{'process.env.NODE_ENV':'"production"'},
});
const docs=['/about','/privacy','/faq','/docs/core-vs-ultra'];
const pages=new Map(await Promise.all(docs.map(async p=>[p,await readFile(join(assets,p+'.html'),'utf8')])));
if(process.argv.includes('--bundle-only')) {
  console.log('Offline landing fixture and four built help pages ready.');
  process.exit(0);
}
if(shots) await mkdir(shots,{recursive:true});
const browser=await chromium.launch({headless:true,executablePath:process.env.QA_CHROME});
const failures=[];
try {
  for(const width of [320,390,768,1366]) {
    const context=await browser.newContext({viewport:{width,height:width<700?780:900},locale:'en-US',
      serviceWorkers:'block',reducedMotion:'reduce'});
    await context.routeWebSocket('**/*',socket=>socket.close());
    await context.route('**/*',route=>{
      const url=new URL(route.request().url()),p=url.pathname;
      if(url.origin!==base) return route.abort();
      if(pages.has(p)) return route.fulfill({contentType:'text/html',body:pages.get(p)});
      if(p==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/landing.css"><body class="bg-void-0 text-zinc-200"><div id="root"></div><script type="module" src="/landing.js"></script>'});
      if(p==='/landing.css')return route.fulfill({contentType:'text/css',path:join(assets,'assets',css)});
      if(p==='/landing.js')return route.fulfill({contentType:'application/javascript',body:app.outputFiles[0].text});
      if(p==='/decodebook-logo.png')return route.fulfill({contentType:'image/png',path:join(assets,'decodebook-logo.png')});
      if(p==='/api/t')return route.fulfill({status:204});
      return route.abort();
    });
    const page=await context.newPage();
    page.setDefaultTimeout(10000);
    page.on('pageerror',error=>failures.push(error.message.slice(0,140)));
    const shot=async name=>{
      if(shots && (width===390||width===1366))await page.screenshot({path:join(shots,name+'-'+width+'.png'),animations:'disabled'});
    };
    const body=()=>page.locator('body').innerText();
    const fits=async name=>assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),
      name+' overflows at '+width);
    try {
      await page.goto(base+'/docs/core-vs-ultra');
      assertNeutralCopy(await body(),'Compare');
      assert.match(await body(),/daily limit/);
      await fits('Compare');
      await page.locator('a[href="/faq#chat-history"]').click();
      await page.waitForURL('**/faq#chat-history');
      const faq=await body();
      assertNeutralCopy(faq,'FAQ');
      assert.match(faq,/Older chats without a verified account/);
      assert.match(faq,/does not use your content to train its own models/);
      assert.match(faq,/AI providers process your content under their own terms/);
      assert.match(faq,/all searchable text in sections/);
      assert.match(faq,/separate daily limits for each account and for the service/);
      assert.match(faq,/reset at 00:00 UTC/);
      assert.ok(await page.locator('#chat-history').evaluate(el=>el.getBoundingClientRect().top>=document.querySelector('header').offsetHeight));
      await fits('FAQ');
      await shot('chat-history-help');
      await page.goto(base+'/about');
      assertNeutralCopy(await body(),'About');
      assert.match(await body(),/searchable text in sections/i);
      await fits('About');
      await page.locator('a[href="/privacy#book-search"]').click();
      await page.waitForURL('**/privacy#book-search');
      assert.ok(await page.locator('#book-search').evaluate(el=>el.getBoundingClientRect().top>=document.querySelector('header').offsetHeight));
      const privacy=await body();
      for(const phrase of ['first two million characters','personal AI key','selected passages','previous question',
        'recent chat','account code that changes daily','without a verified account','their own terms']) {
        assert.ok(privacy.includes(phrase),'Missing disclosure '+phrase);
      }
      await fits('Privacy');
      await shot('book-search-help');

      await page.goto(base+'/?a');
      const training=page.getByText('Model training',{exact:true});
      await training.waitFor({state:'attached'});
      await training.evaluate(el=>el.scrollIntoView({block:'center'}));
      const classic=await body();
      assert.match(classic,/do not use your content to train our own models/);
      assert.match(classic,/send text in sections/);
      assert.match(classic,/selected passages/);
      assertNeutralCopy(classic,'Landing A');
      await page.goto(base+'/?i');
      const card=page.locator('#f-extra-sync p').filter({hasText:'Providers set their own terms'});
      await card.waitFor({state:'attached'});
      const size=await card.evaluate(p=>[p.scrollHeight,p.clientHeight]);
      assert.ok(size[1]>0 && size[0]<=size[1]+1,'Clipped privacy copy at '+width+'px '+JSON.stringify(size));
      const question=page.getByRole('button',{name:'Is my book private?',exact:true});
      await question.evaluate(el=>{el.scrollIntoView({block:'center'});el.click();});
      await page.locator('#f-extra-faq button[aria-expanded="true"]').filter({hasText:'Is my book private?'}).waitFor();
      const answer=page.locator('#f-extra-faq p').filter({hasText:'search index in your browser'});
      await answer.waitFor();
      const landing=await body();
      assert.match(landing,/send text in sections/);
      assert.match(landing,/selected passages/);
      assertNeutralCopy(landing,'Landing I');
      await shot('landing-book-search');
      console.log('PASS',width,'px, A/I, About, FAQ, Privacy and Compare');
    } catch(e) {
      failures.push(width+'px '+String(e.message).slice(0,270));
      await shot('failed-copy');
    } finally { await context.close(); }
  }
  assert.deepEqual(failures,[]);
} finally { await browser.close(); }
