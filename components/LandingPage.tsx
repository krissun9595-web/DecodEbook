import React, { useState, useEffect, useRef } from 'react';
import { trackLandingView, trackFunnel } from '../utils/funnel';
import { BookOpen, Languages, Headphones, Brain, Film, Mic2, ChevronDown, ChevronLeft, ChevronRight, Zap, Crown, ArrowRight, Sparkles, MessageSquare, Map, Image as ImageIcon, Upload, Play, Notebook as NotebookIcon, Cloud, Download, RefreshCw, Package, Check, Lock } from 'lucide-react';
import { Pro, Privacy } from './ui/glyphs';
import ScrollVelocity from './ui/ScrollVelocity';
import StarBorder from './ui/StarBorder';
import TextType from './ui/TextType';
import SpecularButton from './ui/SpecularButton';
import FallingText from './ui/FallingText';
import DecryptedText from './ui/DecryptedText';
import TrueFocus from './ui/TrueFocus';
import TiltedCard from './TiltedCard';
import LandingV3 from './LandingV3';
import LandingIntroF from './LandingIntroF';
import ShaderCard, { ShaderSmoke } from './ShaderCard';
import LandingG, { GModule } from './LandingG';
import ShinyText from './ui/ShinyText';
// @ts-ignore — JS component (React Bits WarmTooltip, open-source variant)
import WarmTooltip, { WarmTooltipGroup } from './ui/WarmTooltip';
// @ts-ignore — JS component (React Bits Dock, open-source variant)
import Dock from './ui/Dock';
import './ui/LandingCyberpunk.css';

interface LandingPageProps {
  variant: 'A' | 'B' | 'C' | 'D' | 'E' | 'F' | 'G' | 'H' | 'I';
  onEnterApp: () => void;
  onSignIn: () => void;
  onSignUp: () => void;
}

function useUnlockScroll() {
  useEffect(() => {
    const root = document.getElementById('root');
    if (!root) return;
    const body = document.body;
    const html = document.documentElement;
    const previous = {
      rootPosition: root.style.position,
      rootOverflow: root.style.overflow,
      rootHeight: root.style.height,
      rootMinHeight: root.style.minHeight,
      bodyOverflow: body.style.overflow,
      bodyHeight: body.style.height,
      htmlOverflow: html.style.overflow,
      htmlHeight: html.style.height,
    };

    root.style.position = 'static';
    root.style.overflow = 'visible';
    root.style.height = 'auto';
    root.style.minHeight = '100%';
    body.style.overflow = 'auto';
    body.style.height = 'auto';
    html.style.overflow = 'auto';
    html.style.height = 'auto';

    return () => {
      root.style.position = previous.rootPosition;
      root.style.overflow = previous.rootOverflow;
      root.style.height = previous.rootHeight;
      root.style.minHeight = previous.rootMinHeight;
      body.style.overflow = previous.bodyOverflow;
      body.style.height = previous.bodyHeight;
      html.style.overflow = previous.htmlOverflow;
      html.style.height = previous.htmlHeight;
    };
  }, []);
}

// ─── Shared ───

const PRICING = [
  {
    id: 'free', name: 'Free', price: '$0', period: 'forever', blurb: 'For trying DecodEbook on your own.', icon: Zap, color: '#a1a1aa',
    features: ['500 one-time credits', '200 MB cloud storage', 'Exports with watermark', 'No credit card required'],
  },
  {
    id: 'plus', name: 'Plus', price: '$9.99', period: 'a month', blurb: 'For steady readers who want it all.', icon: Crown, color: '#00f3ff',
    features: ['1,000 credits / month', '1 GB cloud storage', 'Watermark-free exports', 'Buy Plus credit packs'],
  },
  {
    id: 'pro', name: 'Pro', price: '$29.99', period: 'a month', blurb: 'For daily readers and learners.', icon: Crown, color: '#00f3ff',
    features: ['5,000 credits / month', '5 GB cloud storage', 'Watermark-free exports', 'Buy Pro credit packs at a better rate'],
  },
];

// One-time credit top-ups (mirrors PricingModal PACKS).
const CREDIT_PACKS = [
  { type: 'S', credits: '1,000', price: '$9.99' },
  { type: 'M', credits: '2,500', price: '$19.99' },
  { type: 'L', credits: '4,000', price: '$29.99' },
];

function PricingCards({ onEnterApp }: { onEnterApp: () => void }) {
  return (
    <div className="grid grid-cols-1 md:grid-cols-2 gap-4 max-w-2xl mx-auto">
      {PRICING.map(plan => (
        <div key={plan.id} className="bg-void-2 border rounded-sm p-6 space-y-4 transition-all hover:border-opacity-60" style={{ borderColor: `${plan.color}33` }}>
          <div className="flex items-center gap-2">
            <plan.icon size={18} style={{ color: plan.color }} />
            <span className="font-mono font-bold tracking-widest text-sm" style={{ color: plan.color }}>{plan.name}</span>
          </div>
          <div>
            <span className="text-3xl font-bold text-white">{plan.price}</span>
            <span className="text-zinc-500 text-sm ml-1">{plan.period}</span>
          </div>
          <ul className="space-y-2">
            {plan.features.map((f, i) => (
              <li key={i} className="text-xs text-zinc-400 font-mono flex items-center gap-2">
                <span style={{ color: plan.color }}>+</span> {f}
              </li>
            ))}
          </ul>
          {plan.annual && <p className="text-[10px] text-emerald-400 font-mono">{plan.annual}</p>}
          <button
            onClick={onEnterApp}
            className="w-full py-2.5 text-xs font-mono uppercase tracking-widest rounded-sm transition-all flex items-center justify-center gap-2"
            style={{
              backgroundColor: `${plan.color}15`,
              borderWidth: 1,
              borderColor: `${plan.color}40`,
              color: plan.color,
            }}
          >
            {plan.id === 'free' ? 'Start Reading Free' : 'Upgrade to Pro'} <ArrowRight size={12} />
          </button>
        </div>
      ))}
    </div>
  );
}

// ─── Version A: Story Scroll ───

function useInView(threshold = 0.15) {
  const ref = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const obs = new IntersectionObserver(([e]) => { if (e.isIntersecting) { setVisible(true); obs.disconnect(); } }, { threshold });
    obs.observe(el);
    return () => obs.disconnect();
  }, [threshold]);
  return { ref, visible };
}

function FadeSection({ children, className = '', delay = 0 }: { children: React.ReactNode; className?: string; delay?: number }) {
  const { ref, visible } = useInView();
  return (
    <div ref={ref} className={`transition-all duration-700 ${visible ? 'opacity-100 translate-y-0' : 'opacity-0 translate-y-8'} ${className}`} style={{ transitionDelay: `${delay}ms` }}>
      {children}
    </div>
  );
}

function VersionA({ onEnterApp, onSignIn }: { onEnterApp: () => void; onSignIn: () => void }) {
  useUnlockScroll();
  const [scrollY, setScrollY] = useState(0);
  useEffect(() => {
    const h = () => setScrollY(window.scrollY);
    window.addEventListener('scroll', h, { passive: true });
    return () => window.removeEventListener('scroll', h);
  }, []);

  return (
    <div className="min-h-screen bg-void-0 text-zinc-100 overflow-x-hidden">
      {/* Nav */}
      <nav className="fixed top-0 w-full z-50 bg-void-0/80 backdrop-blur-md border-b border-zinc-900">
        <div className="max-w-5xl mx-auto flex items-center justify-between px-4 sm:px-6 py-3">
          <span className="font-tech font-bold text-sm tracking-wider text-white">Decod<span className="text-neon-cyan">Ebook</span></span>
          <div className="flex items-center gap-2 sm:gap-3">
            <button onClick={onSignIn} className="text-[10px] font-mono uppercase tracking-widest text-zinc-500 hover:text-white transition-colors">Sign In</button>
            <button onClick={onEnterApp} className="text-[10px] font-mono uppercase tracking-widest bg-neon-cyan/10 border border-neon-cyan/30 text-neon-cyan px-3 sm:px-4 py-1.5 rounded-sm hover:bg-neon-cyan/20 transition-colors">Decode a Book</button>
          </div>
        </div>
      </nav>

      {/* Hero */}
      <section className="relative min-h-screen flex items-center justify-center px-4 sm:px-6 overflow-hidden">
        <div className="absolute inset-0 bg-grid opacity-30" />
        <div className="absolute inset-0" style={{ background: 'radial-gradient(ellipse at 50% 30%, rgba(0,243,255,0.06) 0%, transparent 60%)' }} />
        {/* Floating book spines — multi-color to hint at the theme */}
        <div className="absolute left-[8%] top-[18%] w-2.5 h-28 bg-gradient-to-b from-neon-cyan/20 to-transparent rounded-sm hidden md:block" style={{ transform: `translateY(${scrollY * 0.1}px) rotate(-5deg)` }} />
        <div className="absolute right-[12%] top-[25%] w-2.5 h-20 bg-gradient-to-b from-neon-red/20 to-transparent rounded-sm hidden md:block" style={{ transform: `translateY(${scrollY * 0.15}px) rotate(3deg)` }} />
        <div className="absolute left-[18%] bottom-[22%] w-2.5 h-24 bg-gradient-to-b from-emerald-500/20 to-transparent rounded-sm hidden md:block" style={{ transform: `translateY(${scrollY * -0.08}px) rotate(-8deg)` }} />
        <div className="absolute right-[20%] bottom-[30%] w-2.5 h-16 bg-gradient-to-b from-amber-500/20 to-transparent rounded-sm hidden md:block" style={{ transform: `translateY(${scrollY * 0.12}px) rotate(6deg)` }} />

        <div className="relative z-10 text-center max-w-3xl mx-auto space-y-5 sm:space-y-6">
          <p className="text-[9px] sm:text-[10px] font-mono uppercase tracking-[0.25em] sm:tracking-[0.3em] text-zinc-600 animate-fade-in">The book is in your hands. The meaning is in ours.</p>
          <h1 className="text-[1.75rem] sm:text-4xl md:text-7xl font-bold tracking-tighter leading-[0.9] animate-fade-in" style={{ animationDelay: '0.1s' }}>
            Finish the book.<br /><span className="text-neon-cyan drop-shadow-[0_0_30px_rgba(0,243,255,0.4)]">Not just start it.</span>
          </h1>
          <p className="text-zinc-400 text-xs sm:text-sm md:text-base max-w-xl mx-auto leading-relaxed animate-fade-in" style={{ animationDelay: '0.2s' }}>
            Original-language books are full of words a dictionary won't crack — literary phrasings, cultural idioms, sentences whose meaning bends with the paragraph around them. DecodEbook wraps an AI tutor around every page. Tap a word for what it means <em className="text-zinc-300 not-italic">in this passage</em>. Hear it pronounced. Ask why the grammar bends that way. Five ways to understand — until the book clicks.
          </p>
          <div className="flex flex-col sm:flex-row items-center justify-center gap-3 animate-fade-in" style={{ animationDelay: '0.3s' }}>
            <button onClick={onEnterApp} className="px-5 sm:px-8 py-2.5 sm:py-3 bg-neon-cyan text-black font-mono font-bold text-[10px] sm:text-xs uppercase tracking-widest rounded-sm hover:bg-neon-cyan/90 transition-all hover:shadow-glow-lg flex items-center gap-2">
              Decode Your First Chapter <ArrowRight size={14} />
            </button>
            <span className="text-[9px] sm:text-[10px] text-zinc-600 font-mono">Free · 100 credits/mo · 30 seconds</span>
          </div>
          <div className="flex flex-wrap items-center justify-center gap-1.5 sm:gap-2 animate-fade-in" style={{ animationDelay: '0.4s' }}>
            {['EPUB', 'PDF', 'TXT'].map(fmt => (
              <span key={fmt} className="text-[8px] sm:text-[9px] font-mono text-zinc-700 border border-zinc-800/50 px-1.5 sm:px-2 py-0.5 rounded-sm">{fmt}</span>
            ))}
            <span className="text-[8px] sm:text-[9px] font-mono text-zinc-700 mx-0.5 sm:mx-1">·</span>
            {['EN', 'JP', 'FR', 'DE', 'ZH', 'ES', 'KO'].map(lang => (
              <span key={lang} className="text-[8px] sm:text-[9px] font-mono text-zinc-600">{lang}</span>
            ))}
            <span className="text-[8px] sm:text-[9px] font-mono text-zinc-700">+ 50 more</span>
          </div>
        </div>

        <button aria-label="Scroll down" onClick={() => document.getElementById('section-problem')?.scrollIntoView({ behavior: 'smooth' })} className="absolute bottom-6 sm:bottom-8 left-1/2 -translate-x-1/2 text-zinc-600 hover:text-neon-cyan transition-colors animate-bounce">
          <ChevronDown size={20} />
        </button>
      </section>

      {/* Who's already decoding — use-case tiles */}
      <section className="py-12 sm:py-16 px-4 sm:px-6 border-t border-zinc-900">
        <div className="max-w-5xl mx-auto">
          <FadeSection>
            <p className="text-[9px] sm:text-[10px] font-mono uppercase tracking-[0.3em] text-zinc-600 mb-6 text-center">
              Who's already decoding
            </p>
          </FadeSection>
          <div className="grid grid-cols-2 md:grid-cols-5 gap-2 sm:gap-3">
            {[
              { tag: 'Language learners', line: "Finally finish a novel in the language you're studying.", color: '#00f3ff' },
              { tag: 'Students', line: 'Decode dense textbooks chapter by chapter — with audio and visuals.', color: '#10b981' },
              { tag: 'Researchers', line: 'Read foreign-language papers without losing the thread.', color: '#a78bfa' },
              { tag: 'Re-readers', line: "Return to the classics with a tutor who's read them too.", color: '#f59e0b' },
              { tag: 'Slow readers', line: 'Listen on the commute, read at night — same book, same place.', color: '#ff003c' },
            ].map((u, i) => (
              <FadeSection key={i} delay={i * 60}>
                <div className="bg-void-2 border rounded-sm p-3 sm:p-4 h-full hover:border-opacity-50 transition-colors" style={{ borderColor: `${u.color}20` }}>
                  <p className="text-[9px] sm:text-[10px] font-mono uppercase tracking-widest mb-2" style={{ color: u.color }}>{u.tag}</p>
                  <p className="text-[10px] sm:text-[11px] text-zinc-400 leading-relaxed">{u.line}</p>
                </div>
              </FadeSection>
            ))}
          </div>
        </div>
      </section>

      {/* Why "decode" */}
      <section id="section-problem" className="py-16 sm:py-20 md:py-28 px-4 sm:px-6">
        <div className="max-w-4xl mx-auto">
          <FadeSection>
            <div className="content-panel rounded-sm p-5 sm:p-8 md:p-10 mb-12 sm:mb-16 relative overflow-hidden">
              <div className="absolute top-0 left-0 w-full h-[2px] bg-gradient-to-r from-neon-red via-neon-cyan to-emerald-500" />
              <p className="text-[9px] sm:text-[10px] font-mono uppercase tracking-[0.3em] text-neon-cyan mb-3 sm:mb-4">Why "decode"?</p>
              <h2 className="text-lg sm:text-2xl md:text-3xl font-bold tracking-tight text-white mb-3 sm:mb-4 leading-snug">
                A dictionary translates <span className="text-neon-red">words</span>.<br />
                Decoding translates <span className="text-neon-cyan">meaning</span>.
              </h2>
              <p className="text-[11px] sm:text-sm text-zinc-400 leading-relaxed max-w-2xl">
                The hard part of a foreign-language book isn't the vocabulary — it's the literary phrasing, the cultural idiom, the sentence whose meaning bends with the paragraph around it. A dictionary tells you what a word means. DecodEbook tells you what the <em className="text-zinc-300 not-italic">author</em> means, <em className="text-zinc-300 not-italic">in this passage</em>. That's the difference between translating and decoding.
              </p>
            </div>
          </FadeSection>

          <FadeSection>
            <p className="text-[9px] sm:text-[10px] font-mono uppercase tracking-[0.3em] text-neon-red mb-3">Sound familiar?</p>
            <h2 className="text-xl sm:text-2xl md:text-4xl font-bold tracking-tight text-white mb-8 sm:mb-12">
              Five books started.<br />One <span className="text-neon-red">finished</span>.
            </h2>
          </FadeSection>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 sm:gap-4">
            {[
              { title: 'You read 3 pages and quit', desc: 'Every sentence is a puzzle. Look up a word, lose your place, look up another. By page 4, reading feels like work.', icon: BookOpen, color: '#ff003c' },
              { title: 'Words, but no meaning', desc: 'Literary language, idioms, cultural context — a dictionary gives definitions but not understanding. You read the sentence three times.', icon: Brain, color: '#f59e0b' },
              { title: 'Silent words', desc: 'You can read it but can\'t hear it. Written words stay flat in your head. Reading and speaking stay disconnected.', icon: Headphones, color: '#00f3ff' },
              { title: 'No one to ask at 11pm', desc: 'Why is this verb different? What\'s the nuance? There\'s no teacher when you\'re finally reading.', icon: MessageSquare, color: '#10b981' },
            ].map((item, i) => (
              <FadeSection key={i} delay={i * 100}>
                <div className="bg-void-2 border rounded-sm p-4 sm:p-5 space-y-2 hover:border-opacity-40 transition-colors h-full" style={{ borderColor: `${item.color}15` }}>
                  <div className="flex items-center gap-2">
                    <item.icon size={14} className="shrink-0" style={{ color: item.color }} />
                    <h3 className="font-mono font-bold text-[11px] sm:text-xs text-white tracking-wide">{item.title}</h3>
                  </div>
                  <p className="text-[10px] sm:text-[11px] text-zinc-500 leading-relaxed">{item.desc}</p>
                </div>
              </FadeSection>
            ))}
          </div>
        </div>
      </section>

      {/* Five modes of comprehension — deep dive */}
      <section className="py-16 sm:py-20 md:py-28 px-4 sm:px-6 relative">
        <div className="absolute inset-0" style={{ background: 'radial-gradient(ellipse at 50% 50%, rgba(0,243,255,0.03) 0%, transparent 60%)' }} />
        <div className="max-w-5xl mx-auto relative z-10">
          <FadeSection>
            <p className="text-[9px] sm:text-[10px] font-mono uppercase tracking-[0.3em] text-neon-cyan mb-3">Five modes of comprehension</p>
            <h2 className="text-xl sm:text-2xl md:text-4xl font-bold tracking-tight text-white mb-2 sm:mb-3">
              Read it. Hear it. Discuss it.<br />See it. Watch it.
            </h2>
            <p className="text-zinc-500 text-xs sm:text-sm max-w-lg mb-12 sm:mb-16">
              One book, five angles of understanding. Pick the one that makes the chapter click — or layer all of them.
            </p>
          </FadeSection>

          {/* 01 · Read & Understand */}
          <FadeSection>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-6 sm:gap-8 items-center mb-16 sm:mb-24">
              <div className="space-y-3">
                <div className="flex items-center gap-2">
                  <BookOpen size={14} className="text-neon-cyan" />
                  <p className="text-[10px] font-mono uppercase tracking-[0.25em] text-neon-cyan">01 · Read &amp; Understand</p>
                </div>
                <h3 className="text-lg sm:text-2xl font-bold tracking-tight text-white leading-tight">
                  Bilingual pages.<br />A voice that <span className="text-neon-cyan">follows your eyes</span>.
                </h3>
                <p className="text-[11px] sm:text-sm text-zinc-400 leading-relaxed">
                  Split-screen original and translation. The audiobook reads with you — every sentence highlighted in turn, every voice, pace, and accent your choice. Tap a word for what it means <em className="text-zinc-300 not-italic">here</em>, not in some dictionary. Save it, copy it, send it to your notebook.
                </p>
                <ul className="space-y-1.5 pt-2">
                  {['8 voices · adjustable pace', 'Sentence-level auto-highlight', 'Tap-word contextual meaning', 'Notebook integration in one tap'].map(l => (
                    <li key={l} className="text-[10px] sm:text-[11px] text-zinc-500 font-mono flex items-center gap-2">
                      <span className="text-neon-cyan">+</span>{l}
                    </li>
                  ))}
                </ul>
              </div>
              <div className="bg-void-2 border border-neon-cyan/20 rounded-sm p-4 sm:p-5 font-mono text-[10px] sm:text-[11px] space-y-3 relative overflow-hidden">
                <div className="absolute top-0 left-0 right-0 h-[1px] bg-gradient-to-r from-transparent via-neon-cyan/40 to-transparent" />
                <div className="grid grid-cols-2 gap-3 text-zinc-400 leading-relaxed">
                  <div>
                    <p className="text-[8px] uppercase tracking-widest text-zinc-600 mb-2">FR · original</p>
                    <p>L'essentiel est <span className="bg-neon-cyan/15 text-neon-cyan px-0.5">invisible</span> pour les yeux.</p>
                  </div>
                  <div>
                    <p className="text-[8px] uppercase tracking-widest text-zinc-600 mb-2">EN · decoded</p>
                    <p>What is essential is <span className="bg-neon-cyan/15 text-neon-cyan px-0.5">invisible</span> to the eye.</p>
                  </div>
                </div>
                <div className="border-t border-zinc-800 pt-3 space-y-1.5">
                  <p className="text-[8px] uppercase tracking-widest text-zinc-600">tap-word · "invisible"</p>
                  <p className="text-zinc-400 leading-relaxed">Here it carries a philosophical weight — not unseen, but <em className="text-zinc-300 not-italic">imperceptible to surface reading</em>. The fox's lesson hinges on this word.</p>
                </div>
                <div className="flex items-center gap-2 pt-1">
                  <div className="flex-1 h-1 bg-zinc-900 rounded-full overflow-hidden"><div className="h-full w-1/3 bg-neon-cyan" /></div>
                  <span className="text-[8px] text-zinc-600 font-mono">0:14 / 0:42</span>
                </div>
              </div>
            </div>
          </FadeSection>

          {/* 02 · Discuss — reversed layout */}
          <FadeSection>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-6 sm:gap-8 items-center mb-16 sm:mb-24">
              <div className="space-y-3 md:order-2">
                <div className="flex items-center gap-2">
                  <Mic2 size={14} className="text-[#f59e0b]" />
                  <p className="text-[10px] font-mono uppercase tracking-[0.25em] text-[#f59e0b]">02 · Discuss</p>
                </div>
                <h3 className="text-lg sm:text-2xl font-bold tracking-tight text-white leading-tight">
                  Two hosts. One chapter.<br /><span className="text-[#f59e0b]">Whatever language you want</span>.
                </h3>
                <p className="text-[11px] sm:text-sm text-zinc-400 leading-relaxed">
                  Turn any chapter into a 12-minute conversation. Pick the host style — academic, casual, late-night radio — and the language they discuss in, independent of the book's language. Listen on the walk, download audio and transcript when you're done.
                </p>
                <ul className="space-y-1.5 pt-2">
                  {['Host style: academic · casual · late-night', 'Discussion language independent of book', 'Audio + script both downloadable', 'Pause to ask follow-ups any time'].map(l => (
                    <li key={l} className="text-[10px] sm:text-[11px] text-zinc-500 font-mono flex items-center gap-2">
                      <span className="text-[#f59e0b]">+</span>{l}
                    </li>
                  ))}
                </ul>
              </div>
              <div className="bg-void-2 border border-[#f59e0b]/20 rounded-sm p-4 sm:p-5 font-mono text-[10px] sm:text-[11px] space-y-3 md:order-1 relative overflow-hidden">
                <div className="absolute top-0 left-0 right-0 h-[1px] bg-gradient-to-r from-transparent via-[#f59e0b]/40 to-transparent" />
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <span className="text-[8px] uppercase tracking-widest text-zinc-600">EP · ch. 21</span>
                    <span className="text-[#f59e0b]">●</span>
                    <span className="text-[8px] text-zinc-500">FR book · EN discussion</span>
                  </div>
                  <span className="text-[8px] text-zinc-600">12:04</span>
                </div>
                {/* Waveform */}
                <div className="flex items-end gap-[2px] h-10">
                  {[3,7,4,8,5,9,6,4,7,8,5,3,6,9,7,4,8,5,9,6,3,7,5,8,4,6,9,5,3,7,4,8,5,9,6,4,7,5,3].map((h,i) => (
                    <div key={i} className="w-1 bg-[#f59e0b]/50" style={{ height: `${h*10}%` }} />
                  ))}
                </div>
                <div className="border-t border-zinc-800 pt-3 space-y-2">
                  <div className="flex gap-2">
                    <span className="text-[8px] text-[#f59e0b] uppercase tracking-widest shrink-0">Maya</span>
                    <p className="text-zinc-400 leading-relaxed">"The fox doesn't just teach a moral here — he reframes what 'taming' means. It's almost a contract."</p>
                  </div>
                  <div className="flex gap-2">
                    <span className="text-[8px] text-zinc-500 uppercase tracking-widest shrink-0">Jules</span>
                    <p className="text-zinc-500 leading-relaxed">"Right, and Saint-Exupéry borrows that from his own pilot life — the rituals, the trust…"</p>
                  </div>
                </div>
              </div>
            </div>
          </FadeSection>

          {/* 03 · Visualize */}
          <FadeSection>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-6 sm:gap-8 items-center mb-16 sm:mb-24">
              <div className="space-y-3">
                <div className="flex items-center gap-2">
                  <ImageIcon size={14} className="text-neon-violet" />
                  <p className="text-[10px] font-mono uppercase tracking-[0.25em] text-neon-violet">03 · Visualize</p>
                </div>
                <h3 className="text-lg sm:text-2xl font-bold tracking-tight text-white leading-tight">
                  Concepts<br /><span className="text-neon-violet">you can see</span>.
                </h3>
                <p className="text-[11px] sm:text-sm text-zinc-400 leading-relaxed">
                  Visualize the chapter's ideas, places, and characters. Pick an art style — line drawing, cinematic still, watercolor — and the aspect ratio. Save the images as note material, slide decks, or just to look at while the words settle.
                </p>
                <ul className="space-y-1.5 pt-2">
                  {['6+ art styles', 'Aspect ratios for note / slide / wallpaper', 'Generated per concept, not per page', 'Download as PNG'].map(l => (
                    <li key={l} className="text-[10px] sm:text-[11px] text-zinc-500 font-mono flex items-center gap-2">
                      <span className="text-neon-violet">+</span>{l}
                    </li>
                  ))}
                </ul>
              </div>
              <div className="bg-void-2 border border-neon-violet/20 rounded-sm p-4 sm:p-5 space-y-3 relative overflow-hidden">
                <div className="absolute top-0 left-0 right-0 h-[1px] bg-gradient-to-r from-transparent via-neon-violet/40 to-transparent" />
                <div className="flex items-center justify-between">
                  <p className="text-[8px] uppercase tracking-widest text-zinc-600 font-mono">Style · cinematic still · 16:9</p>
                  <span className="text-[8px] text-zinc-600 font-mono">×3 variants</span>
                </div>
                <div className="grid grid-cols-3 gap-2">
                  {[0,1,2].map(i => (
                    <div key={i} className="aspect-video rounded-sm relative overflow-hidden" style={{
                      background: i === 0
                        ? 'linear-gradient(135deg, #1a1145 0%, #a78bfa 60%, #f9c97c 100%)'
                        : i === 1
                        ? 'linear-gradient(160deg, #0a0a2a 0%, #4c1d95 50%, #fbbf24 100%)'
                        : 'linear-gradient(120deg, #2d1b4e 0%, #c4b5fd 70%, #fde68a 100%)'
                    }}>
                      <div className="absolute inset-0 bg-gradient-to-t from-black/40 to-transparent" />
                      <div className="absolute bottom-1 left-1 w-1.5 h-1.5 rounded-full bg-white/80" />
                    </div>
                  ))}
                </div>
                <p className="text-[10px] sm:text-[11px] text-zinc-400 font-mono leading-relaxed">
                  <span className="text-zinc-600">prompt ›</span> the little prince stands on his tiny asteroid, watching forty-four sunsets…
                </p>
              </div>
            </div>
          </FadeSection>

          {/* 04 · Watch */}
          <FadeSection>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-6 sm:gap-8 items-center mb-16 sm:mb-24">
              <div className="space-y-3 md:order-2">
                <div className="flex items-center gap-2">
                  <Film size={14} className="text-neon-red" />
                  <p className="text-[10px] font-mono uppercase tracking-[0.25em] text-neon-red">04 · Watch</p>
                </div>
                <h3 className="text-lg sm:text-2xl font-bold tracking-tight text-white leading-tight">
                  A chapter, in<br /><span className="text-neon-red">moving pictures</span>.
                </h3>
                <p className="text-[11px] sm:text-sm text-zinc-400 leading-relaxed">
                  Each chapter becomes a short summary video — visual context that turns abstract scenes into something you'll actually remember. The kind of memory that holds vocabulary in place long after the page is closed.
                </p>
                <ul className="space-y-1.5 pt-2">
                  {['60–90 second summary per chapter', '720p / 1080p export', 'Narration in your target language', 'Save to library or download as MP4'].map(l => (
                    <li key={l} className="text-[10px] sm:text-[11px] text-zinc-500 font-mono flex items-center gap-2">
                      <span className="text-neon-red">+</span>{l}
                    </li>
                  ))}
                </ul>
              </div>
              <div className="bg-void-2 border border-neon-red/20 rounded-sm p-4 sm:p-5 space-y-3 md:order-1 relative overflow-hidden">
                <div className="absolute top-0 left-0 right-0 h-[1px] bg-gradient-to-r from-transparent via-neon-red/40 to-transparent" />
                <div className="flex items-center justify-between">
                  <p className="text-[8px] uppercase tracking-widest text-zinc-600 font-mono">Ch. 21 · The Fox</p>
                  <span className="text-[8px] text-zinc-600 font-mono">1080p · 1:24</span>
                </div>
                <div className="aspect-video rounded-sm relative overflow-hidden" style={{ background: 'radial-gradient(circle at 30% 60%, #fbbf24 0%, #f97316 30%, #1f0f3a 70%, #020202 100%)' }}>
                  <div className="absolute inset-0 bg-gradient-to-t from-black/50 to-transparent" />
                  <div className="absolute inset-0 flex items-center justify-center">
                    <div className="w-10 h-10 sm:w-12 sm:h-12 rounded-full bg-white/20 backdrop-blur-sm border border-white/40 flex items-center justify-center">
                      <div className="w-0 h-0 border-l-[8px] border-l-white border-y-[5px] border-y-transparent ml-0.5" />
                    </div>
                  </div>
                </div>
                {/* Film strip */}
                <div className="flex gap-1">
                  {[0,1,2,3,4].map(i => (
                    <div key={i} className="flex-1 aspect-video rounded-[2px]" style={{
                      background: `linear-gradient(${120 + i*20}deg, #ff003c${i === 0 ? '60' : '20'}, #1a0510)`
                    }} />
                  ))}
                </div>
              </div>
            </div>
          </FadeSection>

          {/* 05 · Notebook */}
          <FadeSection>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-6 sm:gap-8 items-center mb-8">
              <div className="space-y-3">
                <div className="flex items-center gap-2">
                  <Map size={14} className="text-[#10b981]" />
                  <p className="text-[10px] font-mono uppercase tracking-[0.25em] text-[#10b981]">05 · Notebook</p>
                </div>
                <h3 className="text-lg sm:text-2xl font-bold tracking-tight text-white leading-tight">
                  Everything you<br /><span className="text-[#10b981]">wanted to keep</span>.
                </h3>
                <p className="text-[11px] sm:text-sm text-zinc-400 leading-relaxed">
                  Save words, sentences, and sparks. The notebook draws itself into a mind map of what you've decoded — and exports as sticky notes you can share. Every artifact you generate — audio, scripts, images, video — is yours to download.
                </p>
                <ul className="space-y-1.5 pt-2">
                  {['Words · sentences · sparks · all in one place', 'Auto-generated mind maps', 'Shareable sticky notes', 'Cloud-synced across devices'].map(l => (
                    <li key={l} className="text-[10px] sm:text-[11px] text-zinc-500 font-mono flex items-center gap-2">
                      <span className="text-[#10b981]">+</span>{l}
                    </li>
                  ))}
                </ul>
              </div>
              <div className="bg-void-2 border border-[#10b981]/20 rounded-sm p-4 sm:p-5 space-y-3 relative overflow-hidden min-h-[220px]">
                <div className="absolute top-0 left-0 right-0 h-[1px] bg-gradient-to-r from-transparent via-[#10b981]/40 to-transparent" />
                <p className="text-[8px] uppercase tracking-widest text-zinc-600 font-mono">12 sparks · 4 chapters</p>
                <div className="relative h-[180px]">
                  {/* Sticky notes pile */}
                  <div className="absolute top-2 left-2 w-32 sm:w-36 p-2.5 rounded-sm shadow-md bg-[#fef3c7] rotate-[-3deg] text-[10px] leading-tight text-zinc-800">
                    <p className="font-mono text-[7px] uppercase tracking-widest text-zinc-500 mb-1">apprivoiser</p>
                    <p>to tame — but really, "to make tied to one another"</p>
                  </div>
                  <div className="absolute top-8 left-20 sm:left-28 w-32 sm:w-36 p-2.5 rounded-sm shadow-md bg-[#fce7f3] rotate-[2deg] text-[10px] leading-tight text-zinc-800">
                    <p className="font-mono text-[7px] uppercase tracking-widest text-zinc-500 mb-1">ch.21 · spark</p>
                    <p>"You become responsible, forever, for what you have tamed."</p>
                  </div>
                  <div className="absolute bottom-2 left-6 sm:left-12 w-32 sm:w-36 p-2.5 rounded-sm shadow-md bg-[#d1fae5] rotate-[-1deg] text-[10px] leading-tight text-zinc-800">
                    <p className="font-mono text-[7px] uppercase tracking-widest text-zinc-500 mb-1">mind map</p>
                    <p>Fox → Rose → Prince · the ritual of taming</p>
                  </div>
                </div>
              </div>
            </div>
          </FadeSection>

          <FadeSection delay={200}>
            <p className="text-[9px] sm:text-[10px] text-zinc-600 font-mono text-center mt-4">
              Every artifact — audio, image, script, video — is downloadable. Your book, your output.
            </p>
          </FadeSection>
        </div>
      </section>

      {/* Getting started */}
      <section className="py-16 sm:py-20 md:py-28 px-4 sm:px-6 border-t border-zinc-900">
        <div className="max-w-3xl mx-auto">
          <FadeSection>
            <p className="text-[9px] sm:text-[10px] font-mono uppercase tracking-[0.3em] text-emerald-500 mb-3 text-center">Getting started</p>
            <h2 className="text-xl sm:text-2xl md:text-4xl font-bold tracking-tight text-white mb-10 sm:mb-16 text-center">Upload. <span className="text-neon-cyan">Decode</span>. Finish.</h2>
          </FadeSection>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-6 sm:gap-4">
            {[
              { step: '01', title: 'Upload', desc: 'Drop any EPUB, PDF, or text file. AI breaks it into chapters.', icon: Upload, color: '#00f3ff' },
              { step: '02', title: 'Customize', desc: 'Set target language. Adjust font, spacing, highlight color.', icon: Languages, color: '#f59e0b' },
              { step: '03', title: 'Decode', desc: 'Bilingual view, tap-to-translate, TTS, AI chat — one tap away.', icon: Sparkles, color: '#10b981' },
            ].map((s, i) => (
              <FadeSection key={i} delay={i * 150}>
                <div className="text-center space-y-2.5 sm:space-y-3">
                  <div className="w-12 h-12 sm:w-14 sm:h-14 mx-auto content-panel rounded-full flex items-center justify-center">
                    <s.icon size={18} style={{ color: s.color }} />
                  </div>
                  <p className="text-[10px] font-mono tracking-widest" style={{ color: s.color }}>{s.step}</p>
                  <h3 className="font-mono font-bold text-[11px] sm:text-sm text-white">{s.title}</h3>
                  <p className="text-[10px] sm:text-[11px] text-zinc-500 max-w-[200px] mx-auto leading-relaxed">{s.desc}</p>
                </div>
              </FadeSection>
            ))}
          </div>
        </div>
      </section>

      {/* Trust — your books stay yours */}
      <section className="py-12 sm:py-16 md:py-20 px-4 sm:px-6 border-t border-zinc-900">
        <div className="max-w-4xl mx-auto">
          <FadeSection>
            <p className="text-[9px] sm:text-[10px] font-mono uppercase tracking-[0.3em] text-emerald-500 mb-3 text-center">Trust</p>
            <h2 className="text-lg sm:text-2xl md:text-3xl font-bold tracking-tight text-white text-center mb-10 sm:mb-12">
              Your books stay <span className="text-emerald-400">yours</span>.
            </h2>
          </FadeSection>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3 sm:gap-4">
            {[
              { tag: 'Private library', body: 'Your library is private by default. For book search, AI Assistant may send text in sections to an AI service.', color: '#10b981' },
              { tag: 'Book search', body: 'Your browser saves a search index. AI Assistant uses selected passages and recent chat to answer your questions.', color: '#00f3ff' },
              { tag: 'Model training', body: 'We do not use your content to train our own models. AI providers process it under their own terms.', color: '#a78bfa' },
            ].map((p, i) => (
              <FadeSection key={i} delay={i * 80}>
                <div className="bg-void-2 border rounded-sm p-4 sm:p-5 h-full" style={{ borderColor: `${p.color}20` }}>
                  <p className="text-[10px] font-mono uppercase tracking-[0.25em] mb-2" style={{ color: p.color }}>{p.tag}</p>
                  <p className="text-[11px] text-zinc-400 leading-relaxed">{p.body}</p>
                </div>
              </FadeSection>
            ))}
          </div>
        </div>
      </section>

      {/* Pricing */}
      <section className="py-16 sm:py-20 md:py-28 px-4 sm:px-6 relative">
        <div className="absolute inset-0" style={{ background: 'radial-gradient(ellipse at 50% 50%, rgba(0,243,255,0.03) 0%, transparent 60%)' }} />
        <div className="max-w-4xl mx-auto relative z-10">
          <FadeSection>
            <p className="text-[9px] sm:text-[10px] font-mono uppercase tracking-[0.3em] text-amber-500 mb-3 text-center">Pricing</p>
            <h2 className="text-xl sm:text-2xl md:text-4xl font-bold tracking-tight text-white mb-2 sm:mb-3 text-center">Decode your first chapter free.</h2>
            <p className="text-zinc-500 text-xs sm:text-sm text-center mb-8 sm:mb-12">100 credits/month — enough for several chapters with full AI support.</p>
          </FadeSection>
          <FadeSection delay={100}>
            <PricingCards onEnterApp={onEnterApp} />
          </FadeSection>
        </div>
      </section>

      {/* Final CTA */}
      <section className="py-16 sm:py-20 md:py-28 px-4 sm:px-6 relative">
        <div className="absolute inset-0" style={{ background: 'radial-gradient(ellipse at 50% 80%, rgba(0,243,255,0.05) 0%, transparent 50%)' }} />
        <div className="max-w-3xl mx-auto text-center relative z-10 space-y-5 sm:space-y-6">
          <FadeSection>
            <h2 className="text-xl sm:text-3xl md:text-5xl font-bold tracking-tight text-white leading-tight">
              Every book you gave up on<br />was just <span className="text-neon-cyan">missing a tutor</span>.
            </h2>
          </FadeSection>
          <FadeSection delay={100}>
            <button onClick={onEnterApp} className="px-5 sm:px-10 py-3 sm:py-3.5 bg-neon-cyan text-black font-mono font-bold text-[10px] sm:text-xs uppercase tracking-widest rounded-sm hover:bg-neon-cyan/90 transition-all hover:shadow-glow-lg inline-flex items-center gap-2">
              Decode Your First Book <ArrowRight size={14} />
            </button>
            <p className="text-[9px] sm:text-[10px] text-zinc-600 font-mono mt-3">Free · EPUB, PDF, TXT · 20+ languages</p>
          </FadeSection>
        </div>
      </section>

      {/* Footer */}
      <footer className="border-t border-zinc-900 py-6 sm:py-8 px-4 sm:px-6">
        <div className="max-w-5xl mx-auto flex flex-col sm:flex-row items-center justify-between gap-3 sm:gap-4">
          <span className="font-mono text-[10px] sm:text-xs text-zinc-600">DecodEbook &copy; {new Date().getFullYear()}</span>
          <div className="flex items-center gap-4 sm:gap-6">
            <button onClick={onSignIn} className="text-[10px] font-mono text-zinc-600 hover:text-white transition-colors uppercase tracking-widest">Sign In</button>
            <button onClick={onEnterApp} className="text-[10px] font-mono text-zinc-600 hover:text-neon-cyan transition-colors uppercase tracking-widest">Open App</button>
          </div>
        </div>
      </footer>
    </div>
  );
}

