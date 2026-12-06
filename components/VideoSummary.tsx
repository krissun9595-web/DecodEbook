

import {exportBlob, getMarkedVideoBlob, isFreeTier } from '../utils/exportGate';
import React, { useState, useRef, useEffect } from 'react';
import { NativeSelect } from './ui/NativeSelect';
import { Film, Download, RotateCcw, Settings2, MonitorPlay, Globe, Square, RefreshCw, Play, Pause, RotateCw, Volume2, VolumeX, Maximize2, Minimize2, Gauge, Share2, Sparkles } from 'lucide-react';
import { Chapter, FileContext } from '../types';
import { generateSummaryVideo, generateSeedanceVideo, hasValidKeyForVeo, requestVeoKey, getVideoModel, logGenerationPartial } from '../services/gemini';
import { Loader } from './ui/Loader';
import { LoaderMatrix } from './ui/LoaderMatrix'; // backup option 2 (matrix)
import { LoaderScroll } from './ui/LoaderScroll';
import { EmptyState } from './ui/EmptyState';
import { StatusMessage } from './ui/StatusMessage';
import { CreditNotice } from './ui/CreditNotice';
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
}

const STYLES = GEN_STYLES;

const RESOLUTIONS: ('720p' | '1080p')[] = ['720p', '1080p'];
const SPEEDS = [0.5, 0.75, 1.0, 1.25, 1.5, 2.0];

