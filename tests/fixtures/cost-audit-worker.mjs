// Isolated fetch adapter. No provider, project or deployed Worker is contacted.
import assert from 'node:assert/strict';
import { budgetFixture } from '../chat-retrieval/budget-fixture.mjs';

export function localWorker({worker,RetrievalBudget,query,value,dbOwner,settings,provider,writeMode='normal',loseStore=false,
  identity={},usageWrite='normal'}) {
  const previous=globalThis.fetch;
  const budget=budgetFixture(RetrievalBudget,settings);
  const kv=new Map(),writes=[],posted=[],sent=[],errors=[],traces=[];
  const response=(v,status=200)=>Response.json(v,{status});
  let count=0;
  const env={...settings,RETRIEVAL_BUDGET:budget.binding,
    SUPABASE_URL:'https://db.invalid',SUPABASE_SERVICE_ROLE_KEY:'local-service',
    SUPABASE_ANON_KEY:'local-anon',GEMINI_API_KEY:'local-fake',GEMINI_EMBEDDING_API_KEY:'local-vector',
    FAL_API_KEY:'local-fake',DEEPSEEK_API_KEY:'local-fake',BYTEPLUS_API_KEY:'local-fake',
    RATE_LIMIT:{get:async k=>{count++;return kv.get(k)??null;},put:async (k,v)=>{count++;kv.set(k,v);}}};
  const dispatch=async(input,init={})=>{
    count++;
    const {hostname,pathname}=new URL(input);
    const h=new Headers(init.headers);
    if(hostname==='db.invalid' && pathname==='/auth/v1/user'){
      assert.equal(h.get('authorization'),'Bearer '+dbOwner);
      return response({...identity,id:dbOwner});
    }
    const p=init.body instanceof ReadableStream?await new Response(init.body).json():JSON.parse(init.body||'{}');
    if(hostname!=='db.invalid'){
      assert(['api.deepseek.com','fal.run','ark.ap-southeast.bytepluses.com','generativelanguage.googleapis.com'].includes(hostname));
      assert(!h.has('X-Db-Retrieval'));
      sent.push({pathname,p});
      const answer=await provider(pathname,p,init);
      return answer instanceof Response ? answer : response(answer);
    }
    assert.equal(h.get('apikey'),'local-service');
    if(pathname==='/rest/v1/usage_logs'){
      if(!init.method || init.method==='GET'){
        const search=new URL(input).searchParams;
        assert.equal(search.get('user_id'),'eq.'+dbOwner);
        return response(await query('select * from usage_logs where user_id=$1 and usage_id=$2',
          [dbOwner,search.get('usage_id').slice(3)]));
      }
      if(usageWrite==='unavailable') return response({},503);
      posted.push(p);
      const cols=Object.keys(p);
      assert.ok(cols.every(k=>/^[a-z_]+$/.test(k)));
      const rows=await query('insert into usage_logs('+cols.join()+') values('+cols.map((_,i)=>'$'+(i+1)).join()+
        ') on conflict(usage_id) do nothing returning *',Object.values(p));
      if(usageWrite==='lost' && rows.length) return response({},503);
      if(usageWrite==='lost_both') return null;
      return response(h.get('prefer')?.includes('return=representation') ? rows : {});
    }
    if(pathname==='/rest/v1/rpc/billing_cost_window_056'){
      assert.deepEqual(p,{});
      assert(init.signal);
      if(writeMode==='scope_missing') return response({},404);
      if(writeMode==='scope_unavailable') return response({},503);
      return response(await value('select public.billing_cost_window_056()'));
    }
    assert.match(pathname,/^\/rest\/v1\/rpc\/(book_prepare_[a-z_]+|billing_record_cost_audit_056|billing_chat_(quote|start|status|finish)|reserve_credits|billing_release_reservation|get_user_credits|get_available_with_holds)$/);
    const name=pathname.split('/').at(-1);
    const names=Object.keys(p);
    assert(names.every(k=>/^p_[a-z_]+$/.test(k)));
    const audit=name==='billing_record_cost_audit_056';
    if(audit){
      assert.deepEqual([...names].sort(),['p_rows','p_user']);
      assert.equal(p.p_user,dbOwner);
      assert.ok(init.signal);
      writes.push(p.p_rows);
      if(writeMode==='missing')return response({},404);
    }
    const result=await value('select '+name+'('+names.map((k,i)=>k+'=> $'+(i+1)).join(',')+')',
      Object.values(p).map(v=>v!==null && typeof v==='object'?JSON.stringify(v):v));
    if (audit && (writeMode==='no_ack' ||
        (writeMode==='lost' && writes.filter(rows=>rows[0].attempt_id===p.p_rows[0].attempt_id).length===1)))
      return response({},503);
    if(loseStore && ['book_prepare_structure','book_prepare_store'].includes(name))return response({},503);
    return response(result);
  };
  globalThis.fetch=async(...args)=>{
    let result;
    try{result=await dispatch(...args);}catch(error){errors.push(error);throw error;}
    if(result===null)throw new TypeError('Local test of a dropped reply');
    return result;
  };
  async function request(path,payload,headers={}){
    const tasks=[],start=budget.requests.length,initial=count;
    const req=new Request('https://test.invalid/api/'+path,{method:payload===undefined?'GET':'POST',
      headers:{authorization:'Bearer '+dbOwner,'Content-Type':'application/json',...headers},
      body:payload===undefined?undefined:JSON.stringify(payload)});
    const res=await worker.fetch(req,env,{waitUntil:p=>tasks.push(p)});
    const bytes=await res.arrayBuffer();
    for(const task of tasks) await task;
    if(errors.length)throw errors.shift();
    traces.push({path,requests:count-initial+budget.requests.length-start});
    return new Response(bytes,{status:res.status,headers:res.headers});
  }
  return {request,writes,sent,posted,traces,env,fillBudget(){
    budget.storage.sql.exec('UPDATE daily SET query=200');
  },close(){
    globalThis.fetch=previous;
    budget.close();
    if(errors.length)throw errors.shift();
  }};
}
