import React, { useEffect, useMemo, useRef } from 'react';
import Matter from 'matter-js';

// ─────────────────────────────────────────────────────────────────────────────
// FallingText (React Bits) — matter-js physics, adapted so each falling piece is
// an avatar bubble laid out like a word cloud. Faithful to the React Bits engine
// design: pieces start static at their rendered position, are released on a
// stagger, pile at the floor with bounce/friction, knock loose whatever they
// land on, and can be dragged / swiped around. Reveal + fall are controlled by
// props so a timed intro can drive the sequence.
// ─────────────────────────────────────────────────────────────────────────────

export type FallingPiece = { avatar: string; text: string; highlight?: boolean };

type Order = 'random' | 'sequence' | 'center' | 'together';

export interface FallingTextProps {
  items: FallingPiece[];
  /** Word-cloud anchors (top-left) in container %. One per item. */
  positions: { l: number; t: number; s?: number }[];
  /** Staggered fade-in of the bubbles at their scatter spots. */
  revealed?: boolean;
  /** Begin the physics fall. */
  start?: boolean;
  gravity?: number;
  bounciness?: number;
  scatter?: number;
  stagger?: number;
  order?: Order;
  draggable?: boolean;
  mouseConstraintStiffness?: number;
  cursorPush?: number;
  restoreDelay?: number;
  fontSize?: string;
  accentColor?: string;
  className?: string;
  style?: React.CSSProperties;
}

const STEP = 1000 / 120;
const WALL = 400;
const clamp = (v: number, min: number, max: number) => Math.min(max, Math.max(min, v));

interface PieceState {
  element: HTMLElement;
  body: Matter.Body;
  w: number;
  h: number;
  x0: number;
  y0: number;
  px: number;
  py: number;
  pa: number;
  dx: number;
  dy: number;
  da: number;
  at: number;
  released: boolean;
  knocked?: boolean;
}

