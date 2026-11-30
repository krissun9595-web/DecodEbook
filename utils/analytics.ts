
import { getSupabase } from '../services/supabase';

let sessionId: string | null = null;

function detectDevice(): { deviceType: string; os: string; browser: string } {
  const ua = navigator.userAgent;
  const width = window.innerWidth;

  let deviceType = 'desktop';
  if (width < 768 || /Mobi|Android/i.test(ua)) deviceType = 'mobile';
  else if (width < 1024 || /iPad|Tablet/i.test(ua)) deviceType = 'tablet';

  let os = 'unknown';
  if (/iPhone|iPad|iPod/.test(ua)) os = 'ios';
  else if (/Android/.test(ua)) os = 'android';
  else if (/Mac/.test(ua)) os = 'macos';
  else if (/Win/.test(ua)) os = 'windows';
  else if (/Linux/.test(ua)) os = 'linux';

  let browser = 'unknown';
  if (/CriOS|Chrome/.test(ua) && !/Edge/.test(ua)) browser = 'chrome';
  else if (/Safari/.test(ua) && !/Chrome/.test(ua)) browser = 'safari';
  else if (/Firefox/.test(ua)) browser = 'firefox';
  else if (/Edg/.test(ua)) browser = 'edge';

  return { deviceType, os, browser };
}

export async function startSession(): Promise<string | null> {
  const sb = getSupabase();
  if (!sb) return null;
  try {
    const { deviceType, os, browser } = detectDevice();
    const isPwa = window.matchMedia('(display-mode: standalone)').matches;
    const { data, error } = await sb.rpc('start_session', {
      p_device_type: deviceType,
      p_os: os,
      p_browser: browser,
      p_screen_width: window.screen.width,
      p_screen_height: window.screen.height,
      p_referrer: document.referrer || null,
      p_is_pwa: isPwa,
    });
    if (error) { console.warn('[analytics] start_session failed:', error.message); return null; }
    sessionId = data;
    return sessionId;
  } catch { return null; }
}

export async function endSession() {
  if (!sessionId) return;
  const sb = getSupabase();
  if (!sb) return;
  try { await sb.rpc('end_session', { p_session_id: sessionId }); } catch {}
}

export function trackEvent(
  eventType: string,
  eventAction: string,
  metadata: Record<string, any> = {},
  bookId?: string,
  chapterIndex?: number,
) {
  const sb = getSupabase();
  if (!sb || !sessionId) return;
  sb.rpc('track_event', {
    p_session_id: sessionId,
    p_event_type: eventType,
    p_event_action: eventAction,
    p_book_id: bookId || null,
    p_chapter_index: chapterIndex ?? null,
    p_metadata: metadata,
  }).then(({ error }) => {
    if (error) console.warn('[analytics] track_event failed:', error.message);
  });
}

export function trackGeneration(params: {
  bookId: string;
  chapterIndex: number;
  module: string;
  provider?: string;
  model?: string;
  inputChars?: number;
  outputDurationMs?: number;
  estimatedCost?: number;
  status?: string;
  errorMessage?: string;
}) {
  const sb = getSupabase();
  if (!sb) return;
  sb.rpc('track_generation', {
    p_book_id: params.bookId,
    p_chapter_index: params.chapterIndex,
    p_module: params.module,
    p_provider: params.provider || null,
    p_model: params.model || null,
    p_input_chars: params.inputChars || null,
    p_output_duration_ms: params.outputDurationMs || null,
    p_estimated_cost: params.estimatedCost || null,
    p_status: params.status || 'success',
    p_error_message: params.errorMessage || null,
  }).then(({ error }) => {
    if (error) console.warn('[analytics] track_generation failed:', error.message);
  });
}

// ---------------------------------------------------------------------------
// Unified error telemetry (P0). Every user-visible failure should flow through
// logError so the events table carries module + stage + precise error identity
// (DOMExceptions often have an empty message but a precise name).
// Patrol: event_type='error', event_action IN ('module_error','uncaught', upload_*).
// ---------------------------------------------------------------------------

