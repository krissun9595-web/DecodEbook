// MY_INBOX merges announcements, usage warnings and account events. Confirmed
// subscription changes use credit_ledger IDs across syncs. Plan previews are toast-only.
import { UserTier, TIER_CREDITS } from './stripe';
import { fetchCreditLedger, CreditHistoryEntry } from './supabase';
import { PLAN_CATALOG, formatUsd } from './planCatalog';

// 'billing' = Pro subscribe/cancel/end + pack purchase/refund (same amber color as 'bonus').
export type NotifType = 'update' | 'bonus' | 'usage' | 'billing';
export interface Notif { id: string; type: NotifType; title: string; preview: string; ts: number; ownerId?: string; legacyId?: string; carriedCredits?: number; bonusGranted?: number; }
export interface PlanMessage { title: string; text: string; error?: boolean; transient?: boolean; progress?: boolean; }
export interface NotifView extends Notif { read: boolean; }

// ── App updates (edit here, then deploy, to post one). Keep ids unique + stable. ──
// Each update names the SUBJECT it concerns + the detail; the title/preview are built from one
// template so every announcement reads consistently:  title "Update on {subject}" · preview
// "{subject} has been updated, {text}".
interface UpdateDef { id: string; subject: string; text: string; ts: number; }
const UPDATES: UpdateDef[] = [
  { id: 'u-2026-10-03-chat-mobile', subject: 'AI_ASSISTANT', text: 'the history "…" menu, the low-credits notice and its Upgrade button now behave properly on small screens.', ts: Date.parse('2026-10-03T16:30:00Z') },
  { id: 'u-2026-10-03-mobile-check', subject: 'Mobile layout', text: 'the full-text search box and the catalogue unread dot have been resized for small screens.', ts: Date.parse('2026-10-03T16:00:00Z') },
  { id: 'u-2026-10-03-my-inbox', subject: 'MY_INBOX', text: 'your new notification center for app updates, bonus-credit grants and usage alerts now lives in the sidebar.', ts: Date.parse('2026-10-03T00:00:00Z') },
  { id: 'u-2026-10-02-genfiles-swipe', subject: 'GEN_FILES', text: 'swipe a file row left to reveal Sync, Export, Share and Delete — the row now shows the full file title.', ts: Date.parse('2026-10-02T00:00:00Z') },
];
export const ANNOUNCEMENTS: Notif[] = UPDATES.map((u): Notif => ({
  id: u.id,
  type: 'update',
  title: `Update on ${u.subject}`,
  preview: `${u.subject} has been updated, ${u.text}`,
  ts: u.ts,
}));

const K_ITEMS = 'db_notif_items_v1';        // materialized derived notifs (bonus/usage)
const K_READ = 'db_notif_read_v1';          // string[] of read ids
const K_CLEARED = 'db_notif_cleared_v1';    // string[] of cleared ids
const K_BONUS = 'db_notif_bonus_seen_v1';   // last-seen bonus balance (number as string)
const K_USAGE = 'db_notif_usage_period_v1'; // period_start already warned at 90%
const K_TOASTED = 'db_notif_toasted_v1';    // announcement ids already popped as a toast
const K_LEDGER = 'db_notif_ledger_cursor_v1'; // suffix is the account id
const warningKey = (uid: string) => 'db_notif_warnings_v2_' + uid;
const seenKey = (uid: string, kind: string) => kind + '_' + uid;
// Product updates have the same ID for every reader. Only the authenticated
// account's creation time and its own flags can determine which ones to show.
const isAnnouncement = (id: string) => ANNOUNCEMENTS.some(a => a.id === id);
function updatesFor(userId?: string, registeredAt?: string) {
  const start = registeredAt && Date.parse(registeredAt);
  return userId && typeof start === 'number' && Number.isFinite(start)
    ? ANNOUNCEMENTS.filter(a => a.ts >= start) : [];
}
const ledgerOwned = (n: Notif, uid: string) => n.id.startsWith('acct-' + uid + '-') && (!n.ownerId || n.ownerId === uid);
const legacyLedgerId = (id: string) => /^acct-\d{4}-\d{2}-\d{2}T/.test(id);
const isWarning = (n: Notif, uid: string) => n.id.startsWith('usage90-' + uid + '-') && n.ownerId === uid;

