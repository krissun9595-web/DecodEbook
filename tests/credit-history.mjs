// Offline regression cases. Exercise the actual PostgREST cursor construction,
// credit history grouping and posted balances with synthetic, owner-scoped data.
import assert from 'node:assert/strict';
import {build} from 'esbuild';
import {randomUUID} from 'node:crypto';
const code = (await build({
  stdin:{contents:'export {fetchCreditHistory} from "./services/supabase"; export {creditHistoryRows} from "./components/CreditHistory";',resolveDir:process.cwd()},
  platform:'node',format:'esm',bundle:true,write:false,jsx:'automatic',
  define:{'process.env.NODE_ENV':'"production"','process.env.SUPABASE_URL':'"https://offline.invalid"','process.env.SUPABASE_ANON_KEY':'"test"'},
  plugins:[{name:'test-client',setup(b){
    b.onResolve({filter:/^@supabase\/supabase-js$/},()=>({path:'mock',namespace:'fake'}));
    b.onLoad({filter:/.*/,namespace:'fake'},()=>({contents:'export const createClient=()=>globalThis.testHistoryClient;'}));
  }}]
})).outputFiles[0].text;
const {fetchCreditHistory,creditHistoryRows:display}=await import('data:text/javascript;base64,'+Buffer.from(code).toString('base64'));
const time=n=>'2026-12-26T12:33:23.'+String(n).padStart(6,'0')+'+00:00';
const core='deepseek-flash',ultra='gemini-3.1-pro-preview';
const acct=balance=>({tier:'free',periodStart:'',monthly:500,used:500,bonus:balance,pack:0});
const entry=(n,cost,session,reason='translate',model=core,book='test')=>({
  type:'consume',usageRowId:String(n),created_at:time(n),session,reason,model,book,delta:-cost,
});
const session='Translation#'+randomUUID();
const events=[entry(1,2,session),entry(2,6,'Chat#'+randomUUID(),'chat',ultra),entry(3,1,session)];
for (const source of [events,[...events].reverse()]) {
  const visible=display(source,acct(991));
  assert.deepEqual(visible.map(x=>[x.label,x.delta,x.balance]),[['Translation',-3,991],['Chat',-6,992]]);
  assert.deepEqual(visible[0].parts.map(x=>x.balance),[991,998]);
  assert.deepEqual(visible.map(x=>x.mode),['Core','Ultra']);
}
console.log('PASS interleaved postings and microseconds: 998, 992, 991');
{
  const group=randomUUID();
  const visible=display([
    entry(1,340,'Video generation#'+randomUUID(),'videoVeo','veo-3.1-fast-generate-preview'),
    entry(2,2,'Video prompt#'+group,'videoPrompt','gemini-3.6-flash'),
    entry(3,285,'Video generation#'+group,'videoUltra','gemini-omni-1.2-flash'),
  ],acct(373));
  assert.deepEqual(visible.map(r=>[r.label,r.mode,r.delta,r.balance]),[
    ['Video generation','Ultra',-285,373],['Video prompt','',-2,658],['Video generation','Ultra',-340,660],
  ]);
}
console.log('PASS separate scene and Ultra render rows, older charges unchanged');
// Close-by but distinct operations must never be merged by time. A resumed
// page has one explicit operation ID and preserves both posted balances.
for(const resume of [false,true]){
  const a='Translation#'+randomUUID(),b=resume?a:'Translation#'+randomUUID();
  const first={...entry(1,1,a),created_at:'2026-12-27T14:41:13Z'};
  const next={...entry(2,1,b),created_at:'2026-12-27T14:41:20Z'};
  const shown=display([first,next],acct(10124));
  if(resume){
    assert.deepEqual(shown.map(x=>[x.mode,x.delta,x.balance]),[['Core',-2,10124]]);
    assert.deepEqual(shown[0].parts.map(x=>x.balance),[10124,10125]);
  } else assert.deepEqual(shown.map(x=>[x.mode,x.delta,x.balance]),[['Core',-1,10124],['Core',-1,10125]]);
}
console.log('PASS two independent operations seven seconds apart stay separate, one resumed page expands to both posted balances');
const sameId='Video generation#'+randomUUID();
const modes=display([
  entry(1,3,session),entry(2,2,session,'translate',ultra),entry(3,1,session,'translate',core,'different'),
  entry(4,1,undefined,'quickDefinition','gemini-2.5-flash-lite'),
  entry(5,1,undefined,'quickDefinition','gemini-3.6-flash'),
  entry(6,1,sameId,'videoPrompt','gemini-3.6-flash'),
  entry(7,1,sameId,'videoSeedance','dreamina-seedance-2-0-mini'),
  entry(8,1,'private-provider#x','redrawFigureTranslated','gemini-3-pro-image'),
  {...entry(9,0,session),type:'partial-marker'}
],acct(900));
assert.deepEqual(modes.map(r=>[r.label,r.mode]),[
  ['Figure redraw',''],['Video generation','Core'],['Video prompt',''],
  ['Definition','Ultra'],['Definition','Core'],['Translation','Core'],['Translation (Partial)','Mixed']
]);
assert.equal(display([entry(1,1,undefined,'other','unknown')])[0].balance,undefined);
console.log('PASS mode routing, mixed sessions, fixed steps, partial and different books, independent lookups');
const a=randomUUID(),b=randomUUID(),big=9007199254740993n;
const fake={usage_logs:[],credit_ledger:[]};
const all=Array.from({length:1002},(_,i)=>({user_id:a,id:String(big+BigInt(i)),created_at:time(1),
  session_id:session,action:'translate',credits_cost:1,model:core,book_title:'test'})).reverse();