// ─── Version C: Poster ───

const PILL_LABELS = ['AI Translation', 'Neural TTS', 'Smart Chat', 'Mind Maps', 'Podcast Generator', 'Video Summaries', 'Image Generation'];

function VersionC({ onEnterApp, onSignIn }: { onEnterApp: () => void; onSignIn: () => void }) {
  const [activePill, setActivePill] = useState(0);
  useEffect(() => {
    const t = setInterval(() => setActivePill(p => (p + 1) % PILL_LABELS.length), 2000);
    return () => clearInterval(t);
  }, []);

  return (
    <div className="h-screen bg-void-0 flex flex-col items-center justify-between overflow-hidden relative">
      <div className="absolute inset-0 bg-grid opacity-20" />
      <div className="absolute inset-0" style={{ background: 'radial-gradient(ellipse at 50% 40%, rgba(0,243,255,0.04) 0%, transparent 60%)' }} />

      {/* Top bar */}
      <nav className="w-full flex items-center justify-between px-6 py-4 relative z-10">
        <span className="font-tech font-bold text-sm tracking-wider text-white">Decod<span className="text-neon-cyan">Ebook</span></span>
        <div className="flex items-center gap-3">
          <button onClick={onSignIn} className="text-[10px] font-mono uppercase tracking-widest text-zinc-500 hover:text-white transition-colors">Sign In</button>
        </div>
      </nav>

      {/* Center */}
      <div className="flex-1 flex flex-col items-center justify-center px-6 relative z-10 space-y-8 max-w-3xl">
        <h1 className="text-3xl sm:text-5xl md:text-7xl font-bold tracking-tighter text-center leading-[0.95]">
          Read any book.<br />
          In any language.<br />
          <span className="text-neon-cyan drop-shadow-[0_0_25px_rgba(0,243,255,0.3)]">With AI.</span>
        </h1>

        {/* Animated pills */}
        <div className="flex flex-wrap items-center justify-center gap-2">
          {PILL_LABELS.map((label, i) => (
            <span
              key={label}
              className={`text-[10px] font-mono uppercase tracking-widest px-3 py-1.5 rounded-sm border transition-all duration-300 ${
                i === activePill
                  ? 'border-neon-cyan/50 text-neon-cyan bg-neon-cyan/10 shadow-[0_0_15px_rgba(0,243,255,0.15)]'
                  : 'border-zinc-800 text-zinc-600'
              }`}
            >
              {label}
            </span>
          ))}
        </div>

        {/* Screenshot placeholder */}
        <div className="w-full max-w-2xl aspect-video content-panel rounded-sm overflow-hidden relative group">
          <div className="absolute inset-0 flex items-center justify-center">
            <div className="text-center space-y-2">
              <BookOpen size={32} className="text-zinc-700 mx-auto" />
              <p className="text-[10px] font-mono text-zinc-700 uppercase tracking-widest">App Preview</p>
            </div>
          </div>
          <div className="absolute inset-0 bg-gradient-to-t from-void-0 via-transparent to-transparent" />
        </div>
      </div>

      {/* Bottom */}
      <div className="w-full px-6 pb-8 relative z-10 space-y-4">
        <div className="flex flex-col sm:flex-row items-center justify-center gap-3">
          <button onClick={onEnterApp} className="px-8 py-3 bg-neon-cyan text-black font-mono font-bold text-xs uppercase tracking-widest rounded-sm hover:bg-neon-cyan/90 transition-all hover:shadow-glow-lg flex items-center gap-2">
            Start Free — 100 credits/mo <ArrowRight size={14} />
          </button>
          <button onClick={onEnterApp} className="px-8 py-3 border border-neon-cyan/30 text-neon-cyan font-mono font-bold text-xs uppercase tracking-widest rounded-sm hover:bg-neon-cyan/10 transition-all flex items-center gap-2">
            Go Pro — $9.99/mo <Pro size={14} />
          </button>
        </div>
        <p className="text-[10px] text-zinc-600 font-mono text-center">No credit card required &middot; Upload EPUB, PDF, TXT</p>
      </div>
    </div>
  );
}

// ─── Version B: Interactive Demo ───

const DEMO_TEXT = `It is only with the heart that one can see rightly; what is essential is invisible to the eye. And now here is my secret, a very simple secret: It is only with the heart that one can see rightly; what is essential is invisible to the eye.`;

const DEMO_TRANSLATION = `C'est seulement avec le cœur qu'on peut voir correctement ; l'essentiel est invisible pour les yeux. Et voici mon secret, un secret très simple : c'est seulement avec le cœur qu'on peut voir correctement ; l'essentiel est invisible pour les yeux.`;

const DEMO_CHAT_ANSWER = `The Little Prince uses the metaphor of "seeing with the heart" to distinguish between superficial observation and deeper understanding. The fox teaches this lesson — that meaningful connections and truths require emotional engagement, not just rational analysis. It's the book's central philosophy: what matters most can't be measured or seen.`;

const DEMO_MINDMAP = {
  center: 'The Little Prince',
  branches: [
    { label: 'Themes', children: ['Loneliness', 'Friendship', 'Loss of innocence'] },
    { label: 'Characters', children: ['The Prince', 'The Fox', 'The Rose'] },
    { label: 'Symbols', children: ['Stars', 'Desert', 'Water'] },
  ],
};

type DemoAction = 'translate' | 'tts' | 'chat' | 'mindmap' | null;