function arrayAt<T>(key: string): T[] {
  try {
    const value = JSON.parse(localStorage.getItem(key) || '[]');
    return Array.isArray(value) ? value : [];
  } catch { return []; }
}
const arr = (key: string): string[] => arrayAt<string>(key).filter(id => typeof id === 'string');
const setArr = (key: string, v: string[]) => localStorage.setItem(key, JSON.stringify(v));
const validNotif = (n: Notif) => typeof n?.id === 'string' && typeof n.title === 'string' &&
  typeof n.preview === 'string' && Number.isFinite(n.ts);
const items = (key = K_ITEMS): Notif[] => arrayAt<Notif>(key).filter(validNotif);
const setItems = (v: Notif[], key = K_ITEMS) => localStorage.setItem(key, JSON.stringify(v));
const planKey = (userId: string) => `db_notif_plan_v1_${userId}`;
const ledgerKey = (userId: string) => `db_notif_ledger_v1_${userId}`;
// Only local, non-account notices are shared on a device. A v1 account cache
// cannot prove ownership. Use it only to migrate a verified ledger row's flags.
const generalItems = () => items().filter(n => n.type === 'update' && !n.ownerId && !isAnnouncement(n.id) && !n.id.startsWith('acct-') && !n.id.startsWith('plan:'));
const scopedWarnings = (userId: string) => items(warningKey(userId)).filter(n => isWarning(n, userId));
const closedStarterBalance = (tier: UserTier) =>
  tier.tier === 'free' && tier.credits_used >= TIER_CREDITS.free;
const isStarterTransfer = (row: CreditHistoryEntry) =>
  row.type === 'bonus' && row.reason === 'Free credits carried over' && row.delta > 0;

// Presentation only. On returning to Free show the unspent portion of the
// original grant in the same meter as on signup. A later referral must never
// refill that meter. Cleared receipts still count. Billing uses the raw wallet.
export function creditMeter(userId: string, tier: UserTier): { used: number | null; bonus: number } {
  const used = tier.credits_used;
  const bonus = tier.bonus_credits;
  if (!closedStarterBalance(tier) || !bonus) return { used, bonus };
  const grants = items(ledgerKey(userId)).filter(n => ledgerOwned(n, userId) && n.type === 'bonus');
  // Before the first complete sync the raw 500/500 can be a transfer. Show
  // only the known balance instead of flashing a spent meter on a new device.
  const unsplit = { used: null, bonus };
  if (!grants.length || grants.some(n => n.carriedCredits == null && n.bonusGranted == null)) return unsplit;
  const transfers = grants.filter(n => n.carriedCredits != null);
  if (!transfers.length) return { used, bonus };
  const carried = transfers[0]?.carriedCredits ?? 0;
  if (transfers.length !== 1 || !Number.isSafeInteger(carried) || carried <= 0 || carried > TIER_CREDITS.free)
    return unsplit;

  // The wallet pools starter, referral and other grants. Match Free's usage
  // order by counting spending against the starter grant first. Leave grants
  // with incomplete legacy metadata separate until the ledger syncs.
  let other = 0;
  for (const grant of grants) {
    if (grant === transfers[0]) continue;
    const amount = grant.bonusGranted ?? 0;
    if (!Number.isSafeInteger(amount) || amount <= 0) return unsplit;
    other += amount;
  }
  if (bonus > carried + other) return unsplit;
  const remaining = Math.max(0, bonus - other);
  return { used: used - remaining, bonus: bonus - remaining };
}

