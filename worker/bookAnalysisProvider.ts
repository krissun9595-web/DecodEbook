import type { CostObserver } from './aiCost';
// Server-side operations only. The caller is responsible for acquiring a
// durable dispatch before generation. No retries and no raw upstream logging.
import type { BookStructure, Chapter } from '../types';
import { isReadableChapterTitle } from '../utils/structureAnalysis';
import { STRUCTURE_MODEL, type Counter, type prepareBookBudget, measureBookStructure } from './bookAnalysisBudget';
import { INDEX_MODEL, textInput, inspectIndexResponse } from './bookIndexUsage';
import { verifiedIndexBlock } from './bookIndexDelivery';

type Quote=Awaited<ReturnType<typeof prepareBookBudget>>;
type Config={GEMINI_API_KEY:string;GEMINI_EMBEDDING_API_KEY?:string};
const structure='models/'+STRUCTURE_MODEL;
const failure=()=>new Error('Book processing unavailable');
// Preserve a definite HTTP rejection separately from an indeterminate timeout.
// The caller receives the same generic failure and never sees an upstream body.
class RejectedCall extends Error {}
const cleanText=(v:unknown,limit:number):v is string=>typeof v==='string' && !!v.trim() &&
  v.length<=limit && !v.includes('\0') && !/[\uD800-\uDFFF]/u.test(v);
const page=(n:unknown):n is number=>typeof n==='number' && Number.isSafeInteger(n) && n>0 && n<=10_000_000;
export class IncompleteStructure extends Error {}

// Reading and charging require a complete structured result. A token-limited
// response can still contain syntactically valid JSON, so check the stop reason.
export function readBookStructure(body:any,bookId:string,quote:Quote['analysis']) {
  const candidate=body?.candidates?.[0];
  if (candidate?.finishReason==='MAX_TOKENS') throw new IncompleteStructure('Incomplete table of contents');
  if (!bookId || body?.candidates?.length!==1 || candidate?.finishReason!=='STOP' ||
      (body.modelVersion!==undefined && body.modelVersion!==STRUCTURE_MODEL &&
        !(typeof body.modelVersion==='string' && body.modelVersion.startsWith(STRUCTURE_MODEL+'-') &&
          /^\d+$/.test(body.modelVersion.slice(STRUCTURE_MODEL.length+1)))) ||
      !Array.isArray(candidate?.content?.parts)) throw failure();
  const parts=candidate.content.parts.filter((p:any)=>p?.thought!==true);
  if (!parts.length || parts.some((p:any)=>typeof p?.text!=='string')) throw failure();
  let doc;
  try { doc=JSON.parse(parts.map((p:any)=>p.text).join('')); } catch { throw failure(); }
  if (!cleanText(doc?.title,1024) || !cleanText(doc?.author,1024) ||
      !Array.isArray(doc?.chapters) || !doc.chapters.length || doc.chapters.length>1500) throw failure();
  const chapters:Chapter[]=[];
  for (const c of doc.chapters) {
    if (!cleanText(c?.title,1024) ||
        (c.sourceHeading && !cleanText(c.sourceHeading,2048)) ||
        (c.description && !cleanText(c.description,4096)) ||
        (c.pageStart!=null && !page(c.pageStart)) || (c.pageEnd!=null && !page(c.pageEnd)) ||
        (c.pageStart && c.pageEnd && c.pageEnd<c.pageStart)) throw failure();
    if (!isReadableChapterTitle(c.title) || !isReadableChapterTitle(c.sourceHeading||c.title)) continue;
    chapters.push({id:chapters.length+1,title:c.title,description:c.description||'',
      ...(c.sourceHeading?{sourceHeading:c.sourceHeading}:{}),
      ...(c.pageStart?{pageStart:c.pageStart}:{}),...(c.pageEnd?{pageEnd:c.pageEnd}:{})});
  }
  if (!chapters.length) throw failure();
  const data:BookStructure={id:bookId,title:doc.title,author:doc.author,chapters,bookmarks:[]};
  const usage=body.usageMetadata;
  const measurement=measureBookStructure(quote,usage,true);
  if (!measurement.credits) throw failure();
  return {structure:data,receipt:{...measurement,input:usage.promptTokenCount,output:usage.candidatesTokenCount,
    cached:usage.cachedContentTokenCount??null}};
}

