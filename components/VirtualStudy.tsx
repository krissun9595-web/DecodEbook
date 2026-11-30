import React, { useEffect, useRef } from 'react';
import { ChevronDown, type LucideIcon } from 'lucide-react';
import TextType from './ui/TextType';

// ─────────────────────────────────────────────────────────────────────────────
// Virtual Study — the landing-F feature tour (screens 2–7) as one persistent
// pseudo-3D "showroom": six walls on a CSS-3D cylinder, one per module. The
// active screen index drives the camera (scene rotateY); switching modules via
// the app-style tab bar (same look as the real product's module tabs) or by
// scroll-snapping pans the camera to that wall. Copy appears as typewriter
// lines above (before) and below (after) the stage — no side cards. The demo
// screen wears a B5-style neon-glass edge (cyan→magenta ring + bloom, border
// only).
// ─────────────────────────────────────────────────────────────────────────────

export interface StudyModule {
  id: string;
  codename: string;
  icon: LucideIcon;
  src: string;
  before: string;
  after: string;
  afterHighlight?: string;
}

const STEP = 60; // deg per wall (6 walls)

function WallVideo({ src, active }: { src: string; active: boolean }) {
  const ref = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    const v = ref.current;
    if (!v) return;
    if (active) v.play().catch(() => {});
    else v.pause();
  }, [active]);
  return <video ref={ref} src={src} muted loop playsInline preload="metadata" className="block h-full w-full object-cover" />;
}

// B5-reference neon-glass edge: gradient ring (cyan → translucent glass → magenta)
// + soft bloom halo. Border only — the screen content stays untouched.
// Same frame as the hero carousel (HeroGlowFrame): rounded ring + slow cyan conic sweep.
function GlassGlowFrame({ children }: { children: React.ReactNode }) {
  return (
    <div className="relative h-full w-full rounded-xl p-[1.5px]" style={{ boxShadow: '0 0 54px rgba(0,243,255,0.14), 0 22px 54px rgba(0,0,0,0.5)' }}>
      <style>{'@keyframes vsf-sweep { to { transform: rotate(360deg); } }'}</style>
      <div className="absolute inset-0 overflow-hidden rounded-xl">
        <div className="absolute inset-[-150%]" style={{ animation: 'vsf-sweep 8s linear infinite', background: 'conic-gradient(from 0deg, rgba(0,243,255,0.25) 0%, transparent 28%, transparent 62%, #00f3ff 82%, rgba(0,243,255,0.25) 100%)' }} />
      </div>
      <div className="relative h-full w-full overflow-hidden rounded-[11px] border border-zinc-800/60 bg-[#06080d]">{children}</div>
    </div>
  );
}

