// Candidate for account-funded, extractable text only. No route, network,
// reservation or old upload fallback here. Counter and policy belong to the
// server. The eventual submitter must atomically reserve before dispatch.
import { CACHED_INPUT_FRACTION, CENTS_PER_CREDIT, MARGIN, TEXT_PRICING, creditsForAction } from '../services/pricing';
import { buildStructureAnalysisText } from '../utils/structureAnalysis';
import { digestChatInput } from '../utils/chatDocument';
import { expandPromptSentinels } from './prompts';
import { compileIndex, authorizeIndexBatches, type BatchCount } from './bookIndexPlan';
import { INDEX_MODEL, NANO_USD_PER_TOKEN, upperBoundNanoUSD, MAX_TOKENS_PER_INPUT, creditsForMeasuredIndex } from './bookIndexUsage';

export const STRUCTURE_MODEL='gemini-3.6-flash';
// The 82-chapter fixture needed 4,116 output tokens. Use one call with
// room for a complete result, never two paid attempts. Check the measured
// usage at settlement. This is a per-book guard, not a quote to the user.
export const BOOK_TRIAL_POLICY=Object.freeze({
  outputLimit:8192,
  maxCountRequests:32,
  indexBudgetNanoUSD:upperBoundNanoUSD(4096),
});
const MODEL=STRUCTURE_MODEL;
const ACTION='analyzeBookStructure';
const PARALLEL_COUNTS=3;
type CountResponse={totalTokens?:unknown;promptTokensDetails?:unknown;truncated?:unknown};
export type Counter=(model:string,body:object,signal:AbortSignal)=>Promise<CountResponse>;
export type BookPolicy={
  available:number;
  outputLimit:number;
  indexBudgetNanoUSD:number;
  maxCountRequests:number;
  // Derived only from a private, server-owned entitlement.
  covered?:boolean;
  prepaid?:boolean;
};
const positive=(n:unknown):n is number=>typeof n==='number' && Number.isSafeInteger(n) && n>0;

function batchTokens(response:CountResponse,units:number) {
  const n=response?.totalTokens,details=response?.promptTokensDetails;
  if (!positive(n) || n<units || n>units*MAX_TOKENS_PER_INPUT || response.truncated ||
      (details!==undefined && (!Array.isArray(details) || details.length!==1 ||
        details[0]?.modality!=='TEXT' || details[0]?.tokenCount!==n))) throw new Error('Index preflight unavailable');
  return n;
}

async function countBatches(compiled:Awaited<ReturnType<typeof compileIndex>>, available:number,
  count:Counter, signal:AbortSignal) {
  const {plan,countRequest}=compiled;
  const measured:BatchCount[]=[];
  const controller=new AbortController();
  const cancel=()=>controller.abort();
  signal.throwIfAborted();
  signal.addEventListener('abort',cancel,{once:true});
  let total=0;
  try {
    for (let i=0;i<plan.batches.length;i+=PARALLEL_COUNTS) {
      const next=await Promise.all(plan.batches.slice(i,i+PARALLEL_COUNTS).map(async ({key,count:units},offset)=>{
        controller.signal.throwIfAborted();
        const result=await count(INDEX_MODEL,countRequest(i+offset+1),controller.signal);
        controller.signal.throwIfAborted();
        return {key,count:units,tokens:batchTokens(result,units)};
      }));
      // Check affordability before starting any further calls. Never add
      // rounded batch prices or fall back to one request per passage.
      for (const row of next) total+=row.tokens;
      if (creditsForMeasuredIndex(total)>available) throw new Error('Balance insufficient');
      measured.push(...next);
    }
    return measured;
  } catch(error) {
    cancel();
    throw error;
  } finally {
    signal.removeEventListener('abort',cancel);
  }
}

function structureRequest(source:string,outputLimit:number) {
  if (!positive(outputLimit) || outputLimit>65536) throw new Error('Invalid analysis policy');
  const str={type:'STRING'}, int={type:'INTEGER'};
  // Expand trusted instructions only. User text is never evaluated as a prompt key.
  return {
    contents:[{role:'user',parts:[
      {text:buildStructureAnalysisText(source)},
      {text:expandPromptSentinels('@@DBP@@{"k":"docStructure","v":{}}')},
    ]}],
    systemInstruction:{parts:[{text:expandPromptSentinels('@@DBP@@{"k":"docStructureSys","v":{}}')}]},
    generationConfig:{
      responseMimeType:'application/json',candidateCount:1,
      maxOutputTokens:outputLimit,thinkingConfig:{thinkingBudget:0},
      responseSchema:{type:'OBJECT',properties:{title:str,author:str,
        chapters:{type:'ARRAY',items:{type:'OBJECT',properties:{
          id:int,title:str,description:str,sourceHeading:str,pageStart:int,pageEnd:int,
        },required:['id','title']}}},
        required:['title','author','chapters']},
    },
  };
}

