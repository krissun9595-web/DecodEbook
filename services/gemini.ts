import { translateBatch } from '../utils/translationBatch';
import { deliveryChecksEnabled, notifyWalletChange } from '../utils/deliveryConfig';
import { runBatches, shareBatch } from '../utils/paidBatches';
import { safeJsonParse } from '../utils/structuredAnswer';
import { BookUploadPausedError, isLegacyUploadPause } from '../utils/bookUploadPause';

import { GoogleGenAI, Type, Content, Part } from "@google/genai";
import { BookStructure, Chapter, Concept, DictionaryEntry, FileContext, MindMapNode, NotebookItem } from "../types";
import { getSession, getUser, logUsage } from "./supabase";
import { creditsForAction, costCentsForAction, VIDEO_SECONDS_DEFAULT } from "./pricing";
import { INSUFFICIENT_CREDITS, VIDEO_BLOCKED, applyLocalCharge, isInsufficientCreditsError } from "./credits";
import { extractChapterFromSource } from "../utils/sourceIndex";
import { buildLocalTextStructure, buildStructureAnalysisText, isReadableChapterTitle } from "../utils/structureAnalysis";
import { PDF_TEXT_EXTRACTION_VERSION } from "../utils/sourceVersion";
import { chatDocumentVersion, type ChatSource } from '../utils/chatDocument';

let _userApiKey: string | null = null;
const DEFAULT_TEXT_MODEL = 'gemini-3.6-flash'; // translate default; geo-routed to deepseek-v4-pro for CN via setLLMModel
let _selectedModel: string = 'gemini-3.6-flash';
// gemini-3.1-flash-tts-preview 500-flapped and returned oversized, unrelated clips (an ~11s blob for a
// single word) — reverted to the stable TTS model. See the pron-audit (bytes wildly > input length).
let _ttsModel: string = 'gemini-3.8-flash-tts';
let _imageModel: string = 'gemini-3-pro-image-preview';
// Figure REDRAW (the "Translate · HD" action) always uses the premium image model regardless of the
// user's generation mode — the Balanced model (Nano Banana) can't reliably translate dense diagram
// labels or hold the art. This is the GA Pro name (see services/pricing.ts "current default"); it
// prices the redraw higher accordingly. The cheap "Overlay" path stays on the text model.
// Prompt sentinel: the worker expands these server-side (worker/prompts.ts); the client ships no prompt text.
const pref = (k: string, v: Record<string, any> = {}) => '@@DBP@@' + JSON.stringify({ k, v });

export const FIGURE_REDRAW_MODEL = 'gemini-3-pro-image';
let _videoModel: string = 'veo-3.1-fast-generate-preview';
let _currentBook = ''; // active book title, for usage attribution in credit history
export const setCurrentBook = (title: string) => { _currentBook = title || ''; };
export const setGeminiApiKey = (key: string) => { _userApiKey = key; };
export const setLLMModel = (model: string) => { _selectedModel = model; };
export const setTTSModel = (model: string) => { _ttsModel = model; };
export const setImageModel = (model: string) => { _imageModel = model; };
// Real per-image credit cost for the CURRENT image model (mode-aware) — lets callers
// pre-check on the true cost (a premium image is far pricier than the flat gate floor),
// matching the worker's gate so the notice shows before the call, not after a 429.
export const estimateImageCredits = (images = 1): number => creditsForAction('generateImage', _imageModel, { images });
export const setVideoModel = (model: string) => { _videoModel = model; };
export const getLLMModel = () => _selectedModel;
export const getVideoModel = () => _videoModel;

// ── Generation mode (universal, app-wide): Balanced (cost-effective) / Premium (best).
// Persisted in localStorage so every generation call reads it. User-visible text
// functions switch model by mode; internal functions stay fixed (see MODEL_POLICY).
export type GenMode = 'balanced' | 'premium';
let _genMode: GenMode = (typeof localStorage !== 'undefined' && localStorage.getItem('generation_mode') === 'premium') ? 'premium' : 'balanced';
export const setGenerationMode = (m: GenMode) => { _genMode = m === 'premium' ? 'premium' : 'balanced'; applyMediaMode(_genMode); };
export const getGenerationMode = (): GenMode => _genMode;
// Per-function TEXT model by mode. Only user-visible functions listed here scale; anything
// absent falls back to FUNCTION_MODELS (internal functions stay on the current model —
// the flash-lite cost-down is a separate follow-up pending JSON-adherence validation).
const MODEL_POLICY: Record<string, { balanced: string; premium: string }> = {
  translate:           { balanced: 'deepseek-flash',         premium: 'gemini-3.1-pro-preview' },  // V4.1 (official id; replaced v4-flash: cheaper + higher quality)
  chat:                { balanced: 'gemini-3.6-flash', premium: 'gemini-3.1-pro-preview' },
  quickDefinition:     { balanced: 'gemini-2.5-flash-lite',  premium: 'gemini-3.6-flash' },
  podcastScript:       { balanced: 'gemini-3.6-flash', premium: 'gemini-3.1-pro-preview' },
};
export const resolveModel = (fn?: string, mode: GenMode = _genMode): string =>
  (fn && MODEL_POLICY[fn]?.[mode]) || (fn ? FUNCTION_MODELS[fn] : '') || _selectedModel;

// MEDIA models by mode — image + video switch (video path is chosen from _videoModel:
// dreamina-* → Seedance path, veo-* → Veo path). TTS stays on Gemini flash both modes.
const applyMediaMode = (mode: GenMode) => {
  _imageModel = mode === 'premium' ? 'gemini-3-pro-image-preview' : 'gemini-3.1-flash-image';  // Core = Nano Banana 2 (was NB1; +0.5¢, generation jump)
  _videoModel = mode === 'premium' ? 'veo-3.1-fast-generate-preview' : 'dreamina-seedance-2-0-mini-260615';
  _ttsModel   = 'gemini-3.8-flash-tts'; // Interactions API (generateContent TTS retired; 2.5/3.1 preview shut down 2026-11-17)
};
applyMediaMode(_genMode); // apply the persisted mode's media models on load

// Admin-set model per function — users do NOT choose (the settings picker was removed).
// Edit these to route a function to a different model; pricing (services/pricing.ts)
// charges credits from the chosen model automatically. Translate uses DeepSeek
// (Chinese-optimized). The others stay on gemini-flash until you assign + add keys.
export const FUNCTION_MODELS: Record<string, string> = {
  translate:            'gemini-3.6-flash', // geo-routed: CN → deepseek-v4-pro (set on bootstrap)
  translateFigureText:  'gemini-3.6-flash',
  chat:                 'gemini-3.6-flash',
  analyzeBookStructure: 'gemini-3.6-flash',
  extractChapterText:   'gemini-3.6-flash',
  extractConcepts:      'gemini-3.6-flash',
  podcastScript:        'gemini-3.6-flash',
  videoPrompt:          'gemini-3.6-flash',
  quickDefinition:      'gemini-3.6-flash',
};
export const modelFor = (fn: string): string => FUNCTION_MODELS[fn] || DEFAULT_TEXT_MODEL;
// Direct (non-proxy) provider access is ONLY for a key the user pastes themselves. There is no
// build-time/bundled key fallback — the server key stays server-side behind the /api/gemini proxy.
const getDirectKey = () => _userApiKey || '';
const useProxy = () => !getDirectKey();
const guardResults = () => deliveryChecksEnabled() && useProxy();
const missingAsset = (message:string) => guardResults() ? Object.assign(new Error(message),{status:422}) : new Error(message);
const isGeminiModel = (model?: string) => { const m = model || _selectedModel; return !m.startsWith('gpt-') && !m.startsWith('claude-') && !m.startsWith('deepseek'); };
// gemini-3.x Pro is a reasoning model that ONLY works with thinking (thinkingBudget 0 →
// 400 INVALID_ARGUMENT). Flash/lite allow disabling thinking for speed/cost. So only
// disable thinking for non-pro models; pro keeps its default (dynamic) thinking.
const modelRequiresThinking = (model?: string) => /pro/i.test(model || '');
const isMissingProviderKeyError = (message: string): boolean =>
  message === 'Text option not configured.' || /(?:openai|anthropic)\s+api\s+key\s+not\s+configured/i.test(message);

interface TokenInfo {
  total: number;
  input: number;   // TOTAL prompt tokens (includes any cached prefix)
  output: number;
  cached?: number; // subset of input served from Gemini's implicit context cache (billed at 10%)
}

// Credits charged + real cost are BOTH derived from the model's unit price
// (services/pricing.ts) — so an expensive model costs more credits, and adding a
// model prices itself. The model is logged so per-model margin can be audited.
// For media actions the caller passes the modality model (_ttsModel/_imageModel/
// _videoModel); pricing routes by action and reads chars/seconds/images as needed.
// Count CJK/Kana/Hangul characters — they expand into far more TTS audio tokens per
// character than Latin text, so TTS costing is script-aware (see pricing.ttsCostCents).
export const countCjkChars = (s: string): number =>
  (s.match(/[㐀-鿿豈-﫿぀-ヿ가-힯]/g) || []).length;

// Each operation holds its own immutable context across awaits. A second tab,
// lookup or media module cannot replace the session of an in-flight operation.
const newUsageId = (): string => {
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 15) | 64;
  bytes[8] = (bytes[8] & 63) | 128;
  const hex = Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
  return [hex.slice(0,8),hex.slice(8,12),hex.slice(12,16),hex.slice(16,20),hex.slice(20)].join('-');
};

