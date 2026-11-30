import React, { useEffect, useRef, useState } from 'react';
import { motion, useScroll, useSpring, useTransform, useMotionValueEvent } from 'motion/react';
import { ChevronDown, ChevronLeft, ChevronRight, ArrowRight } from 'lucide-react';
import SpecularButton from './ui/SpecularButton';
import { BrandMark } from './ui/BrandMark';

// ─────────────────────────────────────────────────────────────────────────────
// Landing G — GenAI-template-style page:
//   Screen 1: scroll-driven 3D LAPTOP OPENING hero. The laptop starts closed,
//   edge-on at the bottom of the viewport; scrolling raises it and swings the
//   lid open (CSS 3D hinge), revealing the hero screenshots cycling on screen.
//   Screen 2: a 3D cylinder carousel of the six demo videos; the ACTIVE module's
//   before/after copy sits in a LEFT column.
// Native scroll (no snap hijack). Pure CSS 3D + motion — no three.js.
// ─────────────────────────────────────────────────────────────────────────────

const CYAN = '#00f3ff';

export interface GModule {
  id: string;
  codename: string;
  label: string;
  before: string;
  after: string;
  src: string;
}

const HERO_IMAGES = ['/hero-audio.webp', '/hero-podcast.webp', '/hero-image.webp', '/hero-video.webp', '/hero-mindmap.webp', '/hero-AItutor.webp'];

