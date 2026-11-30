import React, { useEffect, useRef, useState } from 'react';
import { motion } from 'motion/react';
import { Upload, Languages, MessageSquare, ArrowRight, Zap, Crown, Check, Mic2, Image as ImageIcon, Film, Map, FileDown, Headphones } from 'lucide-react';
import SpecularButton from './ui/SpecularButton';
import { BrandMark } from './ui/BrandMark';

// ─────────────────────────────────────────────────────────────────────────────
// Landing V3 — research-backed structure, cyber aesthetic (route A):
//   hero(product-first demo + trust badges) → how-it-works(3 steps) →
//   reader deep-dive → bento feature grid → pricing → final CTA.
// Native scroll, restrained motion (fade-up on view, hover micro-interactions).
// All demo clips are REAL UI captures cut from the part-films (public/lp3-*.webm).
// ─────────────────────────────────────────────────────────────────────────────

const CYAN = '#00f3ff';

const V3_CSS = `
@keyframes lp3-sweep { to { transform: rotate(360deg); } }
.lp3-sweep { animation: lp3-sweep 9s linear infinite; }
.lp3-shine { position: relative; overflow: hidden; }
.lp3-shine::after {
  content: ''; position: absolute; inset: 0 auto 0 -80%; width: 50%;
  background: linear-gradient(105deg, transparent, rgba(255,255,255,0.18), transparent);
  transform: skewX(-20deg); transition: left 0.55s ease;
}
.lp3-shine:hover::after { left: 130%; }
`;

const fadeUp = {
  initial: { opacity: 0, y: 28 },
  whileInView: { opacity: 1, y: 0 },
  viewport: { once: true, margin: '-80px' },
  transition: { duration: 0.55, ease: [0.22, 1, 0.36, 1] as const },
};

// Video that only plays while on screen (battery + bandwidth).
function AutoVideo({ src, className = '', hoverOnly = false }: { src: string; className?: string; hoverOnly?: boolean }) {
  const ref = useRef<HTMLVideoElement>(null);
  const [inView, setInView] = useState(false);
  const [hover, setHover] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const obs = new IntersectionObserver(([e]) => setInView(e.isIntersecting && e.intersectionRatio >= 0.25), { threshold: [0, 0.25] });
    obs.observe(el);
    return () => obs.disconnect();
  }, []);
  useEffect(() => {
    const v = ref.current;
    if (!v) return;
    const should = inView && (!hoverOnly || hover);
    if (should) v.play().catch(() => {});
    else v.pause();
  }, [inView, hover, hoverOnly]);
  return (
    <video
      ref={ref}
      src={src}
      muted
      loop
      playsInline
      preload="metadata"
      className={className}
      onMouseEnter={() => setHover(true)}
      onMouseLeave={() => setHover(false)}
    />
  );
}

// Cyber browser chrome around a demo clip.
function BrowserFrame({ children, path, glow = CYAN, sweep = false }: { children: React.ReactNode; path: string; glow?: string; sweep?: boolean }) {
  return (
    <div className="relative rounded-lg p-[1px]" style={{ boxShadow: `0 0 60px ${glow}1f, 0 24px 60px rgba(0,0,0,0.5)` }}>
      {sweep && (
        <div className="absolute inset-0 overflow-hidden rounded-lg">
          <div className="lp3-sweep absolute inset-[-150%]" style={{ background: `conic-gradient(from 0deg, transparent 0 68%, ${glow}cc 84%, transparent 100%)` }} />
        </div>
      )}
      <div className="absolute inset-[1px] rounded-[7px] bg-[#0a0d13]" />
      <div className="relative overflow-hidden rounded-[7px] border border-zinc-800/80">
        <div className="flex items-center gap-2 border-b border-zinc-800/80 bg-[#0c0f16] px-3 py-2">
          <span className="h-2 w-2 rounded-full bg-zinc-700" />
          <span className="h-2 w-2 rounded-full bg-zinc-700" />
          <span className="h-2 w-2 rounded-full bg-zinc-700" />
          <span className="ml-2 rounded-sm bg-black/50 px-2 py-0.5 font-mono text-[9px] tracking-wider text-zinc-500">{path}</span>
        </div>
        {children}
      </div>
    </div>
  );
}