// Old clients saved a 100% usage alert after the starter balance was transferred.
// Hide only that derived alert. Keep earlier real warnings, receipts and read/clear flags.
function visibleWarnings(userId: string, account: Notif[]) {
  const warnings = scopedWarnings(userId);
  const transfer = account.find(n => n.type === 'bonus' &&
    (n.carriedCredits || n.title === 'Free credits carried over'));
  if (!transfer) return warnings;
  return warnings.filter(n => !(n.type === 'usage' && n.ts >= transfer.ts &&
    n.title === 'Free credits almost used up' && n.preview.startsWith("You've used 100% of your free credits.")));
}

// Local plan messages in v1 contained previews, polling updates and a second
// copy of the receipt. They are not evidence of a completed financial operation.
// Keep legacy errors for their owner. No time window or title comparison merges receipts.
const priorPlanIssues = (userId: string) => items(planKey(userId)).filter(n =>
  n.type === 'usage' && n.id.startsWith(`plan:${userId}:`) && (!n.ownerId || n.ownerId === userId));

// The Worker writes a date-only UTC value to these zero-delta notes. Preserve that
// calendar date when rendering both newly synced and previously cached receipts.
function subscriptionReceipt(n: Notif): Notif {
  if (n.type !== 'billing' || !n.id.startsWith('acct-')) return n;
  const scheduled = /^Change to Plus scheduled — Pro stays active until (\d{4}-\d{2}-\d{2})$/.exec(n.preview);
  const cancel = /^(Plus|Pro) set to cancel — active until (\d{4}-\d{2}-\d{2})$/.exec(n.preview);
  const day = scheduled?.[1] || cancel?.[2];
  if (day) {
    const date = new Date(day).toLocaleDateString('en-US', { timeZone: 'UTC', month: 'short', day: 'numeric', year: 'numeric' });
    if (scheduled) return { ...n, title: 'Change to Plus scheduled',
      preview: `Pro stays active until ${date}. Plus then renews at ${formatUsd(PLAN_CATALOG.plus.priceCents)}/month plus applicable tax.` };
    if (cancel) return { ...n, title: 'Renewal canceled',
      preview: `${cancel[1]} ends ${date}. Your purchased credits stay in your account.` };
  }
  const undone = /^Scheduled change to Plus undone — (Plus|Pro) continues$/.exec(n.preview);
  const resumed = /^(Plus|Pro) cancellation reverted — subscription continues$/.exec(n.preview);
  const tier = undone?.[1] || resumed?.[1];
  if (tier) return { ...n, title: undone ? 'Scheduled change removed' : 'Subscription resumed',
    preview: `Your ${tier} subscription continues.` };
  return n;
}

// The once-per-period warning belongs to a user, including on a shared device.
export function syncDerivedNotifs(tier: UserTier | null, userId?: string, ledger?: CreditHistoryEntry[]): Notif[] {
  if (!tier || !userId) return [];
  const list = scopedWarnings(userId);
  const fresh: Notif[] = [];
  const now = Date.now();

  // Bonus/credit grants now come from the credit_ledger (syncAccountNotifs) so we can label
  // "Free credits carried over" vs a referral/manual grant. Here we only keep the last-seen balance
  // for the cross-device merge; we no longer synthesize the bonus notif from the raw delta.
  localStorage.setItem(seenKey(userId, K_BONUS), String(tier.bonus_credits || 0));

  // 047b retires all starter credits after a carryover, even with zero spend.
  // On cold starts wait for this account's complete ledger before warning.
  if (closedStarterBalance(tier) && (!ledger || ledger.some(row =>
    isStarterTransfer(row) || (row.type === 'subscription' && row.reason.startsWith('Subscription ended'))))) return [];

  // 90% usage: fire once per billing period (period_start as the key; resets on renewal).
  const monthly = TIER_CREDITS[tier.tier] || 100;
  if (monthly > 0 && isFinite(monthly)) {
    const pct = (tier.credits_used || 0) / monthly;
    const id = `usage90-${userId}-${tier.period_start}`;
    if (pct >= 0.9 && tier.period_start && !list.some(n => n.id === id)
        && localStorage.getItem(seenKey(userId, K_USAGE)) !== tier.period_start) {
      const label = tier.tier === 'free' ? 'Free' : 'Monthly';
      const n: Notif = { id, ownerId: userId, type: 'usage', title: label + ' credits almost used up',
        preview: `You've used ${Math.min(100, Math.round(pct * 100))}% of your ${label.toLowerCase()} credits. Check your remaining credits in My Account.`, ts: now };
      list.push(n); fresh.push(n);
      localStorage.setItem(seenKey(userId, K_USAGE), tier.period_start);
    }
  }

  if (fresh.length) setItems(list, warningKey(userId));
  return fresh;
}