function VersionB({ onEnterApp, onSignIn }: { onEnterApp: () => void; onSignIn: () => void }) {
  useUnlockScroll();
  const [activeDemo, setActiveDemo] = useState<DemoAction>(null);
  const [typing, setTyping] = useState('');
  const [showResult, setShowResult] = useState(false);

  const triggerDemo = (action: DemoAction) => {
    setActiveDemo(action);
    setShowResult(false);
    setTyping('');
    setTimeout(() => setShowResult(true), 600);
  };

  useEffect(() => {
    if (!showResult || activeDemo !== 'chat') return;
    let i = 0;
    const t = setInterval(() => {
      i++;
      setTyping(DEMO_CHAT_ANSWER.slice(0, i));
      if (i >= DEMO_CHAT_ANSWER.length) clearInterval(t);
    }, 12);
    return () => clearInterval(t);
  }, [showResult, activeDemo]);

  const resetDemo = () => { setActiveDemo(null); setShowResult(false); setTyping(''); };

  return (
    <div className="min-h-screen bg-void-0 text-zinc-100 overflow-x-hidden">
      {/* Nav */}
      <nav className="fixed top-0 w-full z-50 bg-void-0/80 backdrop-blur-md border-b border-zinc-900">
        <div className="max-w-5xl mx-auto flex items-center justify-between px-6 py-3">
          <span className="font-tech font-bold text-sm tracking-wider text-white">Decod<span className="text-neon-cyan">Ebook</span></span>
          <div className="flex items-center gap-3">
            <button onClick={onSignIn} className="text-[10px] font-mono uppercase tracking-widest text-zinc-500 hover:text-white transition-colors">Sign In</button>
            <button onClick={onEnterApp} className="text-[10px] font-mono uppercase tracking-widest bg-neon-cyan/10 border border-neon-cyan/30 text-neon-cyan px-4 py-1.5 rounded-sm hover:bg-neon-cyan/20 transition-colors">Try Free</button>
          </div>
        </div>
      </nav>

      {/* Demo Hero */}
      <section className="pt-20 pb-12 px-6 min-h-screen flex flex-col items-center justify-center">
        <div className="max-w-3xl w-full space-y-6">
          <div className="text-center space-y-2">
            <p className="text-[10px] font-mono uppercase tracking-[0.3em] text-neon-cyan">Live demo</p>
            <h1 className="text-2xl sm:text-3xl md:text-5xl font-bold tracking-tight">
              Try it. <span className="text-neon-cyan">Right now.</span>
            </h1>
            <p className="text-zinc-500 text-sm">Click any action below to see AI transform this passage.</p>
          </div>

          {/* Book mock */}
          <div className="content-panel rounded-sm overflow-hidden">
            <div className="flex items-center gap-2 px-4 py-2 border-b border-zinc-800 bg-[#080808]">
              <BookOpen size={12} className="text-neon-cyan" />
              <span className="text-[10px] font-mono text-zinc-500">The Little Prince — Antoine de Saint-Exupéry</span>
            </div>
            <div className="p-6">
              <p className="text-sm text-zinc-300 leading-relaxed font-serif">{DEMO_TEXT}</p>
            </div>

            {/* Action buttons */}
            <div className="flex flex-wrap gap-2 px-4 pb-4">
              {[
                { id: 'translate' as DemoAction, label: 'Translate to French', icon: Languages },
                { id: 'tts' as DemoAction, label: 'Read Aloud', icon: Headphones },
                { id: 'chat' as DemoAction, label: 'Ask AI', icon: MessageSquare },
                { id: 'mindmap' as DemoAction, label: 'Mind Map', icon: Map },
              ].map(btn => (
                <button
                  key={btn.id}
                  onClick={() => activeDemo === btn.id ? resetDemo() : triggerDemo(btn.id)}
                  className={`text-[10px] font-mono uppercase tracking-widest px-3 py-1.5 rounded-sm border transition-all flex items-center gap-1.5 ${
                    activeDemo === btn.id
                      ? 'border-neon-cyan/50 text-neon-cyan bg-neon-cyan/10'
                      : 'border-zinc-800 text-zinc-500 hover:border-neon-cyan/30 hover:text-neon-cyan'
                  }`}
                >
                  <btn.icon size={12} /> {btn.label}
                </button>
              ))}
            </div>

            {/* Results */}
            {activeDemo && (
              <div className="border-t border-zinc-800 p-4">
                {!showResult ? (
                  <div className="flex items-center gap-2 text-[10px] font-mono text-neon-cyan">
                    <div className="w-3 h-3 border-2 border-neon-cyan border-t-transparent rounded-full animate-spin" />
                    Processing...
                  </div>
                ) : activeDemo === 'translate' ? (
                  <div className="space-y-2 animate-fade-in">
                    <p className="text-[10px] font-mono text-neon-cyan uppercase tracking-widest">French Translation</p>
                    <p className="text-sm text-zinc-300 leading-relaxed font-serif italic">{DEMO_TRANSLATION}</p>
                  </div>
                ) : activeDemo === 'tts' ? (
                  <div className="space-y-3 animate-fade-in">
                    <p className="text-[10px] font-mono text-neon-cyan uppercase tracking-widest">Neural TTS</p>
                    <div className="flex items-center gap-3">
                      <div className="flex items-center gap-1">
                        {Array.from({ length: 24 }).map((_, i) => (
                          <div key={i} className="w-1 bg-neon-cyan rounded-full animate-pulse" style={{ height: `${8 + Math.random() * 20}px`, animationDelay: `${i * 0.05}s` }} />
                        ))}
                      </div>
                      <span className="text-[10px] font-mono text-zinc-500">0:12 / 0:28</span>
                    </div>
                    <p className="text-[10px] text-zinc-600 font-mono">Audio preview — sign up to hear full pages</p>
                  </div>
                ) : activeDemo === 'chat' ? (
                  <div className="space-y-2 animate-fade-in">
                    <p className="text-[10px] font-mono text-zinc-500">Q: What does "seeing with the heart" mean in this context?</p>
                    <p className="text-sm text-zinc-300 leading-relaxed">{typing}<span className="animate-blink text-neon-cyan">|</span></p>
                  </div>
                ) : activeDemo === 'mindmap' ? (
                  <div className="space-y-3 animate-fade-in">
                    <p className="text-[10px] font-mono text-neon-cyan uppercase tracking-widest">Mind Map</p>
                    <div className="flex flex-col items-center gap-4 py-4">
                      <span className="text-xs font-mono font-bold text-neon-cyan border border-neon-cyan/30 bg-neon-cyan/5 px-4 py-2 rounded-sm">{DEMO_MINDMAP.center}</span>
                      <div className="flex flex-wrap justify-center gap-6">
                        {DEMO_MINDMAP.branches.map((b, i) => (
                          <div key={i} className="text-center space-y-2">
                            <span className="text-[10px] font-mono font-bold text-white border border-zinc-700 bg-zinc-800/50 px-3 py-1 rounded-sm inline-block">{b.label}</span>
                            <div className="flex flex-col gap-1">
                              {b.children.map((c, j) => (
                                <span key={j} className="text-[10px] font-mono text-zinc-500">{c}</span>
                              ))}
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  </div>
                ) : null}
              </div>
            )}
          </div>

          {/* Prompt */}
          <div className="text-center space-y-3 pt-4">
            <p className="text-zinc-400 text-sm">Like it? Upload your own book.</p>
            <button onClick={onEnterApp} className="px-8 py-3 bg-neon-cyan text-black font-mono font-bold text-xs uppercase tracking-widest rounded-sm hover:bg-neon-cyan/90 transition-all hover:shadow-glow-lg inline-flex items-center gap-2">
              Get Started Free <ArrowRight size={14} />
            </button>
          </div>
        </div>
      </section>

      {/* Feature grid */}
      <section className="py-24 px-6 border-t border-zinc-900">
        <div className="max-w-4xl mx-auto">
          <h2 className="text-2xl md:text-3xl font-bold tracking-tight text-white mb-8 text-center">Everything your books need.</h2>
          <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-3">
            {FEATURES.map((f, i) => (
              <div key={i} className="content-panel rounded-sm p-4 space-y-2 hover:border-neon-cyan/20 transition-colors">
                <div className="flex items-center gap-2">
                  <f.icon size={14} className="text-neon-cyan" />
                  <span className="text-[10px] font-mono font-bold text-white tracking-wide">{f.title}</span>
                  <span className="text-[8px] font-mono text-zinc-600 ml-auto">{f.credit}</span>
                </div>
                <p className="text-[10px] text-zinc-500 leading-relaxed">{f.desc}</p>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* Pricing */}
      <section className="py-24 px-6">
        <div className="max-w-4xl mx-auto">
          <h2 className="text-2xl md:text-3xl font-bold tracking-tight text-white mb-8 text-center">Simple pricing.</h2>
          <PricingCards onEnterApp={onEnterApp} />
        </div>
      </section>

      {/* Footer */}
      <footer className="border-t border-zinc-900 py-8 px-6">
        <div className="max-w-5xl mx-auto flex flex-col md:flex-row items-center justify-between gap-4">
          <span className="font-mono text-xs text-zinc-600">DecodEbook — read smarter, not harder.</span>
          <div className="flex items-center gap-6">
            <button onClick={onSignIn} className="text-[10px] font-mono text-zinc-600 hover:text-white transition-colors uppercase tracking-widest">Sign In</button>
            <button onClick={onEnterApp} className="text-[10px] font-mono text-zinc-600 hover:text-neon-cyan transition-colors uppercase tracking-widest">Open App</button>
          </div>
        </div>
      </footer>
    </div>
  );
}

// ─── Version D: Jobs Cut ───
// Three screens. Black & white. One image per screen. No pricing. No segments.
// The promise is that you're no longer alone with the page.

function VersionD({ onEnterApp, onSignIn }: { onEnterApp: () => void; onSignIn: () => void }) {
  useUnlockScroll();
  const [screen, setScreen] = useState(0);
  const screensRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const onScroll = () => {
      const h = window.innerHeight;
      setScreen(Math.round(window.scrollY / h));
    };
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, []);

  const scrollToScreen = (i: number) => {
    window.scrollTo({ top: i * window.innerHeight, behavior: 'smooth' });
  };

  return (
    <div ref={screensRef} className="bg-white text-black antialiased">
      {/* Tiny, restrained nav. White space does the talking. */}
      <nav className="fixed top-0 w-full z-50 bg-white/80 backdrop-blur-md">
        <div className="max-w-6xl mx-auto flex items-center justify-between px-6 sm:px-10 py-4">
          <span className="font-tech font-semibold tracking-tight text-[15px] text-black">DecodEbook</span>
          <div className="flex items-center gap-6">
            <button onClick={onSignIn} className="text-[13px] text-zinc-500 hover:text-black transition-colors">Sign in</button>
            <button onClick={onEnterApp} className="text-[13px] text-black hover:text-zinc-600 transition-colors">Open →</button>
          </div>
        </div>
      </nav>

      {/* Progress dots — right edge, tiny, almost invisible. */}
      <div className="fixed right-5 top-1/2 -translate-y-1/2 z-40 flex flex-col gap-2.5">
        {[0, 1, 2].map(i => (
          <button
            key={i}
            onClick={() => scrollToScreen(i)}
            className={`w-1.5 h-1.5 rounded-full transition-all ${screen === i ? 'bg-black scale-125' : 'bg-zinc-300 hover:bg-zinc-500'}`}
            aria-label={`Screen ${i + 1}`}
          />
        ))}
      </div>

      {/* ─── Screen 1 ─── The promise. */}
      <section className="h-screen flex flex-col items-center justify-center px-6 relative">
        <div className="text-center space-y-12 sm:space-y-16 max-w-4xl">
          <h1
            className="text-[2.75rem] sm:text-6xl md:text-[5.5rem] font-semibold tracking-[-0.03em] leading-[1.02] text-black"
            style={{ fontFamily: '"SF Pro Display", -apple-system, BlinkMacSystemFont, "Helvetica Neue", Helvetica, Arial, sans-serif' }}
          >
            The book<br />that listens back.
          </h1>
          <div>
            <button
              onClick={onEnterApp}
              className="inline-flex items-center gap-2 bg-black text-white text-[15px] font-medium px-7 py-3.5 rounded-full hover:bg-zinc-800 transition-colors"
            >
              Try it
            </button>
          </div>
        </div>
        <button
          onClick={() => scrollToScreen(1)}
          className="absolute bottom-10 left-1/2 -translate-x-1/2 text-zinc-400 hover:text-black transition-colors"
          aria-label="Next"
        >
          <ChevronDown size={22} strokeWidth={1.5} />
        </button>
      </section>

      {/* ─── Screen 2 ─── The story + the one artifact. */}
      <section className="min-h-screen flex items-center px-6 sm:px-10 py-20 sm:py-24 border-t border-zinc-100">
        <div className="max-w-6xl mx-auto grid grid-cols-1 md:grid-cols-2 gap-12 sm:gap-20 items-center w-full">
          <div className="space-y-7 sm:space-y-9 max-w-md">
            <h2
              className="text-[2rem] sm:text-4xl md:text-[3.25rem] font-semibold tracking-[-0.025em] leading-[1.08] text-black"
              style={{ fontFamily: '"SF Pro Display", -apple-system, BlinkMacSystemFont, "Helvetica Neue", Helvetica, Arial, sans-serif' }}
            >
              You used to read alone.
            </h2>
            <p className="text-[17px] sm:text-[19px] text-zinc-600 leading-[1.55]">
              Now your book reads with you. Tap any word — not for a dictionary definition, but for what it means right here, on this page, in this paragraph. Ask why a sentence works. Hear it spoken in the voice you choose.
            </p>
            <p className="text-[17px] sm:text-[19px] text-zinc-900 leading-[1.55] font-medium">
              The book stops being a wall.<br />It starts being a conversation.
            </p>
          </div>

          {/* The one artifact. A page. A glowing word. A spoken answer. */}
          <div className="relative w-full max-w-md mx-auto">
            <div className="relative aspect-[4/5] bg-zinc-50 rounded-[28px] overflow-hidden shadow-[0_20px_60px_-20px_rgba(0,0,0,0.15)]">
              {/* Page */}
              <div className="absolute inset-0 p-8 sm:p-10 flex flex-col">
                <p className="text-[10px] uppercase tracking-[0.25em] text-zinc-400 mb-6">Le Petit Prince · Ch. 21</p>
                <div className="space-y-3 text-[15px] sm:text-[17px] leading-[1.7] text-zinc-700">
                  <p>"Bonjour", répondit poliment le petit prince, qui se retourna mais ne vit rien.</p>
                  <p>"Je suis là, dit la voix, sous le pommier..."</p>
                  <p>"Qui es-tu? dit le petit prince. Tu es bien joli..."</p>
                  <p>"Je suis un renard, dit le renard."</p>
                  <p>"Viens jouer avec moi, lui proposa le petit prince. Je suis si triste..."</p>
                  <p>"Je ne puis pas jouer avec toi, dit le renard. Je ne suis pas <span className="bg-black text-white px-1 rounded-[3px]">apprivoisé</span>."</p>
                </div>
              </div>

              {/* Floating answer card — the magic moment */}
              <div className="absolute bottom-6 left-6 right-6 sm:left-8 sm:right-8 bg-white rounded-2xl shadow-[0_8px_30px_-8px_rgba(0,0,0,0.2)] p-5 border border-zinc-100">
                <p className="text-[10px] uppercase tracking-[0.2em] text-zinc-400 mb-2">apprivoisé</p>
                <p className="text-[14px] leading-[1.5] text-zinc-800">
                  Tamed — but in this book it means something deeper. To be <em>bound</em> to another by ritual and care. The fox is about to teach the prince the difference.
                </p>
                <div className="flex items-center gap-2 mt-3 pt-3 border-t border-zinc-100">
                  <div className="w-6 h-6 rounded-full bg-black flex items-center justify-center">
                    <div className="w-0 h-0 border-l-[5px] border-l-white border-y-[3px] border-y-transparent ml-[1px]" />
                  </div>
                  <span className="text-[12px] text-zinc-500">Hear it · French</span>
                </div>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* ─── Screen 3 ─── The close. One sentence. One button. */}
      <section className="h-screen flex flex-col items-center justify-center px-6 relative border-t border-zinc-100">
        <div className="text-center space-y-12 sm:space-y-14 max-w-3xl">
          <h2
            className="text-[2rem] sm:text-4xl md:text-[3.5rem] font-semibold tracking-[-0.025em] leading-[1.08] text-black"
            style={{ fontFamily: '"SF Pro Display", -apple-system, BlinkMacSystemFont, "Helvetica Neue", Helvetica, Arial, sans-serif' }}
          >
            Every book on Earth,<br />in any language you speak.
          </h2>
          <p className="text-[15px] sm:text-[17px] text-zinc-500 max-w-md mx-auto">
            Free to start. Bring any book — EPUB, PDF, or text.
          </p>
          <div>
            <button
              onClick={onEnterApp}
              className="inline-flex items-center gap-2 bg-black text-white text-[15px] font-medium px-7 py-3.5 rounded-full hover:bg-zinc-800 transition-colors"
            >
              Open a book →
            </button>
          </div>
        </div>

        <footer className="absolute bottom-8 left-0 right-0 px-6 sm:px-10">
          <div className="max-w-6xl mx-auto flex items-center justify-between">
            <span className="text-[12px] text-zinc-400">DecodEbook &copy; {new Date().getFullYear()}</span>
            <div className="flex items-center gap-6">
              <button onClick={onSignIn} className="text-[12px] text-zinc-400 hover:text-black transition-colors">Sign in</button>
              <button onClick={onEnterApp} className="text-[12px] text-zinc-400 hover:text-black transition-colors">Open app</button>
            </div>
          </div>
        </footer>
      </section>
    </div>
  );
}

// ─── Version E: Transformation Scroll ───
// Hero → seven feature screens → CTA. Alternating sides.

type FeatureE = {
  id: string;
  num: string;
  codename: string;
  label: string;
  side: 'left' | 'right';
  color: string;
  before: string;
  after: string;
  afterHighlight?: string;
  beforeHighlights?: string[];
  cta: string;
  demo: React.ReactNode;
  demoDurationMs?: number;
  patternBreak?: boolean;
  bullets?: string[];
};

const LANDING_E_PALETTE = {
  cyan: '#00f3ff',
  emerald: '#34d399',
  rose: '#ff003c',
  amber: '#fbbf24',
  violet: '#a78bfa',
  pink: '#ff4fd8',
  yellow: '#fde047',
};

// The landing films are 3320×2160 (83:54). Keep their frames native so the
// full compositions are visible without crop or letterboxing.
const PART_FILM_FRAME_ASPECT_RATIO = '83 / 54';
const DEFAULT_LANDING_FRAME_ASPECT_RATIO = '16 / 9';
// Features whose demo is a native-ratio part-film video (framed at PART_FILM_FRAME_ASPECT_RATIO).
const PART_FILM_FEATURE_IDS = new Set(['voice_synth', 'net_cast', 'visual_core', 'cine_render', 'mem_log', 'neural_assistant']);

const LANDING_E_LEARNING_BLOCKS = [
  { label: 'Read', color: LANDING_E_PALETTE.cyan },
  { label: 'Listen', color: LANDING_E_PALETTE.emerald },
  { label: 'Discuss', color: LANDING_E_PALETTE.amber },
  { label: 'Visualize', color: LANDING_E_PALETTE.violet },
  { label: 'Watch', color: LANDING_E_PALETTE.rose },
  { label: 'Share', color: LANDING_E_PALETTE.pink },
  { label: 'Recap', color: LANDING_E_PALETTE.yellow },
  { label: 'Ask', color: LANDING_E_PALETTE.cyan },
];

function MediaFrameE({
  children,
  color,
  aspectRatio = DEFAULT_LANDING_FRAME_ASPECT_RATIO,
  tilt = false,
  glow = false,
}: {
  children: React.ReactNode;
  color: string;
  aspectRatio?: string;
  tilt?: boolean;
  glow?: boolean;
}) {
  // Inject the frame color into the demo so its inner accent (video border + top line) matches exactly.
  const themedChild = React.isValidElement(children)
    ? React.cloneElement(children as React.ReactElement<{ color?: string; glow?: boolean }>, { color, glow })
    : children;
  const frame = glow ? (
    <CinemaFrame>
      <div className="relative w-full overflow-hidden" style={{ aspectRatio: '2940 / 1662' }}>
        {themedChild}
      </div>
    </CinemaFrame>
  ) : (
    <div
      className="relative w-full overflow-hidden rounded-sm"
      style={{ aspectRatio, boxShadow: `0 0 32px ${color}22` }}
    >
      {themedChild}
    </div>
  );
  const widthCls = glow ? 'mx-auto w-full max-w-[768px]' : 'mx-auto w-full max-w-[640px]';
  return tilt ? (
    <TiltedCard className={widthCls}>{frame}</TiltedCard>
  ) : (
    <div className={widthCls}>{frame}</div>
  );
}

function LearningBlockRow({ blocks, glow = false }: { blocks: typeof LANDING_E_LEARNING_BLOCKS; glow?: boolean }) {
  return (
    <span className="decodebook-scroll-velocity__group">
      {blocks.map(block => glow ? (
          <StarBorder
            key={block.label}
            as="span"
            className="decodebook-scroll-velocity__chip"
            color={block.color}
            speed="6s"
            thickness={1}
            backgroundColor="rgba(0, 0, 0, 0.72)"
            textColor={block.color}
            borderColor={`${block.color}40`}
          >
            {block.label}
          </StarBorder>
        ) : (
          <span
            key={block.label}
            className="decodebook-scroll-velocity__chip"
            style={{ color: block.color, borderColor: `${block.color}40` }}
          >
            {block.label}
          </span>
        ))}
    </span>
  );
}

function HeroLearningBlocksVelocity({ isVersionE = false }: { isVersionE?: boolean }) {
  const rows = [
    LANDING_E_LEARNING_BLOCKS.slice(0, 4),
    LANDING_E_LEARNING_BLOCKS.slice(4),
  ];

  return (
    <div
      className={`decodebook-scroll-velocity mx-auto animate-fade-in ${isVersionE ? 'decodebook-scroll-velocity--version-e' : ''}`}
      style={{ animationDelay: '0.25s' }}
    >
      <ScrollVelocity
        texts={rows.map((blocks, index) => <LearningBlockRow key={index} blocks={blocks} glow={isVersionE} />)}
        velocity={18}
        damping={45}
        stiffness={320}
        numCopies={8}
        velocityMapping={{ input: [0, 1000], output: [0, 2.5] }}
        className="decodebook-scroll-velocity__copy"
        parallaxClassName="decodebook-scroll-velocity__row"
        scrollerClassName="decodebook-scroll-velocity__scroller"
      />
    </div>
  );
}

// Single video demo for all "part film" features. Its accent color (frame border + top line) is
// injected by MediaFrameE from the feature's color, so every colored element in a part matches exactly.
function PartFilmDemo({ src, color = '#00f3ff', glow = false }: { src: string; color?: string; glow?: boolean }) {
  const videoRef = useRef<HTMLVideoElement>(null);
  // If autoplay is blocked (e.g. iOS Low Power Mode), the poster shows and we surface a play button
  // so the demo isn't a dead black box. Tapping the frame toggles play/pause.
  const [paused, setPaused] = useState(false);
  useEffect(() => {
    const v = videoRef.current;
    if (!v) return;
    const p = v.play();
    if (p && typeof p.catch === 'function') p.catch(() => setPaused(true));
  }, []);
  const toggle = () => {
    const v = videoRef.current;
    if (!v) return;
    if (v.paused) v.play().catch(() => {}); else v.pause();
  };
  return (
    <div className={glow ? 'relative flex h-full w-full items-center justify-center overflow-hidden bg-[#06080d]' : 'relative flex h-full w-full items-center justify-center overflow-hidden rounded-sm border bg-void-2'} style={glow ? undefined : { borderColor: `${color}33` }} onClick={toggle}>
      {!glow && <div className="absolute top-0 left-0 right-0 z-10 h-[1px]" style={{ background: `linear-gradient(to right, transparent, ${color}66, transparent)` }} />}
      <video
        ref={videoRef}
        autoPlay
        muted
        loop
        playsInline
        preload="metadata"
        poster={`${src}-poster.jpg`}
        onPlay={() => setPaused(false)}
        onPause={() => setPaused(true)}
        className={glow ? 'block h-full w-full object-cover' : 'block h-full w-full object-contain'}
      >
        <source src={glow ? `${src}c.webm` : `${src}.webm`} type="video/webm" />
        {!glow && <source src={`${src}.mp4`} type="video/mp4" />}
      </video>
      {paused && (
        <button
          type="button"
          onClick={(e) => { e.stopPropagation(); toggle(); }}
          aria-label="Play demo"
          className="absolute inset-0 z-20 flex items-center justify-center"
        >
          <span className="flex h-14 w-14 items-center justify-center rounded-full border bg-black/50 backdrop-blur-sm" style={{ borderColor: `${color}80` }}>
            <Play size={22} style={{ color }} fill="currentColor" />
          </span>
        </button>
      )}
    </div>
  );
}

function GenFilesDemo() {
  const files = [
    { kind: 'Audio', name: 'ch21_narration_FR.mp3', size: '3.2 MB', color: '#00f3ff' },
    { kind: 'Podcast', name: 'ch21_discussion_EN.mp3', size: '8.7 MB', color: '#fbbf24' },
    { kind: 'Script', name: 'ch21_podcast_transcript.txt', size: '12 KB', color: '#fbbf24' },
    { kind: 'Image', name: 'ch21_cinematic_3x.png', size: '4.1 MB', color: '#a78bfa' },
    { kind: 'Video', name: 'ch21_summary_1080p.mp4', size: '24.3 MB', color: '#ff003c' },
    { kind: 'Notebook', name: 'sparks_4_chapters.pdf', size: '88 KB', color: '#34d399' },
  ];
  return (
    <div className="h-full bg-void-2 border border-[#38bdf8]/20 rounded-sm p-4 sm:p-6 space-y-3 relative overflow-hidden flex flex-col">
      <div className="absolute top-0 left-0 right-0 h-[1px] bg-gradient-to-r from-transparent via-[#38bdf8]/40 to-transparent" />
      <div className="flex items-center justify-between font-mono">
        <p className="text-[9px] uppercase tracking-widest text-zinc-600">Generated files · Le Petit Prince</p>
        <button className="text-[9px] uppercase tracking-widest text-[#38bdf8] hover:text-white transition-colors">Download all ↓</button>
      </div>
      <div className="space-y-1.5 flex-1 min-h-0">
        {files.map((f, i) => (
          <div key={i} className="flex items-center gap-3 px-3 py-2 rounded-sm border border-zinc-800/50 hover:border-zinc-700 transition-colors group">
            <span className="text-[8px] font-mono uppercase tracking-widest px-1.5 py-0.5 rounded-sm shrink-0 w-[68px] text-center" style={{ color: f.color, backgroundColor: `${f.color}10`, borderWidth: 1, borderColor: `${f.color}30` }}>{f.kind}</span>
            <span className="text-[11px] font-mono text-zinc-300 truncate flex-1">{f.name}</span>
            <span className="text-[9px] font-mono text-zinc-600 shrink-0">{f.size}</span>
            <span className="text-zinc-600 group-hover:text-white transition-colors shrink-0">↓</span>
          </div>
        ))}
      </div>
    </div>
  );
}

const FEATURES_E: FeatureE[] = [
  {
    id: 'voice_synth',
    bullets: ['Parallel Bilingual Reading', 'Expressive Narration with Real-Time Highlighting', 'Instant Tap to Define & Pronounce'], num: '01', codename: 'VOICE_SYNTH', label: 'Read & Listen', side: 'left', color: LANDING_E_PALETTE.cyan,
    before: 'The original used to mean reading line by line with a dictionary always open.',
    beforeHighlights: ['original', 'dictionary'],
    after: 'Now the original, translation, and narration stay synced, with contextual meaning on tap.',
    afterHighlight: 'synced',
    cta: 'Open the reader',
    demo: <PartFilmDemo src="/01part_1" color={LANDING_E_PALETTE.cyan} />,
  },
  {
    id: 'net_cast',
    bullets: ['Multilingual Two-Host Podcasts', 'Customizable Voice & Style Options', 'Real-Time Synced Podcast Transcripts'], num: '02', codename: 'NET_CAST', label: 'Follow The Discussion', side: 'right', color: LANDING_E_PALETTE.amber,
    before: 'Dense chapters used to demand a desk, silence, and an hour of focus.',
    beforeHighlights: ['Dense', 'chapters'],
    after: 'Now two hosts unpack the chapter in the tone and language you choose. Listen anywhere.',
    afterHighlight: 'unpack',
    cta: 'Create a podcast',
    demo: <PartFilmDemo src="/part02" color={LANDING_E_PALETTE.amber} />,
  },
  {
    id: 'visual_core',
    bullets: ['Auto-Generated Concept Imagery', 'Customizable Art Styles', 'Flexible Aspect Ratios'], num: '03', codename: 'VISUAL_CORE', label: 'Visualize The Concept', side: 'left', color: LANDING_E_PALETTE.violet,
    before: 'Abstract scenes and ideas used to stay vague.',
    beforeHighlights: ['Abstract', 'ideas'],
    after: 'Now key concepts become reference images in the style and ratio you choose.',
    afterHighlight: 'reference images',
    cta: 'Generate visuals',
    demo: <PartFilmDemo src="/part03" color={LANDING_E_PALETTE.violet} />,
  },
  {
    id: 'cine_render',
    bullets: ['Auto-Generated Chapter Summaries', 'Customizable Animation Styles', 'Flexible Resolutions'], num: '04', codename: 'CINE_RENDER', label: 'Summarize With Scenes', side: 'right', color: LANDING_E_PALETTE.rose,
    before: 'Some chapters stay with you.',
    beforeHighlights: ['chapters'],
    after: 'Now more of them can: short summary videos give each chapter a memorable shape.',
    afterHighlight: 'memorable',
    cta: 'Make a video',
    demo: <PartFilmDemo src="/part04" color={LANDING_E_PALETTE.rose} />,
  },
  {
    id: 'mem_log',
    bullets: ['Auto-Generated Mindmaps from Notes', 'Downloadable & Shareable Mindmaps', 'Share Highlights & Comments via Sticky-Notes'], num: '05', codename: 'MEM_LOG', label: 'Share Your Thoughts', side: 'left', color: LANDING_E_PALETTE.emerald,
    before: 'Highlights used to scatter across screenshots, notes, and downloads.',
    beforeHighlights: ['Highlights', 'scatter'],
    after: 'Now share a card with your thought or a mindmap with your thinking path.',
    afterHighlight: 'thinking path',
    cta: 'Open the notebook',
    demo: <PartFilmDemo src="/part05" color={LANDING_E_PALETTE.emerald} />,
  },
  {
    id: 'gen_files', num: '06', codename: 'GEN_FILES', label: 'Keep In Order', side: 'right', color: '#38bdf8',
    before: 'You looked around for what you just save.',
    beforeHighlights: ['looked', 'save'],
    after: 'Now everything stay organized by book, filtered by type.',
    cta: 'Review files',
    demo: <GenFilesDemo />,
  },
  {
    id: 'neural_assistant',
    bullets: ['Always-On AI Reading Companion', 'Context-Aware Book Q&A', 'Voice-Enabled Clarification'], num: '07', codename: 'AI_ASSISTANT', label: 'Ask the Expert', side: 'left', color: LANDING_E_PALETTE.pink,
    before: 'Your questions used to outlive the reading session.',
    beforeHighlights: ['questions'],
    after: 'Now you ask about grammar, nuance, and context, and get answers grounded in the chapter.',
    afterHighlight: 'get answers',
    cta: 'Ask the expert',
    demo: <PartFilmDemo src="/part06" color={LANDING_E_PALETTE.pink} />,
  },
];

const LANDING_E_FEATURE_COLORS = [
  LANDING_E_PALETTE.emerald,
  LANDING_E_PALETTE.rose,
  LANDING_E_PALETTE.amber,
  LANDING_E_PALETTE.violet,
  LANDING_E_PALETTE.pink,
  '#fde047',
] as const;

const LANDING_E_FEATURES: FeatureE[] = FEATURES_E
  .filter(feature => feature.id !== 'gen_files')
  .map((feature, index) => ({
    ...feature,
    color: LANDING_E_FEATURE_COLORS[index],
    ...(feature.id === 'neural_assistant' ? { num: '06', side: 'right' as const } : {}),
  }));

const LANDING_E_SECTION_IDS = [
  'e-hero',
  ...LANDING_E_FEATURES.map(feature => `e-feature-${feature.id}`),
  'e-cta',
];

const LANDING_F_SECTION_IDS = [
  'f-hero',
  ...FEATURES_E.map(feature => `f-feature-${feature.id}`),
  'f-cta',
];

const LANDING_G_SECTION_IDS = [
  'g-hero',
  ...FEATURES_E.map(feature => `g-feature-${feature.id}`),
  'g-cta',
];

const LANDING_E_SECTION_ACCENTS = [
  LANDING_E_PALETTE.cyan,
  ...LANDING_E_FEATURES.map(feature => feature.color),
  LANDING_E_PALETTE.cyan,
];

const LANDING_F_SECTION_ACCENTS = LANDING_E_SECTION_ACCENTS;
const LANDING_G_SECTION_ACCENTS = LANDING_E_SECTION_ACCENTS;

const FEATURE_STEP_ORDER = ['before', 'after', 'demo', 'cta'] as const;
type FeatureStepE = typeof FEATURE_STEP_ORDER[number];

const FEATURE_STEP_DURATIONS_MS: Record<FeatureStepE, number> = {
  before: 3000,
  after: 3000,
  demo: 5000,
  cta: 2000,
};

const FEATURE_STEP_LABELS: Record<FeatureStepE, string> = {
  before: 'Before',
  after: 'After',
  demo: 'Demo',
  cta: 'CTA',
};

function FeatureTitleE({ feature }: { feature: FeatureE }) {
  return (
    <div className="flex items-baseline gap-3 flex-wrap justify-center sm:justify-start">
      <span className="text-[10px] sm:text-xs font-mono tracking-[0.25em] text-zinc-600">{feature.num}</span>
      <span className="text-[10px] sm:text-xs font-mono uppercase tracking-[0.25em]" style={{ color: feature.color }}>{feature.codename}</span>
      <span className="text-[10px] sm:text-xs font-mono uppercase tracking-[0.2em] text-zinc-500">· {feature.label}</span>
    </div>
  );
}

function FeatureStepNavE({
  activeStep,
  color,
  onSelect,
}: {
  activeStep: FeatureStepE;
  color: string;
  onSelect: (step: FeatureStepE) => void;
}) {
  return (
    <div className="flex flex-wrap gap-2 pt-2">
      {FEATURE_STEP_ORDER.map(step => {
        const active = activeStep === step;
        return (
          <button
            key={step}
            type="button"
            onClick={() => onSelect(step)}
            className="min-w-[4.5rem] px-2.5 py-1.5 rounded-sm border font-mono text-[9px] uppercase tracking-[0.18em] transition-colors"
            style={{
              borderColor: active ? `${color}80` : 'rgba(63, 63, 70, 0.75)',
              color: active ? color : '#52525b',
              backgroundColor: active ? `${color}12` : 'transparent',
            }}
          >
            {FEATURE_STEP_LABELS[step]}
          </button>
        );
      })}
    </div>
  );
}

function FeatureScreenE({
  feature,
  index,
  onEnterApp,
  onNext,
  glowFrames = false,
}: {
  feature: FeatureE;
  index: number;
  onEnterApp: () => void;
  onNext: () => void;
  glowFrames?: boolean;
}) {
  const sectionRef = useRef<HTMLElement | null>(null);
  const [visible, setVisible] = useState(false);

  const textOrder = feature.side === 'left' ? 'md:order-1' : 'md:order-2';
  const demoOrder = feature.side === 'left' ? 'md:order-2' : 'md:order-1';
  const beforeClass = feature.patternBreak
    ? 'text-[1.35rem] sm:text-2xl md:text-[2rem] text-zinc-300 leading-[1.25] max-w-[31rem] font-medium tracking-normal'
    : 'text-[15px] sm:text-[17px] md:text-[18px] text-zinc-500 leading-[1.7] max-w-[32rem]';
  const afterHighlightStart = feature.afterHighlight
    ? feature.after.indexOf(feature.afterHighlight)
    : -1;

  useEffect(() => {
    const element = sectionRef.current;
    if (!element) return;
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry.isIntersecting) {
          setVisible(true);
          observer.disconnect();
        }
      },
      { threshold: 0.2 }
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  return (
    <section
      ref={sectionRef}
      className="relative flex flex-col min-h-[calc(100svh-56px)] sm:min-h-[100svh] scroll-mt-[56px] sm:scroll-mt-0 snap-start snap-always overflow-hidden sm:border-t sm:border-zinc-900/50 px-4 pt-0 pb-6 sm:px-6 sm:py-20 md:px-10"
      id={`e-feature-${feature.id}`}
    >
      <div className="pointer-events-none absolute inset-0" aria-hidden="true">
        <div
          className="absolute inset-x-0 top-0 h-px"
          style={glowFrames ? { display: 'none' } : {
            background: `linear-gradient(90deg, transparent 0%, ${feature.color}80 18%, ${feature.color} 50%, ${feature.color}80 82%, transparent 100%)`,
            boxShadow: `0 0 14px ${feature.color}, 0 0 38px ${feature.color}66`,
          }}
        />
        <div
          className="absolute inset-x-0 top-0 h-[70%]"
          style={glowFrames ? { display: 'none' } : {
            background: `radial-gradient(ellipse at 50% 0%, ${feature.color}24 0%, ${feature.color}10 30%, transparent 72%)`,
          }}
        />
      </div>

      <div className={`relative z-10 mx-auto grid w-full max-w-6xl flex-1 grid-cols-1 content-center items-center gap-8 sm:gap-14 ${glowFrames ? (feature.side === 'left' ? 'md:grid-cols-[0.82fr_1.18fr] md:gap-12' : 'md:grid-cols-[1.18fr_0.82fr] md:gap-12') : 'md:grid-cols-2 md:gap-20'}`}>
        <div
          className={`text-center sm:text-left space-y-3 sm:space-y-6 ${textOrder} transition-all duration-700 ${visible ? 'opacity-100 translate-y-0' : 'opacity-0 translate-y-6'}`}
          style={{ transitionDelay: `${index * 30}ms` }}
        >
          {glowFrames && feature.bullets ? (
            <h2 className="font-tech text-[1.6rem] font-semibold uppercase tracking-wide text-neon-cyan sm:text-[2.5rem] md:text-[3.15rem]">{feature.codename}</h2>
          ) : (
            <FeatureTitleE feature={feature} />
          )}
          {glowFrames && feature.bullets ? (
            <ul className="mx-auto max-w-none space-y-3.5 text-left sm:mx-0">
              {feature.bullets.map(b => (
                <li key={b} className="flex items-start gap-3">
                  <span className="mt-[9px] h-[5px] w-[5px] shrink-0 rounded-full" style={{ background: feature.color, boxShadow: `0 0 8px ${feature.color}aa` }} />
                  <span className="whitespace-nowrap text-[0.92rem] font-normal leading-[1.5] text-white sm:text-[1rem]">{b}</span>
                </li>
              ))}
            </ul>
          ) : (<>
          <p className={beforeClass}>{feature.before}</p>
          <div className="flex items-center gap-3 max-w-md py-1">
            <div className="flex-1 h-[1px]" style={{ background: `linear-gradient(to right, transparent, ${feature.color}66, transparent)` }} />
            <ArrowRight size={11} style={{ color: feature.color }} strokeWidth={2} />
            <div className="flex-1 h-[1px]" style={{ background: `linear-gradient(to right, transparent, ${feature.color}66, transparent)` }} />
          </div>
          </>)}
          {!(glowFrames && feature.bullets) && <h2 className={`font-semibold tracking-normal text-white leading-[1.25] sm:leading-[1.16] max-w-[34rem] ${glowFrames ? 'text-[1.2rem] sm:text-2xl md:text-[1.6rem]' : 'text-[1.4rem] sm:text-3xl md:text-[2.5rem]'}`}>
            {afterHighlightStart >= 0 && feature.afterHighlight ? (
              <>
                {feature.after.slice(0, afterHighlightStart)}
                <em className="italic" style={{ color: feature.color }}>{feature.afterHighlight}</em>
                {feature.after.slice(afterHighlightStart + feature.afterHighlight.length)}
              </>
            ) : feature.after}
          </h2>}
          <button
            onClick={onEnterApp}
            className="inline-flex items-center gap-1.5 font-mono text-[10px] sm:text-xs uppercase tracking-[0.2em] opacity-70 hover:opacity-100 transition-opacity pt-2"
            style={{ color: feature.color }}
          >
            {glowFrames && feature.bullets ? `TRY ${feature.codename}` : feature.cta} <ArrowRight size={11} strokeWidth={2} />
          </button>
        </div>
        <div className={`${demoOrder} transition-all duration-700 delay-150 ${visible ? 'opacity-100 translate-y-0' : 'opacity-0 translate-y-8'}`}>
          <MediaFrameE
            color={feature.color}
            aspectRatio={PART_FILM_FEATURE_IDS.has(feature.id) ? PART_FILM_FRAME_ASPECT_RATIO : undefined}
            tilt={PART_FILM_FEATURE_IDS.has(feature.id) && !glowFrames}
            glow={glowFrames}
          >
            {feature.demo}
          </MediaFrameE>
        </div>
      </div>

      {glowFrames && <StageSpot />}
      <button
        type="button"
        onClick={onNext}
        className="relative z-20 mx-auto flex h-12 w-fit shrink-0 items-center justify-center opacity-[0.55] transition-[opacity,filter] hover:opacity-100 animate-bounce sm:absolute sm:inset-x-0 sm:bottom-7 sm:h-auto"
        style={{
          color: feature.color,
          filter: `drop-shadow(0 0 8px ${feature.color}80)`,
        }}
        aria-label="Next"
      >
        <ChevronDown size={22} strokeWidth={1.5} />
      </button>
    </section>
  );
}

function FeatureScreenF({ feature, index, onEnterApp }: { feature: FeatureE; index: number; onEnterApp: () => void }) {
  const sectionRef = useRef<HTMLElement | null>(null);
  const [visible, setVisible] = useState(false);
  const [active, setActive] = useState(false);
  const [stepIndex, setStepIndex] = useState(0);
  const activeStep = FEATURE_STEP_ORDER[stepIndex];
  const demoDurationMs = feature.demoDurationMs ?? FEATURE_STEP_DURATIONS_MS.demo;
  const activeDurationMs = activeStep === 'demo' ? demoDurationMs : FEATURE_STEP_DURATIONS_MS[activeStep];
  const isPartFilm = PART_FILM_FEATURE_IDS.has(feature.id);
  const frameAspectRatio = isPartFilm ? PART_FILM_FRAME_ASPECT_RATIO : DEFAULT_LANDING_FRAME_ASPECT_RATIO;
  const frameWidth = isPartFilm
    ? 'min(80vw, calc(80svh * 83 / 54))'
    : 'min(80vw, calc(80svh * 16 / 9))';

  useEffect(() => {
    const element = sectionRef.current;
    if (!element) return;

    const observer = new IntersectionObserver(
      ([entry]) => {
        const isActive = entry.isIntersecting && entry.intersectionRatio >= 0.2;
        if (entry.isIntersecting) setVisible(true);
        setActive(isActive);
      },
      { threshold: [0, 0.2, 0.45, 0.7] }
    );

    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (active) setStepIndex(0);
  }, [active, feature.id]);

  useEffect(() => {
    if (!active) return;
    const timer = window.setTimeout(() => {
      setStepIndex(current => (current + 1) % FEATURE_STEP_ORDER.length);
    }, activeDurationMs);

    return () => window.clearTimeout(timer);
  }, [active, activeDurationMs]);

  const selectStep = (step: FeatureStepE) => {
    setStepIndex(FEATURE_STEP_ORDER.indexOf(step));
  };

  return (
    <section
      ref={sectionRef}
      className="min-h-[100svh] scroll-mt-16 flex items-center justify-center px-4 sm:px-6 md:px-10 py-20 sm:py-24 border-t border-zinc-900/50"
      id={`f-feature-${feature.id}`}
    >
      <div className="mx-auto flex w-full flex-col items-center gap-4 sm:gap-5">
        <div
          className={`flex justify-center text-center transition-all duration-700 ${visible ? 'opacity-100 translate-y-0' : 'opacity-0 translate-y-4'}`}
          style={{
            width: 'min(80vw, calc(80svh * 16 / 9))',
            maxWidth: '1280px',
            transitionDelay: `${index * 30}ms`,
          }}
        >
          {glowFrames && feature.bullets ? (
            <h2 className="font-tech text-[1.6rem] font-semibold uppercase tracking-wide text-neon-cyan sm:text-[2.5rem] md:text-[3.15rem]">{feature.codename}</h2>
          ) : (
            <FeatureTitleE feature={feature} />
          )}
        </div>
        <div
          className={`relative overflow-hidden rounded-sm border bg-[#050507]/95 transition-all duration-700 ${visible ? 'opacity-100 translate-y-0' : 'opacity-0 translate-y-6'}`}
          style={{
            width: frameWidth,
            maxWidth: '1280px',
            maxHeight: '80svh',
            aspectRatio: frameAspectRatio,
            borderColor: `${feature.color}33`,
            boxShadow: `0 0 48px ${feature.color}14`,
            transitionDelay: `${index * 30}ms`,
          }}
        >
          <div className="pointer-events-none absolute inset-0 bg-grid opacity-10" />
          <div className="pointer-events-none absolute inset-0" style={{ background: `radial-gradient(ellipse at 50% 35%, ${feature.color}16 0%, transparent 58%)` }} />

          <div className="absolute left-4 right-4 top-3 z-20 flex justify-end sm:left-6 sm:right-6 sm:top-5">
            <span
              className="shrink-0 rounded-sm border px-2 py-1 font-mono text-[8px] uppercase tracking-[0.18em] sm:text-[9px]"
              style={{ color: feature.color, borderColor: `${feature.color}45`, backgroundColor: `${feature.color}10` }}
            >
              {FEATURE_STEP_LABELS[activeStep]}
            </span>
          </div>

          <div className="absolute inset-x-4 bottom-3 z-20 h-1 overflow-hidden rounded-full bg-black/45 sm:inset-x-6 sm:bottom-5">
            <div
              key={`${feature.id}-${activeStep}-${stepIndex}-progress`}
              className="landing-demo-progress h-full rounded-full"
              style={{
                backgroundColor: feature.color,
                animationDuration: `${activeDurationMs}ms`,
                boxShadow: `0 0 14px ${feature.color}99`,
              }}
            />
          </div>

          <div className="absolute inset-0 z-10 px-4 pb-8 pt-12 sm:px-8 sm:pb-12 sm:pt-20 md:px-10">
            {activeStep === 'before' && (
              <FallingText
                key={`${feature.id}-before-${stepIndex}`}
                text={feature.before}
                highlightWords={feature.beforeHighlights ?? []}
                highlightClass="landing-falling-highlight"
                trigger="auto"
                backgroundColor="transparent"
                wireframes={false}
                gravity={feature.patternBreak ? 0.42 : 0.5}
                fontSize={feature.patternBreak ? 'clamp(1.25rem, 3.5vw, 3.1rem)' : 'clamp(0.95rem, 2.4vw, 2.25rem)'}
                wordSpacing="4px"
                startDelayMs={1200}
                mouseConstraintStiffness={0.9}
              />
            )}

            {activeStep === 'after' && (
              <div className="flex h-full items-center justify-center text-center">
                <h2 className="max-w-[78%] font-semibold tracking-normal text-white leading-[1.16]" style={{ fontSize: 'clamp(1.05rem, 3.3vw, 3.6rem)' }}>
                  <DecryptedText
                    key={`${feature.id}-after-${stepIndex}`}
                    text={feature.after}
                    speed={22}
                    maxIterations={18}
                    sequential
                    revealDirection="center"
                    animateOn="view"
                    parentClassName="landing-decrypted-parent"
                    className="landing-decrypted-revealed"
                    encryptedClassName="landing-decrypted-encrypted"
                    characters="ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789#%&*+-_"
                  />
                </h2>
              </div>
            )}

            {activeStep === 'demo' && (
              <div className="mx-auto h-full w-full max-w-[78%]">
                <div className="relative h-full w-full">
                  {feature.demo}
                </div>
              </div>
            )}

            {activeStep === 'cta' && (
              <div className="flex h-full items-center justify-center">
                <button
                  onClick={onEnterApp}
                  className="inline-flex min-h-14 max-w-[82%] items-center justify-center gap-3 rounded-sm border bg-neon-cyan/5 px-5 py-4 transition-all hover:bg-neon-cyan/10 hover:shadow-[0_0_30px_rgba(0,243,255,0.18)] sm:px-8 sm:py-6"
                  style={{ borderColor: `${LANDING_E_PALETTE.cyan}66` }}
                >
                  <TrueFocus
                    sentence={feature.cta}
                    manualMode={false}
                    blurAmount={3}
                    borderColor={LANDING_E_PALETTE.cyan}
                    glowColor="rgba(0, 243, 255, 0.75)"
                    animationDuration={0.35}
                    pauseBetweenAnimations={0.35}
                    className="landing-true-focus landing-true-focus-stage"
                  />
                  <ArrowRight size={14} className="shrink-0 text-neon-cyan" strokeWidth={2} />
                </button>
              </div>
            )}
          </div>
        </div>

        <FeatureStepNavE activeStep={activeStep} color={feature.color} onSelect={selectStep} />
      </div>
    </section>
  );
}

function FeatureTitleG({ feature }: { feature: FeatureE }) {
  return (
    <div className="landing-g-title">
      <span className="landing-g-title__num">{feature.num}</span>
      <span className="landing-g-title__code" style={{ color: feature.color }}>{feature.codename}</span>
      <span className="landing-g-title__label">{feature.label}</span>
    </div>
  );
}

function FeatureScreenG({ feature, index, onEnterApp }: { feature: FeatureE; index: number; onEnterApp: () => void }) {
  const sectionRef = useRef<HTMLElement | null>(null);
  const [visible, setVisible] = useState(false);
  const [active, setActive] = useState(false);
  const [stepIndex, setStepIndex] = useState(0);
  const [pointer, setPointer] = useState({ x: 50, y: 50 });
  const activeStep = FEATURE_STEP_ORDER[stepIndex];
  const demoDurationMs = feature.demoDurationMs ?? FEATURE_STEP_DURATIONS_MS.demo;
  const activeDurationMs = activeStep === 'demo' ? demoDurationMs : FEATURE_STEP_DURATIONS_MS[activeStep];
  const isPartFilm = PART_FILM_FEATURE_IDS.has(feature.id);
  const frameAspectRatio = isPartFilm ? PART_FILM_FRAME_ASPECT_RATIO : DEFAULT_LANDING_FRAME_ASPECT_RATIO;
  const frameWidth = isPartFilm
    ? 'min(80vw, calc(80svh * 83 / 54))'
    : 'min(80vw, calc(80svh * 16 / 9))';

  useEffect(() => {
    const element = sectionRef.current;
    if (!element) return;

    const observer = new IntersectionObserver(
      ([entry]) => {
        const isActive = entry.isIntersecting && entry.intersectionRatio >= 0.2;
        if (entry.isIntersecting) setVisible(true);
        setActive(isActive);
      },
      { threshold: [0, 0.2, 0.45, 0.7] }
    );

    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (active) setStepIndex(0);
  }, [active, feature.id]);

  useEffect(() => {
    if (!active) return;
    const timer = window.setTimeout(() => {
      setStepIndex(current => (current + 1) % FEATURE_STEP_ORDER.length);
    }, activeDurationMs);

    return () => window.clearTimeout(timer);
  }, [active, activeDurationMs]);

  const selectStep = (step: FeatureStepE) => {
    setStepIndex(FEATURE_STEP_ORDER.indexOf(step));
  };

  const updatePointer = (event: React.PointerEvent<HTMLDivElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    setPointer({
      x: ((event.clientX - rect.left) / rect.width) * 100,
      y: ((event.clientY - rect.top) / rect.height) * 100,
    });
  };

  return (
    <section
      ref={sectionRef}
      className="landing-g-section min-h-[100svh] scroll-mt-16 flex items-center justify-center px-4 sm:px-6 md:px-10 py-20 sm:py-24 border-t border-zinc-900/50"
      id={`g-feature-${feature.id}`}
    >
      <div className="mx-auto flex w-full flex-col items-center gap-4 sm:gap-5">
        <div
          className={`landing-g-title-panel transition-all duration-700 ${visible ? 'opacity-100 translate-y-0' : 'opacity-0 translate-y-4'}`}
          style={{
            width: 'min(80vw, calc(80svh * 16 / 9))',
            maxWidth: '1280px',
            transitionDelay: `${index * 30}ms`,
          }}
        >
          <FeatureTitleG feature={feature} />
        </div>

        <div
          className={`landing-g-console relative overflow-hidden rounded-sm border transition-all duration-700 ${visible ? 'opacity-100 translate-y-0' : 'opacity-0 translate-y-6'}`}
          onPointerMove={updatePointer}
          style={{
            width: frameWidth,
            maxWidth: '1280px',
            maxHeight: '80svh',
            aspectRatio: frameAspectRatio,
            borderColor: `${feature.color}66`,
            boxShadow: `0 0 58px ${feature.color}18, inset 0 0 42px rgba(0, 243, 255, 0.04)`,
            background: `radial-gradient(circle at ${pointer.x}% ${pointer.y}%, ${feature.color}24 0%, transparent 28%), linear-gradient(135deg, rgba(2, 2, 4, 0.58) 0%, rgba(7, 9, 16, 0.44) 56%, rgba(3, 3, 5, 0.5) 100%)`,
            transitionDelay: `${index * 30}ms`,
          }}
        >
          <div className="landing-g-wire" style={{ borderColor: `${feature.color}22` }} />
          <div className="landing-g-scanlines" />
          <div className="landing-g-noise" />
          <div className="landing-g-hud-corner landing-g-hud-corner--tl" style={{ borderColor: feature.color }} />
          <div className="landing-g-hud-corner landing-g-hud-corner--tr" style={{ borderColor: feature.color }} />
          <div className="landing-g-hud-corner landing-g-hud-corner--bl" style={{ borderColor: feature.color }} />
          <div className="landing-g-hud-corner landing-g-hud-corner--br" style={{ borderColor: feature.color }} />

          <div className="landing-g-side-label landing-g-side-label--left">DECODE_PROTOCOL</div>
          <div className="landing-g-side-label landing-g-side-label--right">BOOK_READER</div>

          <div className="absolute left-4 right-4 top-3 z-30 flex items-start justify-between gap-3 sm:left-6 sm:right-6 sm:top-5">
            <span className="landing-g-metric" style={{ color: feature.color, borderColor: `${feature.color}45` }}>
              SIGNAL {String(stepIndex + 1).padStart(2, '0')} / 04
            </span>
            <span
              className="landing-g-step-badge"
              style={{ color: feature.color, borderColor: `${feature.color}55`, backgroundColor: `${feature.color}10` }}
            >
              {FEATURE_STEP_LABELS[activeStep]}
            </span>
          </div>

          <div className="landing-g-progress-track absolute inset-x-4 bottom-3 z-30 h-1 overflow-hidden rounded-full sm:inset-x-6 sm:bottom-5">
            <div
              key={`${feature.id}-g-${activeStep}-${stepIndex}-progress`}
              className="landing-demo-progress h-full rounded-full"
              style={{
                backgroundColor: feature.color,
                animationDuration: `${activeDurationMs}ms`,
                boxShadow: `0 0 16px ${feature.color}`,
              }}
            />
          </div>

          <div className="absolute inset-0 z-20 px-4 pb-8 pt-12 sm:px-8 sm:pb-12 sm:pt-20 md:px-10">
            {activeStep === 'before' && (
              <FallingText
                key={`${feature.id}-g-before-${stepIndex}`}
                className="landing-g-falling"
                text={feature.before}
                highlightWords={feature.beforeHighlights ?? []}
                highlightClass="landing-falling-highlight"
                trigger="auto"
                backgroundColor="transparent"
                wireframes={false}
                gravity={feature.patternBreak ? 0.42 : 0.5}
                fontSize={feature.patternBreak ? 'clamp(1.25rem, 3.5vw, 3.1rem)' : 'clamp(0.95rem, 2.4vw, 2.25rem)'}
                wordSpacing="4px"
                startDelayMs={1200}
                mouseConstraintStiffness={0.9}
              />
            )}

            {activeStep === 'after' && (
              <div className="flex h-full items-center justify-center text-center">
                <h2 className="landing-g-after max-w-[78%] font-semibold tracking-normal text-white leading-[1.16]" style={{ fontSize: 'clamp(1.05rem, 3.3vw, 3.6rem)' }}>
                  <DecryptedText
                    key={`${feature.id}-g-after-${stepIndex}`}
                    text={feature.after}
                    speed={22}
                    maxIterations={18}
                    sequential
                    revealDirection="center"
                    animateOn="view"
                    parentClassName="landing-decrypted-parent"
                    className="landing-decrypted-revealed"
                    encryptedClassName="landing-decrypted-encrypted"
                    characters="ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789#%&*+-_"
                  />
                </h2>
              </div>
            )}

            {activeStep === 'demo' && (
              <div className="mx-auto h-full w-full max-w-[78%] landing-g-demo-shell">
                <div className="relative h-full w-full">
                  {feature.demo}
                </div>
              </div>
            )}

            {activeStep === 'cta' && (
              <div className="flex h-full items-center justify-center">
                <button
                  onClick={onEnterApp}
                  className="landing-g-cta inline-flex min-h-14 max-w-[82%] items-center justify-center gap-3 rounded-sm border px-5 py-4 transition-all sm:px-8 sm:py-6"
                  style={{ borderColor: `${feature.color}75`, color: feature.color, boxShadow: `0 0 32px ${feature.color}1f` }}
                >
                  <TrueFocus
                    sentence={feature.cta}
                    manualMode={false}
                    blurAmount={3}
                    borderColor={feature.color}
                    glowColor={`${feature.color}bf`}
                    animationDuration={0.35}
                    pauseBetweenAnimations={0.35}
                    className="landing-true-focus landing-true-focus-stage"
                  />
                  <ArrowRight size={14} className="shrink-0" strokeWidth={2} />
                </button>
              </div>
            )}
          </div>
        </div>

        <div className="landing-g-step-nav">
          <FeatureStepNavE activeStep={activeStep} color={feature.color} onSelect={selectStep} />
        </div>
      </div>
    </section>
  );
}

function TransformationSocialProof() {
  return (
    <div className="mx-auto max-w-5xl">
      <div className="flex flex-col items-center justify-center gap-6 text-center md:flex-row md:gap-12">
        <div className="space-y-1">
          <p className="text-2xl font-semibold tracking-normal text-white sm:text-3xl">EPUB, PDF, TXT</p>
          <p className="font-mono text-[10px] uppercase tracking-[0.2em] text-zinc-500 sm:text-xs">Bring the book you already have</p>
        </div>
        <div className="hidden h-12 w-px bg-zinc-800 md:block" />
        <div className="space-y-1">
          <p className="text-2xl font-semibold tracking-normal text-white sm:text-3xl">20+ <span className="text-neon-cyan">languages</span></p>
          <p className="font-mono text-[10px] uppercase tracking-[0.2em] text-zinc-500 sm:text-xs">Read in the original, learn in yours</p>
        </div>
      </div>
    </div>
  );
}

function TransformationLanding({
  onEnterApp,
  onSignIn,
  onSignUp,
  sectionIds,
  sectionAccents,
  heroId,
  ctaId,
  features,
  renderFeature,
  heroMedia,
  heroSub,
  heroHeadline,
  heroMediaMaxWidth,
  hideVelocity = false,
  featureOverlay,
  extraSections,
  introSection,
  heroBackground,
  hideHeadline = false,
  heroSubBelowMedia = false,
  heroContentMaxWidth,
  hideSub = false,
  heroPushDown,
  afterHeroSection,
  hideCta = false,
  heroMediaPinTop,
  ctaBackground,
  footerSection,
  ctaFramed = false,
  ctaContent,
  hideCtaSection = false,
}: {
  onEnterApp: () => void;
  onSignIn: () => void;
  onSignUp: () => void;
  sectionIds: string[];
  sectionAccents: string[];
  heroId: string;
  ctaId: string;
  features: FeatureE[];
  renderFeature: (feature: FeatureE, index: number, onNext: () => void) => React.ReactNode;
  // Version-F hero overrides: swap the chip marquee for a product shot + custom sub copy.
  heroMedia?: React.ReactNode;
  heroSub?: React.ReactNode;
  heroHeadline?: React.ReactNode;
  heroMediaMaxWidth?: string;
  hideVelocity?: boolean;
  featureOverlay?: (screen: number, scrollTo: (i: number) => void) => React.ReactNode;
  extraSections?: (scrollTo: (i: number) => void) => React.ReactNode;
  introSection?: React.ReactNode;
  /** Full-bleed animated layer behind the hero (screen 0) content — e.g. <GlitterWarp/>. */
  heroBackground?: React.ReactNode;
  /** Drop the hero <h1> headline entirely (e.g. when a brand wordmark replaces it). */
  hideHeadline?: boolean;
  /** Render the sub copy BELOW the hero media (just above the CTA) instead of above it. */
  heroSubBelowMedia?: boolean;
  /** Override the hero content column max-width (default max-w-5xl) so a large hero media can grow wider. */
  heroContentMaxWidth?: string;
  /** Drop the hero sub copy entirely (no default fallback). */
  hideSub?: boolean;
  /** Extra downward offset for the hero content stack (moves media + CTA down to expose a backdrop above). */
  heroPushDown?: string;
  /** Extra full-screen section rendered between the hero and the feature screens (Version I's wheel screen). */
  afterHeroSection?: React.ReactNode;
  /** Drop the hero CTA button entirely. */
  hideCta?: boolean;
  /** Pin the hero media to an absolute top within the hero section (CSS top value) instead of the
   *  centred column flow — e.g. `calc(15.5% + <wordmark font-size>)` to touch the brand wordmark. */
  heroMediaPinTop?: string;
  /** Full-bleed animated layer behind the final CTA screen (e.g. <GlitterWarp/> to echo the hero). */
  ctaBackground?: React.ReactNode;
  /** Full footer rendered after the CTA screen; when set, the CTA's mini footer strip is dropped. */
  footerSection?: React.ReactNode;
  /** Wrap the CTA content in the hero's device frame with the pricing-card smoke inside. */
  ctaFramed?: boolean;
  /** Replace the CTA screen's default content entirely (e.g. the 3D cylinder text reveal). */
  ctaContent?: React.ReactNode;
  /** Skip the Final CTA screen entirely (Version I: footer follows the FAQ directly). */
  hideCtaSection?: boolean;
}) {
  useUnlockScroll();
  const [screen, setScreen] = useState(0);
  const totalScreens = sectionIds.length;
  const activeAccent = sectionAccents[screen] || LANDING_E_PALETTE.cyan;
  const progressPercent = totalScreens > 1 ? (screen / (totalScreens - 1)) * 100 : 0;
  const isCyber = heroId.startsWith('g-');
  const isVersionE = heroId.startsWith('e-');
  const heroSectionRef = useRef<HTMLElement | null>(null);
  const heroHeadlineRef = useRef<HTMLHeadingElement | null>(null);
  const heroCtaRef = useRef<HTMLElement | null>(null);
  const [finalTaglineTop, setFinalTaglineTop] = useState<number | null>(null);
  const [finalCreditsBottom, setFinalCreditsBottom] = useState<number | null>(null);
  // The Version-E final CTA is an absolute layout tuned to desktop viewport height (it mirrors the
  // hero). On phones those layers collide, so below `sm` we render the CTA in normal flow instead.
  const [isMobile, setIsMobile] = useState(false);
  useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return;
    const mq = window.matchMedia('(max-width: 639px)');
    const update = () => setIsMobile(mq.matches);
    update();
    mq.addEventListener('change', update);
    return () => mq.removeEventListener('change', update);
  }, []);

  useEffect(() => {
    // F's hero (heroMedia) is a different composition — mirroring its measured
    // positions warps the final CTA. Keep the E default percentages instead.
    if (!isVersionE || heroMedia) return;

    let frame = 0;
    let active = true;
    const measureHeadlineTop = () => {
      frame = 0;
      const heroSection = heroSectionRef.current;
      const heroHeadline = heroHeadlineRef.current;
      const heroCta = heroCtaRef.current;
      if (!active || !heroSection || !heroHeadline || !heroCta) return;

      const sectionTop = heroSection.getBoundingClientRect().top;
      const nextTaglineTop = heroHeadline.getBoundingClientRect().top - sectionTop;
      const nextCreditsBottom = heroCta.getBoundingClientRect().bottom - sectionTop;
      setFinalTaglineTop(current => current !== null && Math.abs(current - nextTaglineTop) < 0.25 ? current : nextTaglineTop);
      setFinalCreditsBottom(current => current !== null && Math.abs(current - nextCreditsBottom) < 0.25 ? current : nextCreditsBottom);
    };
    const scheduleMeasurement = () => {
      if (frame) window.cancelAnimationFrame(frame);
      frame = window.requestAnimationFrame(measureHeadlineTop);
    };

    scheduleMeasurement();
    const resizeObserver = new ResizeObserver(scheduleMeasurement);
    if (heroSectionRef.current) resizeObserver.observe(heroSectionRef.current);
    if (heroHeadlineRef.current) resizeObserver.observe(heroHeadlineRef.current);
    if (heroCtaRef.current) resizeObserver.observe(heroCtaRef.current);
    document.fonts?.ready.then(scheduleMeasurement);
    window.addEventListener('resize', scheduleMeasurement);
    window.addEventListener('orientationchange', scheduleMeasurement);

    return () => {
      active = false;
      if (frame) window.cancelAnimationFrame(frame);
      resizeObserver.disconnect();
      window.removeEventListener('resize', scheduleMeasurement);
      window.removeEventListener('orientationchange', scheduleMeasurement);
    };
  }, [isVersionE]);

  useEffect(() => {
    if (!isVersionE) return;
    const html = document.documentElement;
    const previousScrollSnapType = html.style.scrollSnapType;
    html.style.scrollSnapType = 'y mandatory';

    return () => {
      html.style.scrollSnapType = previousScrollSnapType;
    };
  }, [isVersionE]);

  useEffect(() => {
    let frame = 0;
    const updateActiveScreen = () => {
      frame = 0;
      // Active section = the last one whose top has scrolled above an activation line ~1/3 down
      // the viewport. Robust to sections taller OR shorter than the viewport (min-h-[100svh] allows
      // both); the old section-center-vs-viewport-center test lagged once a section grew past 100svh.
      const activationLine = window.innerHeight * 0.35;
      let nextScreen = 0;
      for (let index = 0; index < sectionIds.length; index++) {
        const element = document.getElementById(sectionIds[index]);
        if (!element) continue;
        if (element.getBoundingClientRect().top - activationLine <= 1) {
          nextScreen = index;
        } else {
          break;
        }
      }

      setScreen(current => current === nextScreen ? current : nextScreen);
    };

    const scheduleUpdate = () => {
      if (frame) return;
      frame = window.requestAnimationFrame(updateActiveScreen);
    };
    scheduleUpdate();
    window.addEventListener('scroll', scheduleUpdate, { passive: true });
    window.addEventListener('resize', scheduleUpdate);
    window.addEventListener('orientationchange', scheduleUpdate);
    return () => {
      if (frame) window.cancelAnimationFrame(frame);
      window.removeEventListener('scroll', scheduleUpdate);
      window.removeEventListener('resize', scheduleUpdate);
      window.removeEventListener('orientationchange', scheduleUpdate);
    };
  }, [sectionIds]);

  const scrollToScreen = React.useCallback((i: number, instant = false) => {
    const target = document.getElementById(sectionIds[Math.max(0, Math.min(totalScreens - 1, i))]);
    const prefersReducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    target?.scrollIntoView({ behavior: instant || prefersReducedMotion ? 'auto' : 'smooth', block: 'start' });
  }, [sectionIds, totalScreens]);

  useEffect(() => {
    if (!isVersionE) return;
    let accumulatedDelta = 0;
    let resetAccumulatorTimer = 0;
    let releaseSnapTimer = 0;
    let snapLocked = false;
    let snapLockedAt = 0;

    // Inertial wheels/trackpads keep emitting events after a flick; each one re-arms this release.
    // Without a hard deadline the lock can stay alive for the whole inertia tail and eat the user's
    // next deliberate gesture ("sometimes it won't scroll"). Cap the lock at ~950ms from the snap.
    let snapTargetY = -1;
    const releaseSnapAfterGesture = () => {
      window.clearTimeout(releaseSnapTimer);
      const remaining = Math.max(140, snapLockedAt + 950 - performance.now());
      releaseSnapTimer = window.setTimeout(() => {
        snapLocked = false;
      }, Math.min(650, remaining));
    };
    // Unlock as soon as the page ARRIVES at the snap target (plus a short inertia guard) — a fixed
    // timer makes the page feel dead for up to ~1s after each flip.
    const onSnapScroll = () => {
      if (!snapLocked || snapTargetY < 0) return;
      if (Math.abs(window.scrollY - snapTargetY) < 4) {
        snapTargetY = -1;
        window.clearTimeout(releaseSnapTimer);
        releaseSnapTimer = window.setTimeout(() => { snapLocked = false; }, 120);
      }
    };

    const nearestScreenIndex = () => {
      let nearestIndex = 0;
      let nearestDistance = Number.POSITIVE_INFINITY;

      sectionIds.forEach((id, index) => {
        const element = document.getElementById(id);
        if (!element) return;
        const snapOffset = element.offsetTop;
        const distance = Math.abs(window.scrollY - snapOffset);
        if (distance < nearestDistance) {
          nearestDistance = distance;
          nearestIndex = index;
        }
      });

      return nearestIndex;
    };

    const handleWheel = (event: WheelEvent) => {
      if (window.innerWidth < 1024) return; // mobile/tablet-portrait: natural scroll (sections exceed the viewport)
      if (event.ctrlKey || Math.abs(event.deltaX) > Math.abs(event.deltaY)) return;
      event.preventDefault();

      if (snapLocked) {
        releaseSnapAfterGesture();
        return;
      }

      accumulatedDelta += event.deltaY;
      window.clearTimeout(resetAccumulatorTimer);
      resetAccumulatorTimer = window.setTimeout(() => {
        accumulatedDelta = 0;
      }, 140);

      if (Math.abs(accumulatedDelta) < 32) return;

      const direction = accumulatedDelta > 0 ? 1 : -1;
      const currentIndex = nearestScreenIndex();
      const nextIndex = Math.max(0, Math.min(totalScreens - 1, currentIndex + direction));
      accumulatedDelta = 0;

      if (nextIndex === currentIndex) return;
      snapLocked = true; snapLockedAt = performance.now();
      snapTargetY = document.getElementById(sectionIds[Math.max(0, Math.min(totalScreens - 1, nextIndex))])?.offsetTop ?? -1;
      scrollToScreen(nextIndex);
      releaseSnapAfterGesture();
    };

    // Keyboard snapping — arrow keys / Page keys / Space move exactly one section,
    // the same distance as clicking the downward arrow button.
    const snapTo = (index: number) => {
      const nextIndex = Math.max(0, Math.min(totalScreens - 1, index));
      if (nextIndex === nearestScreenIndex()) return;
      snapLocked = true; snapLockedAt = performance.now();
      snapTargetY = document.getElementById(sectionIds[Math.max(0, Math.min(totalScreens - 1, nextIndex))])?.offsetTop ?? -1;
      scrollToScreen(nextIndex);
      releaseSnapAfterGesture();
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      if (window.innerWidth < 1024) return;
      const target = event.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)) return;
      if (event.metaKey || event.ctrlKey || event.altKey) return;

      let handled = true;
      switch (event.key) {
        case 'ArrowDown':
        case 'PageDown':
          if (!snapLocked) snapTo(nearestScreenIndex() + 1);
          break;
        case 'ArrowUp':
        case 'PageUp':
          if (!snapLocked) snapTo(nearestScreenIndex() - 1);
          break;
        case ' ':
        case 'Spacebar':
          if (!snapLocked) snapTo(nearestScreenIndex() + (event.shiftKey ? -1 : 1));
          break;
        case 'Home':
          if (!snapLocked) snapTo(0);
          break;
        case 'End':
          if (!snapLocked) snapTo(totalScreens - 1);
          break;
        default:
          handled = false;
      }
      if (handled) event.preventDefault();
    };

    // Touch: a swipe past a small threshold advances exactly one section (like Page Up/Down).
    // Native free-scroll is blocked so the page always rests on a whole section, regardless of
    // how far the finger travels.
    let touchStartY = 0;
    let touchActive = false;
    const onTouchStart = (event: TouchEvent) => {
      if (window.innerWidth < 1024) { touchActive = false; return; }
      touchActive = event.touches.length === 1;
      if (touchActive) touchStartY = event.touches[0].clientY;
    };
    const onTouchMove = (event: TouchEvent) => {
      if (!touchActive || event.touches.length !== 1) return;
      event.preventDefault();
      if (snapLocked) { releaseSnapAfterGesture(); return; }
      const delta = touchStartY - event.touches[0].clientY;
      if (Math.abs(delta) < 44) return;
      const direction = delta > 0 ? 1 : -1;
      const currentIndex = nearestScreenIndex();
      const nextIndex = Math.max(0, Math.min(totalScreens - 1, currentIndex + direction));
      touchStartY = event.touches[0].clientY;
      if (nextIndex === currentIndex) return;
      snapLocked = true; snapLockedAt = performance.now();
      snapTargetY = document.getElementById(sectionIds[Math.max(0, Math.min(totalScreens - 1, nextIndex))])?.offsetTop ?? -1;
      scrollToScreen(nextIndex);
      releaseSnapAfterGesture();
    };
    const onTouchEnd = () => { touchActive = false; };

    window.addEventListener('scroll', onSnapScroll, { passive: true });
    window.addEventListener('wheel', handleWheel, { passive: false });
    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('touchstart', onTouchStart, { passive: true });
    window.addEventListener('touchmove', onTouchMove, { passive: false });
    window.addEventListener('touchend', onTouchEnd);
    window.addEventListener('touchcancel', onTouchEnd);
    return () => {
      window.removeEventListener('scroll', onSnapScroll);
      window.removeEventListener('wheel', handleWheel);
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('touchstart', onTouchStart);
      window.removeEventListener('touchmove', onTouchMove);
      window.removeEventListener('touchend', onTouchEnd);
      window.removeEventListener('touchcancel', onTouchEnd);
      window.clearTimeout(resetAccumulatorTimer);
      window.clearTimeout(releaseSnapTimer);
    };
  }, [isVersionE, scrollToScreen, sectionIds, totalScreens]);

  return (
    <div className={`bg-void-0 text-zinc-100 min-h-screen ${isCyber ? 'landing-g-shell' : ''} ${isVersionE ? 'landing-e-shell' : ''}`}>
      {/* Nav */}
      <nav
        className={`fixed top-0 w-full z-50 bg-void-0/80 backdrop-blur-md border-b border-zinc-900/60 ${isCyber ? 'landing-g-nav' : ''} ${isVersionE ? 'landing-e-nav' : ''} ${heroMedia && screen > 0 ? 'opacity-0 hover:opacity-100 focus-within:opacity-100 transition-opacity duration-300' : ''}`}
        style={isVersionE ? {
          borderBottomColor: `${activeAccent}52`,
          boxShadow: `0 1px 0 ${activeAccent}61, 0 5px 26px ${activeAccent}26`,
        } : undefined}
      >
        <div className="max-w-6xl mx-auto flex items-center justify-between px-4 sm:px-6 md:px-10 py-3.5">
          <span className="relative block h-5 w-[132px] shrink-0 sm:w-[164px]">
            <img
              src="/decodebook-logo.png"
              alt="DecodEbook"
              /* The logo PNG has an opaque black background; on the dark nav, mix-blend
                 screen drops that black to nothing so the glowing bottom border shows
                 through instead of being punched out, while the bright glyphs stay. */
              className="absolute left-1/2 top-1/2 w-[160px] max-w-none -translate-x-1/2 -translate-y-1/2 mix-blend-screen sm:w-[200px]"
            />
          </span>
          <div className="flex items-center gap-3 sm:gap-4">
            <button onClick={onSignUp} className="min-h-0 py-2 -my-2 text-[10px] font-mono uppercase tracking-widest text-zinc-500 hover:text-white transition-colors">Sign Up</button>
            <button onClick={onSignIn} className="min-h-0 py-2 -my-2 text-[10px] font-mono uppercase tracking-widest text-zinc-500 hover:text-white transition-colors">Sign In</button>
          </div>
        </div>
      </nav>

      {heroMedia && <GridRippleLayer />}

      {/* Progress rail */}
      <div className="hidden sm:flex fixed right-5 top-1/2 -translate-y-1/2 z-40 flex-col gap-2.5">
        <div className="absolute left-1/2 top-0 bottom-0 w-px -translate-x-1/2 bg-zinc-800/70" />
        <div
          className="absolute left-1/2 top-0 w-px -translate-x-1/2 transition-all duration-300"
          style={{ height: `${progressPercent}%`, background: `linear-gradient(to bottom, ${activeAccent}, ${activeAccent}55)` }}
        />
        {(heroMedia && features.length > 0
          ? (introSection || afterHeroSection)
            ? [
                // Version F (intro · hero · wheel 2-7 · sync · pricing · faq · cta) — and Version I, whose
                // inserted wheel screen gives the identical index map (hero · wheel · carousel 2-7 · …).
                { node: 0, target: 0, active: screen === 0, empty: false },
                { node: 1, target: 1, active: screen === 1, empty: false },
                { node: 2, target: 2, active: screen >= 2 && screen <= 7, empty: false },
                { node: 3, target: 8, active: screen === 8, empty: false },
                { node: 4, target: 9, active: screen === 9, empty: false },
                { node: 5, target: 10, active: screen === 10, empty: false },
                { node: 6, target: totalScreens - 1, active: screen === totalScreens - 1, empty: false },
              ]
            : [
                // Version H (no intro): hero · wheel · sync · pricing · faq · cta
                { node: 0, target: 0, active: screen === 0, empty: false },
                { node: 1, target: 1, active: screen >= 1 && screen <= 6, empty: false },
                { node: 2, target: 7, active: screen === 7, empty: false },
                { node: 3, target: 8, active: screen === 8, empty: false },
                { node: 4, target: 9, active: screen === 9, empty: false },
                { node: 5, target: totalScreens - 1, active: screen === totalScreens - 1, empty: false },
              ]
          : Array.from({ length: totalScreens }).map((_, i) => ({ node: i, target: i, active: screen === i, empty: false }))
        ).map(({ node, target, active, empty }) => (
          <button
            key={node}
            disabled={empty}
            onClick={() => { if (!empty) scrollToScreen(target); }}
            className={`relative z-10 w-2 h-2 rounded-full border transition-all ${active ? 'scale-125' : empty ? 'bg-void-0 border-zinc-800 opacity-50' : 'bg-void-0 border-zinc-700 hover:border-zinc-500'}`}
            style={active ? { backgroundColor: activeAccent, borderColor: activeAccent, boxShadow: `0 0 10px ${activeAccent}99` } : undefined}
            aria-label={`Screen ${node + 1}`}
          />
        ))}
      </div>

      {featureOverlay?.(screen, scrollToScreen)}

      {introSection}

      {/* Screen 1 — Hero */}
      <section ref={heroSectionRef} id={heroId} className={`min-h-[100svh] flex flex-col items-center justify-center px-4 sm:px-6 relative overflow-hidden ${isCyber ? 'landing-g-hero' : ''} ${isVersionE ? 'scroll-mt-0 landing-e-hero snap-start snap-always' : ''}`}>
        {!heroMedia && <div className="absolute inset-0 bg-grid opacity-20" />}
        {heroBackground && <div className="absolute inset-0 z-0">{heroBackground}</div>}
        <div className="absolute inset-0" style={{ background: 'radial-gradient(ellipse at 50% 40%, rgba(0,243,255,0.07) 0%, transparent 60%)' }} />
        <div className={`relative z-10 mx-auto text-center ${heroMedia ? `${heroContentMaxWidth ? 'w-full' : 'max-w-5xl'} space-y-4 sm:space-y-5 mt-[calc(2vh+12px)]` : 'max-w-4xl space-y-7 sm:space-y-9'}`} style={{ ...(heroContentMaxWidth ? { maxWidth: heroContentMaxWidth } : {}), ...(heroPushDown ? { marginTop: `calc(2vh + 12px + ${heroPushDown})` } : {}) }}>
          {!isVersionE && (
            <p className="text-[10px] sm:text-xs font-mono tracking-[0.2em] text-zinc-500 animate-fade-in">One Book, Multiple Ways to Learn.</p>
          )}
          {!hideHeadline && (
          <h1 ref={heroHeadlineRef} className={`text-balance font-semibold tracking-normal leading-[1.12] sm:leading-[1.08] text-white animate-fade-in ${heroMedia ? 'text-[1.6rem] sm:text-[2.5rem] md:text-[3.15rem]' : 'text-[2rem] sm:text-5xl md:text-7xl'}`} style={{ animationDelay: '0.1s' }}>
            {heroHeadline ? heroHeadline : (
              <>
                Read the original.<br />
                <span className={`text-neon-cyan drop-shadow-[0_0_30px_rgba(0,243,255,0.4)] ${heroMedia ? 'text-[1.14em]' : ''}`}>{heroMedia ? 'Truly understand it.' : 'Understand it your way.'}</span>
              </>
            )}
          </h1>
          )}
          {!heroSubBelowMedia && !hideSub && (
          <p className={`${heroMedia ? 'max-w-[64rem]' : isVersionE ? 'max-w-[46rem]' : 'max-w-[34rem]'} mx-auto px-3 sm:px-0 text-[13px] leading-[1.85] text-zinc-500 animate-fade-in sm:text-base sm:leading-[1.75]`} style={{ animationDelay: '0.2s' }}>
            {heroSub ? heroSub : isVersionE ? (
              <>
                <span className="sm:block">Upload a file, DecodEbook turns it into a bilingual reader with playable audio,</span>{' '}
                <span className="sm:block">live podcast, visual brief, video summary and a mindmap from your notes.</span>{' '}
                <span className="sm:block">Ask your AI tutor for anything you want to learn.</span>
              </>
            ) : (
              <>DecodEbook turns EPUB, PDF, and text into a bilingual reader, pronunciation coach, live podcast, visual brief, video summary and notebook. With AI tutor, you can learn everything you want to.</>
            )}
          </p>
          )}
          {heroMedia && !heroMediaPinTop && (
            <div className="mx-auto w-full animate-fade-in !mt-[15px]" style={{ animationDelay: '0.22s', maxWidth: heroMediaMaxWidth ?? 'min(790px, calc((100svh - 430px) * 1.92))' }}>
              {heroMedia}
            </div>
          )}
          {heroSubBelowMedia && heroSub && (
            <p className="mx-auto max-w-[64rem] px-3 sm:px-0 text-[13px] leading-[1.85] text-zinc-500 animate-fade-in sm:text-base sm:leading-[1.75] !mt-5" style={{ animationDelay: '0.24s' }}>
              {heroSub}
            </p>
          )}
          {!hideVelocity && <HeroLearningBlocksVelocity isVersionE={isVersionE} />}
          {!hideCta && (
          <div className={`flex flex-col items-center justify-center gap-3 animate-fade-in sm:flex-row ${isVersionE && !heroMedia ? 'relative top-3 sm:top-4' : ''}`} style={{ animationDelay: '0.3s' }}>
            {isVersionE ? (
              <span ref={heroCtaRef as React.RefObject<HTMLSpanElement>} data-hero-cta className="inline-block">
                <SpecularButton
                  onClick={onEnterApp}
                  size="lg"
                  radius={4}
                  lineColor="#00f3ff"
                  baseColor="#0b3b42"
                  textColor="#eafeff"
                  tint="#00f3ff"
                  tintOpacity={0.1}
                  intensity={1.15}
                  className="font-mono font-bold uppercase tracking-widest"
                >
                  <TextType as="span" text="Start with your 500 free credits" loop={false} typingSpeed={45} initialDelay={350} showCursor={false} />
                </SpecularButton>
              </span>
            ) : (
              <button ref={heroCtaRef as React.RefObject<HTMLButtonElement>} onClick={onEnterApp} className="px-7 py-3 bg-neon-cyan text-black font-mono font-bold text-xs uppercase tracking-widest rounded-sm hover:bg-neon-cyan/90 transition-all hover:shadow-glow-lg flex items-center gap-2">
                Decode Your First Chapter <ArrowRight size={14} />
              </button>
            )}
          </div>
          )}
        </div>
        {/* pinned hero media — absolute within the section so its top can meet the brand wordmark */}
        {heroMedia && heroMediaPinTop && (
          <div data-hero-media className="absolute inset-x-0 z-10 mx-auto w-full px-4 sm:px-6" style={{ top: heroMediaPinTop, maxWidth: heroMediaMaxWidth ?? 'min(790px, calc((100svh - 430px) * 1.92))' }}>
            {heroMedia}
          </div>
        )}
        {heroMedia && <StageSpot />}
        <button
          onClick={() => scrollToScreen(1)}
          className="absolute bottom-8 left-0 right-0 mx-auto w-fit text-neon-cyan opacity-[0.55] transition-[opacity,filter] hover:opacity-100 animate-bounce"
          style={{ filter: 'drop-shadow(0 0 8px rgba(0, 243, 255, 0.5))' }}
          aria-label="Next"
        >
          <ChevronDown size={22} strokeWidth={1.5} />
        </button>
      </section>

      {afterHeroSection}

      {/* Feature transformation screens */}
      {features.map((f, i) => (
        <React.Fragment key={f.id}>{renderFeature(f, i, () => scrollToScreen(i + 2))}</React.Fragment>
      ))}

      {extraSections?.(scrollToScreen)}

      {/* E keeps social proof inside the final fixed-height panel so every snap interval is identical. */}
      {!isVersionE && (
        <section className="border-t border-zinc-900/50 px-4 py-12 sm:px-6 sm:py-16 md:px-10">
          <TransformationSocialProof />
        </section>
      )}

      {/* Final CTA */}
      {!hideCtaSection && (
      <section
        id={ctaId}
        className={`flex flex-col items-center justify-center px-4 pb-20 sm:px-6 sm:pb-0 relative overflow-hidden sm:border-t sm:border-zinc-900/50 ${isVersionE ? 'min-h-[calc(100svh-56px)] sm:min-h-[100svh] scroll-mt-[56px] sm:scroll-mt-0 snap-start snap-always' : 'min-h-[100svh] border-t border-zinc-900/50 scroll-mt-16'}`}
      >
        {ctaBackground && <div className="absolute inset-0 z-0">{ctaBackground}</div>}
        <div className="absolute inset-0" style={{ background: 'radial-gradient(ellipse at 50% 70%, rgba(0,243,255,0.06) 0%, transparent 60%)' }} />
        {ctaContent && <div className="absolute inset-0 z-10">{ctaContent}</div>}
        {!ctaContent && !(isVersionE && ctaFramed) && (
        <div className={isVersionE
          ? 'relative z-10 mx-auto w-full max-w-5xl space-y-8 px-4 text-center sm:absolute sm:left-1/2 sm:top-1/2 sm:-translate-x-1/2 sm:-translate-y-1/2 sm:space-y-10'
          : 'relative z-10 max-w-3xl space-y-8 text-center sm:space-y-10'}>
          <h2 className={isVersionE
            ? 'text-[clamp(1.7rem,5.2vw,3.15rem)] font-semibold tracking-normal leading-[1.08] text-white'
            : 'text-[2rem] sm:text-4xl md:text-[3.75rem] font-semibold tracking-normal leading-[1.14] text-white'}>
            {isVersionE ? (
              <>
                <span className="block whitespace-nowrap">Reopen The Book You Quit</span>
                <span className="mt-2 block sm:mt-3"><span className="text-neon-cyan">Finish</span> and <span className="text-neon-cyan">Truly Understand</span> It</span>
              </>
            ) : (
              <>Decode your first chapter<br /><span className="text-neon-cyan">for free</span>.</>
            )}
          </h2>
          {isVersionE && (
            <p className="font-mono text-xs tracking-[0.2em] text-zinc-500 sm:text-sm">One Book, Multiple Ways to Learn.</p>
          )}
          {isVersionE ? (
            <SpecularButton
              onClick={onEnterApp}
              size="lg"
              radius={4}
              lineColor="#00f3ff"
              baseColor="#0b3b42"
              textColor="#eafeff"
              tint="#00f3ff"
              tintOpacity={0.1}
              intensity={1.15}
              className="font-mono font-bold uppercase tracking-widest"
            >
              START WITH YOUR 500 FREE CREDITS
            </SpecularButton>
          ) : (
            <button onClick={onEnterApp} className="px-8 py-3.5 bg-neon-cyan text-black font-mono font-bold text-xs uppercase tracking-widest rounded-sm hover:bg-neon-cyan/90 transition-all hover:shadow-[0_0_40px_rgba(0,243,255,0.4)] inline-flex items-center gap-2">
              Decode Your First Chapter <ArrowRight size={14} />
            </button>
          )}
          {!isVersionE && (
            <p className="font-mono text-[11px] tracking-wider text-zinc-500 sm:text-xs">
              500 credits for new user registered
            </p>
          )}
        </div>
        )}
        {!footerSection && (
        <footer className="absolute bottom-4 left-0 right-0 z-10 sm:bottom-6">
          <div className="max-w-6xl mx-auto flex flex-col sm:flex-row items-center justify-between gap-2 sm:gap-4 px-4 sm:px-6 md:px-10">
            <span className="font-mono text-[10px] text-zinc-600">DecodEbook &copy; {new Date().getFullYear()}</span>
            <div className="flex items-center gap-4 sm:gap-6">
              {isVersionE ? (
                <>
                  <a href="/terms" target="_blank" rel="noopener noreferrer" className="text-[10px] font-mono text-zinc-600 hover:text-white transition-colors uppercase tracking-widest">Terms of Use</a>
                  <a href="/privacy" target="_blank" rel="noopener noreferrer" className="text-[10px] font-mono text-zinc-600 hover:text-white transition-colors uppercase tracking-widest">Privacy Policy</a>
                  <a href="mailto:support@decodebook.app" className="text-[10px] font-mono text-zinc-600 hover:text-neon-cyan transition-colors uppercase tracking-widest">Support</a>
                  <span aria-hidden className="hidden h-3 w-px bg-zinc-800 sm:block" />
                  <SocialIcons />
                </>
              ) : (
                <>
                  <button onClick={onSignIn} className="text-[10px] font-mono text-zinc-600 hover:text-white transition-colors uppercase tracking-widest">Sign In</button>
                  <button onClick={onEnterApp} className="text-[10px] font-mono text-zinc-600 hover:text-neon-cyan transition-colors uppercase tracking-widest">Open App</button>
                </>
              )}
            </div>
          </div>
        </footer>
        )}
      </section>
      )}

      {footerSection}

    </div>
  );
}

