import type { CostObserver } from './aiCost';
import type { QuoteDecision } from './retrievalCosts';
import {
  CACHED_INPUT_FRACTION, CENTS_PER_CREDIT, MARGIN, TEXT_PRICING, creditsForAction,
} from '../services/pricing';
import { expandPromptSentinels } from './prompts';
import {
  CHAT_EXCERPT_VERSION, CHAT_SOURCE_VERSION, chatDocumentVersion, digestChatInput, type ChatSource,
} from '../utils/chatDocument';

// Count and generate bind the exact retrieved context. A new version invalidates old full-book quotes.
const PRICE_VERSION = 'chat-052-hybrid-rag-v1';
const CORE = 'gemini-3.6-flash';
const ULTRA = 'gemini-3.1-pro-preview';
const LIMIT = 20 * 1024 * 1024;
const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const api = 'https://generativelanguage.googleapis.com/v1beta/models/';
const positive = (n: unknown): n is number => Number.isSafeInteger(n) && Number(n)>0 && Number(n)<=2_000_000;
const count = (n: unknown): n is number => n===0 || positive(n);
const creditBalance = (n: unknown): n is number => Number.isSafeInteger(n) && Number(n)>=0;
const only = (obj: any, keys: string[]) => !!obj && typeof obj==='object' && !Array.isArray(obj)
  && Object.keys(obj).every(k=>keys.includes(k));

type Rpc = (name: string, args: Record<string, unknown>) => Promise<any>;
type Wait = {waitUntil: (p: Promise<any>)=>void};
type ChatModel = typeof CORE | typeof ULTRA;
type ChatRequest = {
  id?: string;
  maximum?: number;
  model: ChatModel;
  contents: {role: string;parts: any[]}[];
  source: ChatSource;
  book: string;
};

const response = (data: Record<string,unknown>, status=200) => new Response(JSON.stringify(data), {
  status, headers: {'Content-Type':'application/json','Cache-Control':'no-store'},
});
const unavailable = () => response({state:'unavailable'},503);

function validChat(b: any): b is ChatRequest {
  if (!only(b,['model','contents','source','book','id','maximum']) || ![CORE,ULTRA].includes(b.model)
      || !only(b.source,['bookId','hash','extractor']) || !['bookId','hash','extractor'].every(k=>
        typeof b.source[k]==='string' && b.source[k].length<=512)
      || !b.source.hash
      || typeof b.book!=='string' || b.book.includes('\0') || b.book.length>2048
      || !Array.isArray(b.contents) || b.contents.length<2
      || b.contents[0]?.role!=='user' || b.contents.at(-1)?.role!=='user') return false;
  if (b.source.extractor.startsWith(CHAT_EXCERPT_VERSION) &&
      (b.contents.length < 3 || b.contents[1]?.role !== 'user' ||
       b.contents[1]?.parts?.length !== 1 || typeof b.contents[1].parts[0]?.text !== 'string')) return false;
  return b.contents.every((c:any) => only(c,['role','parts']) && ['user','model'].includes(c.role)
    && Array.isArray(c.parts) && c.parts.length>0 && c.parts.every((p:any) => {
      if (only(p,['text'])) return typeof p.text==='string';
      return c.role==='user' && only(p,['inlineData']) && only(p.inlineData,['data','mimeType'])
        && typeof p.inlineData.data==='string' && p.inlineData.data.length>0
        && typeof p.inlineData.mimeType==='string'
        && /^(application\/pdf|audio\/[a-z0-9.+-]+|image\/(jpeg|png|webp))$/i.test(p.inlineData.mimeType);
    }));
}

function generation(b: ChatRequest) {
  return {
    contents: b.contents,
    // Expand only the server template. Book text and questions are always data.
    systemInstruction: {parts:[{text:expandPromptSentinels('@@DBP@@{"k":"chatSys","v":{}}')}]},
    generationConfig: {
      candidateCount:1, maxOutputTokens:b.model===CORE ? 2048 : 8192,
      ...(b.model===CORE ? {thinkingConfig:{thinkingBudget:0}} : {}),
    },
  };
}

