import { clearChatRetrievalOwner } from './chatIndex';

// A removal also covers replacement with a new book ID. Tell other open tabs to
// stop using the old document. Do not transmit the document or retain tombstones.
const channel = 'decodebook.chat.book-removed.v1';

export function bookRemoved(owner: string, bookId: string) {
  if (!owner || !bookId || typeof window === 'undefined') return;
  void clearChatRetrievalOwner(owner, bookId);
  try {
    const bus = new BroadcastChannel(channel);
    bus.postMessage({owner, bookId});
    bus.close();
  } catch { /* Optional cross-tab invalidation. Local updates work without it. */ }
}

export function watchRemovedBooks(owner: string | undefined, remove: (id: string) => void) {
  if (!owner) return;
  try {
    const bus = new BroadcastChannel(channel);
    bus.onmessage = ({data}) => {
      if (data?.owner === owner && typeof data.bookId === 'string' && data.bookId) remove(data.bookId);
    };
    return () => bus.close();
  } catch { /* Some browsers disable cross-tab communication. */ }
}
