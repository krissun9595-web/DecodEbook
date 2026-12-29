// This file is bundled only into a temporary Staging development preview by preview.mjs.
// There is no application route, free-form prompt input, arbitrary URL or credential export.
import { expandPromptSentinels } from '../../worker/prompts.ts';

const model='gemini-3.6-flash';
const version='models/'+model;
const service='https://generativelanguage.googleapis.com/v1beta/';
const systemInstruction={parts:[{text:expandPromptSentinels('@@DBP@@{"k":"chatSys","v":{}}')}]};
const config={candidateCount:1,maxOutputTokens:64,thinkingConfig:{thinkingBudget:0}};
const turn=(role,text)=>({role,parts:[{text}]});
const json=data=>Response.json({...data,session:__LAB_ID__},{headers:{'Cache-Control':'no-store'}});
const int=n=>Number.isSafeInteger(n) && n>=0 ? n : null;
const stamp=value=>Number.isFinite(Date.parse(value)) ? Date.parse(value) : null;
const numberOfRows=__LAB_LARGE__ ? 3580 : 186;

function fixture(n,secondary=false) {
  const id=__LAB_ID__;
  let state=parseInt(id.slice(0,8),16);
  const lines=['Fictional archive. Catalogue '+id+(secondary?' B':' A')+'. Each entry has its own seal.'];
  const codes=[],positions=[numberOfRows-7,12,Math.floor(numberOfRows/2),numberOfRows-23,41,66];
  for(let i=1;i<=numberOfRows;i++) {
    state=(Math.imul(1664525,state)+1013904223)>>>0;
    const code='SL'+(100000+state%900000);
    codes.push(code);
    lines.push('Entry '+i+'. The boats set out from dock '+(state%251+1)+' with maps of the valley and samples from the western shore. The clerk filed this record under seal '+code+'. The local station kept the matching receipt for inspection.');
  }
  const history=[];
  for(let j=0;j<=n;j++) {
    history.push(turn('user','What is the seal code of entry '+positions[j]+'? Reply with just the code.'));
    if(j<n) history.push(turn('model',codes[positions[j]-1]));
  }
  return {doc:turn('user',lines.join('\n')),history,answer:codes[positions[n]-1]};
}

function failure(status,data) {
  const error=data?.error;
  const label=String(error?.status||'').match(/^[A-Z_]{2,48}$/)?.[0];
  const raw=String(error?.message||'');
  const reason=/prepay|prepayment|balance.*depleted/i.test(raw)?'prepaid':
    /minimum|too small/i.test(raw)?'minimum':
    /not (found|exist)|expired/i.test(raw)?'absent':
    /not support/i.test(raw)?'unsupported':
    /api key/i.test(raw)?'key':
    /quota|rate limit/i.test(raw)?'limit':
    /system.?instruction/i.test(raw)?'instruction':null;
  return {ok:false,status,code:label||'UPSTREAM',reason};
}

async function call(env,method,path,body) {
  const start=Date.now();
  const res=await fetch(service+path,{
    method,headers:{'x-goog-api-key':env.GEMINI_API_KEY,'Content-Type':'application/json'},
    body:body && JSON.stringify(body),redirect:'manual',signal:AbortSignal.timeout(30000),
  });
  if(res.ok && path.includes(':streamGenerateContent')) return stream(res,start);
  const data=await res.json().catch(()=>({}));
  const ms=Date.now()-start;
  if(!res.ok)return {...failure(res.status,data),ms};
  return {ok:true,status:res.status,ms,data};
}

function request(n,cache) {
  const {doc,history}=fixture(n);
  return {
    ...(cache ? {cachedContent:cache} : {systemInstruction}),
    contents:cache ? history : [doc,...history],
    generationConfig:config,
  };
}
async function count(env,body) {
  const result=await call(env,'POST',version+':countTokens',{generateContentRequest:{model:version,...body}});
  if(!result.ok)return result;
  return {ok:true,tokens:int(result.data.totalTokens),cached:int(result.data.cachedContentTokenCount),ms:result.ms};
}

async function probe(env) {
  const {doc}=fixture(0);
  const fixed=await count(env,{systemInstruction,contents:[doc]});
  if(!fixed.ok)return {...fixed,where:'fixed'};
  const first=await count(env,request(0));
  if(!first.ok)return {...first,where:'first'};
  const last=await count(env,request(5));
  if(!last.ok)return {...last,where:'last'};
  return {ok:true,fixed,first,last};
}

