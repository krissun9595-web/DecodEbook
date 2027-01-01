import { digestChatInput } from '../utils/chatDocument';
import { isRetrievalToken, RETRIEVAL_HEADER } from '../utils/retrievalOperation';
import { costUUID } from './aiCost';
import { stagingCostReceiptsEnabled } from './aiCostObserver';

export type QuoteDecision = 'quoted'|'insufficient'|'unsupported'|'failed';
type Kind = QuoteDecision|'attempt';
type Config = { ENVIRONMENT?:string; AI_COST_RECEIPTS?:string; AI_RETRIEVAL_LINKS?:string };
type Context = {waitUntil(task:Promise<void>):void};
type Write = (row:{p_user:string;p_operation:string;p_event:string;p_kind:Kind})=>Promise<unknown>;

// A token returned by a successful search is only a grouping hint. Never let
// a client supply a wallet, attempt, or quote ID. Scope it again after auth.
// Old tabs, absent headers and missing observations cannot block the request.
export function retrievalCosts(env:Config,ctx:Context|undefined,user:string,request:Request,
  route:'query'|'legacy'|'quote',write:Write) {
  if (!stagingCostReceiptsEnabled(env) || env.AI_RETRIEVAL_LINKS!=='055' ||
      !ctx || !costUUID(user) || request.method!=='POST') return;
  const hint=request.headers.get(RETRIEVAL_HEADER);
  if (route==='quote' && !isRetrievalToken(hint)) return;
  // The prepared route has a single vector request. A legacy book can require
  // several index batches before its query. Only those batches continue a token.
  let token:string;
  try { token=route!=='query' && isRetrievalToken(hint) ? hint : crypto.randomUUID(); }
  catch { return; }

  const record=async(p_event:string,p_kind:Kind)=>{
    try {
      const p_operation=await digestChatInput(['retrieval-cost-v1',user,token]);
      const args={p_user:user,p_operation,p_event,p_kind};
      for (let n=0;n<2;n++) {
        try {
          if (await write(args)===true) return;
          break;
        } catch { /* Retry only the identical link after an uncertain acknowledgement. */ }
      }
    } catch { /* Never propagate an observation error to a receipt or quote. */ }
    console.warn('[retrieval-cost] link unavailable',p_kind);
  };
  return {
    response(r:Response) {
      if (r.ok && route!=='quote') {
        try { r.headers.set(RETRIEVAL_HEADER,token); }
        catch { /* An immutable response is still a successful search. */ }
      }
      return r;
    },
    // Called only inside 054's existing waitUntil, after its write succeeded.
    attempt:(id:string)=>record(id,'attempt'),
    decision(id:string,state:QuoteDecision) {
      ctx.waitUntil(record(id,state));
    },
  };
}
