import { useEffect, useState } from 'react';
import { createChatSession, usesPersonalChatKey } from '../services/gemini';
import { GUIDE_BOOK_ID } from '../services/welcomeGuide';
import { INDEX_RETRY_EVENT, restoreBookIndex } from '../services/chatRetrieval';
import { bookIndexSyncEnabled, bookPreparationEnabled } from '../utils/bookIndexConfig';
import type { FileContext } from '../types';

export function useBookIndexRestore(
  owner: string | null, bookId: string | null, file: FileContext | null, personal: boolean,
) {
  const [delayed, setDelayed] = useState(false);
  useEffect(() => {
    setDelayed(false);
    if ((!bookIndexSyncEnabled() && !bookPreparationEnabled()) || !owner || !bookId || bookId === GUIDE_BOOK_ID ||
        !file?.isText || !file.content || personal || usesPersonalChatKey()) return;
    const controller = new AbortController();
    const { signal } = controller;
    let running = false;
    let timer: ReturnType<typeof setTimeout>;
    let delay = 3000;
    let revision = '';
    const retry = () => {
      if (signal.aborted) return;
      setDelayed(true);
      clearTimeout(timer);
      timer = setTimeout(run, delay);
      delay = Math.min(delay * 2, 60000);
    };
    const run = async () => {
      if (running || signal.aborted || usesPersonalChatKey()) return;
      running = true;
      clearTimeout(timer);
      try {
        if (!revision) revision = (await createChatSession(file, owner, bookId)).source.hash;
        signal.throwIfAborted();
        await restoreBookIndex({owner, bookId, revision, content:file.content}, signal);
        if (!signal.aborted) setDelayed(false);
      } catch { retry(); }
      finally { running = false; }
    };
    const failed = (e: Event) => { if ((e as CustomEvent).detail === revision) retry(); };
    window.addEventListener('online', run);
    window.addEventListener(INDEX_RETRY_EVENT, failed);
    void run();
    return () => {
      controller.abort();
      clearTimeout(timer);
      window.removeEventListener('online', run);
      window.removeEventListener(INDEX_RETRY_EVENT, failed);
    };
  }, [owner, bookId, file, personal]);
  return delayed;
}
