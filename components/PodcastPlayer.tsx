
import React, { useEffect, useRef, useState } from 'react';
import { exportBlob, applyExportWatermark, confirmFreeExport } from '../utils/exportGate';
import { NativeSelect } from './ui/NativeSelect';
import { Play, Pause, RotateCcw, RotateCw, Mic2, Download, FileDown, Settings2, Activity, Radio, Globe, Square, Loader as LoaderIcon, AlertCircle, RefreshCw, Minimize2, Maximize2, Zap, Share2, Sparkles } from 'lucide-react';
import { genButton } from '../utils/genButton';
import { generatePodcastAudio, logGenerationPartial, beginUsageSession, type UsageSession } from '../services/gemini';
import { Chapter, FileContext, AppSettings } from '../types';
import { Loader } from './ui/Loader';
import { LoaderScroll } from './ui/LoaderScroll';
import { LoaderSpinner } from './ui/LoaderSpinner'; // backup option 1 (spinner + typing)
import { EmptyState } from './ui/EmptyState';
import { StatusMessage } from './ui/StatusMessage';
import { CreditNotice } from './ui/CreditNotice';
import { ensureCredits, isInsufficientCreditsError, getCachedTier } from '../services/credits';
import { saveFile, getFile, buildCacheKey } from '../services/fileCache';
import { getFileOrCloud } from '../services/figureSync';
import { shareFile } from '../utils/share';
import { titleCase, chapterFileLabel } from '../utils/filename';
import { trackGeneration, trackShare, trackError } from '../utils/analytics';
import { scrubVendor } from '../utils/scrubVendor';
import { isIOS } from '../utils/device';
import { canvasFade, vizL, isLightTheme, vizHue, vizSat, accentRgb, canvasFadeFor } from '../utils/themeCanvas';

interface Props {
  chapter: Chapter;
  allChapters?: Chapter[];
  fileContext: FileContext;
  settings: AppSettings;
  bookId: string;
  bookTitle?: string;
}

interface ScriptSegment {
  speaker: string;
  text: string;
  startPct: number;
  endPct: number;
}

interface QuantumParticle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  size: number;
  hue: number;
  alpha: number;
  targetSize: number;
  intensity: number;
  angle: number;
  type: 'pixel' | 'data' | 'shimmer';
  life: number;
}

const TONES = ['Engaging', 'Aggressive', 'Incisive', 'Humorous', 'Instructive', 'Cyber-Noir', 'Sarcastic', 'Philosophical', 'Debate', 'Street-Samurai', 'Corpo-Rat', 'Netrunner'];

const LANGUAGES = [
  'Original', 'Arabic', 'Chinese (Simplified)', 'Chinese (Traditional)', 'Dutch', 'English', 'French', 'German', 'Hindi', 'Indonesian', 'Italian', 'Japanese', 'Korean', 'Polish', 'Portuguese', 'Russian', 'Spanish', 'Swedish', 'Thai', 'Turkish', 'Vietnamese'
];

const SPEEDS = [0.5, 0.75, 1.0, 1.25, 1.5, 2.0];

// Module-level store for in-flight podcast generation.
// Survives component unmount/remount so generation isn't lost on tab switch.
interface InFlightPodcast {
  signal: AbortSignal;
  run: UsageSession;
  promise: Promise<{ audioBlob: Blob; script: string; episodeTitle: string } | null>;
  abort: () => void;
}
const inflightPodcastMap = new Map<string, InFlightPodcast>();

// Stable short hash for per-line podcast cache keys (content-addressed by line text + voice).
const hashLine = (s: string): string => { let h = 0; for (let i = 0; i < s.length; i++) h = (Math.imul(h, 31) + s.charCodeAt(i)) | 0; return (h >>> 0).toString(36); };
// Last playback position per podcast (cache key), so leaving and returning to the
// net_cast resumes where the user left off instead of resetting the progress bar.
const podcastPlaybackPositions = new Map<string, number>();

// Persist user selections across unmount/remount
let lastPodcastTone: string | null = null;
let lastPodcastLanguage: string | null = null;
let lastEpisodeTitle: string | null = null;
// Persist the AI episode title per podcast key so it survives a refresh AND can be synced (via the
// sidecar) so the player's centre label shows across devices. Same key the sidecar reads/writes.
const podcastTitleLSKey = (k: string) => `decodebook_podcast_title:${k}`;
const readPodcastTitle = (k: string): string => { try { return (typeof window !== 'undefined' && localStorage.getItem(podcastTitleLSKey(k))) || ''; } catch { return ''; } };
const writePodcastTitle = (k: string, t: string): void => { try { if (t && typeof window !== 'undefined') localStorage.setItem(podcastTitleLSKey(k), t); } catch { /* best-effort */ } };
let lastPodcastPlayerMinimized: boolean | null = null;

const readStoredValue = (key: string): string | null => {
  if (typeof window === 'undefined') return null;
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
};

const writeStoredValue = (key: string, value: string): void => {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // Ignore storage failures; in-memory defaults still work for this session.
  }
};

const initialPodcastLanguage = (): string => {
  if (lastPodcastLanguage) return lastPodcastLanguage;
  const stored = readStoredValue('podcast_language');
  lastPodcastLanguage = stored || 'Original';
  return lastPodcastLanguage;
};

const initialPodcastPlayerMinimized = (): boolean => {
  if (lastPodcastPlayerMinimized !== null) return lastPodcastPlayerMinimized;
  const stored = readStoredValue('podcast_player_minimized');
  lastPodcastPlayerMinimized = stored === null ? true : stored !== 'false';
  return lastPodcastPlayerMinimized;
};

const HOST_CONFIG: Record<string, { host1: string, voice1: string, host2: string, voice2: string }> = {
  'Engaging': { host1: 'Alex', voice1: 'Puck', host2: 'Jordan', voice2: 'Kore' },
  'Aggressive': { host1: 'Titan', voice1: 'Fenrir', host2: 'Viper', voice2: 'Kore' },
  'Incisive': { host1: 'Cipher', voice1: 'Puck', host2: 'Oracle', voice2: 'Kore' },
  'Humorous': { host1: 'Jester', voice1: 'Fenrir', host2: 'Pixel', voice2: 'Kore' },
  'Instructive': { host1: 'Professor', voice1: 'Charon', host2: 'Student', voice2: 'Zephyr' },
  'Cyber-Noir': { host1: 'Detective', voice1: 'Fenrir', host2: 'Client', voice2: 'Kore' },
  'Sarcastic': { host1: 'Glitch', voice1: 'Puck', host2: 'System', voice2: 'Kore' },
  'Philosophical': { host1: 'Sage', voice1: 'Charon', host2: 'Seeker', voice2: 'Zephyr' },
  'Debate': { host1: 'Pro', voice1: 'Puck', host2: 'Con', voice2: 'Kore' },
  'Street-Samurai': { host1: 'Ronin', voice1: 'Fenrir', host2: 'Katana', voice2: 'Kore' },
  'Corpo-Rat': { host1: 'Exec', voice1: 'Charon', host2: 'Assistant', voice2: 'Kore' },
  'Netrunner': { host1: 'Zero', voice1: 'Puck', host2: 'One', voice2: 'Kore' },
};

