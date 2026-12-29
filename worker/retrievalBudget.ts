import { digestChatInput } from '../utils/chatDocument';
import { MAX_EMBEDDING_TEXTS } from '../utils/chatEmbeddingLimits';
import { alertScope, DAY_MS as DAY, mailTest, utcDate, type AlertEnv } from './retrievalAlerts';
import { RetrievalMonitoring, type CounterSql, type SiteMonitor } from './retrievalMonitoring';

export type SearchTask = 'document' | 'query';
// The authenticated book service reserves all document units before analysis.
// Only an interactive question depends on remaining query slots.
type BudgetTask=SearchTask|'prepare';
export type LimitReason = 'account_query'|'account_index'|'site_index';
export type BudgetDecision = 'allow' | 'limit' | 'unavailable' | LimitReason;
type Limits = { account: Record<SearchTask, number>; site: { document:number; query:number|SiteMonitor } };

// Only these capabilities are needed from the private binding. There is no public
// route to the object, and neither limits nor the identity come from the client.
export interface RetrievalEnv extends AlertEnv {
  RETRIEVAL_BUDGET?: {
    idFromName(name: string): unknown;
    get(id: unknown): { fetch(request: Request): Promise<Response> };
  };
  RETRIEVAL_DAILY_LIMITS?: Limits;
}

const today = () => Math.floor(Date.now() / DAY);
const endpoint = 'https://retrieval.internal/reserve';
const signalEndpoint = 'https://retrieval.internal/signal';
const subject=(user:string,day:number)=>digestChatInput(['retrieval-v1', day, user]);

// Only server-observed, newly settled chats reset the activity signal.
// Staging mail verification is an explicit operator opt-in on an existing
// authenticated manifest read. No HTTP route accepts a test recipient.
export function reportRetrieval(env:RetrievalEnv,ctx:{waitUntil(p:Promise<void>):void}|undefined,
  user:string,kind:'settled'|'test') {
  const binding=env.RETRIEVAL_BUDGET;
  const limits=env.RETRIEVAL_DAILY_LIMITS;
  if (!ctx || !binding || !user || !validLimits(limits) || typeof limits.site.query==='number' ||
      (kind==='test' && !mailTest(env))) return;
  const day=today();
  const send=async()=>{
    const account=kind==='settled'?await subject(user,day):null;
    const r=await binding.get(binding.idFromName('site-v1')).fetch(new Request(signalEndpoint,{
      method:'POST',body:JSON.stringify({kind,day,account}),signal:AbortSignal.timeout(3000),
    }));
    if(r.status!==204) throw Error();
  };
  const lost=()=>console.warn({event:'book_search_signal_unavailable',kind});
  try {ctx.waitUntil(send().catch(lost));} catch {lost();}
}

export async function reserveRetrieval(env: RetrievalEnv, user: string, task: BudgetTask, count: number): Promise<BudgetDecision> {
  const binding = env.RETRIEVAL_BUDGET;
  if (!binding || !user) return 'unavailable';
  // The same authenticated account maps to one pseudonym across devices for
  // this UTC day. Never put a question, book identifier or user ID in storage.
  const day = today();
  const account = await subject(user,day);
  const stub = binding.get(binding.idFromName('site-v1'));
  const signal = AbortSignal.timeout(5000);
  // Bound the wait even if an in-flight binding ignores cancellation. A lost
  // acknowledgment can use budget, but must not cause an automatic retry.
  const response = await Promise.race([
    stub.fetch(new Request(endpoint, {
      method: 'POST', body: JSON.stringify({ day, account, task, count }), signal,
    })),
    new Promise<null>(resolve => signal.addEventListener('abort', () => resolve(null), { once: true })),
  ]);
  if (!response || signal.aborted || day !== today()) return 'unavailable';
  if (response.status === 429) {
    const reason=response.headers.get('X-Search-Limit');
    return reason==='account_query'||reason==='account_index'||reason==='site_index'?reason:'limit';
  }
  return response.status === 204 ? 'allow' : 'unavailable';
}

interface Storage {
  sql:CounterSql;
  transactionSync<T>(callback: () => T): T;
  setAlarm(timestamp: number): Promise<void>;
}

