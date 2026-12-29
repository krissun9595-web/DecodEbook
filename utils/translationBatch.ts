// The client and the delivery check require one nonempty translation per ID.
export const INVALID_BATCH = 'Incomplete translation batch.';
export const parseAlignedBatch = (
  value: unknown,
  batchItems: ReadonlyArray<{id:string}>
): string[] | null => {
  if (!Array.isArray(value)) return null;

  const byId = new Map<string, string>();
  for (const item of value) {
    if (!item || typeof item !== 'object') return null;
    const entry = item as { id?: unknown; translation?: unknown };
    if (typeof entry.id !== 'string' || typeof entry.translation !== 'string') return null;
    if (byId.has(entry.id)) return null;
    byId.set(entry.id, entry.translation.trim());
  }

  if (byId.size !== batchItems.length) return null;
  const aligned = batchItems.map(item => byId.get(item.id) || '');
  return aligned.every(Boolean) ? aligned : null;
};

type Segment={id:string;text:string};

// A fallback call belongs to one segment. A transient failure in a later
// segment must not re-run the batch or the other successful segments.
export async function translateBatch(
  batch:Segment[],
  submit:()=>Promise<unknown>,
  translateOne:(item:Segment)=>Promise<string>,
  retry:<T>(task:()=>Promise<T>)=>Promise<T>,
  guarded:boolean,
  delivered?:(source:string, translation:string)=>void,
):Promise<string[]> {
  // A measurement-only rollout must not implicitly change retry boundaries.
  if (!guarded) {
    return retry(async()=>{
      const aligned=parseAlignedBatch(await submit(),batch);
      return aligned ?? Promise.all(batch.map(translateOne));
    });
  }
  const results=await retry(async()=>{
    try { return parseAlignedBatch(await submit(),batch); }
    catch(e) {
      if (e instanceof Error && e.message.includes(INVALID_BATCH)) return null;
      throw e;
    }
  });
  if (results) {
    results.forEach((t,i)=>delivered?.(batch[i].text,t));
    return results;
  }
  // Finish recording any successful sibling before releasing the chapter lock.
  // Stop starting new calls if the next individual translation fails.
  const translated:string[]=[];
  for (const item of batch) {
    const text=await retry(()=>translateOne(item));
    if (!text.trim()) throw new Error(INVALID_BATCH);
    delivered?.(item.text,text);
    translated.push(text);
  }
  return translated;
}
