import React, { useEffect, useRef, useState } from 'react';
import { motion, AnimatePresence, useScroll, useSpring, useTransform, useMotionValueEvent } from 'motion/react';
import { ArrowRight } from 'lucide-react';

// ─────────────────────────────────────────────────────────────────────────────
// Landing V2 product tour — "sticky scroll reveal" architecture (Aceternity
// Sticky Scroll / Container Scroll / Tracing Beam patterns, implemented natively
// on motion/react so it matches the cyber design system exactly).
//
//   · One tall scroll region (features × 100vh). Inside it a full-screen sticky
//     stage: LEFT tracing-beam rail with numbered nodes, MIDDLE copy that
//     crossfades per feature, RIGHT a single persistent media frame where the
//     six part-films crossfade — the frame never jumps, so the eye stays parked.
//   · The media frame 3D-untilts on entry (container-scroll pattern) and carries
//     a mouse-tracked spotlight + a slow conic border sweep in the feature color.
//   · Mobile (<md) falls back to stacked cards with in-view autoplay.
// ─────────────────────────────────────────────────────────────────────────────

export interface TourFeature {
  id: string;
  num: string;
  codename: string;
  label: string;
  color: string;
  before: string;
  after: string;
  afterHighlight?: string;
  cta: string;
  src: string; // video base path (".webm"/".mp4" appended)
}

const FILM_ASPECT = '83 / 54';

const TOUR_CSS = `
@keyframes lp2-sweep { to { transform: rotate(360deg); } }
.lp2-conic { animation: lp2-sweep 7s linear infinite; }
.lp2-cta { position: relative; overflow: hidden; }
.lp2-cta::after {
  content: ''; position: absolute; top: 0; bottom: 0; left: -80%; width: 50%;
  background: linear-gradient(105deg, transparent, rgba(255,255,255,0.22), transparent);
  transform: skewX(-20deg); transition: left 0.55s ease;
}
.lp2-cta:hover::after { left: 130%; }
`;

function TourVideo({ src, active, muted = true }: { src: string; active: boolean; muted?: boolean }) {
  const ref = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    const v = ref.current;
    if (!v) return;
    if (active) { v.play().catch(() => {}); } else { v.pause(); }
  }, [active]);
  return (
    <video ref={ref} muted={muted} loop playsInline preload="metadata" className="absolute inset-0 h-full w-full object-cover">
      <source src={`${src}.webm`} type="video/webm" />
      <source src={`${src}.mp4`} type="video/mp4" />
    </video>
  );
}

// Mobile: plain stacked card whose video plays only while on screen.
function InViewFilmCard({ feature, onEnterApp }: { feature: TourFeature; onEnterApp: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const [inView, setInView] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const obs = new IntersectionObserver(([e]) => setInView(e.isIntersecting && e.intersectionRatio >= 0.35), { threshold: [0, 0.35] });
    obs.observe(el);
    return () => obs.disconnect();
  }, []);
  return (
    <div ref={ref} className="space-y-4 px-5 py-10">
      <div className="flex items-baseline gap-3">
        <span className="font-mono text-[11px] tracking-[0.3em]" style={{ color: feature.color }}>{feature.num}</span>
        <span className="font-mono text-[10px] uppercase tracking-[0.25em] text-zinc-500">{feature.codename}</span>
      </div>
      <h3 className="text-xl font-semibold text-white">{feature.label}</h3>
      <div className="relative overflow-hidden rounded-md border" style={{ borderColor: `${feature.color}40`, aspectRatio: FILM_ASPECT, boxShadow: `0 0 28px ${feature.color}1e` }}>
        <TourVideo src={feature.src} active={inView} />
      </div>
      <p className="text-sm leading-relaxed text-zinc-400">{feature.after}</p>
      <button onClick={onEnterApp} className="inline-flex items-center gap-1.5 font-mono text-[10px] uppercase tracking-[0.2em]" style={{ color: feature.color }}>
        {feature.cta} <ArrowRight size={11} strokeWidth={2} />
      </button>
    </div>
  );
}

