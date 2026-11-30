/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './index.tsx', './App.tsx', './components/**/*.{ts,tsx}'],
  // Dynamic `text-${plan.color}` classes in PricingModal aren't statically scannable.
  safelist: ['text-zinc-400', 'text-amber-400', 'text-[#00f3ff]'],
  theme: {
    extend: {
      // THEME SYSTEM: every token reads a CSS variable set per [data-theme] in index.css
      // (cyber / paper / sepia / midnight). The `neon` accents are the theme's highlight
      // SLOTS — fixed semantic uses (neon-red errors/STOP/player title, amber warnings,
      // emerald success) bind to the THEME, never to the user's Highlight_Hue selection.
      colors: {
        neon: {
          cyan: 'rgb(var(--neon-cyan-rgb) / <alpha-value>)',
          red: 'rgb(var(--neon-red-rgb) / <alpha-value>)',
          pink: 'rgb(var(--neon-pink-rgb) / <alpha-value>)',
          violet: 'rgb(var(--neon-violet-rgb) / <alpha-value>)',
          amber: 'rgb(var(--neon-amber-rgb) / <alpha-value>)',
          yellow: 'rgb(var(--neon-yellow-rgb) / <alpha-value>)',
        },
        // backgrounds: bg-void-0 (deepest) → bg-void-2
        void: {
          0: 'rgb(var(--void-0-rgb) / <alpha-value>)',
          1: 'rgb(var(--void-1-rgb) / <alpha-value>)',
          2: 'rgb(var(--void-2-rgb) / <alpha-value>)',
        },
        surface: 'rgb(var(--surface-rgb) / <alpha-value>)',
        // text: text-fg-hi / text-fg-mid / text-fg-dim (dim passes 4.5:1 on the theme bg)
        fg: {
          hi: 'rgb(var(--fg-hi-rgb) / <alpha-value>)',
          mid: 'rgb(var(--fg-mid-rgb) / <alpha-value>)',
          dim: 'rgb(var(--fg-dim-rgb) / <alpha-value>)',
        },
        edge: 'rgb(var(--neon-cyan-rgb) / 0.15)',
        // Neutral scale: themed (dark themes = zinc/slate defaults; light themes = inverted)
        // so the pervasive text-zinc-*/bg-zinc-*/border-zinc-* stays legible per theme.
        zinc: {
          50: 'rgb(var(--z-50-rgb) / <alpha-value>)',
          100: 'rgb(var(--z-100-rgb) / <alpha-value>)',
          200: 'rgb(var(--z-200-rgb) / <alpha-value>)',
          300: 'rgb(var(--z-300-rgb) / <alpha-value>)',
          400: 'rgb(var(--z-400-rgb) / <alpha-value>)',
          500: 'rgb(var(--z-500-rgb) / <alpha-value>)',
          600: 'rgb(var(--z-600-rgb) / <alpha-value>)',
          700: 'rgb(var(--z-700-rgb) / <alpha-value>)',
          800: 'rgb(var(--z-800-rgb) / <alpha-value>)',
          900: 'rgb(var(--z-900-rgb) / <alpha-value>)',
          950: 'rgb(var(--z-950-rgb) / <alpha-value>)',
        },
        // Highlight-slot aliases used by highlight/success + warning utilities.
        emerald: {
          400: 'rgb(var(--slot-green-rgb) / <alpha-value>)',
          500: 'rgb(var(--slot-green5-rgb) / <alpha-value>)',
        },
        amber: {
          400: 'rgb(var(--neon-amber-rgb) / <alpha-value>)',
          500: 'rgb(var(--slot-amber5-rgb) / <alpha-value>)',
        },
        violet: {
          400: 'rgb(var(--neon-violet-rgb) / <alpha-value>)',
        },
      },
      // Glow scale — accent-tinted via theme vars (ambient = panel halo, sm/cyan = resting
      // interactive, press = active/pressed, lg = hover lift, red = danger).
      boxShadow: {
        'glow-ambient': '0 0 15px rgb(var(--neon-cyan-rgb) / 0.05)',
        'glow-sm': '0 0 10px rgb(var(--neon-cyan-rgb) / 0.30)',
        'glow-cyan': '0 0 15px rgb(var(--neon-cyan-rgb) / 0.30)',
        'glow-press': '0 0 20px rgb(var(--neon-cyan-rgb) / 0.60)',
        'glow-lg': '0 0 30px rgb(var(--neon-cyan-rgb) / 0.30)',
        'glow-red': '0 0 12px rgb(var(--neon-red-rgb) / 0.80)',
      },
    },
  },
  plugins: [],
};
