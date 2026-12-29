import { checksum, decodeVectorPacket, encodeVectors } from '../utils/bookIndexVectors';
export { encodeVectors };
import { getSupabase } from './supabase';

// A cache entry authorizes no paid work. A change to model, task format,
// dimensions or segmentation requires a different profile and a fresh index.
export const BOOK_INDEX_PROFILE = 'text-v1-768-s1';
export type BookIndexRef = {
  owner: string; bookId: string; revision: string; content: string;
};

export const decodeVectors = (packet: unknown, revision:string, count:number) =>
  decodeVectorPacket(packet, BOOK_INDEX_PROFILE, revision, count);

async function metadata(ref: BookIndexRef) {
  return {p_owner:ref.owner, p_book_id:ref.bookId, p_revision:ref.revision, p_profile:BOOK_INDEX_PROFILE,
    p_source_digest:await checksum(new TextEncoder().encode(ref.content))};
}

export async function readCloudIndex(ref: BookIndexRef, count: number, signal: AbortSignal) {
  const client = getSupabase();
  if (!client) throw new Error('Sync unavailable');
  const params = await metadata(ref);
  signal.throwIfAborted();
  const {data, error} = await client.rpc('read_my_book_search_cache', params).abortSignal(signal);
  signal.throwIfAborted();
  if (error) throw new Error('Book index unavailable');
  if (data === null) return null;
  return decodeVectors(data, ref.revision, count);
}

export async function saveCloudIndex(ref: BookIndexRef, vectors: number[][], signal: AbortSignal) {
  const client = getSupabase();
  if (!client) throw new Error('Sync unavailable');
  const [params, packet] = await Promise.all([metadata(ref), encodeVectors(vectors)]);
  signal.throwIfAborted();
  const {data, error} = await client.rpc('save_my_book_search_cache', {
    ...params, p_count:vectors.length, p_body:packet.body, p_checksum:packet.checksum,
  }).abortSignal(signal);
  signal.throwIfAborted();
  if (error || data !== true) throw new Error('Book index save unavailable');
}