function VersionE({ onEnterApp, onSignIn, onSignUp }: { onEnterApp: () => void; onSignIn: () => void; onSignUp: () => void }) {
  return (
    <TransformationLanding
      onEnterApp={onEnterApp}
      onSignIn={onSignIn}
      onSignUp={onSignUp}
      sectionIds={LANDING_E_SECTION_IDS}
      sectionAccents={LANDING_E_SECTION_ACCENTS}
      heroId="e-hero"
      ctaId="e-cta"
      features={LANDING_E_FEATURES}
      renderFeature={(feature, index, onNext) => (
        <FeatureScreenE feature={feature} index={index} onEnterApp={onEnterApp} onNext={onNext} />
      )}
    />
  );
}

// Animated glowing edge around the hero product shot (conic sweep, rounded).
// Cinema frame (style A): no device metaphor — rounded corners, deep drop shadow,
// faint ambient glow, hairline inner edge. Lets in-video camera moves read as film.
function CinemaFrame({ children }: { children: React.ReactNode }) {
  return (
    <div className="relative rounded-xl" style={{ boxShadow: '0 30px 80px rgba(0,0,0,0.65), 0 0 70px rgba(0,243,255,0.10)' }}>
      <div className="relative overflow-hidden rounded-xl bg-[#06080d]">{children}</div>
      <div className="pointer-events-none absolute inset-0 rounded-xl" style={{ boxShadow: 'inset 0 0 0 1px rgba(255,255,255,0.07)' }} />
    </div>
  );
}