// ── Screen 1: the opening laptop ──
function LaptopHero({ onEnterApp }: { onEnterApp: () => void }) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const { scrollYProgress } = useScroll({ target: wrapRef, offset: ['start start', 'end end'] });
  const p = useSpring(scrollYProgress, { stiffness: 120, damping: 26, mass: 0.4 });

  // lid: closed (-88deg, edge-on) → open (-4deg); whole laptop rises + grows.
  const lid = useTransform(p, [0.08, 0.75], [-88, -4]);
  const rise = useTransform(p, [0, 0.8], ['46%', '0%']);
  const scale = useTransform(p, [0, 0.8], [0.82, 1]);
  const deckTilt = useTransform(p, [0.08, 0.75], [68, 74]); // keyboard foreshortening
  const copyFade = useTransform(p, [0, 0.3], [1, 0]);
  const copyRise = useTransform(p, [0, 0.3], ['0%', '-28%']);

  // cycle the screen images once the lid is meaningfully open
  const [imgIdx, setImgIdx] = useState(0);
  const [open, setOpen] = useState(false);
  useMotionValueEvent(lid, 'change', v => setOpen(v > -60));
  useEffect(() => {
    if (!open) return;
    const t = setInterval(() => setImgIdx(i => (i + 1) % HERO_IMAGES.length), 3500);
    return () => clearInterval(t);
  }, [open]);

  return (
    <div ref={wrapRef} className="relative" style={{ height: '240vh' }}>
      <div className="sticky top-0 flex h-screen flex-col items-center overflow-hidden">
        {/* headline block — fades up & out as the laptop takes the stage */}
        <motion.div style={{ opacity: copyFade, y: copyRise }} className="relative z-20 mt-[16vh] flex flex-col items-center gap-5 px-4 text-center">
          <h1 className="text-balance text-[2rem] font-semibold leading-[1.1] text-white sm:text-5xl">
            Read the original.<br />
            <span className="text-neon-cyan drop-shadow-[0_0_30px_rgba(0,243,255,0.4)]">Truly understand it.</span>
          </h1>
          <p className="max-w-[38rem] text-[13px] italic leading-[1.8] text-zinc-500 sm:text-base">
            Go beyond translation. Decode any book into an immersive, multimodal AI experience.
          </p>
          <SpecularButton onClick={onEnterApp} size="lg" radius={4} lineColor={CYAN} baseColor="#0b3b42" textColor="#eafeff" tint={CYAN} tintOpacity={0.1} intensity={1.15} className="font-mono font-bold uppercase tracking-widest">
            Start with your 100 free credits
          </SpecularButton>
        </motion.div>

        {/* big ghost wordmark — fades in behind the laptop as the lid opens (template cue) */}
        <motion.div aria-hidden style={{ opacity: useTransform(p, [0.15, 0.7], [0.03, 0.16]) }} className="pointer-events-none absolute inset-x-0 top-[12vh] select-none text-center font-tech text-[12.5vw] font-bold tracking-tight text-white">
          Decod<span className="text-neon-cyan">Ebook</span>
        </motion.div>

        {/* the laptop */}
        <motion.div className="absolute bottom-[4vh] left-1/2 z-10 w-[min(76vw,900px)]" style={{ x: '-50%', y: rise, scale, perspective: '1800px' }}>
          <div style={{ transformStyle: 'preserve-3d', transform: 'rotateX(12deg)' }}>
            {/* lid (screen) — hinges at its BOTTOM edge */}
            <motion.div
              className="relative origin-bottom"
              style={{ rotateX: lid, transformStyle: 'preserve-3d', aspectRatio: '2940 / 1760' }}
            >
              <div className="absolute inset-0 rounded-t-xl border border-zinc-800 bg-[#0a0d13] p-[10px] pb-[2px]" style={{ boxShadow: '0 0 60px rgba(0,243,255,0.12)' }}>
                <div className="relative h-full w-full overflow-hidden rounded-[6px] border border-zinc-900 bg-[#06080d]">
                  {HERO_IMAGES.map((src, i) => (
                    <img key={src} src={src} alt="" draggable={false}
                      className="absolute inset-0 h-full w-full object-cover transition-opacity duration-700"
                      style={{ opacity: open && i === imgIdx ? 1 : 0 }} />
                  ))}
                  {/* screen off-state sheen */}
                  <div className="absolute inset-0 transition-opacity duration-500" style={{ opacity: open ? 0 : 1, background: 'linear-gradient(135deg, #0b0f16 0%, #0e141d 50%, #0b0f16 100%)' }} />
                </div>
                <div className="pointer-events-none absolute inset-0 rounded-t-xl" style={{ boxShadow: 'inset 0 0 0 1px rgba(0,243,255,0.2)' }} />
              </div>
              {/* lid BACK (visible while closed) */}
              <div className="absolute inset-0 rounded-t-xl border border-zinc-800 bg-gradient-to-b from-[#131823] to-[#0a0d13]" style={{ transform: 'rotateY(180deg) translateZ(1px)', backfaceVisibility: 'hidden' }}>
                <div className="flex h-full items-center justify-center opacity-60"><BrandMark color={CYAN} glow={false} blink={false} wordmark={false} /></div>
              </div>
            </motion.div>
            {/* deck (keyboard base) — lying toward the viewer */}
            <motion.div className="relative origin-top" style={{ rotateX: deckTilt, transformStyle: 'preserve-3d' }}>
              <div className="h-[230px] rounded-b-2xl border border-t-0 border-zinc-800 bg-gradient-to-b from-[#11151d] to-[#090c12] px-[4%] pt-3">
                {/* keyboard field */}
                <div className="grid h-[150px] grid-cols-14 gap-[5px] rounded-md bg-[#0b0f16] p-2" style={{ gridTemplateColumns: 'repeat(14, 1fr)' }}>
                  {Array.from({ length: 70 }).map((_, i) => (
                    <div key={i} className="rounded-[3px] bg-[#131a26] shadow-[inset_0_-1px_0_rgba(0,0,0,0.6)]" />
                  ))}
                </div>
                {/* trackpad */}
                <div className="mx-auto mt-2 h-[44px] w-[32%] rounded-md bg-[#0d121b] shadow-[inset_0_0_0_1px_rgba(255,255,255,0.04)]" />
              </div>
              <div className="pointer-events-none absolute inset-x-[2%] bottom-[2px] h-[2px]" style={{ background: 'linear-gradient(to right, transparent, rgba(0,243,255,0.35), transparent)' }} />
            </motion.div>
          </div>
          {/* ground glow */}
          <div aria-hidden className="absolute -bottom-10 left-1/2 h-[80px] w-[86%] -translate-x-1/2 rounded-[50%] blur-2xl" style={{ background: 'radial-gradient(50% 50% at 50% 50%, rgba(0,243,255,0.16), transparent 70%)' }} />
        </motion.div>

        <ChevronDown size={20} className="absolute bottom-5 z-20 animate-bounce text-neon-cyan opacity-60" />
      </div>
    </div>
  );
}

