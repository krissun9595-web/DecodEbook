// Offline only. Real authenticated Worker routes, 051/053/054/055 in the same
// disposable PostgreSQL, mocked model responses and an in-memory budget.
import assert from 'node:assert/strict';
import { randomUUID as uuid } from 'node:crypto';

export async function verifyRetrievalAttribution({test,owner,other,rows,row,exec,read,event,value,balance,snapshot,
  model,answer,route,worker,env,PRO,counter}){
  const cfg={...env,BOOK_PREPARATION_TRIAL:'053',AI_DELIVERY_GUARD:'054',AI_TRANSLATION_TRIAL:'medium-full-v1',
    AI_RETRIEVAL_LINKS:'055',RETRIEVAL_BUDGET:counter.binding,
    RETRIEVAL_DAILY_LIMITS:counter.settings};
  function monitor() {
    counter.env.ENVIRONMENT='staging';
    counter.configure(5000,200,20000,{mode:'monitor',recordAt:800,alertAbove:10000});
    counter.reopen();
  }
  function fillBudget() {
    const rows=counter.daily();
    assert.equal(rows.length,2);
    assert.equal(rows[0].query,rows[1].query);
    counter.storage.sql.exec('UPDATE daily SET query=200');
  }
  const prepared=await row('select book_id as "bookId",source_digest as source,revision,profile from book_preparations where user_id=$1 and state=\'settled\' limit 1',[owner]);
  assert.ok(prepared?.bookId);
  const body={model:PRO,source:{bookId:'local',hash:'example',extractor:'v1'},book:'Sample',
    contents:[{role:'user',parts:[{text:'Sample.'}]},{role:'user',parts:[{text:'Question?'}]}]};
  const call=(who,path,payload,token,config=cfg)=>
    route(who,path,payload,token?{'X-Db-Retrieval':token}:{},config);
  const query=(token,config)=>call(owner,'book-preparation/query',{...prepared,question:'Test phrase'},token,config);
  const legacy=(task,token,who=owner,config)=>call(who,'chat/embeddings',{task,texts:['Test phrase']},token,config);
  const quote=async (token,who=owner,config)=>(await call(who,'chat/quote',body,token,config)).data;
  const send=async ({id,maximum},config)=>(await call(owner,'chat/send',{...body,id,maximum},undefined,config)).data;
  const unobserved={...cfg,AI_COST_RECEIPTS:undefined,AI_RETRIEVAL_LINKS:undefined};
  const audit=async()=>{
    const report=await rows(read(dir+'costs.sql'));
    assert.doesNotMatch(JSON.stringify(report),/operation_key|attempt_id|user_id|question|Test phrase|[a-f0-9]{32}/);
    return Object.fromEntries(report.map(r=>[r.status,r]));
  };
  const scenario=async (label,fn)=>test('055 '+label,async()=>{
    const start=await snapshot(),available=await balance(owner),previous={...model};
    Object.assign(model,{links:[],embeddings:0,answer});
    counter.reset();
    await exec('begin');
    try {
      await fn({start,available});
    } finally {
      for(const k of Object.keys(model)) if(!(k in previous)) delete model[k];
      Object.assign(model,previous);
      await exec('rollback');
    }
    assert.deepEqual(await snapshot(),start);
  });
  try {
    await scenario('search 201 blocks prepared and legacy dispatch before a charge, no user impact from mail checks',async({start,available})=>{
      monitor();
      const stub={...cfg,RETRIEVAL_ALERT_TEST:'check-71'};
      const ref={bookId:prepared.bookId,source:prepared.source};
      counter.env.RETRIEVAL_ALERT_TEST=stub.RETRIEVAL_ALERT_TEST;
      assert.equal((await call(null,'book-preparation/manifest',ref,null,stub)).code,401);
      assert.equal((await call(owner,'book-preparation/manifest',{...ref,recipient:'forged'},null,stub)).code,400);
      assert.equal(counter.requests.length,0);
      for(let i=0;i<2;i++)assert.equal((await call(owner,'book-preparation/manifest',ref,null,stub)).code,200);
      assert.equal(counter.storage.sql.exec('SELECT id FROM search_notices').toArray().length,1);
      assert.deepEqual(counter.daily(),[]);
      delete counter.env.RETRIEVAL_ALERT_TEST;
      assert.deepEqual(await snapshot(),start);
      assert.equal((await query()).code,200);
      fillBudget();
      const before=await snapshot();
      for(const denied of [await query(),await legacy('query'),await legacy('document')]) {
        assert.equal(denied.code,429);
        assert.equal(denied.data.state,'search_limit');
        assert.equal(denied.data.reason,'account_query');
        assert.equal(denied.data.reset%86400000,0);
        assert.ok(!denied.hint);
      }
      assert.equal(model.embeddings,1);
      assert.deepEqual(await snapshot(),before);
      assert.equal(await balance(owner),available);
      assert.equal((await legacy('query',undefined,other)).code,200);
    });
    await scenario('interleaved prepared and legacy turns, duplicate ACKs, cancellation and one settlement',async({start,available})=>{
      monitor();
      const previous=await audit();
      assert.equal(Number(previous.unlinked_attempt.retrieval_attempts),1);
      const old=await legacy('document');
      assert.equal(old.code,200);assert.match(old.hint,/^[a-f0-9-]{36}$/);
      model.vectorFault='unknown';
      assert.equal((await legacy('document',old.hint)).hint,old.hint);
      model.vectorFault=null;model.linkFault='lost';
      const a=await query(old.hint);
      assert.equal(a.code,200);assert.ok(a.hint);assert.notEqual(a.hint,old.hint);
      assert.deepEqual(model.links.at(-2),model.links.at(-1));
      const b=await legacy('query',old.hint);assert.equal(b.hint,old.hint);
      assert.equal(model.embeddings,4);assert.equal(await balance(owner),available);
      const [second,first]=await Promise.all([quote(b.hint),quote(a.hint)]);
      assert.equal(first.state,'quoted');assert.equal(second.state,'quoted');assert.notEqual(first.id,second.id);
      const pending=await audit();assert.equal(pending.quoted.operations,2);
      await call(owner,'chat/cancel',{id:second.id});
      const settled=await send(first);
      assert.equal(settled.state,'settled');assert.ok(settled.charged>0);
      assert.equal((await send(first)).charged,settled.charged);
      assert.equal(counter.requests.filter(r=>r.kind==='settled').length,1);
      assert.equal(counter.storage.sql.exec('SELECT pending FROM search_activity').toArray()[0].pending,0);
      assert.equal(await balance(owner),available-settled.charged);
      const now=await snapshot(),s=await audit();
      assert.equal(now.holds,start.holds);assert.equal(now.usages-start.usages,1);
      assert.equal(now.allocations-start.allocations,1);assert.equal(now.proofs-start.proofs,5);
      assert.equal(Number(s.settled.verified_chat_credits),settled.charged);
      assert.equal(Number(s.settled.known_retrieval_usd),31*200/1e9);
      assert.equal(Number(s.settled.answer_attempts),1);
      assert.equal(s.canceled.verified_chat_credits,null);
      assert.equal(Number(s.canceled.retrieval_attempts),3);
      assert.equal(Number(s.canceled.legacy_index_batches),2);
      assert.equal(Number(s.canceled.unknown_retrieval_costs),1);
      assert.equal(Number(s.canceled.known_retrieval_usd),34*150/1e9);
      assert.equal(await value('select count(*) from ai_retrieval_events'),6);
      const facts=JSON.stringify(await rows('select * from ai_retrieval_events'));
      for (const text of ['Test phrase',a.hint,b.hint,'Sample','Question?']) assert.ok(!facts.includes(text));
      assert.deepEqual(await snapshot(),now);
    });
    await scenario('one credit remaining, no quote row, no debit, silent exit and failed vector kept distinct',async({start,available})=>{
      const hold=uuid();
      assert.equal((await value('select reserve_credits($1,$2,$3)',[owner,hold,available-1])).ok,true);
      const a=await query();assert.ok(a.hint);assert.equal(await balance(owner),1);
      const count=await value('select count(*) from billing_chat_requests');
      assert.equal((await quote(a.hint)).state,'insufficient');
      assert.equal(await value('select count(*) from billing_chat_requests'),count);
      assert.equal(await value('select billing_release_reservation($1,$2)',[owner,hold]),true);
      await legacy('document');
      model.vectorFault='network';
      const failed=await query();
      assert.equal(failed.code,503);assert.equal(failed.hint,undefined);
      const s=await audit();
      assert.equal(s.insufficient.operations,1);assert.equal(s.insufficient.verified_chat_credits,null);
      assert.equal(s.no_quote_evidence.operations,2);
      assert.equal(Number(s.no_quote_evidence.unknown_retrieval_costs),1);
      assert.equal(Number(s.no_quote_evidence.incomplete_retrievals),1);
      assert.equal(await balance(owner),available);
      assert.equal((await snapshot()).usages,start.usages);
    });
    await scenario('unsupported input and failed token count keep their own attempts without chat rows',async({start,available})=>{
      const count=await value('select count(*) from billing_chat_requests');
      model.count=1048577;
      assert.equal((await quote((await query()).hint)).state,'too_large');
      model.count=0;
      assert.equal((await quote((await legacy('query')).hint)).state,'unavailable');
      const s=await audit();
      for(const status of ['unsupported','quote_failed']){
        assert.equal(s[status].operations,1);
        assert.equal(s[status].verified_chat_credits,null);
        assert.equal(Number(s[status].answer_attempts),0);
        assert.equal(Number(s[status].retrieval_attempts),1);
      }
      assert.equal(await value('select count(*) from billing_chat_requests'),count);
      assert.equal(await balance(owner),available);
      assert.equal((await snapshot()).usages,start.usages);
    });
    await scenario('delayed links and unverified answer costs reconcile without treating missing evidence as free',async()=>{
      model.linkFault='refused';
      const search=await query();
      assert.equal(search.code,200);
      const link=model.links.at(-1);
      assert.equal(link.p_kind,'attempt');
      model.linkFault=null;
      const ticket=await quote(search.hint);
      assert.equal(ticket.state,'quoted');
      const paid=await send(ticket);
      assert.equal(paid.state,'settled');
      let s=await audit();
      assert.equal(s.missing_retrieval.operations,1);
      assert.equal(s.missing_retrieval.verified_chat_credits,null);
      assert.equal(await value(linkSQL,[owner,link.p_operation,link.p_event,link.p_kind]),true);
      s=await audit();
      assert.equal(Number(s.settled.verified_chat_credits),paid.charged);
      assert.equal(Number(s.settled.unverified_answer_costs),0);
      assert.ok(Number(s.settled.known_answer_usd)>0);
      await rows("update ai_cost_receipts set estimate='partial' where source='chat' and reference_id=$1",[ticket.id]);
      s=await audit();
      assert.equal(Number(s.settled.unverified_answer_costs),1);
      assert.equal(s.settled.known_answer_usd,null);
      assert.equal(Number(s.settled.verified_chat_credits),paid.charged);
      await rows('update ai_cost_receipts set conflict=true where attempt_id=$1',[link.p_event]);
      s=await audit();
      assert.equal(s.check_receipt.verified_chat_credits,null);
      assert.equal(s.check_receipt.known_retrieval_usd,null);
      assert.equal(s.settled,undefined);
      await rows('update ai_cost_receipts set conflict=false where attempt_id=$1',[link.p_event]);
      await rows('delete from credit_usage_allocations where usage_id=(select usage_id from billing_chat_requests where quote_id=$1)',[ticket.id]);
      s=await audit();
      assert.equal(s.check_settlement.verified_chat_credits,null);
      assert.equal(s.settled,undefined);
    });
    await scenario('Core sample distinguishes omitted counters, reported zeros and an unpriced response without repeating a debit',async({start,available})=>{
      const diagnostic=async()=>{
        const result=await rows(read(dir+'core_answer.sql'));
        assert.equal(result.length,1);
        assert.doesNotMatch(JSON.stringify(result),/user_id|usage_id|reference_id|book_title|Kestrel|Alder|[a-f0-9]{8}-[a-f0-9]{4}-/);
        return result[0];
      };
      assert.equal((await diagnostic()).result,'check_ledger_match');
      const core={...body,book:'The Alder Coast Survey',model:'gemini-3.6-flash'};
      const examples=[
        [{},'partial',['cache_not_reported','thought_not_reported']],
        [{cachedContentTokenCount:0},'partial',['thought_not_reported']],
        [{thoughtsTokenCount:0},'partial',['cache_not_reported']],
        [{cachedContentTokenCount:0,thoughtsTokenCount:0},'standard',[]],
        [{cachedContentTokenCount:500,thoughtsTokenCount:0},'standard',[]],
        [{cachedContentTokenCount:0,thoughtsTokenCount:0},'unknown',['unrecognized_model']],
      ];
      // Replay the 11:43 Staging counts. The original quote input isn't exposed,
      // so use the generation input for the synthetic quote and check its ceiling.
      model.count=1016;
      model.queryTokens=20;
      const ids=[];
      for(const [extra,result,flags] of examples){
        model.answer={candidates:answer.candidates,usageMetadata:{promptTokenCount:1016,candidatesTokenCount:30,
          totalTokenCount:1046,...extra},...(result==='unknown'?{modelVersion:'unsupported'}:{})};
        const search=await query();
        const ticket=(await call(owner,'chat/quote',core,search.hint)).data;
        assert.equal(ticket.state,'quoted');
        const s=(await call(owner,'chat/send',{...core,id:ticket.id,maximum:ticket.maximum})).data;
        assert.equal(s.state,'settled');assert.equal(s.charged,1);
        const id=await value('select usage_id from billing_chat_requests where quote_id=$1',[ticket.id]);ids.push(id);
        // Move only this synthetic ledger line into the sample minute in the rollback-only fixture.
        await rows("update usage_logs set created_at=timestamptz '2026-12-28 11:43:50+08' where usage_id=$1",[id]);
        const a=await diagnostic();
        assert.equal(a.result,result);assert.deepEqual(a.flags,flags);
        assert.ok(a.counters_agree && a.allocated);
        assert.equal(a.measured,1);assert.equal(a.charged,1);assert.equal(a.max_credits,6);
        assert.equal(a.counts.input+a.counts.output,a.counts.total);
        assert.equal(a.counts.cached,extra.cachedContentTokenCount??null);
        assert.equal(a.counts.thought,extra.thoughtsTokenCount??null);
        assert.equal(a.counts.thinking,'disabled');
        assert.equal(Number(a.retrieval_usd),0.000004);
        if(result==='unknown'){
          assert.equal(a.partial_answer_scenario_usd,null);assert.equal(a.standard_answer_usd,null);
          assert.equal(a.combined_scenario_usd,null);
        }else{
          const rate=a.counts.band==='promo'?750:1500;
          const expected=(1016-(extra.cachedContentTokenCount??0)*0.9+30*5)*rate;
          assert.equal(a.agrees_with_051_rounding,true);
          assert.equal(Number(a.combined_scenario_usd),(expected+4000)/1e9);
          if(flags.length===2){
            // Missing observations cannot be turned into a zero or a verified cost.
            assert.equal(Number(a.partial_answer_scenario_usd),a.counts.band==='promo'?0.0008745:0.001749);
            const {settled}=await audit();
            assert.equal(settled.known_answer_usd,null);
            assert.equal(Number(settled.unverified_answer_costs),1);
            assert.equal(Number(settled.verified_chat_credits),1);
            assert.equal(Number(settled.known_retrieval_usd),0.000004);
            assert.equal((await snapshot()).holds,start.holds);
          }
          assert.equal(a.standard_answer_usd===null,result!=='standard');
          assert.equal(a.partial_answer_scenario_usd===null,result!=='partial');
        }
        await rows("update usage_logs set created_at=timestamptz '2026-12-28 11:45:00+08' where usage_id=$1",[id]);
      }
      await rows("update usage_logs set created_at=timestamptz '2026-12-28 11:43:50+08' where usage_id in ($1,$2)",ids.slice(0,2));
      const ambiguous=await diagnostic();assert.equal(ambiguous.result,'check_ledger_match');
      assert.equal(ambiguous.matched_lines,2);assert.equal(ambiguous.charged,null);
      await event(true);assert.equal((await diagnostic()).result,'check_staging');
      assert.equal((await snapshot()).usages,start.usages+examples.length);
      assert.equal(await balance(owner),available-examples.length);
    });
    await scenario('authentication scopes, no stale client linking and conflicts never multiply cost or charges',async()=>{
      const a=await query();
      await quote(a.hint,other);
      const ownerScope=await audit();
      assert.equal(ownerScope.no_quote_evidence.operations,1);assert.equal(ownerScope.missing_retrieval.operations,1);
      const first=await quote(a.hint);
      await send(first);
      assert.equal((await audit()).settled.operations,1);
      assert.equal(await value(linkSQL,[other,'f'.repeat(64),first.id,'quoted']),false);
      assert.equal(await value(linkSQL,[owner,'e'.repeat(64),first.id,'quoted']),false);
      await quote(a.hint);
      const s=await audit();
      assert.equal(s.conflicting_decisions.operations,1);assert.equal(s.conflicting_decisions.verified_chat_credits,null);
      assert.equal(Number(s.conflicting_decisions.known_retrieval_usd),31*200/1e9);
      assert.equal(s.settled,undefined);
      const n=model.links.length;
      for (const hint of [undefined,'invalid','0'.repeat(64)])assert.equal((await quote(hint)).state,'quoted');
      assert.equal(model.links.length,n);
      await event(true);assert.ok((await audit()).check_staging);
    });
    await scenario('missing link writer or disabled generation of links never interferes with 054 or the wallet',async({start,available})=>{
      for(const override of [{AI_RETRIEVAL_LINKS:undefined},{AI_COST_RECEIPTS:undefined},{ENVIRONMENT:'production'}]){
        const res=await legacy('query',undefined,owner,{...cfg,...override});
        assert.equal(res.code,200);assert.equal(res.hint,undefined);
      }
      assert.equal(model.links.length,0);
      model.linkFault='missing';
      const a=await query();assert.equal(a.code,200);assert.equal(model.links.length,2);
      assert.deepEqual(model.links[0],model.links[1]);
      const t=await quote(a.hint);assert.equal(t.state,'quoted');
      assert.deepEqual(model.links[2],model.links[3]);
      const answer=await send(t);assert.equal(answer.state,'settled');
      assert.equal(await balance(owner),available-answer.charged);
      assert.equal((await snapshot()).proofs-start.proofs,3);
      assert.equal(await value('select count(*) from ai_retrieval_events'),0);
      assert.equal(model.embeddings,4);
    });
    await scenario('no receipt writer or links after stop, including a stale hint, while chat and counters still settle',async({start,available})=>{
      monitor();
      const before=model.writes;
      // Old tabs can carry an operation from a previous Worker version.
      const stale=uuid(),config={...unobserved,AI_RETRIEVAL_LINKS:'055'};
      const a=await query(stale,config);
      assert.equal(a.code,200);assert.equal(a.hint,undefined);
      const t=await quote(stale,owner,config);
      assert.equal(t.state,'quoted');
      const result=await send(t,config);
      assert.equal(result.state,'settled');assert.ok(result.charged>0);
      assert.equal((await send(t,unobserved)).charged,result.charged);
      const now=await snapshot();
      assert.equal(available-await balance(owner),result.charged);
      assert.deepEqual([now.usages-start.usages,now.allocations-start.allocations,now.holds-start.holds],[1,1,0]);
      assert.equal(counter.requests.filter(r=>r.kind==='settled').length,1);
      assert.equal(counter.storage.sql.exec('SELECT pending FROM search_activity').toArray()[0].pending,0);
      fillBudget();
      assert.equal((await query(undefined,unobserved)).code,429);
      assert.equal((await legacy('query',stale,owner,unobserved)).code,429);
      assert.equal(model.embeddings,1);
      assert.equal(model.links.length,0);
      assert.equal(model.writes,before);assert.equal(now.proofs,start.proofs);
      assert.deepEqual(await snapshot(),now);
    });
    if(process.argv.includes('--retrieval-browser')){
      const {exerciseBrowser}=await import('./cost-browser.mjs');
      for(const modern of [true,false]){
        let observedCharge;
        for(const observed of [true,false])await scenario('browser consecutive questions with '+(modern?'prepared':'legacy')+' search, observed='+observed,async({start,available})=>{
          monitor();
          const result=await exerciseBrowser({owner,bookId:modern?prepared.bookId:uuid(),prepared:modern,model:PRO,
            call:(user,path,data,token)=>call(user,path,data,token,observed?cfg:unobserved),fillBudget,observed});
          const now=await snapshot();
          if(observed){
            observedCharge=result.charged;
            const s=await audit();
            assert.equal(s.settled.operations,2);
            assert.equal(Number(s.settled.retrieval_attempts),result.attempts);
            assert.equal(Number(s.settled.verified_chat_credits),result.charged);
          }else{
            assert.equal(result.charged,observedCharge);
            assert.equal(now.proofs,start.proofs);
            assert.equal(model.links.length,0);
          }
          assert.equal(now.usages-start.usages,2);assert.equal(now.allocations-start.allocations,2);
          assert.equal(now.holds,start.holds);assert.equal(await balance(owner),available-result.charged);
        });
      }
    }
  } finally {counter.close();}
}

