import { generateSpeech } from './gemini';
import { pcmToWav } from '../utils/audio';

const DB_NAME = 'DecodEbookPronunciation';
const STORE_NAME = 'audio';
const DB_VERSION = 1;
// v2: cache key scoped to the book (was text+voice only → a word cached in one book replayed in every
// other book). v3: abandon clips cached during the broken gemini-3.1-flash-tts-preview era (it returned
// ~11s of unrelated audio for a single word — that garbage persisted under the v2 key and replayed).
// v4: abandon multi-sentence clips truncated to their LAST audio block by the 3.8 extractor bug.
const CACHE_VERSION = 'v4';
const MAX_ENTRIES = 180;
const DEFAULT_VOICE = 'Puck';

interface PronunciationRecord {
  key: string;
  blob: Blob;
  timestamp: number;
  lastUsed: number;
}

const memoryCache = new Map<string, Blob>();
const inflight = new Map<string, Promise<Blob>>();
let sharedAudio: HTMLAudioElement | null = null;
let activeObjectUrl: string | null = null;
let speechFallbackActive = false;
let activePlaybackKey: string | null = null;
let activePlaybackResolve: (() => void) | null = null;

const normalizeText = (text: string): string => text.replace(/\s+/g, ' ').trim();

const hashText = (text: string): string => {
  let hash = 2166136261;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(36);
};

// Scope every clip to the book it was generated in — identical text in two books must NOT share
// one cached blob. `book` is the stable book id (falls back to a sentinel when unknown).
const cacheKeyFor = (text: string, voice: string, book?: string): string => {
  const normalized = normalizeText(text).toLowerCase();
  return [CACHE_VERSION, voice, book || 'nobook', normalized.length.toString(36), hashText(normalized)].join(':');
};

const openDB = (): Promise<IDBDatabase | null> => {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  return new Promise((resolve) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        const store = db.createObjectStore(STORE_NAME, { keyPath: 'key' });
        store.createIndex('lastUsed', 'lastUsed', { unique: false });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => resolve(null);
  });
};

const readBlob = async (key: string): Promise<Blob | null> => {
  const cached = memoryCache.get(key);
  if (cached) return cached;

  const db = await openDB();
  if (!db) return null;

  return new Promise((resolve) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    const store = tx.objectStore(STORE_NAME);
    const request = store.get(key);
    request.onsuccess = () => {
      const record = request.result as PronunciationRecord | undefined;
      if (record?.blob) {
        memoryCache.set(key, record.blob);
        store.put({ ...record, lastUsed: Date.now() });
        resolve(record.blob);
      } else {
        resolve(null);
      }
    };
    request.onerror = () => resolve(null);
    tx.oncomplete = () => db.close();
    tx.onerror = () => db.close();
  });
};

const trimCache = async (store: IDBObjectStore): Promise<void> => {
  const countRequest = store.count();
  const count = await new Promise<number>((resolve) => {
    countRequest.onsuccess = () => resolve(countRequest.result);
    countRequest.onerror = () => resolve(0);
  });
  if (count <= MAX_ENTRIES) return;

  const excess = count - MAX_ENTRIES;
  const index = store.index('lastUsed');
  const cursorRequest = index.openCursor();
  let removed = 0;
  await new Promise<void>((resolve) => {
    cursorRequest.onsuccess = () => {
      const cursor = cursorRequest.result;
      if (!cursor || removed >= excess) {
        resolve();
        return;
      }
      store.delete(cursor.primaryKey);
      removed++;
      cursor.continue();
    };
    cursorRequest.onerror = () => resolve();
  });
};

const writeBlob = async (key: string, blob: Blob): Promise<void> => {
  memoryCache.set(key, blob);
  const db = await openDB();
  if (!db) return;

  return new Promise((resolve) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    const store = tx.objectStore(STORE_NAME);
    const now = Date.now();
    store.put({ key, blob, timestamp: now, lastUsed: now } satisfies PronunciationRecord);
    tx.oncomplete = () => {
      db.close();
      resolve();
    };
    tx.onerror = () => {
      db.close();
      resolve();
    };
    trimCache(store).catch(() => undefined);
  });
};

const base64PcmToWavBlob = (base64: string): Blob => {
  const binaryString = atob(base64);
  const bytes = new Uint8Array(binaryString.length);
  for (let i = 0; i < binaryString.length; i++) bytes[i] = binaryString.charCodeAt(i);
  return pcmToWav(bytes.buffer, 24000);
};