function validLimits(limits?: Limits): limits is Limits {
  if (!limits?.account || !limits.site) return false;
  const {account,site}=limits;
  if (![account.document,account.query,site.document].every(n=>Number.isSafeInteger(n)&&n>=0)) return false;
  const q=site.query;
  if(typeof q==='number') return Number.isSafeInteger(q)&&q>=0;
  // Only this explicit mode can remove the global query stop. Zero,
  // missing and malformed limits never turn into a permission to send.
  return !!q && q.mode==='monitor' && Number.isSafeInteger(q.recordAt) && q.recordAt>0 &&
    Number.isSafeInteger(q.alertAbove) && q.alertAbove>q.recordAt;
}

export function positiveLimits(limits?:Limits) {
  return validLimits(limits) && limits.account.document>0 && limits.account.query>0 &&
    limits.site.document>0 && (typeof limits.site.query!=='number'||limits.site.query>0);
}

export class RetrievalDenied extends Error {
  constructor(readonly reason:LimitReason) {super('Daily budget reached');}
}

export function requireBudget(result:BudgetDecision) {
  if (result==='allow') return true;
  if (result==='unavailable'||result==='limit') return false;
  throw new RetrievalDenied(result);
}

export function limitResponse(decision:Exclude<BudgetDecision,'allow'|'unavailable'>) {
  const reset=(today()+1)*DAY;
  const detail=decision==='limit'?{}:{reason:decision,reset};
  return Response.json({state:'search_limit',...detail},{status:429,headers:{
    'Cache-Control':'no-store','Retry-After':String(Math.max(1,Math.ceil((reset-Date.now())/1000))),
  }});
}

// One SQLite-backed Durable Object per environment. Both rows are updated
// together, even if two devices or accounts race for the final batch.
export class RetrievalBudget {
  private readonly storage: Storage;
  private readonly limits?: Limits;
  private readonly monitoring?:RetrievalMonitoring;
  private cleanupDay = -1;

  constructor(state: { storage: Storage }, private readonly env: RetrievalEnv) {
    this.storage = state.storage;
    this.limits = env.RETRIEVAL_DAILY_LIMITS;
    this.storage.sql.exec(`CREATE TABLE IF NOT EXISTS daily (
      day INTEGER NOT NULL, subject TEXT NOT NULL,
      document INTEGER NOT NULL CHECK (document >= 0),
      query INTEGER NOT NULL CHECK (query >= 0),
      PRIMARY KEY (day, subject)
    ) WITHOUT ROWID`);
    if (validLimits(this.limits) && typeof this.limits.site.query!=='number' && alertScope(env))
      this.monitoring=new RetrievalMonitoring(this.storage.sql,env,this.limits.site.query);
  }

  // A Durable Object has one alarm. Never postpone a queued delivery until
  // midnight, or lose the cleanup alarm when a delivery is retried.
  private async schedule(day:number) {
    const midnight=(day+1)*DAY;
    const due=Number(this.monitoring?.next()??midnight);
    await this.storage.setAlarm(Math.max(Date.now(),Math.min(midnight,due)));
  }

  private async notify(day:number) {
    try {await this.schedule(day);}
    catch {
      this.cleanupDay=-1;
      console.warn({event:'book_search_alarm_unavailable',date:utcDate(day)});
    }
  }

  private async signal(request:Request) {
    const m=this.monitoring;
    const data=await request.json().catch(()=>null) as {kind:string;day:number;account:string|null}|null;
    if (m && data && Object.keys(data).length===3 && data.day===today()) {
      if (data.kind==='settled' && typeof data.account==='string' && /^[a-f0-9]{64}$/.test(data.account)) {
        m.settled(data.day,data.account);
        return new Response(null,{status:204});
      }
      if (data.kind==='test' && data.account===null && mailTest(this.env)) {
        if (m.enqueue(data.day,Date.now(),true)) await this.notify(data.day);
        return new Response(null,{status:204});
      }
    }
    return new Response(null,{status:400});
  }