const STEPS = [
  { num: '01', icon: Upload, title: 'Upload your book', body: 'PDF, EPUB, TXT, MD or HTML. Chapters, figures and footnotes survive intact.' },
  { num: '02', icon: Languages, title: 'Pick your language', body: 'Original and translation side by side — the translation never replaces the source.' },
  { num: '03', icon: Headphones, title: 'Read · Listen · Ask', body: 'Narration stays synced, every word defines on tap, and the AI tutor knows the chapter.' },
];

const BENTO = [
  { id: 'podcast', icon: Mic2, color: '#fbbf24', title: 'Chapter podcasts', body: 'Two hosts unpack the chapter in the tone and language you choose.', src: '/lp3-podcast.webm' },
  { id: 'visual', icon: ImageIcon, color: '#a78bfa', title: 'Concept visuals', body: 'Key ideas become reference images in the style and ratio you pick.', src: '/lp3-visual.webm' },
  { id: 'video', icon: Film, color: '#ff003c', title: 'Scene summaries', body: 'Short videos give each chapter a shape you will remember.', src: '/lp3-video.webm' },
  { id: 'mindmap', icon: Map, color: '#34d399', title: 'Notes → mind maps', body: 'Saved words and sparks draw themselves into a map of your thinking.', src: '/lp3-mindmap.webm' },
  { id: 'tutor', icon: MessageSquare, color: '#ff4fd8', title: 'AI tutor', body: 'Grammar, nuance, context — answered from the chapter you are reading.', src: '/lp3-chat.webm' },
] as const;

const ARTIFACTS = ['Audio tracks', 'Podcast episodes', 'Concept images', 'Summary videos', 'Mind maps', 'Sticky-note cards'];

const PLANS = [
  {
    id: 'free', name: 'Free', price: '$0', period: '', icon: Zap, color: '#a1a1aa', cta: 'Start free',
    note: 'Enough for several chapters each month with full AI support.',
    features: ['100 credits / month', 'Bilingual reader & definitions', 'Translation & AI chat', 'TTS & mind maps', 'No credit card required'],
  },
  {
    id: 'pro', name: 'Pro', price: '$9.99', period: '/mo', icon: Crown, color: CYAN, cta: 'Go Pro',
    note: '$99.99/yr — save 17%.',
    features: ['1,000 credits / month', 'All AI features unlocked', 'Video & podcast generation', 'Premium model quality', 'Buy extra credit packs'],
  },
];

function BentoCard({ item }: { item: (typeof BENTO)[number] }) {
  return (
    <motion.div
      {...fadeUp}
      className="group relative overflow-hidden rounded-lg border border-zinc-800/90 bg-[#0a0d13] transition-colors duration-300"
      style={{ ['--c' as any]: item.color }}
      whileHover={{ y: -4 }}
    >
      <div className="pointer-events-none absolute inset-0 opacity-0 transition-opacity duration-300 group-hover:opacity-100" style={{ boxShadow: `inset 0 0 0 1px ${item.color}55, inset 0 -40px 80px -60px ${item.color}30` }} />
      <div className="relative aspect-video overflow-hidden border-b border-zinc-800/80">
        <AutoVideo src={item.src} className="h-full w-full object-cover transition-transform duration-500 group-hover:scale-[1.03]" />
      </div>
      <div className="space-y-1.5 p-4">
        <div className="flex items-center gap-2">
          <item.icon size={14} style={{ color: item.color }} />
          <h3 className="text-sm font-semibold text-white">{item.title}</h3>
        </div>
        <p className="text-xs leading-relaxed text-zinc-500">{item.body}</p>
      </div>
    </motion.div>
  );
}