export const getPronunciationBlob = async (text: string, voice: string = DEFAULT_VOICE, book?: string): Promise<Blob> => {
  const normalized = normalizeText(text);
  if (!normalized) throw new Error('No pronunciation text provided');

  const key = cacheKeyFor(normalized, voice, book);
  const cached = await readBlob(key);
  if (cached) return cached;

  const existing = inflight.get(key);
  if (existing) return existing;

  const job = (async () => {
    const audioBase64 = await generateSpeech(normalized, voice);
    const blob = base64PcmToWavBlob(audioBase64);
    // A misbehaving TTS model can return a long, unrelated passage for a short word (the 3.1-preview
    // "brooding → 11s of another book" bug). Reject anything wildly longer than the text warrants so it's
    // neither cached nor played — the caller falls back to Web Speech. (~24kHz 16-bit mono = 48000 B/s.)
    const seconds = blob.size / 48000;
    const maxSeconds = 3 + normalized.length * 0.3;
    if (seconds > maxSeconds) {
      throw new Error(`Pronunciation clip ${seconds.toFixed(1)}s far exceeds ~${maxSeconds.toFixed(1)}s expected for ${normalized.length} chars`);
    }
    await writeBlob(key, blob);
    return blob;
  })();

  inflight.set(key, job);
  try {
    return await job;
  } finally {
    inflight.delete(key);
  }
};

const finishActivePlayback = (): void => {
  const resolve = activePlaybackResolve;
  activePlaybackResolve = null;
  activePlaybackKey = null;
  speechFallbackActive = false;
  if (activeObjectUrl) URL.revokeObjectURL(activeObjectUrl);
  activeObjectUrl = null;
  if (resolve) resolve();
};

export const stopPronunciationAudio = (text?: string, voice: string = DEFAULT_VOICE, book?: string): boolean => {
  const normalized = text ? normalizeText(text) : '';
  const targetKey = normalized ? cacheKeyFor(normalized, voice, book) : null;
  if (targetKey && activePlaybackKey !== targetKey) return false;

  const hadAudio = Boolean(sharedAudio && !sharedAudio.paused);
  const hadSpeech = speechFallbackActive;
  const hadPlayback = Boolean(activePlaybackKey || activePlaybackResolve || hadAudio || hadSpeech);
  if (!hadPlayback) return false;

  if (sharedAudio) {
    sharedAudio.pause();
    sharedAudio.currentTime = 0;
    sharedAudio.removeAttribute('src');
  }
  if (typeof speechSynthesis !== 'undefined') speechSynthesis.cancel();
  finishActivePlayback();
  return true;
};

// iOS requires audio playback to be initiated from a user gesture. The pronounce flow only reaches
// .play() AFTER async work (IndexedDB lookup / TTS generation), by which point the gesture tick is gone
// and iOS blocks it silently. Playing a brief SILENT clip on the shared <audio> element synchronously
// inside the gesture grants the element "user activation", so the later real play() is permitted. Runs
// once per session (first Pronounce tap); harmless (inaudible) on desktop.
let silentUnlockUrl: string | null = null;
let audioUnlocked = false;
export const primePronunciationAudio = (): void => {
  if (!sharedAudio) sharedAudio = new Audio();
  if (audioUnlocked) return;
  try {
    if (!silentUnlockUrl) silentUnlockUrl = URL.createObjectURL(pcmToWav(new ArrayBuffer(2048), 24000));
    sharedAudio.src = silentUnlockUrl;
    const p = sharedAudio.play();
    if (p && typeof p.then === 'function') {
      p.then(() => { audioUnlocked = true; try { sharedAudio!.pause(); } catch {} }).catch(() => {});
    } else {
      audioUnlocked = true;
    }
  } catch { /* best effort */ }
};

const playBlob = async (blob: Blob, key: string): Promise<void> => {
  if (!sharedAudio) sharedAudio = new Audio();

  if (typeof speechSynthesis !== 'undefined') {
    speechSynthesis.cancel();
    speechFallbackActive = false;
  }

  stopPronunciationAudio();
  if (activeObjectUrl) URL.revokeObjectURL(activeObjectUrl);
  activeObjectUrl = URL.createObjectURL(blob);
  activePlaybackKey = key;
  sharedAudio.src = activeObjectUrl;
  await new Promise<void>((resolve, reject) => {
    activePlaybackResolve = resolve;
    sharedAudio!.onended = finishActivePlayback;
    sharedAudio!.onerror = () => {
      finishActivePlayback();
      reject(new Error('Pronunciation playback failed.'));
    };
    sharedAudio!.play().catch(error => {
      finishActivePlayback();
      reject(error);
    });
  });
};