export const beginUsageSession = (label: string, book = _currentBook) => {
  const id = newUsageId();
  return Object.freeze({ id, session: label + '#' + id, book, mode: _genMode, image: _imageModel, video: _videoModel, speech: _ttsModel });
};
export type UsageSession = ReturnType<typeof beginUsageSession>;
const preparation = (run: UsageSession, label: string) => label + '#' + run.id;

const trackUsage = (action: string, tokens: TokenInfo | number = 0, model?: string, extraUnits?: { chars?: number; cjkChars?: number; seconds?: number; images?: number }, sessionId?: string, usageId?: string) => {
  // A direct, personal-key call has no wallet entry. With server settlement
  // enabled only the server's posted charge can change a displayed balance.
  if (deliveryChecksEnabled()) { notifyWalletChange(); return; }
  if (!useProxy()) return;
  const t: TokenInfo = typeof tokens === 'number'
    ? { total: tokens, input: 0, output: 0 }
    : tokens;
  const m = model || _selectedModel;
  const units = { inTok: t.input, outTok: t.output, cachedTok: t.cached ?? 0, chars: t.input, images: 1, seconds: VIDEO_SECONDS_DEFAULT, ...(extraUnits || {}) };
  const creditsCost = creditsForAction(action, m, units);
  const costCents = costCentsForAction(action, m, units);
  // Optimistically decrement the cached balance so the NEXT credit pre-check reflects this
  // charge instantly (no tier round-trip) — the reason a low-credit user's "not enough" notice
  // now appears immediately even on the boundary action.
  applyLocalCharge(creditsCost);
  const session = sessionId ?? null;
  // Explicit usageId (passed by a caller that also sent it to the worker) lets the worker's Phase-A
  // dual-write dedupe against this client write on the SAME id; otherwise generate a fresh one.
  const uid = usageId || newUsageId();
  getUser().then(user => {
    if (user) logUsage(user.id, action, t.total, costCents, t.input, t.output, creditsCost, m, _currentBook || null, session, uid);
  }).catch(() => {});
};

// Records a zero-credit "this generation was stopped part-way" marker (model='__partial__'), so the
// Credit History can tag the delivered-partial work as e.g. "Audio generation (Partial)". Harmless if
// no batches were charged — the grouping simply has nothing to tag.
export const PARTIAL_MARKER = '__partial__';
export const logGenerationPartial = (action: string, run?: UsageSession) => {
  if (!run || !useProxy()) return;
  const { session, book } = run;
  const usageId = newUsageId();
  getUser().then(user => {
    if (user) logUsage(user.id, action, 0, 0, 0, 0, 0, PARTIAL_MARKER, book || null, session, usageId);
  }).catch(() => {});
};

const extractTokens = (response: any): TokenInfo => {
  const meta = response?.usageMetadata;
  if (!meta) return { total: 0, input: 0, output: 0 };
  const input = meta.promptTokenCount || 0;
  const output = meta.candidatesTokenCount || 0;
  // Implicit-cache hit count: the slice of `input` Gemini served from cache (billed at 10%).
  const cached = meta.cachedContentTokenCount || 0;
  return { total: input + output, input, output, cached };
};

// Keep the existing local estimate and retry behavior in the observation arm.
// The optional validation arm only estimates a charge once it sees an image.
function imageReply(response:any, charge:()=>void, redraw:boolean):string {
  const guarded=guardResults();
  if (!guarded) charge();
  for (const part of response.candidates?.[0]?.content?.parts || []) {
    const image=part?.inlineData;
    if (!image || part.thought) continue;
    if (guarded) {
      if (typeof image.data!=='string' || !image.data.trim() ||
          (image.mimeType && !image.mimeType.startsWith('image/'))) continue;
      charge();
    }
    const mime=((guarded || redraw) && image.mimeType) || 'image/png';
    return `data:${mime};base64,${image.data}`;
  }
  throw missingAsset('No image was generated.');
}

const getAuthHeaders = async (owner?: string): Promise<Record<string, string>> => {
  if (!useProxy()) return {};
  const session = await getSession();
  if (owner !== undefined && owner !== (session?.user?.id ?? ''))
    throw Object.assign(new Error('Account changed. Reopen the book.'), { status: 409 });
  return session?.access_token ? { 'Authorization': `Bearer ${session.access_token}` } : {};
};

// Phase-A metering headers — tell the worker how to record this call's charge (it dedupes on
// usageId, so this is a no-op double vs the client's own write). Reused by getAi() (SDK calls) AND
// the direct media fetches (image / video / seedance). Text tokens come from the response; media
// units (chars/seconds/images) are passed here.
// Diagnostic hints only. The Worker never derives an entitlement or price from these.
type TranslationPurpose = 'page' | 'prefetch' | 'fallback' | 'fragment';
type UsageMeta = { owner?: string; purpose?: TranslationPurpose; usageId?: string; action?: string; model?: string; book?: string; session?: string; chars?: number; cjkChars?: number; seconds?: number; images?: number };
const usageHeaders = (meta?: UsageMeta): Record<string, string> => {
  const h: Record<string, string> = {};
  if (!meta?.usageId) return h;
  h['X-Db-Usage-Id'] = meta.usageId;
  if (meta.action)          h['X-Db-Action']  = meta.action;
  if (meta.model)           h['X-Db-Model']   = meta.model;
  if (meta.book)            h['X-Db-Book']    = encodeURIComponent(meta.book); // may be non-ASCII
  if (meta.purpose)         h['X-Db-Purpose'] = meta.purpose;
  if (meta.session)         h['X-Db-Session'] = meta.session;
  if (meta.chars != null)   h['X-Db-Chars']   = String(meta.chars);
  if (meta.cjkChars != null)h['X-Db-Cjk']     = String(meta.cjkChars);
  if (meta.seconds != null) h['X-Db-Seconds'] = String(meta.seconds);
  if (meta.images != null)  h['X-Db-Images']  = String(meta.images);
  return h;
};

const getAi = async (meta?: UsageMeta) => {
  if (useProxy()) {
    const headers = { ...(await getAuthHeaders(meta?.owner)), ...usageHeaders(meta) };
    return new GoogleGenAI({
      apiKey: 'proxy',
      httpOptions: { baseUrl: `${window.location.origin}/api/gemini`, headers },
    });
  }
  return new GoogleGenAI({ apiKey: getDirectKey() });
};

const callUnifiedLLM = async (params: {
  model?: string;
  contents: any;
  systemInstruction?: string;
  generationConfig?: any;
  creditAction?: string;
  purpose?: TranslationPurpose;
  owner?: string;
  usageId?: string; // one logical translation unit, including transport retries
  book?: string;
  creditSession?: string; // groups this call's charge under a specific credit-history line
  signal?: AbortSignal;   // optional cancellation (used by chat); existing callers omit it
}): Promise<string> => {
  const model = params.model || resolveModel(params.creditAction || 'translate');

  if (isGeminiModel(model)) {
    const usageId = params.usageId || newUsageId();
    const ai = await getAi({ owner: params.owner, usageId, action: params.creditAction || 'translate', model, book: params.book ?? _currentBook, session: params.creditSession, purpose: params.purpose });
    const config: any = {};
    if (params.systemInstruction) config.systemInstruction = params.systemInstruction;
    if (params.generationConfig) Object.assign(config, params.generationConfig);
    if (!modelRequiresThinking(model)) config.thinkingConfig = { thinkingBudget: 0 };
    if (params.signal) config.abortSignal = params.signal;
    const response = await ai.models.generateContent({ model, contents: params.contents, config });
    trackUsage(params.creditAction || 'translate', extractTokens(response), model, undefined, params.creditSession, usageId);
    return response.text || '';
  }

  const llmUsageId = params.usageId || newUsageId();
  const headers = { ...(await getAuthHeaders(params.owner)), ...usageHeaders({ usageId: llmUsageId, action: params.creditAction || 'translate', model, book: params.book ?? _currentBook, session: params.creditSession, purpose: params.purpose }) };
  const res = await fetch('/api/llm/generate', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    signal: params.signal,
    body: JSON.stringify({
      model,
      contents: Array.isArray(params.contents) ? params.contents : [params.contents],
      systemInstruction: params.systemInstruction,
      generationConfig: params.generationConfig,
      creditAction: params.creditAction || 'translate',
    }),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({ error: 'Request failed' }));
    const message = (err as any).error || 'LLM request failed';
    // A 429 is only "insufficient credits" when the body actually says so (the worker's
    // credit gate returns {"error":"Insufficient credits"}). A 429 from the per-user rate
    // limiter or an upstream provider quota is NOT a credit problem — surface it as a
    // retryable "service busy" instead of the misleading (silent) credit prompt.
    if (/insufficient credits/i.test(message)) throw new Error(INSUFFICIENT_CREDITS);
    if (res.status === 429) throw new Error('The AI service is busy right now — please wait a moment and try again.');
    if (model !== DEFAULT_TEXT_MODEL && isMissingProviderKeyError(message)) {
      console.warn('Using the default text option.');
      return callUnifiedLLM({ ...params, model: DEFAULT_TEXT_MODEL });
    }
    if (!guardResults()) throw new Error(message);
    throw Object.assign(new Error(message),{status:res.status});
  }
  const data = await res.json() as any;
  const usage = data.usage || {};
  trackUsage(params.creditAction || 'translate', {
    total: usage.total_tokens || 0,
    input: usage.prompt_tokens || 0,
    output: usage.completion_tokens || 0,
    cached: usage.cached_tokens ?? 0,
  }, model, undefined, params.creditSession, llmUsageId);
  return data.text || '';
};

