import { Fragment, useEffect, useState } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { fetchCreditHistory, CreditHistoryEntry } from '../services/supabase';

const ACTION_LABELS: Record<string, string> = {
  translate: 'Translation',
  translateFigureText: 'Figure translation',
  chat: 'Chat',
  quickDefinition: 'Definition',
  analyzeBookStructure: 'Book analysis',
  extractChapterText: 'Content extraction',
  extractConcepts: 'Concept extraction',
  podcastScript: 'Podcast script',
  podcastAudio: 'Audio generation',
  tts: 'Audio generation',
  generateImage: 'Image generation',
  redrawFigureTranslated: 'Figure redraw',
  videoPrompt: 'Video prompt',
  videoVeo: 'Video generation',
  videoUltra: 'Video generation',
  videoSeedance: 'Video generation',
  videoSeedanceFast: 'Video generation',
};

function labelFor(e: CreditHistoryEntry): string {
  if (e.type === 'consume') {
    const key = e.reason?.startsWith('text:') ? 'translate' : e.reason;
    return ACTION_LABELS[key] || e.reason || 'Usage';
  }
  if (e.type === 'purchase') return e.reason || 'Credit pack';
  if (e.type === 'bonus' || e.type === 'earn') return e.reason || 'Bonus credits';
  if (e.type === 'renewal') return e.reason || 'Monthly renewal';
  if (e.type === 'refund') return e.reason || 'Refund';
  if (e.type === 'subscription') return e.reason || 'Subscription update';
  return e.reason || e.type;
}

interface DisplayRow { group?: string; usageRowId?: string; parts?: DisplayRow[]; id?: string; created_at: string; periodStart?: string; label: string; book?: string; delta: number; type: string; mode?: string; balance?: number; }

// PostgREST returns decimal bigint IDs as strings. Keep the precision even past 2^53.
function compareIds(a = '', b = '') {
  return a.length - b.length || (a < b ? -1 : a > b ? 1 : 0);
}

// A Stripe test clock advances the billing period, not the database clock.
// The trigger writes expiry -> monthly grant -> plan receipt, but only the grant
// is dated at the period start. Pair it with the confirmed posting in this
// user's ledger, after grant deduplication. Never rewrite the source timestamps.
function monthlyPostingTimes(entries: CreditHistoryEntry[]) {
  const posted = new Map<CreditHistoryEntry, string>();
  const ledger = entries.filter(e => e.id && /^\d+$/.test(e.id)).sort((a, b) => compareIds(a.id, b.id));
  for (const [i, grant] of ledger.entries()) {
    if (grant.type !== 'monthly' || grant.delta <= 0) continue;
    const tier = /^Monthly credits · (Plus|Pro)$/.exec(grant.reason)?.[1];
    if (!tier) continue;
    const next = ledger[i + 1], prev = ledger[i - 1];
    const start = Date.parse(grant.created_at);
    if (next?.type === 'subscription' && next.delta === 0 &&
        /^(?:Switched to|Welcome to) (Plus|Pro)\b/.exec(next.reason)?.[1] === tier &&
        Date.parse(next.created_at) < start) {
      posted.set(grant, next.created_at);
    } else if (start > Date.now() && prev?.type === 'monthly' && prev.delta < 0 &&
        prev.reason === `Unused ${tier} credits reset` && Date.parse(prev.created_at) < start) {
      // A same-plan renewal has no plan-change receipt.
      posted.set(grant, prev.created_at);
    }
  }
  return posted;
}

// Fixed steps have no mode. In particular, a definition uses a different
// pair of models from a chapter translation. Do not guess from an unknown id.
function modeForRow(action = '', model = ''): string {
  const key = action.startsWith('text:') ? 'translate' : action;
  const m = model.toLowerCase();
  if (key === 'quickDefinition') {
    if (m.startsWith('gemini-2.5-flash-lite')) return 'Core';
    if (m.startsWith('gemini-3.6-flash')) return 'Ultra';
    return '';
  }
  if (key === 'videoUltra') return 'Ultra';
  if (!['translate','chat','podcastScript','generateImage','videoVeo','videoSeedance','videoSeedanceFast'].includes(key)) return '';
  if (/^(?:gemini-[\d.]+-pro|veo-)/.test(m)) return 'Ultra';
  if (/^(?:gemini-[\d.]+-flash|deepseek-flash|dreamina-|fal-ai\/nano-banana-2)/.test(m)) return 'Core';
  return '';
}

