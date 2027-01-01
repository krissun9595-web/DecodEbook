import type { CostObserver, Observation } from './aiCost';
import { inspectIndexResponse } from './bookIndexUsage';
import {
  EMBEDDING_DIMENSIONS, isEmbeddingVector, MAX_EMBEDDING_BYTES, MAX_EMBEDDING_CHARS, MAX_EMBEDDING_TEXTS,
} from '../utils/chatEmbeddingLimits';
import { limitResponse, type BudgetDecision, type SearchTask } from './retrievalBudget';

const URL = 'https://generativelanguage.googleapis.com/v1beta/models/gemini-embedding-001:batchEmbedContents';

const reply = (body: Record<string, unknown>, status = 200) => new Response(JSON.stringify(body), {
  status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
});

// Content-Length may be absent. Stop reading at the same limit used by the browser.
async function readPayload(request: Request): Promise<{ text: string; bytes: number } | null> {
  if (Number(request.headers.get('content-length')) > MAX_EMBEDDING_BYTES) return null;
  if (!request.body) return { text: '', bytes: 0 };
  const reader = request.body.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let text = '', bytes = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return { text: text + decoder.decode(), bytes };
      bytes += value.byteLength;
      if (bytes > MAX_EMBEDDING_BYTES) {
        await reader.cancel().catch(() => {});
        return null;
      }
      text += decoder.decode(value, { stream: true });
    }
  } finally { reader.releaseLock(); }
}

/** Creates vectors for client-side, per-book retrieval. The Worker stores no book text or vectors. */
export async function handleChatEmbeddings(request: Request, user: string, key: string,
    reserve: (task: SearchTask, count: number) => Promise<BudgetDecision>,observe?:CostObserver): Promise<Response> {
  if (request.method !== 'POST' || !user) return reply({ state: 'invalid' }, 405);
  if (!key) return reply({ state: 'unavailable' }, 503);
  let body: { task: SearchTask; texts: string[] }, bytes: number;
  try {
    const payload = await readPayload(request);
    if (payload === null) return reply({ state: 'too_large' }, 413);
    body = JSON.parse(payload.text);
    bytes = payload.bytes;
  } catch { return reply({ state: 'invalid' }, 400); }
  if (!body || Object.keys(body).some(k => !['texts', 'task'].includes(k)) ||
      !['document', 'query'].includes(body.task) || !Array.isArray(body.texts) ||
      body.texts.length < 1 || body.texts.length > (body.task === 'query' ? 1 : MAX_EMBEDDING_TEXTS) ||
      body.texts.some(text => typeof text !== 'string' || !text.trim() || text.length > 4000)) {
    return reply({ state: 'invalid' }, 400);
  }
  // Only validated inputs reach the counter. A fresh dispatch consumes platform
  // budget even when the provider times out or returns unusable vectors.
  const started = Date.now();
  const { task, texts } = body;
  const characters = texts.reduce((sum, text) => sum + text.length, 0);
  if (characters > MAX_EMBEDDING_CHARS) return reply({ state: 'invalid' }, 400);
  let result = 'budget_unavailable';
  let record:ReturnType<CostObserver>|undefined;
  let facts:Observation={outcome:'unknown'};
  try {
    const decision = await reserve(task, texts.length);
    if (decision !== 'allow' && decision !== 'unavailable') {
      result = 'limit';
      return limitResponse(decision);
    }
    if (decision !== 'allow') return reply({ state: 'unavailable' }, 503);
    result = 'upstream_error';
    record=observe?.({source:task==='query'?'legacy_query':'legacy_index',
      action:task==='query'?'bookQuery':'bookIndex',model:'gemini-embedding-001'});
    const upstream = await fetch(URL, {
      // The deployed compatibility date supports manual redirects. Reject every non-2xx
      // below so a redirect can never forward the credential to a different endpoint.
      method: 'POST', redirect: 'manual',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
      body: JSON.stringify({ requests: body.texts.map((text: string) => ({
        model: 'models/gemini-embedding-001',
        content: { parts: [{ text }] },
        taskType: body.task === 'query' ? 'RETRIEVAL_QUERY' : 'RETRIEVAL_DOCUMENT',
        outputDimensionality: EMBEDDING_DIMENSIONS,
      })) }),
      signal: AbortSignal.timeout(30000),
    });
    if (!upstream.ok) {
      facts={outcome:'failed'};
      return reply({ state: 'unavailable' }, 503);
    }
    facts={outcome:'invalid'};
    const data = await upstream.json() as { embeddings?: { values?: unknown }[] };
    const vectors = data?.embeddings?.map(embedding => embedding?.values);
    if (vectors?.length !== body.texts.length || !vectors?.every(isEmbeddingVector)) {
      return reply({ state: 'unavailable' }, 503);
    }
    if (record) {
      // Older responses often have no count. Never infer it from characters.
      let indexTokens:number|null=null;
      try { indexTokens=inspectIndexResponse(data,texts.length,true).meter.tokens; } catch { /* Unknown. */ }
      facts={outcome:'output',indexTokens};
    }
    result = 'success';
    return reply({ vectors });
  } catch {
    return reply({ state: 'unavailable' }, 503);
  } finally {
    record?.(facts);
    // Fixed fields only. No account identifiers, request bodies or upstream diagnostics.
    console.info('book_search', { task, count: texts.length, characters, bytes, result, ms: Date.now() - started });
  }
}
