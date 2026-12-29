import { alertScope, DAY_MS, deliverNotice, mailTest, utcDate, type AlertEnv, type Notice } from './retrievalAlerts';

export type SiteMonitor={mode:'monitor';recordAt:number;alertAbove:number};
export interface CounterSql {
  exec(statement:string,...values:(string|number)[]):{toArray():Record<string,string|number>[]};
}

// Bounded, diagnostic signals only. The daily pseudonym is never included in
// the logs. Multiple devices, interruptions or missing completion telemetry can
// produce a signal. Only the wallet and the 055 audit establish settlement.
const BURST=10;
const UNCONFIRMED=6;
const retryMs=[60_000,300_000,900_000,3_600_000,10_800_000];

export class RetrievalMonitoring {
  constructor(private sql:CounterSql,private env:AlertEnv,private monitor:SiteMonitor) {
    sql.exec(`CREATE TABLE IF NOT EXISTS search_activity (
      day INTEGER NOT NULL, subject TEXT NOT NULL,
      minute INTEGER NOT NULL, searches INTEGER NOT NULL, pending INTEGER NOT NULL,
      burst_reported INTEGER NOT NULL, pending_reported INTEGER NOT NULL,
      PRIMARY KEY(day,subject)
    ) WITHOUT ROWID`);
    // The outbox contains counters and timing only. Delivery never runs on
    // the reader's request, including on the threshold crossing itself.
    sql.exec(`CREATE TABLE IF NOT EXISTS search_notices (
      id TEXT PRIMARY KEY, day INTEGER NOT NULL, threshold INTEGER NOT NULL,
      created INTEGER NOT NULL, attempts INTEGER NOT NULL, due INTEGER NOT NULL, state TEXT NOT NULL
    ) WITHOUT ROWID`);
  }

  clean(day:number) {
    this.sql.exec('DELETE FROM search_activity WHERE day < ?',day);
    // Retain test keys so a forgotten opt-in cannot send again on the next day.
    this.sql.exec("DELETE FROM search_notices WHERE day < ? AND id LIKE 'day-%'",day-2);
  }

  settled(day:number,account:string) {
    this.sql.exec('UPDATE search_activity SET pending=0 WHERE day=? AND subject=?',day,account);
  }

  activity(day:number,account:string,now:number) {
    const minute=Math.floor(now/60_000);
    const a=this.sql.exec('SELECT * FROM search_activity WHERE day=? AND subject=?',day,account).toArray()[0];
    const searches=a?.minute===minute ? Number(a.searches)+1 : 1;
    const pending=a && Math.floor(Number(a.minute)/10)===Math.floor(minute/10) ? Number(a.pending)+1 : 1;
    const burst=searches>=BURST && !a?.burst_reported;
    const missing=pending>=UNCONFIRMED && !a?.pending_reported;
    this.sql.exec(`INSERT OR REPLACE INTO search_activity VALUES (?,?,?,?,?,?,?)`,
      day,account,minute,searches,pending,Number(burst||!!a?.burst_reported),Number(missing||!!a?.pending_reported));
    return {burst,missing};
  }

  report(day:number,flags:{burst:boolean;missing:boolean}) {
    const fields={environment:alertScope(this.env),date:utcDate(day)};
    if (flags.burst) console.warn({event:'book_search_burst',...fields,attempts:BURST,windowMinutes:1});
    if (flags.missing) console.warn({event:'book_search_settlement_gap',...fields,attempts:UNCONFIRMED,windowMinutes:10});
  }

  // Called inside the admission transaction only for a new milestone. A
  // staging verification has a separate key and never advances the counter.
  enqueue(day:number,now:number,test=false) {
    const id=test ? mailTest(this.env) : 'day-'+utcDate(day);
    if (!id) return false;
    return this.sql.exec(`INSERT OR IGNORE INTO search_notices (id,day,threshold,created,attempts,due,state)
      VALUES (?,?,?,?,0,?,'pending') RETURNING id`,id,day,this.monitor.alertAbove,now,now).toArray().length===1;
  }

  next() {
    return this.sql.exec("SELECT due FROM search_notices WHERE state='pending' ORDER BY due LIMIT 1").toArray()[0]?.due;
  }

  async deliver() {
    // One alarm at a time per object. Snapshot the work before external I/O.
    const now=Date.now();
    const due=this.sql.exec(`SELECT id,day,threshold,created,attempts FROM search_notices
      WHERE state='pending' AND due<=? ORDER BY due LIMIT 4`,now).toArray();
    for (const row of due) {
      const notice=row as unknown as Notice;
      // Never retry past the mail service's 24-hour deduplication window.
      const outcome=Date.now()-notice.created>=23*3_600_000?'expired':await deliverNotice(this.env,notice);
      const delay=retryMs[notice.attempts];
      const retry=(outcome==='retry'||outcome==='unconfigured') && delay!==undefined;
      const state=retry?'pending':outcome==='retry'?'exhausted':outcome;
      this.sql.exec('UPDATE search_notices SET state=?, attempts=attempts+1, due=? WHERE id=?',
        state,retry?Date.now()+delay:0,notice.id);
      const event={event:'book_search_mail',environment:alertScope(this.env),date:utcDate(notice.day),
        test:notice.id.startsWith('check-'),attempt:notice.attempts+1,outcome,retry};
      if(outcome==='accepted') console.info(event);
      else console.warn(event);
    }
  }
}
