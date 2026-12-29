// Browser-only vectors. An owner or source change cannot reuse a different revision.
const DB_NAME = 'decodebook-chat-index-v1';
const STORE = 'vectors';
type StoredIndex = { key: string; vectors: number[][]; count: number; updatedAt: number };

export async function clearChatRetrievalOwner(owner: string, bookId?: string): Promise<void> {
  if (!owner) return;
  const prefix = bookId ? `${owner}:${bookId}:` : `${owner}:`;
  try {
    const db = await openDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE, 'readwrite');
      db.close(); // Existing transactions can finish, even when no new ones can start.
      const store = tx.objectStore(STORE);
      const keys = store.getAllKeys();
      keys.onsuccess = () => {
        for (const key of keys.result) if (typeof key === 'string' && key.startsWith(prefix)) store.delete(key);
      };
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
  } catch { /* Local index cleanup must not interrupt sign-out or account changes. */ }
}

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE, { keyPath: 'key' });
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

export async function readIndex(key: string): Promise<StoredIndex | null> {
  try {
    const db = await openDb();
    return await new Promise((resolve, reject) => {
      const request = db.transaction(STORE, 'readonly').objectStore(STORE).get(key);
      db.close();
      request.onsuccess = () => resolve(request.result || null);
      request.onerror = () => reject(request.error);
    });
  } catch { return null; }
}

export async function writeIndex(value: StoredIndex, prefix: string, signal: AbortSignal): Promise<void> {
  const db = await openDb();
  if (signal.aborted) { db.close(); return; }
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE, 'readwrite');
    db.close();
    const store = tx.objectStore(STORE);
    const keys = store.getAllKeys();
    keys.onsuccess = () => {
      for (const key of keys.result) if (typeof key === 'string' && key.startsWith(prefix) && key !== value.key) store.delete(key);
      store.put(value);
    };
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}
