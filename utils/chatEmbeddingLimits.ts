// Browser and Worker must agree on the size of the serialized UTF-8 request.
export const MAX_EMBEDDING_BYTES = 250_000;
export const MAX_EMBEDDING_TEXTS = 96;
export const MAX_EMBEDDING_CHARS = 180_000;
export const EMBEDDING_DIMENSIONS = 768;

export function isEmbeddingVector(value: unknown): value is number[] {
  return Array.isArray(value) && value.length === EMBEDDING_DIMENSIONS &&
    value.every(n => typeof n === 'number' && Number.isFinite(n));
}
