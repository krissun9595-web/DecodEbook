// This QA entry only accepts an empty request with a per-run challenge.
// It never imports a browser file, runs a migration, or debits a wallet.
import {headings,source} from './structure-fixture.mjs';
import {prepareBookBudget,STRUCTURE_MODEL} from '../../worker/bookAnalysisBudget.ts';
import {createBookProvider} from '../../worker/bookAnalysisProvider.ts';
import {INDEX_MODEL,upperBoundNanoUSD} from '../../worker/bookIndexUsage.ts';
const valid=()=>Date.now()<__END__ && (__DRY__ || Date.now()<Date.UTC(2027,0,1));
const requireTrue=v=>{if(!v)throw Error('Guard');};
const path='https://generativelanguage.googleapis.com/v1beta/';
let consumed=false;

async function probe(env,emit){
  const stats={counts:0,generations:0,batches:0,exposureNanoUSD:0};
  const reserve=n=>{
    requireTrue(Number.isSafeInteger(n)&&n>0&&stats.exposureNanoUSD+n<=300000000);
    stats.exposureNanoUSD+=n;
  };
  let budget,phase='preflight';
  const signal=AbortSignal.timeout(135000);
  let firstBatch;
  const limited=async(url,init)=>{
    requireTrue(valid()&&!signal.aborted&&init.method==='POST'&&init.redirect==='manual');
    const body=JSON.parse(init.body);
    const structure='models/'+STRUCTURE_MODEL;
    if(url===path+INDEX_MODEL+':countTokens'||url===path+structure+':countTokens'){
      requireTrue(++stats.counts<=10);
      if(body.contents)requireTrue(body.contents.length<=96);
    }else if(url===path+structure+':generateContent'){
      const cap=[4096,8192][stats.generations];
      requireTrue(budget?.analysis.body===init.body&&budget.analysis.input<=40000&&
        body.generationConfig.candidateCount===1&&body.generationConfig.maxOutputTokens===cap&&
        body.generationConfig.thinkingConfig.thinkingBudget===0);
      // Reserve the whole input window regardless of implicit cache hits.
      reserve(40000*750+cap*3750);
      stats.generations++;
    }else if(url===path+INDEX_MODEL+':batchEmbedContents'){
      requireTrue(stats.batches===0&&body.requests?.length===96&&init.body===budget?.batchRequest(1));
      reserve(upperBoundNanoUSD(96));
      stats.batches++;
    }else throw Error('Endpoint');
    return fetch(url,init);
  };
  const provider=createBookProvider(env,limited);
  try{
    emit({stage:'start',at:Date.now(),chars:source.length,chapters:headings.length});
    for(const outputLimit of [4096,8192]){
      phase='preflight';
      const start=Date.now();
      budget=await prepareBookBudget('synthetic',source,'text',{available:1000,indexBudgetNanoUSD:600000000,
        outputLimit,maxCountRequests:5},async(model,body,active)=>{
          const result=await provider.count(model,body,active);
          if(model===INDEX_MODEL && body.contents.length===96){
            if(firstBatch!==undefined)requireTrue(firstBatch===result.totalTokens);
            firstBatch=result.totalTokens;
          }
          return result;
        },signal);
      requireTrue(firstBatch>0&&budget.plan.batches.length===2&&budget.plan.batches[0].count===96);
      emit({stage:phase,outputLimit,ms:Date.now()-start,structureIn:budget.analysis.input,
        indexIn:budget.index.maxTokens,firstBatch,maximum:budget.maximum,passages:budget.plan.count});
      phase='structure';
      const began=Date.now();
      let stop='unknown',usage={};
      const observed=createBookProvider(env,async(url,init)=>{
        // Keep the same spending guard even when the structured reply is truncated.
        requireTrue(url===path+'models/'+STRUCTURE_MODEL+':generateContent'&&init.body===budget.analysis.body);
        const res=await limited(url,init);
        if(!res.ok)throw Error('upstream');
        const data=await res.json();
        const reason=data?.candidates?.[0]?.finishReason;
        stop=['STOP','MAX_TOKENS'].includes(reason)?reason:'other';
        const u=data?.usageMetadata;
        const num=v=>Number.isSafeInteger(v)&&v>=0?v:null;
        usage={input:num(u?.promptTokenCount),output:num(u?.candidatesTokenCount),
          cached:num(u?.cachedContentTokenCount),thoughts:num(u?.thoughtsTokenCount)};
        return Response.json(data);
      });
      let actual;
      try { actual=await observed.analyze(budget.analysis,'synthetic-book',signal); }
      catch(e){
        emit({stage:phase,stop,outputLimit,...usage,delivered:false,ms:Date.now()-began});
        if(stop==='MAX_TOKENS'&&usage.input>0&&usage.input<=40000&&usage.output>0&&usage.output<=outputLimit)continue;
        throw e;
      }
      requireTrue(usage.input>0&&usage.input<=40000&&usage.output>0&&usage.output<=outputLimit);
      const returned=actual.structure.chapters;
      const ids=returned.map(c=>(c.sourceHeading||c.title).match(/Lantern Point (\d{4})/i)?.[1]);
      const hits=headings.filter((_,i)=>ids.includes(String(i+1000))).length;
      emit({stage:phase,stop,outputLimit,...usage,delivered:true,returned:returned.length,hits,
        exactOrder:ids.length===82&&ids.every((x,i)=>x===String(i+1000)),credits:actual.receipt.credits,
        review:actual.receipt.review,ms:Date.now()-began});
    }
    phase='index';
    const began=Date.now();
    const packet=await provider.embed(budget,1,signal);
    emit({stage:phase,units:packet.receipt.count,expected:firstBatch,actual:packet.receipt.tokens,
      matches:packet.receipt.tokens===firstBatch,ms:Date.now()-began});
    emit({stage:'complete',ok:true,...stats,at:Date.now()});
  }catch{emit({stage:'stopped',phase,ok:false,...stats});}
}
export default {async fetch(request,env){
  const id=__ID__,key=env.GEMINI_EMBEDDING_API_KEY;
  if(!valid()||env.ENVIRONMENT!=='staging'||new URL(request.url).pathname!=='/synthetic'||
     request.headers.get('X-Preview-Key')!==__ACCESS__||request.headers.get('X-Run')!==id)return new Response(null,{status:404});
  const ready=!!key?.trim()&&!!env.GEMINI_API_KEY?.trim()&&key.trim()!==env.GEMINI_API_KEY.trim();
  if(request.method==='GET')return Response.json({id,ready});
  if(!ready||request.method!=='POST'||consumed||(await request.arrayBuffer()).byteLength||consumed)return new Response(null,{status:409});
  consumed=true;
  return new Response(new ReadableStream({async start(controller){
    try{await probe(env,item=>controller.enqueue(new TextEncoder().encode(JSON.stringify({id,...item})+'\n')));}
    finally{controller.close();}
  }}),{headers:{'Content-Type':'application/x-ndjson','Cache-Control':'no-store'}});
}};