// Map one credit_ledger row to a notification (or null if it isn't notification-worthy, e.g. a
// consume/renewal row). Bonus grants distinguish carryover from a referral/manual grant by reason.
function notifForLedgerRow(userId: string, h: CreditHistoryEntry): Notif | null {
  const id = h.id ? `acct-${userId}-${h.id}` : `acct-${h.created_at}`;
  const ts = Date.parse(h.created_at) || Date.now();
  const n = Math.abs(h.delta);
  const r = (h.reason || '').toLowerCase();
  if ((h.type === 'bonus' || h.type === 'earn') && h.delta > 0) {
    if (r.includes('carried over') || r.includes('carry'))
      return { id, type: 'bonus', title: 'Free credits carried over', carriedCredits: isStarterTransfer(h) ? n : undefined,
        preview: `${n} of your free credits were carried over as permanent bonus credits when you upgraded — they're used after your monthly credits and never expire.`, ts };
    return { id, type: 'bonus', title: 'Bonus credits added', bonusGranted: n,
      preview: `${n} bonus credits were added to your account (e.g. a referral reward) — they're used after your monthly credits and never expire.`, ts };
  }
  if (h.type === 'purchase' && h.delta > 0)
    return { id, type: 'billing', title: 'Credit pack added', preview: `${n} pack credits were added to your account — they never expire.`, ts };
  if (h.type === 'refund')
    return { id, type: 'billing', title: 'Pack refunded', preview: `${n} pack credits were refunded.`, ts };
  if (h.type === 'subscription') {
    // Tier label is derived from the note body (worker writes "Welcome to Plus/Pro",
    // "Plus/Pro set to cancel", etc.) so Plus never shows as Pro.
    const switchedTo = r.match(/switched to (plus|pro)\b/)?.[1];
    const tierName = (switchedTo ? switchedTo === 'pro' : /\bpro\b/.test(r)) ? 'Pro' : 'Plus';
    // Manage_Plan notes (worker): "Change to Plus scheduled — …", "Scheduled change to Plus undone —
    // Pro continues", "Pro upgrade could not be applied — payment refunded, plan unchanged".
    const title = /could not be applied/.test(r) ? 'Upgrade refunded'
      : /undone/.test(r) ? 'Scheduled change removed'
      : /scheduled/.test(r) ? 'Plan change scheduled'
      : /cancellation reverted|continues/.test(r) ? 'Subscription resumed'
      : /ended|reverted to free/.test(r) ? 'Subscription ended'
      : /set to cancel/.test(r) ? `${tierName} set to cancel`
      : /switched to/.test(r) ? `Switched to ${tierName}`
      : `Welcome to ${tierName}`;
    return subscriptionReceipt({ id, type: 'billing', title, preview: h.reason || 'Your subscription was updated.', ts });
  }
  return null;
}