// Verify the actual first part against the authenticated owner. A retrieved request sends a
// compact book reference here. Previously opened P1 tabs still send their document part.
export async function chatPrefixVersion(user: string, source: ChatSource, model: ChatModel,
    instruction: unknown, first: ChatRequest['contents'][number]) {
  if (first.role !== 'user' || first.parts.length !== 1) return null;
  const part = first.parts[0];
  if (source.extractor.startsWith(CHAT_EXCERPT_VERSION) && typeof part.text !== 'string') return null;
  const version = await chatDocumentVersion(user, source.bookId, source.extractor, part);
  if (version !== source.hash) return null;
  return digestChatInput([user, version, model, instruction]);
}

async function fingerprint(user: string, id: string, b: ChatRequest, body: ReturnType<typeof generation>, prefix: string | null) {
  const rates=TEXT_PRICING[b.model===CORE ? CORE : 'gemini-3.1-pro'];
  const binding = [
    user,id,PRICE_VERSION,rates,CACHED_INPUT_FRACTION,CENTS_PER_CREDIT,MARGIN,
    b.source,b.book,b.model,prefix,
  ];
  // The stable book-reference prefix and selected excerpts are both part of the exact billing binding.
  return digestChatInput([...binding, body]);
}

async function provider(key: string, model: ChatModel, kind: 'countTokens'|'generateContent', body: unknown) {
  const res=await fetch(api+model+':'+kind, {
    method:'POST', redirect:'manual', headers:{'Content-Type':'application/json','x-goog-api-key':key},
    body:JSON.stringify(body),signal:AbortSignal.timeout(kind==='countTokens' ? 20000 : 120000),
  });
  return {status:res.status,ok:res.ok,data:await res.json() as any};
}

// Usage metadata can omit the cache counter. A missing counter stays unknown in the private
// receipt and yields no discount. Thoughts and provider price steps never raise the user tariff.
export function chatMeasurement(model: ChatModel, um: any, maximum: number, at=Date.now()) {
  const input=um?.promptTokenCount, output=um?.candidatesTokenCount;
  const cached=um?.cachedContentTokenCount ?? null, thoughts=um?.thoughtsTokenCount ?? null;
  const tools=um?.toolUsePromptTokenCount ?? null;
  if (!positive(input) || !count(output) || !count(cached ?? 0) || (cached ?? 0)>input ||
      !count(thoughts ?? 0) || !count(tools ?? 0)) return null;
  const credits=creditsForAction('chat',model,{inTok:input,outTok:output,cachedTok:cached ?? 0});
  // Approximate standard supplier cost in millionths of USD, separate from the credit ceiling.
  // No tools are enabled. Unexpected tool tokens are recorded for review, never billed to users.
  const [priceIn,priceOut]=model===CORE
    ? (at<Date.UTC(2027,0,1) ? [0.75,3.75] : [1.5,7.5])
    : (input>200000 ? [4,18] : [2,12]);
  const supplier=Math.round((input-(cached ?? 0)*(1-CACHED_INPUT_FRACTION)+(tools ?? 0))*priceIn
    +(output+(thoughts ?? 0))*priceOut);
  const extra=Math.max(0,supplier-Math.floor(maximum*CENTS_PER_CREDIT*10000/MARGIN));
  return {outcome:'measured',input,output,cached,thoughts,tools,credits,supplier,extra};
}

