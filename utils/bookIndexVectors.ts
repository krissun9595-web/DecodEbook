import { EMBEDDING_DIMENSIONS as WIDTH, isEmbeddingVector } from './chatEmbeddingLimits';

const MAX_COUNT = 4096;
const bytesPerVector = WIDTH * 4;

export async function checksum(bytes: Uint8Array<ArrayBuffer>) {
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  return Array.from(hash, b => b.toString(16).padStart(2,'0')).join('');
}

export async function encodeVectors(vectors: number[][]) {
  if (!vectors.length || vectors.length > MAX_COUNT || !vectors.every(isEmbeddingVector)) {
    throw new Error('Incomplete book index');
  }
  const bytes = new Uint8Array(vectors.length * bytesPerVector);
  const view = new DataView(bytes.buffer);
  let offset = 0;
  for (const vector of vectors) for (const value of vector) {
    if (!Number.isFinite(Math.fround(value))) throw new Error('Invalid book index');
    view.setFloat32(offset, value, true);
    offset += 4;
  }
  // The range size is divisible by three, so no intermediate base64 padding.
  let body = '';
  for (let from = 0; from < bytes.length; from += 24576) {
    body += btoa(String.fromCharCode(...bytes.subarray(from, from + 24576)));
  }
  return {body, checksum: await checksum(bytes)};
}

export async function decodeVectorPacket(packet: any, profile: string, revision: string, count: number) {
  if (!Number.isSafeInteger(count) || count < 1 || count > MAX_COUNT ||
      packet?.profile !== profile || packet.revision !== revision ||
      packet.count !== count || typeof packet.body !== 'string' || packet.body.length !== count * 4096) {
    throw new Error('Incompatible book index');
  }
  const raw = atob(packet.body);
  if (raw.length !== count * bytesPerVector) throw new Error('Incomplete book index');
  const bytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
  if (await checksum(bytes) !== packet.checksum) throw new Error('Damaged book index');
  const view = new DataView(bytes.buffer);
  const result = Array.from({length:count}, (_, i) =>
    Array.from({length:WIDTH}, (_, j) => view.getFloat32((i * WIDTH + j) * 4, true)));
  if (!result.every(isEmbeddingVector)) throw new Error('Invalid book index');
  return result;
}
