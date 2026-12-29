import { getSession } from './supabase';
import type { Content } from '@google/genai';
import type { ChatSource } from '../utils/chatDocument';
import { retrievalHeaders, type RetrievalOperation } from '../utils/retrievalOperation';

export type ChatPrompt = {
  model: string;
  source: ChatSource;
  book: string;
  contents: Content[];
};
export type Ticket = {id:string; maximum:number};
export type ChatOffer = Ticket & {state:'quoted'; expires:string; available:number};
export type Shortfall = {state:'insufficient'; maximum:number; available:number; tier:'free'|'plus'|'pro'};
export type ChatStatus =
  | {state:'settled'; charged:number; text?:string; partial?:boolean}
  | {state:'released'|'requote'}
  | {state:'pending'; held?:boolean; expires?:string};
type Failure = {state:'unavailable'|'unsupported'|'too_large'|'signed_out'|'busy'};

const integer = (n:unknown): n is number => Number.isSafeInteger(n) && Number(n)>=0;
const isId = (s:unknown): s is string => typeof s==='string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(s);
const insufficient = (r:any):r is Shortfall => r?.state==='insufficient' && integer(r.available)
  && integer(r.maximum) && r.maximum>r.available && ['free','plus','pro'].includes(r.tier);

async function post(owner:string,route:'quote'|'send'|'status'|'cancel',body:object,signal?:AbortSignal,
  operation?:RetrievalOperation) {
  const session=await getSession();
  if (!session?.access_token || session.user.id!==owner) return {state:'signed_out'};
  const controller=new AbortController();
  const stop=()=>controller.abort();
  if (signal?.aborted) stop();
  signal?.addEventListener('abort',stop,{once:true});
  const timer=setTimeout(stop,route==='send'?145000:30000);
  try {
    const res=await fetch('/api/chat/'+route,{
      method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+session.access_token,
        ...(route==='quote'?retrievalHeaders(operation):{})},
      body:JSON.stringify(body),signal:controller.signal,cache:'no-store',
    });
    const result=await res.json();
    if (res.status===429 && !insufficient(result)) return {state:'busy'};
    if (!res.ok && ![409,413,422,429].includes(res.status)) throw new Error('Chat unavailable');
    return result;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort',stop);
  }
}

export async function quoteChat(owner:string,prompt:ChatPrompt,signal:AbortSignal,
  operation?:RetrievalOperation): Promise<ChatOffer|Shortfall|Failure> {
  try {
    const r=await post(owner,'quote',prompt,signal,operation);
    if (insufficient(r) || ['busy','signed_out','too_large','unsupported'].includes(r?.state)) return r;
    if (r?.state==='quoted' && isId(r.id) && integer(r.maximum) && r.maximum>0 && integer(r.available)
        && r.maximum<=r.available && Number.isFinite(Date.parse(r.expires))) return r;
  } catch { /* Never fall back to a flat estimate or unquoted request. */ }
  return {state:'unavailable'};
}

function status(r:any,ticket:Ticket):ChatStatus {
  if (r?.state==='settled' && integer(r.charged) && r.charged>0 && r.charged<=ticket.maximum && r.maximum===ticket.maximum) {
    return {state:'settled',charged:r.charged,text:typeof r.text==='string'?r.text:undefined,partial:r.partial===true};
  }
  if (r?.state==='released' || r?.state==='requote') return {state:r.state};
  if (r?.state==='review' && r.held===false && r.charged===0) return {state:'released'};
  return {state:'pending',held:r?.held===true,expires:r?.expires};
}

// If the submit response is lost, cancellation can only discard an unclaimed quote.
// A claimed request stays reserved. Never POST /send a second time to recover a reply.
export async function checkChat(owner:string,ticket:Ticket,cancel=false): Promise<ChatStatus> {
  try {
    const result=await post(owner,cancel?'cancel':'status',{id:ticket.id});
    if (result?.state==='quoted' && !cancel) return checkChat(owner,ticket,true);
    return status(result,ticket);
  } catch { return {state:'pending'}; }
}

export async function confirmChat(owner:string,prompt:ChatPrompt,ticket:Ticket,signal:AbortSignal): Promise<ChatStatus|Shortfall> {
  try {
    const r=await post(owner,'send',{...prompt,id:ticket.id,maximum:ticket.maximum},signal);
    if (insufficient(r)) return r;
    if (r?.state==='signed_out') return {state:'requote'};
    if (r?.state!=='pending' && r?.state!=='busy') return status(r,ticket);
  } catch { /* A lost response says nothing about whether the model started. */ }
  return checkChat(owner,ticket,true);
}

// Only the opaque ticket survives a page refresh. Neither a prompt nor a reply is put in this queue.
const key=(owner:string,book:string)=>'decode_chat_pending_'+owner+'_'+book;
export function pendingChat(owner:string,book:string):Ticket|null {
  try {
    const ticket=JSON.parse(sessionStorage.getItem(key(owner,book)) || 'null');
    if (isId(ticket?.id) && integer(ticket.maximum) && ticket.maximum>0) return ticket;
  } catch {}
  return null;
}
export function rememberChat(owner:string,book:string,ticket:Ticket|null) {
  try {
    if (ticket) sessionStorage.setItem(key(owner,book),JSON.stringify({id:ticket.id,maximum:ticket.maximum}));
    else sessionStorage.removeItem(key(owner,book));
  } catch {}
}
