// Account client for the optional server-side workflow. No route or server
// flag is enabled here. Transport must verify the live session on every call.
import type { PrepareBook } from './bookPreparation';
import type { PreparedSearchTransport } from './preparedBookSearch';
import { checkSearchLimit } from './searchLimit';
import { BookUploadPausedError } from '../utils/bookUploadPause';

type Send=(owner:string,action:string,data:object,signal:AbortSignal)=>Promise<Response>;
const unavailable=()=>new Error('Book preparation is temporarily unavailable. Please try again.');
const uuid=/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;

async function result(response:Response,signal:AbortSignal,progress:(n:number,total:number)=>void,
  resume?:{job:string;total:number;completed:number}) {
  if (!resume) await checkSearchLimit(response,'document');
  if (!resume && response.status===503 && response.headers.get('content-type')?.startsWith('application/json')) {
    const error=await response.json().catch(()=>null);
    if (error?.state==='paused') throw new BookUploadPausedError();
  }
  if (!response.ok || !response.body || !response.headers.get('content-type')?.startsWith('application/x-ndjson')) throw unavailable();
  const reader=response.body.getReader();
  const decoder=new TextDecoder('utf-8',{fatal:true});
  let buffer='',job=resume?.job||'',total=resume?.total||0,last=-1,end:any=null,bytes=0;
  try {
    for (;;) {
      signal.throwIfAborted();
      const {done,value}=await reader.read();
      if (done)break;
      bytes+=value.byteLength;
      if(bytes>6*1024*1024)throw unavailable();
      const lines=(buffer+decoder.decode(value,{stream:true})).split('\n');
      buffer=lines.pop()!;
      for (const line of lines) {
        const r=JSON.parse(line);
        if (end || !r?.state) throw unavailable();
        if (r.state==='insufficient' && !job && ['free','plus','pro'].includes(r.tier)) {end=r;continue;}
        if (r.state==='review' && !job && r.charged===0 && !r.busy) {end=r;continue;}
        if (!job && ['settled','analysis_only'].includes(r.state) && uuid.test(r.job) && !r.busy) {end=r;continue;}
        if (!['ready','indexing','continue','deadline'].includes(r.state) || r.busy || !uuid.test(r.job) || (job&&job!==r.job) ||
            !Number.isSafeInteger(r.total) || r.total<1 || r.total>4096 || (total&&total!==r.total) ||
            !Number.isSafeInteger(r.completed) || r.completed<=last || r.completed>r.total) {
          // A deadline may follow an unchanged progress marker.
          if (!(r.state==='deadline' && job && r.job===job && total===r.total && r.completed===last && !end && !r.busy))
            throw unavailable();
        }
        if ((r.state==='ready')!==(r.completed===r.total) ||
            (resume && r.completed<resume.completed) ||
            (r.state==='continue' && (last<0 || r.completed<=(resume?.completed??0))))throw unavailable();
        job=r.job;total=r.total;
        if(r.completed!==last && r.completed!==resume?.completed)progress(r.completed,total);
        last=r.completed;
        if (r.state!=='indexing')end=r;
      }
    }
    if (buffer+decoder.decode() || !end)throw unavailable();
    signal.throwIfAborted();
    return end;
  } catch {
    await reader.cancel().catch(()=>{});
    signal.throwIfAborted();
    throw unavailable();
  } finally {reader.releaseLock();}
}

export function createPreparedBookClient(send:Send) {
  const json=async(owner:string,action:string,data:object,signal:AbortSignal)=>{
    const r=await send(owner,action,data,signal);
    if(action==='query')await checkSearchLimit(r,'query');
    if(!r.ok)throw unavailable();
    return r.json();
  };
  const prepare:PrepareBook=async(owner,file,signal,progress)=>{
    let r=await result(await send(owner,'begin',{
      content:file.content,kind:file.sourceKind||'text',extractor:file.sourceExtractorVersion,
    },signal),signal,progress);
    while(r.state==='continue') {
      signal.throwIfAborted();
      r=await result(await send(owner,'resume',{job:r.job},signal),signal,progress,r);
    }
    if (r.state==='insufficient')return {state:r.state,tier:r.tier};
    if (r.state==='review') throw new Error(r.incomplete
      ? 'The table of contents was incomplete. No credits were used. Please contact support.'
      : 'This upload needs a review. No credits were used. Please contact support.');
    if (!uuid.test(r.structure?.id) || (r.bookId && r.structure.id!==r.bookId) ||
      !Array.isArray(r.structure.chapters) || !r.structure.chapters.length) throw unavailable();
    const {job,structure}=r;
    return {state:'prepared',structure,commit:async(item,active)=>{
      if (item.book.id!==structure.id) throw unavailable();
      if (r.state==='settled'||r.state==='analysis_only') return;
      const {title,chapters}=item.book;
      const display={title,chapters,outline:item.fileContext.pdfOutline,figures:item.fileContext.pdfFigures};
      let saved;
      try {saved=await json(owner,'commit',{job,display},active);}
      catch {
        active.throwIfAborted();
        saved=await json(owner,'status',{job},active);
      }
      if (saved.job!==job || saved.bookId!==item.book.id || !['settled','analysis_only'].includes(saved.state) ||
        !Number.isSafeInteger(saved.charged) || saved.charged<0) throw unavailable();
    }};
  };
  const search=(owner:string):PreparedSearchTransport=>({
    manifest:(ref,signal)=>json(owner,'manifest',ref,signal),
    block:(ref,signal)=>json(owner,'block',ref,signal),
    query:(ref,signal)=>json(owner,'query',ref,signal),
  });
  return {prepare,search};
}
