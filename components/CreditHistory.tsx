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

// The friendly label a consumption row groups under (all 'text:*' + translate → "Translation", etc.).
const labelKeyFor = (action: string): string => {
  const key = action?.startsWith('text:') ? 'translate' : action;
  return ACTION_LABELS[key] || action || 'Usage';
};

interface DisplayRow { created_at: string; label: string; book?: string; delta: number; type: string; mode?: string; balance?: number; }

// Balanced vs Premium — only for functions the mode toggle actually switches. Fixed internal steps
// (book analysis, concept extraction, video prompt) and TTS always use the same model regardless of
// mode, so they'd be misleading as "Balanced"; they get a blank (—). For the mode-switched ones the
// tier is read from the served model: gemini-pro / pro-image / veo = Premium, else Balanced.
const MODE_SWITCHED = new Set(['translate', 'chat', 'quickDefinition', 'podcastScript', 'generateImage', 'redrawFigureTranslated', 'videoVeo', 'videoSeedance', 'videoSeedanceFast']);
function modeForRow(action?: string, model?: string): string {
  if (!model || model === '__partial__') return '';
  const key = action?.startsWith('text:') ? 'translate' : (action || '');
  if (!MODE_SWITCHED.has(key)) return '';
  const m = model.toLowerCase();
  if (/tts/.test(m)) return '';
  if (/gemini[-\d.]*pro|pro-image|veo/.test(m)) return 'Ultra';
  return 'Core';
}