const FallingText: React.FC<FallingTextProps> = ({
  items,
  positions,
  revealed = false,
  start = false,
  gravity = 1,
  bounciness = 0.32,
  scatter = 0.5,
  stagger = 0.06,
  order = 'random',
  draggable = true,
  mouseConstraintStiffness = 0.2,
  cursorPush = 0.5,
  restoreDelay = 0,
  fontSize = '13px',
  accentColor = '#00f3ff',
  className = '',
  style,
}) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const blockRef = useRef<HTMLDivElement>(null);
  const fallRef = useRef<() => void>(() => {});

  const settings = { gravity, bounciness, scatter, stagger, order, draggable, mouseConstraintStiffness, cursorPush, restoreDelay };
  const settingsRef = useRef(settings);
  settingsRef.current = settings;

  // Bubbles are memoised so React never rewrites their styles after mount — the
  // physics loop owns their transforms imperatively; a parent re-render must not
  // fight it. Reveal is driven by a CSS class on the container (opacity only).
  const bubbles = useMemo(
    () =>
      items.map((it, i) => {
        const pos = positions[i] || { l: 50, t: 20 };
        return (
          <div
            key={i}
            data-piece
            className="ft-piece"
            style={{ left: `${pos.l}%`, top: `${pos.t}%`, animationDelay: `${i * 0.42}s`, transform: `scale(${pos.s ?? 1})` }}
          >
            <img
              src={it.avatar}
              alt=""
              loading="eager"
              referrerPolicy="no-referrer"
              className="ft-avatar"
              draggable={false}
            />
            <span className={`ft-bubble${it.highlight ? ' ft-hl' : ''}`}>{it.text}</span>
          </div>
        );
      }),
    [items, positions]
  );

  useEffect(() => {
    const container = containerRef.current;
    const block = blockRef.current;
    if (!container || !block) return;
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    let phase: 'idle' | 'falling' = 'idle';
    let engine: Matter.Engine | null = null;
    let pieces: PieceState[] = [];
    let walls: Matter.Body[] = [];
    let drag: { constraint: Matter.Constraint; id: number } | null = null;
    let raf = 0;
    let last = 0;
    let clock = 0;
    let accumulator = 0;
    let visible = true;
    let lastBounciness = -1;
    const pointer = { x: 0, y: 0, vx: 0, vy: 0, time: 0 };

    const localPoint = (e: PointerEvent) => {
      const box = container.getBoundingClientRect();
      return { x: e.clientX - box.left - container.clientLeft, y: e.clientY - box.top - container.clientTop };
    };

    const placeWalls = () => {
      if (!engine) return;
      const w = container.clientWidth;
      const h = container.clientHeight;
      const [floor, left, right, ceiling] = walls;
      Matter.Body.setPosition(floor, { x: w / 2, y: h + WALL / 2 });
      Matter.Body.setPosition(left, { x: -WALL / 2, y: h / 2 });
      Matter.Body.setPosition(right, { x: w + WALL / 2, y: h / 2 });
      Matter.Body.setPosition(ceiling, { x: w / 2, y: -WALL / 2 });
    };

    const draw = (alpha: number) => {
      for (const p of pieces) {
        const { body } = p;
        const x = p.px + (body.position.x - p.px) * alpha;
        const y = p.py + (body.position.y - p.py) * alpha;
        const angle = p.pa + (body.angle - p.pa) * alpha;
        if (Math.abs(x - p.dx) < 0.01 && Math.abs(y - p.dy) < 0.01 && Math.abs(angle - p.da) < 0.0001) continue;
        p.dx = x;
        p.dy = y;
        p.da = angle;
        p.element.style.transform = `translate3d(${(x - p.w / 2).toFixed(2)}px, ${(y - p.h / 2).toFixed(2)}px, 0) rotate(${angle.toFixed(4)}rad)`;
      }
    };

    const release = (p: PieceState) => {
      const s = settingsRef.current;
      p.released = true;
      Matter.Body.setStatic(p.body, false);
      Matter.Sleeping.set(p.body, false);
      const kick = clamp(s.scatter, 0, 1) * (p.knocked ? 0.4 : 1);
      Matter.Body.setVelocity(p.body, { x: (Math.random() - 0.5) * 6 * kick, y: -Math.random() * 2.5 * kick });
      Matter.Body.setAngularVelocity(p.body, (Math.random() - 0.5) * 0.12 * kick);
    };

    const frame = (now: number) => {
      raf = 0;
      if (!engine || !visible) return;
      const dt = Math.min(0.05, last ? (now - last) / 1000 : 1 / 60);
      last = now;
      clock += dt;
      const s = settingsRef.current;
      engine.gravity.y = clamp(s.gravity, -3, 4) * 1.4;
      const bounce = clamp(s.bounciness, 0, 1);
      if (bounce !== lastBounciness) {
        lastBounciness = bounce;
        pieces.forEach((p) => (p.body.restitution = bounce));
      }
      for (const p of pieces) if (!p.released && (clock >= p.at || p.knocked)) release(p);
      accumulator += dt * 1000;
      while (accumulator >= STEP) {
        for (const p of pieces) {
          p.px = p.body.position.x;
          p.py = p.body.position.y;
          p.pa = p.body.angle;
        }
        Matter.Engine.update(engine, STEP);
        accumulator -= STEP;
      }
      draw(accumulator / STEP);
      raf = requestAnimationFrame(frame);
    };

    const wake = () => {
      if (!raf && engine && visible) {
        last = 0;
        raf = requestAnimationFrame(frame);
      }
    };

    const fall = () => {
      if (phase !== 'idle' || reduced) return;
      const elements = [...block.querySelectorAll<HTMLElement>('[data-piece]')];
      if (!elements.length) return;
      const s = settingsRef.current;
      const box = container.getBoundingClientRect();
      const originX = box.left + container.clientLeft;
      const originY = box.top + container.clientTop;
      // Measure every rect FIRST (one pass) before mutating any layout — a
      // measure-then-detach interleave thrashes layout and skews positions left.
      const rects = elements.map((el) => {
        const r = el.getBoundingClientRect();
        return { x: r.left - originX, y: r.top - originY, w: r.width, h: r.height };
      });
      block.style.minHeight = `${block.offsetHeight}px`;

      const world = Matter.Engine.create({ enableSleeping: true, positionIterations: 10, velocityIterations: 8 });
      world.gravity.y = clamp(s.gravity, -3, 4) * 1.4;
      walls = [
        Matter.Bodies.rectangle(0, 0, 10000, WALL, { isStatic: true, friction: 0.8 }),
        Matter.Bodies.rectangle(0, 0, WALL, 10000, { isStatic: true, friction: 0.3 }),
        Matter.Bodies.rectangle(0, 0, WALL, 10000, { isStatic: true, friction: 0.3 }),
        Matter.Bodies.rectangle(0, 0, 10000, WALL, { isStatic: true, friction: 0.3 }),
      ];

      const count = rects.length;
      const center = rects.reduce((sum, r) => sum + r.x + r.w / 2, 0) / count;
      const span = Math.max(1, ...rects.map((r) => Math.abs(r.x + r.w / 2 - center)));
      const shuffled = rects.map((_, i) => i).sort(() => Math.random() - 0.5);

      pieces = elements.map((el, i) => {
        const r = rects[i];
        const radius = Math.max(0, Math.min(r.h * 0.4, r.w / 2 - 1, r.h / 2 - 1));
        const body = Matter.Bodies.rectangle(r.x + r.w / 2, r.y + r.h / 2, Math.max(2, r.w - 1), Math.max(2, r.h - 1), {
          chamfer: radius > 0.5 ? { radius } : undefined,
          restitution: clamp(s.bounciness, 0, 1),
          friction: 0.4,
          frictionStatic: 0.8,
          frictionAir: 0.012,
          density: 0.0015,
          slop: 0.02,
        });
        Matter.Body.setStatic(body, true);
        const rank =
          s.order === 'random'
            ? shuffled.indexOf(i)
            : s.order === 'center'
              ? (Math.abs(r.x + r.w / 2 - center) / span) * (count - 1)
              : i;
        el.style.position = 'absolute';
        el.style.left = '0';
        el.style.top = '0';
        el.style.width = `${r.w}px`;
        el.style.height = `${r.h}px`;
        el.style.margin = '0';
        el.style.transform = `translate3d(${r.x}px, ${r.y}px, 0)`;
        return {
          element: el,
          body,
          w: r.w,
          h: r.h,
          x0: r.x,
          y0: r.y,
          px: body.position.x,
          py: body.position.y,
          pa: 0,
          dx: body.position.x,
          dy: body.position.y,
          da: 0,
          at: s.order === 'together' ? 0 : rank * Math.max(0, s.stagger),
          released: false,
        };
      });

      Matter.Composite.add(world.world, [...walls, ...pieces.map((p) => p.body)]);

      const byBody = new Map(pieces.map((p) => [p.body, p]));
      Matter.Events.on(world, 'collisionStart', (ev) => {
        const down = Math.sign(world.gravity.y) || 1;
        for (const pair of ev.pairs) {
          const a = byBody.get(pair.bodyA);
          const b = byBody.get(pair.bodyB);
          if (!a || !b || a.released === b.released) continue;
          const [moving, still] = a.released ? [a, b] : [b, a];
          if ((still.body.position.y - moving.body.position.y) * down > still.h * 0.25) still.knocked = true;
        }
      });

      engine = world;
      placeWalls();
      phase = 'falling';
      container.dataset.phase = 'falling';
      clock = 0;
      accumulator = 0;
      lastBounciness = clamp(s.bounciness, 0, 1);
      wake();
    };
    fallRef.current = fall;

    // ── pointer interaction (drag + cursor swipe) ──
    const onDown = (e: PointerEvent) => {
      const s = settingsRef.current;
      if (!engine || phase !== 'falling' || !s.draggable || (e.pointerType === 'mouse' && e.button !== 0)) return;
      const point = localPoint(e);
      const bodies = pieces.filter((p) => p.released).map((p) => p.body);
      const hit = Matter.Query.point(bodies, point)[0];
      if (!hit) return;
      e.preventDefault();
      container.setPointerCapture?.(e.pointerId);
      Matter.Sleeping.set(hit, false);
      const constraint = Matter.Constraint.create({
        pointA: point,
        bodyB: hit,
        pointB: { x: point.x - hit.position.x, y: point.y - hit.position.y },
        stiffness: clamp(s.mouseConstraintStiffness, 0.01, 1),
        damping: 0.08,
        length: 0,
      });
      Matter.Composite.add(engine.world, constraint);
      drag = { constraint, id: e.pointerId };
      container.dataset.dragging = '';
      wake();
    };

    const onMove = (e: PointerEvent) => {
      if (phase !== 'falling' || !engine) return;
      const point = localPoint(e);
      const now = performance.now();
      const dt = Math.max(1, now - pointer.time);
      if (pointer.time && dt < 120) {
        const blend = Math.min(1, dt / 40);
        pointer.vx += ((point.x - pointer.x) / dt - pointer.vx) * blend;
        pointer.vy += ((point.y - pointer.y) / dt - pointer.vy) * blend;
      } else {
        pointer.vx = 0;
        pointer.vy = 0;
      }
      pointer.x = point.x;
      pointer.y = point.y;
      pointer.time = now;
      if (drag && e.pointerId === drag.id) {
        (drag.constraint as any).pointA = point;
        wake();
        return;
      }
      const s = settingsRef.current;
      const push = clamp(s.cursorPush, 0, 2);
      const speed = Math.hypot(pointer.vx, pointer.vy);
      if (!push || speed < 0.35) return;
      let touched = false;
      for (const p of pieces) {
        if (!p.released) continue;
        const { body } = p;
        const reach = Math.max(p.w, p.h) / 2 + 18;
        const distance = Math.hypot(body.position.x - point.x, body.position.y - point.y);
        if (distance < reach) {
          const nudge = (push * speed) / Math.max(distance, 8);
          Matter.Body.applyForce(body, body.position, {
            x: pointer.vx * nudge * body.mass * 0.0009,
            y: pointer.vy * nudge * body.mass * 0.0009,
          });
          touched = true;
        }
      }
      if (touched) wake();
    };

    const onUp = (e: PointerEvent) => {
      if (drag && e.pointerId === drag.id) {
        const body = (drag.constraint as any).bodyB as Matter.Body;
        if (engine) Matter.Composite.remove(engine.world, drag.constraint);
        if (body) Matter.Body.setVelocity(body, { x: clamp(pointer.vx, -25, 25), y: clamp(pointer.vy, -25, 25) });
        drag = null;
        delete container.dataset.dragging;
      }
      container.releasePointerCapture?.(e.pointerId);
    };

    const vo = new IntersectionObserver((entries) => {
      visible = entries[0]?.isIntersecting ?? true;
      if (visible) wake();
    });
    vo.observe(container);
    const ro = new ResizeObserver(() => placeWalls());
    ro.observe(container);
    container.addEventListener('pointerdown', onDown);
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);

    return () => {
      cancelAnimationFrame(raf);
      vo.disconnect();
      ro.disconnect();
      container.removeEventListener('pointerdown', onDown);
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      if (engine) {
        Matter.Composite.clear(engine.world, false);
        Matter.Engine.clear(engine);
      }
      fallRef.current = () => {};
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // manual trigger
  useEffect(() => {
    if (start) fallRef.current();
  }, [start]);

  return (
    <div
      ref={containerRef}
      className={`ft-container${revealed ? ' ft-revealed' : ''} ${className}`}
      style={{ ['--ft-accent' as any]: accentColor, ['--ft-font' as any]: fontSize, ...style }}
    >
      <style>{FALLING_CSS}</style>
      <div ref={blockRef} className="ft-block">
        {bubbles}
      </div>
    </div>
  );
};

export default FallingText;

const FALLING_CSS = `
.ft-container { position: absolute; inset: 0; overflow: hidden; touch-action: none; }
.ft-block { position: absolute; inset: 0; }
.ft-piece {
  position: absolute;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 5px 14px 5px 5px;
  max-width: 340px;
  border-radius: 20px;
  border: 1px solid rgba(255,255,255,0.08);
  background: #0c0f16;
  box-shadow: 0 6px 18px -8px rgba(0,0,0,0.8);
  opacity: 0;
  will-change: transform, opacity;
  cursor: grab;
  transform-origin: center;
}
.ft-container[data-dragging] .ft-piece { cursor: grabbing; }
.ft-revealed .ft-piece { animation: ft-pop 0.5s cubic-bezier(0.22,1,0.36,1) forwards; }
@keyframes ft-pop { from { opacity: 0; } to { opacity: 1; } }
.ft-avatar {
  width: 30px; height: 30px; flex: 0 0 auto;
  border-radius: 9999px; object-fit: cover;
  border: 1px solid var(--ft-accent);
  box-shadow: 0 0 0 2px rgba(0,243,255,0.12);
  user-select: none; -webkit-user-drag: none;
}
.ft-bubble {
  font-size: var(--ft-font);
  line-height: 1.3;
  color: #d4d4d8;
  white-space: normal;
  display: -webkit-box;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
  overflow: hidden;
}
.ft-hl { color: var(--ft-accent); }
`;
