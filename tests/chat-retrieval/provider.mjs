// Injected by esbuild into the opt-in synthetic preview only. No live user, DB or storage path.
// Costs are in millionths of a US dollar. A failed request retains its entire provision.
const host = 'https://generativelanguage.googleapis.com/v1beta/models/';
const core = 'gemini-3.6-flash';
const embedding = 'gemini-embedding-001';
const ceiling = 46_000; // leave $0.004 headroom under the agreed $0.05
let state;
export function start(env) {
  if (state || env.ENVIRONMENT !== 'staging' || !env.GEMINI_API_KEY || !env.GEMINI_EMBEDDING_API_KEY ||
      env.GEMINI_API_KEY.trim() === env.GEMINI_EMBEDDING_API_KEY.trim()) throw Error('bindings');
  state={env,embeddings:0, vectorCalls:0, counts:0, generations:0, micro:0, last:null, samePrompt:true,
    counted:null, input:0, generationMicro:0, vectorCeiling:0, matches:0};
}
export function metrics() {
  if (!state) return {};
  const {env,counted,input,...safe}=state;
  return {...safe};
}
export function finish() { state=null; }
const permit = (condition,code) => { if(!condition) throw Error(code); };
function commit(amount) {
  permit(Number.isFinite(amount) && amount>0 && state.micro+amount<=ceiling,'budget');
  state.micro+=amount;
}
async function probeFetch(path, init) {
  const s=state;
  permit(s && init?.method==='POST' && init.redirect==='manual','request');
  const vector=path===host+embedding+':batchEmbedContents';
  const count=path===host+core+':countTokens';
  const answer=path===host+core+':generateContent';
  permit(vector||count||answer,'endpoint');
  const key=new Headers(init.headers).get('x-goog-api-key');
  permit(key===s.env[vector?'GEMINI_EMBEDDING_API_KEY':'GEMINI_API_KEY'],'binding');
  const payload=JSON.parse(init.body);
  let provision=0;
  if (vector) {
    const n=payload.requests.length;
    permit(n>0 && s.embeddings+n<=48 && s.vectorCalls<9 && payload.requests.every(p=>
      p.model==='models/'+embedding && p.outputDimensionality===768 && p.content.parts.length===1 &&
      p.content.parts[0].text.length<=1201 && ['RETRIEVAL_QUERY','RETRIEVAL_DOCUMENT'].includes(p.taskType)),'vectors');
    // The embedding API does not promise a usage counter. Charge the full model input
    // limit per submitted text against our internal budget, even for a short question.
    const bound=Math.ceil(n*2048*0.15);
    commit(bound);
    s.vectorCeiling+=bound;
    s.vectorCalls++;
    s.embeddings+=n;
  } else if (count) {
    permit(s.counts<12 && payload.generateContentRequest.model==='models/'+core,'count');
    s.counts++;
  } else {
    s.samePrompt &&= s.counted===JSON.stringify(payload);
    permit(s.samePrompt && s.generations<6 && s.input>0 && s.input<=4200 &&
      payload.generationConfig.candidateCount===1 && payload.generationConfig.maxOutputTokens===2048 &&
      payload.generationConfig.thinkingConfig.thinkingBudget===0 && !payload.tools && !payload.cachedContent,'generation');
    provision=Math.ceil((s.input+256)*0.75+2048*3.75);
    commit(provision);
    s.generations++;
    s.counted=null;
  }
  s.last={kind:vector?'vectors':count?'count':'core',status:0};
  const response=await globalThis.fetch(path,init);
  s.last.status=response.status;
  if (!response.ok || vector) return response;
  const data=await response.json();
  if(count) {
    const {model,...body}=payload.generateContentRequest;
    s.counted=JSON.stringify(body);
    s.input=data.totalTokens;
  } else {
    const usage=data.usageMetadata;
    const input=usage?.promptTokenCount, output=usage?.candidatesTokenCount;
    const thought=usage?.thoughtsTokenCount??0, cached=usage?.cachedContentTokenCount??0;
    permit([input,output,thought,cached].every(n=>Number.isSafeInteger(n)&&n>=0) && cached<=input &&
      input>0 && output>0 && !usage.toolUsePromptTokenCount,'usage');
    const measured=Math.ceil((input-cached)*0.75+cached*0.075+(output+thought)*3.75);
    permit(measured<=provision,'overrun');
    s.micro+=measured-provision;
    s.generationMicro+=measured;
    if(data.modelVersion?.startsWith(core)) s.matches++;
  }
  return Response.json(data);
}
export {probeFetch as fetch};