  async fetch(request: Request): Promise<Response> {
    const limits = this.limits;
    if (!validLimits(limits)) return new Response(null, { status: 503 });
    const m=this.monitoring;
    const policy=typeof limits.site.query==='number'?undefined:limits.site.query;
    if (!!policy!==!!m) return new Response(null,{status:503});
    if (request.method==='POST' && request.url===signalEndpoint) return this.signal(request);
    if (request.method !== 'POST' || request.url !== endpoint) return new Response(null, { status: 400 });
    const data = await request.json().catch(() => null) as {
      day: number; account: string; task: BudgetTask; count: number;
    } | null;
    if (!data || Object.keys(data).length !== 4 || data.day !== today() ||
        typeof data.account !== 'string' || !/^[a-f0-9]{64}$/.test(data.account) ||
        !['document','query','prepare'].includes(data.task) || !Number.isSafeInteger(data.count) ||
        data.count < 1 || data.count > (data.task === 'query' ? 1 : data.task==='prepare'?4096:MAX_EMBEDDING_TEXTS)) {
      return new Response(null, { status: 400 });
    }
    const { day, account, task, count } = data;
    if (this.cleanupDay !== day) {
      await this.schedule(day);
      if (day !== today()) return new Response(null, { status: 503 });
      this.cleanupDay = day;
    }
    const { sql } = this.storage;
    let milestone=0,queued=false,flags:{burst:boolean;missing:boolean}|undefined;
    const result = this.storage.transactionSync<BudgetDecision>(() => {
      const rows = sql.exec("SELECT subject, document, query FROM daily WHERE day=? AND subject IN ('site', ?)",
        day, account).toArray();
      const own = rows.find(row => row.subject === account);
      const site = rows.find(row => row.subject === 'site');
      const denied = (kind: SearchTask, units: number):LimitReason|'limit'|undefined => {
        const a = own?.[kind] ?? 0, s = site?.[kind] ?? 0;
        if (typeof a !== 'number' || typeof s !== 'number' || !Number.isSafeInteger(a) ||
            !Number.isSafeInteger(s) || a < 0 || s < a) throw new Error('Invalid search counters');
        if (units > limits.account[kind]-a)
          return !policy?'limit':kind==='query'?'account_query':'account_index';
        const global=limits.site[kind];
        if (typeof global==='number' && units>global-s) return policy?'site_index':'limit';
        if (!Number.isSafeInteger(s+units)) throw new Error('Invalid search counters');
      };
      // Don't build an index for a question already known to be blocked.
      // Only an actual query dispatch consumes a query slot. The reverse guard
      // would break follow-ups on complete indexes after a document limit.
      const reason=(task!=='prepare' && denied('query',1)) || (task!=='query' && denied('document',count));
      if (reason) return reason;
      // Recover from delayed cleanup without ever clearing the new day's rows.
      if (!rows.length) {
        sql.exec('DELETE FROM daily WHERE day < ?', day);
        m?.clean(day);
      }
      const documents = task === 'query' ? 0 : count;
      const queries = task === 'query' ? count : 0;
      sql.exec(`INSERT INTO daily (day, subject, document, query) VALUES (?, 'site', ?, ?), (?, ?, ?, ?)
        ON CONFLICT(day, subject) DO UPDATE SET
          document = document + excluded.document, query = query + excluded.query`,
        day, documents, queries, day, account, documents, queries);
      if (queries && m && policy) {
        const total=Number(site?.query??0)+1;
        const now=Date.now();
        flags=m.activity(day,account,now);
        if (total===policy.recordAt) milestone=total;
        if (total===policy.alertAbove+1) {
          milestone=total;
          queued=m.enqueue(day,now);
        }
      }
      return 'allow';
    });
    if (result!=='allow') return new Response(null,{status:429,
      headers:result==='limit'?{}:{'X-Search-Limit':result}});
    if (flags) m?.report(day,flags);
    if (milestone) console.info({event:queued?'book_search_daily_alert':'book_search_daily',
      date:utcDate(day),environment:alertScope(this.env),queries:milestone});
    if (queued) await this.notify(day);
    return new Response(null,{status:204});
  }

  async alarm(): Promise<void> {
    const {sql}=this.storage;
    sql.exec('DELETE FROM daily WHERE day < ?', today());
    this.monitoring?.clean(today());
    await this.monitoring?.deliver();
    const day=today();
    if (this.monitoring?.next()!==undefined || sql.exec('SELECT 1 FROM daily WHERE day=? LIMIT 1',day).toArray().length)
      await this.schedule(day);
  }
}
