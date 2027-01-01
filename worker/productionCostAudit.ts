// 056 observes a single, time-bounded Production account. No wallet calls,
// client text or provider payloads in these writes.
import { digestChatInput } from '../utils/chatDocument';
import { isRetrievalToken, RETRIEVAL_HEADER } from '../utils/retrievalOperation';
import { creditsForAction, LEGACY_VIDEO_COST_SECONDS, videoTier } from '../services/pricing';
import { costFacts, costModel, costUUID, measuredTextUnits, type CostObserver, type CostTag, type Observation } from './aiCost';

export type CostScope={owner:string;opens:number;closes:number};
export const costWindow=Symbol('056 request scope');
type Config = {
  ENVIRONMENT?:string; AI_COST_AUDIT_RELEASE?:string; [costWindow]?:CostScope;
  AI_COST_RECEIPTS?:string; AI_RETRIEVAL_LINKS?:string; AI_DELIVERY_RELEASE?:string;
  AI_TRANSLATION_RELEASE?:string; BOOK_PREPARATION_RELEASE?:string;
};
type Wait = { waitUntil(task:Promise<void>):void };
type Writer = (owner:string, rows:Record<string,unknown>[])=>Promise<unknown>;
type Route = 'query'|'legacy'|'quote';
type Source = CostTag['source']|'book_count'|'quote_count'|'video_count'|'video_poll';
type Ticket = {attempt_id:string;started_at:string;source:Source};
type CountRow = Ticket & {model:string;action:string;outcome:string;elapsed_ms:number;counted_tokens:number|null};

export function auditRelease(env:Config) {
  return env.ENVIRONMENT==='production' && env.AI_COST_AUDIT_RELEASE==='056' &&
    env.AI_DELIVERY_RELEASE==='v1' && env.BOOK_PREPARATION_RELEASE==='053' &&
    env.AI_TRANSLATION_RELEASE==='medium-full-v1' &&
    (!env.AI_COST_RECEIPTS || env.AI_COST_RECEIPTS==='off') &&
    (!env.AI_RETRIEVAL_LINKS || env.AI_RETRIEVAL_LINKS==='off');
}

const week=7*86400000;
export function auditEnabled(env:Config,user:string,at=Date.now()) {
  const w=env[costWindow];
  return auditRelease(env) && !!w && !!costUUID(user) && w.owner===user.toLowerCase() &&
    Number.isSafeInteger(w.opens) && Number.isSafeInteger(w.closes) &&
    w.closes-w.opens===week && w.opens<=at && at<w.closes;
}

// One private read per warm isolate, no credential, headers, content or
// request promise in the cache. The writer rechecks the window on every batch.
const cache=new WeakMap<object,{until:number;value?:CostScope}>();
export async function resolveCostWindow(key:object,load:()=>Promise<unknown>):Promise<CostScope|undefined> {
  const saved=cache.get(key);
  if (saved && Date.now()<saved.until) return saved.value;
  try {
    const w=await load() as Partial<CostScope>|null;
    const owner=costUUID(w?.owner), opens=w?.opens, closes=w?.closes;
    if (owner && typeof opens==='number' && typeof closes==='number' &&
        Number.isSafeInteger(opens) && Number.isSafeInteger(closes) &&
        closes-opens===week && opens<=Date.now() && Date.now()<closes) {
      const value={owner,opens,closes};
      cache.set(key,{until:Math.min(value.closes,Date.now()+15000),value});
      return value;
    }
    cache.set(key,{until:Date.now()+15000});
  } catch {
    cache.set(key,{until:Date.now()+60000});
    try { console.warn({event:'cost_window_056',state:'unavailable'}); } catch {}
  }
}

const elapsed=(at:number)=>Math.min(86400000,Math.max(0,Date.now()-at));
const noop=()=>{};
const optionalCount=(n:unknown)=>typeof n==='number' && Number.isSafeInteger(n) &&
  n>0 && n<=100000000 ? n : null;

// Operational counts come from actual dispatches and acknowledgements, never
// from SELECT count(*) on the very table whose coverage is being checked.
function counter(source:Source, day:string, state:'expected'|'confirmed'|'unconfirmed'|'retry') {
  try {
    // A terminal response is still the same physical status request.
    console.info({event:'cost_audit_056',day:day.slice(0,10),source:source==='video_end'?'video_poll':source,state});
  } catch { /* Observability is optional. */ }
}