export function describeError(err: unknown): { name: string; message: string; status?: string } {
  if (typeof err === 'string') return { name: '', message: err };
  if (err && typeof err === 'object') {
    const e = err as { name?: unknown; message?: unknown; status?: unknown; code?: unknown };
    const name = typeof e.name === 'string' && e.name !== 'Error' ? e.name : '';
    const message = typeof e.message === 'string' ? e.message : '';
    const rawStatus = (e.status ?? e.code);
    const status = rawStatus !== undefined && rawStatus !== null ? String(rawStatus) : undefined;
    if (name || message || status) return { name, message: message || '(no message)', status };
  }
  return { name: '', message: 'Unknown error' };
}

export function logError(module: string, stage: string, err: unknown, metadata: Record<string, any> = {}) {
  const d = describeError(err);
  trackEvent('error', 'module_error', {
    module,
    stage,
    ...(d.name ? { name: d.name } : {}),
    ...(d.status !== undefined ? { status: d.status } : {}),
    message: d.message.slice(0, 500),
    ...metadata,
  });
}

// Global last-resort capture: uncaught exceptions + unhandled promise rejections.
// Deduped per signature and capped per session so an error loop can't flood the
// events table.
const _seenUncaught = new Map<string, number>();
let _uncaughtBudget = 20;
function reportUncaught(kind: 'onerror' | 'unhandledrejection', err: unknown, extra: Record<string, any> = {}) {
  try {
    const d = describeError(err);
    const stack = (err as any)?.stack;
    const stackHead = typeof stack === 'string' ? stack.split('\n').slice(0, 3).join(' | ').slice(0, 300) : undefined;
    const sig = `${d.name}|${d.message.slice(0, 120)}`;
    const n = (_seenUncaught.get(sig) || 0) + 1;
    _seenUncaught.set(sig, n);
    if (n > 3 || _uncaughtBudget <= 0) return; // same error max 3x, 20 total per session
    _uncaughtBudget--;
    trackEvent('error', 'uncaught', {
      kind,
      ...(d.name ? { name: d.name } : {}),
      ...(d.status !== undefined ? { status: d.status } : {}),
      message: d.message.slice(0, 500),
      ...(stackHead ? { stack: stackHead } : {}),
      ...extra,
    });
  } catch { /* never let the error reporter throw */ }
}

let _globalCaptureInstalled = false;
export function installGlobalErrorCapture() {
  if (_globalCaptureInstalled || typeof window === 'undefined') return;
  _globalCaptureInstalled = true;
  window.addEventListener('error', (ev) => {
    // Resource-load errors (img/script) surface here with no error object — skip those.
    if (!ev.error && !ev.message) return;
    reportUncaught('onerror', ev.error || ev.message, ev.filename ? { source: `${ev.filename}:${ev.lineno || 0}` } : {});
  });
  window.addEventListener('unhandledrejection', (ev) => {
    reportUncaught('unhandledrejection', ev.reason);
  });
}

// Convenience helpers

export function trackAuth(action: string, metadata: Record<string, any> = {}) {
  trackEvent('auth', action, metadata);
}

export function trackBookAction(action: string, metadata: Record<string, any> = {}, bookId?: string) {
  trackEvent('book', action, metadata, bookId);
}

export function trackNavigation(action: string, metadata: Record<string, any> = {}) {
  trackEvent('navigation', action, metadata);
}

export function trackShare(action: string, metadata: Record<string, any> = {}) {
  trackEvent('share', action, metadata);
}

export function trackPlayback(action: string, metadata: Record<string, any> = {}, bookId?: string, chapterIndex?: number) {
  trackEvent('playback', action, metadata, bookId, chapterIndex);
}

export function trackNotebook(action: string, metadata: Record<string, any> = {}) {
  trackEvent('notebook', action, metadata);
}

export function trackError(action: string, metadata: Record<string, any> = {}, bookId?: string) {
  trackEvent('error', action, metadata, bookId);
}

// End session on page unload
if (typeof window !== 'undefined') {
  window.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') endSession();
  });
}