// A v1 inbox kept at most one item per timestamp. Only transfer its read/clear
// markers to the matching receipt, even if two ledger rows share that timestamp.
function mergeLedgerItems(userId: string, rows: Notif[], legacy: Notif[] = []): Notif[] {
  const byId = new Map(rows.filter(n => ledgerOwned(n, userId) ||
    (legacyLedgerId(n.id) && (!n.ownerId || n.ownerId === userId))).map(n => [n.id, n]));
  const aliases = new Map<string, Notif[]>();
  for (const n of byId.values()) {
    if (!n.legacyId) continue;
    const list = aliases.get(n.legacyId) || [];
    list.push(n);
    aliases.set(n.legacyId, list);
  }
  const old = new Map(legacy.map(n => [n.id, n]));
  const read = new Set(arr(K_READ)), cleared = new Set(arr(K_CLEARED));
  for (const [id, matches] of aliases) {
    const cached = byId.get(id) || old.get(id);
    byId.delete(id);
    if (cached?.ownerId && cached.ownerId !== userId) continue;
    const exact = cached ? matches.filter(n => n.preview === cached.preview || subscriptionReceipt(cached).preview === n.preview) : [];
    const byTitle = cached ? matches.filter(n => n.title === cached.title || n.title === subscriptionReceipt(cached).title) : [];
    const match = matches.length === 1 ? matches[0] : exact.length === 1 ? exact[0] : byTitle.length === 1 ? byTitle[0] : null;
    if (!match) continue;
    if (read.has(id) || arr(seenKey(userId, K_READ)).includes(id)) read.add(match.id);
    if (cleared.has(id) || arr(seenKey(userId, K_CLEARED)).includes(id)) cleared.add(match.id);
  }
  setArr(K_READ, [...read]);
  setArr(K_CLEARED, [...cleared]);
  return [...byId.values()];
}

// Rebuild history independently of the toast cursor. Keyset paging also handles
// rows sharing the exact same database timestamp. Commit only a complete read.
export async function syncAccountNotifs(userId: string | null | undefined, tier?: UserTier | null): Promise<Notif[]> {
  if (!userId) return [];
  const pageSize = 40;
  const rows: CreditHistoryEntry[] = [];
  const pages = new Set<string>();
  let before: CreditHistoryEntry | undefined;
  try {
    for (;;) {
      const page = await fetchCreditLedger(userId, pageSize, before);
      if (!page) return [];
      rows.push(...page);
      if (page.length < pageSize) break;
      before = page[page.length - 1];
      if (!before.id || pages.has(before.id)) return [];
      pages.add(before.id);
    }
  } catch { return []; }
  const cursorKey = `${K_LEDGER}_${userId}`;
  const cursor = localStorage.getItem(cursorKey);
  const key = ledgerKey(userId);
  const existing = new Map(items(key).map(n => [n.id, n]));
  const fresh: Notif[] = [];
  for (const h of rows.slice().reverse()) {
    const n = notifForLedgerRow(userId, h);
    if (!n) continue;
    n.ownerId = userId;
    if (h.id) n.legacyId = `acct-${h.created_at}`;
    if (cursor !== null && (!cursor || Date.parse(h.created_at) >= Date.parse(cursor)) && !existing.has(n.id)) fresh.push(n);
    existing.set(n.id, n);
  }
  const merged = mergeLedgerItems(userId, [...existing.values()], items());
  setItems(merged, key);
  const newest = rows[0]?.created_at || '';
  if (cursor === null || newest > cursor) localStorage.setItem(cursorKey, newest);
  if (tier && closedStarterBalance(tier)) fresh.unshift(...syncDerivedNotifs(tier, userId, rows));
  const muted = new Set([...arr(K_CLEARED), ...arr(K_READ)]);
  return fresh.filter(n => !muted.has(n.id));
}

// Append an app-generated notification (e.g. cache-cleanup notice). Deduped by id, capped at 50.
export function pushLocalNotif(n: Notif): void {
  const cur = items();
  if (cur.some(x => x.id === n.id)) return;
  setItems([n, ...cur].slice(0, 50));
}

