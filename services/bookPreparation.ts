import type {BookStructure, FileContext, LibraryItem} from '../types';

type Insufficient = {state:'insufficient';tier:'free'|'plus'|'pro'};
type Prepared = {
  state:'prepared';
  structure: BookStructure;
  // Confirm the authenticated server stored the readable book and settled the
  // same job. No second client-side analytics/usage or generic upsert on success.
  commit(item: LibraryItem, signal: AbortSignal): Promise<void>;
};

// Dependency for the combined workflow. An app with no adapter keeps the
// current upload path. The verification build supplies a local-only adapter.
export type PrepareBook = (owner: string, file: FileContext, signal: AbortSignal,
  onStoredBatch: (completed:number,total:number)=>void) => Promise<Prepared|Insufficient>;

export function indexProgress(signal:AbortSignal, update:(label:string)=>void) {
  let last=0, expected=0;
  return (completed:number,total:number) => {
    if (signal.aborted || !Number.isSafeInteger(total) || total<1 || total>4096 ||
      !Number.isSafeInteger(completed) || completed<0 || completed>total ||
      (expected && (expected!==total || completed<=last))) return;
    expected=total;
    last=completed;
    update('BUILDING_BOOK_INDEX... '+completed+'/'+total);
  };
}
