// Measure upload size, time to first progress, and incremental replies at
// the real HTTP boundary. No model, Supabase, access to books or wallet.
import {handleBookTask} from '../../worker/bookPreparationRoute';
import {compileIndex} from '../../worker/bookIndexPlan';
let consumed=false;
const waitFor=ms=>__DRY__?Promise.resolve():new Promise(resolve=>setTimeout(resolve,ms));
const id=__ID__,job='a1111111-1111-4111-8111-111111111111';
const required='The blue lighthouse sends a signal. ';
export default {async fetch(request,env) {
  if (Date.now()>__END__ || env.ENVIRONMENT!=='staging' ||
      new URL(request.url).pathname!=='/synthetic' || request.headers.get('X-Run')!==id ||
      request.headers.get('X-Preview-Key')!==__ACCESS__) return new Response(null,{status:404});
  if(request.method==='GET')return Response.json({id,ready:true});
  if(consumed||request.method!=='POST')return new Response(null,{status:409});
  consumed=true;
  const started=Date.now();
  let total=0,chars=0,completed=0;
  const tasks={
    async begin(content,kind){
      if(kind!=='text'||content.length!==1616628||content!==required.repeat(45000).slice(0,1616628))throw Error();
      chars=content.length;
      const {plan}=await compileIndex('gateway-only',content,'text');
      total=plan.batches.length;
      if(total<12||total>31)throw Error();
      await waitFor(17152);
      return {job,completed,total,state:'indexing'};
    },
    async batch(key,n){
      if(key!==job||n!==completed+1||n>9)throw Error();
      await waitFor(1682);
      return {job,completed:++completed,total,state:'indexing'};
    },
  };
  const response=await handleBookTask(request,'begin',tasks);
  if(!response.ok)return response;
  const en=new TextEncoder();
  return new Response(response.body.pipeThrough(new TransformStream({transform(chunk,out){
    const row=JSON.parse(new TextDecoder().decode(chunk));
    if(row.job!==job||!['indexing','continue'].includes(row.state))throw Error();
    const event={id,stage:row.state,chars,completed:row.completed,total,ms:Date.now()-started};
    if(row.state==='continue')event.ok=completed>0&&row.completed===completed;
    out.enqueue(en.encode(JSON.stringify(event)+'\n'));
  }})),{headers:{'Content-Type':'application/x-ndjson','Cache-Control':'no-store'}});
}};