export default function LandingV3({ onEnterApp, onSignIn }: { onEnterApp: () => void; onSignIn: () => void }) {
  return (
    <div className="min-h-screen bg-[#050608] text-white">
      <style>{V3_CSS}</style>

      {/* nav */}
      <header className="fixed inset-x-0 top-0 z-50 border-b border-zinc-900/80 backdrop-blur-md" style={{ background: 'rgba(5,6,8,0.7)' }}>
        <div className="mx-auto flex max-w-6xl items-center justify-between px-5 py-3">
          <BrandMark color={CYAN} glow={false} blink={false} className="text-sm" />
          <div className="flex items-center gap-4">
            <button onClick={onSignIn} className="font-mono text-[10px] uppercase tracking-widest text-zinc-500 transition-colors hover:text-white">Sign In</button>
            <button onClick={onEnterApp} className="lp3-shine rounded-sm border border-neon-cyan/50 bg-neon-cyan/10 px-3 py-1.5 font-mono text-[10px] uppercase tracking-widest text-neon-cyan transition-colors hover:bg-neon-cyan/20">Start Free</button>
          </div>
        </div>
      </header>

      {/* ── hero ── */}
      <section className="relative overflow-hidden px-4 pb-20 pt-28 sm:pt-36">
        <div className="pointer-events-none absolute inset-0" style={{ background: `radial-gradient(55% 45% at 50% 0%, ${CYAN}0e, transparent 70%)` }} />
        <div className="relative mx-auto flex max-w-5xl flex-col items-center gap-6 text-center">
          <motion.h1 {...fadeUp} className="text-balance text-[2.1rem] font-semibold leading-[1.08] sm:text-5xl md:text-6xl">
            Read the original.<br />
            <span className="text-neon-cyan drop-shadow-[0_0_30px_rgba(0,243,255,0.4)]">Understand it your way.</span>
          </motion.h1>
          <motion.p {...fadeUp} className="max-w-[40rem] text-[13px] leading-[1.8] text-zinc-400 sm:text-base">
            Upload any book. DecodEbook turns it into a bilingual reader with synced audio,
            chapter podcasts, visuals and an AI tutor — built around the original text.
          </motion.p>
          <motion.div {...fadeUp}>
            <SpecularButton
              onClick={onEnterApp}
              size="lg"
              radius={4}
              lineColor={CYAN}
              baseColor="#0b3b42"
              textColor="#eafeff"
              tint={CYAN}
              tintOpacity={0.1}
              intensity={1.15}
              className="font-mono font-bold uppercase tracking-widest"
            >
              Start free — 100 credits / month
            </SpecularButton>
          </motion.div>

          <motion.div
            initial={{ opacity: 0, y: 40, rotateX: 10 }}
            animate={{ opacity: 1, y: 0, rotateX: 0 }}
            transition={{ duration: 0.8, delay: 0.15, ease: [0.22, 1, 0.36, 1] }}
            style={{ perspective: 1000 }}
            className="mt-6 w-full max-w-4xl"
          >
            <BrowserFrame path="decodebook.app/reader" sweep>
              <AutoVideo src="/lp3-hero.webm" className="block w-full" />
            </BrowserFrame>
          </motion.div>

          {/* trust badges (no fake social proof) */}
          <motion.div {...fadeUp} className="flex flex-wrap items-center justify-center gap-x-6 gap-y-2 pt-2 font-mono text-[10px] uppercase tracking-[0.18em] text-zinc-600">
            <span>PDF · EPUB · TXT · MD · HTML</span>
            <span className="hidden h-3 w-px bg-zinc-800 sm:block" />
            <span>No credit card required</span>
            <span className="hidden h-3 w-px bg-zinc-800 sm:block" />
            <span>Every artifact downloadable</span>
          </motion.div>
        </div>
      </section>

      {/* ── how it works ── */}
      <section className="px-4 py-20">
        <div className="mx-auto max-w-5xl">
          <motion.p {...fadeUp} className="font-mono text-[10px] uppercase tracking-[0.35em] text-zinc-600">// How_It_Works</motion.p>
          <motion.h2 {...fadeUp} className="mt-3 text-2xl font-semibold sm:text-3xl">Three steps from file to fluency</motion.h2>
          <div className="mt-10 grid gap-4 sm:grid-cols-3">
            {STEPS.map(s => (
              <motion.div key={s.num} {...fadeUp} className="rounded-lg border border-zinc-800/90 bg-[#0a0d13] p-5">
                <div className="flex items-center justify-between">
                  <s.icon size={18} className="text-neon-cyan" />
                  <span className="font-mono text-[11px] tracking-[0.3em] text-zinc-700">{s.num}</span>
                </div>
                <h3 className="mt-4 text-sm font-semibold text-white">{s.title}</h3>
                <p className="mt-2 text-xs leading-relaxed text-zinc-500">{s.body}</p>
              </motion.div>
            ))}
          </div>
        </div>
      </section>

      {/* ── reader deep dive ── */}
      <section className="px-4 py-20">
        <div className="mx-auto grid max-w-6xl items-center gap-10 lg:grid-cols-[0.8fr_1.2fr]">
          <div className="space-y-5">
            <motion.p {...fadeUp} className="font-mono text-[10px] uppercase tracking-[0.35em] text-zinc-600">// The_Reader</motion.p>
            <motion.h2 {...fadeUp} className="text-2xl font-semibold leading-tight sm:text-3xl">
              The original never leaves the page
            </motion.h2>
            <motion.p {...fadeUp} className="text-sm leading-[1.8] text-zinc-400">
              Translation sits beside the source — aligned paragraph by paragraph, never replacing it.
              Tap any word for a contextual definition. Press play and the narration highlights along.
            </motion.p>
            <motion.ul {...fadeUp} className="space-y-2.5">
              {['Original & translation side by side', 'Tap-to-define, in context', 'Synced sentence-level narration', 'Faithful layout — figures, footnotes, indexes'].map(li => (
                <li key={li} className="flex items-start gap-2.5 text-[13px] text-zinc-300">
                  <Check size={14} className="mt-0.5 shrink-0 text-neon-cyan" /> {li}
                </li>
              ))}
            </motion.ul>
            <motion.button {...fadeUp} onClick={onEnterApp} className="inline-flex items-center gap-2 font-mono text-[11px] uppercase tracking-[0.22em] text-neon-cyan opacity-80 transition-opacity hover:opacity-100">
              Open the reader <ArrowRight size={12} />
            </motion.button>
          </div>
          <motion.div {...fadeUp}>
            <BrowserFrame path="decodebook.app/reader — split view" glow={CYAN}>
              <AutoVideo src="/lp3-reader.webm" className="block w-full" />
            </BrowserFrame>
          </motion.div>
        </div>
      </section>

      {/* ── bento ── */}
      <section className="px-4 py-20">
        <div className="mx-auto max-w-6xl">
          <motion.p {...fadeUp} className="font-mono text-[10px] uppercase tracking-[0.35em] text-zinc-600">// Beyond_Reading</motion.p>
          <motion.h2 {...fadeUp} className="mt-3 text-2xl font-semibold sm:text-3xl">The book becomes more than a book</motion.h2>
          <div className="mt-10 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {BENTO.map(item => <BentoCard key={item.id} item={item} />)}
            {/* artifacts card — the honest substitute for social proof */}
            <motion.div {...fadeUp} className="relative flex flex-col justify-between overflow-hidden rounded-lg border border-zinc-800/90 bg-[#0a0d13] p-4">
              <div>
                <div className="flex items-center gap-2">
                  <FileDown size={14} className="text-sky-400" />
                  <h3 className="text-sm font-semibold text-white">Yours to keep</h3>
                </div>
                <p className="mt-1.5 text-xs leading-relaxed text-zinc-500">Everything you generate is downloadable and syncs across devices.</p>
              </div>
              <ul className="mt-4 grid grid-cols-2 gap-x-3 gap-y-1.5">
                {ARTIFACTS.map(a => (
                  <li key={a} className="flex items-center gap-1.5 font-mono text-[10px] uppercase tracking-wide text-zinc-400">
                    <span className="h-1 w-1 rounded-full bg-sky-400" /> {a}
                  </li>
                ))}
              </ul>
            </motion.div>
          </div>
        </div>
      </section>

      {/* ── pricing ── */}
      <section className="px-4 py-20">
        <div className="mx-auto max-w-4xl">
          <motion.p {...fadeUp} className="text-center font-mono text-[10px] uppercase tracking-[0.35em] text-zinc-600">// Pricing</motion.p>
          <motion.h2 {...fadeUp} className="mt-3 text-center text-2xl font-semibold sm:text-3xl">Start free. Upgrade when it earns it.</motion.h2>
          <div className="mt-10 grid gap-4 sm:grid-cols-2">
            {PLANS.map(plan => (
              <motion.div key={plan.id} {...fadeUp} className="relative rounded-lg border bg-[#0a0d13] p-6" style={{ borderColor: plan.id === 'pro' ? `${CYAN}55` : 'rgba(39,39,42,0.9)', boxShadow: plan.id === 'pro' ? `0 0 40px ${CYAN}14` : 'none' }}>
                <div className="flex items-center gap-2">
                  <plan.icon size={16} style={{ color: plan.color }} />
                  <span className="font-mono text-xs uppercase tracking-[0.25em]" style={{ color: plan.color }}>{plan.name}</span>
                </div>
                <div className="mt-4 flex items-baseline gap-1">
                  <span className="text-3xl font-bold">{plan.price}</span>
                  <span className="text-sm text-zinc-500">{plan.period}</span>
                </div>
                <p className="mt-1 text-[11px] text-zinc-600">{plan.note}</p>
                <ul className="mt-5 space-y-2.5">
                  {plan.features.map(f => (
                    <li key={f} className="flex items-start gap-2.5 text-[13px] text-zinc-400">
                      <Check size={14} className="mt-0.5 shrink-0" style={{ color: plan.color }} /> {f}
                    </li>
                  ))}
                </ul>
                <button
                  onClick={onEnterApp}
                  className="lp3-shine mt-6 w-full rounded-sm border px-4 py-2.5 font-mono text-[11px] uppercase tracking-[0.22em] transition-colors"
                  style={plan.id === 'pro'
                    ? { color: '#031518', background: CYAN, borderColor: CYAN }
                    : { color: '#d4d4d8', background: 'transparent', borderColor: '#3f3f46' }}
                >
                  {plan.cta}
                </button>
              </motion.div>
            ))}
          </div>
        </div>
      </section>

      {/* ── final CTA ── */}
      <section className="relative px-4 pb-16 pt-24">
        <div className="pointer-events-none absolute inset-0" style={{ background: `radial-gradient(45% 50% at 50% 60%, ${CYAN}0c, transparent 70%)` }} />
        <div className="relative mx-auto flex max-w-3xl flex-col items-center gap-6 text-center">
          <motion.h2 {...fadeUp} className="text-3xl font-semibold sm:text-4xl">Start decoding.</motion.h2>
          <motion.div {...fadeUp}>
            <SpecularButton
              onClick={onEnterApp}
              size="lg"
              radius={4}
              lineColor={CYAN}
              baseColor="#0b3b42"
              textColor="#eafeff"
              tint={CYAN}
              tintOpacity={0.1}
              intensity={1.15}
              className="font-mono font-bold uppercase tracking-widest"
            >
              Upload your first book
            </SpecularButton>
          </motion.div>
          <motion.div {...fadeUp} className="flex items-center gap-5 pt-6 font-mono text-[10px] uppercase tracking-widest text-zinc-600">
            <a href="/terms" className="transition-colors hover:text-zinc-300">Terms</a>
            <a href="/privacy" className="transition-colors hover:text-zinc-300">Privacy</a>
            <button onClick={onSignIn} className="transition-colors hover:text-neon-cyan">Sign In</button>
          </motion.div>
        </div>
      </section>
    </div>
  );
}