// Date.parse truncates postgres microseconds. Preserve the last three digits
// and use the original bigint for ties within the same source.
function postingOrder(a: DisplayRow, b: DisplayRow) {
  const micros = (s: string) => Number(((/\.(\d+)/.exec(s)?.[1] || '') + '000000').slice(3,6));
  return Date.parse(b.created_at) - Date.parse(a.created_at) ||
    micros(b.created_at) - micros(a.created_at) ||
    compareIds(b.id, a.id) || compareIds(b.usageRowId, a.usageRowId);
}

function buildDisplayRows(entries: CreditHistoryEntry[], balance?: number): DisplayRow[] {
  const other = entries.filter(e => e.type !== 'consume' && e.type !== 'partial-marker');
  const posted = monthlyPostingTimes(other);
  const markers = new Set<string>();
  const raw: DisplayRow[] = [];
  for (const e of entries) {
    if (e.type !== 'consume' && e.type !== 'partial-marker') {
      const time = posted.get(e);
      raw.push({ id: e.id, created_at: time ?? e.created_at, periodStart: time ? e.created_at : undefined,
        label: labelFor(e), book: e.book, delta: e.delta, type: e.type });
      continue;
    }
    // Never concatenate a user-provided session label into a visible action.
    // Group only an explicit execution, its billable item and the same book.
    const action = e.reason?.startsWith('text:') ? 'translate' : e.reason;
    const label = action === 'analyzeBookStructure' && e.session?.startsWith('Book#')
      ? 'Book' : ACTION_LABELS[action] || 'Usage';
    const group = e.session ? JSON.stringify([e.session, label, e.book || '']) : undefined;
    if (e.type === 'partial-marker') {
      if (group) markers.add(group);
      continue;
    }
    raw.push({ group, usageRowId: e.usageRowId, label, book: e.book, type: e.type,
      delta: e.delta, mode: modeForRow(action, e.model), created_at: e.created_at });
  }

  // Compute the posted balance *before* folding a sequence into one line.
  // Other activity can settle in the middle of a translation or audio session.
  const rows: DisplayRow[] = [];
  const groups = new Map<string, DisplayRow>();
  for (const item of raw.sort(postingOrder)) {
    if (balance != null) {
      item.balance = balance;
      balance -= item.delta;
    }
    if (!item.group) { rows.push(item); continue; }
    const group = groups.get(item.group);
    if (group) {
      group.delta += item.delta;
      group.parts!.push(item);
      if (group.mode !== item.mode) group.mode = 'Mixed';
    } else {
      const first = { ...item, parts: [item], label: item.label + (markers.has(item.group) ? ' (Partial)' : '') };
      rows.push(first);
      groups.set(item.group, first);
    }
  }
  return rows;
}

