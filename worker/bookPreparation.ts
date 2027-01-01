// Candidate service behind the authenticated Worker. No route is installed
// by this file. Neither the browser nor the old 052 cache can attest to usage.
import { digestChatInput } from '../utils/chatDocument';
import { checksum } from '../utils/bookIndexVectors';
import { preparedIndexSource, PREPARED_INDEX_PROFILE } from '../utils/preparedIndexSource';
import { expectedExtractorVersion } from '../utils/sourceVersion';
import { prepareBookBudget, type BookPolicy } from './bookAnalysisBudget';
import { compileIndex } from './bookIndexPlan';
import { RetrievalDenied } from './retrievalBudget';
import { IncompleteStructure, type createBookProvider } from './bookAnalysisProvider';

type Rpc=(name:string,args:Record<string,unknown>)=>Promise<any>;
type Guard=(operation:'structure'|'prepare'|'query',units:number)=>Promise<boolean>;
type Config=Omit<BookPolicy,'available'|'covered'|'prepaid'>;
const uuid=/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
const digest=/^[a-f0-9]{64}$/;
const clean=(s:unknown,max:number):s is string=>typeof s==='string' && s.length<=max && !!s.trim() &&
  !s.includes('\0') && !/[\uD800-\uDFFF]/u.test(s);
const fail=()=>new Error('Book preparation unavailable');
const rawHash=(s:string)=>checksum(new TextEncoder().encode(s));
const statusFields=['state','job','bookId','completed','total','charged','structure','busy','deadline','tier','incomplete'] as const;
function status(r:any) {
  if (!r?.state) throw fail();
  // Explicit allowlist. An RPC reply can contain a lease and original text.
  return Object.fromEntries(statusFields.filter(k=>r[k]!=null).map(k=>[k,r[k]]));
}