export const cleanGenAiText = (text: string): string => {
  if (!text) return "";
  let cleaned = text.replace(/^(Below|Here|Following|This) is the (translation|text).*?:/gi, '');
  cleaned = cleaned.replace(/^(以下是|这是).*(翻译|内容).*?：/gi, '');
  return cleaned
    .replace(/\*\*/g, '')
    .replace(/\*/g, '')
    .replace(/`/g, '')
    .replace(/^#+\s/gm, '') 
    .trim();
};

const withRetry = async <T>(fn: () => Promise<T>, retries = 3, delay = 2000, signal?: AbortSignal): Promise<T> => {
  if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
  try {
    return await fn();
  } catch (error: any) {
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    const code = error.status || error.response?.status || error.code || 500;
    if (code === 503 && useProxy() && isLegacyUploadPause(error.message)) throw new BookUploadPausedError();
    const message = (error.message || JSON.stringify(error)).toLowerCase();

    // A credit rejection is terminal — retrying can't help and just stalls the UI (a 429 is
    // otherwise "retryable"). Surface it immediately as the insufficient-credits sentinel.
    if (message.includes('insufficient credits') || message.includes('insufficient_credits')) {
      throw new Error(INSUFFICIENT_CREDITS);
    }

    // Never redispatch an ambiguous response. Transport failure can arrive
    // after dispatch, even when the browser has no response or HTTP status.
    if (deliveryChecksEnabled() && (error?.name === 'AbortError' ||
        ![429, 503].includes(Number(error?.status ?? error?.response?.status ?? error?.code)))) throw error;
    console.warn('Generation attempt failed',code,retries);

    const isRetryable = 
      code === 429 || 
      code === 500 || 
      code === 503 || 
      code === 504 ||
      message.includes('overloaded') ||
      message.includes('quota') || 
      message.includes('internal server error') ||
      message.includes('server error') ||
      message.includes('deadline') ||
      message.includes('timeout') ||
      message.includes('unavailable') ||
      message.includes('fetch failed');

    if (retries > 0 && isRetryable) {
      const nextDelay = delay * 2;
      console.log(`Retrying in ${delay}ms...`);
      await new Promise((resolve, reject) => {
          const timeout = setTimeout(resolve, delay);
          if (signal) {
              signal.addEventListener('abort', () => {
                  clearTimeout(timeout);
                  reject(new DOMException('Aborted', 'AbortError'));
              });
          }
      });
      return withRetry(fn, retries - 1, nextDelay, signal);
    }
    throw error;
  }
};

const getFilePart = (file: FileContext): Part => {
  if (file.isText) {
    // Limit to ~2M chars (safe for Gemini 1.5/Pro context window)
    const LIMIT = 2000000;
    const content = file.content.length > LIMIT ? file.content.substring(0, LIMIT) + "\n...[Content Truncated]..." : file.content;
    return { text: content };
  }
  return { inlineData: { mimeType: file.mimeType, data: file.content } };
};

const getStructureFilePart = (file: FileContext): Part => {
  if (!file.isText) return getFilePart(file);
  return { text: buildStructureAnalysisText(file.content) };
};

// Chapter-scoped context for per-chapter generations (concept extraction, video prompt). These
// ask the model about ONE chapter, so sending the whole book is wasted context (~47 credits each).
// Send just this chapter's text when we can slice it; fall back to the full file otherwise.
const getChapterPart = (file: FileContext, chapter: Chapter): Part => {
  try {
    if (file.isText && file.content) {
      const t = extractChapterFromSource(file.content, chapter);
      if (t && t.trim().length > 0) return { text: t };
    }
  } catch {}
  return getFilePart(file);
};

// Guard: a failed/empty download (e.g. a proxy error JSON ~32 bytes, or a missing URL) must never
// be returned/saved as a "video". Reject anything that isn't a real binary blob so the caller fails
// the generation instead of persisting a broken file.
const assertVideoBlob = async (response: Response): Promise<Blob> => {
  if (!response.ok) throw new Error('Video download failed');
  const blob = await response.blob();
  if (blob.size < 1024 || /application\/json|text\//i.test(blob.type)) throw new Error('Video download returned no data');
  return blob;
};

// On-demand figure translation: read the text baked INTO a figure image (diagram labels, captions)
// and translate each, returning normalized bounding boxes so the reader can overlay the translations.
export const translateFigureText = async (
  imageBase64: string,
  mimeType: string,
  targetLanguage: string,
  signal?: AbortSignal,
): Promise<{ box: [number, number, number, number]; original: string; translated: string }[]> => {
  const usageId = newUsageId();
  const run = beginUsageSession('Figure translation');
  try {
    return await withRetry(async () => {
      const ai = await getAi({ usageId, action: 'translateFigureText', model: 'gemini-3.6-flash', book: run.book, session: run.session });
      const response = await ai.models.generateContent({
        model: 'gemini-3.6-flash',
        contents: {
          parts: [
            { inlineData: { mimeType: mimeType?.startsWith('image/') ? mimeType : 'image/jpeg', data: imageBase64 } },
            { text: pref('figureLabels', { lang: targetLanguage }) },
          ],
        },
        config: {
          responseMimeType: 'application/json',
          thinkingConfig: { thinkingBudget: 0 },
          abortSignal: signal,
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              labels: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    box: { type: Type.ARRAY, items: { type: Type.NUMBER } },
                    original: { type: Type.STRING },
                    translated: { type: Type.STRING },
                  },
                  required: ['box', 'translated'],
                },
              },
            },
            required: ['labels'],
          },
        },
      });
      trackUsage('translateFigureText', extractTokens(response), 'gemini-3.6-flash', undefined, run.session, usageId);
      const raw = response.text;
      if (!raw) return [];
      const data = safeJsonParse<{ labels?: any[] }>(raw);
      const arr = Array.isArray(data?.labels) ? data.labels : [];
      return arr
        .filter(d => Array.isArray(d.box) && d.box.length === 4 && typeof d.translated === 'string' && d.translated.trim())
        .map(d => ({ box: d.box.map(Number) as [number, number, number, number], original: String(d.original ?? ''), translated: String(d.translated) }));
    }, 3, 2000, signal);
  } catch (e) {
    // Propagate the real reason (credit block / API error) so the UI surfaces it rather than
    // silently reverting. A genuine "no text found" still returns [] from the normal path above.
    throw e;
  }
};

// On-demand FULL redraw: hand the figure to the image model and ask it to reproduce the diagram
// identically but with all text translated. Returns a data URL, or null on failure/no image.
// Image models emit only a fixed set of aspect ratios; pick the one closest to the figure's real shape.
const IMG_RATIOS: [string, number][] = [['1:1', 1], ['2:3', 2 / 3], ['3:2', 3 / 2], ['3:4', 3 / 4], ['4:3', 4 / 3], ['4:5', 4 / 5], ['5:4', 5 / 4], ['9:16', 9 / 16], ['16:9', 16 / 9], ['21:9', 21 / 9]];
const closestRatio = (w: number, h: number): string => {
  const r = w / h;
  return IMG_RATIOS.reduce((best, cur) => Math.abs(cur[1] - r) < Math.abs(best[1] - r) ? cur : best)[0];
};

export const redrawFigureTranslated = async (
  imageBase64: string,
  mimeType: string,
  targetLanguage: string,
  signal?: AbortSignal,
  width?: number,
  height?: number,
): Promise<string | null> => {
  const ratio = width && height ? closestRatio(width, height) : undefined;
  const usageId = newUsageId();
  const run = beginUsageSession('Figure redraw');
  try {
    return await withRetry(async () => {
      const ai = await getAi({ usageId, action: 'redrawFigureTranslated', model: FIGURE_REDRAW_MODEL, book: run.book, session: run.session, images: 1 });
      const response = await ai.models.generateContent({
        model: FIGURE_REDRAW_MODEL,
        contents: {
          parts: [
            { inlineData: { mimeType: mimeType?.startsWith('image/') ? mimeType : 'image/jpeg', data: imageBase64 } },
            { text: pref('figureRedraw', { lang: targetLanguage, width, height }) },
          ],
        },
        config: { abortSignal: signal, ...(ratio ? { imageConfig: { aspectRatio: ratio } } : {}) } as any,
      });
      return imageReply(response, () => trackUsage('redrawFigureTranslated', extractTokens(response), FIGURE_REDRAW_MODEL, undefined, run.session, usageId),true);
    }, 3, 2000, signal);
  } catch (e) {
    // Propagate the real reason (credit block, API/model error, empty response) so the UI can show it
    // instead of a silent revert. Abort is handled by the caller's signal check.
    throw e;
  }
};

export const analyzeBookStructure = async (file: FileContext): Promise<BookStructure> => {
  const usageId = newUsageId();
  const run = beginUsageSession('Book analysis');
  try {
    return await withRetry(async () => {
      const ai = await getAi({ usageId, action: 'analyzeBookStructure', model: 'gemini-3.6-flash', book: run.book, session: run.session });

      // Switched to gemini-3.6-flash to prevent 429 Resource Exhausted errors on Pro quota
      const response = await ai.models.generateContent({
        model: "gemini-3.6-flash",
        contents: {
          parts: [
            getStructureFilePart(file),
            { text: pref('docStructure') }
          ]
        },
        config: {
          systemInstruction: pref('docStructureSys'),
          responseMimeType: "application/json",
          thinkingConfig: { thinkingBudget: 0 },
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              title: { type: Type.STRING },
              author: { type: Type.STRING },
              chapters: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    id: { type: Type.INTEGER },
                    title: { type: Type.STRING },
                    description: { type: Type.STRING },
                    sourceHeading: { type: Type.STRING },
                    pageStart: { type: Type.INTEGER },
                    pageEnd: { type: Type.INTEGER }
                  },
                  required: ["id", "title"]
                },
              }
            },
            required: ["title", "author", "chapters"]
          }
        }
      });

      trackUsage('analyzeBookStructure', extractTokens(response), 'gemini-3.6-flash', undefined, run.session, usageId);
      if (!response.text) throw new Error("Empty response from model");

      const data = safeJsonParse<any>(response.text);

      const chapters = Array.isArray(data.chapters) ? data.chapters.map((c: any, i: number) => ({
        id: c.id || i + 1,
        title: c.title || `Chapter ${i + 1}`,
        description: c.description || "",
        sourceHeading: typeof c.sourceHeading === 'string' ? c.sourceHeading : undefined,
        pageStart: typeof c.pageStart === 'number' ? c.pageStart : undefined,
        pageEnd: typeof c.pageEnd === 'number' ? c.pageEnd : undefined
      })).filter((chapter: Chapter) =>
        isReadableChapterTitle(chapter.title) &&
        isReadableChapterTitle(chapter.sourceHeading || chapter.title)
      ).map((chapter: Chapter, index: number) => ({
        ...chapter,
        id: index + 1,
      })) : [];

      if (chapters.length === 0 && file.isText && file.content?.trim()) {
        const fallback = buildLocalTextStructure(file.content);
        return {
          ...fallback,
          title: data.title || fallback.title,
          author: data.author || fallback.author,
        };
      }

      return {
        title: data.title || "Untitled Document",
        author: data.author || "Unknown Author",
        chapters: chapters,
        id: crypto.randomUUID(),
        bookmarks: []
      } as BookStructure;
    });
  } catch (error: any) {
    const status = error?.status || error?.response?.status || error?.code;
    const message = error?.message || JSON.stringify(error);
    const canFallback =
      file.isText &&
      file.content?.trim() &&
      (status === 400 || /invalid argument|request contains an invalid argument|request.*too large|payload|too many tokens/i.test(message));

    if (canFallback) {
      console.warn('Structure analysis request failed; using local text heading fallback.', error);
      return buildLocalTextStructure(file.content);
    }
    throw error;
  }
};

export const translateSentences = async (
  sentences: string[], targetLanguage: string, sessionId?: string, prefetch = false,
  view?: {
    run: UsageSession;
    owner?: string;
    current: () => boolean;
    delivered: (source:string, translation:string) => void;
  },
): Promise<string[]> => {
  const guarded = deliveryChecksEnabled();
  if (sentences.length === 0 || (guarded && prefetch)) return [];
  const creditSession = sessionId || view?.run.session || 'Translation#' + newUsageId();
  const context = { creditSession, book: view?.run.book ?? _currentBook,
    model: resolveModel('translate', view?.run.mode), owner: guarded ? view?.owner : undefined };
  const checkView = () => {
    if (guarded && view && !view.current()) throw new DOMException('Aborted', 'AbortError');
  };
  const batchSize = 10;
  const results: string[] = [];
  const SEGMENT_ID_PREFIX = 'DBSEG';
  const NAME_TOKEN_PREFIX = 'DBNAME';
  const isLongSemicolonList = (sentence: string): boolean => {
    const semicolons = (sentence.match(/;/g) || []).length;
    return semicolons >= 6 && sentence.length >= 240;
  };

  const protectNameListItems = (sentence: string): { text: string; names: string[] } => {
    const names: string[] = [];
    const protect = (value: string): string => {
      const token = `[[${NAME_TOKEN_PREFIX}_${names.length}]]`;
      names.push(value.trim());
      return token;
    };

    const text = sentence
      .split(/(;)/)
      .map((part, index, parts) => {
        if (part === ';') return part;
        const previous = index > 0 ? parts[index - 1] : '';
        const next = index < parts.length - 1 ? parts[index + 1] : '';
        const trimmed = part.trim();
        if (!trimmed || next !== ';') return part;

        const prefixMatch = trimmed.match(/^(.*?\b(?:of|and|to)\s+)([A-Z][\p{L}.'-]*(?:\s+[A-Z][\p{L}.'-]*)*(?:,\s*(?:Jr\.?|Sr\.?|I{2,4}|IV|V))?)$/u);
        if (prefixMatch && !previous) {
          return part.replace(prefixMatch[2], protect(prefixMatch[2]));
        }

        const looksLikeNameItem =
          /^[A-Z][\p{L}.'-]*(?:,\s*[A-Z][\p{L}.'-]*)?(?:\s+(?:and\s+)?[A-Z][\p{L}.'-]*)*(?:,\s*(?:Jr\.?|Sr\.?|I{2,4}|IV|V))?$/u.test(trimmed) &&
          !/\b(?:and|or|but|who|which|that|with|without|because|while|when|where|helped|acknowledge|acknowledgments?)\b/iu.test(trimmed);
        return looksLikeNameItem ? part.replace(trimmed, protect(trimmed)) : part;
      })
      .join('');

    return { text, names };
  };

  const isNameListItem = (value: string): boolean => {
    const trimmed = value.trim().replace(/\.$/, '');
    if (!trimmed) return false;
    return /^[A-Z][\p{L}.'-]*(?:,\s*[A-Z][\p{L}.'-]*)?(?:\s+(?:and\s+)?[A-Z][\p{L}.'-]*)*(?:,\s*(?:Jr\.?|Sr\.?|I{2,4}|IV|V))?$/u.test(trimmed) &&
      !/\b(?:who|which|that|with|without|because|while|when|where|helped|acknowledge|acknowledgments?|friendship|families)\b/iu.test(trimmed);
  };

  const fragments = new Map<string, { id:string; result?:string }>();
  const translateShortFragment = async (fragment: string): Promise<string> => {
    checkView();
    const part = fragments.get(fragment) ?? { id:newUsageId() };
    if (part.result) return part.result;
    if (guarded) fragments.set(fragment, part);
    const text = await callUnifiedLLM({
      contents: {
        parts: [{ text: pref('phrase', { lang: targetLanguage, fragment }) }]
      },
      creditAction: 'translate',
      ...context, usageId: part.id, purpose: prefetch ? 'prefetch' : 'fragment',
    });
    part.result = cleanGenAiText(text || '').trim();
    return part.result;
  };

  const translateNameListPassage = async (sentence: string): Promise<string | null> => {
    const parts = sentence.split(';');
    if (parts.length < 7) return null;

    const first = parts[0].trim();
    const firstNameMatch = first.match(/^(.*?\b(?:of|to|for)\s+)([A-Z][\p{L}.'-]*(?:\s+[A-Z][\p{L}.'-]*)*(?:,\s*(?:Jr\.?|Sr\.?|I{2,4}|IV|V))?)$/u);
    if (!firstNameMatch) return null;

    const prefix = firstNameMatch[1].trim();
    const names = [firstNameMatch[2].trim()];
    let tail = '';

    for (const rawPart of parts.slice(1)) {
      const trimmed = rawPart.trim();
      if (!trimmed) continue;
      const isFinal = /\.$/.test(trimmed);
      const withoutFinalPeriod = trimmed.replace(/\.$/, '').trim();
      const finalFamilyMatch = withoutFinalPeriod.match(/^and\s+our\s+families$/iu);
      if (finalFamilyMatch) {
        tail = 'and our families';
        continue;
      }
      if (!isNameListItem(withoutFinalPeriod)) return null;
      names.push(withoutFinalPeriod);
      if (isFinal) tail = '';
    }

    const translatedPrefix = await translateShortFragment(prefix);
    const translatedTail = tail ? await translateShortFragment(tail) : '';
    const separator = /Chinese|Japanese|Korean/i.test(targetLanguage) ? '；' : '; ';
    const finalSeparator = /Chinese|Japanese|Korean/i.test(targetLanguage) ? '以及' : ' and ';
    const namesText = names.join(separator);
    const finalText = translatedTail
      ? `${namesText}${finalSeparator}${translatedTail}`
      : namesText;
    return `${translatedPrefix} ${finalText}.`.replace(/\s+([。.!?])/g, '$1').trim();
  };

  const restoreProtectedNames = (text: string, names: string[]): string => {
    // The model sometimes mangles a placeholder (drops the underscore → "[[DBNAME0]]", adds spaces,
    // or changes case), so match tolerantly by the captured index rather than an exact token string.
    let result = text.replace(
      new RegExp(`\\[\\[\\s*${NAME_TOKEN_PREFIX}[_\\s]*(\\d+)\\s*\\]\\]`, 'gi'),
      (_m, idx) => { const name = names[Number(idx)]; return name !== undefined ? name : ''; },
    );
    // Final safety net: strip any DBNAME placeholder mangled beyond an index match, so a raw token
    // never renders literally in the reader.
    result = result.replace(new RegExp(`\\[\\[\\s*${NAME_TOKEN_PREFIX}[^\\]]*\\]\\]`, 'gi'), '');
    return result;
  };

  const buildSegmentId = (absoluteIndex: number): string => `${SEGMENT_ID_PREFIX}_${absoluteIndex.toString().padStart(4, '0')}`;

  const translateSinglePassage = async (sentence: string, usageId:string|undefined, fallback = false): Promise<string> => {
    checkView();
    const deterministicListTranslation = await translateNameListPassage(sentence);
    if (deterministicListTranslation) return deterministicListTranslation;

    const protectedPassage = protectNameListItems(sentence);
    const text = await callUnifiedLLM({
      contents: {
        parts: [{ text: pref('passage', { lang: targetLanguage, tokenPrefix: NAME_TOKEN_PREFIX, passage: protectedPassage.text }) }]
      },
      creditAction: 'translate',
      ...context, usageId, purpose: prefetch ? 'prefetch' : fallback ? 'fallback' : 'page',
    });
    return restoreProtectedNames(cleanGenAiText(text || '').trim(), protectedPassage.names);
  };

  for (let i = 0; i < sentences.length;) {
    if (isLongSemicolonList(sentences[i])) {
      const passageId=guarded ? newUsageId() : undefined;
      const translated = await withRetry(() => translateSinglePassage(sentences[i],passageId));
      if (guarded) view?.delivered(sentences[i], translated);
      results.push(translated);
      i += 1;
      continue;
    }

    const batch: { id: string; text: string }[] = [];
    while (i < sentences.length && batch.length < batchSize && !isLongSemicolonList(sentences[i])) {
      batch.push({ id: buildSegmentId(i), text: sentences[i] });
      i += 1;
    }

    const batchId=guarded ? newUsageId() : undefined;
    const segmentIds=new Map<string,string>();
    const batchResult = await translateBatch(batch,async () => {
      checkView();
      const text = await callUnifiedLLM({
        contents: {
          parts: [{ text: pref('segments', { lang: targetLanguage, count: batch.length, batchJson: JSON.stringify(batch) }) }]
        },
        creditAction: 'translate',
        ...context, usageId: batchId, purpose: prefetch ? 'prefetch' : 'page',
        generationConfig: {
          responseMimeType: "application/json",
          responseSchema: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                id: { type: Type.STRING },
                translation: { type: Type.STRING }
              },
              required: ['id', 'translation']
            }
          }
        }
      });
      return safeJsonParse<unknown>(text || "[]");
    },item=>{
      if (guarded && !segmentIds.has(item.id)) segmentIds.set(item.id,newUsageId());
      return translateSinglePassage(item.text,segmentIds.get(item.id),true);
    },withRetry,guarded,view?.delivered);
    results.push(...batchResult);
    if (i < sentences.length) {
        await new Promise(r => setTimeout(r, 200));
    }
  }
  return results;
};

export const extractChapterText = async (file: FileContext, chapter: Chapter, allChapters?: Chapter[]): Promise<string> => {
  if (!file.isText || !file.content) {
    throw new Error("AudioBook requires locally extracted source text. Re-upload the file so DecodEbook can extract verbatim text.");
  }
  if (file.sourceKind === 'pdf' && file.sourceExtractorVersion !== PDF_TEXT_EXTRACTION_VERSION) {
    throw new Error("This PDF was extracted by an older text engine that discarded paragraph boundaries. Re-upload the PDF so DecodEbook can preserve paragraph breaks from the original layout.");
  }

  const local = extractChapterFromSource(file.content, chapter, allChapters);
  if (local && local.length > 0) return local;

  throw new Error(`Could not locate the verbatim text for "${chapter.title}" in the extracted source. Try a text-based EPUB/TXT, or check that the detected chapter titles match the book.`);
};

// Script models (e.g. gemini-3.6-flash) occasionally omit the FIRST "Host:" label despite the
// prompt. The dialogue parser skips any line without a host prefix, so a label-less opening line both
// renders bare AND is dropped from the audio. host1 always opens, so default a label-less first line to
// it. Only the FIRST line is inferred (a mid-script label-less line is ambiguous → left to the parser).
const ensureFirstSpeakerLabeled = (script: string, host1: string, host2: string): string => {
  const lines = script.split('\n');
  for (let i = 0; i < lines.length; i++) {
    if (!lines[i].trim()) continue;
    const bare = lines[i].replace(/\*\*/g, '');
    if (!new RegExp(`^\\s*(?:${host1}|${host2})\\s*:`, 'i').test(bare)) {
      lines[i] = `${host1}: ${lines[i].trim()}`;
    }
    break; // first non-empty line only
  }
  return lines.join('\n');
};

export const generatePodcastAudio = async (
  file: FileContext,
  chapter: Chapter,
  tone: string = 'Engaging',
  hosts: { host1: string, voice1: string, desc1?: string, host2: string, voice2: string, desc2?: string },
  language: string = 'English',
  onPhase?: (phase: 'script' | 'audio') => void,
  // RESUME support (all optional → caller owns the cache; gemini stays decoupled from fileCache):
  //  signal      → STOP cancels the wait and stops scheduling new TTS lines
  //  lineCache   → reuse a previously-synthesized line (no charge) / persist each completed line
  //  cachedScript→ on resume, reuse the already-paid script so the dialogue (and line keys) match
  //  onScript    → emit the fresh script immediately so the caller can cache it before line TTS
  //  onProgress  → (done,total) for the RESUME/pending label
  opts?: {
    signal?: AbortSignal;
    onProgress?: (done: number, total: number) => void;
    lineCache?: { get: (voice: string, text: string) => Promise<string | null>; set: (voice: string, text: string, b64: string) => Promise<void> | void };
    run?: UsageSession;
    cachedScript?: { script: string; episodeTitle: string };
    onScript?: (script: string, episodeTitle: string) => Promise<void> | void;
  }
): Promise<{ audio: string; script: string; episodeTitle: string }> => {
  const run = opts?.run ?? beginUsageSession('Audio generation');
  const scriptSession = preparation(run, 'Podcast script');
  let parsedResponse: { script: string, episodeTitle: string };
  if (opts?.cachedScript?.script) {
    parsedResponse = { ...opts.cachedScript }; // RESUME: reuse the already-paid script (same dialogue → line cache keys match)
    parsedResponse.script = ensureFirstSpeakerLabeled(parsedResponse.script, hosts.host1, hosts.host2); // also fix a pre-fix cached script
  } else {
    onPhase?.('script');
    const scriptModel = resolveModel('podcastScript',run.mode);
    const usageId = newUsageId();
    const scriptResponse = await withRetry(async () => {
      const ai = await getAi({ usageId, action: 'podcastScript', model: scriptModel, book: run.book, session: scriptSession });
      return ai.models.generateContent({
        model: scriptModel,
        contents: {
          parts: [
            getChapterPart(file, chapter), // only THIS chapter — not the whole book (the podcast is per-chapter); huge saving on large books
            { text: pref('podcastScript', { tone, lang: language, title: chapter.title, host1: hosts.host1, host2: hosts.host2, desc1: hosts.desc1, desc2: hosts.desc2 }) }
          ]
        },
        config: {
          responseMimeType: "application/json",
          ...(modelRequiresThinking(scriptModel) ? {} : { thinkingConfig: { thinkingBudget: 0 } }),
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              episodeTitle: { type: Type.STRING },
              script: { type: Type.STRING }
            },
            required: ["episodeTitle", "script"]
          }
        }
      });
    }, 3, 2000, opts?.signal);
    trackUsage('podcastScript', extractTokens(scriptResponse), scriptModel, undefined, scriptSession, usageId);
    parsedResponse = safeJsonParse<{ script: string, episodeTitle: string }>(scriptResponse.text || "{}");
    if (!parsedResponse.script) throw new Error("Script generation failed");
    parsedResponse.script = ensureFirstSpeakerLabeled(parsedResponse.script, hosts.host1, hosts.host2); // model sometimes drops the first "Alex:"
    await opts?.onScript?.(parsedResponse.script, parsedResponse.episodeTitle); // cache the fresh (normalized) script NOW so a partial stop can resume
  }

  // Parse script into speaker/text lines
  const cleanedLines = parsedResponse.script
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .split('\n')
    .filter((l: string) => l.trim().length > 0);

  const voiceMap: Record<string, string> = {
    [hosts.host1.toLowerCase()]: hosts.voice1,
    [hosts.host2.toLowerCase()]: hosts.voice2,
  };

  const dialogueLines: { speaker: string; text: string; voice: string }[] = [];
  for (const line of cleanedLines) {
    const m = line.match(new RegExp(`^\\s*(?:${hosts.host1}|${hosts.host2})\\s*:\\s*`, 'i'));
    if (!m) continue;
    const rawName = m[0].replace(/:\s*$/, '').trim();
    const voice = voiceMap[rawName.toLowerCase()] || hosts.voice1;
    const text = line.substring(m[0].length).trim();
    if (text) dialogueLines.push({ speaker: rawName, text, voice });
  }

  if (dialogueLines.length === 0) throw new Error("No dialogue lines parsed from script");

  onPhase?.('audio');
  // Per-line single-speaker TTS — each line locked to its voice. Cache-first per line so a STOP +
  // re-run RESUMES: finished lines are reused (no re-charge) and only the missing ones synthesize.
  const BATCH_SIZE = 3;
  const total = dialogueLines.length;
  const audioChunks: string[] = new Array(total);
  let done = 0;
  opts?.onProgress?.(0, total);
  const lineAudio = shareBatch<string>();
  const stopped = () => !!opts?.signal?.aborted;
  await runBatches(dialogueLines, BATCH_SIZE, async (line, idx) => {
    const audio = await lineAudio(JSON.stringify([line.voice,line.text]), async () => {
      const cached = await opts?.lineCache?.get(line.voice, line.text).catch(() => null);
      if (cached) return cached;
      if (stopped()) throw new DOMException('Aborted','AbortError');
      const result = await generateSpeech(line.text, line.voice, opts?.signal, run);
      await opts?.lineCache?.set(line.voice, line.text, result);
      return result;
    });
    audioChunks[idx] = audio;
    done++;
    opts?.onProgress?.(done, total);
  }, stopped);
  if (stopped()) throw new DOMException('Aborted','AbortError');

  // Normalize each segment individually, then concatenate
  const TARGET_PEAK = 0.9 * 32767;
  const normalizedSegments: Uint8Array[] = [];
  for (const b64 of audioChunks) {
    const raw = window.atob(b64);
    const sampleCount = Math.floor(raw.length / 2);
    const samples = new Int16Array(sampleCount);
    for (let i = 0; i < sampleCount; i++) {
      samples[i] = raw.charCodeAt(i * 2) | (raw.charCodeAt(i * 2 + 1) << 8);
    }
    let peak = 0;
    for (let i = 0; i < sampleCount; i++) {
      const abs = Math.abs(samples[i]);
      if (abs > peak) peak = abs;
    }
    if (peak > 0 && peak < 16384) {
      const gain = TARGET_PEAK / peak;
      for (let i = 0; i < sampleCount; i++) {
        samples[i] = Math.max(-32768, Math.min(32767, Math.round(samples[i] * gain)));
      }
    }
    normalizedSegments.push(new Uint8Array(samples.buffer));
  }

  const totalLen = normalizedSegments.reduce((acc, s) => acc + s.length, 0);
  const combined = new Uint8Array(totalLen);
  let offset = 0;
  for (const seg of normalizedSegments) {
    combined.set(seg, offset);
    offset += seg.length;
  }
  let binary = '';
  const CHUNK = 8192;
  for (let i = 0; i < combined.length; i += CHUNK) {
    binary += String.fromCharCode(...combined.subarray(i, i + CHUNK));
  }
  const finalAudio = window.btoa(binary);

  // NOTE: the podcast audio is billed by the per-line generateSpeech('tts') calls above (each is a
  // real TTS API call). The old aggregate trackUsage('podcastAudio') here double-charged the same
  // dialogue, so it's removed.
  return { audio: finalAudio, script: parsedResponse.script, episodeTitle: parsedResponse.episodeTitle };
};

export const extractConcepts = async (file: FileContext, chapter: Chapter, run = beginUsageSession('Concept extraction')): Promise<Concept[]> => {
  const usageId = newUsageId();
  const session = preparation(run, 'Concept extraction');
  return withRetry(async () => {
    const ai = await getAi({ usageId, action: 'extractConcepts', model: 'gemini-3.6-flash', book: run.book, session });
    const response = await ai.models.generateContent({
      model: "gemini-3.6-flash",
      contents: {
        parts: [
          getChapterPart(file, chapter),
          { text: pref('concepts', { title: chapter.title }) }
        ]
      },
      config: {
        responseMimeType: "application/json",
        thinkingConfig: { thinkingBudget: 0 },
        responseSchema: {
          type: Type.ARRAY,
          items: {
            type: Type.OBJECT,
            properties: {
              term: { type: Type.STRING },
              definition: { type: Type.STRING },
              visualPrompt: { type: Type.STRING }
            },
            required: ["term", "definition", "visualPrompt"]
          }
        }
      }
    });
    trackUsage('extractConcepts', extractTokens(response), 'gemini-3.6-flash', undefined, session, usageId);
    return safeJsonParse<Concept[]>(response.text || "[]");
  });
};

const isFalImageModel = (model: string) => model.startsWith('fal-ai/');

export const generateConceptImage = async (visualPrompt: string, style: string = 'Digital Art', aspectRatio: string = '1:1', run = beginUsageSession('Image generation')): Promise<string> => {
  const usageId = newUsageId();
  if (isFalImageModel(run.image)) {
    return withRetry(async () => {
      const authHeaders = await getAuthHeaders();
      const billing = usageHeaders({ usageId, action: 'generateImage', model: run.image, images: 1,
        book: run.book, session: run.session });
      const res = await fetch('/api/fal/image', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...authHeaders, ...billing },
        body: JSON.stringify({
          model: run.image,
          prompt: `${style} style: ${visualPrompt}`,
          aspect_ratio: aspectRatio,
          resolution: '2K',
        }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({ error: 'Image generation failed' }));
        const message = (err as any).error || 'Image generation failed.';
        if (/insufficient credits/i.test(message)) throw new Error(INSUFFICIENT_CREDITS);
        if (res.status === 429) throw new Error('The AI service is busy right now — please wait a moment and try again.');
        throw new Error(message);
      }
      const data = await res.json() as any;
      if (guardResults() && !data?.imageUrl) throw missingAsset('No image was generated.');
      trackUsage('generateImage', 0, run.image, { images: 1 }, run.session, usageId);
      return data.imageUrl;
    });
  }

  if (typeof (window as any).aistudio !== 'undefined') {
    const hasKey = await (window as any).aistudio.hasSelectedApiKey();
    if (!hasKey) await (window as any).aistudio.openSelectKey();
  }

  return withRetry(async () => {
    const ai = await getAi({ usageId, action: 'generateImage', model: run.image, book: run.book, session: run.session, images: 1 });
    const response = await ai.models.generateContent({
      model: run.image,
      contents: { parts: [{ text: `${style} style: ${visualPrompt}` }] },
      config: {
          imageConfig: {
              aspectRatio: aspectRatio as any,
              imageSize: '4K'
          }
      }
    });
    return imageReply(response, () => trackUsage('generateImage', extractTokens(response), run.image, undefined, usageId),false);
  });
};


export const translateDictionary = async (entries: DictionaryEntry[], targetLanguage: string): Promise<DictionaryEntry[]> => {
  if (entries.length === 0) return [];
  const charge = { usageId: newUsageId(), creditSession: beginUsageSession('Translation').session, book: _currentBook, model: resolveModel('translate') };
  return withRetry(async () => {
    const text = await callUnifiedLLM({ ...charge,
      contents: {
        parts: [{ text: `Translate the following dictionary entries to ${targetLanguage}. Return JSON array.\n\nEntries: ${JSON.stringify(entries)}` }]
      },
      generationConfig: {
        responseMimeType: "application/json",
        responseSchema: {
          type: Type.ARRAY,
          items: {
            type: Type.OBJECT,
            properties: {
              word: { type: Type.STRING },
              context: { type: Type.STRING },
              definition: { type: Type.STRING }
            },
            required: ["word", "context", "definition"]
          }
        }
      }
    });
    return safeJsonParse<DictionaryEntry[]>(text || "[]");
  });
};

// TTS uses Gemini flash TTS in BOTH modes.
// ── Gemini 3.8 TTS via the Interactions API ──────────────────────────────────────────────────────
// The legacy generateContent TTS path is retired (all 2.5/3.1-preview TTS models shut down 2026-11-17).
// gemini-3.8-flash-tts is served by POST /v1beta/interactions. We ask for headerless PCM (audio/l16)
// and, defensively, strip a RIFF/WAV header if the preview API hands back a full WAV — so this ALWAYS
// returns raw 24 kHz PCM base64, exactly what every caller already wraps with pcmToWav (no caller change).
const TTS_INTERACTIONS_PATH = '/v1beta/interactions';

// Decode ONE base64 audio block to raw PCM bytes, stripping a RIFF/WAV header if present.
const pcmBytesFromAudioBase64 = (b64: string): Uint8Array => {
  const bin = atob(b64);
  const n = bin.length;
  let start = 0, end = n;
  if (n >= 12 && bin.slice(0, 4) === 'RIFF' && bin.slice(8, 12) === 'WAVE') {
    let off = 12;
    while (off + 8 <= n) {
      const id = bin.slice(off, off + 4);
      const size = bin.charCodeAt(off + 4) | (bin.charCodeAt(off + 5) << 8) | (bin.charCodeAt(off + 6) << 16) | (bin.charCodeAt(off + 7) << 24);
      if (id === 'data') { start = off + 8; end = Math.min(n, off + 8 + size); break; }
      off += 8 + size + (size & 1); // chunks are word-aligned
    }
  }
  const out = new Uint8Array(end - start);
  for (let i = start; i < end; i++) out[i - start] = bin.charCodeAt(i);
  return out;
};

// 3.8 Interactions returns audio across `steps[].content[].data` blocks (one per generated chunk), and
// `output_audio.data` is ONLY THE LAST block. Preferring it truncated every multi-sentence TTS batch to
// its final sentence (dropping the rest + wrecking the reader timings; a single word worked because it's
// one block). Concatenate EVERY audio block's PCM, in order, into one raw-PCM base64.
const extractInteractionPcmBase64 = (data: any): string | null => {
  const blocks: string[] = [];
  for (const step of data?.steps || []) {
    for (const c of step?.content || []) {
      if (c && typeof c.data === 'string' && c.data &&
          (c.type === 'audio' || (typeof c.mime_type === 'string' && c.mime_type.startsWith('audio')) || c.type === undefined)) {
        blocks.push(c.data);
      }
    }
  }
  // Fall back to output_audio.data ONLY if steps carried no audio — it is just the LAST block (truncated).
  if (blocks.length === 0 && typeof data?.output_audio?.data === 'string' && data.output_audio.data) blocks.push(data.output_audio.data);
  if (blocks.length === 0) return null;
  const parts = blocks.map(pcmBytesFromAudioBase64);
  const total = parts.reduce((a, p) => a + p.length, 0);
  const merged = new Uint8Array(total);
  let off = 0;
  for (const p of parts) { merged.set(p, off); off += p.length; }
  let out = '';
  for (let i = 0; i < merged.length; i += 0x8000) out += String.fromCharCode(...merged.subarray(i, i + 0x8000));
  return btoa(out);
};

export const generateSpeech = async (text: string, voiceName: string = 'Kore', signal?: AbortSignal, run = beginUsageSession('Audio generation')): Promise<string> => {
  const usageId = newUsageId();
  return withRetry(async () => {
    const cjk = countCjkChars(text);
    const meta: UsageMeta = { usageId, action: 'tts', model: run.speech, book: run.book, session: run.session, chars: text.length, cjkChars: cjk };
    const body = JSON.stringify({
      model: run.speech,
      input: [{ type: 'user_input', content: [{ type: 'text', text }] }],
      response_format: { type: 'audio', mime_type: 'audio/l16' }, // headerless 24 kHz PCM
      generation_config: { speech_config: [{ voice: voiceName }] },
    });
    const proxied = useProxy();
    const url = proxied
      ? `${window.location.origin}/api/gemini${TTS_INTERACTIONS_PATH}`
      : `https://generativelanguage.googleapis.com${TTS_INTERACTIONS_PATH}`;
    const headers: Record<string, string> = proxied
      ? { ...(await getAuthHeaders()), ...usageHeaders(meta), 'Content-Type': 'application/json' }
      : { 'Content-Type': 'application/json', 'x-goog-api-key': getDirectKey() };
    // A stop aborts the wait. Already completed server-side parts can still be settled.
    const res = await fetch(url, { method: 'POST', headers, body, signal });
    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      if (/insufficient credits/i.test(errText)) throw new Error(INSUFFICIENT_CREDITS);
      const err: any = new Error(`TTS request failed [${res.status}]: ${errText.slice(0, 200)}`);
      err.status = res.status; // lets withRetry retry transient 5xx
      throw err;
    }
    const data = await res.json();
    const audioB64 = extractInteractionPcmBase64(data);
    if (!audioB64) throw missingAsset('No audio was generated.');
    trackUsage('tts', 0, run.speech, { chars: text.length, cjkChars: cjk }, run.session, usageId);
    return audioB64;
  }, 3, 2000, signal);
};