// YYYY-MM-DD HH:MM:SS
export function fmtTimestamp(ts: string | number): string {
  const d = new Date(ts);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}/${p(d.getMonth() + 1)}/${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

const monthKey = (d: Date) => d.getFullYear() * 12 + d.getMonth();

// Monthly allowance per tier for the derivation (free's 500 is one-time → carried to bonus on upgrade,
// not a monthly). NOTE: uses CURRENT amounts; pre-pricing-v2 "pro" periods (old 1,000) may be off — a
// display-only nicety, the current/top balance is anchored to truth regardless.
const MONTHLY_N = (tier: string): number => (tier === 'pro' ? 5000 : tier === 'plus' ? 1000 : 0);
const tierLabel = (t: string) => (t === 'pro' ? 'Pro' : 'Plus');
const addMonths = (ms: number, n: number): number => { const d = new Date(ms); d.setMonth(d.getMonth() + n); return d.getTime(); };

// Increment ③: derive the monthly grant / renewal / expiry / switch-adjustment rows across every PAID
// stretch, from the subscription-note timeline + raw consumption. The billing anchor resets at each
// free→paid "Welcome" (new subscription) but NOT at a mid-stretch Plus↔Pro switch. Each closed period
// expires its unused monthly; the current OPEN period gets a grant but no expiry yet.
function deriveMonthlyRows(notes: CreditHistoryEntry[], consumption: CreditHistoryEntry[]): CreditHistoryEntry[] {
  const out: CreditHistoryEntry[] = [];
  const events = notes.map(n => {
    const r = (n.reason || '').toLowerCase();
    const m = /(?:welcome to|switched to)\s+(plus|pro)/.exec(r);
    const tier = m ? m[1] : (/ended|reverted to free/.test(r) ? 'free' : null);
    return tier ? { t: new Date(n.created_at).getTime(), tier } : null;
  }).filter(Boolean).sort((a, b) => a!.t - b!.t) as { t: number; tier: string }[];
  if (!events.length) return out;

  const tierAt = (t: number) => { let cur = 'free'; for (const e of events) { if (e.t <= t) cur = e.tier; else break; } return cur; };
  const consIn = (a: number, b: number) => consumption.reduce((s, c) => {
    const t = new Date(c.created_at).getTime(); return (t >= a && t < b) ? s + (-c.delta) : s;
  }, 0);
  const nowMs = Date.now();

  let i = 0;
  while (i < events.length) {
    if (events[i].tier === 'free') { i++; continue; }
    const stretchStart = events[i].t;
    let j = i + 1;
    while (j < events.length && events[j].tier !== 'free') j++;
    const stretchEnded = j < events.length;
    const stretchEnd = stretchEnded ? events[j].t : nowMs;

    let pStart = stretchStart, first = true;
    while (pStart < stretchEnd) {
      const pEnd = Math.min(addMonths(pStart, 1), stretchEnd);
      const startTier = tierAt(pStart);
      out.push({ delta: MONTHLY_N(startTier), type: 'monthly',
        reason: `${first ? 'Monthly credits' : 'Monthly Renewal'} · ${tierLabel(startTier)}`,
        created_at: new Date(pStart).toISOString() });
      // mid-period switch adjustments (±Δ) so the running balance tracks the allowance jump
      let segTier = startTier;
      for (const e of events) {
        if (e.t > pStart && e.t < pEnd && e.tier !== 'free' && e.tier !== segTier) {
          // Only the original allowance can carry into a larger allowance.
          // An overage was already paid for from bonus or pack credits.
          const usedSoFar = Math.min(MONTHLY_N(segTier), consIn(pStart, e.t));
          const d = Math.max(0, MONTHLY_N(e.tier) - usedSoFar) - Math.max(0, MONTHLY_N(segTier) - usedSoFar);
          if (d !== 0) out.push({ delta: d, type: 'monthly',
            reason: `Plan credit adjustment · ${tierLabel(e.tier)}`, created_at: new Date(e.t).toISOString() });
          segTier = e.tier;
        }
      }
      // expire the unused allowance at every boundary EXCEPT the end of an ongoing stretch's open period
      const expire = pEnd < stretchEnd || stretchEnded;
      if (expire) {
        const unused = Math.max(0, MONTHLY_N(segTier) - consIn(pStart, pEnd));
        if (unused > 0) out.push({ delta: -unused, type: 'monthly',
          reason: `Unused ${tierLabel(segTier)} credits reset`, created_at: new Date(pEnd).toISOString() });
      }
      pStart = pEnd; first = false;
    }
    i = j;
  }
  return out;
}

// Actual ledger deltas take precedence. Only estimate dates before the first
// recorded monthly event for older histories. Never synthesize a second grant
// when the paid period and its receipt arrive in different seconds.
export function withMonthlyHistory(rows: CreditHistoryEntry[], account?: { tier: string; periodStart: string; monthly: number }) {
  const actual = rows.filter(r => r.type === 'monthly');
  const cutoff = Math.min(...actual.map(r => Date.parse(r.created_at)));
  const legacy = deriveMonthlyRows(
    rows.filter(r => r.type === 'subscription' && Date.parse(r.created_at) < cutoff),
    rows.filter(r => r.type === 'consume' && Date.parse(r.created_at) < cutoff)
  ).filter(r => Date.parse(r.created_at) < cutoff && !actual.some(a =>
    Math.sign(r.delta) === Math.sign(a.delta) && Math.abs(Date.parse(a.created_at) - Date.parse(r.created_at)) < 60000));
  const started = Date.parse(account?.periodStart || '');
  if (account && account.tier !== 'free' && account.monthly > 0 && Number.isFinite(started)) {
    const hasGrant = [...actual, ...legacy].some(r => r.delta > 0 && !/adjustment/i.test(r.reason)
      && Math.abs(Date.parse(r.created_at) - started) < 60000);
    if (!hasGrant) {
      const firstChange = [...actual, ...legacy].filter(r => /adjustment/i.test(r.reason) && Date.parse(r.created_at) >= started)
        .sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at))[0];
      const tier = firstChange ? (firstChange.delta > 0 ? 'plus' : 'pro') : account.tier;
      legacy.push({ delta: MONTHLY_N(tier), type: 'monthly', reason: 'Monthly credits · ' + tierLabel(tier), created_at: account.periodStart });
    }
  }
  return [...rows, ...legacy];
}