export function bookProviderConfigured(config:Config):config is Required<Config> {
  const analysisKey=config.GEMINI_API_KEY?.trim(), indexKey=config.GEMINI_EMBEDDING_API_KEY?.trim();
  return !!analysisKey && !!indexKey && analysisKey!==indexKey;
}

export function createBookProvider(config:Config,send:typeof fetch=fetch,observe?:CostObserver) {
  if (!bookProviderConfigured(config)) throw failure();
  const analysisKey=config.GEMINI_API_KEY.trim(), indexKey=config.GEMINI_EMBEDDING_API_KEY.trim();
  async function invoke(model:string,action:'countTokens'|'generateContent'|'batchEmbedContents'|'embedContent',
    body:string,signal:AbortSignal) {
    signal.throwIfAborted();
    if (model!==structure && model!==INDEX_MODEL) throw failure();
    const controller=new AbortController();
    const cancel=()=>controller.abort();
    const timer=setTimeout(cancel,action==='generateContent'?100000:action==='countTokens'?15000:30000);
    signal.addEventListener('abort',cancel,{once:true});
    const preflight=action==='countTokens' ? observe?.bookCount?.(model) : undefined;
    let rejected=false;
    try {
      const res=await send('https://generativelanguage.googleapis.com/v1beta/'+model+':'+action,{
        method:'POST',redirect:'manual',headers:{'Content-Type':'application/json',
          'x-goog-api-key':model===structure?analysisKey:indexKey},body,signal:controller.signal,
      });
      if (!res.ok) {
        rejected=true;
        await res.body?.cancel().catch(()=>{});
        throw failure();
      }
      const result=await res.json() as any;
      controller.signal.throwIfAborted();
      preflight?.(result?.totalTokens);
      return result;
    } catch {
      preflight?.(undefined,rejected);
      signal.throwIfAborted();
      if (rejected) throw new RejectedCall('Book processing unavailable');
      throw failure();
    } finally {
      clearTimeout(timer);
      signal.removeEventListener('abort',cancel);
    }
  }
  const count:Counter=(model,body,signal)=>invoke(model,'countTokens',JSON.stringify(body),signal);
  return {
    observeCosts:!!observe,
    count,
    async analyze(quote:Quote['analysis'],bookId:string,signal:AbortSignal,job?:string) {
      if (quote.model!==STRUCTURE_MODEL || !bookId) throw failure();
      signal.throwIfAborted();
      const record=observe?.({source:'structure',action:'analyzeBookStructure',model:STRUCTURE_MODEL,reference:job,budget:0});
      let data:any;
      try {
        data=await invoke(structure,'generateContent',quote.body,signal);
        const result=readBookStructure(data,bookId,quote);
        record?.({outcome:'output',data});
        return result;
      } catch (e) {
        record?.({outcome:e instanceof IncompleteStructure?'truncated':e instanceof RejectedCall?'failed':data?'invalid':'unknown',data});
        throw e;
      }
    },
    async embed(compiled:Pick<Quote,'plan'|'batchRequest'>,ordinal:number,signal:AbortSignal,job?:string,repair=false) {
      const body=compiled.batchRequest(ordinal);
      signal.throwIfAborted();
      const record=observe?.({source:repair?'repair':'index',action:'bookIndex',model:INDEX_MODEL,reference:job,ordinal});
      let received=false;
      try {
        const data=await invoke(INDEX_MODEL,'batchEmbedContents',body,signal);
        received=true;
        const result=await verifiedIndexBlock(compiled.plan,ordinal,data);
        record?.({outcome:'output',indexTokens:result.receipt.tokens});
        return result;
      } catch (e) {
        record?.({outcome:e instanceof RejectedCall?'failed':received?'invalid':'unknown'});
        throw e;
      }
    },
    async query(question:string,signal:AbortSignal) {
      if (!cleanText(question,4000)) throw failure();
      const body=JSON.stringify(textInput(question,'query'));
      signal.throwIfAborted();
      const record=observe?.({source:'query',action:'bookQuery',model:INDEX_MODEL});
      let received=false;
      try {
        const reply=await invoke(INDEX_MODEL,'embedContent',body,signal);
        received=true;
        const {vectors,meter}=inspectIndexResponse(reply,1,false);
        if (meter.conflict || !meter.tokens) throw failure();
        record?.({outcome:'output',indexTokens:meter.tokens});
        return vectors[0];
      } catch (e) {
        record?.({outcome:e instanceof RejectedCall?'failed':received?'invalid':'unknown'});
        throw e;
      }
    },
  };
}
