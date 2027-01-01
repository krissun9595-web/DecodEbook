import { digestChatInput } from '../utils/chatDocument';
import { guardDelivery } from './aiDelivery';
import { costUUID, makeCostReceipt, type CostObserver, type CostReceipt } from './aiCost';

interface OptIn {
  ENVIRONMENT?:string;
  AI_COST_RECEIPTS?:string;
  AI_DELIVERY_GUARD?:string;
}
type Wait = {waitUntil(task:Promise<unknown>):void};
type Writer = (owner:string, proof:CostReceipt & {video_key:string|null;delivery_guard:boolean})=>Promise<unknown>;

// One opt-in covers the receipt, its retrieval links and reader comparison logs.
// Never use this predicate to decide delivery, reservation or pricing.
export function stagingCostReceiptsEnabled(env:OptIn) {
  return env.ENVIRONMENT==='staging' && env.AI_COST_RECEIPTS==='054';
}

// The write is entirely separate from authorization, upstream delivery and
// wallet settlement. Only receipt writes may be retried, with identical proof.
// A missing migration must not suppress a charge, or cause a second generation.
export function createCostObserver(env:OptIn, owner:string, ctx:Wait|undefined, write:Writer):CostObserver|undefined {
  if (!stagingCostReceiptsEnabled(env) || !costUUID(owner) || !ctx) return;
  return tag => {
    const at=Date.now(), id=crypto.randomUUID();
    let done=false;
    return observation => {
      if (done) return;
      done=true;
      try {
        const proof=makeCostReceipt(tag,observation,at,id);
        const video=tag.source==='video_start' || tag.source==='video_end';
        const task=video && typeof observation.task==='string' && observation.task.length<=512 ? observation.task : null;
        ctx.waitUntil((async()=>{
          const video_key=task ? await digestChatInput(['video',owner,task]) : null;
          const payload={...proof,video_key,delivery_guard:guardDelivery(env)};
          for (let n=0; n<2; n++) {
            try {
              if (await write(owner,payload)===true) return;
              break;
            } catch { /* The first receipt may already have committed. */ }
          }
          console.warn('[ai-cost] receipt not acknowledged',proof.source);
        })().catch(()=>console.warn('[ai-cost] receipt unavailable')));
      } catch { console.warn('[ai-cost] measurement unavailable'); }
    };
  };
}

// Non-blocking inspection of a clone. Preserve only the start of large strings
// (base64 images or audio); never hold the whole decoded media in the isolate.
// The original response keeps streaming. Upper bounds protect atypical replies.
export async function readMediaProof(response:Pick<Response,'body'>,maxBytes=48*1024*1024):Promise<any> {
  const reader=response.body?.getReader();
  if (!reader) throw Error('Unavailable media metadata');
  const decoder=new TextDecoder('utf-8',{fatal:true}), chunks:string[]=[];
  let bytes=0, kept=0, quoted=false, inString=0, carry='';
  try {
    for (;;) {
      const chunk=await reader.read();
      if (chunk.done) break;
      if ((bytes+=chunk.value.byteLength)>maxBytes) throw Error('Media limit');
      const s=carry+decoder.decode(chunk.value,{stream:true});
      carry='';
      const parts:string[]=[];
      const keep=(text:string)=>{
        if (!text) return;
        if ((kept+=text.length)>384*1024) throw Error('Metadata limit');
        parts.push(text);
      };
      // Skip long runs of base64 in one step. A JSON escape must be copied
      // or dropped whole, even at the prefix limit or a chunk boundary.
      const symbols=/["\\]/g;
      let start=0;
      while (start<s.length) {
        symbols.lastIndex=start;
        const match=symbols.exec(s);
        const end=match ? match.index : s.length;
        const take=quoted ? Math.min(end-start,Math.max(0,4096-inString)) : end-start;
        keep(s.slice(start,start+take));
        if (quoted) inString+=end-start;
        if (!match) break;
        if (match[0]==='"') {
          keep('"');
          quoted=!quoted;
          inString=0;
          start=end+1;
        } else {
          if (!quoted) throw Error('Invalid escape');
          const len=s[end+1]==='u' ? 6:2;
          if (end+len>s.length) {
            carry=s.slice(end);
            break;
          }
          if (inString+len<=4096) keep(s.slice(end,end+len));
          inString+=len;
          start=end+len;
        }
      }
      if (parts.length) chunks.push(parts.join(''));
      if (chunks.length>16384) throw Error('Metadata limit');
    }
    if (carry || quoted) throw Error('Unterminated string');
    return JSON.parse(chunks.join('')+decoder.decode());
  } catch {
    void reader.cancel().catch(()=>{});
    throw Error('Invalid media metadata');
  } finally { reader.releaseLock(); }
}