export const translateText = async (text: string, targetLanguage: string): Promise<string> => {
  const charge = { usageId: newUsageId(), creditSession: beginUsageSession('Translation').session, book: _currentBook, model: resolveModel('translate') };
  return withRetry(async () => {
    return callUnifiedLLM({ ...charge,
      contents: {
        parts: [{ text: pref('translate', { lang: targetLanguage, text }) }]
      },
      creditAction: 'translate',
    });
  });
};

export const getQuickDefinition = async (text: string, language: string): Promise<string> => {
  const charge = { usageId: newUsageId(), creditSession: beginUsageSession('Definition').session, book: _currentBook, model: resolveModel('quickDefinition') };
  return withRetry(async () => {
    const result = await callUnifiedLLM({ ...charge,
      contents: {
        parts: [{ text: pref('defineIn', { lang: language, text }) }]
      },
      creditAction: 'quickDefinition',
    });
    if (!result?.trim()) throw new Error("Empty definition generated");
    return result.trim();
  });
};

// One Define click = ONE model call (1 credit). Returns the definition in the
// text's own language and, when a target language is set, its translation too —
// asked for together in a single request instead of two parallel calls (which
// billed 2 credits + logged two rows for a single lookup).
export const getBilingualDefinition = async (
  text: string,
  targetLanguage: string | null,
): Promise<{ original: string; translated: string | null }> => {
  const charge = { usageId: newUsageId(), creditSession: beginUsageSession('Definition').session, book: _currentBook, model: resolveModel('quickDefinition') };
  return withRetry(async () => {
    if (!targetLanguage) {
      const result = await callUnifiedLLM({ ...charge,
        contents: { parts: [{ text: pref('defineOwn', { text }) }] },
        creditAction: 'quickDefinition',
      });
      if (!result?.trim()) throw new Error("Empty definition generated");
      return { original: result.trim(), translated: null };
    }
    const result = await callUnifiedLLM({ ...charge,
      contents: { parts: [{ text: pref('defineBoth', { lang: targetLanguage, text }) }] },
      creditAction: 'quickDefinition',
      generationConfig: {
        responseMimeType: "application/json",
        responseSchema: {
          type: Type.OBJECT,
          properties: { original: { type: Type.STRING }, translated: { type: Type.STRING } },
          required: ['original', 'translated'],
        },
      },
    });
    const parsed = safeJsonParse<{original:string; translated?:string}>(result);
    if (!parsed?.original) throw new Error("Empty definition generated");
    return { original: String(parsed.original).trim(), translated: parsed.translated ? String(parsed.translated).trim() : null };
  });
};

