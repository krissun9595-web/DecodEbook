// Do not enqueue more paid work after the first failure. Allow other
// dispatched batches to persist their results before a retry can start.
export async function runBatches<T>(
  items: readonly T[], concurrency: number,
  work: (item: T, index: number) => Promise<void>,
  stopped: () => boolean,
  stagger = 0,
): Promise<void> {
  let next = 0;
  let failed = false;
  let failure: unknown;
  const worker = async (slot: number) => {
    if (slot && stagger) await new Promise(resolve => setTimeout(resolve, slot * stagger));
    while (!failed && !stopped() && next < items.length) {
      const index = next++;
      try { await work(items[index], index); }
      catch (error) {
        if (!failed) { failed = true; failure = error; }
      }
    }
  };
  await Promise.all(Array.from({length:Math.min(concurrency,items.length)}, (_,i) => worker(i)));
  if (failed) throw failure;
}

// Within this run, identical spoken text and voice can share a pending
// result before it has reached the persistent cache.
export function shareBatch<T>() {
  const pending = new Map<string,Promise<T>>();
  return (key:string, start:()=>Promise<T>) => {
    let job = pending.get(key);
    if (!job) {
      job = Promise.resolve().then(start);
      pending.set(key, job);
    }
    return job;
  };
}