// Pick the best installed voice for a BCP-47 lang (exact match, else same base language).
const pickVoice = (lang: string): SpeechSynthesisVoice | null => {
  try {
    const voices = speechSynthesis.getVoices();
    if (!voices.length) return null;
    const l = lang.toLowerCase();
    const base = l.split('-')[0];
    return voices.find(v => v.lang.toLowerCase() === l)
      || voices.find(v => v.lang.toLowerCase().replace('_', '-') === l)
      || voices.find(v => v.lang.toLowerCase().split(/[-_]/)[0] === base)
      || null;
  } catch { return null; }
};

const speakWithWebSpeech = (text: string, key: string, lang?: string): Promise<boolean> => {
  if (typeof speechSynthesis === 'undefined' || typeof SpeechSynthesisUtterance === 'undefined') return Promise.resolve(false);
  const normalized = normalizeText(text);
  if (!normalized) return Promise.resolve(false);

  return new Promise<boolean>((resolve) => {
    try {
      stopPronunciationAudio();
      const utterance = new SpeechSynthesisUtterance(normalized);
      utterance.rate = 0.92;
      utterance.pitch = 1;
      if (lang) {
        utterance.lang = lang;          // browser matches a voice by language…
        const v = pickVoice(lang);      // …and we set an explicit one when available
        if (v) utterance.voice = v;
      }
      activePlaybackKey = key;
      speechFallbackActive = true;
      activePlaybackResolve = () => resolve(true);
      // Watchdog: if the utterance never starts (e.g. iOS blocked it because the
      // tap gesture was lost, or the engine stalled), DON'T hang the caller's
      // "playing" state forever — cancel and finish so the button can reset.
      let started = false;
      const watchdog = window.setTimeout(() => {
        if (!started) { try { speechSynthesis.cancel(); } catch { /* ignore */ } finishActivePlayback(); }
      }, 1500);
      utterance.onstart = () => { started = true; };
      utterance.onend = () => { window.clearTimeout(watchdog); finishActivePlayback(); };
      utterance.onerror = () => { window.clearTimeout(watchdog); finishActivePlayback(); };
      speechSynthesis.speak(utterance);
    } catch {
      finishActivePlayback();
      resolve(false);
    }
  });
};

export const prefetchPronunciation = (text: string, voice: string = DEFAULT_VOICE, book?: string): void => {
  if (!normalizeText(text)) return;
  getPronunciationBlob(text, voice, book).catch(error => {
    console.warn('Pronunciation prefetch failed:', error);
  });
};

// `hd=false` (default) = FREE on-device Web Speech (no network, no credits).
// `hd=true` = Gemini TTS (higher quality, metered + recorded in credit history).
export const playPronunciationAudio = async (text: string, voice: string = DEFAULT_VOICE, hd: boolean = false, lang?: string, preferCached: boolean = false, book?: string): Promise<void> => {
  primePronunciationAudio(); // iOS: unlock the <audio> element in the gesture, BEFORE any await
  const normalized = normalizeText(text);
  if (!normalized) throw new Error('No pronunciation text provided');

  const key = cacheKeyFor(normalized, voice, book);

  if (!hd) {
    // preferCached: replay an already-generated HD clip if one is cached (already
    // paid for → free to replay). The check MUST be synchronous (memory cache only)
    // so the Web-Speech fallback below still fires INSIDE the tap gesture — iOS
    // blocks speechSynthesis.speak() once a gesture is lost to an await.
    if (preferCached) {
      const memHd = memoryCache.get(key);
      if (memHd) { await playBlob(memHd, key); return; }
    }
    // FREE path — browser SpeechSynthesis (called synchronously, in-gesture).
    const spoke = await speakWithWebSpeech(normalized, key, lang);
    if (!spoke) {
      // No speech synthesis (or it was blocked) → last resort, a cached HD clip
      // (from IndexedDB too). The audio element is already gesture-unlocked, so
      // this plays even after the await. Still never a fresh (paid) call.
      const prior = await readBlob(key);
      if (prior) await playBlob(prior, key);
    }
    return;
  }

  // HD path — Gemini TTS. The user explicitly chose HD, so WAIT for the real audio
  // and play it (no 700ms Web-Speech race that was previously winning and discarding
  // the paid audio — and whose delayed, out-of-gesture speak() was blocked on iOS →
  // no sound). Web Speech is used ONLY if Gemini genuinely fails.
  const cached = await readBlob(key);
  if (cached) {
    await playBlob(cached, key);
    return;
  }
  try {
    const blob = await getPronunciationBlob(normalized, voice, book);
    await playBlob(blob, key);
  } catch (error) {
    const spoke = await speakWithWebSpeech(normalized, key, lang);
    if (!spoke) throw error;
  }
};
