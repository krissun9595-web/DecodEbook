// Offline, aggregate counters only. No query or network client. Dates are
// complete UTC days of dispatch, [from, until), not receipt arrival dates.
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const sources=new Set(['sdk','compatible','chat','structure','index','repair','query',
  'legacy_index','legacy_query','speech','image','fal','video_start','video_poll','video_inline','book_count','quote_count','video_count']);
const states=new Set(['expected','confirmed','unconfirmed','retry']);
function requireValue(ok){ if(!ok) throw Error('Invalid aggregate coverage input'); }
function day(value){
  const d=value instanceof Date ? value.toISOString().slice(0,10) : value;
  requireValue(typeof d==='string' && /^\d{4}-\d{2}-\d{2}$/.test(d) && Number.isFinite(Date.parse(d))
    && new Date(d).toISOString().slice(0,10)===d);
  return d;
}
function count(n){
  if(typeof n==='string' && /^\d+$/.test(n)) n=Number(n);
  requireValue(Number.isSafeInteger(n) && n>=0);
  return n;
}

export function compareCoverage({from,until,complete=false,counters,daily}){
  requireValue(day(from)<day(until) && typeof complete==='boolean' && Array.isArray(counters)
    && Array.isArray(daily) && daily.length>0);
  const totals=new Map();
  function add(at,source,key,n){
    const when=day(at);
    requireValue(sources.has(source));
    if(when<from || when>=until) return;
    const id=when+'-'+source;
    const row=totals.get(id) ?? {day:when,source,expected:0,confirmed:0,unconfirmed:0,retry:0,received:0};
    row[key]=count(row[key]+count(n));
    totals.set(id,row);
  }
  for (const row of counters) {
    requireValue(states.has(row.state) && Object.keys(row).every(k=>['day','source','state','count'].includes(k)));
    add(row.day,row.source,row.state,row.count);
  }
  for (const row of daily) {
    if(row.result==='waiting' && daily.length===1) continue;
    requireValue(row.result==='observed');
    add(row.day_utc,row.coverage_source,'received',row.received);
  }
  const rows=[...totals.entries()].sort(([a],[b])=>a.localeCompare(b)).map(([,r])=>{
    const delta=complete ? r.received-r.expected : null;
    const result=!complete ? 'unverified' : delta<0?'check_missing':delta>0?'check_extra':
      r.confirmed!==r.expected || r.retry>r.expected || r.unconfirmed>0 ? 'check_ack':
      r.expected>0?'matched':'waiting';
    return {...r,delta,result};
  });
  // Equal counts cannot prove that the same individual attempts were observed.
  // Audit retries are acknowledgements of the same IDs, not new dispatches.
  const result=!complete?'unverified':rows.some(r=>r.result.startsWith('check_'))?'review':
    rows.some(r=>r.result==='matched')?'matched':'waiting';
  return {from,until,result,rows};
}

if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  try { console.log(JSON.stringify(compareCoverage(JSON.parse(readFileSync(0,'utf8'))),null,2)); }
  catch { console.error('Check the UTC window, aggregate counters and 056 daily report.'); process.exitCode=1; }
}