export const VideoSummary: React.FC<Props> = ({ chapter, allChapters, fileContext, bookId, bookTitle }) => {
  const [videoUrl, setVideoUrl] = useState<string | null>(null);
  const [status, setStatus] = useState<string>("");
  const [isGenerating, setIsGenerating] = useState(false);
  const [vidPartial, setVidPartial] = useState(false); // prompt paid+cached but video unfinished → RESUME (reuses prompt; render still charges)
  const [error, setError] = useState<string | null>(null);
  const [creditTier, setCreditTier] = useState<'free' | 'plus' | 'pro' | null>(null);
  const [selectedStyle, setSelectedStyle] = useState('Cinematic');
  const [selectedLanguage, setSelectedLanguage] = useState('Original');
  const [selectedResolution, setSelectedResolution] = useState<'720p' | '1080p' | '4K'>('720p');
  
  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [playbackRate, setPlaybackRate] = useState<number>(() => { try { const v = Number(localStorage.getItem('cine_playback_rate')); return SPEEDS.includes(v) ? v : 1; } catch { return 1; } });
  const [isMuted, setIsMuted] = useState(false);
  const [isFullScreen, setIsFullScreen] = useState(false);
  const [playbackProgress, setPlaybackProgress] = useState(0);
  const [controlsVisible, setControlsVisible] = useState(true);

  const abortRef = useRef<boolean>(false);
  const abortCtrlRef = useRef<AbortController | null>(null); // STOP aborts the live video poll so the worker never charges
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const controlsTimeoutRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (videoUrl?.startsWith('blob:')) URL.revokeObjectURL(videoUrl); // data: URLs need no revoke
    };
  }, [videoUrl]);

  useEffect(() => {
    let cancelled = false;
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
    if (isGenerating) return () => { cancelled = true; }; // an in-flight generation sets videoUrl itself
    const loadCached = async () => {
      const key = buildCacheKey(bookId, chapter.id, 'video', selectedStyle, selectedResolution);
      try {
        const cached = await getFileOrCloud(key);
        if (cached && !cancelled) { videoSrcFromBlob(cached.blob).then(src => { if (!cancelled) setVideoUrl(src); }); return; }
        // No video, but if the prompt was already paid for (a prior STOP), offer RESUME (reuses it).
        const pf = await getFileOrCloud(buildCacheKey(bookId, chapter.id, 'video-prompt', selectedStyle, selectedResolution));
        if (pf && !cancelled) setVidPartial(true);
      } catch (e) { /* cache miss → idle */ }
    };
    loadCached();
    return () => { cancelled = true; };
  }, [bookId, chapter.id, selectedStyle, selectedResolution]);

  const handleToggleGeneration = async () => {
    if (isGenerating) {
        abortRef.current = true;
        abortCtrlRef.current?.abort(); // stop the poll loop NOW → worker never sees completion → no video charge (only the small prompt step already ran)
        setIsGenerating(false);
        setVidPartial(true); // the prompt was paid + cached → RESUME reuses it
        setStatus("");
        logGenerationPartial(getVideoModel().startsWith('dreamina-') || getVideoModel().startsWith('doubao-seedance') ? 'videoSeedance' : 'videoVeo');
        return;
    }
    setError(null);
    setCreditTier(null);
    // Gate before charging: Veo (predictLongRunning) vs Seedance have different costs.
    const useSeedance = getVideoModel().startsWith('dreamina-') || getVideoModel().startsWith('doubao-seedance');
    const gate = await ensureCredits(useSeedance ? 'videoSeedance' : 'videoVeo');
    if (!gate.ok) { setCreditTier(gate.tier); return; }
    setIsGenerating(true);
    abortRef.current = false;
    abortCtrlRef.current = new AbortController();
    setStatus("INITIATING_RENDER...");
    try {
      const videoModel = getVideoModel();

      if (!useSeedance) {
        const hasKey = await hasValidKeyForVeo();
        if (!hasKey) {
          setStatus("ALLOCATING_RENDER_SLOT...");
          await requestVeoKey();
        }
      }
      if (abortRef.current) return;

      const targetLang = selectedLanguage === 'Original' ? 'the source language of the document' : selectedLanguage;
      const promptKey = buildCacheKey(bookId, chapter.id, 'video-prompt', selectedStyle, selectedResolution);
      // RESUME reuses the paid prompt ONLY when continuing (no completed video); REGENERATE makes a fresh one.
      let cachedPrompt: string | undefined;
      if (!videoUrl) { try { const pf = await getFileOrCloud(promptKey); if (pf) cachedPrompt = await pf.blob.text(); } catch {} }
      const onPrompt = (prompt: string) => { saveFile(promptKey, new Blob([prompt], { type: 'text/plain' }), { filename: 'video-prompt', mimeType: 'text/plain', timestamp: Date.now(), bookId, bookTitle, chapterId: chapter.id, componentSource: 'video', fileType: 'video-prompt' }).catch(() => {}); };
      const videoBlob = useSeedance
        ? await generateSeedanceVideo(fileContext, chapter, setStatus, selectedStyle, targetLang, selectedResolution as any, abortCtrlRef.current.signal, cachedPrompt, onPrompt)
        : await generateSummaryVideo(fileContext, chapter, setStatus, selectedStyle, targetLang, selectedResolution as any, abortCtrlRef.current.signal, cachedPrompt, onPrompt);

      if (!abortRef.current) {
        setVidPartial(false); // video completed → no longer a partial
        if (videoUrl?.startsWith('blob:')) URL.revokeObjectURL(videoUrl);
        const url = await videoSrcFromBlob(videoBlob);
        setVideoUrl(url);
        // Free tier: encode the watermark NOW (background) so a later Share fits inside the
        // tap's activation window instead of falling back to a download.
        if (isFreeTier()) getMarkedVideoBlob(url, `Video-ch${chapter.id}.mp4`).catch(() => {});
        setIsPlaying(false);
        trackGeneration({ bookId, chapterIndex: chapter.id, module: 'video', provider: useSeedance ? 'seedance' : 'google', model: videoModel, inputChars: chapter.content?.length || 0 });
        const cacheKey = buildCacheKey(bookId, chapter.id, 'video', selectedStyle, selectedResolution);
        saveFile(cacheKey, videoBlob, {
          filename: `Video-${chapterFileLabel(chapter, allChapters)}-${titleCase(selectedStyle, 20)}-${selectedResolution}.mp4`,
          mimeType: 'video/mp4',
          timestamp: Date.now(),
          bookId,
          bookTitle,
          chapterId: chapter.id,
          componentSource: 'video',
          fileType: 'video',
        }).catch(e => console.warn('Cache save failed:', e));
      }
    } catch (e: any) {
      if (!abortRef.current) {
        console.error(e);
        trackGeneration({ bookId, chapterIndex: chapter.id, module: 'video', status: 'failed', errorMessage: e.message });
        if (isInsufficientCreditsError(e)) {
          setCreditTier(getCachedTier()?.tier ?? 'free');
        } else if (isVideoBlockedError(e)) {
          // Content blocked by the model's safety filter (e.g. real, identifiable people) — not
          // transient, so don't say "try again". The video itself wasn't charged; only the small
          // prompt step was (metered to prevent abuse of the free-form prompt call).
          setError("The video model couldn't create this chapter — it won't generate real, identifiable people or certain sensitive content. Try a different (e.g. conceptual) chapter. The video wasn't charged — only the prompt step (a few credits).");
        } else {
          // Everyone goes through our API (proxy mode), so no user-supplied key exists —
          // any Veo failure (incl. "Requested entity was not found", which is a server-side
          // project/model issue on our end) surfaces as the uniform transient message.
          setError("Failed to generate video, try again later.");
        }
      }
    } finally {
      if (!abortRef.current) {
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
  const currentStatusLabel = gbv.label;
  const currentStatusIcon = gbv.label === 'STOP' ? <Square size={13} fill="currentColor" /> : gbv.label === 'RESUME' ? <Play size={13} fill="currentColor" /> : gbv.label === 'REGENERATE' ? <RefreshCw size={13} /> : <Sparkles size={13} />;
  const currentStatusTitle = gbv.title;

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
                    <NativeSelect value={selectedResolution} onChange={(e) => setSelectedResolution(e.target.value as any)} className="bg-transparent text-[10px] md:text-[11px] text-neon-cyan outline-none cursor-pointer font-mono uppercase w-[80px] md:w-[112px] bg-void-1">{RESOLUTIONS.map(res => <option key={res} value={res}>{res}</option>)}</NativeSelect>
                 </div>
              </div>
              <button onClick={handleToggleGeneration} title={currentStatusTitle} className={`btn-action ${isGenerating ? 'btn-stop' : 'btn-go'}`}>
                {currentStatusIcon}
                {currentStatusLabel}
              </button>
          </div>
      </div>

      <div className="flex-1 flex flex-col items-center justify-start relative min-h-0 bg-void-2 rounded-lg border border-zinc-900 shadow-inner overflow-hidden">
        <div className="absolute inset-0 bg-grid opacity-[0.05] pointer-events-none"></div>

        <div
          ref={containerRef}
          onMouseMove={resetControlsTimeout}
          className={`relative w-full h-full flex flex-col shadow-2xl transition-all duration-500 group overflow-hidden shrink-0 ${isFullScreen ? 'bg-black' : 'bg-void-2'}`}
        >
            <div className="flex-1 relative flex items-center justify-center overflow-hidden border-b border-zinc-900" onClick={() => videoUrl && togglePlay()}>
                {!videoUrl && !isGenerating && creditTier && (
                    <div className="z-10"><CreditNotice tier={creditTier} /></div>
                )}

                {!videoUrl && !isGenerating && !creditTier && (
                    <div className="z-10 w-full h-full flex flex-col items-center justify-center bg-void-0">
                        <EmptyState icon={Film} label="Cine_Core_Idle" className="!h-auto" />
                        {error && <div className="mt-3 px-8"><StatusMessage variant="error" title={error} /></div>}
                    </div>
                )}

                {isGenerating && (
                    <div className="z-20">
                         <Loader text={status} />
                    </div>
                )}

                {videoUrl && !isGenerating && (
                    <div className="relative m-auto aspect-video max-h-full max-w-full w-full min-h-0">
                        <video 
                            key={videoUrl}
                            ref={videoRef}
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
