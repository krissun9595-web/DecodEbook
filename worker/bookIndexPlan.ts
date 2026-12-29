// Candidate server-side controls for a paid book index. Only trusted backend
// state can provide source text, preflight counts, receipt keys and delivery.
// No public Worker route or wallet mutation is enabled by this module.
import { PREPARED_INDEX_PROFILE as PROFILE, preparedIndexSource } from '../utils/preparedIndexSource';
import { digestChatInput } from '../utils/chatDocument';
import { splitBook } from '../utils/chatPassages';
import { MAX_EMBEDDING_BYTES, MAX_EMBEDDING_TEXTS } from '../utils/chatEmbeddingLimits';
import { INDEX_MODEL, VECTOR_WIDTH, MAX_TOKENS_PER_INPUT, creditsForMeasuredIndex, textInput, upperBoundNanoUSD } from './bookIndexUsage';

const MAX_PARTS = 4096;
const bytes = (s: string) => new TextEncoder().encode(s).byteLength;
type Batch = { key:string; count:number; first:number; bytes:number };
export type IndexPlan = {
  edition:string; coverage:string; profile:string; revision:string; coveredUnits:number;
  partial:boolean; count:number; batches:ReadonlyArray<Batch>;
};
type Permit = { revision:string; maxTokens:number; maxCredits:number; providerMaxNanoUSD:number };

export async function compileIndex(owner: string, source: string, extractor: string) {
  if (!owner || !extractor || typeof source !== 'string') throw new Error('Invalid source');
  const {text,covered} = preparedIndexSource(source);
  const passages = splitBook(covered);
  if (passages.length > MAX_PARTS) throw new Error('Excessive index');
  const [edition,coverage] = await Promise.all([
    digestChatInput(['edition',owner,text]),
    digestChatInput(['coverage',owner,covered]),
  ]);
  // Bind the exact serialized model inputs, order and profile. No dependence
  // on a filename, book ID, title, or display mode.
  const inputs = passages.map(p => textInput(p.text));
  const revision = await digestChatInput([PROFILE,owner,extractor,INDEX_MODEL,VECTOR_WIDTH,coverage,inputs]);
  const groups:Batch[]=[];
  const base = bytes('{"requests":[]}');
  for (let i=0;i<inputs.length;i++) {
    // Bound individual inputs even when the provider reports one total for
    // the batch. The byte guard is not a token estimate or a billing input.
    if (bytes(inputs[i].content.parts[0].text)>MAX_TOKENS_PER_INPUT) throw new Error('Oversized passage');
    const n = bytes(JSON.stringify(inputs[i]));
    if (n + base > MAX_EMBEDDING_BYTES) throw new Error('Oversized input');
    let group = groups.at(-1);
    if (!group || group.count===MAX_EMBEDDING_TEXTS || group.bytes+n+1>MAX_EMBEDDING_BYTES) {
      group = {first:i,count:0,key:revision + '.' + i,bytes:base};
      groups.push(group);
    }
    group.bytes+=n+(group.count?1:0);
    group.count++;
  }
  const plan:IndexPlan={edition,coverage,profile:PROFILE,revision,coveredUnits:covered.length,
    partial:text.length>covered.length,count:passages.length,batches:groups};
  function batchRequest(ordinal:number) {
    const batch=groups[ordinal-1];
    if (!Number.isSafeInteger(ordinal) || !batch) throw new Error('Invalid batch');
    const body=JSON.stringify({requests:inputs.slice(batch.first,batch.first+batch.count)});
    if (bytes(body)!==batch.bytes) throw new Error('Changed batch');
    return body;
  }
  return {plan,batchRequest,countRequest(ordinal:number) {
    // Use independent Content entries, including the exact document prefixes.
    // Do not merge texts, insert delimiters, or expose the mutable source array.
    const {requests}:{requests:typeof inputs}=JSON.parse(batchRequest(ordinal));
    return {contents:requests.map(row=>row.content)};
  }};
}

export async function planIndex(owner:string,source:string,extractor:string):Promise<IndexPlan> {
  return (await compileIndex(owner,source,extractor)).plan;
}