function outcome(r: any) {
  switch (r?.state) {
    case 'insufficient':
      if (creditBalance(r.available) && positive(r.maximum) && ['free','plus','pro'].includes(r.tier))
        return response({state:r.state,available:r.available,maximum:r.maximum,tier:r.tier},429);
      break;
    case 'quoted':
      if (positive(r.maximum) && creditBalance(r.available) && UUID.test(r.id) && Number.isFinite(Date.parse(r.expires)))
        return response({state:r.state,id:r.id,maximum:r.maximum,available:r.available,expires:r.expires});
      break;
    case 'settled':
      if (positive(r.charged) && r.charged<=r.maximum)
        return response({state:r.state,charged:r.charged,maximum:r.maximum});
      break;
    case 'released': return response({state:'released',charged:0});
    case 'running':
    case 'review': return response({state:r.state,held:r.held,expires:r.expires,charged:r.charged},202);
    case 'unknown':
    case 'requote': return response({state:'requote'},409);
  }
  return unavailable();
}

// The provider call is never retried, including on a lost connection. Only an idempotent
// settlement with the same numeric proof may be retried. No provider errors or content in logs.
async function dispatch(key:string,b:ChatRequest,body:ReturnType<typeof generation>,maximum:number,
  args:{p_user:string;p_quote:string},rpc:Rpc,observe?:CostObserver,onSettled?:()=>void) {
  let result:Record<string,unknown>;
  let text='',partial=false;
  const record=observe?.({source:'chat',model:b.model,action:'chat',reference:args.p_quote,
    budget:body.generationConfig.thinkingConfig?.thinkingBudget});
  try {
    const {ok,data,status}=await provider(key,b.model,'generateContent',body);
    if (!ok) {
      record?.({outcome:'failed',data});
      result=[400,401,403,404,413,429].includes(status) && data?.error?.code===status && !data?.usageMetadata
        ? {outcome:'rejected'} : {outcome:'unknown',reason:'upstream'};
    } else {
      const candidate=data?.candidates?.[0];
      text=candidate?.content?.parts?.filter((p:any)=>!p?.thought && typeof p?.text==='string')
        .map((p:any)=>p.text).join('') || '';
      partial=candidate?.finishReason==='MAX_TOKENS';
      const usage=chatMeasurement(b.model,data?.usageMetadata,maximum);
      record?.({data,outcome:!text.trim()?'empty':!usage || !usage.output?'invalid':partial?'truncated':'output'});
      result=!usage || (text.trim() && usage.output===0) ? {outcome:'unknown',reason:'usage'} : text.trim() ?
        {...usage,book:b.book} : {...usage,outcome:'no_answer'};
    }
  } catch (e) {
    record?.({outcome:'unknown'});
    result={outcome:'unknown',reason:e instanceof Error && e.name==='TimeoutError' ? 'timeout' : 'transport'};
  }
  for (let attempt=0;attempt<2;attempt++) {
    try {
      const r=await rpc('billing_chat_finish',{...args,p_result:result});
      if (r?.retrySettlement && !attempt) continue;
      if (r?.state==='settled' && text && positive(r.charged)
          && r.maximum===maximum && r.charged===Math.min(Number(result.credits),maximum)) {
        try {onSettled?.();} catch { /* Diagnostics cannot affect delivery or settlement. */ }
        return response({state:'settled',maximum,charged:r.charged,text,partial});
      }
      if (r?.state==='settled') return unavailable();
      return outcome(r);
    } catch { /* Next attempt sends the same receipt, never another prompt. */ }
  }
  // The database may be unreachable. Keep a redacted numeric proof for reconciliation.
  // Do not log the payload, book attribution, identity, authentication data or provider response.
  const {book: _book,...proof}=result;
  console.error('[chat] settlement unconfirmed',args.p_quote,JSON.stringify(proof));
  return response({state:'pending'},202);
}

