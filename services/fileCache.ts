import { CachedFileMetadata, CachedFile, CachedFileType } from '../types';

const DB_NAME = 'DecodEbook';
const STORE_NAME = 'files';
const DB_VERSION = 1;

function openDB(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = (event) => {
      const db = (event.target as IDBOpenDBRequest).result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        const store = db.createObjectStore(STORE_NAME, { keyPath: 'key' });
        store.createIndex('bookId', 'bookId', { unique: false });
        store.createIndex('timestamp', 'timestamp', { unique: false });
        store.createIndex('componentSource', 'componentSource', { unique: false });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

// ---- Size-cap + LRU eviction ---------------------------------------------
// IndexedDB has no built-in quota management; without this the 'files' store grows
// unbounded (audio/video/images/translations) until the browser quota is hit and
// writes start failing silently. enforceCacheBudget() is called fire-and-forget
// after each saveFile, mirroring how pronunciationAudio.ts self-trims.
// The cap is DYNAMIC: half the browser's real origin quota, floored at 1 GB (so small-quota
// devices — iOS Safari — keep today's behaviour while desktop stops throttling at 1 GB; local
// space is not a sold tier benefit, the cloud quota is). Low-water = 80% of the cap.
export const MAX_CACHE_BYTES = 1_000_000_000; // legacy floor — real cap from cacheCap()
async function cacheCap(): Promise<number> {
  try {
    const est = await navigator.storage?.estimate?.();
    return Math.max(MAX_CACHE_BYTES, Math.floor((est?.quota || 0) * 0.5));
  } catch { return MAX_CACHE_BYTES; }
}
// NEVER evict these — losing them forces a full re-extraction / re-upload, or (for figures)
// silently blanks images the reader can't re-derive on demand. Extracted figures and
// notebook-clipped figures are irreplaceable source content, not regenerable media, so they
// are protected alongside the source/original files.
const PROTECTED_TYPES: CachedFileType[] = ['source-file', 'original-file', 'figure-image', 'notebook-figure', 'evict-log'];
// Tier-1 eviction: recomputable locally for FREE (no credits) — these go first. Everything else
// that isn't protected is BILLED work: cloud-synced copies go next (recoverable by re-download),
// local-only billed media goes last and triggers an inbox notice.
const FREE_RECOMPUTE: CachedFileType[] = ['chapter-text', 'sticky-note', 'mind-map-pdf', 'mind-map-docx', 'mind-map-xmind'];
const EVICT_LOG_KEY = '__evict-log';

async function appendEvictLog(event: object): Promise<void> {
  try {
    const prev = await getFile(EVICT_LOG_KEY);
    let log: object[] = [];
    if (prev) { try { log = JSON.parse(await prev.blob.text()); } catch {} }
    log.push(event);
    const blob = new Blob([JSON.stringify(log)], { type: 'application/json' });
    await saveRecordDirect(EVICT_LOG_KEY, blob, 'evict-log');
  } catch {}
}

// Raw put without re-triggering enforceCacheBudget (the log writes DURING a pass).
async function saveRecordDirect(key: string, blob: Blob, fileType: CachedFileType): Promise<void> {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    tx.objectStore(STORE_NAME).put({ key, size: blob.size, blob, fileType, filename: key, mimeType: 'application/json', timestamp: Date.now(), bookId: '', chapterId: 0, componentSource: 'system' });
    tx.oncomplete = () => { db.close(); resolve(); };
    tx.onerror = () => { db.close(); reject(tx.error); };
  });
}

// Small localStorage ring of ALL targeted deletions (who deleted what, with a caller hint) —
// forensics for "my file disappeared" reports that aren't eviction.
function logDeletion(key: string, reason: string): void {
  try {
    const K = 'db_delete_log_v1';
    const ring = JSON.parse(localStorage.getItem(K) || '[]');
    ring.push({ t: Date.now(), key, reason, src: (new Error().stack || '').split('\n').slice(2, 4).join(' | ').slice(0, 300) });
    localStorage.setItem(K, JSON.stringify(ring.slice(-300)));
  } catch {}
}