// Credits cell: +N (added, cyan), −N (spent/refunded, zinc), or — for a delta-0 note (cancel/downgrade).
const deltaText = (d: number): string => (d === 0 ? '—' : d > 0 ? `+${d}` : String(d));
const deltaCls = (d: number): string => (d > 0 ? 'text-neon-cyan' : d === 0 ? 'text-zinc-600' : 'text-zinc-500');
// Bonus GRANTS use the theme amber (same as the inbox 'bonus' color); everything else keeps deltaCls.
const creditCls = (type: string, d: number): string => ((type === 'bonus' || type === 'earn') && d > 0 ? 'text-neon-amber' : deltaCls(d));

interface HistoryAccount { tier: string; periodStart: string; monthly: number; used: number; pack: number; bonus: number }

// Compute balances across month boundaries before filtering the selected month.
export function creditHistoryRows(rows: CreditHistoryEntry[], account?: HistoryAccount): DisplayRow[] {
  const all = withMonthlyHistory(rows, account);

  // Authoritative current balance = computed monthly remaining + packs + bonus (same math as get_user_credits).
  const currentAvailable = account
    ? Math.max(0, (account.monthly || 0) - (account.used || 0)) + (account.pack || 0) + (account.bonus || 0)
    : 0;

  let allRows = buildDisplayRows(all, account ? currentAvailable : undefined);            // newest-first
  // Relabel subscription notes by tier TIMELINE (old+new rows): paid→paid change = "Switched to X";
  // first-paid / post-Free = "Welcome to X". A SAME-tier duplicate note (messy re-subscribe in testing)
  // is a no-op and is dropped. "— your plan is active" suffixes are trimmed.
  {
    let curTier = 'free';
    const kept: DisplayRow[] = [];
    for (const r of [...allRows].reverse()) {       // oldest-first
      if (r.type === 'subscription') {
        const m = /(?:welcome to|switched to)\s+(plus|pro)/i.exec(r.label);
        if (m) {
          const to = m[1].toLowerCase() === 'pro' ? 'Pro' : 'Plus';
          const toTier = to.toLowerCase();
          if (curTier !== 'free' && curTier === toTier) continue;   // no-op duplicate → drop
          r.label = curTier !== 'free' ? `Switched to ${to}` : `Welcome to ${to}`;
          curTier = toTier;
        } else if (/ended|reverted to free/i.test(r.label)) {
          r.label = 'Subscription ended — reverted to Free';
          curTier = 'free';
        }
      }
      kept.push(r);
    }
    allRows = kept.reverse();                        // back to newest-first
  }
  // Non-consumption rows (renewal/expiry/plan/bonus/pack) carry their long description in SOURCE,
  // so Action stays a short category and the single wide column is Source (book titles + descriptions).
  for (const r of allRows) {
    if (r.type === 'consume' || r.book) continue;
    let short = ({ purchase: 'Credit pack', bonus: 'Bonus', earn: 'Bonus', refund: 'Refund', subscription: 'Plan' } as Record<string, string>)[r.type] || 'Account';
    if (r.type === 'renewal' || r.type === 'monthly')
      short = /expired|reset/i.test(r.label) ? 'Expiry' : /adjustment|switched|ended|reverted/i.test(r.label) ? 'Plan' : 'Renewal';
    r.book = r.label;
    r.label = short;
  }
  return allRows;
}

