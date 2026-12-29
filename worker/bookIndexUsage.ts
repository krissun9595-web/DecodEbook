// Server-side 053 index measurements. The legacy search path has a separate
// price and model. Never trust a client's token count or cached vectors as usage.
import { EMBEDDING_DIMENSIONS, isEmbeddingVector } from '../utils/chatEmbeddingLimits';

export const INDEX_MODEL = 'models/gemini-embedding-2';
export const MAX_TOKENS_PER_INPUT = 8192;
// US$0.20 per million text input tokens. All money arithmetic is in nano-USD.
export const NANO_USD_PER_TOKEN = 200;
export const VECTOR_WIDTH = EMBEDDING_DIMENSIONS;

export function textInput(text: string, kind: 'document' | 'query' = 'document') {
  if (typeof text !== 'string' || !text.trim()) throw new Error('Empty text');
  const prefix = kind === 'document' ? 'title: none | text: ' : 'task: question answering | query: ';
  return { model:INDEX_MODEL, outputDimensionality:VECTOR_WIDTH, content:{parts:[{text:prefix+text}]} };
}

type Dict = Record<string, unknown>;
function object(value: unknown): Dict | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Dict : null;
}
function validTokens(n: unknown, units: number): n is number {
  return typeof n === 'number' && Number.isSafeInteger(n) && n >= units && n <= units * MAX_TOKENS_PER_INPUT;
}
function usageTokens(value: unknown, units: number) {
  const usage = object(value);
  if (!usage || !validTokens(usage.promptTokenCount, units)) return null;
  const details = usage.promptTokenDetails;
  // Every probe is text-only. Reject non-text, truncated, or inconsistent evidence.
  if (details !== undefined && (!Array.isArray(details) || details.length !== 1 ||
      details[0]?.modality !== 'TEXT' || details[0]?.tokenCount !== usage.promptTokenCount)) return null;
  return usage.promptTokenCount;
}

export function inspectIndexResponse(body: unknown, units: number, batch: boolean) {
  const payload = object(body);
  if (!payload || !Number.isSafeInteger(units) || units < 1 || units > 96 || !batch && units !== 1) {
    throw new Error('Invalid response shape');
  }
  const list: unknown = batch ? payload.embeddings : [payload.embedding];
  if (!Array.isArray(list) || list.length !== units ||
      !list.every(row => isEmbeddingVector(row?.values) && row.values.some((n: number) => n !== 0) &&
        row?.truncated !== true && row?.statistics?.truncated !== true)) throw new Error('Invalid index');
  const raw = payload.usageMetadata;
  const outer = raw === undefined ? 'none' : Array.isArray(raw) ? 'list' : 'object';
  const nested = list.some(row => row?.usageMetadata !== undefined);
  const rowUsage = Array.isArray(raw) ? raw : nested ? list.map(row => row.usageMetadata) : null;
  const separate = rowUsage?.map(value => usageTokens(value, 1)) ?? null;
  const sum = separate && separate.length === units && separate.every(n => n !== null)
    ? separate.reduce((a, b) => a + b, 0) : null;
  const total = outer === 'object' ? usageTokens(raw, units) : null;
  const conflict = !!(payload.truncated || (outer === 'object' && total === null) ||
    (rowUsage && sum === null) || (outer === 'list' && nested) ||
    (sum !== null && total !== null && sum !== total));
  return {
    vectors: list.map(row => row.values as number[]),
    meter: { outer, nested, conflict, tokens: conflict ? null : total ?? sum },
  };
}

// The ceiling is useful for limiting small experiments, not a customer price.
// E.g. charging each 1,200-character passage as 8,192 tokens would overstate usage.
export function upperBoundNanoUSD(units: number) {
  if (!Number.isSafeInteger(units) || units < 0 || units > 100_000) throw new Error('Invalid units');
  return units * MAX_TOKENS_PER_INPUT * NANO_USD_PER_TOKEN;
}
export function creditsForMeasuredIndex(tokens: number) {
  if (!Number.isSafeInteger(tokens) || tokens < 0 || tokens > 100_000 * MAX_TOKENS_PER_INPUT) {
    throw new Error('Invalid usage');
  }
  // Round once for the whole delivered book. Never round each chunk or attempt.
  return Math.ceil(tokens * NANO_USD_PER_TOKEN * 3 / 10_000_000);
}
