

import {exportBlob, getMarkedVideoBlob, isFreeTier } from '../utils/exportGate';
import React, { useState, useRef, useEffect } from 'react';
import { NativeSelect } from './ui/NativeSelect';
import { Film, Download, RotateCcw, Settings2, MonitorPlay, Globe, Square, RefreshCw, Play, Pause, RotateCw, Volume2, VolumeX, Maximize2, Minimize2, Gauge, Share2, Sparkles } from 'lucide-react';
import { Chapter, FileContext } from '../types';
import { generateSummaryVideo, generateSeedanceVideo, getVideoModel, logGenerationPartial } from '../services/gemini';
import { Loader } from './ui/Loader';
import { LoaderMatrix } from './ui/LoaderMatrix'; // backup option 2 (matrix)
import { LoaderScroll } from './ui/LoaderScroll';
import { EmptyState } from './ui/EmptyState';
import { StatusMessage } from './ui/StatusMessage';
import { CreditNotice } from './ui/CreditNotice';
import { CORE_VIDEO_SECONDS, CORE_VIDEO_SIZE, ULTRA_VIDEO_FORMAT, ULTRA_VIDEO_MODEL, ULTRA_VIDEO_SECONDS, VIDEO_CLIP_CREDITS, creditsForAction, videoStartIssue } from '../services/pricing';
import { ensureCredits, isInsufficientCreditsError, isVideoBlockedError, getCachedTier } from '../services/credits';
import { shareFile } from '../utils/share';
import { titleCase, chapterFileLabel } from '../utils/filename';
import { genButton } from '../utils/genButton';
import { trackGeneration, trackShare, trackError } from '../utils/analytics';
import { saveFile, getFile, buildCacheKey } from '../services/fileCache';
import { isIOS } from '../utils/device';

// iOS Safari video quirk: the "#t=" media fragment (a seek to force a poster frame) can't be satisfied
// during load on iOS (seeking needs byte-range), which stalls the whole load → 00:00/00:00 and a blank
// frame, even though the file is fine (plays when shared/on desktop). So on iOS we drop the "#t=" seek
// (see the <video src> below). Blob URLs play fine for playback on all platforms (data: URLs would hit
// iOS size limits for larger clips), so we keep the blob URL.
const videoSrcFromBlob = (blob: Blob): Promise<string> => Promise.resolve(URL.createObjectURL(blob));
import { getFileOrCloud } from '../services/figureSync';
import { GEN_STYLES } from '../utils/genStyles';

interface Props {
  chapter: Chapter;
  allChapters?: Chapter[];
  fileContext: FileContext;
  bookId: string;
  bookTitle?: string;
  ultraOwner?: string;
}

const STYLES = GEN_STYLES;

// Keep access to saved 1080p videos even when new renders are 720p only.
const RESOLUTIONS = [CORE_VIDEO_SIZE, '1080p'] as const;
const SPEEDS = [0.5, 0.75, 1.0, 1.25, 1.5, 2.0];

// A submitted render still finishes when its component unmounts. Reopening
// the same book must wait for that result rather than starting a second job.
const pendingClips = new Map<string, Promise<void>>();