// No provider is needed to settle a ready job or read an existing index.
// Pause is server policy, never a client field or a persisted job attribute.
export function createBookTasks(owner:string,rpc:Rpc,provider:ReturnType<typeof createBookProvider>|null,
  guard:Guard,policy:Config,pauseUploads=false) {
  if (!uuid.test(owner)) throw fail();
  // A single request can drain multiple batches. Never share this across
  // accounts, requests or isolates. A new request revalidates the stored source once.
  type Compiled=Pick<Awaited<ReturnType<typeof compileIndex>>,'plan'|'batchRequest'>;
  let local:{job:string;source:string;compiled:Compiled}|undefined;
  let storeRecoveries=0;
  const call=(method:string,args:Record<string,unknown>)=>rpc('book_prepare_'+method,{...args,p_user:owner});
  const op=(job:string)=>{
    if (!uuid.test(job)) throw fail();
    return {p_job:job};
  };
  const stop=async(job:string,reason:'failed'|'unknown'|'truncated'|'cancel'|'expired',lease:string|null=null)=>
    status(await call('stop',{...op(job),p_reason:reason,p_lease:lease}));
  async function dispatch<T>(claim:any,kind:'structure'|'prepare',units:number,
    invoke:()=>Promise<T>,signal:AbortSignal) {
    if (!claim?.dispatch || !uuid.test(claim.lease) || !uuid.test(claim.job)) throw fail();
    let started=false;
    try {
      signal.throwIfAborted();
      if (await guard(kind,units)!==true) throw fail();
      signal.throwIfAborted();
      started=true;
      return await invoke();
    } catch(error) {
      if (started && kind==='structure' && error instanceof IncompleteStructure) {
        await stop(claim.job,'truncated',claim.lease);
        throw error;
      }
      // Unknown provider outcomes block a new dispatch for this edition.
      // An uncertain database write is handled separately by reading status.
      const released=await stop(claim.job,started?'unknown':'failed',claim.lease);
      if (!started && error instanceof RetrievalDenied && released.state==='released' && released.charged===0)
        throw error;
      throw fail();
    }
  }
  async function acknowledge(job:string,method:'structure'|'store'|'commit',args:Record<string,unknown>) {
    try { return status(await call(method,{...op(job),...args})); }
    catch {
      if (method==='store') storeRecoveries++;
      return status(await call('status',op(job)));
    }
  }
  return {
    observeCosts:provider?.observeCosts===true,
    get storeRecoveries() { return storeRecoveries; },
    async begin(content:string,kind:'text'|'pdf'|'epub',extractor:string|undefined,signal:AbortSignal) {
      signal.throwIfAborted();
      if (!clean(content,20*1024*1024) || !['text','pdf','epub'].includes(kind) ||
          expectedExtractorVersion(kind)!==extractor || new TextEncoder().encode(content).length>20*1024*1024) throw fail();
      const version=extractor||'text';
      const {text,covered}=preparedIndexSource(content);
      const [source,edition,coverage]=await Promise.all([rawHash(content),
        digestChatInput(['edition',owner,text]),digestChatInput(['coverage',owner,covered])]);
      await call('cleanup',{});
      const found=await call('find',{p_edition:edition,p_coverage:coverage,p_source:source});
      // A retry may know only the original file. Reattach to the exact owned
      // job first. Reject new work before token counting, reservation or lease.
      if (found?.state!=='new') return status(found);
      if (pauseUploads) return {state:'paused'};
      if (!provider) throw fail();
      if (!Number.isSafeInteger(found.available) || found.available<0 || typeof found.covered!=='boolean' || typeof found.prepaid!=='boolean' ||
        !['free','plus','pro'].includes(found.tier)) throw fail();
      let quote;
      try {
        quote=await prepareBookBudget(owner,content,version,{...policy,covered:found.covered,prepaid:found.prepaid,available:found.available},
          provider.count,signal);
      } catch(e) {
        if (e instanceof Error && e.message==='Balance insufficient') return {state:'insufficient',tier:found.tier};
        throw e;
      }
      const {plan,analysis,index,fingerprint}=quote;
      if (plan.edition!==edition || plan.coverage!==coverage) throw fail();
      signal.throwIfAborted();
      const claim=await call('begin',{p_content:content,p_plan:{
        kind,extractor:version,edition,coverage,source,revision:plan.revision,profile:plan.profile,prepaid:found.prepaid,
        fingerprint,analysisCap:analysis.cap,indexCap:found.covered?0:index.maxCredits,
        indexTokens:index.maxTokens,sizes:plan.batches.map(b=>b.count),
      }});
      if (!claim?.dispatch) return status(claim);
      let result;
      try {
        result=await dispatch(claim,'structure',plan.count,()=>provider.analyze(analysis,claim.bookId,signal,claim.job),signal);
      } catch(error) {
        if (error instanceof IncompleteStructure) return status(await call('status',op(claim.job)));
        throw error;
      }
      local={job:claim.job,source,compiled:{plan,batchRequest:quote.batchRequest}};
      return acknowledge(claim.job,'structure',{p_lease:claim.lease,p_result:result});
    },
    async batch(job:string,ordinal:number,signal:AbortSignal,repair=false) {
      signal.throwIfAborted();
      // Never acquire a dispatch lease just to discover missing credentials.
      // Existing reservations can finish. Post-delivery repairs can wait.
      if (!provider || (repair && pauseUploads)) throw fail();
      if (!Number.isSafeInteger(ordinal) || ordinal<1 || ordinal>4096) throw fail();
      const cache=local?.job===job?local:undefined;
      const claim=await call('claim',{...op(job),p_ordinal:ordinal,p_cached_revision:cache?.compiled.plan.revision??null,p_repair:repair});
      if (!claim?.dispatch) return status(claim);
      if (claim.job!==job || claim.ordinal!==ordinal || !uuid.test(claim.lease) ||
          claim.state!==(repair?'analysis_only':'indexing')) throw fail();
      let compiled:Compiled;
      try {
        if (cache && claim.revision===cache.compiled.plan.revision && cache.source===claim.source) {
          compiled=cache.compiled;
        } else {
          if (!claim.content || await rawHash(claim.content)!==claim.source) throw fail();
          compiled=await compileIndex(owner,claim.content,claim.extractor);
        }
        if (compiled.plan.revision!==claim.revision ||
          compiled.plan.batches[ordinal-1]?.count!==claim.units) throw fail();
        local={job,compiled,source:claim.source};
      } catch {
        await stop(job,'failed',claim.lease);
        throw fail();
      }
      const packet=await dispatch(claim,'prepare',claim.units,()=>provider.embed(compiled,ordinal,signal,job,repair),signal);
      const {revision,body,checksum,receipt:{count,tokens}}=packet;
      const stored=await acknowledge(job,'store',{p_lease:claim.lease,p_part:{revision,ordinal,body,checksum,count,tokens}});
      if (stored.state!==(repair?'analysis_only':'indexing')) local=undefined;
      return stored;
    },
    async finish(job:string,display:{title?:string;chapters?:unknown[];outline?:unknown[];figures?:unknown[]}={}) {
      const {title,chapters,outline,figures}=display;
      if ((title!==undefined && !clean(title,1024)) || [chapters,outline,figures].some(x=>x!==undefined&&!Array.isArray(x))) throw fail();
      const data={title,chapters,outline,figures};
      if (new TextEncoder().encode(JSON.stringify(data)).length>4*1024*1024) throw fail();
      return acknowledge(job,'commit',{p_display:data});
    },
    async read(job:string) { return stop(job,'expired'); },
    async cancel(job:string) { return stop(job,'cancel'); },
    async open(bookId:string,source:string,revision?:string,ordinal?:number,restore?:AbortSignal):Promise<any> {
      if (!clean(bookId,128) || !digest.test(source) || (revision!==undefined&&!digest.test(revision)) ||
        (ordinal!==undefined && (!revision || !Number.isSafeInteger(ordinal) || ordinal<1 || ordinal>4096))) throw fail();
      const r=await call('open',{p_book:bookId,p_source:source,p_revision:revision??null,p_ordinal:ordinal??null});
      if (r?.state==='repairable') {
        // Only a verified manifest request can finish an already delivered
        // edition. No browser-provided job, usage or source text is trusted.
        if (!provider || pauseUploads || !restore || revision!==undefined || ordinal!==undefined || !uuid.test(r.job) ||
            !Number.isSafeInteger(r.completed) || r.completed<0 || !Number.isSafeInteger(r.total) ||
            r.total<=r.completed || r.total>4096) return null;
        for (let n=r.completed+1;n<=Math.min(r.total,r.completed+(provider.observeCosts?7:8));n++) {
          const saved=await this.batch(r.job,n,restore,true);
          if (saved.state==='settled') return this.open(bookId,source);
          if (saved.state!=='analysis_only'||saved.busy||saved.completed!==n) break;
        }
        return null;
      }
      if (r?.state==='missing') return null;
      if (r?.state==='legacy' && revision===undefined && ordinal===undefined) return {state:'legacy'};
      if (r?.profile!==PREPARED_INDEX_PROFILE || !digest.test(r.revision) ||
         (revision!==undefined && r.revision!==revision)) throw fail();
      return r;
    },
    async query(bookId:string,source:string,revision:string,question:string,signal:AbortSignal) {
      if (!provider || !clean(question,4000) || !digest.test(revision)) throw fail();
      signal.throwIfAborted();
      const meta=await this.open(bookId,source,revision);
      if (!meta?.parts?.length) throw fail();
      const available=await rpc('get_available_with_holds',{p_user_id:owner});
      if (!Number.isSafeInteger(available) || available<1 || await guard('query',1)!==true) throw fail();
      const vector=await provider.query(question,signal);
      return {revision,profile:meta.profile,vector};
    },
  };
}
