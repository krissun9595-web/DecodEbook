// Keep the chapter-language lock until the completed sentences are persisted.
// Web Locks coordinates same-origin tabs. Each tab has its own queue as well.
const queue = new Map<string, Promise<void>>();

export function translationWork<T>(
  scope: string,
  crossTab: boolean,
  task: () => Promise<T>,
): Promise<T> {
  const turn = (queue.get(scope) ?? Promise.resolve()).then(() => {
    const locks = crossTab && typeof navigator !== 'undefined' ? navigator.locks : undefined;
    // Never catch and re-run a rejected lock callback. It may already have made a paid request.
    return locks ? locks.request('translation:' + scope, task) : task();
  });
  const settled = turn.then(() => {}, () => {});
  queue.set(scope, settled);
  void settled.then(() => { if (queue.get(scope) === settled) queue.delete(scope); });
  return turn;
}

// Merge only new, meaningful pairs. An older local page must not replace a
// newer sentence already found in memory or on another device.
export function mergeSentences(
  map: Map<string,string>, input: unknown, clean: (text:string) => string,
) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return;
  for (const [key, raw] of Object.entries(input)) {
    if (!key || map.has(key) || typeof raw !== 'string') continue;
    const value = clean(raw).trim();
    if (value) map.set(key, value);
  }
}