function CopyBlock({ feature, onEnterApp }: { feature: TourFeature; onEnterApp: () => void }) {
  const hlStart = feature.afterHighlight ? feature.after.indexOf(feature.afterHighlight) : -1;
  return (
    <motion.div
      key={feature.id}
      initial={{ opacity: 0, y: 26 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, y: -22 }}
      transition={{ duration: 0.38, ease: [0.22, 1, 0.36, 1] }}
      className="space-y-5"
    >
      <div className="flex items-baseline gap-4">
        <span className="font-mono text-sm tracking-[0.35em]" style={{ color: feature.color }}>{feature.num}</span>
        <span className="font-mono text-[11px] uppercase tracking-[0.3em] text-zinc-500">{feature.codename}</span>
      </div>
      <h3 className="text-[1.65rem] font-semibold leading-tight text-white xl:text-[2rem]">{feature.label}</h3>
      <p className="max-w-[26rem] text-[13px] leading-[1.8] text-zinc-600">{feature.before}</p>
      <p className="max-w-[28rem] text-base leading-[1.75] text-zinc-300 xl:text-lg">
        {hlStart >= 0 && feature.afterHighlight ? (
          <>
            {feature.after.slice(0, hlStart)}
            <span className="font-semibold" style={{ color: feature.color, textShadow: `0 0 18px ${feature.color}66` }}>{feature.afterHighlight}</span>
            {feature.after.slice(hlStart + feature.afterHighlight.length)}
          </>
        ) : feature.after}
      </p>
      <button
        onClick={onEnterApp}
        className="lp2-cta inline-flex items-center gap-2 rounded-sm border px-4 py-2 font-mono text-[11px] uppercase tracking-[0.22em] transition-colors"
        style={{ color: feature.color, borderColor: `${feature.color}55`, background: `${feature.color}0d` }}
      >
        {feature.cta} <ArrowRight size={12} strokeWidth={2} />
      </button>
    </motion.div>
  );
}