export const VideoSummary: React.FC<Props> = ({ chapter, allChapters, fileContext, bookId, bookTitle, ultraOwner }) => {
  const [videoUrl, setVideoUrl] = useState<string | null>(null);
  const [status, setStatus] = useState<string>("");
  const [isGenerating, setIsGenerating] = useState(false);
  const [vidPartial, setVidPartial] = useState(false); // prompt paid+cached but video unfinished → RESUME (reuses prompt; render still charges)
  const [error, setError] = useState<string | null>(null);
  const [creditNotice, setCreditNotice] = useState<{
    tier: 'free' | 'plus' | 'pro'; render: number; prepare: boolean; available?: number;
  } | null>(null);
  const [checking, setChecking] = useState(false);
  const [selectedStyle, setSelectedStyle] = useState('Cinematic');
  const [selectedLanguage, setSelectedLanguage] = useState('Original');
  const [selectedResolution, setSelectedResolution] = useState<typeof RESOLUTIONS[number]>(CORE_VIDEO_SIZE);
  const videoModel = getVideoModel();
  const preview = videoModel === ULTRA_VIDEO_MODEL && !!ultraOwner;
  const startIssue = videoStartIssue(videoModel, selectedResolution, undefined, preview);
  const [submitted, setSubmitted] = useState(false);
  // Leave Core and legacy 1080p keys alone. Never feed Core's saved scene
  // into a new render with different duration and sound instructions.
  const variant = preview && selectedResolution === CORE_VIDEO_SIZE ? [ULTRA_VIDEO_FORMAT,ultraOwner!] : [];
  const clipKey = buildCacheKey(bookId,chapter.id,'video',selectedStyle,selectedResolution,...variant);
  const promptKey = buildCacheKey(bookId,chapter.id,'video-prompt',selectedStyle,selectedResolution,...variant);
  const detailsId = React.useId();
  
  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [playbackRate, setPlaybackRate] = useState<number>(() => { try { const v = Number(localStorage.getItem('cine_playback_rate')); return SPEEDS.includes(v) ? v : 1; } catch { return 1; } });
  const [isMuted, setIsMuted] = useState(false);
  const [isFullScreen, setIsFullScreen] = useState(false);
  const [playbackProgress, setPlaybackProgress] = useState(0);
  const [controlsVisible, setControlsVisible] = useState(true);

  const abortCtrlRef = useRef<AbortController | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const controlsTimeoutRef = useRef<number | null>(null);

  // Always discard a stale credit notice on a mode switch.
  useEffect(() => {
    setCreditNotice(null);
    setError(null);
  }, [videoModel]);

  useEffect(() => {
    return () => {
      if (videoUrl?.startsWith('blob:')) URL.revokeObjectURL(videoUrl); // data: URLs need no revoke
    };
  }, [videoUrl]);

  useEffect(() => {
    let cancelled = false;
    setCreditNotice(null);
    setError(null);
    setChecking(false);
    setIsGenerating(false);
    setSubmitted(false);
    // Switching style/resolution/chapter changes WHICH video this is → drop the current
    // clip + reset the player, then load only THIS look's cached video (or leave empty →
    // "Awaiting Render Signal"). Was gated on `!videoUrl`, so the old clip lingered and a
    // style switch never re-synced (Cinematic selector still played the Vaporwave clip).
    setVideoUrl(prev => { if (prev) URL.revokeObjectURL(prev); return null; });
    setIsPlaying(false);
    setCurrentTime(0);
    setDuration(0);
    setPlaybackProgress(0);
    setVidPartial(false);
    const loadCached = async () => {
      try {
        const pending = pendingClips.get(clipKey);
        if (pending) {
          setSubmitted(true);
          setIsGenerating(true);
          setStatus('Waiting for your clip...');
          await pending;
          if (cancelled) return;
          setSubmitted(false);
          setIsGenerating(false);
        }
        const cached = await getFileOrCloud(clipKey);
        if (cached && !cancelled) {
          const src = await videoSrcFromBlob(cached.blob);
          if (!cancelled && !abortCtrlRef.current) setVideoUrl(src);
          else if (src.startsWith('blob:')) URL.revokeObjectURL(src);
          if (!variant.length) return;
        }
        // No video, but if the prompt was already paid for (a prior STOP), offer RESUME (reuses it).
        const pf = await getFileOrCloud(promptKey);
        if (cached && (!pf || pf.metadata.timestamp<=cached.metadata.timestamp)) return;
        const text = await pf?.blob.text();
        if (!cancelled && !abortCtrlRef.current) setVidPartial(!!text?.trim());
      } catch (e) { /* cache miss → idle */ }
    };
    loadCached();
    return () => {
      cancelled = true;
      abortCtrlRef.current?.abort();
      abortCtrlRef.current = null;
    };
  }, [bookId, chapter.id, selectedStyle, selectedResolution, clipKey, promptKey]);

  const handleToggleGeneration = async () => {
    if (submitted) return;
    if (abortCtrlRef.current) {
        if (!isGenerating) return; // never start a second preflight on a rapid click
        abortCtrlRef.current.abort();
        abortCtrlRef.current = null;
        setIsGenerating(false);
        setStatus("");
        if (!preview) logGenerationPartial('videoSeedance');
        return;
    }
    if (startIssue || videoModel !== getVideoModel() || pendingClips.has(clipKey)) return;
    setError(null);
    setCreditNotice(null);
    const ctrl = new AbortController();
    abortCtrlRef.current = ctrl;
    setChecking(true);
    const useSeedance = videoModel.startsWith('dreamina-') || videoModel.startsWith('doubao-seedance');
    const action = useSeedance ? (videoModel.includes('fast') ? 'videoSeedanceFast' : 'videoSeedance') : 'videoUltra';
    const render = creditsForAction(action, videoModel);
    let prepare = true;
    let cachedPrompt: string | undefined;
    let finish: (()=>void) | undefined;
    if (preview) pendingClips.set(clipKey, new Promise<void>(resolve=>{finish=resolve;}));
    try {
      // Only an unfinished clip can resume. Check the actual stored contents
      // again at click time. A regeneration always prepares a new scene.
      if (!videoUrl || (preview && vidPartial)) {
        try {
          const pf = await getFileOrCloud(promptKey);
          const text = await pf?.blob.text();
          if (text?.trim()) cachedPrompt = text;
        } catch { /* Treat an unavailable description as a cache miss. */ }
      }
      if (ctrl.signal.aborted) return;
      prepare = !cachedPrompt;
      setVidPartial(!!cachedPrompt);
      // RESUME must never silently turn into a new billable description.
      if (vidPartial && prepare) {
        setError('Saved scene unavailable. Start again to prepare a new scene.');
        return;
      }
      // New descriptions cost at least one credit. The Worker checks the
      // combined budget against the expanded request before generating it.
      const gate = await ensureCredits(action, render + (prepare ? 1 : 0));
      if (ctrl.signal.aborted || videoModel !== getVideoModel()) return;
      if (!gate.ok) { setCreditNotice({tier:gate.tier, render, prepare, available:gate.available}); return; }
      setChecking(false);
      setIsGenerating(true);
      setStatus("INITIATING_RENDER...");

      if (ctrl.signal.aborted || videoModel !== getVideoModel()) return;

      const targetLang = selectedLanguage === 'Original' ? 'the source language of the document' : selectedLanguage;
      const onPrompt = (prompt: string) => {
        prepare = false;
        return saveFile(promptKey, new Blob([prompt], { type: 'text/plain' }), { filename: 'video-prompt', mimeType: 'text/plain', timestamp: Date.now(), bookId, bookTitle, chapterId: chapter.id, componentSource: 'video', fileType: 'video-prompt' })
          .then(() => { if ((!videoUrl || preview) && abortCtrlRef.current === ctrl) setVidPartial(true); })
          .catch(() => {});
      };
      const progress = (value: string) => { if (!ctrl.signal.aborted) setStatus(value); };
      const videoBlob = useSeedance
        ? await generateSeedanceVideo(fileContext, chapter, progress, selectedStyle, targetLang, selectedResolution, ctrl.signal, cachedPrompt, onPrompt)
        : await generateSummaryVideo(fileContext,chapter,progress,selectedStyle,selectedResolution,ultraOwner,
            ctrl.signal,cachedPrompt,onPrompt,()=>setSubmitted(true));

      // Complete the local save even after switching chapters while a
      // submitted render is in flight. Only paint it in the matching view.
      if (preview || !ctrl.signal.aborted) {
        const saved = saveFile(clipKey, videoBlob, {
          filename: `Video-${chapterFileLabel(chapter, allChapters)}-${titleCase(selectedStyle, 20)}-${preview?'Ultra-':''}${selectedResolution}.mp4`,
          mimeType:'video/mp4', timestamp:Date.now(), bookId, bookTitle,
          chapterId:chapter.id,componentSource:'video',fileType:'video',
        }).catch(()=>{ if (!ctrl.signal.aborted) setError('Download your clip now. It could not be saved on this device.'); });
        if (preview) await saved;
      }

      if (!ctrl.signal.aborted) {
        setVidPartial(false); // video completed → no longer a partial
        const url = await videoSrcFromBlob(videoBlob);
        if (ctrl.signal.aborted) {
          if (url.startsWith('blob:')) URL.revokeObjectURL(url);
          return;
        }
        if (videoUrl?.startsWith('blob:')) URL.revokeObjectURL(videoUrl);
        setVideoUrl(url);
        // Free tier: encode the watermark NOW (background) so a later Share fits inside the
        // tap's activation window instead of falling back to a download.
        if (isFreeTier()) getMarkedVideoBlob(url, `Video-ch${chapter.id}.mp4`).catch(() => {});
        setIsPlaying(false);
        trackGeneration({ bookId, chapterIndex: chapter.id, module: 'video', provider: useSeedance ? 'seedance' : 'google', model: videoModel, inputChars: chapter.content?.length || 0 });
      }
    } catch (e: any) {
      if (!ctrl.signal.aborted) {
        trackGeneration({ bookId, chapterIndex: chapter.id, module: 'video', status: 'failed', errorMessage: 'Video unavailable' });
        if (isInsufficientCreditsError(e)) {
          // The server may have a newer balance or a larger prompt than
          // the minimum check. Do not quote a stale wallet after a hold.
          const fresh = await ensureCredits(action, render).catch(() => null);
          if (!ctrl.signal.aborted) setCreditNotice({
            tier:fresh?.tier ?? getCachedTier()?.tier ?? 'free', render, prepare, available:fresh?.available
          });
        } else if (isVideoBlockedError(e)) {
          setError("This scene couldn't be rendered. Try a different chapter. No rendering credits were used. " +
            (cachedPrompt ? "The saved scene description was reused." : "Preparing the scene description uses credits."));
        } else {
          // A download or connection failure can follow a completed, paid step.
          setError("Video unavailable. Check Credit History for completed steps before trying again.");
        }
      }
    } finally {
      if (finish) { pendingClips.delete(clipKey); finish(); }
      if (abortCtrlRef.current === ctrl) {
        abortCtrlRef.current = null;
        setSubmitted(false);
        setChecking(false);
        setIsGenerating(false);
        setStatus("");
      }
    }
  };

  const togglePlay = async (e?: React.MouseEvent) => {
    if (e) e.stopPropagation();
    if (!videoRef.current || !videoUrl) return;
    
    try {
      if (isPlaying) {
        videoRef.current.pause();
        setIsPlaying(false);
      } else {
        const playPromise = videoRef.current.play();
        if (playPromise !== undefined) {
          await playPromise;
          setIsPlaying(true);
        }
      }
    } catch (err) {
      // Don't swallow the failure — surface it so a real playback problem (unsupported codec/
      // container on iOS, a stale blob) is visible instead of looking like a dead button.
      const e2 = err as { name?: string; message?: string };
      console.error("Video playback failed:", e2?.name, e2?.message, err);
      setIsPlaying(false);
      setError(`Playback failed (${e2?.name || 'error'}) — the generated video may be in a format this browser can't play.`);
    }
  };

  const handleSeek = (e: React.ChangeEvent<HTMLInputElement>) => {
    const val = parseFloat(e.target.value);
    if (videoRef.current && duration) {
       videoRef.current.currentTime = (val / 100) * duration;
    }
  };

  const toggleMute = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (videoRef.current) {
        videoRef.current.muted = !isMuted;
        setIsMuted(!isMuted);
    }
  };

  const toggleFullScreen = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (!containerRef.current) return;
    if (!document.fullscreenElement) {
        containerRef.current.requestFullscreen().catch(err => {
            console.error(`Error attempting to enable full-screen mode: ${err.message}`);
        });
    } else {
        document.exitFullscreen();
    }
  };

  const resetControlsTimeout = () => {
    setControlsVisible(true);
    if (controlsTimeoutRef.current) {
      window.clearTimeout(controlsTimeoutRef.current);
    }
    if (isPlaying) {
      controlsTimeoutRef.current = window.setTimeout(() => {
        setControlsVisible(false);
      }, 3000);
    }
  };

  useEffect(() => {
    const handleFsChange = () => {
      const isFs = !!document.fullscreenElement;
      setIsFullScreen(isFs);
      if (!isFs) setControlsVisible(true);
    };
    document.addEventListener('fullscreenchange', handleFsChange);
    return () => document.removeEventListener('fullscreenchange', handleFsChange);
  }, []);

  const formatTime = (seconds: number): string => {
    if (!seconds || isNaN(seconds)) return "00:00";
    const mins = Math.floor(seconds / 60);
    const secs = Math.floor(seconds % 60);
    return `${mins.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}`;
  };

  const updateProgress = () => {
    if (videoRef.current) {
        setCurrentTime(videoRef.current.currentTime);
        setDuration(videoRef.current.duration || 0);
        setPlaybackProgress((videoRef.current.currentTime / (videoRef.current.duration || 1)) * 100);
    }
  };

  useEffect(() => {
    if (videoRef.current) {
        videoRef.current.playbackRate = playbackRate;
    }
  }, [playbackRate, videoUrl]);
  // Persist the chosen speed per-module → survives remounts (module switch / revisit).
  useEffect(() => { try { localStorage.setItem('cine_playback_rate', String(playbackRate)); } catch { /* ignore */ } }, [playbackRate]);

  const gbv = genButton({ generating: isGenerating, pending: vidPartial ? 1 : 0, resultExists: !!videoUrl });
  const blocked = !isGenerating && !!startIssue;
  const currentStatusLabel = submitted ? 'RENDERING' : blocked ? (videoUrl ? 'VIEW ONLY' : 'UNAVAILABLE') : gbv.label;
  const currentStatusIcon = gbv.label === 'STOP' ? <Square size={13} fill="currentColor" /> : gbv.label === 'RESUME' ? <Play size={13} fill="currentColor" /> : gbv.label === 'REGENERATE' ? <RefreshCw size={13} /> : <Sparkles size={13} />;
  const currentStatusTitle = submitted ? 'Rendering has started. Keep this tab open.' : blocked ? startIssue : gbv.title;
  const offer = startIssue || (
    <>
      <span>{preview ? 'Ultra' : videoUrl ? 'Regenerate in Core' : 'Core'} · {preview ? ULTRA_VIDEO_SECONDS : CORE_VIDEO_SECONDS} seconds · {selectedResolution} · Ambient sound · </span>
      <span className="whitespace-nowrap">{preview ? VIDEO_CLIP_CREDITS.ultra : VIDEO_CLIP_CREDITS.core} credits to render.</span>{' '}
      <span className="inline-block">{vidPartial && (!videoUrl || preview) ? 'No extra credits for your saved description.' : 'A new scene description uses extra credits.'}</span>
    </>
  );

  return (
    <div className="h-full flex flex-col font-sans text-zinc-100 text-left overflow-hidden">
      <div className="hud-panel mb-1.5 md:mb-2 flex items-center justify-between shrink-0 w-full flex-wrap gap-2 z-20">
          <div className="hidden md:flex items-center gap-4">
              <div className="flex items-center gap-2 text-fg-hi font-bold tracking-widest uppercase font-mono text-[11px]">
                 <Film size={16} className="text-neon-cyan" />
                 <span>Cine_Render</span>
              </div>
          </div>
          <div className="flex items-center gap-2 md:gap-3 flex-1 md:flex-none justify-between md:justify-end">
              <div className="select-group">
                 <div className="flex items-center gap-1 md:gap-1.5">
                    <div className="p-1 md:p-1.5 text-zinc-500"><Settings2 size={13} /></div>
                    <NativeSelect value={selectedStyle} onChange={(e) => setSelectedStyle(e.target.value)} className="bg-transparent text-[10px] md:text-[11px] text-neon-cyan outline-none cursor-pointer font-mono uppercase w-[80px] md:w-[112px] bg-void-1">{STYLES.map(t => <option key={t} value={t}>{t}</option>)}</NativeSelect>
                 </div>
                 <div className="w-[1px] h-3.5 bg-zinc-700"></div>
                 <div className="flex items-center gap-1 md:gap-1.5">
                    <div className="p-1 md:p-1.5 text-zinc-500"><Maximize2 size={13} /></div>
                    <NativeSelect aria-label="Video resolution" value={selectedResolution} onChange={(e) => setSelectedResolution(e.target.value as any)} className="bg-transparent text-[10px] md:text-[11px] text-neon-cyan outline-none cursor-pointer font-mono uppercase w-[80px] md:w-[112px] bg-void-1">{RESOLUTIONS.map(res => <option key={res} value={res}>{res}</option>)}</NativeSelect>
                 </div>
              </div>
              <button onClick={handleToggleGeneration} disabled={checking || blocked || submitted} aria-busy={checking || submitted} aria-describedby={isGenerating ? undefined : detailsId} title={currentStatusTitle} className={`btn-action ${blocked || submitted ? 'cursor-not-allowed border border-zinc-700 text-fg-mid' : isGenerating ? 'btn-stop' : 'btn-go'}`}>
                {!blocked && !submitted && currentStatusIcon}
                {checking ? 'CHECKING' : currentStatusLabel}
              </button>
          </div>
      </div>

      {!isGenerating && (
        <p id={detailsId} role="status" className="shrink-0 mb-2 px-1 text-[11px] leading-4 text-fg-mid">
          {offer}
        </p>
      )}
      <div className="flex-1 flex flex-col items-center justify-start relative min-h-0 bg-void-2 rounded-lg border border-zinc-900 shadow-inner overflow-hidden">
        <div className="absolute inset-0 bg-grid opacity-[0.05] pointer-events-none"></div>

        <div
          ref={containerRef}
          onMouseMove={resetControlsTimeout}
          className={`relative w-full h-full flex flex-col shadow-2xl transition-all duration-500 group overflow-hidden shrink-0 ${isFullScreen ? 'bg-black' : 'bg-void-2'}`}
        >
            {!isGenerating && videoUrl && (creditNotice || error) && (
              <div role="alert" className="relative z-20 max-h-[55%] shrink-0 overflow-y-auto py-3 px-5 border-b border-zinc-900 bg-void-0">
                <button type="button" aria-label="Dismiss notice" className="absolute top-0 right-0 w-9 h-9 text-fg-mid hover:text-neon-cyan"
                  onClick={() => { setCreditNotice(null); setError(null); }}>×</button>
                {creditNotice ? <CreditNotice tier={creditNotice.tier} video={creditNotice} />
                  : <StatusMessage variant="error" title={error} />}
              </div>
            )}
            <div className="flex-1 relative flex items-center justify-center overflow-hidden border-b border-zinc-900" onClick={() => videoUrl && togglePlay()}>
                {!videoUrl && !isGenerating && creditNotice && (
                    <div role="alert" className="z-10 max-h-full overflow-y-auto"><CreditNotice tier={creditNotice.tier} video={creditNotice} /></div>
                )}

                {!videoUrl && !isGenerating && !creditNotice && (
                    <div className="z-10 w-full h-full flex flex-col items-center justify-center bg-void-0">
                        <EmptyState icon={Film} label="Cine_Render" className="!h-auto" />
                        {error && <div className="mt-3 px-8"><StatusMessage variant="error" title={error} /></div>}
                    </div>
                )}

                {isGenerating && (
                    <div className="z-20">
                         <Loader text={status} />
                         {submitted && <p role="status" className="px-3 text-center text-[11px] leading-4 text-fg-mid">Keep this tab open. A completed render costs {VIDEO_CLIP_CREDITS.ultra} credits.</p>}
                    </div>
                )}

                {videoUrl && !isGenerating && (
                    <div className="relative m-auto aspect-video max-h-full max-w-full w-full min-h-0">
                        <video 
                            key={videoUrl}
                            ref={videoRef}
                            muted={isMuted}
                            src={videoUrl ? (isIOS() ? videoUrl : `${videoUrl}#t=0.001`) : undefined}
                            onTimeUpdate={updateProgress}
                            onLoadedMetadata={updateProgress}
                            onPlay={() => { 
                                setIsPlaying(true);
                                if(videoRef.current) videoRef.current.playbackRate = playbackRate;
                            }}
                            onPause={() => setIsPlaying(false)}
                            className="h-full w-full object-cover pointer-events-none"
                            playsInline
                        />
                        <div className={`absolute top-3 left-3 z-30 flex gap-2 transition-opacity duration-500 ${controlsVisible ? 'opacity-100' : 'opacity-0'}`}>
                             <div className="bg-void-1/70 backdrop-blur-md px-2 py-0.5 border border-neon-cyan/30 rounded-sm text-[8px] font-mono text-neon-cyan uppercase tracking-widest">Live_Playback</div>
                             <div className="bg-void-1/70 backdrop-blur-md px-2 py-0.5 border border-zinc-700 rounded-sm text-[8px] font-mono text-fg-dim uppercase tracking-widest">{selectedResolution}</div>
                        </div>
                    </div>
                )}
            </div>

            <div className={`w-full bg-void-0 relative z-40 shrink-0 transition-all duration-500 ${!videoUrl ? 'hidden' : ''} ${videoUrl && controlsVisible ? 'opacity-100 translate-y-0' : 'opacity-0 translate-y-full pointer-events-none'}`}>
                <div className="absolute top-0 left-0 w-full h-0.5 md:h-1 bg-zinc-800 hover:h-2 transition-all cursor-pointer z-50 group/progress">
                    <input 
                        type="range" 
                        min="0" max="100" step="0.1" 
                        value={playbackProgress} 
                        onChange={handleSeek} 
                        className="absolute inset-0 w-full h-full opacity-0 cursor-pointer"
                    />
                    <div className="h-full bg-neon-cyan relative pointer-events-none" style={{ width: `${playbackProgress}%` }}>
                        <div className="absolute right-0 top-1/2 -translate-y-1/2 w-3 h-3 bg-fg-hi rounded-full shadow-glow-sm opacity-0 group-hover/progress:opacity-100 transition-opacity"></div>
                    </div>
                </div>

                <div className="flex items-center p-1 md:p-2 h-[42px] md:h-[50px] overflow-hidden min-w-0 gap-1">
                    <div className="flex-1 flex items-center gap-1 min-w-0">
                        <NativeSelect value={playbackRate} onChange={(e) => { setPlaybackRate(Number(e.target.value)); if(videoRef.current) videoRef.current.playbackRate = Number(e.target.value); }} className="md:hidden bg-void-1 text-[10px] text-neon-cyan font-mono uppercase text-center appearance-none outline-none border border-zinc-800 rounded-sm px-1 py-1 w-[44px] shrink-0">{SPEEDS.map(s => <option key={s} value={s}>{s.toFixed(2)}x</option>)}</NativeSelect>
                        <span className="md:hidden text-[8px] font-mono text-zinc-600 shrink-0">{formatTime(currentTime)}/{formatTime(duration)}</span>
                        <div className="hidden md:flex items-center gap-3 text-[10px] font-mono uppercase overflow-hidden">
                            {SPEEDS.map(s => (
                                <button
                                    key={s}
                                    onClick={(e) => { e.stopPropagation(); setPlaybackRate(s); }}
                                    className={`transition-colors font-mono ${playbackRate === s ? 'text-neon-cyan font-bold underline underline-offset-4' : 'text-zinc-600 hover:text-zinc-400'}`}
                                >
                                    {s.toFixed(2)}x
                                </button>
                            ))}
                        </div>
                    </div>

                    <div className="flex items-center justify-center gap-2 md:gap-5 shrink-0">
                        <button aria-label="Rewind 5 seconds" onClick={(e) => { e.stopPropagation(); if(videoRef.current) videoRef.current.currentTime -= 5; }} className="p-1 md:p-1.5 !min-h-0 aspect-square text-zinc-500 hover:text-neon-cyan transition hover:bg-zinc-900 rounded-full active:scale-90"><RotateCcw size={14} /></button>
                        <button aria-label={isPlaying ? "Pause" : "Play"} onClick={togglePlay} className={`w-7 h-7 md:w-8 md:h-8 !min-h-0 rounded-full flex items-center justify-center transition-all shrink-0 border-2 active:scale-95 ${isPlaying ? 'bg-transparent border-neon-cyan text-neon-cyan shadow-glow-cyan' : 'bg-neon-cyan border-neon-cyan text-[var(--on-accent)] shadow-glow-press hover:scale-105'}`}>
                            {isPlaying ? <Pause size={14} fill="currentColor" /> : <Play size={14} fill="currentColor" className="ml-0.5" />}
                        </button>
                        <button aria-label="Forward 5 seconds" onClick={(e) => { e.stopPropagation(); if(videoRef.current) videoRef.current.currentTime += 5; }} className="p-1 md:p-1.5 !min-h-0 aspect-square text-zinc-500 hover:text-neon-cyan transition hover:bg-zinc-900 rounded-full active:scale-90"><RotateCw size={14} /></button>
                    </div>

                    <div className="flex-1 flex items-center justify-end gap-0.5 md:gap-2 min-w-0">
                        <span className="hidden md:inline text-[10px] font-mono text-zinc-600 shrink-0">{formatTime(currentTime)}/{formatTime(duration)}</span>
                        <button aria-label={isMuted ? "Unmute" : "Mute"} onClick={toggleMute} className="p-1 md:p-2 !min-h-0 aspect-square text-zinc-600 hover:text-neon-cyan transition hover:bg-zinc-900 rounded-full shrink-0 active:scale-90">
                            {isMuted ? <VolumeX size={14} /> : <Volume2 size={14} />}
                        </button>
                        <button aria-label="Download video" disabled={!videoUrl} onClick={async (e) => { e.stopPropagation(); if (!videoUrl) return; const fn = `Video-ch${chapter.id}-${titleCase(selectedStyle, 20)}-${selectedResolution}.mp4`; const bl = await getMarkedVideoBlob(videoUrl, fn); exportBlob(bl, fn, { alreadyMarked: true }); }} className="p-1 md:p-2 !min-h-0 aspect-square text-zinc-600 hover:text-neon-cyan transition hover:bg-zinc-900 rounded-full shrink-0 active:scale-90">
                            <Download size={14} />
                        </button>
                        <button onClick={async (e) => { e.stopPropagation(); if (!videoUrl) return; const fn = `Video-ch${chapter.id}-${titleCase(selectedStyle, 20)}-${selectedResolution}.mp4`; const b = await getMarkedVideoBlob(videoUrl, fn); shareFile(b, fn, `${chapter.title} - ${selectedStyle}`, { alreadyMarked: true }); }} className="p-1 md:p-2 !min-h-0 aspect-square text-zinc-600 hover:text-neon-cyan transition hover:bg-zinc-900 rounded-full shrink-0 active:scale-90" title="Share"><Share2 size={14} /></button>
                        <button aria-label={isFullScreen ? "Exit full screen" : "Enter full screen"} onClick={toggleFullScreen} className="p-1 md:p-2 !min-h-0 aspect-square text-zinc-600 hover:text-neon-cyan transition hover:bg-zinc-900 rounded-full shrink-0 active:scale-90">
                            {isFullScreen ? <Minimize2 size={14} /> : <Maximize2 size={14} />}
                        </button>
                    </div>
                </div>
            </div>
        </div>
      </div>
    </div>
  );
};