export function listNotifs(userId?: string, registeredAt?: string): NotifView[] {
  const flags = (key: string) => new Set([...arr(key).filter(id => !isAnnouncement(id)),
    ...(userId ? arr(seenKey(userId, key)).filter(isAnnouncement) : [])]);
  const cleared = flags(K_CLEARED);
  const read = flags(K_READ);
  const account = userId ? items(ledgerKey(userId)).filter(n => ledgerOwned(n, userId)).map(subscriptionReceipt) : [];
  return [...updatesFor(userId, registeredAt), ...generalItems(), ...account, ...(userId ? [...visibleWarnings(userId, account), ...priorPlanIssues(userId)] : [])]
    .filter(n => !cleared.has(n.id))
    .sort((a, b) => b.ts - a.ts)
    .map(n => ({ ...n, read: read.has(n.id) }));
}

// Pop the NEWEST not-yet-toasted announcement once (as a transient push toast). Marks every current
// announcement toasted, so only the newest ever pops — the rest just live in the inbox. A future new
// announcement (not in K_TOASTED) will pop on the next load.
export function takeAnnouncementToast(userId: string, registeredAt?: string): Notif | null {
  const updates = updatesFor(userId, registeredAt);
  if (!updates.length) return null;
  const muted = new Set([K_TOASTED, K_CLEARED, K_READ].flatMap(key => arr(seenKey(userId, key))));
  const fresh = updates
    .filter(a => !muted.has(a.id))
    .sort((a, b) => b.ts - a.ts);
  setArr(seenKey(userId, K_TOASTED), updates.map(a => a.id));
  return fresh[0] ? { ...fresh[0], ownerId: userId } : null;
}

// ── Cross-device sync (user_notifications). The client mirrors the localStorage state to Supabase and
// merges a remote row in on login. Read/cleared are UNION-merged; derived items merge by id; bonus_seen
// takes the MAX and usage_period the LATEST, so a grant/warning fires once per account, not per device.
export interface NotifSyncState { read: string[]; cleared: string[]; items: Notif[]; bonusSeen: number | null; usagePeriod: string | null; }

function flagForOwner(id: string, userId?: string): boolean {
  if (id.startsWith('acct-')) return !!userId && id.startsWith('acct-' + userId + '-');
  if (id.startsWith('plan:')) return !!userId && id.startsWith('plan:' + userId + ':');
  if (id.startsWith('usage90-')) return !!userId && id.startsWith('usage90-' + userId + '-');
  return id.startsWith('evict-');
}

export function getLocalNotifState(userId?: string, registeredAt?: string): NotifSyncState {
  const updates = new Set(updatesFor(userId, registeredAt).map(a => a.id));
  const b = userId ? localStorage.getItem(seenKey(userId, K_BONUS)) : null;
  const account = userId ? items(ledgerKey(userId)).filter(n => ledgerOwned(n, userId)) : [];
  const flags = (key: string) => [...new Set([...arr(key).filter(id => flagForOwner(id, userId)),
    ...(userId ? arr(seenKey(userId, key)).filter(id => legacyLedgerId(id) || updates.has(id)) : [])])];
  return { read: flags(K_READ), cleared: flags(K_CLEARED),
    items: [...generalItems(), ...account, ...(userId ? [...scopedWarnings(userId), ...priorPlanIssues(userId)] : [])],
    bonusSeen: b !== null ? Number(b) : null,
    usagePeriod: userId ? localStorage.getItem(seenKey(userId, K_USAGE)) : null };
}

