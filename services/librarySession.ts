import type { FileContext, LibraryItem, NotebookItem } from '../types';
import {
  deleteBookFromCloud, findReusableEdition, loadLibraryFromCloud, loadNotebookFromCloud,
  loadReadingPositions, saveBookToCloud, saveNotebookToCloud,
} from './librarySync';
import { GUIDE_BOOK_ID, buildWelcomeGuideItem, hasCurrentGuide } from './welcomeGuide';

type Change = { action: 'save' | 'delete' };
type Changes = Map<string, Change>;
type Callbacks = {
  hydrate: (item: LibraryItem) => LibraryItem;
  restore: (items: LibraryItem[], owner: string) => Promise<LibraryItem[]>;
  cache: (item: LibraryItem, owner: string) => Promise<void>;
  books: (items: LibraryItem[], positions?: Record<string, number>) => void;
  notes: (items: NotebookItem[]) => void;
  warning: (message: string | null) => void;
};

const read = (key: string) => {
  try { return JSON.parse(localStorage.getItem(key) || 'null'); }
  catch { return null; }
};
function changes(entries: unknown): Changes {
  if (!Array.isArray(entries)) return new Map();
  return new Map(entries.filter(pair => Array.isArray(pair) && typeof pair[0] === 'string' &&
    (pair[1]?.action === 'save' || pair[1]?.action === 'delete')));
}

// A new login gets a new instance, including after signing back into the same
// account. No async result from an old instance may publish to the current UI.
export class LibrarySession {
  private readonly controller = new AbortController();
  private readonly bookKey: string;
  private readonly noteKey: string;
  private readonly bookChanges: Changes;
  private readonly noteChanges: Changes;
  private readonly readFailures = new Set<'books' | 'notes' | 'positions'>();
  private readonly writeFailures = new Set<string>();
  private localFailed = false;
  private positions: Record<string, number> = {};
  private pendingTimer?: ReturnType<typeof setTimeout>;
  private retryTimer?: ReturnType<typeof setTimeout>;
  private backoff = 0;
  private reading = false;
  private flushing = false;
  private items: LibraryItem[];
  private notebook: NotebookItem[];
  readonly initial: Promise<void>;
  get closed() { return this.controller.signal.aborted; }
  get library() { return this.items; }
  get signal() { return this.controller.signal; }
  get booksReady() { return !this.readFailures.has('books'); }

  constructor(readonly owner: string, private readonly ui: Callbacks) {
    // Unscoped legacy storage can contain unrelated accounts. Keep it intact for
    // local-only use. Only the signed-in user's rows establish cloud ownership.
    this.bookKey = owner ? 'decodebook.library.v2:' + owner : 'library';
    this.noteKey = owner ? 'decodebook.notebook.v2:' + owner : 'notebook';
    const books = read(this.bookKey), notes = read(this.noteKey);
    const localItems = owner ? books?.items : books;
    const localNotes = owner ? notes?.items : notes;
    this.items = Array.isArray(localItems) ? localItems.filter(item =>
      item?.book?.id && item.book.id !== GUIDE_BOOK_ID && item.fileContext && Array.isArray(item.book.chapters)) : [];
    this.notebook = Array.isArray(localNotes) ? localNotes.filter(item => item?.id) : [];
    this.bookChanges = changes(books?.pending);
    this.noteChanges = changes(notes?.pending);
    this.bookChanges.delete(GUIDE_BOOK_ID);
    this.initial = this.start();
  }

  private async start() {
    const stored = this.items;
    const local = this.ui.restore(stored, this.owner).catch(() => stored).then(cached => {
      if (this.closed) return;
      // Keep edits and deletes made while a device cache read was pending.
      const byId = new Map(cached.map(item => [item.book.id, item]));
      const previous = new Set(stored);
      this.items = this.items.map(item => byId.has(item.book.id) && previous.has(item)
        ? byId.get(item.book.id)! : item);
      if (!this.owner || this.items.length) this.publishBooks(true);
    });
    this.ui.notes(this.notebook);
    if (this.owner) {
      this.readFailures.add('books');
      this.readFailures.add('positions');
      this.readFailures.add('notes');
      window.addEventListener('online', this.resume);
      window.addEventListener('pageshow', this.resume);
      document.addEventListener('visibilitychange', this.onVisible);
    }
    await Promise.all([local, this.pull(local)]);
  }

