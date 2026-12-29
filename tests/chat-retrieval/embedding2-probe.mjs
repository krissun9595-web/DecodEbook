// Fixed synthetic measurement only. No input documents, user IDs, DB or model answers.
import { INDEX_MODEL, NANO_USD_PER_TOKEN, MAX_TOKENS_PER_INPUT, inspectIndexResponse, textInput,
  upperBoundNanoUSD } from '../../worker/bookIndexUsage.ts';

const base = 'https://generativelanguage.googleapis.com/v1beta/' + INDEX_MODEL + ':';
const limit = 10_000_000; // nano-USD
const samples = [
  textInput('In the west wing of the gallery, a volunteer catalogued a brass clock. The note called for one inspection in late summer. '.repeat(9)),
  textInput('冬至前，馆员在北侧阅览室整理旧档案。他把三十七份记录装进青色纸盒，放回第三层书架。窗外落起细雪，图书馆照常在下午五点闭馆。'.repeat(16)),
];
const similarity=(a,b)=>{
  let aa=0,bb=0,ab=0;
  for(let i=0;i<a.length;i++){aa+=a[i]*a[i];bb+=b[i]*b[i];ab+=a[i]*b[i];}
  return ab/Math.sqrt(aa*bb);
};

export async function probe(key,emit) {
  let units=0, stage='start', requestCount=0, lastStatus=null, checkpoint='setup';
  const started=Date.now();
  const request=async(method,body,count)=>{
    if(upperBoundNanoUSD(units+count)>limit || Date.now()-started>115_000) throw Error('cap');
    checkpoint='prepare';
    lastStatus=null;
    // Workers supports manual or follow. Never send the credential on redirects.
    const req=new Request(base+method,{
      method:'POST',redirect:'manual',signal:AbortSignal.timeout(15_000),
      headers:{'Content-Type':'application/json','x-goog-api-key':key},body:JSON.stringify(body),
    });
    units+=count;
    requestCount++;
    checkpoint='dispatch';
    const response=await fetch(req);
    lastStatus=response.status;
    checkpoint='response';
    if(!response.ok) return null;
    return await response.json();
  };
  try {
    emit({stage,started,limitNanoUSD:limit,maxUnits:6,maxNanoUSD:upperBoundNanoUSD(6)});
    const before=[],single=[];
    for(const [n,input] of samples.entries()){
      stage=n?'preflight-zh':'preflight-en';
      const data=await request('countTokens',{contents:[input.content]},1);
      const tokens=data?.totalTokens;
      if(!data && ![400,404,405,501].includes(lastStatus))throw Error('preflight');
      before.push(Number.isSafeInteger(tokens)&&tokens>0&&tokens<=MAX_TOKENS_PER_INPUT?tokens:null);
      emit({stage,status:lastStatus,tokens:before[n]});
    }
    for(const [n,input] of samples.entries()){
      stage=n?'single-zh':'single-en';
      const t=Date.now();
      const value=inspectIndexResponse(await request('embedContent',input,1),1,false);
      single.push(value);
      emit({stage,status:lastStatus,ms:Date.now()-t,dimensions:value.vectors[0].length,...value.meter});
    }
    stage='batch-en-zh';
    const t=Date.now();
    const batch=inspectIndexResponse(await request('batchEmbedContents',{requests:samples},2),2,true);
    const ordered=single.every((v,i)=>similarity(v.vectors[0],batch.vectors[i])>=0.999);
    emit({stage,status:lastStatus,ms:Date.now()-t,ordered,outputs:batch.vectors.length,...batch.meter});
    const measured=single.map(item=>item.meter.tokens);
    const preflightMatches=before.every((n,i)=>n!==null && n===measured[i]);
    const singles=measured.includes(null)?null:measured[0]+measured[1];
    const batchMatches=singles!==null && batch.meter.tokens===singles;
    const recordedTokens=batchMatches?singles*2:null;
    emit({stage:'complete',ok:ordered,ended:Date.now(),preflightMatches,batchMatches,recordedTokens,
      expectedNanoUSD:recordedTokens===null?null:recordedTokens*NANO_USD_PER_TOKEN,
      ceilingNanoUSD:upperBoundNanoUSD(units),requestCount,invoiceVerified:false});
  } catch {
    emit({stage,ok:false,stopped:true,checkpoint,ended:Date.now(),status:lastStatus,ceilingNanoUSD:upperBoundNanoUSD(units),requestCount});
  }
}

let used=false;
export default {
  async fetch(req,env){
    const path=new URL(req.url);
    if(env.ENVIRONMENT!=='staging' || Date.now()>=__END__ || path.pathname!=='/synthetic' || path.search ||
      req.headers.get('X-Preview-Key')!==__ACCESS__ || req.headers.get('X-Run')!==__ID__)
      return new Response(null,{status:404});
    const key=env.GEMINI_EMBEDDING_API_KEY?.trim();
    const ready=!!key && !!env.GEMINI_API_KEY?.trim() && key!==env.GEMINI_API_KEY.trim();
    if(req.method==='GET')return Response.json({ready,id:__ID__});
    if(!ready || used || req.method!=='POST') return new Response(null,{status:409});
    // A bodyless POST may reach workerd as an empty stream.
    if ((req.body && (await req.arrayBuffer()).byteLength!==0) || used || Date.now()>=__END__)
      return new Response(null,{status:409});
    used=true;
    const encoder=new TextEncoder();
    const stream=new ReadableStream({
      async start(controller){
        try{await probe(key,event=>controller.enqueue(encoder.encode(JSON.stringify({id:__ID__,...event})+'\n')));}
        finally{controller.close();}
      },
    });
    return new Response(stream,{headers:{'Content-Type':'application/x-ndjson','Cache-Control':'no-store'}});
  },
};