// This ceiling comes from the same token counter as the preflight probe. Cap the
// user charge independently of the stricter provider safety budget. No reading
// of client-reported counts. An absent preflight cannot authorize spending.
export type BatchCount = {key:string; count:number; tokens:number};
export function authorizeIndexBatches(plan:IndexPlan, counts:ReadonlyArray<BatchCount>, available:number, budgetNanoUSD:number): Permit {
  if (counts.length!==plan.batches.length || plan.count<1) throw new Error('Preflight unavailable');
  let maxTokens=0,units=0;
  for (const [i,b] of plan.batches.entries()) {
    const measured=counts[i];
    if (!measured || measured.key!==b.key || b.first!==units || measured.count!==b.count ||
        !Number.isSafeInteger(b.count) || b.count<1 || b.count>MAX_EMBEDDING_TEXTS ||
        !Number.isSafeInteger(measured.tokens) || measured.tokens<b.count ||
        measured.tokens>b.count*MAX_TOKENS_PER_INPUT) throw new Error('Preflight unavailable');
    units+=b.count;
    maxTokens+=measured.tokens;
  }
  if (units!==plan.count) throw new Error('Preflight unavailable');
  const providerMaxNanoUSD = upperBoundNanoUSD(plan.count);
  if (!Number.isSafeInteger(budgetNanoUSD) || providerMaxNanoUSD>budgetNanoUSD) throw new Error('Platform budget');
  const maxCredits=creditsForMeasuredIndex(maxTokens);
  if (!Number.isSafeInteger(available) || maxCredits>available) throw new Error('Balance insufficient');
  return {revision:plan.revision,maxTokens,maxCredits,providerMaxNanoUSD};
}

// Reference path for comparing separately metered passages in offline tests.
export function authorizeIndex(plan:IndexPlan, counts:ReadonlyArray<number>, available:number, budgetNanoUSD:number): Permit {
  if (counts.length!==plan.count) throw new Error('Preflight unavailable');
  const groups=plan.batches.map(({key,first,count})=>{
    let tokens=0;
    for (let i=first;i<first+count;i++) {
      if (!Number.isSafeInteger(counts[i]) || counts[i]<1 || counts[i]>MAX_TOKENS_PER_INPUT)
        throw new Error('Preflight unavailable');
      tokens+=counts[i];
    }
    return {key,count,tokens};
  });
  return authorizeIndexBatches(plan,groups,available,budgetNanoUSD);
}

// A batch receipt exists only after vector count, dimensionality and response
// metadata validation. Replays of the same batch never increment the total.
export type IndexReceipt = {key:string; count:number; tokens:number|null};
export function indexCharge(plan:IndexPlan, permit:Permit, receipts:ReadonlyArray<IndexReceipt>, delivered:boolean) {
  const none = {credits:0,measuredTokens:null,capped:false,review:true};
  if (!delivered || permit.revision!==plan.revision || !plan.count ||
      !Number.isSafeInteger(permit.maxTokens) || permit.maxTokens<plan.count ||
      permit.maxTokens>plan.count*MAX_TOKENS_PER_INPUT ||
      permit.maxCredits!==creditsForMeasuredIndex(permit.maxTokens)) return none;
  const expected=new Map(plan.batches.map(b=>[b.key,b.count]));
  const counted=new Map<string,number>();
  for(const receipt of receipts) {
    const {key,count,tokens}=receipt;
    if (count!==expected.get(key) || tokens===null || !Number.isSafeInteger(tokens) ||
        tokens<count || tokens>count*MAX_TOKENS_PER_INPUT) return none;
    if (counted.has(key) && counted.get(key)!==tokens) return none;
    counted.set(key,tokens);
  }
  if (counted.size!==expected.size) return none;
  const measuredTokens=Array.from(counted.values()).reduce((a,b)=>a+b,0);
  const capped=measuredTokens>permit.maxTokens;
  return {credits:Math.min(permit.maxCredits,creditsForMeasuredIndex(measuredTokens)),measuredTokens,capped,review:capped};
}