export const batchGetDefinitions = async (items: { id: string, text: string }[], language: string): Promise<Record<string, string>> => {
  if (items.length === 0) return {};
  const charge = { usageId: newUsageId(), creditSession: beginUsageSession('Definition').session, book: _currentBook, model: resolveModel('quickDefinition') };
  return withRetry(async () => {
    const text = await callUnifiedLLM({ ...charge,
      contents: {
        parts: [{ text: `Provide concise one-sentence definitions in ${language} for the following items. Return a JSON array of objects, each containing an "id" field (matching the input) and a "definition" field. \n\nItems: ${JSON.stringify(items)}` }]
      },
      creditAction: 'quickDefinition',
      generationConfig: {
        responseMimeType: "application/json",
        responseSchema: {
          type: Type.ARRAY,
          items: {
            type: Type.OBJECT,
            properties: {
              id: { type: Type.STRING },
              definition: { type: Type.STRING }
            },
            required: ["id", "definition"]
          }
        }
      }
    });
    if (!text) return {};
    const rawResults = safeJsonParse<{ id: string, definition: string }[]>(text);
    const mapping: Record<string, string> = {};
    rawResults.forEach(r => { mapping[r.id] = r.definition; });
    return mapping;
  });
};

export const hasValidKeyForVeo = async (): Promise<boolean> => {
  if (useProxy()) return true;
  if (typeof (window as any).aistudio !== 'undefined') {
    return await (window as any).aistudio.hasSelectedApiKey();
  }
  return !!getDirectKey();
};

