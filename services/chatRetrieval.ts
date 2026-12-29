import { bookIndexSyncEnabled, bookPreparationEnabled } from '../utils/bookIndexConfig';
import { searchAccountBook } from './accountBook';
import { GUIDE_BOOK_ID } from './welcomeGuide';
import { readCloudIndex, saveCloudIndex } from './bookSearchCache';
import type { BookIndexRef } from './bookSearchCache';
import { readIndex, writeIndex } from './chatIndex';
import { getSession } from './supabase';
import { checkSearchLimit } from './searchLimit';
export { SearchLimitError } from './searchLimit';
import { isEmbeddingVector } from '../utils/chatEmbeddingLimits';
import { rememberRetrieval, retrievalHeaders, type RetrievalOperation } from '../utils/retrievalOperation';
import { documentBatch, sampleBookPassages, searchQuery, selectBookPassages, splitBook } from '../utils/chatPassages';

const EMBED_PATH = '/api/chat/embeddings';

async function embed(owner: string, texts: string[], signal: AbortSignal, task: 'document' | 'query',
  operation?:RetrievalOperation): Promise<number[][]> {
  const session = await getSession();
  if (!session?.access_token || session.user.id !== owner) throw new Error('Sign in again to search this book.');
  const response = await fetch(EMBED_PATH, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${session.access_token}`, ...retrievalHeaders(operation) },
    body: JSON.stringify({ texts, task }),
    signal,
    cache: 'no-store',
  });
  await checkSearchLimit(response,task);
  if (!response.ok) throw new Error('Could not prepare book search. Please try again.');
  rememberRetrieval(operation,response);
  const result = await response.json() as { vectors?: number[][] };
  if (!Array.isArray(result.vectors) || result.vectors.length !== texts.length ||
      !result.vectors.every(isEmbeddingVector)) {
    throw new Error('Book search returned an invalid index. Please try again.');
  }
  return result.vectors;
}

export const INDEX_RETRY_EVENT = 'decodebook:retry-book-index';
const confirmed = new Set<string>();
function remember(key: string) {
  confirmed.add(key);
  if (confirmed.size > 64) confirmed.delete(confirmed.values().next().value);
}

function withLock<T>(hash: string, signal: AbortSignal, task: () => Promise<T>) {
  return navigator.locks
    ? navigator.locks.request('decodebook-chat-' + hash, { signal }, task)
    : task();
}

function cachedIndex(owner: string, bookId: string, revision: string) {
  const prefix = owner + ':' + bookId + ':';
  return {prefix, key:prefix + revision};
}

async function localIndex(key: string, count: number) {
  const index = await readIndex(key);
  return index?.count === count && Array.isArray(index.vectors) && index.vectors.length <= count &&
    index.vectors.every(isEmbeddingVector) ? index.vectors : [];
}

// Opening a book only transfers an existing index. This path cannot create
// vectors, reserve credits, generate answers, or transfer conversation history.
export async function restoreBookIndex(ref: BookIndexRef, signal: AbortSignal) {
  if (!ref.owner || ref.bookId === GUIDE_BOOK_ID || !ref.content) return;
  if (bookPreparationEnabled() && await searchAccountBook(ref.owner,ref.bookId,ref.content,signal)!==null) return;
  if (!bookIndexSyncEnabled()) return;
  const {key, prefix} = cachedIndex(ref.owner, ref.bookId, ref.revision);
  const count = splitBook(ref.content.slice(0, 2_000_000)).length;
  if (!count) return;
  await withLock(ref.revision, signal, async () => {
    const local = await localIndex(key, count);
    signal.throwIfAborted();
    if (local.length === count && confirmed.has(key)) return;
    const remote = await readCloudIndex(ref, count, signal);
    signal.throwIfAborted();
    if (remote) {
      await writeIndex({key, vectors:remote, count, updatedAt:Date.now()}, prefix, signal);
    } else if (local.length === count) {
      await saveCloudIndex(ref, local, signal);
    } else return; // New book, or a previous local batch was unfinished.
    remember(key);
  });
}

export async function retrieveBookPassages(
  owner: string, bookId: string, sourceHash: string, sourceText: string, question: string, signal: AbortSignal,
  localOnly = false, fullText?: string, operation?:RetrievalOperation,
): Promise<string> {
  const passages = splitBook(sourceText);
  if (!passages.length) throw new Error('This book has no searchable text.');
  if (!question) return sampleBookPassages(passages);
  // Personal keys are direct. Keep the document off the platform embedding route.
  if (localOnly) return selectBookPassages(passages, [], [], question);
  if (bookPreparationEnabled() && owner && bookId!==GUIDE_BOOK_ID) {
    if (!fullText) throw new Error('Book search is temporarily unavailable.');
    const prepared=await searchAccountBook(owner,bookId,fullText,signal,question,operation);
    if (prepared!==null) return prepared;
  }
  const {key, prefix} = cachedIndex(owner, bookId, sourceHash);
  const ref = bookIndexSyncEnabled() && fullText && owner && bookId !== GUIDE_BOOK_ID
    ? {owner, bookId, revision:sourceHash, content:fullText} : null;
  const count = passages.length;
  const vectors = await withLock(sourceHash, signal, async () => {
    let parts = await localIndex(key, count);
    signal.throwIfAborted();
    if (parts.length === count) return parts;
    if (ref) {
      // A failed lookup must not dispatch a second full-book job.
      const remote = await readCloudIndex(ref, count, signal);
      signal.throwIfAborted();
      if (remote) {
        parts = remote;
        await writeIndex({key, vectors:parts, count, updatedAt:Date.now()}, prefix, signal).catch(() => {});
        remember(key);
        return parts;
      }
    }
    while (parts.length < count) {
      signal.throwIfAborted();
      const texts = documentBatch(passages, parts.length);
      const batch = await embed(owner, texts, signal, 'document', operation);
      signal.throwIfAborted();
      parts.push(...batch);
      await writeIndex({key, vectors:parts, count, updatedAt:Date.now()}, prefix, signal).catch(() => {});
    }
    if (ref) {
      try {
        await saveCloudIndex(ref, parts, signal);
        remember(key);
      } catch {
        signal.throwIfAborted();
        window.dispatchEvent(new CustomEvent(INDEX_RETRY_EVENT, {detail:sourceHash}));
      }
    }
    return parts;
  });
  signal.throwIfAborted();
  const [queryVector] = await embed(owner, [searchQuery(question)], signal, 'query', operation);
  return selectBookPassages(passages, vectors, queryVector, question);
}
