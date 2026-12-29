
import { getSupabase } from './supabase';
import { bookRemoved } from './chatLibrary';
import type { FileContext, LibraryItem, NotebookItem } from '../types';

function sb() {
  return getSupabase();
}

const encodeMimeType = (fileContext: FileContext): string => {
  const parts = [fileContext.mimeType || 'text/plain'];
  if (fileContext.sourceKind) parts.push(`sourceKind=${fileContext.sourceKind}`);
  if (fileContext.sourceExtractorVersion) parts.push(`sourceExtractorVersion=${fileContext.sourceExtractorVersion}`);
  if (fileContext.sourceJustified != null) parts.push(`sourceJustified=${fileContext.sourceJustified ? 1 : 0}`);
  return parts.join(';');
};

const decodeMimeType = (value: string): Pick<FileContext, 'mimeType' | 'sourceKind' | 'sourceExtractorVersion' | 'sourceJustified'> => {
  const [base, ...params] = (value || 'text/plain').split(';').map(part => part.trim()).filter(Boolean);
  const decoded: Pick<FileContext, 'mimeType' | 'sourceKind' | 'sourceExtractorVersion' | 'sourceJustified'> = {
    mimeType: base || 'text/plain',
  };
  params.forEach(param => {
    const [key, rawValue] = param.split('=');
    const decodedValue = rawValue?.trim();
    if (key === 'sourceKind' && /^(pdf|epub|text)$/.test(decodedValue || '')) {
      decoded.sourceKind = decodedValue as FileContext['sourceKind'];
    }
    if (key === 'sourceExtractorVersion' && decodedValue) {
      decoded.sourceExtractorVersion = decodedValue;
    }
    if (key === 'sourceJustified' && (decodedValue === '0' || decodedValue === '1')) {
      decoded.sourceJustified = decodedValue === '1';
    }
  });
  return decoded;
};

function requiredClient() {
  const client = sb();
  if (!client) throw new Error('Sync unavailable');
  return client;
}

// Bound each HTTP exchange independently so a slow page never locks the whole
// session. Manual sign-out still aborts all in-flight reads and writes.
function requestSignal(signal: AbortSignal) {
  return typeof AbortSignal.any === 'function' && typeof AbortSignal.timeout === 'function'
    ? AbortSignal.any([signal, AbortSignal.timeout(30_000)]) : signal;
}

// No request or a failed request is never evidence of an empty library.
async function rowsForOwner(table: string, userId: string, order: string, signal?: AbortSignal) {
  const client = requiredClient();
  const rows: any[] = [];
  for (;;) {
    const request = client.from(table).select('*').eq('user_id', userId)
      .order(order, { ascending: false }).order('id').range(rows.length, rows.length + 99);
    if (signal) request.abortSignal(requestSignal(signal));
    const { data, error } = await request;
    if (error || !Array.isArray(data) || data.some(row => !row || row.user_id !== userId || !row.id)) {
      throw new Error('Sync read failed');
    }
    rows.push(...data);
    if (data.length < 100) return rows;
  }
}

export async function saveBookToCloud(userId: string, item: LibraryItem, signal?: AbortSignal): Promise<void> {
  const client = requiredClient();
  if (item.fileContext.isText && !item.fileContext.content?.trim()) throw new Error('Book text unavailable');
  const canSyncContent = item.fileContext.isText;
  const write = client.from('user_books').upsert({
    id: item.book.id,
    user_id: userId,
    title: item.book.title,
    author: item.book.author,
    chapters: item.book.chapters,
    bookmarks: item.book.bookmarks || [],
    content: canSyncContent ? item.fileContext.content : null,
    mime_type: encodeMimeType(item.fileContext),
    is_text: item.fileContext.isText,
    // The outline drives correct chapter re-derivation on reload/other devices; without it hydrate
    // falls back to a lossy heuristic (fewer, mis-split chapters). Sync it so every device rebuilds
    // the same chapters the upload produced.
    pdf_outline: item.fileContext.pdfOutline ?? null,
    // Figure manifest (per-figure dimensions + column-width fraction). Lightweight metadata, NO image
    // bytes (those sync separately to Storage). Without it, a figure pulled on another device has no
    // size info → the reader falls back to a 4/3 box + full column width, so it renders letterboxed and
    // wider than the original. Syncing it makes synced figures match the source exactly.
    pdf_figures: item.fileContext.pdfFigures ?? null,
    upload_date: item.uploadDate,
  }, { onConflict: 'id,user_id' });
  if (signal) write.abortSignal(requestSignal(signal));
  const { error } = await write;
  if (error) throw new Error('Book save failed');
}

export async function deleteBookFromCloud(userId: string, bookId: string, signal?: AbortSignal): Promise<void> {
  bookRemoved(userId, bookId);
  const client = sb();
  if (!client) {
    if (signal) throw new Error('Sync unavailable');
    return;
  }
  for (const [table, key] of [['user_books', 'id'], ['user_reading_state', 'book_id']]) {
    const remove = client.from(table).delete().eq(key, bookId).eq('user_id', userId);
    if (signal) remove.abortSignal(requestSignal(signal));
    const { error } = await remove;
    if (error) throw new Error('Book removal failed');
  }
}

export async function loadLibraryFromCloud(userId: string, signal?: AbortSignal): Promise<LibraryItem[]> {
  const data = await rowsForOwner('user_books', userId, 'upload_date', signal);
  return data.map((row: any) => ({
    book: {
      id: row.id,
      title: row.title,
      author: row.author,
      chapters: row.chapters || [],
      bookmarks: row.bookmarks || [],
    },
    fileContext: {
      content: row.content || '',
      ...decodeMimeType(row.mime_type),
      isText: row.is_text,
      pdfOutline: row.pdf_outline ?? undefined,
      pdfFigures: row.pdf_figures ?? undefined,
    },
    uploadDate: row.upload_date,
  }));
}