// Cyber laptop shell: dark bezel + neon inner edge + deck base; the demo video is its screen.
function LaptopFrame({ children }: { children: React.ReactNode }) {
  return (
    <div className="relative">
      <div className="relative rounded-t-xl border border-zinc-800 bg-[#0a0d13] p-[9px] pb-[11px]" style={{ boxShadow: '0 0 54px rgba(0,243,255,0.12), 0 24px 60px rgba(0,0,0,0.55)' }}>
        <div className="absolute left-1/2 top-[4px] h-[3px] w-[3px] -translate-x-1/2 rounded-full bg-zinc-700" />
        <div className="relative overflow-hidden rounded-[6px] border border-zinc-900 bg-[#06080d]">{children}</div>
        <div className="pointer-events-none absolute inset-0 rounded-t-xl" style={{ boxShadow: 'inset 0 0 0 1px rgba(0,243,255,0.22)' }} />
      </div>
      <div className="relative mx-[-4.5%] h-[15px] rounded-b-[10px] border border-t-0 border-zinc-800" style={{ background: 'linear-gradient(to bottom, #131823, #0a0d13)' }}>
        <div className="absolute left-1/2 top-0 h-[5px] w-[15%] -translate-x-1/2 rounded-b-[5px] bg-[#05070b]" />
        <div className="pointer-events-none absolute inset-x-[4%] bottom-[2px] h-[1px]" style={{ background: 'linear-gradient(to right, transparent, rgba(0,243,255,0.3), transparent)' }} />
      </div>
    </div>
  );
}