export async function prepareBookBudget(owner:string,source:string,extractor:string,
  policy:BookPolicy,count:Counter,signal:AbortSignal) {
  signal.throwIfAborted();
  const {available,outputLimit,indexBudgetNanoUSD,maxCountRequests}=policy;
  const prepaid=policy.prepaid===true;
  const covered=prepaid || policy.covered===true;
  if (!Number.isSafeInteger(available) || available<0 || (!prepaid && available<(covered?1:2))) throw new Error('Balance insufficient');
  const compiled=await compileIndex(owner,source,extractor);
  const {plan,batchRequest}=compiled;
  if (!plan.count) throw new Error('No searchable book');
  if (!positive(maxCountRequests) || plan.batches.length+1>maxCountRequests) throw new Error('Preflight budget');
  if (!positive(indexBudgetNanoUSD) || upperBoundNanoUSD(plan.count)>indexBudgetNanoUSD)
    throw new Error('Platform budget');
  const request=structureRequest(source,outputLimit);
  const serialized=JSON.stringify(request);
  signal.throwIfAborted();
  const counted=await count('models/'+MODEL,{generateContentRequest:{model:'models/'+MODEL,...request}},signal);
  signal.throwIfAborted();
  const input=counted?.totalTokens;
  if (!positive(input) || input>1048576 || counted.truncated || JSON.stringify(request)!==serialized) throw new Error('Analysis preflight unavailable');
  const analysisCap=creditsForAction(ACTION,MODEL,{inTok:input,outTok:outputLimit,cachedTok:0});
  if (!prepaid && (available<analysisCap || (!covered && available===analysisCap))) throw new Error('Balance insufficient');
  const remaining=covered?Number.MAX_SAFE_INTEGER:available-analysisCap;
  const sizes=await countBatches(compiled,remaining,count,signal);
  signal.throwIfAborted();
  const index=authorizeIndexBatches(plan,sizes,remaining,indexBudgetNanoUSD);
  const maximum=prepaid?0:analysisCap+(covered?0:index.maxCredits);
  // Only the exact request string is passed to generation. An account, source,
  // model, cap, price or template change must never inherit the old allowance.
  const fingerprint=await digestChatInput(['book-analysis-v2',owner,plan.edition,plan.revision,MODEL,
    TEXT_PRICING[MODEL],MARGIN,CENTS_PER_CREDIT,CACHED_INPUT_FRACTION,NANO_USD_PER_TOKEN,
    serialized,input,analysisCap,sizes,index.maxTokens,index.maxCredits,covered,prepaid]);
  signal.throwIfAborted();
  return {fingerprint,plan,batchRequest,index,analysis:{model:MODEL,body:serialized,input,outputLimit,cap:analysisCap},maximum};
}

type Receipt={promptTokenCount?:unknown;candidatesTokenCount?:unknown;cachedContentTokenCount?:unknown;
  thoughtsTokenCount?:unknown;toolUsePromptTokenCount?:unknown};
export function measureBookStructure(quote:Awaited<ReturnType<typeof prepareBookBudget>>['analysis'],
  usage:Receipt | null,readable:boolean) {
  const missing={credits:0,review:true};
  if (!readable || quote.model!==MODEL || !positive(quote.input) || !positive(quote.outputLimit) ||
      quote.cap!==creditsForAction(ACTION,MODEL,{inTok:quote.input,outTok:quote.outputLimit,cachedTok:0})) return missing;
  const input=usage?.promptTokenCount,output=usage?.candidatesTokenCount,cached=usage?.cachedContentTokenCount??0;
  if (!positive(input) || input>1048576 || !positive(output) || output>65536 ||
      (cached!==0 && !positive(cached)) || cached>input || (usage?.toolUsePromptTokenCount??0)!==0) return missing;
  const measured=creditsForAction(ACTION,MODEL,{inTok:input,outTok:output,cachedTok:cached});
  return {credits:Math.min(measured,quote.cap),review:input!==quote.input || output>quote.outputLimit ||
    measured>quote.cap || (usage?.thoughtsTokenCount??0)!==0};
}