export async function enforceCacheBudget(): Promise<void> {
  const db = await openDB();
  const entries: { key: string; size: number; timestamp: number; fileType: CachedFileType }[] = [];
  let total = 0;

  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readonly');
    const cursorRequest = tx.objectStore(STORE_NAME).openCursor();
    cursorRequest.onsuccess = (event) => {
      const cursor = (event.target as IDBRequest<IDBCursorWithValue>).result;
      if (cursor) {
        const v = cursor.value;
        const size = v.size || 0;
        total += size;
        entries.push({ key: v.key, size, timestamp: v.timestamp || 0, fileType: v.fileType });
        cursor.continue();
      } else resolve();
    };
    cursorRequest.onerror = () => reject(cursorRequest.error);
  });

  const cap = await cacheCap();
  const low = Math.floor(cap * 0.8);
  if (total <= cap) { db.close(); return; }

  // Billed-but-cloud-synced files are recoverable for free — learn which keys those are.
  let synced = new Set<string>();
  try {
    const sb = await import('./supabase');
    const idx = await sb.listSyncedFileIndex();
    synced = new Set(idx.rows.map((r: any) => r.file_key));
  } catch {}

  // Eviction order: T1 free-recompute → T2 billed-but-synced → T3 billed local-only;
  // oldest-first inside each tier. The cap still always wins (no unbounded growth).
  const candidates = entries.filter(e => !PROTECTED_TYPES.includes(e.fileType));
  const tierOf = (e: { key: string; fileType: CachedFileType }) =>
    FREE_RECOMPUTE.includes(e.fileType) ? 1 : synced.has(e.key) ? 2 : 3;
  const ordered = candidates
    .map(e => ({ ...e, tier: tierOf(e) }))
    .sort((a, b) => a.tier - b.tier || a.timestamp - b.timestamp);
  // SCORCHED-EARTH GUARD (2026-12-06 incident): protected files (sources/originals/figures)
  // are a permanent floor the low-water mark can sit BELOW — the old loop then had to wipe
  // EVERY work product to chase it. A pass may free at most HALF the evictable bytes; if the
  // floor itself is the problem, repeated gentle passes + the inbox notice beat one silent wipe.
  const evictable = ordered.reduce((sum, e) => sum + e.size, 0);
  const passBudget = Math.min(Math.max(total - low, 0), Math.ceil(evictable * 0.5));
  const removed: { key: string; fileType: CachedFileType; size: number; timestamp: number; tier: number }[] = [];
  const before = total;
  let freed = 0;
  for (const e of ordered) {
    if (freed >= passBudget) break;
    removed.push(e);
    freed += e.size;
    total -= e.size;
  }
  const toDelete = removed.map(e => e.key);
  if (!toDelete.length) { db.close(); return; }
  console.warn('[cache-evict]', { before, after: total, cap, removed: removed.map(e => `${e.fileType}|${(e.size / 1048576).toFixed(1)}MB|${new Date(e.timestamp).toISOString()}|${e.key.slice(0, 60)}`) });

  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    const store = tx.objectStore(STORE_NAME);
    for (const k of toDelete) store.delete(k);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
  db.close();
  // Forensics (full history, survives console) + inbox notice when BILLED media was removed.
  appendEvictLog({ at: Date.now(), before, after: total, cap, removed }).catch(() => {});
  if (removed.some(e => e.tier === 3)) {
    try {
      const { pushLocalNotif } = await import('./notifications');
      const n3 = removed.filter(e => e.tier === 3);
      pushLocalNotif({
        id: `evict-${Date.now()}`,
        type: 'update',
        title: 'Local cache cleanup',
        preview: `Local storage passed its limit — ${n3.length} generated file(s) were removed from this device's cache. Cloud-synced files can be re-downloaded anytime.`,
        ts: Date.now(),
      });
    } catch {}
  }
}

export function buildCacheKey(bookId: string, chapterId: number, ...segments: string[]): string {
  return [bookId, String(chapterId), ...segments].join(':');
}

export function slugify(term: string): string {
  return term.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
}