export const requestVeoKey = async (): Promise<void> => {
  if (typeof (window as any).aistudio !== 'undefined') {
    await (window as any).aistudio.openSelectKey();
  }
};

// Rejects with AbortError the instant `signal` aborts — so a long video poll stops WAITING
// immediately AND, crucially, stops polling BEFORE the provider reports done/succeeded, so the
// worker never sees completion and never records the charge. STOP therefore means "cancel, don't charge".
const abortableDelay = (ms: number, signal?: AbortSignal): Promise<void> => new Promise((resolve, reject) => {
  if (signal?.aborted) return reject(new DOMException('Aborted', 'AbortError'));
  const t = setTimeout(resolve, ms);
  signal?.addEventListener('abort', () => { clearTimeout(t); reject(new DOMException('Aborted', 'AbortError')); }, { once: true });
});

export const generateSummaryVideo = async (
  file: FileContext,
  chapter: Chapter,
  onStatus: (status: string) => void,
  style: string = 'Cinematic',
  language: string = 'English',
  resolution: '720p' | '1080p' = '720p',
  signal?: AbortSignal,
  cachedPrompt?: string,          // RESUME: reuse an already-paid prompt (skip the videoPrompt charge)
  onPrompt?: (prompt: string) => void // emit the fresh prompt so the caller can cache it before the render
): Promise<Blob> => {
    const run = beginUsageSession('Video generation');
    const promptSession = preparation(run, 'Video prompt');
    let videoPrompt: string;
    if (cachedPrompt) {
      videoPrompt = cachedPrompt; // RESUME: reuse the already-paid prompt → no videoPrompt charge
    } else {
    onStatus("Crafting visual narrative...");
    // Dedicated client for the prompt call ONLY, so the worker meters videoPrompt (a text
    // generateContent — safe to buffer) without tagging the generateVideos/poll requests.
    const vpUsageId = newUsageId();
    const promptAi = await getAi({ usageId: vpUsageId, action: 'videoPrompt', model: 'gemini-3.6-flash', book: run.book, session: promptSession });
    const promptResponse = await withRetry(() => promptAi.models.generateContent({
      model: "gemini-3.6-flash",
      contents: {
        parts: [
          getChapterPart(file, chapter),
          { text: pref('videoScene', { title: chapter.title, style, videoModel: run.video }) }
        ]
      },
      config: {
        thinkingConfig: { thinkingBudget: 0 }
      }
    }), 3, 2000, signal);
    trackUsage('videoPrompt', extractTokens(promptResponse), 'gemini-3.6-flash', undefined, promptSession, vpUsageId);
    videoPrompt = promptResponse.text || `Visual summary of ${chapter.title} in style of ${style}`;
    onPrompt?.(videoPrompt); // cache it so a STOP leaves a resumable (already-paid) prompt
    }

    onStatus("Transmitting to Cine Core...");
    // Meter Veo at COMPLETION: poll the operation on a metered client so the worker records the
    // charge when the operation reports done. The worker reads `done` from a CLONE and streams the
    // original body untouched (safe — unlike the earlier buffer-and-return that broke playback).
    const usageId = newUsageId();
    const pollAi = await getAi({ usageId, action: 'videoVeo', model: run.video, book: run.book, session: run.session, seconds: VIDEO_SECONDS_DEFAULT });
    // A transport failure while polling must never start a second render.
    let operation = await pollAi.models.generateVideos({
      model: run.video,
      prompt: videoPrompt,
      config: {
        numberOfVideos: 1,
        resolution: resolution,
        aspectRatio: '16:9'
      }
    });

    while (!operation.done) {
      if (signal?.aborted) throw new DOMException('Aborted', 'AbortError'); // STOP → stop polling before `done` → worker never charges
      onStatus("Synthesizing temporal data...");
      await abortableDelay(5000, signal);
      operation = await withRetry(() => pollAi.operations.getVideosOperation({operation}), 3, 2000, signal);
    }

    onStatus("Finalizing transmission...");
    const downloadLink = operation.response?.generatedVideos?.[0]?.video?.uri;
    if (!downloadLink) {
      // Operation finished but produced no video = blocked by the model's safety filter (Veo refuses
      // real, identifiable people) or otherwise filtered. Not transient — surface it as such.
      const gv: any = (operation as any).response?.generateVideoResponse;
      const reasons = Array.isArray(gv?.raiMediaFilteredReasons) ? gv.raiMediaFilteredReasons : [];
      if (reasons.length) console.warn('[veo] content filtered:', reasons[0]);
      throw new Error(VIDEO_BLOCKED);
    }
    trackUsage('videoVeo', { total: 0, input: videoPrompt.length, output: 0 }, run.video, undefined, run.session, usageId);
    const authHeaders = await getAuthHeaders();
    const response = useProxy()
      ? await fetch('/api/gemini/video-download', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...authHeaders },
          body: JSON.stringify({ uri: downloadLink }),
        })
      : await fetch(downloadLink, {
          headers: { 'x-goog-api-key': getDirectKey() },
        });
    return await assertVideoBlob(response);
};