// ── Screen 2: scroll-driven VERTICAL wheel (template: cards flip top-to-bottom)
function WheelVideo({ src, active }: { src: string; active: boolean }) {
  const ref = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    const v = ref.current;
    if (!v) return;
    if (active) v.play().catch(() => {});
    else v.pause();
  }, [active]);
  return <video ref={ref} src={src} muted loop playsInline preload="metadata" className="block h-full w-full object-cover" />;
}

function WheelSection({ modules, onEnterApp }: { modules: GModule[]; onEnterApp: () => void }) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const n = modules.length;
  const { scrollYProgress } = useScroll({ target: wrapRef, offset: ['start start', 'end end'] });
  const [idx, setIdx] = useState(0);
  const [inView, setInView] = useState(false);
  useMotionValueEvent(scrollYProgress, 'change', v => {
    setIdx(Math.max(0, Math.min(n - 1, Math.floor(v * n))));
    setInView(v > 0 && v < 1);
  });
  const mod = modules[idx];

  return (
    <div ref={wrapRef} className="relative" style={{ height: `${n * 85}vh` }}>
      <div className="sticky top-0 mx-auto grid h-screen w-full max-w-[1280px] items-center gap-10 overflow-hidden px-6 lg:grid-cols-[0.78fr_1.22fr]">
        {/* left: headline + numbered module list; the ACTIVE entry expands with before/after */}
        <div className="relative z-10">
          <h2 className="mb-8 text-3xl font-semibold leading-[1.15] text-white sm:text-4xl">
            One book,<br />every way to <span className="text-neon-cyan">truly get it</span>
          </h2>
          <ol className="space-y-4">
            {modules.map((m, i) => (
              <li key={m.id} className="cursor-pointer" onClick={() => setIdx(i)}>
                <div className="flex items-baseline gap-3">
                  <span className={`font-mono text-[11px] transition-colors ${i === idx ? 'text-neon-cyan' : 'text-zinc-700'}`}>{i + 1}</span>
                  <span className={`text-[1.05rem] font-semibold transition-colors sm:text-[1.15rem] ${i === idx ? 'text-white' : 'text-zinc-600'}`}>{m.label}</span>
                </div>
                <div className={`grid transition-[grid-template-rows,opacity] duration-500 ${i === idx ? 'grid-rows-[1fr] opacity-100' : 'grid-rows-[0fr] opacity-0'}`}>
                  <div className="overflow-hidden pl-7">
                    <p className="pt-1.5 font-mono text-[11px] leading-relaxed text-zinc-500">{m.before}</p>
                    <p className="pt-1.5 text-[13px] leading-relaxed text-neon-cyan">{m.after}</p>
                  </div>
                </div>
              </li>
            ))}
          </ol>
          <button onClick={onEnterApp} className="mt-7 inline-flex items-center gap-2 font-mono text-[10px] uppercase tracking-[0.22em] text-zinc-400 transition-colors hover:text-neon-cyan">
            Try it now <ArrowRight size={12} />
          </button>
        </div>

        {/* right: vertical wheel — prev card recedes upward, next waits below */}
        <div className="relative h-[72vh]" style={{ perspective: '1300px' }}>
          {modules.map((m, i) => {
            const rel = i - idx;
            const shown = Math.abs(rel) <= 1;
            return (
              <div key={m.id} className="absolute left-1/2 top-1/2 w-full"
                style={{
                  aspectRatio: '1152 / 650',
                  transform: `translate(-50%, -50%) translateY(${rel * 82}%) translateZ(${-Math.abs(rel) * 160}px) rotateX(${rel * -38}deg)`,
                  transformOrigin: 'center',
                  opacity: shown ? (rel === 0 ? 1 : 0.35) : 0,
                  filter: rel === 0 ? 'none' : 'saturate(0.5) brightness(0.55)',
                  transition: 'transform 0.7s cubic-bezier(0.22,1,0.36,1), opacity 0.7s ease, filter 0.7s ease',
                  pointerEvents: shown && rel !== 0 ? 'auto' : 'none',
                  cursor: rel !== 0 ? 'pointer' : 'default',
                  zIndex: 10 - Math.abs(rel),
                }}
                onClick={() => { if (rel !== 0) setIdx(i); }}
              >
                <div className="relative h-full w-full rounded-xl" style={{ boxShadow: '0 26px 70px rgba(0,0,0,0.6), 0 0 56px rgba(0,243,255,0.1)' }}>
                  <div className="relative h-full w-full overflow-hidden rounded-xl bg-[#06080d]">
                    <WheelVideo src={m.src} active={inView && i === idx} />
                  </div>
                  <div className="pointer-events-none absolute inset-0 rounded-xl" style={{ boxShadow: 'inset 0 0 0 1px rgba(255,255,255,0.07)' }} />
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}

export default function LandingG({ modules, onEnterApp, onSignIn }: { modules: GModule[]; onEnterApp: () => void; onSignIn: () => void }) {
  // Scroll unlock with body overflow VISIBLE (not auto): with both html+body auto,
  // body becomes the nominal scroll container while the document actually scrolls
  // on html — position:sticky binds to the non-scrolling body and never sticks.
  useEffect(() => {
    const root = document.getElementById('root');
    const body = document.body, html = document.documentElement;
    const prev = {
      rp: root?.style.position ?? '', ro: root?.style.overflow ?? '', rh: root?.style.height ?? '', rm: root?.style.minHeight ?? '',
      bo: body.style.overflow, bh: body.style.height, ho: html.style.overflow, hh: html.style.height,
    };
    const raf = requestAnimationFrame(() => {
      if (root) { root.style.position = 'static'; root.style.overflow = 'visible'; root.style.height = 'auto'; root.style.minHeight = '100%'; }
      body.style.overflow = 'visible'; body.style.height = 'auto';
      html.style.overflow = 'auto'; html.style.height = 'auto';
    });
    return () => {
      cancelAnimationFrame(raf);
      if (root) { root.style.position = prev.rp; root.style.overflow = prev.ro; root.style.height = prev.rh; root.style.minHeight = prev.rm; }
      body.style.overflow = prev.bo; body.style.height = prev.bh;
      html.style.overflow = prev.ho; html.style.height = prev.hh;
    };
  }, []);
  return (
    <div className="min-h-screen bg-[#050608] text-white">
      {/* ambient grid + top wash */}
      <div aria-hidden className="pointer-events-none fixed inset-0 z-0" style={{
        backgroundImage: 'linear-gradient(to right, rgba(0,243,255,0.05) 1px, transparent 1px), linear-gradient(to bottom, rgba(0,243,255,0.05) 1px, transparent 1px)',
        backgroundSize: '40px 40px',
      }} />
      <div aria-hidden className="pointer-events-none fixed inset-0 z-0" style={{ background: 'radial-gradient(70% 50% at 50% 0%, rgba(0,243,255,0.07), transparent 70%)' }} />

      <header className="fixed inset-x-0 top-0 z-50 border-b border-zinc-900/70 backdrop-blur-md" style={{ background: 'rgba(5,6,8,0.65)' }}>
        <div className="mx-auto flex max-w-6xl items-center justify-between px-5 py-3">
          <BrandMark color={CYAN} glow={false} blink={false} className="text-sm" />
          <button onClick={onSignIn} className="font-mono text-[10px] uppercase tracking-widest text-zinc-500 transition-colors hover:text-white">Sign In</button>
        </div>
      </header>

      <div className="relative z-10">
        <LaptopHero onEnterApp={onEnterApp} />
        <WheelSection modules={modules} onEnterApp={onEnterApp} />

        {/* closing CTA */}
        <section className="relative flex min-h-[60svh] flex-col items-center justify-center gap-6 px-4 text-center">
          <h2 className="text-3xl font-semibold sm:text-4xl">Start decoding.</h2>
          <SpecularButton onClick={onEnterApp} size="lg" radius={4} lineColor={CYAN} baseColor="#0b3b42" textColor="#eafeff" tint={CYAN} tintOpacity={0.1} intensity={1.15} className="font-mono font-bold uppercase tracking-widest">
            Upload your first book
          </SpecularButton>
          <div className="flex items-center gap-5 pt-4 font-mono text-[10px] uppercase tracking-widest text-zinc-600">
            <a href="/terms" className="transition-colors hover:text-zinc-300">Terms</a>
            <a href="/privacy" className="transition-colors hover:text-zinc-300">Privacy</a>
            <button onClick={onSignIn} className="transition-colors hover:text-neon-cyan">Sign In</button>
          </div>
        </section>
      </div>
    </div>
  );
}