fake.usage_logs=[{...all[0],user_id:b,credits_cost:5},...all];
fake.credit_ledger=[...all.slice(0,501).map(e=>({id:e.id,user_id:a,type:'earn',delta:1,reason:'Interest',created_at:time(0)}))];
let fail='',reads=0;
globalThis.testHistoryClient={from(table){
  let owner,limit,path;
  const order=[];
  const chain={
    select(s){assert.match(s,/^id::text/);return this;},
    eq(col,v){assert.equal(col,'user_id');owner=v;return this;},
    order(col,o){assert(!o.ascending);order.push(col);return this;},
    or(q){path=q;return this;},
    abortSignal(signal){signal.throwIfAborted();return this;},
    limit(n){limit=n;return this;},
    then(resolve){
      reads++;
      assert.deepEqual(order,['created_at','id']);assert.ok(owner);assert(limit<=500);
      const source=fake[table].filter(e=>e.user_id===owner);
      let start=0;
      if(path){
        const m=path.match(/^created_at\.lt\.([^,]+),and\(created_at\.eq\.\1,id\.lt\.(\d+)\)$/);
        assert(m);start=source.findIndex(r=>r.id===m[2]&&r.created_at===m[1])+1;assert(start);
      }
      if(fail===table&&start>0)return resolve({error:{message:'test'}});
      resolve({data:source.slice(start,start+limit)});
    }
  };
  return chain;
}};
const rows=await fetchCreditHistory(a,500);
assert.equal(reads,5);assert.equal(rows.length,1503);
const groups=display(rows,acct(17));
assert.equal(groups.length,502);assert.equal(groups[0].delta,-1002);assert.equal(groups[0].parts.length,1002);
assert.equal(groups[0].parts[0].usageRowId,String(big+1001n));
assert.equal(groups[1].balance,1019);
assert.equal((await fetchCreditHistory(b))[0].delta,-5);
for(const table of ['usage_logs','credit_ledger']){
  fail=table;await assert.rejects(()=>fetchCreditHistory(a),/unavailable/);
}
await assert.rejects(()=>fetchCreditHistory(a,500,AbortSignal.abort()),/unavailable/);
console.log('PASS 1,503 rows in five pages, bigint cursors, owner isolation and no partial totals');
