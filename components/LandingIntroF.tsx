import React, { useEffect, useRef, useState } from 'react';
import { ChevronDown } from 'lucide-react';
import FallingText, { FallingPiece } from './FallingText';

// ─────────────────────────────────────────────────────────────────────────────
// Landing F — intro screen (screen 0). Timed sequence, plays when it becomes the
// active screen:
//   1. "Why You Quit That Book?" (big) — 3s, then fades
//   2. 10 reasons appear as avatar bubbles scattered like a word cloud (~5s)
//   3. ~3s hold, then they drop with matter-js physics (FallingText) and pile at
//      the bottom edge, then fade away
//   4. "What If You Can Finish and Truly Understand That Book Now" (big) fades in
// ─────────────────────────────────────────────────────────────────────────────

const REASONS = [
  'Every few paragraphs I leave the page to look up a word.',
  'An hour gets me twenty pages, and it feels unbearably slow.',
  "Two weeks later I can't remember who anyone is, so I stop.",
  'I know every word, and the sentence still means nothing to me.',
  'There is never a long enough stretch to sit down and read.',
  'I read one paragraph, then reach for my phone without thinking.',
  "I finish the book and can't tell you what it argued.",
  'The author takes forty pages to say what needed five.',
  'Nobody around me has read it, so I have no one to talk to.',
  'I come back from somewhere and three pages have gone by.',
];

// Real-person avatars (diverse faces). Distinct portraits, one per reason.
const AVATAR_IDS = [11, 15, 16, 20, 25, 33, 36, 47, 48, 52];

// Word-cloud scatter — top-left anchors in container %, with a little scale
// variation so it reads as a cloud, not a grid. Clustered in the central region
// (~16–58% horizontally, ~14–57% vertically) so there is whitespace on every
// side; wide enough bubbles keep each reason to at most two lines.
const SCATTER = [
  { l: 19, t: 15, s: 1.0 },
  { l: 44, t: 13, s: 0.95 },
  { l: 31, t: 25, s: 1.04 },
  { l: 56, t: 27, s: 0.95 },
  { l: 16, t: 37, s: 1.0 },
  { l: 43, t: 38, s: 1.0 },
  { l: 60, t: 40, s: 0.92 },
  { l: 27, t: 49, s: 1.0 },
  { l: 52, t: 51, s: 0.96 },
  { l: 37, t: 57, s: 1.0 },
];

const ITEMS: FallingPiece[] = REASONS.map((text, i) => ({
  text,
  avatar: `https://i.pravatar.cc/80?img=${AVATAR_IDS[i]}`,
}));

const Q_HOLD = 3000; // "Why…" line on screen
const REVEAL_SPAN = 5000; // bubbles stream in over ~5s
const HOLD_AFTER = 3000; // hold once the cloud is complete
const DROP_SETTLE = 2600; // let the pile settle before the closing line

type Phase = 'idle' | 'q' | 'cloud' | 'drop' | 'end';

export default function LandingIntroF({ visible, onNext }: { visible: boolean; onNext: () => void }) {
  const [phase, setPhase] = useState<Phase>('idle');
  const playedRef = useRef(false);

  useEffect(() => {
    if (!visible) {
      playedRef.current = false;
      setPhase('idle');
      return;
    }
    if (playedRef.current) return;
    playedRef.current = true;

    const timers: number[] = [];
    setPhase('q');
    timers.push(window.setTimeout(() => setPhase('cloud'), Q_HOLD));
    const dropAt = Q_HOLD + REVEAL_SPAN + HOLD_AFTER;
    timers.push(window.setTimeout(() => setPhase('drop'), dropAt));
    timers.push(window.setTimeout(() => setPhase('end'), dropAt + DROP_SETTLE));
    return () => timers.forEach(clearTimeout);
  }, [visible]);

  const cloudVisible = phase === 'cloud' || phase === 'drop';

  return (
    <div
      className={`fixed inset-0 z-30 overflow-hidden transition-opacity duration-500 ${visible ? 'opacity-100' : 'pointer-events-none opacity-0'}`}
    >
      {/* ambient wash */}
      <div className="pointer-events-none absolute inset-0 bg-grid opacity-20" />
      <div
        className="pointer-events-none absolute inset-0"
        style={{ background: 'radial-gradient(ellipse at 50% 42%, rgba(0,243,255,0.07) 0%, transparent 60%)' }}
      />

      {/* 1 — opening line */}
      <div
        className={`pointer-events-none absolute inset-0 z-10 flex items-center justify-center px-6 transition-opacity duration-700 ${phase === 'q' ? 'opacity-100' : 'opacity-0'}`}
      >
        <h2 className="max-w-[20rem] text-center text-[2rem] font-semibold italic leading-[1.2] text-white sm:max-w-none sm:text-[3rem]">
          Why You Quit That <span className="text-neon-cyan">Book</span>?
        </h2>
      </div>

      {/* 2/3 — word-cloud of avatar bubbles → matter-js fall */}
      <div
        className={`absolute inset-0 transition-opacity duration-700 ${cloudVisible ? 'opacity-100' : 'opacity-0'} ${phase === 'end' ? 'opacity-0' : ''}`}
      >
        <FallingText
          items={ITEMS}
          positions={SCATTER}
          revealed={cloudVisible}
          start={phase === 'drop'}
          gravity={1}
          bounciness={0.36}
          scatter={0.55}
          stagger={0.07}
          order="random"
          draggable
          cursorPush={0.6}
        />
      </div>

      {/* 4 — closing line */}
      <div
        className={`pointer-events-none absolute inset-0 z-10 flex items-center justify-center px-6 transition-opacity duration-700 ${phase === 'end' ? 'opacity-100' : 'opacity-0'}`}
      >
        <h2 className="max-w-[26rem] text-center text-[1.7rem] font-semibold italic leading-[1.25] text-white sm:max-w-[48rem] sm:text-[2.6rem]">
          What If You Can <span className="text-neon-cyan">Finish and Truly Understand</span> That Book Now
        </h2>
      </div>

      <button
        type="button"
        onClick={onNext}
        aria-label="Next"
        className={`absolute bottom-7 left-1/2 z-20 -translate-x-1/2 animate-bounce text-neon-cyan transition-opacity duration-500 hover:opacity-100 ${phase === 'end' ? 'opacity-60' : 'opacity-0 pointer-events-none'}`}
        style={{ filter: 'drop-shadow(0 0 8px rgba(0,243,255,0.5))' }}
      >
        <ChevronDown size={22} strokeWidth={1.5} />
      </button>
    </div>
  );
}