// Big overhead stage light: pours from the top edge and washes nearly the whole screen.
// Footer social icons. Each entry's `href` is null until the real handle/QR is provided — placeholders
// render dimmed and non-clickable (no fake links). When filled in: X uses the follow-intent URL
// (x.com/intent/follow?screen_name=…); IG/RED/TikTok link to the profile; 视频号 opens a QR modal
// (WeChat Channels has no public web URL).
const SOCIALS: { id: string; label: string; href: string | null; icon: React.ReactNode }[] = [
  {
    id: 'x', label: 'X', href: null,
    icon: <svg viewBox="0 0 24 24" className="h-[17px] w-[17px]" fill="currentColor" aria-hidden><path d="M18.901 1.153h3.68l-8.04 9.19L24 22.846h-7.406l-5.8-7.584-6.638 7.584H.474l8.6-9.83L0 1.154h7.594l5.243 6.932ZM17.61 20.644h2.039L6.486 3.24H4.298Z" /></svg>,
  },
  {
    id: 'instagram', label: 'Instagram', href: null,
    icon: <svg viewBox="0 0 24 24" className="h-[18px] w-[18px]" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden><rect x="2" y="2" width="20" height="20" rx="5" /><circle cx="12" cy="12" r="4" /><circle cx="17.5" cy="6.5" r="0.5" fill="currentColor" /></svg>,
  },
  {
    id: 'xiaohongshu', label: '小红书', href: null,
    // official Xiaohongshu wordmark (simple-icons, CC0) — a wide mark, rendered slightly larger
    icon: <svg viewBox="0 0 24 24" className="-my-1 h-[28px] w-[28px]" fill="currentColor" aria-hidden><path d="M22.405 9.879c.002.016.01.02.07.019h.725a.797.797 0 0 0 .78-.972.794.794 0 0 0-.884-.618.795.795 0 0 0-.692.794c0 .101-.002.666.001.777zm-11.509 4.808c-.203.001-1.353.004-1.685.003a2.528 2.528 0 0 1-.766-.126.025.025 0 0 0-.03.014L7.7 16.127a.025.025 0 0 0 .01.032c.111.06.336.124.495.124.66.01 1.32.002 1.981 0 .01 0 .02-.006.023-.015l.712-1.545a.025.025 0 0 0-.024-.036zM.477 9.91c-.071 0-.076.002-.076.01a.834.834 0 0 0-.01.08c-.027.397-.038.495-.234 3.06-.012.24-.034.389-.135.607-.026.057-.033.042.003.112.046.092.681 1.523.787 1.74.008.015.011.02.017.02.008 0 .033-.026.047-.044.147-.187.268-.391.371-.606.306-.635.44-1.325.486-1.706.014-.11.021-.22.03-.33l.204-2.616.022-.293c.003-.029 0-.033-.03-.034zm7.203 3.757a1.427 1.427 0 0 1-.135-.607c-.004-.084-.031-.39-.235-3.06a.443.443 0 0 0-.01-.082c-.004-.011-.052-.008-.076-.008h-1.48c-.03.001-.034.005-.03.034l.021.293c.076.982.153 1.964.233 2.946.05.4.186 1.085.487 1.706.103.215.223.419.37.606.015.018.037.051.048.049.02-.003.742-1.642.804-1.765.036-.07.03-.055.003-.112zm3.861-.913h-.872a.126.126 0 0 1-.116-.178l1.178-2.625a.025.025 0 0 0-.023-.035l-1.318-.003a.148.148 0 0 1-.135-.21l.876-1.954a.025.025 0 0 0-.023-.035h-1.56c-.01 0-.02.006-.024.015l-.926 2.068c-.085.169-.314.634-.399.938a.534.534 0 0 0-.02.191.46.46 0 0 0 .23.378.981.981 0 0 0 .46.119h.59c.041 0-.688 1.482-.834 1.972a.53.53 0 0 0-.023.172.465.465 0 0 0 .23.398c.15.092.342.12.475.12l1.66-.001c.01 0 .02-.006.023-.015l.575-1.28a.025.025 0 0 0-.024-.035zm-6.93-4.937H3.1a.032.032 0 0 0-.034.033c0 1.048-.01 2.795-.01 6.829 0 .288-.269.262-.28.262h-.74c-.04.001-.044.004-.04.047.001.037.465 1.064.555 1.263.01.02.03.033.051.033.157.003.767.009.938-.014.153-.02.3-.06.438-.132.3-.156.49-.419.595-.765.052-.172.075-.353.075-.533.002-2.33 0-4.66-.007-6.991a.032.032 0 0 0-.032-.032zm11.784 6.896c0-.014-.01-.021-.024-.022h-1.465c-.048-.001-.049-.002-.05-.049v-4.66c0-.072-.005-.07.07-.07h.863c.08 0 .075.004.075-.074V8.393c0-.082.006-.076-.08-.076h-3.5c-.064 0-.075-.006-.075.073v1.445c0 .083-.006.077.08.077h.854c.075 0 .07-.004.07.07v4.624c0 .095.008.084-.085.084-.37 0-1.11-.002-1.304 0-.048.001-.06.03-.06.03l-.697 1.519s-.014.025-.008.036c.006.01.013.008.058.008 1.748.003 3.495.002 5.243.002.03-.001.034-.006.035-.033v-1.539zm4.177-3.43c0 .013-.007.023-.02.024-.346.006-.692.004-1.037.004-.014-.002-.022-.01-.022-.024-.005-.434-.007-.869-.01-1.303 0-.072-.006-.071.07-.07l.733-.003c.041 0 .081.002.12.015.093.025.16.107.165.204.006.431.002 1.153.001 1.153zm2.67.244a1.953 1.953 0 0 0-.883-.222h-.18c-.04-.001-.04-.003-.042-.04V10.21c0-.132-.007-.263-.025-.394a1.823 1.823 0 0 0-.153-.53 1.533 1.533 0 0 0-.677-.71 2.167 2.167 0 0 0-1-.258c-.153-.003-.567 0-.72 0-.07 0-.068.004-.068-.065V7.76c0-.031-.01-.041-.046-.039H17.93s-.016 0-.023.007c-.006.006-.008.012-.008.023v.546c-.008.036-.057.015-.082.022h-.95c-.022.002-.028.008-.03.032v1.481c0 .09-.004.082.082.082h.913c.082 0 .072.128.072.128V11.19s.003.117-.06.117h-1.482c-.068 0-.06.082-.06.082v1.445s-.01.068.064.068h1.457c.082 0 .076-.006.076.079v3.225c0 .088-.007.081.082.081h1.43c.09 0 .082.007.082-.08v-3.27c0-.029.006-.035.033-.035l2.323-.003c.098 0 .191.02.28.061a.46.46 0 0 1 .274.407c.008.395.003.79.003 1.185 0 .259-.107.367-.33.367h-1.218c-.023.002-.029.008-.028.033.184.437.374.871.57 1.303a.045.045 0 0 0 .04.026c.17.005.34.002.51.003.15-.002.517.004.666-.01a2.03 2.03 0 0 0 .408-.075c.59-.18.975-.698.976-1.313v-1.981c0-.128-.01-.254-.034-.38 0 .078-.029-.641-.724-.998z" /></svg>,
  },
  {
    id: 'tiktok', label: 'TikTok', href: null,
    icon: <svg viewBox="0 0 24 24" className="h-[18px] w-[18px]" fill="currentColor" aria-hidden><path d="M12.525.02c1.31-.02 2.61-.01 3.91-.02.08 1.53.63 3.09 1.75 4.17 1.12 1.11 2.7 1.62 4.24 1.79v4.03c-1.44-.05-2.89-.35-4.2-.97-.57-.26-1.1-.59-1.62-.93-.01 2.92.01 5.84-.02 8.75-.08 1.4-.54 2.79-1.35 3.94-1.31 1.92-3.58 3.17-5.91 3.21-1.43.08-2.86-.31-4.08-1.03-2.02-1.19-3.44-3.37-3.65-5.71-.02-.5-.03-1-.01-1.49.18-1.9 1.12-3.72 2.58-4.96 1.66-1.44 3.98-2.13 6.15-1.72.02 1.48-.04 2.96-.04 4.44-.99-.32-2.15-.23-3.02.37-.63.41-1.11 1.04-1.36 1.75-.21.51-.15 1.07-.14 1.61.24 1.64 1.82 3.02 3.5 2.87 1.12-.01 2.19-.66 2.77-1.61.19-.33.4-.67.41-1.06.1-1.79.06-3.57.07-5.36.01-4.03-.01-8.05.02-12.07z" /></svg>,
  },
  {
    id: 'channels', label: '视频号', href: null,
    // official WeChat Channels double-wing mark (Remix Icon, Apache-2.0)
    icon: <svg viewBox="0 0 24 24" className="h-[18px] w-[18px]" fill="currentColor" aria-hidden><path d="M19.194 3.181c1.162-.47 2.155-.019 2.672 1.277C23.26 7.944 20 21.133 17.441 21.133c-.828 0-1.657-.688-2.624-1.926a23 23 0 0 1-1.357-1.974c-.374-.6-.742-1.232-1.095-1.87L12 14.69l-.018.032a44 44 0 0 1-1.442 2.511c-.467.75-.922 1.416-1.358 1.974c-.966 1.238-1.795 1.926-2.623 1.926C4 21.133.74 7.943 2.133 4.458C2.651 3.162 3.644 2.71 4.806 3.18c.842.34 1.772 1.156 2.81 2.376A32 32 0 0 1 9.548 8.11a59 59 0 0 1 2.137 3.36l.316.538.316-.538a62 62 0 0 1 1.696-2.71l.44-.65a32 32 0 0 1 1.931-2.553c1.039-1.22 1.968-2.035 2.81-2.376M4.324 4.353c-.49-.199-.743-.084-1.005.57c-.457 1.145-.265 4.028.413 7.264l.158.724.174.733c.856 3.46 2.087 6.224 2.495 6.224c.28 0 .889-.506 1.615-1.436c.405-.518.835-1.148 1.28-1.863c.362-.581.72-1.194 1.063-1.816l.415-.767.348-.671-.364-.638-.332-.566a58 58 0 0 0-2.09-3.287a31 31 0 0 0-1.852-2.45c-.916-1.077-1.716-1.778-2.318-2.021m16.356.57c-.261-.654-.514-.769-1.005-.57c-.602.243-1.402.944-2.317 2.02a31 31 0 0 0-1.852 2.45a56 56 0 0 0-1.687 2.615l-.574.962-.527.915.181.35.245.465a43 43 0 0 0 1.401 2.438a22 22 0 0 0 1.28 1.864c.727.93 1.336 1.436 1.616 1.436c.408 0 1.639-2.763 2.494-6.224l.174-.733c.805-3.523 1.063-6.758.571-7.987" /></svg>,
  },
];

function SocialIcons() {
  return (
    <span className="flex items-center gap-4">
      {SOCIALS.map(s => s.href ? (
        <a key={s.id} href={s.href} target="_blank" rel="noopener noreferrer" title={s.label} aria-label={s.label}
          className="text-zinc-600 transition-colors hover:text-neon-cyan">{s.icon}</a>
      ) : (
        <span key={s.id} title={`${s.label} — coming soon`} aria-label={s.label}
          className="cursor-default text-zinc-700">{s.icon}</span>
      ))}
    </span>
  );
}

// Version-I full footer (GenAI-template style): brand block + link columns + copyright/socials row,
// with the giant faded wordmark bleeding off the bottom. Lives as its own snap stop after the CTA.
const FOOTER_COLS: { title: string; links: { label: string; href: string; external?: boolean }[] }[] = [
  {
    title: 'Product',
    links: [
      { label: 'Features', href: '/features' },
      { label: 'Pricing', href: '/pricing' },
      { label: 'FAQs', href: '/faq' },
      { label: 'Guides', href: '/guides' },
    ],
  },
  {
    title: 'Team',
    links: [
      { label: 'About', href: '/about', external: true },
      { label: 'Contact', href: 'mailto:support@decodebook.app' },
    ],
  },
  {
    title: 'Legal',
    links: [
      { label: 'Privacy Policy', href: '/privacy', external: true },
      { label: 'Terms of Use', href: '/terms', external: true },
    ],
  },
];

// Screen 6: original 3D cylinder text reveal — lines of copy sit on a horizontal drum that turns with
// scroll (rolling in as the screen arrives, out as it leaves; at rest the middle lines face forward).
const CYL_LINES: { parts: { t: string; c?: boolean }[] }[] = [
  { parts: [{ t: 'REOPEN' }] },
  { parts: [{ t: 'THE BOOK' }] },
  { parts: [{ t: 'YOU QUIT' }] },
  { parts: [{ t: 'FINISH', c: true }, { t: ' AND' }] },
  { parts: [{ t: 'TRULY', c: true }] },
  { parts: [{ t: 'UNDERSTAND IT.', c: true }] },
];
const CYL_STEP = 24;   // deg between lines on the drum
const CYL_R = 175;     // drum radius (px)

function CylinderTextReveal() {
  const wrapRef = useRef<HTMLDivElement>(null);
  const lineRefs = useRef<(HTMLDivElement | null)[]>([]);
  useEffect(() => {
    const wrap = wrapRef.current;
    if (!wrap) return;
    let raf = 0;
    const update = () => {
      raf = 0;
      const r = wrap.getBoundingClientRect();
      const vh = window.innerHeight;
      // t: 0 = screen entering from below, 0.5 = snapped/at rest, 1 = leaving above
      const t = Math.max(0, Math.min(1, 1 - (r.top + vh) / (2 * vh)));
      const rot = (0.5 - t) * 220; // drum roll across the travel
      CYL_LINES.forEach((_, i) => {
        const el = lineRefs.current[i];
        if (!el) return;
        const ang = (i - (CYL_LINES.length - 1) / 2) * CYL_STEP * -1 + rot;
        const rad = (ang * Math.PI) / 180;
        const cos = Math.cos(rad);
        el.style.transform = `translateY(-50%) rotateX(${ang}deg) translateZ(${CYL_R}px)`;
        el.style.opacity = String(Math.max(0, cos) ** 1.6);
        el.style.visibility = Math.abs(ang) > 88 ? 'hidden' : 'visible';
      });
      };
    const schedule = () => { if (!raf) raf = requestAnimationFrame(update); };
    schedule();
    window.addEventListener('scroll', schedule, { passive: true });
    window.addEventListener('resize', schedule);
    return () => { if (raf) cancelAnimationFrame(raf); window.removeEventListener('scroll', schedule); window.removeEventListener('resize', schedule); };
  }, []);
  return (
    <div ref={wrapRef} className="flex h-full w-full items-center justify-center [perspective:1100px]">
      <div className="relative h-full w-full [transform-style:preserve-3d]">
        {CYL_LINES.map((line, i) => (
          <div
            key={i}
            ref={el => { lineRefs.current[i] = el; }}
            className="absolute inset-x-0 top-1/2 text-center text-[2rem] font-semibold italic leading-none tracking-normal text-white will-change-transform sm:text-[2.9rem] md:text-[3.6rem]"
            style={{ backfaceVisibility: 'hidden' }}
          >
            {line.parts.map((p, j) => (
              <span key={j} className={p.c ? 'text-neon-cyan drop-shadow-[0_0_30px_rgba(0,243,255,0.4)]' : undefined}>{p.t}</span>
            ))}
          </div>
        ))}
      </div>
    </div>
  );
}