export default function LandingTourV2({ features, onEnterApp }: { features: TourFeature[]; onEnterApp: () => void }) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const frameRef = useRef<HTMLDivElement>(null);
  const [active, setActive] = useState(0);
  const [isDesktop, setIsDesktop] = useState(true);

  useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return;
    const mq = window.matchMedia('(min-width: 768px)');
    const update = () => setIsDesktop(mq.matches);
    update();
    mq.addEventListener('change', update);
    return () => mq.removeEventListener('change', update);
  }, []);

  const { scrollYProgress } = useScroll({ target: wrapRef, offset: ['start start', 'end end'] });
  useMotionValueEvent(scrollYProgress, 'change', v => {
    const i = Math.min(features.length - 1, Math.max(0, Math.floor(v * features.length)));
    setActive(i);
  });
  const beam = useSpring(scrollYProgress, { stiffness: 140, damping: 30, mass: 0.4 });

  // Container-scroll entry: the media frame untilts + settles during the first segment.
  const { scrollYProgress: entryProgress } = useScroll({ target: wrapRef, offset: ['start 0.9', 'start start'] });
  const tiltX = useTransform(entryProgress, [0, 1], [16, 0]);
  const entryScale = useTransform(entryProgress, [0, 1], [0.9, 1]);

  const feature = features[active];

  const onSpot = (e: React.MouseEvent<HTMLDivElement>) => {
    const el = frameRef.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    el.style.setProperty('--mx', `${((e.clientX - r.left) / r.width) * 100}%`);
    el.style.setProperty('--my', `${((e.clientY - r.top) / r.height) * 100}%`);
  };

  if (!isDesktop) {
    return (
      <div className="bg-black">
        <style>{TOUR_CSS}</style>
        <div className="px-5 pt-14 pb-2">
          <p className="font-mono text-[10px] uppercase tracking-[0.35em] text-zinc-600">// Product_Tour</p>
          <h2 className="mt-3 text-2xl font-semibold text-white">Six ways into every book</h2>
        </div>
        {features.map(f => <InViewFilmCard key={f.id} feature={f} onEnterApp={onEnterApp} />)}
      </div>
    );
  }

  return (
    <div ref={wrapRef} className="relative bg-black" style={{ height: `${features.length * 100}vh` }}>
      <style>{TOUR_CSS}</style>
      <div className="sticky top-0 flex h-screen w-full items-center overflow-hidden">
        {/* ambient wash in the active color */}
        <div className="pointer-events-none absolute inset-0 transition-[background] duration-700" style={{ background: `radial-gradient(60% 50% at 72% 50%, ${feature.color}0f 0%, transparent 70%)` }} />

        <div className="mx-auto grid w-full max-w-[1280px] grid-cols-[52px_minmax(0,0.9fr)_minmax(0,1.1fr)] items-center gap-8 px-8 xl:gap-12">
          {/* tracing-beam rail */}
          <div className="relative flex h-[64vh] flex-col items-center justify-between py-1">
            <div className="absolute inset-y-0 left-1/2 w-px -translate-x-1/2 bg-zinc-900" />
            <motion.div className="absolute left-1/2 top-0 w-px -translate-x-1/2 origin-top" style={{ height: '100%', scaleY: beam, background: `linear-gradient(to bottom, ${features[0].color}, ${feature.color})`, boxShadow: `0 0 12px ${feature.color}aa` }} />
            {features.map((f, i) => (
              <div key={f.id} className="relative z-10 flex h-7 w-7 items-center justify-center rounded-full border font-mono text-[9px] transition-all duration-300"
                style={i <= active
                  ? { color: '#000', background: f.color, borderColor: f.color, boxShadow: `0 0 14px ${f.color}99`, transform: i === active ? 'scale(1.18)' : 'scale(1)' }
                  : { color: '#52525b', background: '#09090b', borderColor: '#27272a' }}>
                {f.num}
              </div>
            ))}
          </div>

          {/* copy */}
          <div className="relative min-h-[320px]">
            <AnimatePresence mode="wait">
              <CopyBlock key={feature.id} feature={feature} onEnterApp={onEnterApp} />
            </AnimatePresence>
          </div>

          {/* sticky media frame */}
          <motion.div style={{ rotateX: tiltX, scale: entryScale, perspective: 1200, transformStyle: 'preserve-3d' }}>
            <div className="relative overflow-hidden rounded-lg p-[1.5px]" style={{ boxShadow: `0 0 44px ${feature.color}26` }}>
              {/* conic border sweep */}
              <div className="lp2-conic absolute inset-[-150%] transition-opacity duration-500" style={{ background: `conic-gradient(from 0deg, transparent 0%, transparent 62%, ${feature.color} 82%, transparent 100%)` }} />
              <div className="absolute inset-[1.5px] rounded-[7px]" style={{ background: '#0b0e14' }} />
              <div ref={frameRef} onMouseMove={onSpot} className="group relative overflow-hidden rounded-[7px]" style={{ aspectRatio: FILM_ASPECT }}>
                {features.map((f, i) => (
                  <motion.div key={f.id} className="absolute inset-0" initial={false}
                    animate={{ opacity: i === active ? 1 : 0, scale: i === active ? 1 : 1.035 }}
                    transition={{ duration: 0.5, ease: 'easeOut' }}>
                    <TourVideo src={f.src} active={i === active} />
                  </motion.div>
                ))}
                {/* mouse spotlight */}
                <div className="pointer-events-none absolute inset-0 opacity-0 transition-opacity duration-300 group-hover:opacity-100" style={{ background: `radial-gradient(240px circle at var(--mx, 50%) var(--my, 50%), ${feature.color}14, transparent 65%)` }} />
                {/* codename chip */}
                <div className="absolute left-3 top-3 rounded-sm border px-2 py-1 font-mono text-[9px] uppercase tracking-[0.25em] backdrop-blur-sm" style={{ color: feature.color, borderColor: `${feature.color}50`, background: 'rgba(0,0,0,0.55)' }}>
                  {feature.codename}
                </div>
              </div>
            </div>
            {/* progress ticks under the frame */}
            <div className="mt-4 flex items-center justify-center gap-2">
              {features.map((f, i) => (
                <div key={f.id} className="h-[3px] rounded-full transition-all duration-400" style={{ width: i === active ? 26 : 10, background: i === active ? f.color : '#27272a', boxShadow: i === active ? `0 0 8px ${f.color}aa` : 'none' }} />
              ))}
            </div>
          </motion.div>
        </div>
      </div>
    </div>
  );
}