export function CreditHistory({ userId, account }: { userId?: string; account?: HistoryAccount }) {
  const [history, setHistory] = useState<{ owner: string; rows: CreditHistoryEntry[] } | null>(null);
  const [loading, setLoading] = useState(false);
  const [monthOffset, setMonthOffset] = useState(0);
  const [open, setOpen] = useState<string>();
  const [failed, setFailed] = useState(false);
  const [refresh, setRefresh] = useState(0);

  useEffect(() => { setMonthOffset(0); setOpen(undefined); }, [userId]);
  useEffect(() => {
    if (!userId) return;
    const controller = new AbortController();
    const {signal} = controller;
    setLoading(true);
    setFailed(false);
    fetchCreditHistory(userId, 500, signal).then(rows => {
      if (!signal.aborted) setHistory({ owner: userId, rows });
    }).catch(() => { if (!signal.aborted) setFailed(true); })
      .finally(() => { if (!signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [userId, account?.tier, account?.periodStart, account?.used, account?.bonus, account?.pack, refresh]);

  if (!userId) return null;
  const rows = history?.owner === userId ? history.rows : [];
  const allRows = creditHistoryRows(rows, account);

  // A paid renewal with neither unused credits nor a plan change has no posting
  // marker. Keep its actual period date accessible instead of guessing a time.
  const current = monthKey(new Date());
  const latest = allRows.reduce((month, row) => row.type === 'monthly' && row.id && row.delta > 0
    ? Math.max(month, monthKey(new Date(row.created_at))) : month, current);
  const selKey = latest + monthOffset;
  const monthLabel = new Date(Math.floor(selKey / 12), selKey % 12, 1)
    .toLocaleDateString('en-US', { month: 'short', year: 'numeric' });
  const shown = allRows.filter(e => monthKey(new Date(e.created_at)) === selKey)
    .flatMap(e => e.group && open === e.group && e.parts ? [e, ...e.parts] : [e]);
  const actionCell = (e: DisplayRow) => {
    if (e.group && !e.parts) return <span className="pl-2 text-zinc-500">↳ Batch</span>;
    if (!e.parts || e.parts.length < 2) return e.label;
    const expanded = open === e.group;
    return <button type="button" className="!min-h-0 text-left hover:text-neon-cyan" aria-expanded={expanded}
      aria-label={`${e.label} · ${e.parts.length} batches`} onClick={() => setOpen(expanded ? undefined : e.group)}>
      {e.label} <span aria-hidden="true">{expanded ? '−' : '+'}</span>
    </button>;
  };

  const timeHint = (row: DisplayRow) => row.periodStart ? 'Billing period starts ' + fmtTimestamp(row.periodStart) : undefined;
  const btn = 'p-1 !min-h-0 aspect-square flex items-center justify-center text-zinc-500 hover:text-neon-cyan transition active:scale-90 disabled:opacity-30 disabled:pointer-events-none';
  // Desktop columns = ONE grid over header+rows: the five data columns auto-size to the widest cell
  // in the whole table (max-content), Source takes every remaining pixel (minmax(0,1fr)).
  // bg matches .content-panel (void-2) — void-1 read as a darker chip on the panel; text
  // matches the InfoSection body (zinc-400); header cells centre on both axes.
  const hd = 'sticky top-0 z-10 bg-void-2 text-[8px] text-zinc-400 uppercase tracking-widest py-1 border-b border-zinc-900 flex items-center justify-center text-center';
  const cell = 'py-[3px] border-b border-zinc-900/60 whitespace-nowrap';

  return (
    <div className="flex flex-col min-h-0 flex-1 max-h-[300px]">
      {/* header line with month navigation */}
      <div className="flex items-center justify-between mb-1">
        <p data-gap="ch-title" className="text-[10px] text-zinc-600 font-mono">Credit History · <span className="text-zinc-500">{monthLabel}</span></p>
        <div className="flex items-center gap-1">
          <button onClick={() => setMonthOffset(o => o - 1)} aria-label="Previous month" className={btn}><ChevronLeft size={12} /></button>
          <button onClick={() => setMonthOffset(o => Math.min(0, o + 1))} disabled={monthOffset >= 0} aria-label="Next month" className={btn}><ChevronRight size={12} /></button>
        </div>
      </div>

      {loading ? (
        <p className="text-[9px] text-zinc-600 font-mono py-2">Loading…</p>
      ) : failed ? (
        <p role="alert" className="text-[10px] text-zinc-400 font-mono py-2">
          Couldn’t load credit history. <button className="text-neon-cyan" onClick={() => setRefresh(x => x + 1)}>Retry</button>
        </p>
      ) : shown.length === 0 ? (
        <p className="text-[9px] text-zinc-600 font-mono py-2">No activity this month.</p>
      ) : (
        <>
          {/* desktop: one grid over header + all rows — shared tracks keep every row aligned while
              the five data columns shrink-to-fit and Source absorbs the remainder */}
          <div data-gap="ch-hd" className="hidden flex-1 min-h-0 overflow-y-auto custom-scrollbar pr-2 sm:grid content-start grid-cols-[max-content_max-content_max-content_minmax(0,1fr)_max-content_max-content] gap-x-3 text-[9px] font-mono">
            <span className={hd}>Time</span>
            <span className={hd}>Action</span>
            <span className={hd}>Mode</span>
            <span className={hd}>Source</span>
            <span className={hd}>Credits</span>
            <span className={hd}>Balance</span>
            {shown.map((e, i) => (
              <Fragment key={i}>
                <span className={`${cell} text-zinc-600`} title={timeHint(e)}>{fmtTimestamp(e.created_at)}</span>
                <span className={`${cell} text-zinc-600`}>{actionCell(e)}</span>
                <span className={`${cell} text-zinc-600`}>{e.mode || '—'}</span>
                <span className={`${cell} !whitespace-nowrap min-w-0 truncate text-zinc-600`}>{e.book || '—'}</span>
                <span className={`${cell} ${creditCls(e.type, e.delta)}`}>{deltaText(e.delta)}</span>
                <span className={`${cell} text-zinc-400`}>{e.balance != null ? Math.round(e.balance).toLocaleString() : ''}</span>
              </Fragment>
            ))}
          </div>
          {/* mobile: stacked 2-line cards */}
          <div className="sm:hidden flex-1 min-h-0 overflow-y-auto custom-scrollbar divide-y divide-zinc-900/60 pr-2 text-[9px] font-mono">
            {shown.map((e, i) => (
              <div key={i} className="py-1">
                <div className="flex items-center justify-between gap-2 min-w-0">
                  <span className={`truncate min-w-0 ${e.type === 'renewal' ? 'text-zinc-500' : 'text-zinc-300'}`}>{actionCell(e)}</span>
                  <span className={`shrink-0 ${creditCls(e.type, e.delta)}`}>{deltaText(e.delta)}</span>
                </div>
                <div className="flex items-center gap-2 min-w-0 mt-0.5 text-[8px] text-zinc-600">
                  <span className="shrink-0" title={timeHint(e)}>{fmtTimestamp(e.created_at)}</span>
                  <span className="shrink-0">{e.mode || '—'}</span>
                  <span className="truncate min-w-0">{e.book || '—'}</span>
                  {e.balance != null && <span className="shrink-0 ml-auto text-zinc-500">bal {Math.round(e.balance).toLocaleString()}</span>}
                </div>
              </div>
            ))}
          </div>
        </>
      )}
    </div>
  );
}
