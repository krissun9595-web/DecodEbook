// Candidate HTTP boundary. Caller supplies tasks constructed *after* session
// verification. There are no browser fields for an owner, cap or receipt.
import type {createBookTasks} from './bookPreparation';
import {limitResponse,RetrievalDenied} from './retrievalBudget';
import {PREPARED_INDEX_PROFILE} from '../utils/preparedIndexSource';

type Tasks=ReturnType<typeof createBookTasks>;
const reply=(body:unknown,code=200)=>Response.json(body,{status:code,headers:{'Cache-Control':'no-store'}});
const bad=()=>reply({state:'invalid'},400);
const unavailable=()=>reply({state:'unavailable'},503);
const encoder=new TextEncoder();
const only=(b:any,fields:string[])=>!!b && typeof b==='object' && !Array.isArray(b) &&
  Object.keys(b).every(k=>fields.includes(k));

async function bodyOf(request:Request,limit:number) {
  if (Number(request.headers.get('Content-Length'))>limit || !request.body ||
      request.headers.get('Content-Type')?.split(';')[0].trim()!=='application/json') return null;
  const reader=request.body.getReader(), decoder=new TextDecoder('utf-8',{fatal:true});
  let bytes=0,str='';
  try {
    for (;;) {
      const {done,value}=await reader.read();
      if (done) return JSON.parse(str+decoder.decode());
      bytes+=value.byteLength;
      if (bytes>limit) {await reader.cancel().catch(()=>{});return null;}
      str+=decoder.decode(value,{stream:true});
    }
  } catch { return null; }
  finally {reader.releaseLock();}
}

// A new upload also needs one count per batch and a structure count.
// Keep the initial and follow-up requests under the 50-subrequest limit,
// reserving space for auth, the wallet, the analysis and status recovery.
// Only an acknowledged write permits an automatic continuation.
export function batchesPerBookRequest(total:number,begin:boolean,observed:boolean,storeRecoveries=0) {
  // Without receipts, reserve 11 calls up front (including structure recovery)
  // and one status read for the next store. Each previous recovery used one
  // more call than the usual claim, generation and store. Resumes need at most
  // 4 + 9 * 4 calls even if every write needs a status read.
  if (!observed) return begin ? Math.min(9,Math.floor((38-total-storeRecoveries)/3)) : 9;
  // Each block has a claim, generation, store, possible status read, and
  // up to two receipt writes. At most 31 count calls plus one structure
  // count can precede the first block (BOOK_TRIAL_POLICY). Even at 31
  // the initial request must commit at least one block to allow a resume.
  return begin ? Math.max(1,Math.min(7,Math.floor((37-total)/6))) : 7;
}

function stream(first:any,tasks:Tasks,signal:AbortSignal,begin:boolean) {
  const controller=new AbortController();
  const cancel=()=>controller.abort();
  signal.addEventListener('abort',cancel,{once:true});
  if(signal.aborted)cancel();
  return new Response(new ReadableStream({
    cancel,
    async start(out) {
      const emit=(data:unknown)=>out.enqueue(encoder.encode(JSON.stringify(data)+'\n'));
      try {
        let r=first,sent=0;
        while (r.state==='indexing' && !r.busy) {
          const {job,completed,total}=r;
          if (!Number.isSafeInteger(total) || total<1 || total>4096 ||
              !Number.isSafeInteger(completed) || completed<0 || completed>=total) throw Error();
          controller.signal.throwIfAborted();
          if (sent>=batchesPerBookRequest(total,begin,tasks.observeCosts,tasks.storeRecoveries)) {
            emit({state:'continue',job,completed,total});
            return;
          }
          sent++;
          emit({state:'indexing',job,completed,total});
          r=await tasks.batch(job,completed+1,controller.signal);
          if (r.job!==job || r.total!==total) throw Error();
          if (r.state==='indexing' && r.completed===completed && !r.busy) {
            // Only the DB can allow a readable-only commit in the deadline window.
            emit({state:'deadline',job,total,completed,structure:r.structure});
            return;
          }
          if ((r.state==='indexing'||r.state==='ready') && r.completed<completed) throw Error();
        }
        if (!controller.signal.aborted) emit(r);
      } catch {
        if (!controller.signal.aborted) emit({state:'unavailable'});
      } finally {
        signal.removeEventListener('abort',cancel);
        try {out.close();} catch { /* detached reader */ }
      }
    },
  }),{headers:{'Content-Type':'application/x-ndjson','Cache-Control':'no-store'}});
}

export async function handleBookTask(request:Request,action:string,tasks:Tasks,
  onBegin?:(first?:{job?:string;state?:string})=>void) {
  if (request.method!=='POST') return reply({state:'invalid'},405);
  const data=await bodyOf(request,action==='begin'?22*1024*1024:action==='commit'?4*1024*1024:24576);
  if (!data) return bad();
  const signal=request.signal;
  try {
    switch(action) {
      case 'begin': {
        if (!only(data,['content','kind','extractor']) || typeof data.content!=='string' ||
            !['text','pdf','epub'].includes(data.kind)) return bad();
        let first;
        try { first=await tasks.begin(data.content,data.kind,data.extractor,signal); }
        finally { try { onBegin?.(first); } catch { /* Optional observation only. */ } }
        if (first.state==='paused') return reply({state:'paused'},503);
        return stream(first,tasks,signal,true);
      }
      case 'resume':
        if (!only(data,['job'])) return bad();
        return stream(await tasks.read(data.job),tasks,signal,false);
      case 'status': case 'cancel':
        if (!only(data,['job'])) return bad();
        return reply(await (action==='status'?tasks.read(data.job):tasks.cancel(data.job)));
      case 'commit':
        if (!only(data,['job','display']) || !only(data.display,['title','chapters','outline','figures'])) return bad();
        return reply(await tasks.finish(data.job,data.display));
      case 'manifest':
        if (!only(data,['bookId','source'])) return bad();
        return reply(await tasks.open(data.bookId,data.source,undefined,undefined,signal));
      case 'block':
        if (!only(data,['bookId','source','revision','profile','ordinal']) || !Number.isSafeInteger(data.ordinal) ||
            data.profile!==PREPARED_INDEX_PROFILE || typeof data.revision!=='string') return bad();
        return reply(await tasks.open(data.bookId,data.source,data.revision,data.ordinal));
      case 'query':
        if (!only(data,['bookId','source','revision','profile','question']) ||
            data.profile!==PREPARED_INDEX_PROFILE || typeof data.revision!=='string') return bad();
        return reply(await tasks.query(data.bookId,data.source,data.revision,data.question,signal));
      default: return bad();
    }
  } catch(error) {
    if (error instanceof RetrievalDenied) return limitResponse(error.reason);
    return unavailable();
  }
}
