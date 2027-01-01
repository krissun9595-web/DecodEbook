// Offline Chromium. Relay the real hook's HTTP traffic to the same Worker and
// disposable database as tests/ai-cost.mjs. Never open an external page.
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { chromium } from 'playwright-core';

const entry=`
import React from 'react';
import {createRoot} from 'react-dom/client';
import {useChatTurn} from './components/useChatTurn';
import {configureBookIndexSync} from './utils/bookIndexConfig';
const {owner,bookId,prepared}=window.fixture;
configureBookIndexSync(false,prepared);
const content='The blue lighthouse sends a signal. '.repeat(prepared ? 4200 : 3600);
const file={content,isText:true,mimeType:'text/plain',sourceHash:'rev1'};
const session={source:{bookId,hash:'rev1',extractor:'text'},searchText:content};
function Screen(){
  const [messages,set]=React.useState([]);
  const turn=useChatTurn({owner,title:'Synthetic',bookId,session,file,messages,activeId:'active',
    mode:'premium',visible:true,refreshBalance:async()=>{},onAnswer:(a,b)=>{
      set(prev=>[...prev,{role:'user',text:a.question},b]);
    }});
  return <><button disabled={!!turn.busy} onClick={()=>{
    void turn.request(messages.length?'What is the signal?':'Where is the lighthouse?');
    void turn.request('double click');
  }}>Ask</button><output>{turn.notice||JSON.stringify(messages)}</output></>;
}
createRoot(document.getElementById('r')).render(<Screen/>);`;

async function source(){
  return (await build({stdin:{contents:entry,loader:'tsx',resolveDir:process.cwd()},
    define:{'process.env.NODE_ENV':'"production"'},bundle:true,platform:'browser',write:false,
    plugins:[{name:'offline',setup(b){
      b.onResolve({filter:/\/(supabase|gemini)$/},args=>({path:args.path,namespace:'offline'}));
      b.onLoad({filter:/.*/,namespace:'offline'},()=>({contents:`
        export const getSession=async()=>({access_token:window.fixture.owner,user:{id:window.fixture.owner}});
        export const getSupabase=()=>null;
        export const resolveModel=()=>window.fixture.model;
        export const usesPersonalChatKey=()=>false;
        export const sendPersonalChat=()=>{throw Error('Unexpected personal route')};`}));
    }}]})).outputFiles[0].contents;
}

export async function exerciseBrowser({owner,bookId,prepared,model,call,fillBudget,observed=true}){
  const script=await source();
  const browser=await chromium.launch({headless:true,executablePath:process.env.QA_CHROME});
  try {
    const page=await browser.newPage({serviceWorkers:'block'});
    page.setDefaultTimeout(8000);
    const errors=[],requests=[];
    let blocked=false;
    page.on('pageerror',error=>errors.push(error));
    await page.addInitScript(f=>{window.fixture=f},{owner,bookId,prepared,model});
    await page.route('**/*',async r=>{
      try {
        const req=r.request(),url=new URL(req.url());
        assert.equal(url.origin,'https://reader.invalid');
        if (url.pathname==='/') return r.fulfill({contentType:'text/html',body:'<div id="r"></div><script src="/hook.js"></script>'});
        if (url.pathname==='/hook.js') return r.fulfill({contentType:'application/javascript',body:Buffer.from(script)});
        assert.match(url.pathname,/^\/api\/(chat\/(embeddings|quote|send)|book-preparation\/(manifest|block|query))$/);
        const path=url.pathname.slice(5),body=req.postDataJSON(),headers=req.headers();
        assert.equal(headers.authorization,'Bearer '+owner);
        const sent=headers['x-db-retrieval'];
        const {code,data,hint}=await call(owner,path,body,sent);
        requests.push({path,task:body.task,sent,hint,code});
        assert.equal(code,blocked && ['chat/embeddings','book-preparation/query'].includes(path)?429:200);
        if(sent)assert.ok(!req.postData().includes(sent));
        return r.fulfill({status:code,json:data,headers:hint?{'X-Db-Retrieval':hint}:{}});
      } catch(error){errors.push(error);await r.abort();}
    });
    await page.goto('https://reader.invalid/');
    const tokens=[];
    let charged=0;
    for(let turn=0;turn<2;turn++){
      const first=requests.length;
      await page.locator('button').click();
      await page.waitForFunction(n=>{const text=document.querySelector('output').textContent;
        return !text.startsWith('[')||JSON.parse(text).length===n},(turn+1)*2);
      if(errors.length)throw errors[0];
      const lines=await page.locator('output').textContent();
      assert.ok(lines.startsWith('['),JSON.stringify({lines,requests}));
      const result=JSON.parse(lines).at(-1);
      assert.equal(result.text,'public result');assert.ok(result.charged>0);charged+=result.charged;
      const current=requests.slice(first);
      const search=current.filter(x=>['chat/embeddings','book-preparation/query'].includes(x.path));
      const legacy=search.filter(x=>x.task==='document');
      if(!prepared&&!turn)assert.ok(legacy.length>=2,'first use requires multiple batches');
      else assert.equal(legacy.length,0);
      assert.equal(search.length,legacy.length+1);assert.equal(search[0].sent,undefined);
      const token=search[0].hint;
      if(observed){
        assert.ok(token && !tokens.includes(token));tokens.push(token);
      }else{
        assert.ok(current.every(x=>x.hint===undefined && x.sent===undefined));
      }
      assert.ok(search.every((x,i)=>x.hint===token && (!i||x.sent===token)));
      assert.deepEqual(current.filter(x=>x.path==='chat/quote').map(x=>x.sent),[token]);
      assert.deepEqual(current.filter(x=>x.path==='chat/send').map(x=>x.sent),[undefined]);
      assert.ok(current.filter(x=>x.path!=='chat/embeddings'&&x.path!=='chat/quote').every(x=>!x.sent));
      assert.ok(current.every(x=>!x.hint||search.includes(x)));
    }
    const before=requests.length;
    fillBudget();
    blocked=true;
    await page.locator('button').click();
    await page.getByText(/daily limit of 200 book searches.*No credits used/).waitFor();
    assert.equal(requests.filter(x=>x.code===429).length,1);
    assert.equal(requests.slice(before).filter(x=>['chat/quote','chat/send'].includes(x.path)).length,0);
    const persisted=await page.evaluate(async()=>{
      const db=await new Promise((ok,no)=>{const req=indexedDB.open('decodebook-chat-index-v1');
        req.onsuccess=()=>ok(req.result);req.onerror=no});
      const items=await new Promise((ok,no)=>{const req=db.transaction('vectors').objectStore('vectors').getAll();
        req.onsuccess=()=>ok(req.result);req.onerror=no});
      db.close();
      return {count:items.length,text:JSON.stringify([items,localStorage,sessionStorage,document.body.textContent])};
    });
    assert.ok(persisted.count>0);
    for(const token of tokens)assert.ok(!persisted.text.includes(token));
    assert.deepEqual(errors,[]);
    return {charged,attempts:requests.filter(x=>x.hint).length};
  } finally {await browser.close();}
}
