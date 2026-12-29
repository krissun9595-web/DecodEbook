// The injected fetch wrapper only permits the fixed generation endpoints.
// Only the following fixed models and synthetic experiment are permitted.
import { MAX_TOKENS_PER_INPUT, INDEX_MODEL, inspectIndexResponse, textInput, upperBoundNanoUSD } from '../../worker/bookIndexUsage.ts';
const host='https://generativelanguage.googleapis.com/v1beta/models/';
const oldModel='models/gemini-embedding-001', core='gemini-3.6-flash';
const limit=120_000; // micro-USD, pre-tax
let run;
const requireThat=(v,reason)=>{if(!v)throw Error(reason);};
export function startQuality(env) {
  requireThat(!run && env.ENVIRONMENT==='staging' && env.GEMINI_API_KEY && env.GEMINI_EMBEDDING_API_KEY &&
    env.GEMINI_API_KEY.trim()!==env.GEMINI_EMBEDDING_API_KEY.trim(),'environment');
  run={env,micro:0,generationMicro:0,old:0,candidate:0,observedIndex:0,observedQuery:0,counts:0,answers:0};
}
export function endQuality(){
  const {env,counted,...safe}=run||{};
  run=null;
  return safe;
}
function reserve(amount){
  requireThat(Number.isSafeInteger(amount)&&amount>0 && run.micro+amount<=limit,'budget');
  run.micro+=amount;
}
export async function vectors(model,texts,kind){
  const current=model==='candidate', n=texts.length;
  const target=current?INDEX_MODEL:oldModel;
  const isQuery=kind==='query';
  requireThat((current||model==='old')&&n>0 && n<40 && run[model]+n<=39 &&
    (isQuery?n===1 && run[model]>=30:n===30 && run[model]===0) &&
    texts.every(t=>typeof t==='string'&&t.length>0&&t.length<=1201),'vector_input');
  const requests=texts.map(s=>current?textInput(s,kind):({
    model:target,outputDimensionality:768,content:{parts:[{text:s}]},
    taskType:isQuery?'RETRIEVAL_QUERY':'RETRIEVAL_DOCUMENT',
  }));
  reserve(Math.ceil(current?upperBoundNanoUSD(n)/1000:n*2048*.15));
  run[model]+=n;
  const res=await globalThis.fetch(host+target.slice('models/'.length)+':batchEmbedContents',{
    method:'POST',redirect:'manual',signal:AbortSignal.timeout(20000),
    headers:{'Content-Type':'application/json','x-goog-api-key':run.env.GEMINI_EMBEDDING_API_KEY},
    body:JSON.stringify({requests}),
  });
  requireThat(res.ok,'vector_http');
  const result=inspectIndexResponse(await res.json(),n,true);
  if (current) {
    requireThat(result.meter.tokens>=n && result.meter.tokens<=n*MAX_TOKENS_PER_INPUT,'usage');
    run[isQuery?'observedQuery':'observedIndex']+=result.meter.tokens;
  }
  return result;
}
async function wrapped(path,options) {
  const body=JSON.parse(options.body);
  const count=path===host+core+':countTokens';
  requireThat(count||path===host+core+':generateContent','route');
  requireThat(options.method==='POST' && options.redirect==='manual' &&
    new Headers(options.headers).get('x-goog-api-key')===run.env.GEMINI_API_KEY,'key');
  let provision=0;
  if(count){
    requireThat(run.counts<10&&body.generateContentRequest.model==='models/'+core,'count');
    run.counts++;
  }else{
    requireThat(run.answers<10 && run.counted===JSON.stringify(body) &&
      run.input>0 && run.input<=5200 && body.generationConfig.candidateCount===1 &&
      body.generationConfig.maxOutputTokens===2048 && body.generationConfig.thinkingConfig.thinkingBudget===0 &&
      !body.tools && !body.cachedContent,'generation');
    provision=Math.ceil((run.input+256)*.75+2048*3.75);
    reserve(provision);
    run.counted=null;
    run.answers++;
  }
  const res=await globalThis.fetch(path,options);
  if(!res.ok)return res;
  const data=await res.json();
  if(count){
    const {model,...payload}=body.generateContentRequest;
    run.counted=JSON.stringify(payload);
    run.input=data.totalTokens;
  }else{
    const m=data.usageMetadata;
    const {promptTokenCount:input,candidatesTokenCount:output,thoughtsTokenCount:thought=0,cachedContentTokenCount:cached=0}=m;
    requireThat(input===run.input && [input,output,thought,cached].every(v=>Number.isSafeInteger(v)&&v>=0) &&
      cached<=input && output>0 && !m.toolUsePromptTokenCount && data.modelVersion?.startsWith(core),'generation_usage');
    const actual=Math.ceil((input-cached)*.75+cached*.075+(output+thought)*3.75);
    requireThat(actual<=provision,'generation_limit');
    run.micro+=actual-provision;
    run.generationMicro+=actual;
  }
  return Response.json(data);
}
export {wrapped as fetch};