export function mergeRemoteNotifState(remote: NotifSyncState | null, userId?: string, registeredAt?: string): void {
  if (!remote || !userId) return;
  const updates = new Set(updatesFor(userId, registeredAt).map(a => a.id));
  const remoteItems = Array.isArray(remote.items) ? remote.items.filter(validNotif) : [];
  const flags = (key: string, incoming: string[]) => {
    if (!Array.isArray(incoming)) return;
    const verified = incoming.filter(id => typeof id === 'string');
    const personal = seenKey(userId, key);
    setArr(personal, [...new Set([...arr(personal), ...verified.filter(id => legacyLedgerId(id) || updates.has(id))])]);
    const ids = verified.map(id => /^usage90-\d{4}-\d{2}-\d{2}T/.test(id) ?
      'usage90-' + userId + '-' + id.slice(8) : id);
    setArr(key, [...new Set([...arr(key), ...ids.filter(id => flagForOwner(id, userId))])]);
  };
  flags(K_READ, remote.read);
  flags(K_CLEARED, remote.cleared);
  const byId = new Map(items().map(n => [n.id, n]));
  const account = new Map(items(ledgerKey(userId)).map(n => [n.id, n]));
  const plan = new Map(items(planKey(userId)).map(n => [n.id, n]));
  const warnings = new Map(scopedWarnings(userId).map(n => [n.id, n]));
  for (const n of remoteItems) {
    if (n.ownerId && n.ownerId !== userId) continue;
    if (n.type === 'update' && n.id.startsWith('evict-')) byId.set(n.id, n);
    if (legacyLedgerId(n.id) || ledgerOwned(n, userId)) {
      // A cloud snapshot may be older than a just-loaded, verified ledger row.
      if (!account.has(n.id)) account.set(n.id, { ...n, ownerId: userId });
    }
    if (n.id.startsWith(`plan:${userId}:`) && n.type === 'usage') plan.set(n.id, { ...n, ownerId: userId });
    if (isWarning(n, userId)) warnings.set(n.id, n);
    if (!n.ownerId && /^usage90-\d{4}-\d{2}-\d{2}T/.test(n.id)) {
      const id = 'usage90-' + userId + '-' + n.id.slice(8);
      warnings.set(id, { ...n, id, ownerId: userId });
    }
  }
  setItems(mergeLedgerItems(userId, [...account.values()]), ledgerKey(userId));
  setItems([...warnings.values()], warningKey(userId));
  setItems([...plan.values()].sort((a, b) => b.ts - a.ts).slice(0, 50), planKey(userId));
  setItems([...byId.values()]);
  const bonusKey = seenKey(userId, K_BONUS);
  const lb = localStorage.getItem(bonusKey);
  const mergedBonus = Math.max(lb !== null ? Number(lb) : -Infinity, remote.bonusSeen ?? -Infinity);
  if (isFinite(mergedBonus)) localStorage.setItem(bonusKey, String(mergedBonus));
  const usageKey = seenKey(userId, K_USAGE);
  const previous = localStorage.getItem(usageKey);
  const later = (remote.usagePeriod || '') > (previous || '') ? remote.usagePeriod : previous;
  if (later) localStorage.setItem(usageKey, later);
}

export function unreadCount(userId?: string, registeredAt?: string): number {
  return listNotifs(userId, registeredAt).filter(n => !n.read).length;
}
function storeFlags(key: string, ids: string[], userId?: string) {
  const add = (name: string, values: string[]) => {
    if (values.length) setArr(name, [...new Set([...arr(name), ...values])]);
  };
  add(key, ids.filter(id => !isAnnouncement(id)));
  if (userId) add(seenKey(userId, key), ids.filter(isAnnouncement));
}
export function markRead(id: string, userId?: string) { storeFlags(K_READ, [id], userId); }
export function markAllRead(userId?: string, registeredAt?: string) {
  storeFlags(K_READ, listNotifs(userId, registeredAt).map(n => n.id), userId);
}
export function clearNotif(id: string, userId?: string) { storeFlags(K_CLEARED, [id], userId); }

// YYYY/MM/DD HH:MM:SS for the MY_INBOX row timestamp (same format as Credit History's fmtTimestamp).
export function fmtDay(ts: number): string {
  const d = new Date(ts);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}/${p(d.getMonth() + 1)}/${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}
