import { ACTION_TOKENS, creditsForAction } from '../services/pricing';
import type { CostObserver } from './aiCost';

// Only used when the full text estimate plus the clip could not be held.
// Count the server-expanded request, without assuming any cache discount.
// The regular path makes no extra upstream request.
export async function fitVideoPrompt(
  api:string, key:string, model:string, body:any, usageId:string, budget:number,
  observe?:CostObserver
):Promise<{required:number; maxOutputTokens:number} | null> {
  if (!key || !Number.isSafeInteger(budget) || budget<1) return null;
  const count = observe?.videoCount?.(model,usageId);
  let input:number;
  try {
    const response=await fetch(api+'/v1beta/models/'+model+':countTokens',{
      method:'POST', redirect:'manual', headers:{'content-type':'application/json','x-goog-api-key':key},
      body:JSON.stringify({generateContentRequest:{...body,model:'models/'+model}}),
      signal:AbortSignal.timeout(15000),
    });
    if (!response.ok) { count?.(undefined,'failed'); return null; }
    input=((await response.json()) as any)?.totalTokens;
    if (!Number.isSafeInteger(input) || input<=0 || input>1_000_000) {
      count?.(undefined,'invalid');
      return null;
    }
  } catch { count?.(undefined,'failed'); return null; }
  const price=(outTok:number)=>creditsForAction('videoPrompt',model,{inTok:input,outTok});
  // Leave room for at least the usual scene description, not just its
  // first token. Give the model the rest of the approved prompt budget.
  const required=price(ACTION_TOKENS.videoPrompt.out);
  if (required>budget) {
    count?.(input,'insufficient');
    return {required,maxOutputTokens:0};
  }
  let lo=ACTION_TOKENS.videoPrompt.out, hi=65536;
  while (lo<hi) {
    const mid=Math.ceil((lo+hi)/2);
    if (price(mid)<=budget) lo=mid;
    else hi=mid-1;
  }
  count?.(input,'dispatched');
  return {required,maxOutputTokens:lo};
}
