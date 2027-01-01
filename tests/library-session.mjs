// No network or live user state. Exercise the real sync code with controlled storage and request timing.
import {build} from 'esbuild';
import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';
import {setTimeout as wait} from 'node:timers/promises';
const code = await build({
  stdin:{contents:`
    export {LibrarySession} from './services/librarySession';
    export {indexProgress} from './services/bookPreparation';
    export * from './services/bookSearchCache';
    export {findReusableEdition} from './services/librarySync';`, resolveDir:process.cwd()},
  platform:'node',format:'esm',bundle:true,write:false,
  plugins:[{name:'local-account',setup(b){
    b.onResolve({filter:/\/supabase$/},()=>({path:'client',namespace:'fixture'}));
    b.onLoad({filter:/.*/,namespace:'fixture'},()=>({contents:'export const getSupabase=()=>globalThis.db'}));
  }}],
});
const {LibrarySession,indexProgress,findReusableEdition,encodeVectors,decodeVectors,BOOK_INDEX_PROFILE} =
  await import('data:text/javascript;base64,'+Buffer.from(code.outputFiles[0].contents).toString('base64'));
const tasks=[];
const test=(name,fn)=>tasks.push([name,fn]);
const defer=()=>Promise.withResolvers();
const owner='one';
function book(id='book1',title='Same name',content='Text one') {
  return {book:{id,title,author:'Anon',chapters:[{id:1,title:'Start'}],bookmarks:[]},uploadDate:36,
    fileContext:{content,isText:true,mimeType:'text/plain',sourceKind:'text',sourceFileName:'same.txt'}};
}
const row=(id='book1',content='Text one', user_id=owner)=>({id,user_id,content,title:'Same name',author:'Anon',
  chapters:[{id:1,title:'Start'}],bookmarks:[],upload_date:36,mime_type:'text/plain;sourceKind=text',is_text:true});