export default function VirtualStudy({
  modules,
  index,
  visible,
  onSelect,
  onNext,
}: {
  modules: StudyModule[];
  index: number;
  visible: boolean;
  onSelect: (i: number) => void;
  onNext: () => void;
}) {
  const mod = modules[Math.max(0, Math.min(index, modules.length - 1))];

  return (
    <div
      className={`fixed inset-0 z-30 flex flex-col items-center bg-black transition-opacity duration-500 ${visible ? 'opacity-100' : 'pointer-events-none opacity-0'}`}
      style={{ ['--wallw' as any]: 'min(56vw, 720px)' }}
    >
      {/* same space as the hero: faint grid + cyan wash (no room, no floor) */}
      <div className="pointer-events-none absolute inset-0 bg-grid opacity-20" />
      <div className="pointer-events-none absolute inset-0" style={{ background: 'radial-gradient(ellipse at 50% 40%, rgba(0,243,255,0.07) 0%, transparent 60%)' }} />

      {/* module tab bar — same construction as the in-app header tabs */}
      <div className="relative z-10 mt-[72px] hidden items-center rounded-sm border border-zinc-900 bg-zinc-950 p-0.5 md:flex">
        {modules.map((m, i) => (
          <button
            key={m.id}
            aria-label={m.codename}
            onClick={() => onSelect(i)}
            className={`flex w-[120px] items-center justify-center gap-2 py-1.5 font-tech text-[9px] font-bold uppercase tracking-wider transition-all active:scale-[0.97] ${
              i === index
                ? 'bg-neon-cyan/10 text-neon-cyan shadow-[0_0_10px_rgb(var(--neon-cyan-rgb)/0.1)]'
                : 'text-zinc-600 hover:bg-zinc-900 hover:text-zinc-300'
            }`}
          >
            <m.icon size={12} />
            <span className="hidden xl:inline">{m.codename}</span>
          </button>
        ))}
      </div>
      {/* mobile tab bar: icons only */}
      <div className="relative z-10 mt-[64px] flex items-center rounded-sm border border-zinc-900 bg-zinc-950 p-0.5 md:hidden">
        {modules.map((m, i) => (
          <button key={m.id} aria-label={m.codename} onClick={() => onSelect(i)}
            className={`flex items-center justify-center px-3 py-1.5 transition-all ${i === index ? 'bg-neon-cyan/10 text-neon-cyan' : 'text-zinc-600'}`}>
            <m.icon size={13} />
          </button>
        ))}
      </div>

      {/* before line (typewriter, above the stage) */}
      <div className="relative z-10 mt-5 flex min-h-[44px] w-full max-w-3xl items-center justify-center px-6 text-center">
        <TextType key={`b-${mod.id}`} as="p" text={mod.before} loop={false} typingSpeed={12} initialDelay={200} showCursor={false} className="font-mono text-[12px] leading-relaxed text-zinc-500 sm:text-sm" />
      </div>

      {/* stage — hero-carousel grammar: centered frame, side peeks, gentle 3D tilt */}
      <div className="relative z-0 flex w-full flex-1 items-center justify-center" style={{ perspective: '1400px' }}>
        <div className="relative" style={{ width: 'var(--wallw)', aspectRatio: '1152 / 688' }}>
          {modules.map((m, i) => {
            const n = modules.length;
            const rel = ((i - index + n + Math.floor(n / 2)) % n) - Math.floor(n / 2);
            const shown = Math.abs(rel) <= 1;
            return (
              <div
                key={m.id}
                className="absolute inset-0"
                style={{
                  transform: `translateX(${rel * 58}%) scale(${rel === 0 ? 1 : 0.76}) rotateY(${rel * -12}deg)`,
                  opacity: shown ? (rel === 0 ? 1 : 0.3) : 0,
                  filter: rel === 0 ? 'none' : 'saturate(0.55) brightness(0.55)',
                  zIndex: rel === 0 ? 20 : 10,
                  pointerEvents: shown && rel !== 0 ? 'auto' : rel === 0 ? 'auto' : 'none',
                  transition: 'transform 0.75s cubic-bezier(0.22,1,0.36,1), opacity 0.75s ease, filter 0.75s ease',
                  cursor: rel !== 0 ? 'pointer' : 'default',
                }}
                onClick={() => { if (rel !== 0) onSelect(i); }}
              >
                <GlassGlowFrame>
                  <WallVideo src={m.src} active={visible && i === index} />
                </GlassGlowFrame>
              </div>
            );
          })}
        </div>
        {/* hero-style progress ticks under the frame */}
        <div className="absolute inset-x-0 bottom-1 flex items-center justify-center gap-1.5">
          {modules.map((m, i) => (
            <button key={m.id} aria-label={m.codename} onClick={() => onSelect(i)}
              className="h-[3px] rounded-full transition-all duration-300"
              style={{ width: i === index ? 20 : 8, background: i === index ? '#00f3ff' : '#27272a', boxShadow: i === index ? '0 0 8px rgba(0,243,255,0.65)' : 'none' }} />
          ))}
        </div>
      </div>

      {/* after line (typewriter, below the stage) */}
      <div className="relative z-10 mb-2 flex min-h-[56px] w-full max-w-3xl items-start justify-center px-6 text-center">
        <TextType key={`a-${mod.id}`} as="p" text={mod.after} loop={false} typingSpeed={12} initialDelay={900} showCursor={false} className="text-[14px] leading-relaxed text-zinc-200 sm:text-base" />
      </div>

      <button
        type="button"
        onClick={onNext}
        aria-label="Next"
        className="relative z-10 mb-7 animate-bounce text-neon-cyan opacity-60 transition-opacity hover:opacity-100"
        style={{ filter: 'drop-shadow(0 0 8px rgba(0,243,255,0.5))' }}
      >
        <ChevronDown size={22} strokeWidth={1.5} />
      </button>
    </div>
  );
}