function LandingFooterI({ onEnterApp }: { onEnterApp: () => void }) {
  return (
    <section id="i-footer" className="relative flex min-h-[100svh] snap-start snap-always flex-col overflow-hidden">
      {/* particle warp background, echoing the hero */}
      <div className="absolute inset-0 z-0"><GlitterWarp /></div>
      {/* title + CTA — main-title size, one line, at screen 2's title position (left edge + title line) */}
      <div className="relative z-10 mx-auto w-full max-w-5xl px-6 pt-[15.5svh] text-center sm:px-10 lg:px-0">
        <h2 className="text-[1.6rem] font-semibold italic leading-[1.12] text-white sm:text-[2.5rem] sm:leading-[1.08] md:text-[3.15rem]">
          <span className="block">One Book</span>
          <span className="block"><span className="text-neon-cyan">Multiple Ways</span> To Learn</span>
        </h2>
        <div className="mt-12 flex justify-center">
          <SpecularButton
            onClick={onEnterApp}
            size="lg"
            radius={4}
            lineColor="#00f3ff"
            baseColor="#0b3b42"
            textColor="#eafeff"
            tint="#00f3ff"
            tintOpacity={0.1}
            intensity={1.15}
            className="font-mono !text-sm font-bold uppercase tracking-widest"
          >
            START WITH YOUR 500 FREE CREDITS
          </SpecularButton>
        </div>
      </div>
      <div className="relative z-10 mx-auto w-full max-w-5xl px-6 pt-[12svh] sm:px-10 lg:px-0">
        <div className="grid gap-8 sm:grid-cols-2 md:flex md:justify-between md:gap-0">
          {/* brand block — official logo lockup; ink-top aligned with the column headers, icons
              bottom-aligned with the Q&A row (mt-auto in the stretched flex row) */}
          <div className="flex flex-col">
            <img src="/decodebook-logo.png" alt="DecodEbook" className="-ml-[13px] -mt-[9px] h-9 w-auto self-start mix-blend-screen" />
            <p className="mt-3 max-w-[17rem] text-[0.9rem] leading-relaxed text-zinc-500">
              Decode any book into an immersive, multimodal AI reading experience.
            </p>
            <div className="mt-5 md:mt-auto"><SocialIcons /></div>
          </div>
          {FOOTER_COLS.map(col => (
            <div key={col.title}>
              <h3 className="text-[0.9rem] font-semibold text-white">{col.title}</h3>
              <ul className="mt-3 space-y-2">
                {col.links.map(l => (
                  <li key={l.label}>
                    <a
                      href={l.href}
                      {...(l.external ? { target: '_blank', rel: 'noopener noreferrer' } : {})}
                      className="text-[0.9rem] text-zinc-500 transition-colors hover:text-white"
                    >
                      {l.label}
                    </a>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      </div>
      {/* spacer pushes the © line to the bottom zone */}
      <div className="flex-1" />
      {/* © line — exactly 25px above the giant wordmark below (flow + mt gap, no magic offsets) */}
      <div className="relative z-10 mx-auto w-full max-w-5xl px-6 sm:px-10 lg:px-0">
        <span className="text-[0.85rem] text-zinc-500">© {new Date().getFullYear()} DecodEbook. All rights reserved.</span>
      </div>
      {/* giant translucent wordmark — in flow, glyph bottoms resting on the screen's bottom edge */}
      <div aria-hidden className="pointer-events-none relative z-0 flex translate-y-[32%] justify-center self-stretch select-none" style={{ marginTop: 'calc(15px - 0.32 * (min(1024px, 100vw - 2rem) / 5.1))' }}>
        <span className="whitespace-nowrap font-tech font-bold leading-none tracking-[-0.02em]" style={{ fontSize: 'calc(min(1024px, 100vw - 2rem) / 5.1)' }}>
          <span className="bg-clip-text text-transparent" style={{ backgroundImage: 'linear-gradient(to bottom, rgba(255,255,255,0.18), rgba(255,255,255,0.03))' }}>Decod</span>
          <span className="bg-clip-text text-transparent" style={{ backgroundImage: 'linear-gradient(to bottom, rgba(0,243,255,0.18), rgba(0,243,255,0.03))' }}>Ebook</span>
        </span>
      </div>
    </section>
  );
}

function StageSpot() {
  return (
    <div aria-hidden="true" className="pointer-events-none absolute inset-0 z-0">
      {/* wide soft flood */}
      <div className="absolute inset-0" style={{ background: 'radial-gradient(95% 105% at 50% -12%, rgba(205,240,255,0.13) 0%, rgba(0,243,255,0.055) 42%, transparent 74%)' }} />
      {/* brighter core cone from the top edge */}
      <div className="absolute inset-0" style={{ background: 'conic-gradient(from 180deg at 50% -6%, transparent 40%, rgba(220,245,255,0.07) 47%, rgba(230,250,255,0.1) 50%, rgba(220,245,255,0.07) 53%, transparent 60%)' }} />
    </div>
  );
}

// Pricing-section background: a dark neon-blue "stage" with a glow rising from the bottom-centre and slow
// drifting smoke plumes (React-Bits GenAI pricing vibe, recoloured to the app's neon-cyan). Scoped to the
// pricing screen only — other sections keep StageSpot.
function PricingSmoke() {
  return (
    <div aria-hidden="true" className="pointer-events-none absolute inset-0 z-0 overflow-hidden">
      {/* template: foreground DOT-GRID texture (radial dots @ 20px) — even, "有深有浅" */}
      <div className="absolute inset-0 opacity-[0.18]" style={{ backgroundImage: 'radial-gradient(circle, rgba(190,235,255,0.9) 1px, transparent 1.6px)', backgroundSize: '20px 20px' }} />
      {/* template: accent glow rising from the bottom-centre (circle at 50% 125%) */}
      <div className="absolute inset-0" style={{ background: 'radial-gradient(circle at 50% 125%, rgba(0,243,255,0.22) 0%, transparent 72%)' }} />
      {/* fade the texture out at top + bottom edges so it reads as even depth */}
      <div className="absolute inset-0" style={{ background: 'linear-gradient(to bottom, #020204 0%, transparent 16%, transparent 70%, rgba(2,2,4,0.9) 100%)' }} />
    </div>
  );
}

function GridRippleLayer() {
  const ref = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    let raf = 0;
    const onMove = (e: MouseEvent) => {
      if (raf) return;
      raf = requestAnimationFrame(() => {
        raf = 0;
        el.style.setProperty('--mx', `${e.clientX}px`);
        el.style.setProperty('--my', `${e.clientY}px`);
        el.style.setProperty('--ox', `${((e.clientX / window.innerWidth) - 0.5) * 7}px`);
        el.style.setProperty('--oy', `${((e.clientY / window.innerHeight) - 0.5) * 7}px`);
      });
    };
    window.addEventListener('mousemove', onMove);
    return () => { window.removeEventListener('mousemove', onMove); if (raf) cancelAnimationFrame(raf); };
  }, []);
  const GRID = 'linear-gradient(to right, rgba(0,243,255,0.055) 1px, transparent 1px), linear-gradient(to bottom, rgba(0,243,255,0.055) 1px, transparent 1px)';
  return (
    <div ref={ref} aria-hidden="true" className="pointer-events-none fixed inset-0 z-0">
      {/* base grid — the ONLY ambient grid on F; shifts WITH the cursor offset so the
          bright cursor copy below stays perfectly aligned (offset mismatch read as two
          misaligned grids) */}
      <div className="absolute inset-0" style={{ backgroundImage: GRID, backgroundSize: '40px 40px', backgroundPosition: 'var(--ox, 0px) var(--oy, 0px)' }} />
      {/* cursor-following brighter copy, offset a few px → subtle ripple */}
      <div
        className="absolute inset-0"
        style={{
          backgroundImage: 'linear-gradient(to right, rgba(0,243,255,0.14) 1px, transparent 1px), linear-gradient(to bottom, rgba(0,243,255,0.14) 1px, transparent 1px)',
          backgroundSize: '40px 40px',
          backgroundPosition: 'var(--ox, 0px) var(--oy, 0px)',
          WebkitMaskImage: 'radial-gradient(260px circle at var(--mx, -600px) var(--my, -600px), black 0%, rgba(0,0,0,0.5) 45%, transparent 72%)',
          maskImage: 'radial-gradient(260px circle at var(--mx, -600px) var(--my, -600px), black 0%, rgba(0,0,0,0.5) 45%, transparent 72%)',
        }}
      />
    </div>
  );
}

function HeroGlowFrame({ children, color = '#00f3ff' }: { children: React.ReactNode; color?: string }) {
  return (
    <div className="relative rounded-xl p-[1.5px]" style={{ boxShadow: `0 0 54px ${color}24, 0 22px 54px rgba(0,0,0,0.5)` }}>
      <style>{'@keyframes lpf-sweep { to { transform: rotate(360deg); } }'}</style>
      <div className="absolute inset-0 overflow-hidden rounded-xl">
        <div className="absolute inset-[-150%]" style={{ animation: 'lpf-sweep 8s linear infinite', background: `conic-gradient(from 0deg, ${color}40 0%, transparent 28%, transparent 62%, ${color} 82%, ${color}40 100%)` }} />
      </div>
      <div className="relative overflow-hidden rounded-[11px] border border-zinc-800/60">{children}</div>
    </div>
  );
}

// Hero product-shot carousel: swipe/drag or arrows; the centered slide cycles in
// fixed order (audio → podcast → image → video → mindmap → AI tutor). Center slide
// wears the animated glow frame; neighbours peek at the sides, dimmed and scaled.
const HERO_SLIDES = [
  { id: 'audio', src: '/hero-audio.webp', label: 'SYNCED AUDIO' },
  { id: 'podcast', src: '/hero-podcast.webp', label: 'PODCAST&SCRIPT' },
  { id: 'image', src: '/hero-image.webp', label: 'VISUALIZED CONCEPT' },
  { id: 'video', src: '/hero-video.webp', label: 'VIDEO SUMMARY' },
  { id: 'mindmap', src: '/hero-mindmap.webp', label: 'NOTES&MINDMAP' },
  { id: 'AItutor', src: '/hero-AItutor.webp', label: 'AI TUTOR' },
];

function HeroCarousel({ hideDots = false, onSlide }: { hideDots?: boolean; onSlide?: (id: string) => void } = {}) {
  const n = HERO_SLIDES.length;
  const [idx, setIdx] = useState(0);
  const go = React.useCallback((d: number) => setIdx(i => (i + d + n) % n), [n]);
  const dragX = useRef<number | null>(null);
  // Auto-advance every 5s; any change (manual or auto) restarts the clock.
  useEffect(() => {
    const t = setInterval(() => go(1), 5000);
    return () => clearInterval(t);
  }, [idx, go]);
  // Report the active slide so a parent can show per-module copy around the card.
  useEffect(() => { onSlide?.(HERO_SLIDES[idx].id); }, [idx, onSlide]);

  return (
    <div className="relative">
      <div
        className="relative mx-auto w-full touch-pan-y"
        style={{ aspectRatio: '2940 / 1530' }}
        onPointerDown={e => { dragX.current = e.clientX; }}
        onPointerUp={e => {
          if (dragX.current === null) return;
          const dx = e.clientX - dragX.current;
          dragX.current = null;
          if (Math.abs(dx) > 40) go(dx < 0 ? 1 : -1);
        }}
        onPointerCancel={() => { dragX.current = null; }}
      >
        {HERO_SLIDES.map((slide, i) => {
          // signed circular distance from the active slide: … -2 -1 0 1 2 …
          const rel = ((i - idx + n + Math.floor(n / 2)) % n) - Math.floor(n / 2);
          const visible = Math.abs(rel) <= 1;
          const style: React.CSSProperties = {
            transform: `translate(-50%, -50%) translateX(${rel * 46}%) scale(${rel === 0 ? 1 : 0.78})`,
            opacity: visible ? (rel === 0 ? 1 : 0.35) : 0,
            zIndex: rel === 0 ? 20 : 10,
            pointerEvents: visible ? 'auto' : 'none',
            transition: 'transform 0.5s cubic-bezier(0.22,1,0.36,1), opacity 0.5s ease',
            width: '90%',
          };
          return (
            <div
              key={slide.id}
              className="absolute left-1/2 top-1/2 cursor-pointer"
              style={style}
              onClick={() => { if (rel !== 0) go(rel > 0 ? 1 : -1); }}
            >
              {rel === 0 ? (
                <HeroGlowFrame>
                  <img src={slide.src} alt={slide.label} className="block w-full select-none" draggable={false} />
                </HeroGlowFrame>
              ) : (
                <div className="overflow-hidden rounded-xl border border-zinc-800/70">
                  <img src={slide.src} alt={slide.label} className="block w-full select-none" draggable={false} />
                </div>
              )}
            </div>
          );
        })}
      </div>

      {/* arrows */}
      <button type="button" onClick={() => go(-1)} aria-label="Previous"
        className="absolute left-0 top-1/2 z-30 -translate-y-1/2 rounded-full border border-zinc-700/80 bg-black/60 p-1.5 text-zinc-400 backdrop-blur-sm transition-colors hover:border-neon-cyan/60 hover:text-neon-cyan">
        <ChevronLeft size={16} />
      </button>
      <button type="button" onClick={() => go(1)} aria-label="Next"
        className="absolute right-0 top-1/2 z-30 -translate-y-1/2 rounded-full border border-zinc-700/80 bg-black/60 p-1.5 text-zinc-400 backdrop-blur-sm transition-colors hover:border-neon-cyan/60 hover:text-neon-cyan">
        <ChevronRight size={16} />
      </button>

      {/* dots */}
      {!hideDots && (
      <div className="mt-[20px] flex items-center justify-center gap-3">
        <span className="flex items-center gap-1.5">
          {HERO_SLIDES.map((s, i) => (
            <button key={s.id} onClick={() => setIdx(i)} aria-label={s.label}
              className="h-[3px] rounded-full transition-all duration-300"
              style={{ width: i === idx ? 20 : 8, background: i === idx ? '#00f3ff' : '#27272a' }} />
          ))}
        </span>
      </div>
      )}
    </div>
  );
}

// F screens 2-7 as ONE template sheet (plan A): fixed layer over six empty snap
// shells. Left: headline + numbered list (active entry expands its bullets).
// Right: vertical wheel — one snap step = one card flip; roomy card spacing.
const WHEEL_SRC: Record<string, string> = {
  voice_synth: '/01part_1c.webm', net_cast: '/part02c.webm', visual_core: '/part03c.webm',
  cine_render: '/part04c.webm', mem_log: '/part05c.webm', neural_assistant: '/part06c.webm',
};

// Still per module for the image wheel (Version I screen 2) — the hero-carousel screenshots.
const WHEEL_IMG: Record<string, string> = {
  voice_synth: '/hero-audio.webp', net_cast: '/hero-podcast.webp', visual_core: '/hero-image.webp',
  cine_render: '/hero-video.webp', mem_log: '/hero-mindmap.webp', neural_assistant: '/hero-AItutor.webp',
};

// Preview frame per module: a FULL-UI, unzoomed moment with the richest content
// (hand-picked per film; inactive cards rest on this frame).
const WHEEL_PREVIEW_T: Record<string, number> = {
  voice_synth: 8.0, net_cast: 12.0, visual_core: 10.5,
  cine_render: 10.0, mem_log: 15.5, neural_assistant: 5.5,
};

function WheelCardVideo({ src, active, previewT = 0, onEnded }: { src: string; active: boolean; previewT?: number; onEnded?: () => void }) {
  const ref = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    const v = ref.current;
    if (!v) return;
    if (active) { v.currentTime = 0; v.play().catch(() => {}); }
    else {
      v.pause();
      const seek = () => { try { v.currentTime = previewT; } catch {} };
      if (v.readyState >= 1) seek();
      else v.addEventListener('loadedmetadata', seek, { once: true });
    }
  }, [active, previewT]);
  return <video ref={ref} src={src} muted playsInline preload="metadata" onEnded={active ? onEnded : undefined} className="block h-full w-full object-cover" />;
}

function FeatureWheelF({ features, index, visible, onSelect, onNext, onTry, images }: {
  features: FeatureE[];
  index: number;
  visible: boolean;
  onSelect: (i: number, instant?: boolean) => void;
  onNext: () => void;
  onTry: () => void;
  /** When set, the wheel cards render these stills instead of the WHEEL_SRC videos (Version I screen 2). */
  images?: Record<string, string>;
}) {
  const pick = (i: number) => onSelect(i, Math.abs(i - index) > 1);
  const imgMode = !!images;
  // Video card width matches the hero's CENTRE (active) image card: the hero media is
  // min(656px, (100svh-430px)*1.92) and the front slide is 90% of that, so the card
  // uses the same expression ×0.9 (cap 590px = 0.9×656, the measured centre slide).
  // Height keeps the 1152:650 video ratio; the group centres the card at 50vh.
  // Image mode (Version I screen 2): card ×1.05 — the right/top anchors are fixed, so the size
  // delta expands/shrinks toward the bottom-left.
  const CARD_W = imgMode ? 'min(619.5px, (100svh - 430px) * 1.8144)' : 'min(590px, (100svh - 430px) * 1.728)';
  const CARD_H = `calc(${CARD_W} * 650 / 1152)`;
  // Headline width = right edge of the LONGEST bullet (measured live), so the
  // justified headline's edges line up with the bullet block.
  const colRef = useRef<HTMLDivElement | null>(null);
  const blockRef = useRef<HTMLDivElement | null>(null);
  const [headW, setHeadW] = useState<number | null>(null);
  // Pin the headline's first line to the hero title's page height: measure the hero
  // h1's offset within its own full-screen section and anchor this group's TOP there
  // (both sections are 100svh, so equal in-section offset = equal page height). The
  // text group therefore sits lower and stays put as the list grows.
  const [headTop, setHeadTop] = useState<number | null>(null);
  useEffect(() => {
    const el = colRef.current;
    if (!el) return;
    const measure = () => {
      const left = el.getBoundingClientRect().left;
      let max = 0;
      el.querySelectorAll('[data-fw-bullet]').forEach(n => {
        max = Math.max(max, n.getBoundingClientRect().right - left);
      });
      if (max > 0) setHeadW(Math.ceil(max));
      const heroSection = document.getElementById('e-hero');
      // Hero title anchor: the <h1>, or the brand wordmark when the headline is hidden (Version I).
      const heroAnchor = heroSection?.querySelector('h1') || heroSection?.querySelector('[data-brand-word]');
      if (heroSection && heroAnchor) {
        setHeadTop(window.innerWidth >= 1024 ? Math.round(heroAnchor.getBoundingClientRect().top - heroSection.getBoundingClientRect().top) : null);
      }
    };
    measure();
    const t = setInterval(measure, 600); // active entry expands/collapses → block height breathes
    window.addEventListener('resize', measure);
    return () => { clearInterval(t); window.removeEventListener('resize', measure); };
  }, [features]);

  return (
    <div className={`fixed inset-0 z-30 ${imgMode ? '' : 'transition-[opacity,visibility] duration-500'} ${visible ? 'opacity-100' : 'pointer-events-none opacity-0 invisible'}`}>
      <StageSpot />
      <div className="pointer-events-none absolute inset-0" style={{ background: 'radial-gradient(ellipse at 50% 40%, rgba(0,243,255,0.07) 0%, transparent 60%)' }} />
      <div className="relative mx-auto flex h-full w-full max-w-[1200px] items-center justify-center px-6 sm:px-10 lg:block">
        <div
          className="flex flex-col items-center gap-10 lg:absolute lg:inset-x-0 lg:mx-auto lg:block lg:w-full lg:max-w-5xl"
          style={headTop != null ? { top: `${headTop}px` } : { bottom: `calc(50% - ${CARD_W} * 650 / 1152 / 2)` }}
        >
        {/* left: headline + numbered module list — above the wheel so the title can overlap the top preview */}
        <div ref={colRef} className="relative z-10 shrink-0 lg:z-20">
          <div ref={blockRef}>
          <h2 className="mb-7 text-[1.6rem] font-semibold italic leading-[1.12] text-white sm:text-[2.5rem] sm:leading-[1.08] md:text-[3.15rem]">
            <span className="block whitespace-nowrap">The All-In-One <span className="text-neon-cyan">Multimodal</span></span>
            <span className="block whitespace-nowrap">AI Reading Experience</span>
          </h2>
          <ol
            className={`space-y-3.5 ${imgMode ? 'lg:absolute lg:left-0 lg:top-[var(--list-top)] lg:-translate-y-1/2' : ''}`}
            style={imgMode ? { ['--list-top' as any]: `calc(150px + (${CARD_W}) * 650 / 1152 / 2)` } : undefined}
          >
            {features.map((f, i) => (
              <li key={f.id} className="cursor-pointer" onClick={() => pick(i)}>
                <div className="flex items-center gap-3">
                  <span className={`font-semibold transition-colors ${imgMode ? 'text-[0.95rem] sm:text-[1.02rem]' : 'text-[0.92rem] sm:text-[0.96rem]'} ${i === index ? 'text-neon-cyan' : 'text-zinc-700'}`}>{i + 1}</span>
                  <span className={`font-semibold transition-colors ${imgMode ? 'text-[0.95rem] sm:text-[1.02rem]' : 'text-[0.92rem] sm:text-[0.96rem]'} ${i === index ? 'text-neon-cyan' : 'text-zinc-600'}`}>{f.codename}</span>
                </div>
                <div className={`grid transition-[grid-template-rows,opacity] duration-500 ${i === index ? 'grid-rows-[1fr] opacity-100' : 'grid-rows-[0fr] opacity-0'}`}>
                  <div className="overflow-hidden pl-7">
                    <ul className="space-y-1.5 pt-2">
                      {(f.bullets || []).map(b => (
                        <li key={b} className="flex items-start gap-2.5">
                          <span className="mt-[8px] h-[4px] w-[4px] shrink-0 rounded-full bg-neon-cyan shadow-[0_0_6px_rgba(0,243,255,0.7)]" />
                          <span data-fw-bullet className={`whitespace-nowrap font-normal leading-[1.55] text-white ${imgMode ? 'text-[0.85rem] sm:text-[0.9rem]' : 'text-[0.78rem] sm:text-[0.85rem]'}`}>{b}</span>
                        </li>
                      ))}
                    </ul>
                  </div>
                </div>
              </li>
            ))}
          </ol>
          </div>
        </div>

        {/* right: vertical wheel — anchored to the max-w-5xl right edge (= Pro card right), shifted DOWN so
            the ACTIVE card sits clear below the title and only the upper PREVIEW card tucks behind it. */}
        <div className="relative shrink-0 lg:absolute lg:right-0 lg:top-[150px] lg:z-10" style={{ height: CARD_H, width: CARD_W, maxWidth: '58vw' }}>
          <div className="absolute inset-0" style={{ perspective: '1350px' }}>
          {features.map((f, i) => {
            const rel = i - index; // linear: no wrap previews at the ends
            const shown = Math.abs(rel) <= 1;
            return (
              <div key={f.id} className="absolute left-1/2 top-1/2 w-full"
                style={{
                  aspectRatio: '1152 / 650',
                  transform: `translate(-50%, -50%) translateY(${rel * 94}%) translateZ(${-Math.abs(rel) * 250}px) rotateX(${rel * -50}deg)`,
                  opacity: shown ? (rel === 0 ? 1 : 0.45) : 0,
                  filter: rel === 0 ? 'none' : 'saturate(0.55) brightness(0.6)',
                  transition: 'transform 0.75s cubic-bezier(0.22,1,0.36,1), opacity 0.75s ease, filter 0.75s ease',
                  pointerEvents: shown && rel !== 0 ? 'auto' : 'none',
                  cursor: rel !== 0 ? 'pointer' : 'default',
                  zIndex: 10 - Math.abs(rel),
                }}
                onClick={() => { if (rel !== 0) pick(i); }}
              >
                {images ? (
                  // image mode: pricing-card chrome — dark panel, white hairline border, soft drop
                  // shadow, top cyan hairline (no rotating sweep); radius kept at the wheel's original
                  <div className="relative h-full w-full overflow-hidden rounded-xl border border-white/10 bg-[#0a0e17] shadow-[0_24px_60px_-24px_rgba(0,0,0,0.7)]">
                    <span aria-hidden className="pointer-events-none absolute inset-x-8 top-0 z-20 h-px bg-gradient-to-r from-transparent via-neon-cyan/70 to-transparent" />
                    <img src={images[f.id]} alt={f.codename} className="block h-full w-full object-cover" loading="lazy" />
                  </div>
                ) : (
                <div className="relative h-full w-full rounded-xl p-[1.5px]" style={{ boxShadow: rel === 0 ? '0 28px 74px rgba(0,0,0,0.6), 0 0 54px rgba(0,243,255,0.14)' : '0 18px 50px rgba(0,0,0,0.55), inset 0 0 0 1px rgba(130,165,185,0.5)' }}>
                  <div className="absolute inset-0 overflow-hidden rounded-xl">
                    <div className="absolute inset-[-150%]" style={{ animation: 'lpf-sweep 8s linear infinite', background: 'conic-gradient(from 0deg, rgba(0,243,255,0.25) 0%, transparent 28%, transparent 62%, #00f3ff 82%, rgba(0,243,255,0.25) 100%)' }} />
                  </div>
                  <div className="relative h-full w-full overflow-hidden rounded-[11px] border border-zinc-800/60 bg-[#06080d]">
                    <WheelCardVideo src={WHEEL_SRC[f.id]} previewT={WHEEL_PREVIEW_T[f.id] || 0} active={visible && i === index} onEnded={() => pick((index + 1) % features.length)} />
                  </div>
                </div>
                )}
              </div>
            );
          })}
          </div>
        </div>
        </div>
      </div>

      <button type="button" onClick={onNext} aria-label="Next"
        className="absolute bottom-7 left-1/2 z-10 -translate-x-1/2 animate-bounce text-neon-cyan opacity-60 transition-opacity hover:opacity-100"
        style={{ filter: 'drop-shadow(0 0 8px rgba(0,243,255,0.5))' }}>
        <ChevronDown size={22} strokeWidth={1.5} />
      </button>
    </div>
  );
}

// F extra pages (rail nodes 3-5): secondary features / pricing / FAQ.
const F_SECONDARY = [
  { icon: BookOpen, title: 'True to the Original', body: 'Chapters, figures, footnotes, indexes, even two-column layouts — reproduced faithfully, not flattened to text.' },
  { icon: Sparkles, title: 'Every Mode, Your Way', body: 'Pick the language, narration voice, podcast debate style, art style, and video look — every mode to your taste.' },
  { icon: Play, title: 'Generate Once, Replay Forever', body: 'Audio, podcasts, and videos are never re-billed, and cache to your device to replay offline anytime.' },
  { icon: Privacy, title: 'Private by Default', body: 'We don’t train our AI on your books. Providers set their own terms.' },
  { icon: Cloud, title: 'Yours on Every Device', body: 'Your library follows you across devices — you decide, file by file, exactly what syncs.' },
  { icon: Download, title: 'Download, Export, Share', body: 'Every artifact — audio, scripts, images, videos — downloads, exports, and shares in a tap, no lock-in.' },
];

const F_FAQ = [
  { q: 'Which file formats are supported?', a: 'PDF, EPUB, TXT, MD, and HTML, up to 50 MB — chapters, figures, footnotes, and indexes are preserved faithfully.' },
  { q: 'Is my book private?', a: 'Your library is private by default. AI Assistant may send text in sections to an AI service, save a search index in your browser and use selected passages to answer.' },
  { q: 'Do my free credits reset?', a: 'No — the 500 free credits are a one-time starter grant. Paid plans (Plus and Pro) get a fresh monthly allowance that resets each cycle, and purchased credit packs never expire.' },
  { q: 'What happens when I run out of credits?', a: 'Reading, replaying cached audio, and your saved files keep working. New AI generations pause until you upgrade to Plus or Pro, or buy a one-time credit pack.' },
  { q: 'Can I use DecodEbook on my phone?', a: 'Yes — the full app works in any modern mobile browser, and your library syncs across devices through the cloud.' },
  { q: 'A generation failed — was I charged?', a: 'No. Failed generations are not charged; your credits stay safe.' },
];

// 3rd screen card (React-Bits GenAI secondary style): tall dark card, soft top-edge glow + hairline,
// a circular icon badge with a radial glow, and the title/body pinned to the bottom. Subtle scroll-reveal
// + hover border glow.
function SecondaryCard({ card, i }: { card: typeof F_SECONDARY[number]; i: number }) {
  const { ref, visible } = useInView(0.18);
  return (
    <div ref={ref} className="h-full">
      <div className="group relative flex h-full min-h-[160px] flex-col overflow-hidden rounded-[28px] border border-white/10 bg-[#0a0e16] p-5 shadow-[0_24px_60px_-24px_rgba(0,0,0,0.7)] transition-colors duration-300 hover:border-neon-cyan/30 sm:p-6">
        {/* top-edge glow + accent hairline */}
        <span aria-hidden className="pointer-events-none absolute inset-x-0 top-0 h-28" style={{ background: 'radial-gradient(60% 100% at 50% 0%, rgba(0,243,255,0.13), transparent 72%)' }} />
        <span aria-hidden className="pointer-events-none absolute inset-x-8 top-0 h-px bg-gradient-to-r from-transparent via-neon-cyan/60 to-transparent" />
        {/* icon badge with radial glow */}
        <span className="relative z-10 flex size-11 shrink-0 self-start items-center justify-center rounded-full border border-white/10 text-neon-cyan transition-transform duration-300 group-hover:scale-105" style={{ background: 'radial-gradient(circle, rgba(0,243,255,0.18) 0%, rgba(0,243,255,0.03) 70%)' }}>
          <card.icon size={18} strokeWidth={1.5} />
        </span>
        {/* title (1 line) + body (locked to 3 lines so titles align across all cards) */}
        <div className="relative z-10 mt-auto pt-5">
          <h3 className="truncate text-[1.02rem] font-medium leading-snug text-white">{card.title}</h3>
          <p className="mt-2 line-clamp-3 min-h-[4.4rem] text-[0.9rem] leading-relaxed text-zinc-400">{card.body}</p>
        </div>
      </div>
    </div>
  );
}

// FAQ accordion (screen 6): stacked rounded collapse cards — question + chevron, answer expands in
// place; one open at a time, neon-blue accents.
function FaqAccordion({ items, className = '' }: { items: { q: string; a: string }[]; className?: string }) {
  const [open, setOpen] = useState(0);
  return (
    <div className={`flex w-full flex-col ${className}`}>
      {items.map((item, i) => {
        const on = i === open;
        return (
          <div
            key={item.q}
            className={`shrink-0 overflow-hidden rounded-2xl border transition-colors duration-300 ${on ? 'border-neon-cyan/30 bg-[#083c45] shadow-[0_0_24px_-8px_rgba(0,243,255,0.25)]' : 'border-white/10 bg-[#0a0e16] hover:bg-[#083c45]'}`}
          >
            <button
              type="button"
              onClick={() => setOpen(on ? -1 : i)}
              aria-expanded={on}
              className="flex min-h-[57px] w-full items-center justify-between gap-4 px-6 py-2 text-left sm:px-7"
            >
              <span className="text-[0.95rem] font-semibold text-white sm:text-[1.02rem]">{item.q}</span>
              <ChevronDown size={17} strokeWidth={2} className={`shrink-0 text-neon-cyan transition-transform duration-300 ${on ? 'rotate-180' : ''}`} />
            </button>
            {/* the Q→A tightening (-mt) sits on the collapsible wrapper, NOT on the <p> inside the
                overflow-hidden box — there the first line's top would get clipped off */}
            <div className={`grid transition-[grid-template-rows,opacity,margin-top] duration-300 ${on ? '-mt-[10px] grid-rows-[1fr] opacity-100' : 'mt-0 grid-rows-[0fr] opacity-0'}`}>
              <div className="overflow-hidden">
                <p className="px-6 pb-[15px] text-[0.85rem] leading-relaxed text-zinc-400 sm:px-7 sm:text-[0.9rem]">{item.a}</p>
              </div>
            </div>
          </div>
        );
      })}
    </div>
  );
}

function FExtraSections({ onEnterApp, scrollTo, lastIndex }: { onEnterApp: () => void; scrollTo: (i: number) => void; lastIndex: number }) {
  // Align the pricing title to the first screen's title height: measure the hero
  // h1's offset within its 100svh section and pad the pricing section down to it.
  const [headTop, setHeadTop] = useState<number | null>(null);
  // Also measure the hero CTA button's BOTTOM so the pricing cards can end at the same page height.
  const [ctaBottom, setCtaBottom] = useState<number | null>(null);
  useEffect(() => {
    const measure = () => {
      const heroSection = document.getElementById('e-hero');
      // Anchor the pricing/sync title to the hero title line. When the headline is replaced by the
      // brand wordmark (Version I), align to the wordmark's top instead of the (absent) <h1>.
      const anchor = heroSection?.querySelector('[data-brand-word]') || heroSection?.querySelector('h1');
      // Bottom line for card stacks: the hero CTA when present, else the hero device's bottom edge.
      const heroCta = heroSection?.querySelector('[data-hero-cta]') || heroSection?.querySelector('[data-hero-media]');
      if (heroSection && anchor) {
        const top = heroSection.getBoundingClientRect().top;
        setHeadTop(window.innerWidth >= 1024 ? Math.round(anchor.getBoundingClientRect().top - top) : null);
        if (heroCta) setCtaBottom(Math.round(heroCta.getBoundingClientRect().bottom - top));
      }
    };
    measure();
    const t = setInterval(measure, 800);
    window.addEventListener('resize', measure);
    return () => { clearInterval(t); window.removeEventListener('resize', measure); };
  }, []);
  const chevron = (target: number) => (
    <button type="button" onClick={() => scrollTo(target)} aria-label="Next"
      className="absolute bottom-7 left-1/2 z-10 -translate-x-1/2 animate-bounce text-neon-cyan opacity-60 transition-opacity hover:opacity-100"
      style={{ filter: 'drop-shadow(0 0 8px rgba(0,243,255,0.5))' }}>
      <ChevronDown size={22} strokeWidth={1.5} />
    </button>
  );
  const shell = 'relative flex min-h-[100svh] snap-start snap-always flex-col items-center justify-center overflow-hidden px-6';
  return (
    <>
      {/* ── Page 3: secondary strengths ── */}
      <section id="f-extra-sync" className={`${shell} !justify-start`}>
        <StageSpot />
        {/* Title top-anchored to the hero title height; on lg the block height = hero CTA bottom, so the
            SECOND card row's bottom edge lines up with the first screen's CTA button. */}
        <div
          className="flex w-full max-w-5xl flex-col lg:h-[var(--cards-h)]"
          style={{ paddingTop: headTop != null ? `${headTop}px` : undefined, ['--cards-h' as any]: ctaBottom != null ? `${ctaBottom}px` : undefined }}
        >
        <h2 className="mb-10 text-center text-[1.6rem] font-semibold italic leading-[1.12] text-white sm:text-[2.5rem] sm:leading-[1.08] md:text-[3.15rem]">
          <span className="block">Built To Be <span className="text-neon-cyan">Yours</span></span>
          <span className="block">Faithful, Private, Forever</span>
        </h2>
        <div className="grid flex-1 items-stretch gap-5 sm:grid-cols-2 md:min-h-0 md:grid-cols-3 md:grid-rows-2">
          {F_SECONDARY.map((card, i) => (
            <SecondaryCard key={card.title} card={card} i={i} />
          ))}
        </div>
        </div>
        {chevron(lastIndex - 2)}
      </section>

      {/* ── Page 4: pricing ── */}
      <section id="f-extra-pricing" className={`${shell} !justify-start`}>
        <StageSpot />
        {/* Title top aligns to the hero title; on md+ the block height = hero CTA bottom, so the cards'
            bottom edge lines up with the first screen's CTA button. */}
        <div
          className="flex w-full max-w-5xl flex-col lg:h-[var(--cards-h)]"
          style={{ paddingTop: headTop != null ? `${headTop}px` : undefined, ['--cards-h' as any]: ctaBottom != null ? `${ctaBottom}px` : undefined }}
        >
        <h2 className="mb-10 text-center text-[1.6rem] font-semibold italic leading-[1.12] text-white sm:text-[2.5rem] sm:leading-[1.08] md:text-[3.15rem]">
          Start Free<br /><span className="text-neon-cyan">Upgrade</span> When It Earns It
        </h2>
        <div className="grid w-full flex-1 items-stretch gap-5 lg:min-h-0 lg:grid-cols-3">
          {PRICING.map(plan => (
            <ShaderCard key={plan.id} surface="stage" flame={plan.id !== 'free'} seed={plan.id === 'pro' ? 0 : 1} density={plan.id === 'pro' ? 1 : 0.38} className="h-full min-h-[400px]">
              <div className="relative">
                <div className="flex h-7 items-center justify-between">
                  <h3 className="text-xl font-medium tracking-[-0.02em] text-white">{plan.name}</h3>
                  {plan.id === 'plus' && (
                    <span className="flex h-7 items-center gap-2 rounded-full bg-white/10 px-3 text-xs font-medium leading-none text-white backdrop-blur-sm">
                      <span className="size-1.5 rounded-full bg-neon-cyan" />Most popular
                    </span>
                  )}
                </div>
                <p className="mt-2 text-[0.9rem] leading-relaxed text-white/70">{(plan as any).blurb}</p>
                <p className="mt-6 flex items-end gap-2.5">
                  <span className="text-[3.15rem] leading-none font-normal tracking-[-0.04em] text-white">{plan.price}</span>
                  <span className="pb-1 text-sm leading-[1.25] text-white/70">{plan.id === 'free' ? plan.period : '/month'}</span>
                </p>
                <button onClick={onEnterApp} className={`group mt-6 inline-flex h-12 w-full items-center justify-center gap-2 rounded-full px-6 text-[1.02rem] font-medium transition-[background-color,transform] duration-200 active:scale-[0.98] ${plan.id === 'free' ? 'border border-white/20 text-white hover:bg-white/10' : 'bg-neon-cyan text-[#031518] hover:brightness-110'}`}>
                  {plan.id === 'free' ? 'Start Free' : plan.id === 'plus' ? 'Get Plus' : 'Get Pro'}
                  <ArrowRight size={16} className="transition-transform duration-300 group-hover:translate-x-0.5" />
                </button>
              </div>
              <ul className="relative flex flex-col gap-2 text-[0.82rem] leading-[1.5] text-white sm:text-[0.9rem]">
                {plan.features.map(f => (
                  <li key={f} className="flex items-start gap-2.5">
                    <span className="mt-[9px] h-[4px] w-[4px] shrink-0 rounded-full bg-neon-cyan shadow-[0_0_6px_rgba(0,243,255,0.7)]" /><span>{f}</span>
                  </li>
                ))}
              </ul>
            </ShaderCard>
          ))}
        </div>
        </div>
        {chevron(lastIndex - 1)}
      </section>

      {/* ── Page 5: FAQ ── */}
      <section id="f-extra-faq" className={`${shell} !justify-start`}>
        <StageSpot />
        {/* Title top-anchored to the hero title line (same as screens 2-4); right edge = Pro card right.
            The accordion is HALF the pricing column wide, left = Free card left; the block height ends at
            the hero CTA bottom (--cards-h) and justify-between pins the LAST card's bottom to that line —
            the same bottom edge as the pricing cards, open or closed. */}
        <div
          className="flex w-full max-w-5xl flex-col lg:h-[var(--cards-h)]"
          style={{ paddingTop: headTop != null ? `${headTop}px` : undefined, ['--cards-h' as any]: ctaBottom != null ? `${ctaBottom}px` : undefined }}
        >
          <h2 className="mb-10 text-right text-[1.6rem] font-semibold italic leading-[1.12] text-white sm:text-[2.5rem] sm:leading-[1.08] md:text-[3.15rem]">
            <span className="block">Questions <span className="text-neon-cyan">Answered</span></span>
            <span className="block">Before You Start</span>
          </h2>
          <FaqAccordion items={F_FAQ} className="md:min-h-0 md:w-[70%] md:flex-1 md:justify-between" />
        </div>
        {chevron(lastIndex)}
      </section>
    </>
  );
}

// Version F is single-accent: every feature's color (text highlights, glow frames,
// chevrons, progress rail) is neon cyan — no per-feature theme colors.
const LANDING_F_CYAN_FEATURES: FeatureE[] = LANDING_E_FEATURES.map(f => ({ ...f, color: LANDING_E_PALETTE.cyan }));

const LANDING_F_SECTION_IDS_V2 = [
  'f-intro',
  'e-hero',
  ...LANDING_E_FEATURES.map(f => `e-feature-${f.id}`),
  'f-extra-sync',
  'f-extra-pricing',
  'f-extra-faq',
  'e-cta',
];

// Version F = Version E with a product-shot hero: headline raised, chip marquee removed,
// hero media (real UI screenshot) in a rounded glow frame, new sub copy, CTA kept.
function VersionF({ onEnterApp, onSignIn, onSignUp }: { onEnterApp: () => void; onSignIn: () => void; onSignUp: () => void }) {
  return (
    <TransformationLanding
      onEnterApp={onEnterApp}
      onSignIn={onSignIn}
      onSignUp={onSignUp}
      sectionIds={LANDING_F_SECTION_IDS_V2}
      sectionAccents={LANDING_F_SECTION_IDS_V2.map(() => LANDING_E_PALETTE.cyan)}
      heroId="e-hero"
      ctaId="e-cta"
      features={LANDING_F_CYAN_FEATURES}
      renderFeature={(feature) => (
        <section id={`e-feature-${feature.id}`} className="min-h-[100svh] snap-start snap-always" />
      )}
      extraSections={(scrollTo) => (
        <FExtraSections onEnterApp={onEnterApp} scrollTo={scrollTo} lastIndex={LANDING_F_SECTION_IDS_V2.length - 1} />
      )}
      introSection={<section id="f-intro" className="min-h-[100svh] snap-start snap-always" />}
      featureOverlay={(screen, scrollTo) => (
        <>
        <LandingIntroF visible={screen === 0} onNext={() => scrollTo(1)} />
        <FeatureWheelF
          features={LANDING_F_CYAN_FEATURES}
          index={Math.max(0, Math.min(screen - 2, LANDING_F_CYAN_FEATURES.length - 1))}
          visible={screen >= 2 && screen <= LANDING_F_CYAN_FEATURES.length + 1}
          onSelect={(i, instant) => scrollTo(i + 2, instant)}
          onNext={() => scrollTo(Math.min(screen + 1, LANDING_F_CYAN_FEATURES.length + 2))}
          onTry={onEnterApp}
        />
        </>
      )}
      hideVelocity
      heroSub={<span className="italic">Go beyond translation. Decode any book into an immersive, multimodal AI experience.</span>}
      heroMedia={<HeroCarousel />}
    />
  );
}

const G_MODULES: GModule[] = [
  { id: 'voice_synth', codename: 'VOICE_SYNTH', src: '/01part_1c.webm' },
  { id: 'net_cast', codename: 'NET_CAST', src: '/part02c.webm' },
  { id: 'visual_core', codename: 'VISUAL_CORE', src: '/part03c.webm' },
  { id: 'cine_render', codename: 'CINE_RENDER', src: '/part04c.webm' },
  { id: 'mem_log', codename: 'MEM_LOG', src: '/part05c.webm' },
  { id: 'neural_assistant', codename: 'AI_ASSISTANT', src: '/part06c.webm' },
].map(m => {
  const f = FEATURES_E.find(x => x.id === m.id)!;
  return { ...m, label: f.label, before: f.before, after: f.after };
});

function VersionG({ onEnterApp, onSignIn }: { onEnterApp: () => void; onSignIn: () => void; onSignUp: () => void }) {
  useUnlockScroll();
  return <LandingG modules={G_MODULES} onEnterApp={onEnterApp} onSignIn={onSignIn} />;
}

function VersionGLegacy({ onEnterApp, onSignIn, onSignUp }: { onEnterApp: () => void; onSignIn: () => void; onSignUp: () => void }) {
  return (
    <TransformationLanding
      onEnterApp={onEnterApp}
      onSignIn={onSignIn}
      onSignUp={onSignUp}
      sectionIds={LANDING_G_SECTION_IDS}
      sectionAccents={LANDING_G_SECTION_ACCENTS}
      heroId="g-hero"
      ctaId="g-cta"
      features={FEATURES_E}
      renderFeature={(feature, index) => (
        <FeatureScreenG feature={feature} index={index} onEnterApp={onEnterApp} />
      )}
    />
  );
}

// ─── Version H — Version F without the intro screen (starts at the hero), with a
//     question-led hero headline. Reuses F's wheel, extra pages and CTA. ───

const LANDING_H_SECTION_IDS = [
  'e-hero',
  ...LANDING_E_FEATURES.map(f => `e-feature-${f.id}`),
  'f-extra-sync',
  'f-extra-pricing',
  'f-extra-faq',
  'e-cta',
];

// Glitter Warp — an original neon-blue starfield warp tunnel (stars streak outward from the centre with
// motion trails + a glitter head on the closest ones). Canvas 2D, pauses off-screen.
function GlitterWarp({ className = '' }: { className?: string }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = canvasRef.current; if (!canvas) return;
    const ctx = canvas.getContext('2d'); if (!ctx) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    let w = 0, h = 0, cx = 0, cy = 0;
    const N = 520;
    const stars = Array.from({ length: N }, () => ({ x: Math.random() * 2 - 1, y: Math.random() * 2 - 1, z: Math.random(), pz: 0 }));
    const resize = () => {
      w = canvas.clientWidth; h = canvas.clientHeight; cx = w / 2; cy = h / 2;
      canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };
    const ro = new ResizeObserver(resize); ro.observe(canvas); resize();
    let raf = 0, running = true;
    const SPEED = 0.005;
    const render = () => {
      raf = 0;
      if (!running) return;
      ctx.fillStyle = 'rgba(2,3,6,0.34)';         // dark wash → motion trails
      ctx.fillRect(0, 0, w, h);
      const fov = Math.min(w, h) * 0.95;
      for (const s of stars) {
        s.pz = s.z; s.z -= SPEED;
        if (s.z <= 0.02) { s.x = Math.random() * 2 - 1; s.y = Math.random() * 2 - 1; s.z = 1; s.pz = 1; continue; }
        const sx = cx + (s.x / s.z) * fov, sy = cy + (s.y / s.z) * fov;
        const px = cx + (s.x / s.pz) * fov, py = cy + (s.y / s.pz) * fov;
        const t = 1 - s.z;                          // 0 far … 1 near
        const a = Math.min(1, t * 1.25);
        const lw = Math.max(0.5, t * 2.6);
        ctx.strokeStyle = `rgba(0,243,255,${a})`;   // neon-blue streak
        ctx.lineWidth = lw;
        ctx.beginPath(); ctx.moveTo(px, py); ctx.lineTo(sx, sy); ctx.stroke();
        if (t > 0.55) { ctx.fillStyle = `rgba(215,250,255,${a})`; ctx.beginPath(); ctx.arc(sx, sy, lw * 0.75, 0, 6.283); ctx.fill(); }  // glitter head
      }
      raf = requestAnimationFrame(render);
    };
    raf = requestAnimationFrame(render);
    const io = new IntersectionObserver(([e]) => { running = e.isIntersecting; if (running && !raf) raf = requestAnimationFrame(render); });
    io.observe(canvas);
    return () => { if (raf) cancelAnimationFrame(raf); ro.disconnect(); io.disconnect(); };
  }, []);
  return <canvas ref={canvasRef} aria-hidden className={`h-full w-full ${className}`} />;
}