const linkSQL='select public.billing_record_retrieval_event($1,$2,$3,$4)';
const dir='sql/_audit/billing_055_staging_';
export async function verifyAttributionStorage({test,read,check,exec,rows,value,event,receipt,owner,other,write,snapshot}){
  const migration=read('sql/055_retrieval_cost_events.sql');
  const guard=migration.slice(migration.indexOf('do $$'),migration.indexOf('end $$;')+7);
  const pre=()=>check(dir+'before.sql');
  const after=()=>check(dir+'after.sql');
  await test('055 requires sandbox events, the private 054 writer, columns, unique keys and unused names',async()=>{
    assert.ok(migration.endsWith(read(dir+'after.sql')));
    assert.ok(guard.includes(read(dir+'before.sql').split('with checks as (')[1].split("select 'before_055'")[0]));
    for (const [name,fault] of [
      ['sandbox_only','delete from public.billing_events'],
      ['sandbox_only',()=>event(true)],
      ['private_sources','grant select on public.ai_cost_receipts to authenticated'],
      ['private_sources','alter table public.billing_chat_requests disable row level security'],
      ['receipts_054','grant execute on function public.billing_record_ai_cost(uuid,jsonb) to anon'],
      ['required_columns','alter table public.ai_cost_receipts rename supplier_nano to missing'],
      ['unique_keys','drop index public.usage_logs_usage_id_key'],
      ['names_available','create view public.ai_retrieval_events as select 1'],
    ]) {
      await exec('begin');
      try {
        if (typeof fault==='string') await exec(fault);else await fault();
        const [a]=await rows(read(dir+'before.sql'));
        assert.equal(a[name],false,name);assert.equal(a.ready,false);
        await assert.rejects(()=>exec(guard),/055 requires/);
      } finally {await exec('rollback');}
    }
  });
  await test('055 additive install, no previous receipt backfill, no client RPC, no direct table rights or wallet writes',async()=>{
    const a=receipt({source:'query',action:'bookQuery',reference:null,model:'gemini-embedding-2'},null,'output',{indexTokens:57});
    assert.equal(await write(owner,a),true);
    const start=await snapshot();
    const [before]=await pre();assert.equal(before.ready,true);
    await exec(migration);
    const [post]=await after();
    for(const k of ['private_table','worker_only','no_debit_trigger','sandbox_only']) assert.equal(post[k],true,k);
    for(const k of ['usage_rows','allocations','active_wallet_triggers','active_holds','bonus_balance','pack_balance'])
      assert.equal(post[k],before[k],k);
    assert.deepEqual(await snapshot(),start);
    assert.equal(post.link_events,0);
    assert.equal((await pre())[0].ready,false);
    await assert.rejects(()=>exec(migration),/055 requires/);await exec('rollback');
    const args=[owner,'b'.repeat(64),a.attempt_id,'attempt'];
    for (const r of ['anon','authenticated','service_role']) {
      await exec('set role '+r);
      try {
        await assert.rejects(()=>rows('select * from public.ai_retrieval_events'),/permission denied/);
        await assert.rejects(()=>exec('delete from public.ai_retrieval_events'),/permission denied/);
        if (r!=='service_role') await assert.rejects(()=>value(linkSQL,args),/permission denied/);
        else {
          for (const invalid of [[other,args[1],args[2],args[3]],[owner,'raw',args[2],args[3]],
            [owner,args[1],uuid(),'quoted'],[owner,args[1],uuid(),'attempt'],[owner,args[1],args[2],'failed'],
            [owner,args[1],uuid(),'raw'],[owner,null,uuid(),'attempt']])
            assert.equal(await value(linkSQL,invalid),false);
          assert.equal(await value(linkSQL,args),true);assert.equal(await value(linkSQL,args),true);
          assert.equal(await value(linkSQL,[owner,'a'.repeat(64),args[2],args[3]]),false);
        }
      } finally {await exec('reset role');}
    }
    assert.equal((await after())[0].link_events,1);
    assert.deepEqual(await snapshot(),start);
    await rows('delete from public.ai_cost_receipts where attempt_id=$1',[a.attempt_id]);
    assert.equal((await after())[0].link_events,0);
  });
}
