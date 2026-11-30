import React, { useEffect, useRef } from 'react';

// ─────────────────────────────────────────────────────────────────────────────
// ShaderCard — a content card with a luminous flame rising behind it (WebGL fbm
// fire, neon blue), seen through a frosted-glass panel, on a 3D card that tilts
// toward the pointer. Content sits sharp above the glass; the flame animates only
// while on screen. Cards stretch to equal height in their grid row.
// ─────────────────────────────────────────────────────────────────────────────

const NEON_BLUE: [number, number, number] = [0, 0.953, 1]; // #00f3ff

const VERT = `attribute vec2 p; void main(){ gl_Position = vec4(p, 0.0, 1.0); }`;

const FRAG = `
precision highp float;
uniform float iTime;
uniform vec2 iResolution;
uniform vec3 uColor;
uniform float uSeed;
uniform float uDensity;

float hash(vec2 p){ return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float noise(vec2 p){
  vec2 i = floor(p), f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i + vec2(0.0, 0.0)), hash(i + vec2(1.0, 0.0)), u.x),
             mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), u.x), u.y);
}
float fbm(vec2 p){
  float v = 0.0, a = 0.55;
  for (int i = 0; i < 5; i++){ v += a * noise(p); p *= 2.0; a *= 0.5; }
  return v;
}
void main(){
  vec2 uv = gl_FragCoord.xy / iResolution.xy;
  float dir = uSeed > 0.5 ? -1.0 : 1.0;           // opposite drift between the two cards
  vec2 off = vec2(uSeed * 13.7, uSeed * 7.3);     // different cloud pattern per card
  // Domain-warped fbm cloud that DRIFTS across the WHOLE card (not just the top edge).
  vec2 q = vec2(fbm(uv * 2.0 + off + vec2(0.0, dir * iTime * 0.05)),
                fbm(uv * 2.0 + off + vec2(5.2, dir * iTime * 0.04)));
  float cloud = fbm(uv * 2.4 + q * 0.9 + off + vec2(dir * iTime * 0.03, -dir * iTime * 0.045));
  // Density: higher uDensity → lower threshold → more of the card is lit (Pro denser, Plus sparser).
  float lo = mix(0.46, 0.26, clamp(uDensity, 0.0, 1.0));
  cloud = smoothstep(lo, 0.90, cloud);
  // Whole card stays lit, only slightly stronger toward the top.
  float g = clamp(cloud * mix(0.62, 1.0, uv.y), 0.0, 1.0);
  vec3 col = uColor * g * 1.15;
  gl_FragColor = vec4(col, g * 0.92);
}
`;

/** The drifting fbm smoke canvas on its own — fills its parent; used by ShaderCard and reusable
 *  anywhere the pricing-card backdrop is wanted (e.g. the landing CTA screen frame). */
export const ShaderSmoke: React.FC<{ color?: [number, number, number]; seed?: number; density?: number; className?: string }> = ({
  color = NEON_BLUE, seed = 0, density = 0.7, className = 'absolute inset-0 h-full w-full',
}) => {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const colorRef = useRef(color); colorRef.current = color;
  const seedRef = useRef(seed); seedRef.current = seed;
  const densityRef = useRef(density); densityRef.current = density;

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const gl = canvas.getContext('webgl', { alpha: true, premultipliedAlpha: false, antialias: false });
    if (!gl) return;

    const compile = (type: number, src: string) => {
      const s = gl.createShader(type)!;
      gl.shaderSource(s, src);
      gl.compileShader(s);
      return s;
    };
    const prog = gl.createProgram()!;
    gl.attachShader(prog, compile(gl.VERTEX_SHADER, VERT));
    gl.attachShader(prog, compile(gl.FRAGMENT_SHADER, FRAG));
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) return;
    gl.useProgram(prog);

    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    const loc = gl.getAttribLocation(prog, 'p');
    gl.enableVertexAttribArray(loc);
    gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);

    const uTime = gl.getUniformLocation(prog, 'iTime');
    const uRes = gl.getUniformLocation(prog, 'iResolution');
    const uColor = gl.getUniformLocation(prog, 'uColor');
    const uSeed = gl.getUniformLocation(prog, 'uSeed');
    const uDensity = gl.getUniformLocation(prog, 'uDensity');

    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE);

    const resize = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const w = Math.max(1, canvas.clientWidth);
      const h = Math.max(1, canvas.clientHeight);
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
      gl.viewport(0, 0, canvas.width, canvas.height);
    };
    const ro = new ResizeObserver(resize);
    ro.observe(canvas);
    resize();

    const start = performance.now();
    let raf = 0;
    let visible = true;
    const render = () => {
      raf = 0;
      if (!visible) return;
      gl.uniform1f(uTime, (performance.now() - start) / 1000);
      gl.uniform2f(uRes, canvas.width, canvas.height);
      const c = colorRef.current;
      gl.uniform3f(uColor, c[0], c[1], c[2]);
      gl.uniform1f(uSeed, seedRef.current);
      gl.uniform1f(uDensity, densityRef.current);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      raf = requestAnimationFrame(render);
    };
    const io = new IntersectionObserver((entries) => {
      visible = entries[0]?.isIntersecting ?? true;
      if (visible && !raf) raf = requestAnimationFrame(render);
    });
    io.observe(canvas);
    raf = requestAnimationFrame(render);

    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
      io.disconnect();
      const ext = gl.getExtension('WEBGL_lose_context');
      ext?.loseContext();
    };
  }, []);

  return <canvas ref={canvasRef} aria-hidden className={className} />;
};