// One "generate" fires many API calls → many rows. Collapse a single EXECUTION's rows into ONE line:
// primarily by its per-execution session id (so a re-run or a different page is its OWN immutable line,
// never merged with a previous one), and — only for legacy/session-less rows — by a tight label+book
// burst as a fallback. Tag "(Partial)" when a stop-marker belongs to the same execution. Additions pass
// through unchanged. This keeps history readable without exposing per-batch amounts.
const GROUP_GAP_MS = 5 * 60 * 1000;
function buildDisplayRows(entries: CreditHistoryEntry[]): DisplayRow[] {
  const consume = entries.filter(e => e.type === 'consume');
  const markers = entries.filter(e => e.type === 'partial-marker');
  const others = entries.filter(e => e.type !== 'consume' && e.type !== 'partial-marker');
  const rows: DisplayRow[] = [];

  // 1) Session-tagged rows → one line PER EXECUTION (exact, immutable). Label is the session prefix.
  const bySession = new Map<string, CreditHistoryEntry[]>();
  const sessionless: CreditHistoryEntry[] = [];
  for (const e of consume) {
    if (e.session) { if (!bySession.has(e.session)) bySession.set(e.session, []); bySession.get(e.session)!.push(e); }
    else sessionless.push(e);
  }
  for (const [sid, es] of bySession) {
    const label = sid.split('#')[0] || labelKeyFor(es[0].reason);
    const credits = es.reduce((s, e) => s + -e.delta, 0);
    const latest = es.reduce((t, e) => (e.created_at > t ? e.created_at : t), es[0].created_at);
    const partial = markers.some(m => m.session === sid);
    rows.push({ created_at: latest, label: label + (partial ? ' (Partial)' : ''), book: es[0].book, delta: -credits, type: 'consume', mode: modeForRow(es[0].reason, (es.find(e => e.model) || es[0]).model) });
  }

  // 2) Legacy / single-call rows (no session) → burst-group by label+book as a fallback.
  const asc = [...sessionless].sort((a, b) => (a.created_at < b.created_at ? -1 : 1));
  interface G { label: string; book?: string; startMs: number; endMs: number; endIso: string; credits: number; model?: string; action?: string; }
  const groups: G[] = [];
  const lastIdx = new Map<string, number>();
  for (const e of asc) {
    const label = labelKeyFor(e.reason);
    const k = `${label}|${e.book || ''}`;
    const ms = new Date(e.created_at).getTime();
    const gi = lastIdx.get(k);
    if (gi != null && ms - groups[gi].endMs <= GROUP_GAP_MS) {
      groups[gi].endMs = ms; groups[gi].endIso = e.created_at; groups[gi].credits += -e.delta;
    } else {
      groups.push({ label, book: e.book, startMs: ms, endMs: ms, endIso: e.created_at, credits: -e.delta, model: e.model, action: e.reason });
      lastIdx.set(k, groups.length - 1);
    }
  }
  for (const g of groups) {
    const partial = markers.some(m => {
      if (m.session || labelKeyFor(m.reason) !== g.label || (m.book || '') !== (g.book || '')) return false;
      const t = new Date(m.created_at).getTime();
      return t >= g.startMs - GROUP_GAP_MS && t <= g.endMs + GROUP_GAP_MS;
    });
    rows.push({ created_at: g.endIso, label: g.label + (partial ? ' (Partial)' : ''), book: g.book, delta: -g.credits, type: 'consume', mode: modeForRow(g.action, g.model) });
  }

  // 3) additions (packs / bonus / renewal) pass through unchanged.
  for (const o of others) rows.push({ created_at: o.created_at, label: labelFor(o), book: o.book, delta: o.delta, type: o.type });
  return rows.sort((a, b) => (a.created_at < b.created_at ? 1 : -1));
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
          // Adjustment = the REAL change in available monthly at the switch, accounting for usage already
          // spent this period. For a plain upgrade (no overflow) this equals newN−oldN; after an overflow
          // (used > oldN, which drew packs that aren't refunded) it's smaller — so the ledger stays exact.
          const usedSoFar = consIn(pStart, e.t);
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

// Credits cell: +N (added, cyan), −N (spent/refunded, zinc), or — for a delta-0 note (cancel/downgrade).
const deltaText = (d: number): string => (d === 0 ? '—' : d > 0 ? `+${d}` : String(d));
const deltaCls = (d: number): string => (d > 0 ? 'text-neon-cyan' : d === 0 ? 'text-zinc-600' : 'text-zinc-500');
// Bonus GRANTS use the theme amber (same as the inbox 'bonus' color); everything else keeps deltaCls.
const creditCls = (type: string, d: number): string => ((type === 'bonus' || type === 'earn') && d > 0 ? 'text-neon-amber' : deltaCls(d));

// `account` carries the authoritative balance (from get_user_credits) so the running-balance column can
// be ANCHORED to the real available total: the most-recent row's balance === current available, and older
// rows are reconstructed by walking back through the deltas. This guarantees "shown balance = real balance".
export function CreditHistory({ userId, account }: { userId?: string; account?: { tier: string; periodStart: string; monthly: number; used: number; pack: number; bonus: number } }) {
  const [rows, setRows] = useState<CreditHistoryEntry[]>([]);
  const [loading, setLoading] = useState(false);
  const [monthOffset, setMonthOffset] = useState(0); // 0 = current, -1 = last month …

  useEffect(() => {
    if (!userId) return;
    setLoading(true);
    fetchCreditHistory(userId, 500).then(setRows).catch(() => setRows([])).finally(() => setLoading(false));
  }, [userId]);

  if (!userId) return null;

  // Derive monthly grant / renewal / expiry / switch rows across every paid stretch (increment ③).
  const monthlyRows = deriveMonthlyRows(rows.filter(r => r.type === 'subscription'), rows.filter(r => r.type === 'consume'));
  // Fallback: ensure the CURRENT open period has a grant even if its Welcome note is beyond the fetch window.
  if (account && account.tier !== 'free' && account.monthly > 0 && account.periodStart
      && !monthlyRows.some(r => r.delta > 0 && Math.abs(new Date(r.created_at).getTime() - new Date(account.periodStart).getTime()) < 60000)) {
    monthlyRows.push({ delta: account.monthly, type: 'monthly',
      reason: `Monthly credits · ${account.tier === 'pro' ? 'Pro' : 'Plus'}`, created_at: account.periodStart });
  }
  const all: CreditHistoryEntry[] = [...rows, ...monthlyRows];

  // Authoritative current balance = computed monthly remaining + packs + bonus (same math as get_user_credits).
  const currentAvailable = account
    ? Math.max(0, (account.monthly || 0) - (account.used || 0)) + (account.pack || 0) + (account.bonus || 0)
    : 0;

  const now = new Date();
  const selKey = monthKey(now) + monthOffset;
  const monthLabel = new Date(now.getFullYear(), now.getMonth() + monthOffset, 1)
    .toLocaleDateString('en-US', { month: 'short', year: 'numeric' });

  // Build ALL rows (every month), assign a running balance anchored to the real current available, THEN
  // filter to the selected month — so each row's Balance is its true post-transaction balance.
  let allRows = buildDisplayRows(all);            // newest-first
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
    if (r.type === 'renewal') short = /expired/i.test(r.label) ? 'Expiry' : /switched|ended|reverted/i.test(r.label) ? 'Plan' : 'Renewal';
    r.book = r.label;
    r.label = short;
  }
  let running = currentAvailable;
  for (const r of allRows) { r.balance = running; running -= r.delta; }
  const shown = allRows.filter(e => monthKey(new Date(e.created_at)) === selKey);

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
                <span className={`${cell} text-zinc-600`}>{fmtTimestamp(e.created_at)}</span>
                <span className={`${cell} text-zinc-600`}>{e.label}</span>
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
                  <span className={`truncate min-w-0 ${e.type === 'renewal' ? 'text-zinc-500' : 'text-zinc-300'}`}>{e.label}</span>
                  <span className={`shrink-0 ${creditCls(e.type, e.delta)}`}>{deltaText(e.delta)}</span>
                </div>
                <div className="flex items-center gap-2 min-w-0 mt-0.5 text-[8px] text-zinc-600">
                  <span className="shrink-0">{fmtTimestamp(e.created_at)}</span>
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
