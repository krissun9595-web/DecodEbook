// Canvas painters (visualizers / particle fields) can't use Tailwind classes — they fill
// pixels. These helpers thread the interface theme into those fills:
//  - canvasFade(alpha): the per-frame trail fill = the theme's deepest background
//    (--void-0-rgb), so the "fade to black" becomes fade-to-paper on light themes.
//  - vizL(lightness%): particle/wave HSL lightness — bright (neon) on dark themes,
//    darkened on light themes so the particles stay visible on white/sepia.
// Caches are keyed by the ACTIVE theme (not a time TTL) so a theme switch invalidates
// them instantly — a TTL left the player canvas painting the OLD theme's background for
// up to a second after switching (visible lag).
const themeKey = (): string => (typeof document !== 'undefined' && document.documentElement.dataset.theme) || 'cyber';
let _fadeCache = { k: '', rgb: '2 4 8' };

const themeRgb = (): string => {
  const k = themeKey();
  if (_fadeCache.k !== k) {
    try {
      const v = getComputedStyle(document.documentElement).getPropertyValue('--void-0-rgb').trim();
      _fadeCache = { k, rgb: v || '2 4 8' };
    } catch { _fadeCache.k = k; }
  }
  return _fadeCache.rgb;
};

export const canvasFade = (alpha: number): string =>
  `rgba(${themeRgb().split(/\s+/).join(',')}, ${alpha})`;

// The trail fade overwrites old pixels slowly (~1s at alpha 0.2) — after a theme switch that
// reads as the player background "lagging". Returns a FULLY OPAQUE fill for the first frame a
// given canvas draws under a new theme, so the background flips instantly.
const _ctxTheme = new WeakMap<object, string>();
export const canvasFadeFor = (ctx: object, alpha: number): string => {
  const k = themeKey();
  if (_ctxTheme.get(ctx) !== k) { _ctxTheme.set(ctx, k); return `rgba(${themeRgb().split(/\s+/).join(',')}, 1)`; }
  return canvasFade(alpha);
};

export const isLightTheme = (): boolean => {
  const t = typeof document !== 'undefined' ? document.documentElement.dataset.theme : undefined;
  return t === 'paper' || t === 'sepia';
};

export const vizL = (lightness: number): number =>
  isLightTheme() ? Math.round(lightness * 0.45) : lightness;

// The visualizers' wave/bar/particle hues were hardcoded to the cyan family (180–220°).
// Derive the BASE hue + saturation from the theme's accent (--neon-cyan slot) instead, so
// each theme gets its own visualizer tint (cyber ≈ unchanged, paper deep blue, sepia muted
// ink-teal, midnight ice-blue). Callers pass their original offset from the old 180° base.
let _hsl = { k: '', h: 183, s: 100 };
const accentHsl = (): { h: number; s: number } => {
  const k = themeKey();
  if (_hsl.k !== k) {
    try {
      const [r, g, b] = getComputedStyle(document.documentElement).getPropertyValue('--neon-cyan-rgb')
        .trim().split(/\s+/).map(Number).map(v => v / 255);
      const max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min;
      let h = 0;
      if (d > 0) {
        if (max === r) h = ((g - b) / d) % 6;
        else if (max === g) h = (b - r) / d + 2;
        else h = (r - g) / d + 4;
        h = Math.round(h * 60); if (h < 0) h += 360;
      }
      const l = (max + min) / 2;
      const s = d === 0 ? 0 : Math.round((d / (1 - Math.abs(2 * l - 1))) * 100);
      _hsl = { k, h, s };
    } catch { _hsl.k = k; }
  }
  return _hsl;
};
export const accentRgb = (): string => {
  try { return getComputedStyle(document.documentElement).getPropertyValue('--neon-cyan-rgb').trim().split(/\s+/).join(','); } catch { return '0,243,255'; }
};
export const vizHue = (offsetFrom180: number = 0): number => accentHsl().h + offsetFrom180;
export const vizSat = (): number => Math.max(35, Math.min(100, accentHsl().s));