export async function handleChat(request:Request,route:string,user:string,key:string,rpc:Rpc,ctx:Wait,observe?:CostObserver,
  decision?:(id:string,state:QuoteDecision)=>void,onSettled?:()=>void) {
  if (request.method!=='POST') return response({state:'invalid'},405);
  if (Number(request.headers.get('content-length'))>LIMIT) return response({state:'too_large'},413);
  let b:any;
  try {
    const raw=await request.text();
    if (raw.length>LIMIT) return response({state:'too_large'},413);
    b=JSON.parse(raw);
  } catch { return response({state:'invalid'},400); }
  const quoting=route==='quote';
  if (!quoting && (typeof b?.id!=='string' || !UUID.test(b.id))) return response({state:'invalid'},400);
  const id=quoting ? crypto.randomUUID() : b.id;
  const args={p_user:user,p_quote:id};
  let measured:QuoteDecision|undefined;
  let quotedLimit:number|undefined;
  let counting:ReturnType<NonNullable<CostObserver['quoteCount']>>|undefined;
  try {
    if (route==='status' || route==='cancel') {
      const r=await rpc('billing_chat_status',{...args,p_cancel:route==='cancel'});
      if (r.state==='quoted') return response({state:'quoted',maximum:r.maximum,expires:r.expires});
      return outcome(r);
    }
    if (!key) return unavailable();
    if (!validChat(b) || !(quoting || (route==='send' && positive(b.maximum))))
      return response({state:'invalid'},400);
    const body=generation(b);
    // Pre-P1 tabs used opaque IDs. They still need an exact quote for the entire request,
    // and their identifiers never authorize version reuse or a cache discount.
    const versioned=b.source.extractor.startsWith(CHAT_EXCERPT_VERSION) || b.source.hash.startsWith(CHAT_SOURCE_VERSION);
    const prefix=versioned ? await chatPrefixVersion(user,b.source,b.model,body.systemInstruction,b.contents[0]) : null;
    if (versioned && !prefix) return response({state:quoting?'invalid':'requote'},409);
    const digest=await fingerprint(user,id,b,body,prefix);
    if (quoting) {
      measured='failed';
      counting=observe?.quoteCount?.(b.model);
      const {ok,data,status}=await provider(key,b.model,'countTokens',{
        generateContentRequest:{model:'models/'+b.model,...body},
      });
      counting?.(data?.totalTokens,!ok);
      counting=undefined;
      if (!ok || !positive(data?.totalTokens)) {
        if (status===400 || status===413) {
          measured='unsupported';
          return response({state:'unsupported'},422);
        }
        return unavailable();
      }
      if (data.totalTokens>1048576) {
        measured='unsupported';
        return response({state:'too_large'},413);
      }
      const output=body.generationConfig.maxOutputTokens;
      const maximum=creditsForAction('chat',b.model,{inTok:data.totalTokens,outTok:output,cachedTok:0});
      quotedLimit=maximum;
      const r=await rpc('billing_chat_quote',{...args,p_fingerprint:digest,p_model:b.model,
        p_version:PRICE_VERSION,p_input:data.totalTokens,p_output:output,p_max:maximum});
      if (r?.maximum!==maximum || (r.state==='quoted' && r.id!==id)) return unavailable();
      const result=outcome(r);
      if (r.state==='quoted' && result.status===200) measured='quoted';
      if (r.state==='insufficient' && result.status===429) measured='insufficient';
      return result;
    }
    const maximum=b.maximum!;
    const r=await rpc('billing_chat_start',{...args,p_fingerprint:digest,p_max:maximum});
    if (r?.dispatch!==true) return outcome(r);
    if (r.state!=='running' || r.maximum!==maximum) return unavailable();
    const task=dispatch(key,b,body,maximum,args,rpc,observe,onSettled);
    // Preserve work on disconnect as far as the runtime permits. The hold and receipt survive
    // if the isolate is evicted before the upstream response arrives.
    ctx?.waitUntil(task.then(()=>undefined,()=>undefined));
    return await task;
  } catch {
    return route==='send' ? response({state:'pending'},202) : unavailable();
  } finally {
    // An insufficient quote has no billing_chat_requests row. Only a validated
    // server outcome can mark it insufficient. No quote is not a cancellation.
    if (measured) {
      try { counting?.(); observe?.quoteResult?.(id,measured,quotedLimit); } catch { /* Optional telemetry only. */ }
    }
    if (measured && decision) {
      try { decision(id,measured); } catch { /* Optional telemetry only. */ }
    }
  }
}