export const generateSeedanceVideo = async (
  file: FileContext,
  chapter: Chapter,
  onStatus: (status: string) => void,
  style: string = 'Cinematic',
  language: string = 'English',
  resolution: '720p' | '1080p' = '720p',
  signal?: AbortSignal,
  cachedPrompt?: string,          // RESUME: reuse an already-paid prompt (skip the videoPrompt charge)
  onPrompt?: (prompt: string) => void // emit the fresh prompt so the caller can cache it before the render
): Promise<Blob> => {
  const run = beginUsageSession('Video generation');
  const promptSession = preparation(run, 'Video prompt');
  let videoPrompt: string;
  if (cachedPrompt) {
    videoPrompt = cachedPrompt; // RESUME: reuse the already-paid prompt → no videoPrompt charge
  } else {
  onStatus("Crafting visual narrative...");
  const vpUsageId = newUsageId();
  const promptAi = await getAi({ usageId: vpUsageId, action: 'videoPrompt', model: 'gemini-3.6-flash', book: run.book, session: promptSession });
  const promptResponse = await promptAi.models.generateContent({
    model: "gemini-3.6-flash",
    contents: {
      parts: [
        getChapterPart(file, chapter),
        { text: pref('videoScene', { title: chapter.title, style, videoModel: run.video }) }
      ]
    },
    config: { thinkingConfig: { thinkingBudget: 0 } }
  });
  trackUsage('videoPrompt', extractTokens(promptResponse), 'gemini-3.6-flash', undefined, promptSession, vpUsageId);
  videoPrompt = promptResponse.text || `Visual summary of ${chapter.title} in style of ${style}`;
  onPrompt?.(videoPrompt); // cache it so a STOP leaves a resumable (already-paid) prompt
  }

  onStatus("Transmitting to Cine Core...");
  const authHeaders = await getAuthHeaders();
  const seedanceAction = run.video.includes('fast') ? 'videoSeedanceFast' : 'videoSeedance';
  const usageId = newUsageId();
  const dbHeaders = usageHeaders({ usageId, action: seedanceAction, model: run.video, book: run.book, session: run.session, seconds: VIDEO_SECONDS_DEFAULT });
  const createRes = await fetch('/api/seedance/generate', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...authHeaders, ...dbHeaders },
    body: JSON.stringify({
      model: run.video,
      prompt: videoPrompt,
      resolution,
      ratio: '16:9',
      duration: 5,
    }),
    signal,
  });
  const { taskId, error } = await createRes.json() as any;
  if (/insufficient credits/i.test(error || '')) throw new Error(INSUFFICIENT_CREDITS);
  if (createRes.status === 429) throw new Error('The AI service is busy right now — please wait a moment and try again.');
  if (!createRes.ok || !taskId) throw new Error('Failed to start video generation');

  // Meter at COMPLETION: the poll requests carry the metering headers so the worker records the
  // charge on the poll that reports 'succeeded' (not on download). Same usageId as the client's
  // trackUsage below → deduped to one row.
  let status = 'queued';
  let videoUrl: string | null = null;
  let tokensUsed = 0;
  while (status !== 'succeeded' && status !== 'failed') {
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError'); // STOP → stop polling before 'succeeded' → worker never charges
    onStatus("Synthesizing temporal data...");
    await abortableDelay(5000, signal);
    const pollRes = await fetch('/api/seedance/poll', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...authHeaders, ...dbHeaders },
      body: JSON.stringify({ taskId }),
      signal,
    });
    if (!pollRes.ok) throw new Error('Could not check the video. Try again later.');
    const pollData = await pollRes.json() as any;
    if (!['queued','running','pending','processing','succeeded','failed'].includes(pollData.status)) throw new Error('Video generation interrupted.');
    status = pollData.status;
    videoUrl = pollData.videoUrl;
    if (pollData.tokensUsed) tokensUsed = pollData.tokensUsed;
  }

  if (status === 'failed' || !videoUrl) throw new Error('Video generation failed');
  trackUsage(seedanceAction, { total: tokensUsed, input: videoPrompt.length, output: 0 }, run.video, undefined, run.session, usageId);

  onStatus("Finalizing transmission...");
  const dlRes = await fetch('/api/seedance/download', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...authHeaders },
    body: JSON.stringify({ url: videoUrl }),
  });
  return await assertVideoBlob(dlRes);
};

