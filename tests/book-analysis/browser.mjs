// Combined UI runs in an isolated build. Browser requests are intercepted by
// library-browser.mjs. The wallet lives for this test only. No network or keys.
import {randomUUID,createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {extname} from 'node:path';
import {PGlite} from '@electric-sql/pglite';
import assert from 'node:assert/strict';
import {build} from 'esbuild';
import {fixture,migrations} from '../billing-schema.mjs';

async function verifySearch(run,db,call,{row,job,raw,plan}){
  const valid=[row.user_id,row.id,raw];
  for(const fault of ['none','missing','corrupt','old_profile']){
    await run('prepared book on a fresh device '+fault,async({visit,active,state,page,wait})=>{
      state.books.unshift(row);
      let manifests=0,reads=0,queries=0,quotes=0,sends=0,quoted;
      const balance=()=>call('select public.get_available_with_holds($1)',[row.user_id]);
      const initial=await balance();
      state.search=async(action,ref,owner)=>{
        assert.equal(owner,row.user_id);
        if(ref.bookId==='same-book-id')return {body:null};
        assert.equal(ref.source,raw);
        assert.equal(ref.bookId,row.id);
        if(action==='manifest'){
          manifests++;
          const body=await call('select qa_books.open_index($1,$2,$3)',valid);
          if(fault==='missing')body.parts.pop();
          if(fault==='old_profile')body.profile='text-v1-768-s1';
          return {body};
        }
        assert.equal(ref.profile,plan.profile);
        assert.equal(ref.revision,plan.revision);
        if(action==='block'){
          reads++;
          const body=await call('select qa_books.open_index($1,$2,$3,$4,$5)',[...valid,ref.revision,ref.ordinal]);
          if(fault==='corrupt')body.body='////'+body.body.slice(4);
          return {body};
        }
        assert.equal(action,'query');
        assert.ok(await call('select qa_books.open_index($1,$2,$3,$4)',[...valid,ref.revision]));
        assert.ok(ref.question.includes('lighthouse'));
        assert.ok(ref.question.length<200);
        queries++;
        return {body:{revision:plan.revision,profile:plan.profile,vector:[1,...Array(767).fill(0)]}};
      };
      state.chat=async(action,prompt)=>{
        if(action==='quote'){
          quotes++;
          assert.ok(JSON.stringify(prompt).includes('The keeper sends a signal'));
          assert.ok(JSON.stringify(prompt).length<20000);
          quoted=prompt;
          return {body:{state:'quoted',maximum:6,available:100,id:randomUUID(),expires:new Date(Date.now()+120000).toISOString()}};
        }
        assert.equal(action,'send');
        const {id,maximum,...sent}=prompt;
        assert.equal(maximum,6);
        assert.deepEqual(sent,quoted);
        sends++;
        return {body:{state:'settled',maximum:6,charged:1,text:'Verified offline answer.'}};
      };
      await visit();await active(row.title);
      if(fault==='none'){
        await wait(()=>reads===plan.batches.length);
        assert.equal(queries+quotes+sends,0);
        await page.reload({waitUntil:'networkidle'});await active(row.title);
        await wait(()=>manifests>=2);
        assert.equal(reads,plan.batches.length);
      }else await page.getByText(/Book search sync is delayed/).waitFor();
      const button=name=>page.getByRole('button',{name,exact:true});
      await button('Open AI Assistant').focus();await page.keyboard.press('Enter');
      const question='What do they do at the lighthouse?';
      const input=page.getByPlaceholder('Input command...');
      await input.fill(question);
      await button('Send').click();
      if(fault==='none'){
        await page.getByText('Verified offline answer.',{exact:true}).waitFor();
        assert.deepEqual([reads,queries,quotes,sends],[plan.batches.length,1,1,1]);
      }else{
        await page.getByText(/Could not search this book. No credits used/).waitFor();
        assert.equal(await input.inputValue(),question);
        assert.equal(queries+quotes+sends,0);
      }
      assert.equal(await button('Confirm send').count(),0);
      assertNoOldPath(state);
      assert.equal(await call("select count(*)::int from usage_logs where usage_id=$1",[job]),1);
      assert.equal(await balance(),initial); // Generated answer is mocked separately.
    });
  }
  await db.query("update user_books set bookmarks='[]' where user_id=$1 and id=$2",valid.slice(0,2));
  assert.ok(await call('select qa_books.open_index($1,$2,$3)',valid));
  await db.query('delete from user_books where user_id=$1 and id=$2',valid.slice(0,2));
  assert.equal(await call('select qa_books.open_index($1,$2,$3)',valid),null);
  assert.equal(await call('select count(*)::int from qa_books.blocks where job=$1',[job]),0);
  console.log('PASS book deletion removes private blocks, bookmark changes leave them intact');
}

const file=f=>readFileSync(f,'utf8');
const bundle=await build({stdin:{contents:`export * from './worker/bookIndexPlan';export * from './worker/bookAnalysisBudget';\nexport * from './worker/bookIndexDelivery';`,resolveDir:process.cwd()},platform:'node',format:'esm',bundle:true,write:false});
const {prepareBookBudget,indexCharge,measureBookStructure,verifiedIndexBlock}=await import('data:text/javascript;base64,'+
  Buffer.from(bundle.outputFiles[0].contents).toString('base64'));
const submit=async(page,content)=>{
  await page.getByTitle('Upload New').click();
  await page.locator('#book-upload').setInputFiles({name:'synthetic.txt',mimeType:'text/plain',buffer:Buffer.from(content)});
};
const assertNoOldPath=state=>{
  assert.equal(state.imports,0);
  assert.equal(state.writes.length,0);
};
export async function verifyCombinedUpload(run,samples=[]){
  const db=new PGlite();
  const call=async(sql,params=[])=>Object.values((await db.query(sql,params)).rows[0])[0];
  try{
    await db.exec(fixture);
    for(const name of [...migrations,'sql/052_book_search_cache.sql']){
      await db.exec(file(name).replace('CREATE SCHEMA public;', 'CREATE SCHEMA IF NOT EXISTS public;'));
      if(name==='schema.sql')await db.exec('reset search_path; set row_security=on; set check_function_bodies=true;');
    }
    await db.exec("set qa.book_sandbox='offline';set statement_timeout='30s';");
    await db.exec(file('tests/book-analysis/transactions.sql'));
    await db.exec(file('tests/book-analysis/index-storage.sql'));
    let deliveredBook;
    // Each run has fresh browser storage and uses a distinct edition. Multiple
    // events deliberately reach the same in-memory account across the scenarios.
    for(const sample of ['complete','lost_ack','interrupted',...samples,'insufficient']){
      const isFile=samples.includes(sample), mode=isFile?'sample':sample;
      const kind=isFile?extname(sample).slice(1).toLowerCase():'text';
      if(isFile)assert.ok(['epub','pdf'].includes(kind));
      await run('combined upload '+mode+' '+kind,async({visit,active,page,state,upload})=>{
        if(isFile)page.setDefaultTimeout(90000);
        const owner=state.owner.id;
        if(mode==='complete'){
          await db.query('insert into auth.users(id) values ($1)',[owner]);
          await db.query("insert into profiles(id,first_seen_at,free_carried_over) values ($1,now()-interval '3 months',true)",[owner]);
          await db.query("insert into subscriptions(user_id,tier,status,stripe_subscription_id,current_period_start,current_period_end) values ($1,'pro','active',$2,now()-interval '1 day',now()+interval '29 days')",[owner,'sub_'+owner]);
        }
        const available=()=>call('select public.get_available_with_holds($1)',[owner]);
        if(mode==='insufficient'){
          await db.query("insert into usage_logs(user_id,usage_id,action,credits_cost) values ($1,$2,'seed',$3)",[owner,randomUUID(),(await available())-1]);
        }
        const balance=await available();
        const job=randomUUID(),id=randomUUID();
        let source=isFile?null:'The island — '+mode+'\n'+
          'A lighthouse stands above the bay. The keeper sends a signal to the boats. '.repeat(2400);
        const structure={id,title:'Shared title',author:'QA',chapters:[{id:1,title:'Intro'}],bookmarks:[]};
        let raw,plan,batchRequest,permit,analysis,total,mime,counterCalls=0;
        const receipts=[],calls=[],gates=[];
        const counter=async(_,body)=>{
          counterCalls++;
          return {totalTokens:body.generateContentRequest?27000:body.contents.length*260};
        };
        const log=()=>call("select count(*)::int from usage_logs where usage_id=$1 and action='analyzeBookStructure'",[job]);
        const held=()=>call('select count(*)::int from credit_reservations where user_id=$1',[owner]);
        state.prepare=async(action,data)=>{
          calls.push(action);
          if(action==='begin'){
            assert.equal(data.kind,kind);
            if(isFile)source=data.content;
            assert.ok(data.content===source && source.length>0);
            raw=createHash('sha256').update(source).digest('hex');
            mime='text/plain;sourceKind='+kind+(data.extractor?';sourceExtractorVersion='+data.extractor:'');
            const quote=prepareBookBudget(owner,source,data.extractor||kind,
              {available:balance,outputLimit:4096,maxCountRequests:64,indexBudgetNanoUSD:8_000_000_000},counter,new AbortController().signal);
            if(mode==='insufficient'){
              await assert.rejects(quote,/Balance insufficient/);
              assert.equal(counterCalls,0);
              return {body:{state:'insufficient',tier:'pro'}};
            }
            ({plan,batchRequest,index:permit,analysis}=await quote);
            total=plan.batches.length;
            assert.equal(counterCalls,total+1);
            assert.ok(total>=(isFile?1:2));
            const usage={promptTokenCount:27000,candidatesTokenCount:1100};
            assert.deepEqual(measureBookStructure(analysis,usage,true),{credits:15,review:false});
            assert.equal(analysis.cap,22);
            gates.push(...Array.from({length:total+1},()=>Promise.withResolvers()));
            const result=await call('select qa_books.begin_book($1,$2,$3,$4,$5,$6,$7,$8,$9)',
              [owner,job,id,plan.edition,plan.coverage,raw,analysis.cap,permit.maxCredits,plan.batches.map(b=>b.count)]);
            assert.equal(result.dispatch,true);
            await db.query('insert into qa_books.manifests values ($1,$2,$3)',[job,plan.revision,plan.profile]);
            return {body:{state:'prepared',job,structure,total}};
          }
          assert.equal(data.job,job);
          if(action==='batch'){
            assert.equal(data.ordinal,receipts.length+1);
            await gates[data.ordinal-1].promise;
            if(mode==='interrupted' && data.ordinal===2){
              const result=await call("select qa_books.finish_book($1,$2,'failed',0)",[owner,job]);
              assert.equal(result.state,'released');
              return {body:{},status:502};
            }
            const b=plan.batches[data.ordinal-1],tokens=b.count*200;
            const requests=JSON.parse(batchRequest(data.ordinal)).requests;
            assert.equal(requests.length,b.count);
            const response={usageMetadata:{promptTokenCount:tokens},embeddings:requests.map((input,i)=>{
              assert.ok(input.content.parts[0].text.startsWith('title: none | text: '));
              const values=Array(input.outputDimensionality).fill(0);
              values[(b.first+i)%values.length]=1;
              return {values};
            })};
            const saved=await verifiedIndexBlock(plan,data.ordinal,response);
            const args=[owner,job,plan.revision,data.ordinal,b.count,saved.receipt.tokens,
              Buffer.from(saved.body,'base64'),saved.checksum];
            assert.ok(await call('select qa_books.store_block($1,$2,$3,$4,$5,$6,$7,$8)',args));
            assert.ok(await call('select qa_books.store_block($1,$2,$3,$4,$5,$6,$7,$8)',args));
            assert.equal(await call('select qa_books.open_index($1,$2,$3)',[owner,id,raw]),null);
            if(data.ordinal<total){
              assert.equal((await call('select qa_books.commit_index($1,$2,15)',[owner,job])).state,'awaiting_index');
            }
            receipts.push(saved.receipt);
            return {body:{saved:data.ordinal}};
          }
          assert.equal(action,'commit');
          assert.equal(data.book.id,id);
          assert.equal(receipts.length,total);
          await gates[total].promise;
          const {title,author,chapters}=data.book;
          await db.query('insert into user_books(id,user_id,title,content,chapters,upload_date) values ($1,$2,$3,$4,$5,$6)',
            [id,owner,title,source,JSON.stringify(chapters),data.uploadDate]);
          const done=await call("select qa_books.commit_index($1,$2,15)",[owner,job]);
          assert.equal(done.state,'settled');
          assert.equal(await call('select qa_books.open_index($1,$2,$3)',[randomUUID(),id,raw]),null);
          assert.equal(await call('select qa_books.open_index($1,$2,$3)',[owner,id,'0'.repeat(64)]),null);
          assert.equal(await call('select qa_books.open_index($1,$2,$3,$4)',[owner,id,raw,'0'.repeat(64)]),null);
          state.books.push({id,user_id:owner,title,author,chapters,content:source,bookmarks:[],is_text:true,
            mime_type:mime,upload_date:data.uploadDate});
          if (mode==='complete') deliveredBook={row:state.books.at(-1),job,raw,plan};
          return mode==='lost_ack'?{body:{},status:504}:{body:done};
        };
        await visit();
        await active('First library');
        const cont=page.getByRole('button',{name:'Continue',exact:true});
        const error=page.getByText(/Book preparation is temporarily unavailable/i).first();
        try{
          if(isFile){
            await page.getByTitle('Upload New').click();
            await page.locator('#book-upload').setInputFiles(sample);
          }else await submit(page,source);
          if(mode==='insufficient'){
            await page.getByText(/out of credits|not enough credits/i).first().waitFor();
            assert.deepEqual(calls,['begin']);
          }else{
            await page.getByText(/^BUILDING_BOOK_INDEX\.\.\. 0\//).waitFor();
            assert.ok(total>0);
            for(let i=0;i<(mode==='interrupted'?2:total);i++){
              await page.getByText('BUILDING_BOOK_INDEX... '+i+'/'+total,{exact:true}).waitFor();
              assert.equal(await cont.count(),0);
              assert.equal(await held(),1);
              assert.equal(await log(),0);
              assert.equal(await available(),balance-22-permit.maxCredits);
              gates[i].resolve();
            }
            if(mode!=='interrupted'){
              await page.getByText('SAVING_BOOK...',{exact:true}).waitFor();
              assert.equal(await log(),0);
              gates[total].resolve();
            }
            if(mode==='complete'||isFile){
              await page.getByText('Translation_Default',{exact:true}).waitFor();
              await cont.click();await active(state.books.at(-1).title);
            }else await error.waitFor();
          }
          const delivered=mode==='complete'||mode==='lost_ack'||isFile;
          if(delivered){
            const row=state.books.at(-1);
            await page.reload({waitUntil:'networkidle'});await active(row.title);
            if(isFile){
              await page.getByTitle('Upload New').click();
              await page.locator('#book-upload').setInputFiles(sample);
              const decoding=page.getByText('DECODING_SOURCE...', {exact:true});
              await decoding.waitFor();
              await decoding.waitFor({state:'hidden'});
              await active(row.title);
              assert.equal(await cont.count(),0);
              assert.equal(counterCalls,total+1);
            }else await upload('renamed.txt',source,false);
            assert.deepEqual(calls,['begin',...Array(total).fill('batch'),'commit']);
            const part=indexCharge(plan,permit,receipts,true);
            assert.equal(part.review,false);
            assert.equal(await available(),balance-15-part.credits);
            assert.equal(await call('select credits_cost from usage_logs where usage_id=$1',[job]),15+part.credits);
            console.log('Verified simulated credits',JSON.stringify({kind,chars:source.length,chapters:row.chapters.length,
              passages:plan.count,batches:total,counts:counterCalls,held:analysis.cap+permit.maxCredits,analysis:15,index:part.credits,history:await log()}));
          }else{
            assert.equal(await available(),balance);
            assert.equal(await cont.count(),0);
            if(mode==='interrupted')assert.deepEqual(calls,['begin','batch','batch']);
          }
          assert.equal(await call('select count(*)::int from qa_books.blocks where job=$1',[job]),delivered?total:0);
          assert.equal(await log(),Number(delivered));
          assert.equal(await held(),0);
          assertNoOldPath(state);
        }finally{for(const gate of gates)gate.resolve();}
      });
    }
    if(deliveredBook)await verifySearch(run,db,call,deliveredBook);
  }finally{await db.close();}
}