function holdFacts(tag:CostTag, observed:Observation) {
  const hold=tag.textHold;
  if (!hold || (tag.source!=='sdk' && tag.source!=='compatible')) return {};
  // A comparison against the server's actual reservation, never a posting.
  const units=measuredTextUnits(tag.source,tag.action,tag.model,observed.data);
  const measured=units || hold.fixed ? creditsForAction(tag.action,tag.model,
    units ? {...units,outTok:units.outTok+(hold.mediumFull ? units.separateThoughts??0 : 0)} : {}) : null;
  return {cap_credits:hold.limit, measured_credits:measured, reader_full:hold.mediumFull,
    // Only the canonical numeric session key from the server's text plan.
    session_hint:costUUID(tag.session?.split('#')[1])};
}

export function productionCostObserver(env:Config, user:string, ctx:Wait|undefined, write:Writer,
  request?:Request, route?:Route):CostObserver|undefined {
  if (!ctx || !auditEnabled(env,user)) return;
  const owner=user.toLowerCase();
  let hint:string|undefined;
  if (route && request?.method==='POST') {
    try {
      const token=request.headers.get(RETRIEVAL_HEADER);
      if (route!=='query' && isRetrievalToken(token)) hint=token;
      else if (route!=='quote') hint=crypto.randomUUID();
    } catch { /* Old or invalid hints cannot stop generation. */ }
  }
  const correlation=async()=>hint ? digestChatInput(['056-search',owner,hint]) : null;
  const taskKey=async(action:string,value:unknown)=>typeof value==='string' && value && value.length<=512 ?
    digestChatInput(['056-video',owner,action==='videoVeo'?'veo':'seedance',value]) : null;
  function start(source:Source,at:number):Ticket {
    if (!auditEnabled(env,owner,at)) throw Error('Observation window closed');
    const started_at=new Date(at).toISOString();
    counter(source,started_at,'expected');
    return {attempt_id:crypto.randomUUID(),started_at,source};
  }
  const mark=(rows:Ticket[],state:'confirmed'|'unconfirmed'|'retry')=>{
    for (const r of rows) counter(r.source,r.started_at,state);
  };
  function submit(tickets:Ticket[], build:()=>Promise<Record<string,unknown>[]>) {
    if (!tickets.length) return;
    const save=async()=>{
      try {
        if (!auditEnabled(env,owner)) return mark(tickets,'unconfirmed');
        const rows=await build();
        if (rows.length!==tickets.length) return mark(tickets,'unconfirmed');
        for (let i=0;i<2;i++) {
          try {
            if (!auditEnabled(env,owner)) break;
            const result=await write(owner,rows);
            if (result===true) return mark(tickets,'confirmed');
            if (result===false) break;
          } catch { /* A lost acknowledgement may already have committed. */ }
          if (!i) mark(tickets,'retry');
        }
      } catch { /* Never stringify the upstream error or the request. */ }
      mark(tickets,'unconfirmed');
    };
    try { ctx.waitUntil(save()); } catch { /* The runtime might be closing. */ }
  }
  // One bounded write for all 053 preflights and the structure. The existing
  // observed book budget already reserves two subrequests for the structure.
  const checks:CountRow[]=[];
  let structure:Record<string,unknown>&Ticket|undefined;
  let bookDone=false;
  function counted(source:'book_count'|'quote_count'|'video_count',model:string) {
    const at=Date.now(), name=costModel(model);
    const row:CountRow={...start(source,at),model:name,
      action:source==='video_count'?'videoPrompt':source==='quote_count'?'chat':name.startsWith('gemini-embedding-')?'bookIndex':'analyzeBookStructure',
      elapsed_ms:0,outcome:'unknown',counted_tokens:null};
    return {row,finish(n?:number,failed=false) {
      row.elapsed_ms=elapsed(at);
      row.counted_tokens=optionalCount(n);
      row.outcome=failed?'failed':row.counted_tokens?'output':n===undefined?'unknown':'invalid';
    }};
  }
  let quote:CountRow|undefined;
  // An observer belongs to one Worker request. Count the status read before
  // fetch and keep its ticket whether the response is pending or terminal.
  let poll:Ticket|undefined;
  const observe:CostObserver=tag=>{
    const at=tag.pollStarted??Date.now();
    let ticket:Ticket;
    try {
      if (tag.source==='video_end' && poll) { ticket=poll; poll=undefined; }
      else ticket=start(tag.source,at);
    } catch { return noop; }
    let done=false;
    return observation=>{
      if (done) return;
      done=true;
      try {
        // Materialize only bounded, typed facts before scheduling asynchronous
        // work. Do not capture a response body in a retry or a long-lived queue.
        const facts=costFacts(tag,observation,at,ticket.attempt_id);
        const coreEnd=tag.source==='video_end' && facts.action==='videoSeedance' && facts.outcome==='output';
        const inline=tag.source==='video_inline';
        const finished=(tag.source==='video_end' || inline) && facts.outcome==='output';
        const tier=finished && videoTier(facts.model);
        const size=coreEnd || (inline && finished) ? observation.data?.resolution : undefined;
        const fps=coreEnd ? observation.data?.framespersecond : undefined;
        const row={...facts,...holdFacts(tag,observation),elapsed_ms:elapsed(at),
          video_size:['480p','720p','1080p'].includes(size) ? size : null,
          video_fps:Number.isInteger(fps) && fps>0 && fps<=240 ? fps : null,
          clip_price_credits:tier ? creditsForAction(facts.action,facts.model) : null,
          pricing_seconds:finished && !tier ? LEGACY_VIDEO_COST_SECONDS : null,
          pricing_images:(tag.source==='image' || tag.source==='fal') && facts.outcome==='output' ? 1 : null};
        if (tag.source==='structure' && checks.length && !bookDone) {
          structure=row;
          return;
        }
        const video=tag.source==='video_start'||tag.source==='video_end';
        const task=video && typeof observation.task==='string' && observation.task.length<=512 ? observation.task : null;
        const search=['query','legacy_query','legacy_index'].includes(tag.source);
        submit([ticket],async()=>[{...row,group_key:video?await taskKey(facts.action,task):search?await correlation():null}]);
      } catch { mark([ticket],'unconfirmed'); }
    };
  };
  observe.bookCount=model=>{
    try {
      const {row,finish}=counted('book_count',model);
      checks.push(row);
      return finish;
    } catch { return noop; }
  };
  observe.bookResult=first=>{
    if (bookDone) return;
    bookDone=true;
    try {
      if (first?.state==='paused') {
        console.info({event:'cost_audit_056',source:'book',state:'maintenance'});
        return;
      }
      if (!checks.length) return;
      // A repeat upload can return an already paid job after counting. Never
      // attach those new preflights to a previous charge without a dispatch.
      const reference_id=structure ? costUUID(structure.reference_id) ?? costUUID(first?.job) : null;
      const decision=structure?'dispatched':first?.state==='insufficient'?'insufficient':first?'no_dispatch':'failed';
      // Clone the counts. An aborted parallel sibling may finish after the
      // route has exited and must not mutate the retry payload.
      const rows:Record<string,unknown>[] = checks.map(c=>({...c,reference_id,decision}));
      const tickets:Ticket[]=[...checks];
      if (structure) { tickets.push(structure); rows.push(structure); }
      submit(tickets,async()=>{
        if (reference_id) return rows;
        const group_key=await digestChatInput(['056-book',owner,checks[0].attempt_id]);
        return rows.map(row=>({...row,group_key}));
      });
    } catch { mark(checks,'unconfirmed'); }
  };
  observe.videoCount=(model,usageId)=>{
    try {
      const {row,finish}=counted('video_count',model);
      return (tokens,decision)=>{
        finish(tokens,decision==='failed');
        if (decision==='invalid') row.outcome='invalid';
        // A count-only rejection must not attach to a later attempt.
        const proof={...row,decision:decision==='invalid'?'failed':decision,
          reference_id:decision==='dispatched' ? costUUID(usageId) : null};
        submit([row],async()=>[proof]);
      };
    } catch { return noop; }
  };
  observe.quoteCount=model=>{
    try {
      const {row,finish}=counted('quote_count',model);
      quote=row;
      return finish;
    } catch { return noop; }
  };
  observe.quoteResult=(id,decision,ceiling)=>{
    if (!quote) return;
    const check=quote;
    quote=undefined;
    submit([check],async()=>[{...check,reference_id:costUUID(id),decision,
      quoted_limit:optionalCount(ceiling),group_key:await correlation()}]);
  };
  observe.response=r=>{
    if (hint && r.ok && route!=='quote') {
      try { r.headers.set(RETRIEVAL_HEADER,hint); } catch { /* Immutable headers. */ }
    }
    return r;
  };
  observe.poll=(action,at,task,outcome)=>{
    try {
      if (outcome==='start') { poll=start('video_poll',at); return; }
      const ticket=poll??start('video_poll',at),elapsed_ms=elapsed(at);
      poll=undefined;
      submit([ticket],async()=>[{...ticket,model:'unknown',action,elapsed_ms,outcome,
        group_key:await taskKey(action,task)}]);
    } catch { /* A status read must never depend on observation. */ }
  };
  return observe;
}