export const PodcastPlayer: React.FC<Props> = ({ chapter, allChapters, fileContext, bookId, bookTitle }) => {
  const [audioSrc, setAudioSrc] = useState<string | null>(null);
  const [episodeTitle, setEpisodeTitle] = useState<string>(lastEpisodeTitle || '');
  const [script, setScript] = useState<string | null>(null);
  const [segments, setSegments] = useState<ScriptSegment[]>([]);
  const [activeIndex, setActiveIndex] = useState<number>(-1);
  const [isLoading, setIsLoading] = useState(false);
  const [hasInitiated, setHasInitiated] = useState(false);
  const [partial, setPartial] = useState(false); // a resumable partial exists (script cached, audio unfinished) → RESUME
  const genAbortRef = useRef<AbortController | null>(null); // STOP aborts live per-line TTS
  const [isPlaying, setIsPlaying] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [creditTier, setCreditTier] = useState<'free' | 'plus' | 'pro' | null>(null);
  const [podProgress, setPodProgress] = useState('WRITING_SCRIPT...'); // 2-phase loader: script → audio
  const [selectedTone, setSelectedTone] = useState(lastPodcastTone || 'Engaging');
  const [selectedLanguage, setSelectedLanguage] = useState(initialPodcastLanguage);
  const [playbackRate, setPlaybackRate] = useState<number>(() => { const v = Number(readStoredValue('podcast_playback_rate')); return SPEEDS.includes(v) ? v : 1; });
  const [isPlayerMinimized, setIsPlayerMinimized] = useState(initialPodcastPlayerMinimized);
  
  // Progress State
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [playbackProgress, setPlaybackProgress] = useState(0);

  const audioRef = useRef<HTMLAudioElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const scriptContainerRef = useRef<HTMLDivElement | null>(null);
  const segmentRefs = useRef<(HTMLDivElement | null)[]>([]);
  const animationRef = useRef<number | null>(null);
  
  const audioContextRef = useRef<AudioContext | null>(null);
  const analyserRef = useRef<AnalyserNode | null>(null);
  const particlesRef = useRef<QuantumParticle[]>([]);

  const hosts = HOST_CONFIG[selectedTone] || HOST_CONFIG['Engaging'];
  const podcastGenKeyRef = useRef('');

  useEffect(() => {
    if (!script) {
      setSegments([]);
      return;
    }
    const h1 = hosts.host1;
    const h2 = hosts.host2;
    const speakerPattern = new RegExp(`(?:^|\\n)\\s*\\**(?:${h1}|${h2})\\**\\s*:`, 'gi');

    let validLines: { speaker: string; text: string }[] = [];
    const matches = [...script.matchAll(new RegExp(`(?:^|\\n)\\s*\\**(?:(${h1})|(${h2}))\\**\\s*:\\s*`, 'gi'))];

    if (matches.length > 0) {
      for (let i = 0; i < matches.length; i++) {
        const m = matches[i];
        const speaker = (m[1] || m[2]).trim();
        const start = m.index! + m[0].length;
        const end = i + 1 < matches.length ? matches[i + 1].index! : script.length;
        const text = script.substring(start, end).replace(/^\*\*|\*\*$/g, '').replace(/\n/g, ' ').trim();
        if (text) validLines.push({ speaker, text });
      }
    } else {
      // Fallback: parse any "Name: text" lines and map first two unique speakers to h1/h2
      const lines = script.split('\n').map(l => l.replace(/^\*\*|\*\*$/g, '').trim()).filter(l => l.length > 0);
      const speakerSet = new Set<string>();
      const rawLines: { speaker: string; text: string }[] = [];
      for (const line of lines) {
        const splitIdx = line.indexOf(':');
        if (splitIdx === -1 || splitIdx > 30) continue;
        const speaker = line.substring(0, splitIdx).trim();
        const text = line.substring(splitIdx + 1).trim();
        if (!text) continue;
        speakerSet.add(speaker.toUpperCase());
        rawLines.push({ speaker, text });
      }
      // Map detected speakers to current host names for alignment
      const uniqueSpeakers = [...speakerSet];
      const speakerMap = new Map<string, string>();
      if (uniqueSpeakers.length >= 2) {
        speakerMap.set(uniqueSpeakers[0], h1);
        speakerMap.set(uniqueSpeakers[1], h2);
      }
      validLines = rawLines.map(l => ({
        speaker: speakerMap.get(l.speaker.toUpperCase()) || l.speaker,
        text: l.text,
      }));
    }

    const parsed: ScriptSegment[] = [];
    let accumulatedChars = 0;
    const totalChars = validLines.reduce((acc, l) => acc + l.text.length, 0);
    validLines.forEach(l => {
      const startPct = accumulatedChars / (totalChars || 1);
      accumulatedChars += l.text.length;
      const endPct = accumulatedChars / (totalChars || 1);
      parsed.push({ speaker: l.speaker, text: l.text, startPct, endPct });
    });
    setSegments(parsed);
  }, [script, hosts.host1, hosts.host2]);

  const pcmToWavBlob = (base64: string): Blob => {
    const binaryString = window.atob(base64);
    const len = binaryString.length;

    // Decode 16-bit PCM samples, find peak, and normalize
    const sampleCount = Math.floor(len / 2);
    const samples = new Int16Array(sampleCount);
    for (let i = 0; i < sampleCount; i++) {
      samples[i] = binaryString.charCodeAt(i * 2) | (binaryString.charCodeAt(i * 2 + 1) << 8);
    }
    let peak = 0;
    for (let i = 0; i < sampleCount; i++) {
      const abs = Math.abs(samples[i]);
      if (abs > peak) peak = abs;
    }
    // Normalize to 90% of max if peak is too low (below 50% of max)
    if (peak > 0 && peak < 16384) {
      const gain = (32767 * 0.9) / peak;
      for (let i = 0; i < sampleCount; i++) {
        samples[i] = Math.max(-32768, Math.min(32767, Math.round(samples[i] * gain)));
      }
    }

    const normalizedLen = sampleCount * 2;
    const buffer = new ArrayBuffer(44 + normalizedLen);
    const view = new DataView(buffer);
    const writeString = (v: DataView, o: number, s: string) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
    writeString(view, 0, 'RIFF');
    view.setUint32(4, 36 + normalizedLen, true);
    writeString(view, 8, 'WAVE');
    writeString(view, 12, 'fmt ');
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true);
    view.setUint16(22, 1, true);
    view.setUint32(24, 24000, true);
    view.setUint32(28, 48000, true);
    view.setUint16(32, 2, true);
    view.setUint16(34, 16, true);
    writeString(view, 36, 'data');
    view.setUint32(40, normalizedLen, true);
    const outBytes = new Uint8Array(buffer, 44);
    const sampleBytes = new Uint8Array(samples.buffer);
    outBytes.set(sampleBytes);
    return new Blob([buffer], { type: 'audio/wav' });
  };

  // On mount: check cache, then check for in-flight generation
  useEffect(() => {
    let cancelled = false;
    const key = buildCacheKey(bookId, chapter.id, 'podcast-audio', selectedTone, selectedLanguage);
    podcastGenKeyRef.current = key;

    // Switching tone/language while a podcast is PLAYING must STOP the element. Setting audioSrc=null
    // alone doesn't stop an already-playing MediaElement — it keeps playing the buffered audio, the
    // progress bar keeps advancing (onTimeUpdate overwrites the resets below), and the play button
    // desyncs with no way to stop it. Pause + detach the source first.
    if (audioRef.current) {
      audioRef.current.pause();
      audioRef.current.removeAttribute('src');
      try { audioRef.current.load(); } catch { /* ignore */ }
    }
    // Clear previous state so old script with different host names doesn't linger
    setScript(null);
    setSegments([]);
    setActiveIndex(-1);
    setPartial(false);
    setIsPlaying(false);
    setCurrentTime(0);
    setDuration(0);
    setPlaybackProgress(0);
    if (audioSrc) { URL.revokeObjectURL(audioSrc); setAudioSrc(null); }

    const load = async () => {
      // 1. Try loading from cache
      const audioKey = key;
      const scriptKey = buildCacheKey(bookId, chapter.id, 'podcast-script', selectedTone, selectedLanguage);
      try {
        const [cachedAudio, cachedScript] = await Promise.all([getFileOrCloud(audioKey), getFileOrCloud(scriptKey)]);
        if (cachedAudio && cachedScript && !cancelled) {
          setAudioSrc(URL.createObjectURL(cachedAudio.blob));
          setScript(await cachedScript.blob.text());
          // Restore the AI episode title from its persisted/sidecar-synced store; fall back to the
          // chapter title so the player's centre label is never blank.
          if (!episodeTitle) setEpisodeTitle(readPodcastTitle(key) || chapter.title || bookTitle || '');
          setHasInitiated(true);
          return;
        }
        if (!cachedAudio && cachedScript && !cancelled) {
          // Script is cached (paid) but audio is unfinished → offer RESUME (reuses the done lines).
          // Only for a well-formed multi-line dialogue; a malformed one-liner falls through to a fresh
          // INITIATE. Do NOT render the raw script (no audio/timings → the segmenter blobs it).
          const sText = await cachedScript.blob.text();
          if (sText.includes('\n') && !cancelled) {
            if (!episodeTitle) setEpisodeTitle(readPodcastTitle(key) || chapter.title || bookTitle || '');
            setHasInitiated(true);
            setPartial(true);
            return;
          }
        }
      } catch (e) { /* cache miss */ }

      // 2. Re-attach to in-flight generation if one exists
      const inflight = inflightPodcastMap.get(key);
      if (inflight && !inflight.signal.aborted && !cancelled) {
        setIsLoading(true);
        setHasInitiated(true);
        try {
          const result = await inflight.promise;
          if (cancelled || inflight.signal.aborted || podcastGenKeyRef.current !== key) return;
          if (result) {
            setAudioSrc(URL.createObjectURL(result.audioBlob));
            setScript(result.script);
            setEpisodeTitle(result.episodeTitle); lastEpisodeTitle = result.episodeTitle; writePodcastTitle(key, result.episodeTitle);
            setActiveIndex(-1);
          }
        } catch (e: any) {
          if (!cancelled) {
            if (isInsufficientCreditsError(e)) setCreditTier(getCachedTier()?.tier ?? 'free');
            else setError("Failed to generate podcast, try again later.");
          }
        } finally {
          if (!cancelled) setIsLoading(false);
        }
      }
    };

    if (!isLoading && !audioSrc) load();
    return () => { cancelled = true; };
  }, [bookId, chapter.id, selectedTone, selectedLanguage]);

  const handleToggleGeneration = async () => {
    if (isLoading) {
      const key = podcastGenKeyRef.current;
      const inflight = inflightPodcastMap.get(key);
      if (inflight) inflight.abort();
      setIsLoading(false);
      setHasInitiated(true);
      setPartial(true); // script + finished lines are cached → RESUME
      logGenerationPartial('podcastAudio', inflight?.run); // stopped part-way → tag delivered work "(Partial)"
      return;
    }

    const genKey = buildCacheKey(bookId, chapter.id, 'podcast-audio', selectedTone, selectedLanguage);
    podcastGenKeyRef.current = genKey;

    const prior = inflightPodcastMap.get(genKey);
    if (prior && !prior.signal.aborted) return;
    if (prior) await prior.promise.catch(() => null);
    if (podcastGenKeyRef.current !== genKey || inflightPodcastMap.has(genKey)) return;
    const gate = await ensureCredits('podcastAudio');
    if (podcastGenKeyRef.current !== genKey || inflightPodcastMap.has(genKey)) return;
    if (!gate.ok) { setCreditTier(gate.tier); return; }

    // Only a RESUME (stopped mid-generation) reuses the paid script + finished lines. A REGENERATE must
    // drop the finished episode + its saved playback position so the player doesn't keep showing the old
    // podcast's progress, AND must force a FRESH script (see `resuming` gate on cachedScript below) —
    // otherwise it just replays the old/broken script and the cached lines flash by instantly.
    const resuming = partial;
    if (!resuming) {
      if (audioSrc) { URL.revokeObjectURL(audioSrc); setAudioSrc(null); }
      setCurrentTime(0); setDuration(0); setPlaybackProgress(0); setIsPlaying(false); setActiveIndex(-1);
      podcastPlaybackPositions.delete(genKey);
    }

    setIsLoading(true);
    setHasInitiated(true);
    setError(null);
    setCreditTier(null);
    const run = beginUsageSession('Audio generation',bookTitle);
    const genAbort = new AbortController();
    genAbortRef.current = genAbort;
    let scriptSaved = resuming;

    // Capture values for the closure (survives unmount)
    const capturedFileContext = fileContext;
    const capturedChapter = chapter;
    const capturedChapterLabel = chapterFileLabel(chapter, allChapters);
    const capturedTone = selectedTone;
    const capturedHosts = hosts;
    const capturedLanguage = selectedLanguage;
    const capturedBookId = bookId;
    const capturedBookTitle = bookTitle;

    const genPromise = (async (): Promise<{ audioBlob: Blob; script: string; episodeTitle: string } | null> => {
      try {
        const targetLang = capturedLanguage === 'Original' ? 'the source language of the document' : capturedLanguage;
        const scriptKey = buildCacheKey(capturedBookId, capturedChapter.id, 'podcast-script', capturedTone, capturedLanguage);
        // RESUME: reuse a cached script (from a prior partial) so the dialogue + per-line keys match → no script re-charge.
        let cachedScript: { script: string; episodeTitle: string } | undefined;
        // RESUME reuses the paid script; REGENERATE/INITIATE force a fresh one.
        if (resuming) { try { const sf = await getFileOrCloud(scriptKey); if (sf) cachedScript = { script: await sf.blob.text(), episodeTitle: readPodcastTitle(genKey) || '' }; } catch {} }
        const lineKey = (voice: string, text: string) => buildCacheKey(capturedBookId, capturedChapter.id, 'podcast-line', capturedTone, capturedLanguage, voice, hashLine(text));
        const lineCache = {
          get: async (voice: string, text: string) => { try { const f = await getFile(lineKey(voice, text)); return f ? await f.blob.text() : null; } catch { return null; } },
          set: async (voice: string, text: string, b64: string) => { await saveFile(lineKey(voice, text), new Blob([b64], { type: 'text/plain' }), { filename: 'podcast-line', mimeType: 'text/plain', timestamp: Date.now(), bookId: capturedBookId, bookTitle: capturedBookTitle, chapterId: capturedChapter.id, componentSource: 'podcast', fileType: 'podcast-line' }).catch(() => {}); },
        };
        const result = await generatePodcastAudio(capturedFileContext, capturedChapter, capturedTone, capturedHosts, targetLang,
          (phase) => setPodProgress(phase === 'script' ? 'WRITING_SCRIPT...' : 'GENERATING_AUDIO...'),
          {
            run, signal: genAbort.signal,
            onProgress: (d, t) => setPodProgress(`VOICE_${d}_OF_${t}...`),
            lineCache,
            cachedScript,
            onScript: async (script, title) => {
              // Cache the fresh script IMMEDIATELY so a partial STOP leaves a resumable state.
              await saveFile(scriptKey, new Blob([script], { type: 'text/plain' }), { filename: `Script-${capturedLanguage}-${capturedChapterLabel}-${titleCase(capturedTone, 20)}-${capturedHosts.host1}&${capturedHosts.host2}.txt`, mimeType: 'text/plain', timestamp: Date.now(), bookId: capturedBookId, bookTitle: capturedBookTitle, chapterId: capturedChapter.id, componentSource: 'podcast', fileType: 'podcast-script' }).catch(() => {});
              scriptSaved = true;
              writePodcastTitle(genKey, title);
            },
          });
        if (genAbort.signal.aborted) return null;
        const audioBlob = pcmToWavBlob(result.audio);

        // Cache results (runs even if component is unmounted)
        const audioCacheKey = buildCacheKey(capturedBookId, capturedChapter.id, 'podcast-audio', capturedTone, capturedLanguage);
        saveFile(audioCacheKey, audioBlob, {
          filename: `Podcast-${capturedLanguage}-${capturedChapterLabel}-${titleCase(capturedTone, 20)}-${capturedHosts.host1}&${capturedHosts.host2}.wav`,
          mimeType: 'audio/wav',
          timestamp: Date.now(),
          bookId: capturedBookId,
          bookTitle: capturedBookTitle,
          chapterId: capturedChapter.id,
          componentSource: 'podcast',
          fileType: 'podcast-audio',
        }).catch(e => console.warn('Cache save failed:', e));
        const scriptBlob = new Blob([result.script], { type: 'text/plain' });
        const scriptCacheKey = buildCacheKey(capturedBookId, capturedChapter.id, 'podcast-script', capturedTone, capturedLanguage);
        saveFile(scriptCacheKey, scriptBlob, {
          filename: `Script-${capturedLanguage}-${capturedChapterLabel}-${titleCase(capturedTone, 20)}-${capturedHosts.host1}&${capturedHosts.host2}.txt`,
          mimeType: 'text/plain',
          timestamp: Date.now(),
          bookId: capturedBookId,
          bookTitle: capturedBookTitle,
          chapterId: capturedChapter.id,
          componentSource: 'podcast',
          fileType: 'podcast-script',
        }).catch(e => console.warn('Cache save failed:', e));

        trackGeneration({ bookId: capturedBookId, chapterIndex: capturedChapter.id, module: 'podcast', provider: 'gemini', inputChars: capturedChapter.content?.length || 0 });
        return { audioBlob, script: result.script, episodeTitle: result.episodeTitle || capturedChapter.title };
      } catch (e: any) {
        if (genAbort.signal.aborted) return null;
        if (scriptSaved) {
          if (podcastGenKeyRef.current === genKey) setPartial(true);
          logGenerationPartial('podcastAudio', run);
        }
        trackGeneration({ bookId: capturedBookId, chapterIndex: capturedChapter.id, module: 'podcast', status: 'failed', errorMessage: e?.message });
        throw e;
      } finally {
        if (inflightPodcastMap.get(genKey)?.run === run) inflightPodcastMap.delete(genKey);
      }
    })();

    inflightPodcastMap.set(genKey, { run, signal:genAbort.signal, promise:genPromise, abort: () => genAbort.abort() });

    try {
      const result = await genPromise;
      if (podcastGenKeyRef.current === genKey && result) {
        setPartial(false); // completed → no longer a partial
        setAudioSrc(URL.createObjectURL(result.audioBlob));
        setScript(result.script);
        setEpisodeTitle(result.episodeTitle); lastEpisodeTitle = result.episodeTitle; writePodcastTitle(genKey, result.episodeTitle);
        setActiveIndex(-1);
      }
    } catch (e: any) {
      if (!genAbort.signal.aborted && podcastGenKeyRef.current === genKey) {
        if (isInsufficientCreditsError(e)) setCreditTier(getCachedTier()?.tier ?? 'free');
        else setError(e.message ? scrubVendor(e.message) : "Failed to generate podcast. Please try again.");
      }
    } finally {
      if (genAbortRef.current === genAbort && podcastGenKeyRef.current === genKey) {
        setIsLoading(false);
      }
    }
  };

  const togglePlay = async () => {
    if (!audioRef.current) return;
    if (isPlaying) {
      audioRef.current.pause();
      setIsPlaying(false);
    } else {
      if (!audioContextRef.current) initAudioVisualizer();
      if (audioContextRef.current?.state === 'suspended') audioContextRef.current.resume();
      // AWAIT play(): on iOS an un-awaited rejected play() left isPlaying=true while nothing played,
      // so the next taps desynced into "pause does nothing / replays the last word". Set state only on
      // a resolved play.
      try { await audioRef.current.play(); setIsPlaying(true); }
      catch (e: any) { if (e?.name !== 'AbortError') console.error('Playback failed:', e); setIsPlaying(false); }
    }
  };

  const initAudioVisualizer = () => {
    if (!audioRef.current || audioContextRef.current) return;
    // iOS Safari: createMediaElementSource CAPTURES the <audio> element, after which pause() doesn't
    // reliably stop output and playbackRate (2x) skips/drops words. Skip the Web Audio analyser on iOS
    // — the canvas visualizer just stays idle (the draw loop guards a null analyser), and audio plays,
    // pauses, and changes speed natively & correctly.
    if (isIOS()) return;
    try {
      const AudioContext = window.AudioContext || (window as any).webkitAudioContext;
      const ctx = new AudioContext();
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 512;
      const source = ctx.createMediaElementSource(audioRef.current);
      source.connect(analyser);
      analyser.connect(ctx.destination);
      audioContextRef.current = ctx;
      analyserRef.current = analyser;

      const particles: QuantumParticle[] = [];
      const particleCount = 250;
      for (let i = 0; i < particleCount; i++) {
        const typeRand = Math.random();
        particles.push({
          x: Math.random() * 1800,
          y: Math.random() * 250,
          vx: (Math.random() - 0.5) * 2,
          vy: (Math.random() - 0.5) * 2,
          size: Math.random() * 2 + 0.5,
          targetSize: 1,
          hue: 180 + Math.random() * 40,
          alpha: Math.random() * 0.4 + 0.1,
          intensity: 0,
          angle: Math.random() * Math.PI * 2,
          type: typeRand > 0.9 ? 'data' : typeRand > 0.7 ? 'shimmer' : 'pixel',
          life: Math.random()
        });
      }
      particlesRef.current = particles;
    } catch (e) { console.warn("Visualizer failed", e); }
  };

  const handleTimeUpdate = () => {
    if (audioRef.current) {
      const audio = audioRef.current;
      setCurrentTime(audio.currentTime);
      setDuration(audio.duration || 0);
      setPlaybackProgress(audio.duration > 0 ? (audio.currentTime / audio.duration) * 100 : 0);
      if (podcastGenKeyRef.current && audio.currentTime > 0.1) {
        podcastPlaybackPositions.set(podcastGenKeyRef.current, audio.currentTime);
      }
    }
  };

  // Restore the saved position when the audio (re)loads, so returning to the net_cast
  // doesn't lose progress.
  const handleLoadedMetadata = () => {
    if (!audioRef.current) return;
    const d = audioRef.current.duration || 0;
    const saved = podcastGenKeyRef.current ? podcastPlaybackPositions.get(podcastGenKeyRef.current) : undefined;
    if (saved !== undefined && saved > 0.1 && saved < d - 0.1) {
      audioRef.current.currentTime = saved;
    }
    handleTimeUpdate();
  };

  const handleSeek = (e: React.ChangeEvent<HTMLInputElement>) => {
    const val = parseFloat(e.target.value);
    if (audioRef.current && duration) {
      audioRef.current.currentTime = (val / 100) * duration;
    }
  };

  const seekToSegment = async (idx: number) => {
    if (!audioRef.current || !duration || idx < 0 || idx >= segments.length) return;
    const targetTime = segments[idx].startPct * duration;
    audioRef.current.currentTime = targetTime;
    setActiveIndex(idx);
    if (!isPlaying) {
      if (!audioContextRef.current) initAudioVisualizer();
      if (audioContextRef.current?.state === 'suspended') audioContextRef.current.resume();
      try { await audioRef.current.play(); setIsPlaying(true); } catch (e) { /* ignore */ }
    }
  };

  const formatTime = (seconds: number): string => {
    if (!seconds || isNaN(seconds)) return "00:00";
    const mins = Math.floor(seconds / 60);
    const secs = Math.floor(seconds % 60);
    return `${mins.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}`;
  };

  useEffect(() => {
    if (audioRef.current) {
      audioRef.current.playbackRate = playbackRate;
    }
  }, [playbackRate, audioSrc]);
  // Persist the chosen speed per-module → survives style/language changes AND remounts (module switch).
  useEffect(() => { writeStoredValue('podcast_playback_rate', String(playbackRate)); }, [playbackRate]);

  useEffect(() => {
    if (!isPlaying || !audioRef.current) {
      if (animationRef.current) cancelAnimationFrame(animationRef.current);
      return;
    }
    const audio = audioRef.current;
    const onIOS = isIOS();

    const draw = () => {
      if (audio && audio.duration) {
        const currentPct = audio.currentTime / audio.duration;
        const index = segments.findIndex(s => currentPct >= s.startPct && currentPct < s.endPct);
        if (index !== -1 && index !== activeIndex) {
          setActiveIndex(index);
          segmentRefs.current[index]?.scrollIntoView({ behavior: 'smooth', block: 'center' });
        }
      }
      
      if (canvasRef.current && (analyserRef.current || onIOS) && !isPlayerMinimized) {
        const canvas = canvasRef.current;
        const ctx = canvas.getContext('2d');
        if (ctx) {
          const bufferLength = analyserRef.current ? analyserRef.current.frequencyBinCount : 256;
          const dataArray = new Uint8Array(bufferLength);
          if (analyserRef.current) {
            analyserRef.current.getByteFrequencyData(dataArray);
          } else {
            // iOS has no Web Audio analyser (it breaks pause/speed) → synthesize a lively, playback-
            // driven spectrum so the visualizer still moves while playing.
            const t = audio.currentTime || 0;
            for (let i = 0; i < bufferLength; i++) {
              const wave = Math.sin(t * 4 + i * 0.25) * 0.5 + 0.5;
              const flicker = Math.sin(t * 13 + i * 1.3) * 0.3 + 0.3;
              const rolloff = 1 - (i / bufferLength) * 0.6;
              dataArray[i] = Math.min(255, Math.floor((wave * 0.6 + flicker * 0.4) * 210 * rolloff));
            }
          }

          let bass = 0; 
          let mid = 0;
          let high = 0;
          const split1 = Math.floor(bufferLength * 0.1);
          const split2 = Math.floor(bufferLength * 0.4);

          for (let i = 0; i < split1; i++) bass += dataArray[i];
          for (let i = split1; i < split2; i++) mid += dataArray[i];
          for (let i = split2; i < bufferLength; i++) high += dataArray[i];

          bass = (bass / split1) / 255;
          mid = (mid / (split2 - split1)) / 255;
          high = (high / (bufferLength - split2)) / 255;

          ctx.fillStyle = canvasFadeFor(ctx, 0.2);
          ctx.fillRect(0, 0, canvas.width, canvas.height);
          
          const centerX = canvas.width / 2;
          const centerY = canvas.height / 2;

          ctx.save();
          ctx.globalCompositeOperation = isLightTheme() ? 'source-over' : 'lighter';
          const waveCount = 3;
          for (let w = 0; w < waveCount; w++) {
            ctx.beginPath();
            ctx.lineWidth = 1.5 + (w * 0.5);
            ctx.strokeStyle = `hsla(${vizHue(w * 20)}, ${vizSat()}%, ${vizL(70)}%, ${0.2 + mid * 0.5})`;
            
            const amplitude = (60 + w * 20) * (bass + mid * 0.5);
            const freq = 0.005 + (w * 0.002);
            const offset = Date.now() * 0.002 + (w * Math.PI);

            ctx.moveTo(0, centerY);
            for (let x = 0; x < canvas.width; x += 10) {
              const y = centerY + Math.sin(x * freq + offset) * amplitude * Math.sin(x / canvas.width * Math.PI);
              ctx.lineTo(x, y);
            }
            ctx.stroke();
            ctx.shadowBlur = 10 * bass;
            ctx.shadowColor = `rgba(${accentRgb()}, 0.8)`;
          }
          ctx.restore();

          const barWidth = (canvas.width / bufferLength) * 2.5;
          let barX = 0;
          ctx.save();
          ctx.globalCompositeOperation = isLightTheme() ? 'source-over' : 'screen';
          for (let i = 0; i < bufferLength / 2; i++) {
            const barHeight = (dataArray[i] / 255) * 120;
            const hue = 180 + (i / bufferLength) * 100;
            const drawBar = (x: number) => {
              const grad = ctx.createLinearGradient(x, centerY - barHeight/2, x, centerY + barHeight/2);
              grad.addColorStop(0, `hsla(${vizHue(hue - 180)}, ${vizSat()}%, 50%, 0)`);
              grad.addColorStop(0.5, `hsla(${vizHue(hue - 180)}, ${vizSat()}%, ${vizL(70)}%, ${0.6 * mid})`);
              grad.addColorStop(1, `hsla(${vizHue(hue - 180)}, ${vizSat()}%, 50%, 0)`);
              ctx.fillStyle = grad;
              ctx.fillRect(x, centerY - barHeight/2, barWidth - 1, barHeight);
            };
            drawBar(centerX + barX);
            drawBar(centerX - barX - barWidth);
            barX += barWidth;
          }
          ctx.restore();
          
          particlesRef.current.forEach((p, i) => {
            p.life -= 0.002;
            if (p.life <= 0) {
                p.life = 1;
                p.x = Math.random() * canvas.width;
                p.y = Math.random() * canvas.height;
            }
            const driftForce = (mid * 1.5) + 0.2;
            p.vx += (Math.random() - 0.5) * driftForce;
            p.vy += (Math.random() - 0.5) * driftForce;
            p.vx *= 0.98;
            p.vy *= 0.98;
            p.x += p.vx;
            p.y += p.vy;
            const alpha = p.life * (0.1 + high * 0.8);
            ctx.fillStyle = `hsla(${vizHue(p.hue - 180)}, ${vizSat()}%, ${vizL(80)}%, ${alpha})`;
            if (p.type === 'data') {
                ctx.font = '6px monospace';
                ctx.fillText(Math.random() > 0.5 ? '1' : '0', p.x, p.y);
            } else if (p.type === 'shimmer') {
                ctx.beginPath();
                ctx.arc(p.x, p.y, p.size * (1 + high * 4), 0, Math.PI * 2);
                ctx.fill();
            } else {
                ctx.beginPath();
                ctx.arc(p.x, p.y, p.size, 0, Math.PI * 2);
                ctx.fill();
            }
          });
          const coreSize = 30 + (bass * 60);
          const coreGradient = ctx.createRadialGradient(centerX, centerY, 0, centerX, centerY, coreSize);
          coreGradient.addColorStop(0, isLightTheme() ? `rgba(${accentRgb()}, ${0.15 * bass})` : `rgba(255, 255, 255, ${0.4 * bass})`);
          coreGradient.addColorStop(0.3, `rgba(${accentRgb()}, ${0.2 * mid})`);
          coreGradient.addColorStop(1, 'transparent');
          ctx.fillStyle = coreGradient;
          ctx.beginPath();
          ctx.arc(centerX, centerY, coreSize, 0, Math.PI * 2);
          ctx.fill();
        }
      }
      animationRef.current = requestAnimationFrame(draw);
    };
    draw();
    return () => { if (animationRef.current) cancelAnimationFrame(animationRef.current); };
  }, [isPlaying, segments, activeIndex, isPlayerMinimized]);

  const downloadScript = async () => {
    if (!script) return;
    const fn = `Script-${selectedLanguage}-ch${chapter.id}-${titleCase(selectedTone, 20)}-${hosts.host1}&${hosts.host2}.txt`;
    await exportBlob(new Blob([script], { type: 'text/plain' }), fn);
  };

  return (
    <div className="h-full flex flex-col font-sans text-zinc-100 overflow-hidden text-left">
       <div className="hud-panel mb-1.5 md:mb-2 flex items-center justify-between shrink-0 w-full flex-wrap gap-2">
          <div className="hidden md:flex items-center gap-4">
              <div className="flex items-center gap-2 text-fg-hi font-bold tracking-widest uppercase font-mono text-[11px]">
                 <Mic2 size={16} className="text-neon-cyan" />
                 <span>NET_CAST</span>
              </div>
          </div>
          <div className="flex items-center gap-2 md:gap-3 flex-1 md:flex-none justify-between md:justify-end">
              <div className="select-group">
                 <div className="p-1 md:p-1.5 text-zinc-500"><Settings2 size={13} /></div>
                 <NativeSelect value={selectedTone} onChange={(e) => { setSelectedTone(e.target.value); lastPodcastTone = e.target.value; }} className="bg-transparent text-[10px] md:text-[11px] text-neon-cyan outline-none cursor-pointer font-mono uppercase w-[80px] md:w-[112px] bg-void-1">{TONES.map(t => <option key={t} value={t}>{t}</option>)}</NativeSelect>
                 <div className="w-[1px] h-3.5 bg-zinc-700"></div>
                 <div className="p-1 md:p-1.5 text-zinc-500"><Globe size={13} /></div>
                 <NativeSelect value={selectedLanguage} onChange={(e) => { setSelectedLanguage(e.target.value); lastPodcastLanguage = e.target.value; writeStoredValue('podcast_language', e.target.value); }} className="bg-transparent text-[10px] md:text-[11px] text-neon-cyan outline-none cursor-pointer font-mono uppercase w-[80px] md:w-[112px] bg-void-1">{LANGUAGES.map(lang => <option key={lang} value={lang}>{lang}</option>)}</NativeSelect>
              </div>
              <button
                onClick={handleToggleGeneration}
                title={genButton({ generating: isLoading, pending: partial ? 1 : 0, resultExists: !!audioSrc }).title}
                className={`btn-action ${isLoading ? 'btn-stop' : 'btn-go'}`}
              >
                 {isLoading ? <Square size={13} fill="currentColor" /> : partial ? <Play size={13} fill="currentColor" /> : audioSrc ? <RefreshCw size={13} /> : <Sparkles size={13} />}
                 {genButton({ generating: isLoading, pending: partial ? 1 : 0, resultExists: !!audioSrc }).label}
              </button>
          </div>
       </div>

       <div className="flex-1 flex flex-col gap-1.5 md:gap-2 overflow-hidden w-full">
           <div className={`content-panel rounded-lg p-0 relative overflow-hidden shrink-0 flex flex-col shadow-2xl transition-all duration-300 ease-in-out ${isPlayerMinimized ? 'h-[42px] md:h-[50px]' : 'aspect-[2/1] md:aspect-auto md:h-[277px]'}`}>
               {!isPlayerMinimized && (
                   <div className="flex-1 bg-void-0 w-full flex items-center justify-center overflow-hidden relative group border-b border-zinc-900">
                      
                      {audioSrc && !isLoading && episodeTitle && (
                        <div className="absolute inset-0 flex items-center justify-center z-50 pointer-events-none isolate">
                            <div className="relative max-w-[90%] px-8 py-4 overflow-hidden">
                               <span className="content-font font-black text-neon-red uppercase italic flex items-center gap-4 justify-center text-center leading-tight whitespace-nowrap" style={{ fontSize: 'clamp(10px, 2.5vw, 16px)', letterSpacing: '0.2em' }}>
                                  <div className="w-3 h-3 rounded-full bg-neon-red shadow-glow-red animate-pulse shrink-0"></div>
                                  {episodeTitle.toUpperCase()}
                               </span>
                            </div>
                        </div>
                      )}

                      {isLoading ? (
                        <div className="z-20 animate-fade-in">
                          <Loader text={podProgress} />
                        </div>
                      ) : audioSrc ? (
                        <canvas ref={canvasRef} width={1800} height={250} className="w-full h-full opacity-100" />
                      ) : (
                        <EmptyState icon={Mic2} label="Cast_Core_Idle" />
                      )}

                      {/* Progress Bar Overlay */}
                      <div className="absolute bottom-0 left-0 w-full h-0.5 md:h-1 bg-zinc-900 z-30 group cursor-pointer">
                        <input 
                          type="range" min="0" max="100" step="0.01" 
                          value={playbackProgress} onChange={handleSeek} 
                          disabled={!audioSrc} 
                          className="absolute inset-0 w-full h-full opacity-0 cursor-pointer z-40" 
                        />
                        <div className="h-full bg-neon-cyan relative transition-none shadow-glow-sm" style={{ width: `${playbackProgress}%` }} />
                      </div>
                   </div>
               )}
               <div className={`bg-void-0 p-1 md:p-2 ${isPlayerMinimized ? 'h-full' : 'h-[42px] md:h-[50px]'} flex items-center overflow-hidden min-w-0 gap-1`}>
                   <div className="flex-1 flex items-center gap-1 min-w-0">
                       <NativeSelect value={playbackRate} onChange={(e) => setPlaybackRate(Number(e.target.value))} className="md:hidden bg-void-1 text-[10px] text-neon-cyan font-mono uppercase text-center appearance-none outline-none border border-zinc-800 rounded-sm px-1 py-1 w-[44px] shrink-0">{SPEEDS.map(s => <option key={s} value={s}>{s.toFixed(2)}x</option>)}</NativeSelect>
                       <span className="md:hidden text-[8px] font-mono text-zinc-600 shrink-0">{formatTime(currentTime)}/{formatTime(duration)}</span>
                       <div className="hidden md:flex items-center gap-3 text-[10px] font-mono uppercase overflow-hidden">
                            {SPEEDS.map(s => (
                              <button
                                key={s}
                                onClick={() => setPlaybackRate(s)}
                                className={`transition-colors font-mono ${playbackRate === s ? 'text-neon-cyan font-bold underline underline-offset-4' : 'text-zinc-600 hover:text-zinc-400'}`}
                              >
                                {s.toFixed(2)}x
                              </button>
                            ))}
                       </div>
                   </div>
                   <div className="flex items-center justify-center gap-2 md:gap-5 shrink-0">
                       <button onClick={() => { if(audioRef.current) audioRef.current.currentTime -= 15; }} disabled={!audioSrc} aria-label="Rewind 15 seconds" className="p-1 md:p-1.5 !min-h-0 aspect-square text-zinc-500 hover:text-neon-cyan transition hover:bg-zinc-900 rounded-full disabled:opacity-30 active:scale-90"><RotateCcw size={14} /></button>
                       <button onClick={togglePlay} disabled={!audioSrc} aria-label="Play/pause" className={`w-7 h-7 md:w-8 md:h-8 !min-h-0 rounded-full transition-all flex items-center justify-center border-2 shrink-0 active:scale-95 ${isPlaying ? 'bg-transparent border-neon-cyan text-neon-cyan shadow-glow-cyan' : 'bg-neon-cyan border-neon-cyan text-[var(--on-accent)] shadow-glow-press hover:scale-105'}`}>{isPlaying ? <Pause size={14} fill="currentColor" /> : <Play size={14} fill="currentColor" className="ml-0.5" />}</button>
                       <button onClick={() => { if(audioRef.current) audioRef.current.currentTime += 15; }} disabled={!audioSrc} aria-label="Forward 15 seconds" className="p-1 md:p-1.5 !min-h-0 aspect-square text-zinc-500 hover:text-neon-cyan transition hover:bg-zinc-900 rounded-full disabled:opacity-30 active:scale-90"><RotateCw size={14} /></button>
                   </div>
                   <div className="flex-1 flex items-center justify-end gap-0.5 md:gap-2 min-w-0">
                       <span className="hidden md:inline text-[10px] font-mono text-zinc-600 shrink-0">{formatTime(currentTime)}/{formatTime(duration)}</span>
                       <button onClick={downloadScript} disabled={!script} className={`p-1 md:p-2 !min-h-0 aspect-square text-zinc-600 transition rounded-full shrink-0 active:scale-90 ${script ? 'hover:text-neon-cyan hover:bg-zinc-900' : 'opacity-30'}`} title="Export"><FileDown size={14} /></button>
                       <a href={audioSrc || '#'} download={`Podcast-${selectedLanguage}-ch${chapter.id}-${titleCase(selectedTone, 20)}-${hosts.host1}&${hosts.host2}.wav`} className={`p-1 md:p-2 !min-h-0 aspect-square text-zinc-600 transition rounded-full shrink-0 active:scale-90 ${audioSrc ? 'hover:text-neon-cyan hover:bg-zinc-900' : 'opacity-30'}`} onClick={async (e) => { e.preventDefault(); if (!audioSrc) return; const b = await fetch(audioSrc).then(r => r.blob()); await exportBlob(b, `Podcast-${selectedLanguage}-ch${chapter.id}-${titleCase(selectedTone, 20)}-${hosts.host1}&${hosts.host2}.wav`); }} title="Export"><Download size={14} /></a>
                       <button onClick={async () => { if (!audioSrc) return; const r = await fetch(audioSrc); const b = await r.blob(); const fn = `Podcast-${selectedLanguage}-ch${chapter.id}-${titleCase(selectedTone, 20)}-${hosts.host1}&${hosts.host2}.wav`; shareFile(b, fn, `${chapter.title} - ${selectedTone} Podcast`); }} disabled={!audioSrc} className={`p-1 md:p-2 !min-h-0 aspect-square text-zinc-600 transition rounded-full shrink-0 active:scale-90 ${audioSrc ? 'hover:text-neon-cyan hover:bg-zinc-900' : 'opacity-30'}`} title="Share"><Share2 size={14} /></button>
                       <button onClick={() => {
                         const nextMinimized = !isPlayerMinimized;
                         setIsPlayerMinimized(nextMinimized);
                         lastPodcastPlayerMinimized = nextMinimized;
                         writeStoredValue('podcast_player_minimized', String(nextMinimized));
                       }} className="p-1 md:p-2 !min-h-0 aspect-square text-zinc-600 hover:text-neon-cyan transition rounded-full bg-zinc-900/50 shrink-0 active:scale-90" title={isPlayerMinimized ? "Expand Player" : "Minimize Player"}>{isPlayerMinimized ? <Maximize2 size={14} /> : <Minimize2 size={14} />}</button>
                   </div>
               </div>
           </div>
           <audio 
             ref={audioRef} 
             src={audioSrc || undefined} 
             onEnded={() => setIsPlaying(false)} 
             onPlay={() => { if(audioRef.current) audioRef.current.playbackRate = playbackRate; }}
             onTimeUpdate={handleTimeUpdate}
             onLoadedMetadata={handleLoadedMetadata}
             className="hidden" 
           />
           {segments.length > 0 ? (
               <div className="flex-1 min-h-0 content-panel rounded-lg overflow-hidden flex flex-col shadow-lg">
                  <div ref={scriptContainerRef} className="flex-1 overflow-y-auto p-6 space-y-8 scroll-smooth custom-scrollbar content-font text-sm">
                    {segments.map((seg, idx) => {
                      const isActive = idx === activeIndex;
                      const h1 = hosts.host1.toUpperCase();
                      const h2 = hosts.host2.toUpperCase();
                      const cur = seg.speaker.toUpperCase();
                      const leftAligned = cur === h1 || cur.includes(h1);
                      return (
                        <div key={idx} ref={el => { segmentRefs.current[idx] = el; }} className={`flex w-full ${leftAligned ? 'justify-start' : 'justify-end'} animate-fade-in`}>
                            <div onClick={() => seekToSegment(idx)} className={`relative max-w-[85%] rounded-sm p-4 pt-5 border transition-all duration-300 cursor-pointer ${isActive ? (leftAligned ? 'bg-neon-cyan/10 border-neon-cyan shadow-[0_0_20px_rgb(var(--neon-cyan-rgb)/0.3)] scale-[1.02]' : 'bg-neon-red/10 border-neon-red shadow-[0_0_20px_rgb(var(--neon-red-rgb)/0.3)] scale-[1.02]') : 'bg-zinc-900/30 border-zinc-800 hover:border-zinc-700'}`}>
                                <div className={`absolute -top-2.5 px-2 py-0.5 text-[9px] font-bold uppercase tracking-wider border ${leftAligned ? 'left-4 bg-void-1 border-neon-cyan/60 text-neon-cyan' : 'right-4 bg-void-1 border-neon-red/60 text-neon-red'}`}>{seg.speaker}</div>
                                <p className={`leading-relaxed transition-colors duration-300 ${isActive ? 'text-fg-hi font-medium' : 'text-zinc-400'}`}>{seg.text}</p>
                                {isActive && <div className={`absolute top-1/2 -translate-y-1/2 w-1.5 h-1/2 rounded-full ${leftAligned ? '-left-0.5 bg-neon-cyan shadow-glow-sm' : '-right-0.5 bg-neon-red shadow-[0_0_10px_#ff003c]'}`}></div>}
                            </div>
                        </div>
                      );
                    })}
                  </div>
               </div>
           ) : !isLoading && !error && !creditTier && (
               <EmptyState icon={Mic2} label="Ready_to_Stream" className="flex-1 rounded-lg shadow-lg min-h-[200px] border border-zinc-800 bg-void-0" />
           )}
           {creditTier && (
               <div className="flex-1 content-panel rounded-lg flex items-center justify-center min-h-[200px]">
                   <CreditNotice tier={creditTier} />
               </div>
           )}
           {error && !creditTier && (
               <div className="flex-1 content-panel rounded-lg flex items-center justify-center min-h-[200px]">
                   <StatusMessage variant="error" title={error} action={{ label: 'Retry', onClick: handleToggleGeneration }} />
               </div>
           )}
       </div>
    </div>
  );
};
