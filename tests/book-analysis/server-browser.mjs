// Regular frontend, real Worker handler and 053 in a disposable database.
// This test intercepts the browser network and substitutes all upstream calls.
import {readFileSync} from 'node:fs';
import {extname,resolve} from 'node:path';
import {randomUUID} from 'node:crypto';
import {PGlite} from '@electric-sql/pglite';
import assert from 'node:assert/strict';
import {build} from 'esbuild';
import {fixture,migrations} from '../billing-schema.mjs';
import {budgetFixture} from '../chat-retrieval/budget-fixture.mjs';
import * as alder from './alder-fixture.mjs';

const code=await build({entryPoints:['worker/index.ts'],write:false,bundle:true,platform:'node',format:'esm'});
const {default:worker,RetrievalBudget}=await import('data:text/javascript;base64,'+Buffer.from(code.outputFiles[0].contents).toString('base64'));
const raw=f=>readFileSync(f,'utf8');
const vec=(i=0)=>Array.from({length:768},(_,k)=>Number(k===i%768));

export async function verifyBookServer(run,books){
  const db=new PGlite();
  const guard=budgetFixture(RetrievalBudget);
  const env={ENVIRONMENT:'staging',BOOK_PREPARATION_TRIAL:'053',
    RETRIEVAL_BUDGET:guard.binding,SUPABASE_URL:'https://db.invalid',SUPABASE_ANON_KEY:'fixture',
    SUPABASE_SERVICE_ROLE_KEY:'service-fixture',GEMINI_API_KEY:'structure-fixture',GEMINI_EMBEDDING_API_KEY:'index-fixture'};
  const original=globalThis.fetch;
  const one=async(q,args=[])=>Object.values((await db.query(q,args)).rows[0])[0];
  let owner,token;
  const stats={counts:0,analysis:0,embeddings:0,queries:0,blocks:0,contentReloads:0,begins:0,resumes:0,commits:0};
  let isAlder=false,firstEmbedding=0;
  const hits=[];
  try{
    await db.exec(fixture);
    for (const path of [...migrations,'sql/053_book_preparation.sql']){
      await db.exec(raw(path).replace('CREATE SCHEMA public;', 'CREATE SCHEMA IF NOT EXISTS public;'));
      if(path==='schema.sql')await db.exec('reset search_path; set row_security=on; set check_function_bodies=true;');
    }
    globalThis.fetch=async(url,init)=>{
      const {hostname,pathname}=new URL(url),headers=new Headers(init.headers);
      if(hostname==='db.invalid'&&pathname==='/auth/v1/user'){
        return headers.get('Authorization')==='Bearer '+token?Response.json({id:owner}):Response.json({},{status:401});
      }
      const data=JSON.parse(init.body);
      if(hostname==='db.invalid'){
        assert.equal(headers.get('apikey'),'service-fixture');
        const f=pathname.split('/').at(-1);
        assert.match(f,/^(book_prepare_[a-z_]+|get_available_with_holds)$/);
        const columns=Object.keys(data).map((k,i)=>{
          assert.match(k,/^p_[a-z_]+$/);
          return k+'=> $'+(i+1);
        });
        const r=await one('select public.'+f+'('+columns.join(',')+')',Object.values(data));
        if(f==='book_prepare_claim'&&r.content)stats.contentReloads++;
        return Response.json(r);
      }
      assert.equal(hostname,'generativelanguage.googleapis.com');
      assert.equal(init.redirect,'manual');
      if(pathname.endsWith(':countTokens')){
        stats.counts++;
        if(isAlder&&data.generateContentRequest){
          const outline=data.generateContentRequest.contents[0].parts[0].text;
          assert.ok(alder.facts.every(f=>!outline.includes(f)));
          console.log('053 synthetic outline',JSON.stringify({characters:outline.length,evidenceAbsent:true}));
        }
        return Response.json({totalTokens:data.generateContentRequest?27000:data.contents.length*260});
      }
      if(pathname.endsWith(':generateContent')){
        assert.equal(data.generationConfig.maxOutputTokens,8192);
        stats.analysis++;
        return Response.json({candidates:[{finishReason:'STOP',content:{parts:[{text:JSON.stringify({
          title:'Shared title',author:'Offline',chapters:[{id:1,title:'Signals'}]})}]}}],
          usageMetadata:{promptTokenCount:27000,candidatesTokenCount:1100}});
      }
      if(pathname.endsWith(':batchEmbedContents')){
        stats.embeddings++;
        // Equal synthetic scores make this a lexical retrieval check. No semantic
        // model is used and neither answer is injected into the question.
        if(isAlder)for(const [i,part] of data.requests.entries()){
          const text=part.content.parts[0].text;
          for(const [j,fact] of alder.facts.entries())if(text.includes(fact)){
            hits.push({fact:j+1,batch:stats.embeddings-firstEmbedding,position:i+1});
          }
        }
        return Response.json({embeddings:data.requests.map((_,i)=>({values:vec(isAlder?0:i)})),
          usageMetadata:{promptTokenCount:data.requests.length*200}});
      }
      assert.ok(pathname.endsWith(':embedContent'));
      stats.queries++;
      return Response.json({embedding:{values:vec()},usageMetadata:{promptTokenCount:10}});
    };
    const attach=async(state)=>{
      if(!owner){
        owner=state.owner.id;token='test.'+owner+'.token';
        await db.query('insert into auth.users(id) values($1)',[owner]);
        await db.query('insert into profiles(id,first_seen_at,free_carried_over) values($1,now(),true)',[owner]);
        await db.query("insert into subscriptions(user_id,tier,status,stripe_subscription_id,current_period_start,current_period_end) values($1,'pro','active',$2,now()-interval '1 day',now()+interval '29 days')",[owner,'sub_'+owner]);
        const legacy=state.books[0];
        await db.query('insert into user_books(id,user_id,title,content,upload_date) values($1,$2,$3,$4,1)',[legacy.id,owner,legacy.title,legacy.content]);
      }
      assert.equal(state.owner.id,owner);
      state.server=async req=>{
        if(req.url.endsWith('/block'))stats.blocks++;
        if(req.url.endsWith('/begin'))stats.begins++;
        if(req.url.endsWith('/resume')){
          stats.resumes++;
          assert.deepEqual(Object.keys(await req.clone().json()),['job']);
        }
        if(req.url.endsWith('/commit'))stats.commits++;
        const paused=state.pauseUploads || (isAlder && !req.url.endsWith('/begin'));
        const response=await worker.fetch(req,paused?{...env,BOOK_PREPARATION_PAUSED:'true'}:env,{waitUntil(){}});
        if(req.url.endsWith('/commit')&&response.ok){
          const {bookId}=await response.clone().json();
          const [row]=(await db.query('select * from user_books where id=$1 and user_id=$2',[bookId,owner])).rows;
          if(row)state.books.unshift({...row,upload_date:Number(row.upload_date)});
        }
        return response;
      };
    };
    const history=()=>one("select count(*)::int from usage_logs where action='analyzeBookStructure'");
    const pending=()=>one("select count(*)::int from credit_reservations");
    await run('053 already-open tab respects a new upload pause without falling back',async({state,page,visit,active})=>{
      await attach(state);
      const before={...stats},start=await history();
      await visit();await active('First library');
      state.pauseUploads=true;
      await page.getByTitle('Upload New').click();
      await page.locator('#book-upload').setInputFiles({name:'Temporary.txt',mimeType:'text/plain',
        buffer:Buffer.from('A new file selected while uploads are paused. '.repeat(120))});
      const notice=page.getByRole('status').filter({hasText:'New book uploads are paused for system maintenance.'});
      await notice.getByText('This may take a few minutes. No credits were used. Please try again later.',{exact:true}).waitFor();
      assert.doesNotMatch(await page.locator('body').innerText(),/Decoding failed|Try Another File/i);
      const dismiss=notice.getByRole('button',{name:/^got it$/i});
      await dismiss.click();
      await page.locator('#book-upload').waitFor({state:'attached'});
      assert.equal(await notice.count(),0);
      assert.deepEqual(stats,{...before,begins:before.begins+1});
      assert.equal(state.imports+state.writes.length,0);
      assert.equal(await history(),start);assert.equal(await pending(),0);
    });
    for (const sample of [null,...books]){
      const kind=sample?extname(sample).slice(1):'text';
      isAlder=!!sample&&resolve(sample)===alder.file;
      firstEmbedding=stats.embeddings;
      hits.length=0;
      if(isAlder)assert.ok(readFileSync(sample).equals(await alder.makeEpub()));
      let delivered,batches;
      await run('053 upload from regular app '+kind,async({state,page,visit,active})=>{
        page.setDefaultTimeout(55000);
        await attach(state);
        const start=await history(),before={...stats};
        await visit();await active('First library');
        await page.getByTitle('Upload New').click();
        await page.locator('#book-upload').setInputFiles(sample||{name:'Lantern.txt',mimeType:'text/plain',
          buffer:Buffer.from('A lighthouse sends a signal across the bay. '.repeat(3600))});
        const cont=page.getByRole('button',{name:'Continue',exact:true});
        await cont.waitFor();
        assert.equal(await page.getByRole('button',{name:'Confirm send',exact:true}).count(),0);
        const row=state.books[0];
        assert.notEqual(row.id,'same-book-id');
        await cont.click();await active(row.title);
        assert.equal(await history(),start+1);assert.equal(await pending(),0);
        const [result]=(await db.query('select completed,charged,state,expected,source_digest from book_preparations where book_id=$1',[row.id])).rows;
        assert.equal(result.state,'settled');
        assert.ok(result.completed>0);
        assert.equal(stats.analysis,before.analysis+1);
        assert.equal(stats.embeddings,before.embeddings+result.completed);
        assert.equal(stats.counts,before.counts+result.completed+1);
        assert.equal(stats.begins-before.begins,1);
        assert.equal(stats.commits-before.commits,1);
        const resumes=stats.resumes-before.resumes;
        assert.equal(stats.contentReloads-before.contentReloads,resumes);
        if(isAlder){
          console.log('053 synthetic long',JSON.stringify({source:result.source_digest,chapters:row.chapters.length,
            chars:row.content.length,units:result.expected,resumes}));
          console.log('053 synthetic evidence',JSON.stringify(hits));
          assert.equal(row.title,alder.title);
          assert.equal(row.chapters.length,alder.headings.length);
          assert.ok(result.completed>=10);
          assert.equal(resumes,1);
          assert.ok(hits.some(x=>x.fact===1&&x.batch===1));
          assert.ok(hits.some(x=>x.fact===2&&x.batch===result.completed));
          const [audit]=(await db.query(raw('sql/_audit/book_preparation_053_after.sql'))).rows;
          for(const metric of ['running','active_holds','charge_issues','block_issues','review']){
            assert.equal(Number(audit[metric]),0,metric);
          }
        }
        assert.equal(state.imports+state.writes.length,0);
        delivered=row;batches=result.completed;
        console.log('053 simulated',JSON.stringify({kind,chars:row.content.length,chapters:row.chapters.length,
          counts:result.completed+1,batches,charged:result.charged,historyDelta:1}));
      });
      if(!delivered)continue;
      await run('053 cross-device search during upload pause '+kind,async({state,page,visit,active})=>{
        state.pauseUploads=true;
        await attach(state);state.books.unshift(delivered);
        const start=await history(),before={...stats};
        let quotes=0,sends=0,selected='';
        state.chat=async(action,payload)=>{
          if(action==='quote'){
            quotes++;assert.ok(JSON.stringify(payload).length<18000);
            if(isAlder)selected=payload.contents[1].parts[0].text;
            return {body:{state:'quoted',id:randomUUID(),maximum:5,available:100,expires:new Date(Date.now()+120000).toISOString()}};
          }
          assert.equal(action,'send');sends++;
          return {body:{state:'settled',maximum:5,charged:1,text:'Test reply from the saved book.'}};
        };
        page.setDefaultTimeout(25000);
        await visit();await active(delivered.title);
        const button=name=>page.getByRole('button',{name,exact:true});
        await button('Open AI Assistant').focus();await page.keyboard.press('Enter');
        await page.getByPlaceholder('Input command...').fill(isAlder?alder.question:'What is the main idea?');
        await button('Send').click();
        await page.getByText('Test reply from the saved book.',{exact:true}).waitFor();
        assert.equal(stats.blocks-before.blocks,batches);
        assert.equal(stats.queries,before.queries+1);
        assert.equal(stats.analysis,before.analysis);assert.equal(stats.embeddings,before.embeddings);
        assert.equal(stats.counts,before.counts);
        assert.deepEqual([quotes,sends],[1,1]);
        if(isAlder){
          for(const fact of alder.facts)assert.ok(selected.includes(fact),'Missing evidence in selected context');
          console.log('053 synthetic search',JSON.stringify({read:batches,chars:selected.length,
            passages:(selected.match(/\[Excerpt /g)||[]).length,firstAndLast:true}));
        }
        assert.equal(await history(),start);assert.equal(await pending(),0);
        assert.equal(state.imports+state.writes.length,0);
      });
    }
  }finally{
    globalThis.fetch=original;
    guard.close();
    await db.close();
  }
}