  private publishBooks(select = false) {
    if (!hasCurrentGuide(this.items)) this.items = [...this.items, buildWelcomeGuideItem()];
    this.ui.books([...this.items], select ? this.positions : undefined);
  }

  private persist(kind: 'books' | 'notes') {
    if (this.closed) return;
    const books = kind === 'books';
    const items = books ? this.items.filter(item => item.book.id !== GUIDE_BOOK_ID)
      .map(item => ({ ...item, fileContext: { ...item.fileContext, content: '' } })) : this.notebook;
    const pending = Array.from(books ? this.bookChanges : this.noteChanges);
    try {
      localStorage.setItem(books ? this.bookKey : this.noteKey,
        JSON.stringify(this.owner ? { items, pending } : items));
    } catch { this.localWarning(); }
  }

  private localWarning() {
    this.localFailed = true;
    if (!this.closed) this.ui.warning('Device storage unavailable. Keep this page open until sync finishes.');
  }

  private cache(item: LibraryItem) {
    if (item.fileContext.content && item.book.id !== GUIDE_BOOK_ID) {
      void this.ui.cache(item, this.owner).catch(() => this.localWarning());
    }
  }

  private async pull(local?: Promise<void>) {
    if (!this.owner || this.closed || this.reading || !this.readFailures.size) return;
    this.reading = true;
    const signal = this.signal;
    const booksPending = this.readFailures.has('books');
    const positionsPending = this.readFailures.has('positions');
    const jobs: Promise<void>[] = [];
    if (this.readFailures.has('notes')) {
      jobs.push(loadNotebookFromCloud(this.owner, signal).then(remote => {
        if (this.closed) return;
        this.notebook = [
          ...this.notebook.filter(note => this.noteChanges.get(note.id)?.action === 'save'),
          ...remote.filter(note => !this.noteChanges.has(note.id)),
        ].sort((a, b) => b.timestamp - a.timestamp);
        this.readFailures.delete('notes');
        this.persist('notes');
        this.ui.notes(this.notebook);
      }));
    }
    if (positionsPending) {
      jobs.push(loadReadingPositions(this.owner, signal).then(positions => {
        if (this.closed) return;
        this.positions = positions;
        this.readFailures.delete('positions');
      }));
    }
    if (booksPending) {
      jobs.push(loadLibraryFromCloud(this.owner, signal).then(async remote => {
        // Pending saves from before a reload need their locally cached source.
        if (local) await local;
        if (this.closed) return;
        const dirty = this.items.filter(item => this.bookChanges.get(item.book.id)?.action === 'save');
        const byId = new Map(this.items.map(item => [item.book.id, item]));
        const fresh = remote.filter(item => item.book.id !== GUIDE_BOOK_ID && !this.bookChanges.has(item.book.id))
          .map(item => {
            const cached = byId.get(item.book.id);
            const sameText = cached?.fileContext.content && cached.fileContext.content === item.fileContext.content;
            // Preserve local-only reader metadata for the exact same source only.
            const hydrated = this.ui.hydrate(sameText ? { ...item, fileContext: {
              ...cached.fileContext, ...item.fileContext,
            } } : item);
            if (!sameText) this.cache(hydrated);
            return hydrated;
          });
        this.items = [...dirty, ...fresh].sort((a, b) => b.uploadDate - a.uploadDate);
        this.readFailures.delete('books');
        this.persist('books');
      }));
    }
    await Promise.allSettled(jobs);
    if (local) await local;
    this.reading = false;
    if (this.closed) return;
    if (local || (booksPending && this.booksReady) || (positionsPending && !this.readFailures.has('positions'))) {
      this.publishBooks(true);
    }
    this.schedule();
    void this.flush();
  }

  private schedule() {
    if (this.closed || !this.owner) return;
    clearTimeout(this.retryTimer);
    if (!this.readFailures.size && !this.writeFailures.size) {
      this.backoff = 0;
      if (!this.localFailed) this.ui.warning(null);
      return;
    }
    this.ui.warning(this.writeFailures.size
      ? 'Library changes are still waiting to sync. Retrying automatically.'
      : 'Cloud library unavailable. Retrying automatically.');
    this.retryTimer = setTimeout(this.resume, Math.min(60000, 3000 * 2 ** this.backoff++));
  }