export async function saveFile(
  key: string,
  blob: Blob,
  metadata: Omit<CachedFileMetadata, 'key' | 'size'>
): Promise<void> {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    const store = tx.objectStore(STORE_NAME);
    store.put({ ...metadata, key, size: blob.size, blob });
    tx.oncomplete = () => { db.close(); enforceCacheBudget().catch(() => {}); resolve(); };
    tx.onerror = () => { db.close(); reject(tx.error); };
  });
}

export async function getFile(key: string): Promise<CachedFile | null> {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readonly');
    const store = tx.objectStore(STORE_NAME);
    const request = store.get(key);
    request.onsuccess = () => {
      db.close();
      const record = request.result;
      if (!record) return resolve(null);
      const { blob, ...rest } = record;
      resolve({ metadata: rest as CachedFileMetadata, blob });
    };
    request.onerror = () => { db.close(); reject(request.error); };
  });
}

export async function listFiles(bookId?: string): Promise<CachedFileMetadata[]> {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readonly');
    const store = tx.objectStore(STORE_NAME);
    const results: CachedFileMetadata[] = [];
    let cursorRequest: IDBRequest;

    if (bookId) {
      const index = store.index('bookId');
      cursorRequest = index.openCursor(IDBKeyRange.only(bookId));
    } else {
      cursorRequest = store.openCursor();
    }

    cursorRequest.onsuccess = (event) => {
      const cursor = (event.target as IDBRequest<IDBCursorWithValue>).result;
      if (cursor) {
        const { blob, ...meta } = cursor.value;
        results.push(meta as CachedFileMetadata);
        cursor.continue();
      } else {
        db.close();
        resolve(results);
      }
    };
    cursorRequest.onerror = () => { db.close(); reject(cursorRequest.error); };
  });
}

export async function deleteFile(key: string, reason: string = 'manual'): Promise<void> {
  logDeletion(key, reason);
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    const store = tx.objectStore(STORE_NAME);
    store.delete(key);
    tx.oncomplete = () => { db.close(); resolve(); };
    tx.onerror = () => { db.close(); reject(tx.error); };
  });
}

// Delete every record whose key satisfies `match`, iterating with a KEY cursor so record VALUES (blobs)
// are never cloned — cheap even over a large cache. Used to drop a page's stale audio (keyed by the OLD
// page text) when that page's audio is regenerated, so the panel doesn't accumulate same-filename copies.
export async function deleteMatchingKeys(match: (key: string) => boolean): Promise<void> {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    const store = tx.objectStore(STORE_NAME);
    const cursorRequest = store.openKeyCursor();
    cursorRequest.onsuccess = (event) => {
      const cursor = (event.target as IDBRequest<IDBCursor>).result;
      if (cursor) {
        if (typeof cursor.key === 'string' && match(cursor.key)) store.delete(cursor.key);
        cursor.continue();
      }
    };
    tx.oncomplete = () => { db.close(); resolve(); };
    tx.onerror = () => { db.close(); reject(tx.error); };
  });
}

export async function clearBook(bookId: string): Promise<void> {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    const store = tx.objectStore(STORE_NAME);
    const index = store.index('bookId');
    const cursorRequest = index.openCursor(IDBKeyRange.only(bookId));

    cursorRequest.onsuccess = (event) => {
      const cursor = (event.target as IDBRequest<IDBCursorWithValue>).result;
      if (cursor) {
        cursor.delete();
        cursor.continue();
      }
    };
    tx.oncomplete = () => { db.close(); resolve(); };
    tx.onerror = () => { db.close(); reject(tx.error); };
  });
}

export async function clearAll(): Promise<void> {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    const store = tx.objectStore(STORE_NAME);
    store.clear();
    tx.oncomplete = () => { db.close(); resolve(); };
    tx.onerror = () => { db.close(); reject(tx.error); };
  });
}

export async function getTotalSize(): Promise<number> {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readonly');
    const store = tx.objectStore(STORE_NAME);
    const cursorRequest = store.openCursor();
    let total = 0;

    cursorRequest.onsuccess = (event) => {
      const cursor = (event.target as IDBRequest<IDBCursorWithValue>).result;
      if (cursor) {
        total += cursor.value.size || 0;
        cursor.continue();
      } else {
        db.close();
        resolve(total);
      }
    };
    cursorRequest.onerror = () => { db.close(); reject(cursorRequest.error); };
  });
}