// --- Notebook ---

export async function saveNotebookToCloud(userId: string, items: NotebookItem[], removed: string[], signal?: AbortSignal): Promise<void> {
  const client = requiredClient();
  const rows = items.map(item => ({
    id: item.id,
    user_id: userId,
    text: item.text,
    type: item.type,
    definition: item.definition || null,
    timestamp: item.timestamp,
    source_chapter: item.sourceChapter || null,
    book_title: item.bookTitle || null,
    book_author: item.bookAuthor || null,
    comment: item.comment || null,
    context_source: item.inked && item.contextSource && !/inked/i.test(item.contextSource)
      ? `${item.contextSource}:INKED`
      : item.contextSource || null,
  }));
  // Only explicit edits/deletions are writes. Restoring a notebook is read-only.
  if (rows.length) {
    const save = client.from('user_notebook').upsert(rows, { onConflict: 'id,user_id' });
    if (signal) save.abortSignal(requestSignal(signal));
    const { error } = await save;
    if (error) throw new Error('Notebook save failed');
  }
  for (let i = 0; i < removed.length; i += 80) {
    const remove = client.from('user_notebook').delete().eq('user_id', userId).in('id', removed.slice(i, i + 80));
    if (signal) remove.abortSignal(requestSignal(signal));
    const { error } = await remove;
    if (error) throw new Error('Notebook removal failed');
  }
}

export async function loadNotebookFromCloud(userId: string, signal?: AbortSignal): Promise<NotebookItem[]> {
  const data = await rowsForOwner('user_notebook', userId, 'timestamp', signal);
  return data.map((row: any) => ({
    id: row.id,
    text: row.text,
    type: row.type,
    definition: row.definition || undefined,
    timestamp: row.timestamp,
    sourceChapter: row.source_chapter || undefined,
    bookTitle: row.book_title || undefined,
    bookAuthor: row.book_author || undefined,
    comment: row.comment || undefined,
    contextSource: row.context_source || undefined,
    inked: /inked/i.test(row.context_source || ''),
  }));
}

// --- Notifications (My_Inbox cross-device state) ---

interface NotifState { read: string[]; cleared: string[]; items: any[]; bonusSeen: number | null; usagePeriod: string | null }

export async function saveNotifStateToCloud(userId: string, s: NotifState): Promise<void> {
  const client = sb();
  if (!client) throw new Error('Inbox sync unavailable');
  const { error } = await client.from('user_notifications').upsert({
    user_id: userId,
    read_ids: s.read,
    cleared_ids: s.cleared,
    items: s.items,
    bonus_seen: s.bonusSeen,
    usage_period: s.usagePeriod,
    updated_at: new Date().toISOString(),
  }, { onConflict: 'user_id' });
  if (error) throw error;
}

export async function loadNotifStateFromCloud(userId: string): Promise<NotifState | null> {
  const client = sb();
  if (!client) throw new Error('Inbox sync unavailable');
  const { data, error } = await client.from('user_notifications').select('*').eq('user_id', userId).maybeSingle();
  // A failed read must not authorize replacing a potentially non-empty inbox.
  if (error) throw error;
  if (!data) return null;
  return { read: data.read_ids || [], cleared: data.cleared_ids || [], items: data.items || [], bonusSeen: data.bonus_seen ?? null, usagePeriod: data.usage_period ?? null };
}

// --- Reading position ---

export async function saveReadingPosition(userId: string, bookId: string, chapterId: number): Promise<void> {
  const client = sb();
  if (!client) return;
  const { error } = await client.from('user_reading_state').upsert({
    user_id: userId,
    book_id: bookId,
    active_chapter_id: chapterId,
  }, { onConflict: 'user_id,book_id' });
  if (error) console.warn('[sync] saveReadingPosition failed:', error.message);
}

export async function loadReadingPositions(userId: string, signal?: AbortSignal): Promise<Record<string, number>> {
  const client = sb();
  if (!client) return {};
  const query = client
    .from('user_reading_state')
    .select('book_id, active_chapter_id')
    .eq('user_id', userId);
  if (signal) query.abortSignal(requestSignal(signal));
  const { data, error } = await query;
  if (error || !data) throw new Error('Reading positions unavailable');
  const map: Record<string, number> = {};
  data.forEach((row: any) => { if (row.active_chapter_id != null) map[row.book_id] = row.active_chapter_id; });
  return map;
}

// Keep IDs stable across restores. Titles and filenames are display metadata, not
// proof that two books share content, chapter positions or paid work.
export function findReusableEdition(items: LibraryItem[], input: FileContext): LibraryItem | undefined {
  if (!input.isText || !input.content?.trim()) return undefined;
  const canonical = (s: string) => s.replace(/\r\n?/g, '\n').normalize('NFC');
  const text = canonical(input.content);
  return items.find(({ fileContext: file, book }) =>
    file.isText && file.sourceKind === input.sourceKind &&
    file.sourceExtractorVersion === input.sourceExtractorVersion &&
    !!file.content && !!book.chapters?.length && canonical(file.content) === text);
}

// --- Debounce helper ---

export function debounce<T extends (...args: any[]) => any>(fn: T, ms: number): T {
  let timer: ReturnType<typeof setTimeout>;
  return ((...args: any[]) => {
    clearTimeout(timer);
    timer = setTimeout(() => fn(...args), ms);
  }) as any;
}