  private onVisible = () => { if (document.visibilityState === 'visible') this.resume(); };
  private resume = () => {
    if (this.closed || !this.owner || this.reading) return;
    if (this.readFailures.size) void this.pull();
    else void this.flush();
  };

  // A newer change to the same ID wins, even when the old write completes last.
  private async flush() {
    if (this.closed || !this.owner || this.flushing || this.reading) return;
    this.flushing = true;
    const pendingBooks = this.readFailures.has('books') ? [] : Array.from(this.bookChanges);
    const pendingNotes = this.readFailures.has('notes') ? [] : Array.from(this.noteChanges);
    try {
      for (const [id, change] of pendingBooks) {
        if (this.closed || this.bookChanges.get(id) !== change) continue;
        const key = 'book:' + id;
        try {
          if (change.action === 'delete') await deleteBookFromCloud(this.owner, id, this.signal);
          else {
            const book = this.items.find(entry => entry.book.id === id);
            if (!book) throw new Error('Local book unavailable');
            await saveBookToCloud(this.owner, book, this.signal);
          }
          if (this.closed) return;
          this.writeFailures.delete(key);
          if (this.bookChanges.get(id) === change) {
            this.bookChanges.delete(id);
            this.persist('books');
          }
        } catch { this.writeFailures.add(key); }
      }
      if (pendingNotes.length && !this.closed) {
        const changes = new Map(pendingNotes);
        try {
          await saveNotebookToCloud(this.owner, this.notebook.filter(note => changes.get(note.id)?.action === 'save'),
            pendingNotes.filter(([, change]) => change.action === 'delete').map(([id]) => id), this.signal);
          if (this.closed) return;
          this.writeFailures.delete('notes');
          for (const [id, change] of changes) if (this.noteChanges.get(id) === change) this.noteChanges.delete(id);
          this.persist('notes');
        } catch { this.writeFailures.add('notes'); }
      }
    } finally {
      this.flushing = false;
      this.schedule();
      const newer = (changes: Changes, sent: [string, Change][]) =>
        Array.from(changes).some(([id, change]) => !sent.some(([key, value]) => key === id && value === change));
      if (!this.closed && ((!this.readFailures.has('books') && newer(this.bookChanges, pendingBooks)) ||
          (!this.readFailures.has('notes') && newer(this.noteChanges, pendingNotes)))) void this.flush();
    }
  }

  findEdition(context: FileContext) {
    return findReusableEdition(this.items.filter(item => item.book.id !== GUIDE_BOOK_ID), context);
  }

  acceptSaved(item: LibraryItem) {
    if (this.closed || this.bookChanges.has(item.book.id)) return;
    this.replace(item);
  }

  private replace(item: LibraryItem) {
    this.items = [item, ...this.items.filter(entry => entry.book.id !== item.book.id)]
      .sort((a, b) => b.uploadDate - a.uploadDate);
    this.persist('books');
    this.publishBooks();
  }

  put(item: LibraryItem) {
    if (this.closed) return;
    const id = item.book.id;
    if (this.owner && id !== GUIDE_BOOK_ID) this.bookChanges.set(id, { action: 'save' });
    this.replace(item);
    void this.flush();
  }

  remove(id: string) {
    if (this.closed || id === GUIDE_BOOK_ID) return;
    this.items = this.items.filter(entry => entry.book.id !== id);
    if (this.owner) this.bookChanges.set(id, { action: 'delete' });
    this.persist('books');
    this.publishBooks();
    void this.flush();
  }

  editNotes(update: (items: NotebookItem[]) => NotebookItem[]) {
    if (this.closed) return;
    const before = new Map(this.notebook.map(note => [note.id, note]));
    this.notebook = update(this.notebook);
    if (this.owner) {
      for (const note of this.notebook) {
        if (before.get(note.id) !== note) this.noteChanges.set(note.id, { action: 'save' });
        before.delete(note.id);
      }
      for (const id of before.keys()) this.noteChanges.set(id, { action: 'delete' });
      clearTimeout(this.pendingTimer);
      this.pendingTimer = setTimeout(() => void this.flush(), 800);
    }
    this.persist('notes');
    this.ui.notes(this.notebook);
  }

  close() {
    this.controller.abort();
    clearTimeout(this.pendingTimer);
    clearTimeout(this.retryTimer);
    window.removeEventListener('online', this.resume);
    window.removeEventListener('pageshow', this.resume);
    document.removeEventListener('visibilitychange', this.onVisible);
  }
}