// Landing I hero: an iPad-style screen that plays one of the 6 module videos, with a glass dock of 6
// module icons at the bottom — click an icon to switch the video (active = cyan + a running dot).
const LI_MODULES = ['voice_synth', 'net_cast', 'visual_core', 'cine_render', 'mem_log', 'neural_assistant'] as const;
const LI_ICON: Record<string, React.ComponentType<{ size?: number; strokeWidth?: number }>> = {
  voice_synth: Headphones, net_cast: Mic2, visual_core: ImageIcon, cine_render: Film, mem_log: NotebookIcon, neural_assistant: Brain,
};
const LI_LABEL: Record<string, string> = {
  voice_synth: 'VOICE_SYNTH', net_cast: 'NET_CAST', visual_core: 'VISUAL_CORE', cine_render: 'CINE_RENDER', mem_log: 'MEM_LOG', neural_assistant: 'AI_ASSISTANT',
};

function ScreenHero() {
  const [active, setActive] = useState<string>('voice_synth');
  return (
    <div className="mx-auto w-full max-w-[889px]">
      {/* tablet shell — slim bezel; deep drop shadow + faint cyan under-glow for a floating feel.
          Height = video area (exact 1152:650 ratio, uncropped) + the taskbar below it — the bar sits
          UNDER the video in flow, never over it. */}
      <div className="relative w-full overflow-hidden rounded-[20px] border border-white/10 bg-[#0a0e16] p-1.5 shadow-[0_60px_130px_-30px_rgba(0,0,0,0.95),0_30px_70px_-28px_rgba(0,243,255,0.16)] sm:rounded-[24px] sm:p-2">
        {/* screen */}
        <div className="flex w-full flex-col overflow-hidden rounded-[14px] bg-black sm:rounded-[18px]">
          {/* video area — matches the films' native 1152×650, so nothing is cropped or covered.
              No loop: when a film ends, auto-advance to the next module (clicks switch immediately);
              key={active} remounts the element so every switch starts from 0:00. */}
          <div className="relative w-full" style={{ aspectRatio: '1152 / 650' }}>
            <video
              key={active}
              src={WHEEL_SRC[active]}
              className="absolute inset-0 h-full w-full object-cover"
              autoPlay muted playsInline
              onEnded={() => setActive(LI_MODULES[(LI_MODULES.indexOf(active as typeof LI_MODULES[number]) + 1) % LI_MODULES.length])}
            />
            <div className="pointer-events-none absolute inset-0" style={{ background: 'radial-gradient(130% 60% at 50% -12%, rgba(255,255,255,0.07), transparent 58%)' }} />
            {/* dock — React Bits Dock (macOS magnify + launch hop), bare glyphs over the same
                translucent pill; labels use the dock's own bubble (styled to the WarmTooltip palette).
                Active = cyan glyph + a cyan running dot. Click switches the film from 0:00. */}
            <Dock
              items={LI_MODULES.map(id => {
                const Icon = LI_ICON[id];
                const on = id === active;
                return {
                  icon: (
                    <span className={on ? 'text-neon-cyan' : 'text-zinc-300'}>
                      <Icon size={'1em' as any} strokeWidth={on ? 2.1 : 1.75} />
                    </span>
                  ),
                  label: LI_LABEL[id],
                  active: on,
                  onClick: () => setActive(id),
                };
              })}
              tiles={false}
              baseItemSize={22}
              magnification={32}
              distance={84}
              panelHeight={28}
              gap={6}
              roundness={0.6}
              accentColor="#00f3ff"
              showIndicators={false}
              className="li-dock"
              style={{
                bottom: 6,
                '--dock-panel': 'rgba(0,0,0,0.30)',
                '--dock-panel-edge': 'rgba(255,255,255,0.10)',
                '--dock-panel-highlight': 'rgba(255,255,255,0.05)',
                '--dock-dot': 'rgba(0,243,255,0.85)',
                '--dock-label': '#0d131d',
                '--dock-label-ink': '#eafeff',
                '--dock-ink': '#d4d4d8',
              } as React.CSSProperties}
            />
          </div>
        </div>
      </div>
    </div>
  );
}

// Active carousel slide → the module whose codename/bullets frame the card.
const SLIDE_MODULE: Record<string, string> = {
  audio: 'voice_synth', podcast: 'net_cast', image: 'visual_core',
  video: 'cine_render', mindmap: 'mem_log', AItutor: 'neural_assistant',
};

// Landing I carousel screens: the hero carousel (moved off the hero), shown as a centered overlay during
// the feature-screen range, with a main title whose first line is anchored to the hero title height.
// Around the card: module codename above (centred), its bullet points below; standard ⬇ chevron at the
// bottom like every other screen.
function CarouselOverlay({ visible, screen, scrollTo }: { visible: boolean; screen: number; scrollTo: (i: number) => void }) {
  const [slideId, setSlideId] = useState('audio');
  const mod = LANDING_F_CYAN_FEATURES.find(f => f.id === SLIDE_MODULE[slideId]);
  const [headTop, setHeadTop] = useState<number | null>(null);
  useEffect(() => {
    const measure = () => {
      const heroSection = document.getElementById('e-hero');
      const anchor = heroSection?.querySelector('[data-brand-word]') || heroSection?.querySelector('h1');
      if (heroSection && anchor) setHeadTop(Math.round(anchor.getBoundingClientRect().top - heroSection.getBoundingClientRect().top));
    };
    measure();
    const t = setInterval(measure, 800);
    window.addEventListener('resize', measure);
    return () => { clearInterval(t); window.removeEventListener('resize', measure); };
  }, []);
  return (
    <div className={`fixed inset-0 z-30 transition-[opacity,visibility] duration-500 ${visible ? 'opacity-100' : 'pointer-events-none opacity-0 invisible'}`}>
      <StageSpot />
      {/* main title — first line pinned to the hero title height for cross-screen consistency */}
      <div className="pointer-events-none absolute inset-x-0 z-20 px-6 text-center" style={headTop != null ? { top: `${headTop}px` } : { top: '15.5%' }}>
        <h2 className="text-[1.6rem] font-semibold italic leading-[1.12] text-white sm:text-[2.5rem] sm:leading-[1.08] md:text-[3.15rem]">
          <span className="block whitespace-nowrap">The All-In-One <span className="text-neon-cyan">Multimodal</span></span>
          <span className="block whitespace-nowrap">AI Reading Experience</span>
        </h2>
      </div>
      {/* image card — replicates H's first-screen carousel geometry exactly: same width formula and the
          measured top offset (H's media top sits a constant ~110px above the section centre at any svh). */}
      <div className="absolute inset-x-0 z-10 flex justify-center px-6" style={{ top: 'calc(50% - 110px)' }}>
        <div className="relative w-full" style={{ maxWidth: 'min(656px, calc((100svh - 430px) * 1.92))' }}>
          {/* module codename — centred above the card (below the main title); bottom-anchored so the
              card keeps H's exact top position */}
          <div className="pointer-events-none absolute bottom-full left-0 right-0 mb-4 text-center">
            <span className="font-mono text-[0.92rem] font-semibold tracking-[0.22em] text-neon-cyan sm:text-[1rem]">{mod?.codename}</span>
          </div>
          <HeroCarousel hideDots onSlide={setSlideId} />
          {/* active module's bullet points — centred below the card */}
          <ul className="mt-5 space-y-1.5">
            {(mod?.bullets || []).map(b => (
              <li key={b} className="flex items-center justify-center gap-2.5">
                <span className="h-[4px] w-[4px] shrink-0 rounded-full bg-neon-cyan shadow-[0_0_6px_rgba(0,243,255,0.7)]" />
                <span className="text-[0.82rem] leading-[1.55] text-white sm:text-[0.88rem]">{b}</span>
              </li>
            ))}
          </ul>
        </div>
      </div>
      {/* ⬇ next-screen chevron — same fixed spot as every other screen */}
      <button type="button" onClick={() => scrollTo(screen + 1)} aria-label="Next"
        className="absolute bottom-7 left-1/2 z-10 -translate-x-1/2 animate-bounce text-neon-cyan opacity-60 transition-opacity hover:opacity-100"
        style={{ filter: 'drop-shadow(0 0 8px rgba(0,243,255,0.5))' }}>
        <ChevronDown size={22} strokeWidth={1.5} />
      </button>
    </div>
  );
}

// Landing I screen 2: H's feature wheel with the videos swapped for stills (text group unchanged).
// It lives on ONE screen, so the module list switches the card in place (no scrolling) and the wheel
// auto-advances on a timer instead of on video end.
function ImageWheelOverlay({ visible, onNext, onTry }: { visible: boolean; onNext: () => void; onTry: () => void }) {
  const [idx, setIdx] = useState(0);
  useEffect(() => {
    if (!visible) return;
    const t = setInterval(() => setIdx(i => (i + 1) % LANDING_F_CYAN_FEATURES.length), 5000);
    return () => clearInterval(t);
  }, [visible]);
  return (
    <FeatureWheelF
      features={LANDING_F_CYAN_FEATURES}
      index={idx}
      visible={visible}
      onSelect={(i) => setIdx(i)}
      onNext={onNext}
      onTry={onTry}
      images={WHEEL_IMG}
    />
  );
}

function VersionH({ onEnterApp, onSignIn, onSignUp }: { onEnterApp: () => void; onSignIn: () => void; onSignUp: () => void }) {
  return (
    <TransformationLanding
      onEnterApp={onEnterApp}
      onSignIn={onSignIn}
      onSignUp={onSignUp}
      sectionIds={LANDING_H_SECTION_IDS}
      sectionAccents={LANDING_H_SECTION_IDS.map(() => LANDING_E_PALETTE.cyan)}
      heroId="e-hero"
      ctaId="e-cta"
      features={LANDING_F_CYAN_FEATURES}
      renderFeature={(feature) => (
        <section id={`e-feature-${feature.id}`} className="min-h-[100svh] snap-start snap-always" />
      )}
      extraSections={(scrollTo) => (
        <FExtraSections onEnterApp={onEnterApp} scrollTo={scrollTo} lastIndex={LANDING_H_SECTION_IDS.length - 1} />
      )}
      featureOverlay={(screen, scrollTo) => (
        <FeatureWheelF
          features={LANDING_F_CYAN_FEATURES}
          index={Math.max(0, Math.min(screen - 1, LANDING_F_CYAN_FEATURES.length - 1))}
          visible={screen >= 1 && screen <= LANDING_F_CYAN_FEATURES.length}
          onSelect={(i, instant) => scrollTo(i + 1, instant)}
          onNext={() => scrollTo(Math.min(screen + 1, LANDING_F_CYAN_FEATURES.length + 1))}
          onTry={onEnterApp}
        />
      )}
      hideVelocity
      heroHeadline={(
        <>
          What If You Can <span className="text-neon-cyan drop-shadow-[0_0_30px_rgba(0,243,255,0.4)]">Finish</span> and<br />
          <span className="text-neon-cyan drop-shadow-[0_0_30px_rgba(0,243,255,0.4)]">Truly Understand</span> that Book?
        </>
      )}
      heroMediaMaxWidth="min(656px, calc((100svh - 430px) * 1.92))"
      heroSub={<span className="italic">Go beyond translation. Decode any book into an immersive, multimodal AI experience.</span>}
      heroMedia={<HeroCarousel />}
    />
  );
}

// Version I section order: hero · i-wheel (image wheel) · sync · pricing · faq · footer.
const LANDING_I_SECTION_IDS = [
  'e-hero',
  'i-wheel',
  'f-extra-sync',
  'f-extra-pricing',
  'f-extra-faq',
  'i-footer',
];

// Version I — copy of H, but the hero media is the interactive ScreenHero (iPad + 6 videos + dock),
// plus an inserted screen 2 = H's feature wheel with stills instead of videos.
function VersionI({ onEnterApp, onSignIn, onSignUp }: { onEnterApp: () => void; onSignIn: () => void; onSignUp: () => void }) {
  return (
    <TransformationLanding
      onEnterApp={onEnterApp}
      onSignIn={onSignIn}
      onSignUp={onSignUp}
      sectionIds={LANDING_I_SECTION_IDS}
      sectionAccents={LANDING_I_SECTION_IDS.map(() => LANDING_E_PALETTE.cyan)}
      heroId="e-hero"
      ctaId="e-cta"
      features={[]}
      renderFeature={() => null}
      afterHeroSection={<section id="i-wheel" className="min-h-[100svh] snap-start snap-always" />}
      extraSections={(scrollTo) => (
        <FExtraSections onEnterApp={onEnterApp} scrollTo={scrollTo} lastIndex={LANDING_I_SECTION_IDS.length - 1} />
      )}
      featureOverlay={(screen, scrollTo) => (
        <ImageWheelOverlay visible={screen === 1} onNext={() => scrollTo(2)} onTry={onEnterApp} />
      )}
      hideVelocity
      hideHeadline
      hideSub
      hideCta
      heroContentMaxWidth="min(889px, 94vw)"
      heroMediaMaxWidth="min(889px, 94vw)"
      heroMediaPinTop="calc(var(--hero-top, 15.5%) + clamp(2rem, 8.5vw, 8rem) * 0.8)"
      heroMedia={<ScreenHero />}
      hideCtaSection
      footerSection={<LandingFooterI onEnterApp={onEnterApp} />}
      heroBackground={
        <>
          <GlitterWarp />
          {/* Oversized semi-transparent brand wordmark, top-anchored, fading downward — sits behind the
              device, narrower than the screen. Its top is the alignment anchor for the pricing-screen title. */}
          <div className="pointer-events-none absolute inset-x-0 top-[var(--hero-top,15.5%)] flex justify-center select-none">
            {/* Real <h1>: same classes/inline size as the old span → identical pixels (flex items are
                blockified either way); sr-only tail gives crawlers the value prop without a visible px. */}
            <h1 data-brand-word className="font-tech font-bold leading-none tracking-[-0.02em] whitespace-nowrap" style={{ fontSize: 'clamp(2rem, 8.5vw, 8rem)' }}>
              <span className="bg-clip-text text-transparent" style={{ backgroundImage: 'linear-gradient(to bottom, rgba(255,255,255,0.26), rgba(255,255,255,0.02) 78%, transparent)' }}>Decod</span>
              <span className="bg-clip-text text-transparent" style={{ backgroundImage: 'linear-gradient(to bottom, rgba(0,243,255,0.26), rgba(0,243,255,0.02) 78%, transparent)' }}>Ebook</span>
              <span className="sr-only"> — turn any EPUB or PDF into an immersive, multimodal AI reading experience</span>
            </h1>
          </div>
        </>
      }
    />
  );
}

// ─── Main Export ───

export function LandingPage({ variant, onEnterApp, onSignIn, onSignUp }: LandingPageProps) {
  useEffect(() => { trackLandingView(variant); }, []); // funnel: one view beacon per landing load
  switch (variant) {
    case 'A': return <VersionA onEnterApp={onEnterApp} onSignIn={onSignIn} />;
    case 'B': return <VersionB onEnterApp={onEnterApp} onSignIn={onSignIn} />;
    case 'C': return <VersionC onEnterApp={onEnterApp} onSignIn={onSignIn} />;
    case 'D': return <VersionD onEnterApp={onEnterApp} onSignIn={onSignIn} />;
    case 'E': return <VersionE onEnterApp={onEnterApp} onSignIn={onSignIn} onSignUp={onSignUp} />;
    case 'F': return <VersionF onEnterApp={onEnterApp} onSignIn={onSignIn} onSignUp={onSignUp} />;
    case 'G': return <VersionG onEnterApp={onEnterApp} onSignIn={onSignIn} onSignUp={onSignUp} />;
    case 'H': return <VersionH onEnterApp={onEnterApp} onSignIn={onSignIn} onSignUp={onSignUp} />;
    case 'I': return <VersionI onEnterApp={onEnterApp} onSignIn={onSignIn} onSignUp={onSignUp} />;
  }
}