const guide='builtin-welcome-guide';
const sessions=[];
function fixture(){
  const store=new Map();
  globalThis.localStorage={getItem:k=>store.get(k)||null,setItem:(k,v)=>store.set(k,v)};
  globalThis.window=new EventTarget();
  globalThis.document=new EventTarget();
  const state={store,actions:[],books:[],notes:[],positions:[],fail:new Set(),delay:null,cache:new Map(),seen:[],warnings:[]};
  globalThis.db={from(table){
    const req={table,kind:'read',scope:{},offset:0};
    return {
      select(){return this;},eq(key,v){req.scope[key]=v;return this;},
      in(key,v){req.scope[key]=v;return this;},order(){return this;},
      range(a,b){req.offset=a;req.limit=b-a+1;return this;},
      abortSignal(signal){req.signal=signal;return this;},
      upsert(body){req.kind='save';req.body=body;return this;},
      delete(){req.kind='delete';return this;},
      async then(resolve,reject){
        try {
          state.actions.push(req);
          if(state.delay)await state.delay(req);
          if(state.fail.has(table+':'+req.kind))return resolve({error:new Error('injected')});
          if(req.kind!=='read')return resolve({error:null});
          const data=table==='user_books'?state.books:table==='user_notebook'?state.notes:state.positions;
          resolve({data:structuredClone(data.slice(req.offset,req.limit?req.offset+req.limit:undefined)),error:null});
        }catch(e){reject(e);}
      }
    };
  }};
  state.ui={hydrate:item=>item,restore:async items=>items.map(item=>state.cache.get(item.book.id)||item),
    cache:async item=>state.cache.set(item.book.id,item),
    books:(items,positions)=>state.seen.push({items,positions}),
    warning:msg=>state.warnings.push(msg),notes:data=>{state.uiNotes=data;}};
  state.open=(uid=owner)=>{const s=new LibrarySession(uid,state.ui);sessions.push(s);return s;};
  state.writes=()=>state.actions.filter(req=>req.kind!=='read');
  state.retry=()=>window.dispatchEvent(new Event('online'));
  return state;
}
test('restoring 202 rows pages through owned books and preserves editions',async()=>{
  const f=fixture();
  f.books=Array.from({length:202},(_,i)=>row('id'+i,'body'+i));
  const s=f.open();await s.initial;
  assert.equal(s.library.length,203);
  assert.equal(s.library.at(-1).book.id,guide);
  assert.equal(f.actions.filter(a=>a.table==='user_books').length,3);
  assert.equal(f.writes().length,0);
});
test('the built-in guide explains the clip and both charges without a sync or a debit',async()=>{
  const f=fixture();
  const s=f.open();await s.initial;
  const [item]=s.library.filter(i=>i.book.id===guide);
  const {content,sourceFileName}=item.fileContext;
  assert.doesNotMatch(sourceFileName,/^welcome-guide-v[1-4]\.txt$/);
  const copy=readFileSync('docs/welcome-guide.md','utf8').trim().replace(/^# Welcome to DecodEbook\s+/,'').replace(/^## /gm,'');
  assert.equal(content.trim(),copy);
  assert.match(content,/5-second clip at 720p with ambient sound\. Rendering costs 195 credits\. A new scene description uses extra credits/);
  assert.match(content,/If video rendering fails, a completed scene description still costs credits/);
  assert.equal(f.writes().length,0);
});
test('same filename and title do not prove identity, exact normalized text does',async()=>{
  const original=book();
  const same=book('x','Changed title','Text one');
  const changed=book('x','Same name','Text one!');
  assert.equal(findReusableEdition([original],same.fileContext),original);
  assert.equal(findReusableEdition([original],changed.fileContext),undefined);
  assert.equal(findReusableEdition([original],{...same.fileContext,sourceKind:'pdf'}),undefined);
  assert.equal(findReusableEdition([original],{...same.fileContext,sourceExtractorVersion:'another'}),undefined);
  const unicode=book('same','Book','É\r\nＡ 1');
  assert.equal(findReusableEdition([unicode],{...unicode.fileContext,content:'E\u0301\nＡ 1'}),unicode);
  assert.equal(findReusableEdition([unicode],{...unicode.fileContext,content:'É\nＡ 2'}),undefined);
});
test('delayed save followed by newer bookmarks is serialized and preserves an explicit removal',async()=>{
  const f=fixture(), s=f.open();await s.initial;
  const gate=defer();
  f.delay=req=>req.kind==='save'?gate.promise:undefined;
  const first=book();s.put(first);await wait(5);
  const next=structuredClone(first);next.book.bookmarks=[1];s.put(next);await wait(5);
  assert.equal(f.writes().length,1);
  gate.resolve();await wait(15);
  assert.deepEqual(f.writes().map(w=>w.body.bookmarks),[[],[1]]);
  assert.equal(JSON.parse(f.store.get('decodebook.library.v2:one')).pending.length,0);
  f.fail.add('user_books:delete');
  s.remove('book1');await wait(12);s.close();
  f.fail.clear();f.books=[row()];
  const again=f.open();await again.initial;await wait(15);
  assert.equal(again.library.length,1);
  assert.deepEqual(f.writes().slice(-2).map(x=>[x.table,x.kind]),[['user_books','delete'],['user_reading_state','delete']]);
});
test('a failed notebook read cannot clear any cloud notes',async()=>{
  const f=fixture();
  f.fail.add('user_notebook:read');
  const s=f.open();await s.initial;
  s.editNotes(()=>[{id:'new',text:'Local',timestamp:109,type:'word'}]);
  assert.equal(f.writes().length,0);
  f.notes=[{id:'saved',user_id:owner,text:'Saved',type:'word',timestamp:100}];
  f.fail.clear();f.retry();await wait(25);
  assert.deepEqual(f.uiNotes.map(i=>i.id),['new','saved']);
  assert.equal(f.writes().length,1);
  assert.deepEqual(f.writes()[0].body.map(i=>i.id),['new']);
  assert.ok(!f.writes().some(i=>i.kind==='delete'));
});

test('stale results cannot publish after logout, including signing back into the same account',async()=>{
  const f=fixture(), gate=defer();
  f.delay=()=>gate.promise;
  const old=f.open();await wait(5);
  old.close();
  f.delay=null;f.books=[row('new','New edition')];
  const fresh=f.open();await fresh.initial;
  const seen=f.seen.length;
  gate.resolve();await old.initial;
  assert.equal(f.seen.length,seen);
  assert.equal(f.seen.at(-1).items[0].book.id,'new');
  assert.ok(f.actions.slice(0,3).every(req=>req.signal.aborted));
  old.put(book('bad'));old.editNotes(()=>[]);
  assert.equal(f.writes().length,0);
});
test('signed-in accounts never adopt unscoped legacy data or another owner’s rows',async()=>{
  const f=fixture();f.store.set('library',JSON.stringify([book()]));
  f.store.set('notebook',JSON.stringify([{id:'private'}]));
  f.books=[row('foreign','Old edition','two')];
  f.notes=[{id:'private',user_id:'two'}];
  const s=f.open();await s.initial;
  assert.deepEqual(s.library.map(i=>i.book.id),[guide]);
  assert.deepEqual(f.uiNotes,[]);
  assert.ok(f.warnings.at(-1));
  assert.equal(f.writes().length,0);
  assert.equal(JSON.parse(f.store.get('library')).length,1);
});
test('a failed write is resumed with the same ID and body after a new session, even after an earlier failed restore',async()=>{
  const f=fixture();f.fail.add('user_books:read');
  const s=f.open();await s.initial;
  const b=book();f.cache.set(b.book.id,b);s.put(b);
  await wait(5);
  assert.equal(f.writes().length,0);
  f.fail.clear();f.fail.add('user_books:save');f.retry();await wait(15);
  assert.equal(f.writes().length,1);
  assert.ok(f.warnings.at(-1));
  s.close();f.fail.clear();
  const again=f.open();await again.initial;await wait(15);
  const writes=f.writes();assert.equal(writes.length,2);
  assert.deepEqual(writes[0].body,writes[1].body);
  assert.equal(writes[0].body.content,b.fileContext.content);
  assert.equal(JSON.parse(f.store.get('decodebook.library.v2:one')).pending.length,0);
});
test('outdated sources do not replace newer cloud text and a remote removal stays removed',async()=>{
  const f=fixture();const b=book();f.cache.set('book1',b);
  f.store.set('decodebook.library.v2:one',JSON.stringify({items:[b],pending:[]}));
  f.books=[row('book1','Updated')];
  const s=f.open();await s.initial;
  assert.equal(s.library[0].fileContext.content,'Updated');
  assert.equal(f.cache.get('book1').fileContext.content,'Updated');
  s.close();f.books=[];
  const restored=f.open();await restored.initial;
  assert.deepEqual(restored.library.map(i=>i.book.id),[guide]);
  assert.equal(f.writes().length,0);
});
test('missing text never becomes an empty cloud update',async()=>{
  const f=fixture(),s=f.open();await s.initial;
  s.put(book('no-text','No text',''));await wait(10);
  assert.ok(f.warnings.at(-1));assert.equal(f.writes().length,0);
  assert.equal(JSON.parse(f.store.get('decodebook.library.v2:one')).pending.length,1);
});
test('an index must have exact dimensions, profile, revision, count, finite values and checksum',async()=>{
  const vectors=Array.from({length:9},(_,i)=>Array.from({length:768},(_,j)=>Math.sin(i*768+j)));
  const packet={profile:BOOK_INDEX_PROFILE,revision:'rev',count:vectors.length,...await encodeVectors(vectors)};
  const result=await decodeVectors(packet,'rev',vectors.length);
  assert.deepEqual(result,vectors.map(v=>v.map(Math.fround)));
  for(const patch of [{count:8},{profile:'other'},{revision:'older'},{body:packet.body.slice(0,-4)},
    {checksum:'0'.repeat(64)},{body:'!' +packet.body.slice(1)}]) {
    await assert.rejects(decodeVectors({...packet,...patch},'rev',vectors.length));
  }
  for(const bad of [[],[[1]],[[...vectors[0].slice(1),NaN]],[[...vectors[0].slice(1),Number.MAX_VALUE]]]) {
    await assert.rejects(encodeVectors(bad));
  }
});
test('a server-committed upload is persisted without a duplicate general upsert',async()=>{
  const f=fixture(),s=f.open();await s.initial;
  s.acceptSaved(book('committed'));
  await wait(5);
  assert.equal(s.library[0].book.id,'committed');
  assert.equal(f.writes().length,0);
  assert.equal(JSON.parse(f.store.get('decodebook.library.v2:one')).pending.length,0);
  s.close();s.acceptSaved(book('late'));
  assert.ok(!s.library.some(i=>i.book.id==='late'));
});
test('only confirmed monotonic batches of the active session update progress',async()=>{
  const controller=new AbortController(),seen=[];
  const ack=indexProgress(controller.signal,text=>seen.push(text));
  for(const [n,total] of [[-1,2],[0,0],[0,4097],[0,3.5],[0,3],[0,3],[1,3],[1,3],[0,3],[2,9],[2.9,3],
    [NaN,3],[2,3],[4,3],[3,3],[1,3]])ack(n,total);
  assert.deepEqual(seen,[0,1,2,3].map(i=>'BUILDING_BOOK_INDEX... '+i+'/3'));
  const late=indexProgress(controller.signal,()=>assert.fail('late update'));
  controller.abort();
  late(0,3);late(1,3);late(3,3);
});
let passed=0;
for(const [name,fn] of tasks){
  try{await fn();passed++; console.log('PASS',name);}
  catch(e){console.error('FAIL',name,e.message?.slice(0,280),e.stack?.split('\n').filter(s=>s.includes('library-session.mjs')).at(0));process.exitCode=1;}
  finally{for(const s of sessions.splice(0))s.close();}
}
console.log('Session and index checks',passed+'/'+tasks.length);