// Reuse the existing account library's extracted source. Compute this once per open document,
// including after a cloud restore. No second copy of the book is written to chat storage.
export interface ChatSession { source: ChatSource; searchText: string; }
export async function createChatSession(file: FileContext, owner: string, bookId: string): Promise<ChatSession> {
  if (!file.content || !bookId) throw new Error('Missing book content');
  const part = getFilePart(file);
  const extractor = JSON.stringify([file.sourceKind || '', file.sourceExtractorVersion || '']);
  const hash = await chatDocumentVersion(owner, bookId, extractor, part);
  let searchText = file.isText ? file.content.slice(0, 2000000) : '';
  if (!file.isText) {
    // Text and audio helpers also run in Node, where PDF.js cannot initialize a DOM.
    const { getDocument } = await import('pdfjs-dist');
    const bytes = Uint8Array.from(atob(file.content), c => c.charCodeAt(0));
    const loading = getDocument({ data: bytes });
    const pages: string[] = [];
    try {
      const pdf = await loading.promise;
      let length = 0;
      for (let n = 1; n <= pdf.numPages && length < 2_000_000; n++) {
        const page = await pdf.getPage(n);
        const content = await page.getTextContent();
        const text = content.items.map(item => 'str' in item ? item.str : '').filter(Boolean).join(' ');
        if (text.trim()) {
          const block = `[Page ${n}]\n${text}`;
          length += block.length + (pages.length ? 2 : 0);
          pages.push(block);
        }
        page.cleanup();
      }
    } finally { await loading.destroy(); }
    searchText = pages.join('\n\n').slice(0, 2000000);
    if (!searchText.trim()) throw new Error('This PDF has no searchable text.');
  }
  return { source: {bookId, extractor, hash}, searchText };
}

export const usesPersonalChatKey = () => !useProxy();

// Existing personal-key mode stays direct and never creates a DecodEbook usage row.
export async function sendPersonalChat(model: string, contents: Content[], signal: AbortSignal) {
  if (!getDirectKey() || model !== resolveModel('chat')) throw new Error('Chat configuration changed');
  const ai = new GoogleGenAI({ apiKey: getDirectKey() });
  const result = await ai.models.generateContent({
    model, contents, config: {
      abortSignal: signal,
      ...(!modelRequiresThinking(model) ? { thinkingConfig: { thinkingBudget: 0 } } : {}),
    },
  });
  return result.text || '';
}