interface ShaderCardProps {
  children: React.ReactNode;
  className?: string;
  color?: [number, number, number];
  /** Render the flame shader behind the surface (false = plain card). */
  flame?: boolean;
  /** 'glass' = frosted-glass card (sync page); 'stage' = solid dark card with the shader behind the
   *  content, a top hairline and a cursor glare (React Bits GenAI pricing style). */
  surface?: 'glass' | 'stage';
  /** Per-card cloud variant: seed flips drift direction + offsets the pattern (so two cards differ). */
  seed?: number;
  /** 0..1 cloud density (higher = denser/more of the card lit). */
  density?: number;
}

const ShaderCard: React.FC<ShaderCardProps> = ({ children, className = '', color = NEON_BLUE, flame = true, surface = 'glass', seed = 0, density = 0.7 }) => {
  const cardRef = useRef<HTMLDivElement>(null);

  const MAX_TILT = 9;
  const onMove = (e: React.PointerEvent) => {
    const el = cardRef.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    const px = (e.clientX - r.left) / r.width;
    const py = (e.clientY - r.top) / r.height;
    el.style.transform = `rotateX(${((0.5 - py) * MAX_TILT).toFixed(2)}deg) rotateY(${((px - 0.5) * MAX_TILT).toFixed(2)}deg)`;
    el.style.setProperty('--mx', `${(px * 100).toFixed(1)}%`);
    el.style.setProperty('--my', `${(py * 100).toFixed(1)}%`);
    el.style.setProperty('--glare-x', `${(px * 100).toFixed(1)}%`);
    el.style.setProperty('--glare-y', `${(py * 100).toFixed(1)}%`);
    el.style.setProperty('--glare', '1');
  };
  const onLeave = () => {
    const el = cardRef.current;
    if (!el) return;
    el.style.transform = 'rotateX(0deg) rotateY(0deg)';
    el.style.setProperty('--glare', '0');
  };

  if (surface === 'stage') {
    // React Bits GenAI pricing style: solid dark card, the shader sits on a base layer BEHIND the content
    // (no frosted glass), a top hairline, and a cursor-tracked white glare. Content/features are grid rows.
    return (
      <div className={`group h-full [perspective:1100px] ${className}`} onPointerMove={onMove} onPointerLeave={onLeave}>
        <div
          ref={cardRef}
          className="relative h-full overflow-hidden rounded-[28px] border border-white/10 bg-[#0a0e17] p-7 text-white shadow-[0_24px_60px_-24px_rgba(0,0,0,0.7)] transition-transform duration-300 ease-out will-change-transform sm:p-8"
        >
          {/* template card: the cloudy glow is a <canvas> (fbm shader, neon-blue) on a dark base layer */}
          {flame && (
            <div aria-hidden className="pointer-events-none absolute inset-0 z-0 bg-[#060b12]">
              <ShaderSmoke color={color} seed={seed} density={density} />
            </div>
          )}
          {/* top hairline (template: accent gradient strip) */}
          <span aria-hidden className="pointer-events-none absolute inset-x-8 top-0 z-20 h-px bg-gradient-to-r from-transparent via-neon-cyan/70 to-transparent" />
          {/* cursor glare */}
          <span
            aria-hidden
            className="pointer-events-none absolute inset-0 z-20 rounded-[inherit] transition-opacity duration-300"
            style={{ opacity: 'var(--glare,0)' as any, background: 'radial-gradient(360px circle at var(--glare-x,50%) var(--glare-y,50%), rgba(255,255,255,0.10), transparent 62%)' }}
          />
          {/* content + features (grid rows) */}
          <div className="relative z-10 grid h-full content-start gap-6 sm:max-lg:grid-cols-2 sm:max-lg:gap-10">{children}</div>
        </div>
      </div>
    );
  }

  return (
    <div className={`group h-full [perspective:1100px] ${className}`} onPointerMove={onMove} onPointerLeave={onLeave}>
      <div
        ref={cardRef}
        className="relative flex h-full flex-col overflow-hidden rounded-2xl border border-white/10 bg-[#0b0e15]/60 shadow-[0_20px_50px_-20px_rgba(0,0,0,0.8)] transition-transform duration-300 ease-out will-change-transform"
      >
        {/* luminous flame */}
        {flame && <ShaderSmoke color={color} seed={seed} density={density} className="pointer-events-none absolute inset-0 z-0 h-full w-full" />}
        {/* frosted glass over the flame */}
        <div className="pointer-events-none absolute inset-0 z-10 bg-white/[0.045] backdrop-blur-md" />
        {/* top sheen + inner highlight so it reads as glass */}
        <div className="pointer-events-none absolute inset-0 z-10 rounded-2xl" style={{ boxShadow: 'inset 0 1px 0 rgba(255,255,255,0.14), inset 0 0 40px rgba(0,243,255,0.05)' }} />
        {/* cursor-follow neon highlight */}
        <div
          className="pointer-events-none absolute inset-0 z-10 opacity-0 transition-opacity duration-300 group-hover:opacity-100"
          style={{ background: 'radial-gradient(220px circle at var(--mx,50%) var(--my,50%), rgba(0,243,255,0.16), transparent 60%)' }}
        />
        {/* content */}
        <div className="relative z-20 flex flex-1 flex-col p-6 text-left">{children}</div>
      </div>
    </div>
  );
};

export default ShaderCard;