// Consume each final usage snapshot only once. Discard the generated string after
// checking for the expected answer. Neither raw provider frames nor text leave the preview.
async function stream(res,start) {
  const reader=res.body.getReader(),decoder=new TextDecoder();
  const payload={text:'',firstMs:null};
  let buffer='',size=0;
  function accept(line) {
    if(!line.startsWith('data:'))return;
    const value=line.slice(5).trim();
    if(!value || value==='[DONE]')return;
    const data=JSON.parse(value);
    if(data.error) throw new Error('stream failed');
    const candidate=data.candidates?.[0];
    const text=candidate?.content?.parts?.filter(p=>!p.thought).map(p=>p.text||'').join('')||'';
    if(text && payload.firstMs==null) payload.firstMs=Date.now()-start;
    payload.text+=text;
    if(data.usageMetadata) payload.usageMetadata=data.usageMetadata;
    if(candidate?.finishReason) payload.finish=candidate.finishReason;
    if(data.modelVersion) payload.modelVersion=data.modelVersion;
  }
  try {
    for(;;) {
      const {done,value}=await reader.read();
      if(done) break;
      size+=value.length;
      if(size>256000) throw new Error('unexpected size');
      buffer+=decoder.decode(value,{stream:true});
      const lines=buffer.split('\n');
      buffer=lines.pop();
      for(const line of lines) accept(line);
    }
    accept(buffer+decoder.decode());
  } finally {await reader.cancel().catch(()=>{});}
  return {ok:true,status:res.status,data:payload,ms:Date.now()-start};
}

const validName=x=>typeof x==='string' && /^cachedContents\/[a-zA-Z0-9_-]{1,128}$/.test(x);
const label=b=>'p2-'+__LAB_ID__+'-'+(b?'spare':'main');
function describe(result,secondary) {
  if(!result.ok)return result;
  const {data,ms}=result;
  if(!validName(data.name) || data.displayName!==label(secondary)) return {ok:false,code:'DIFFERENT_CACHE'};
  return {ok:true,ms,name:data.name,tokens:int(data.usageMetadata?.totalTokenCount),
    created:stamp(data.createTime),expires:stamp(data.expireTime),observed:Date.now(),
    modelMatch:data.model===version || data.model===model};
}

async function experiment(env,input) {
  const {op,index=0,cache=null,secondary=false}=input;
  const deny={ok:false,code:'INVALID'};
  if(typeof secondary!=='boolean' || !Number.isSafeInteger(index) || index<0 || index>5) return deny;
  if(op==='create' && !cache) {
    const {doc}=fixture(0,secondary);
    return describe(await call(env,'POST','cachedContents',{
      model:version,displayName:label(secondary),systemInstruction,contents:[doc],ttl:'900s',
    }),secondary);
  }
  if(cache) {
    if(!validName(cache)) return deny;
    const status=describe(await call(env,'GET',cache),secondary);
    if(!status.ok || op==='get')return status;
    if(status.name!==cache || !status.expires || status.expires<=Date.now())return deny;
    if(op==='delete') {
      const deleted=await call(env,'DELETE',cache);
      return deleted.ok ? {ok:true,status:deleted.status,ms:deleted.ms} : deleted;
    }
    if(secondary) return deny;
  } else if(cache!==null || secondary || !['count','generate','stream'].includes(op)) return deny;
  const body=request(index,cache);
  if(op==='count')return count(env,body);
  if(op!=='stream' && op!=='generate') return deny;
  const streaming=op==='stream';
  const route=streaming ? ':streamGenerateContent?alt=sse' : ':generateContent';
  const result=await call(env,'POST',version+route,body);
  if(!result.ok)return result;
  const {data,ms}=result, meta=data.usageMetadata||{};
  const first=data.candidates?.[0];
  const text=streaming ? data.text : first?.content?.parts?.filter(p=>!p.thought).map(p=>p.text||'').join('')||'';
  const answer=fixture(index).answer;
  const finish=streaming ? data.finish : first?.finishReason;
  return {ok:true,ms,firstMs:streaming ? data.firstMs : null,
    match:text.trim().replace(/[*_`]/g,'')===answer,stop:finish==='STOP',
    modelMatch:typeof data.modelVersion==='string' ? data.modelVersion.startsWith(model) : null,
    input:int(meta.promptTokenCount),cached:int(meta.cachedContentTokenCount),output:int(meta.candidatesTokenCount),
    thoughts:int(meta.thoughtsTokenCount),tools:int(meta.toolUsePromptTokenCount),total:int(meta.totalTokenCount)};
}

export default {
  async fetch(req,env) {
    if(req.method!=='POST' || new URL(req.url).pathname!=='/probe' ||
       req.headers.get('x-lab-session')!==__LAB_TOKEN__ || Date.now()>__LAB_EXPIRES__) return new Response(null,{status:404});
    const staging=env.ENVIRONMENT==='staging', key=!!env.GEMINI_API_KEY;
    try {
      const input=await req.json();
      if(input.op==='ready') return json({staging,key,testKeyOverride:env.P2_TEST_KEY_OVERRIDE==='yes'});
      if(!staging || !key)return json({ok:false,code:'CONFIG'});
      if(input.op==='probe')return json(await probe(env));
      if(__LAB_PAID__)return json(await experiment(env,input));
      return json({ok:false,code:'DISABLED'});
    } catch(e) {
      const reason=['TimeoutError','TypeError','SyntaxError','ReferenceError','RangeError','AbortError'].includes(e?.name) ? e.name : 'NO_RESPONSE';
      return json({ok:false,code:reason});
    }
  }
};
