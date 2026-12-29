
import React, { useEffect } from 'react';
import { NativeSelect } from './ui/NativeSelect';
import { Globe, Sparkles, ExternalLink, Highlighter, PenLine, Type, AlignJustify, AlignLeft, MoveHorizontal, Cpu, MessageSquare, AudioLines, ImageIcon, Film, CaseSensitive, ALargeSmall, Send, Palette } from 'lucide-react';
import { CloseButton } from './ui/CloseButton';
import { Engine } from './ui/glyphs';
import { AppSettings, ThemeColor, ThemeName, themesEnabled } from '../types';
import { inkLineStyle } from '../utils/inkLine';
import type { GenMode } from '../services/gemini';

interface Props {
  isOpen: boolean;
  onClose: () => void;
  settings: AppSettings;
  onUpdate: (newSettings: AppSettings) => void;
  genMode: GenMode;
  onModeChange: (mode: GenMode) => void;
}

// Interface themes — each swatch previews its own bg/text/accent with INLINE colors
// (so the picker shows every theme's real look regardless of the active theme).
const LINEN_PREVIEW = "url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='220' height='220'%3E%3Cfilter id='h'%3E%3CfeTurbulence type='fractalNoise' baseFrequency='0.012 0.5' numOctaves='2' seed='3' stitchTiles='stitch'/%3E%3CfeColorMatrix type='saturate' values='0'/%3E%3C/filter%3E%3Crect width='220' height='220' filter='url(%23h)' opacity='0.055'/%3E%3C/svg%3E\"), url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='220' height='220'%3E%3Cfilter id='v'%3E%3CfeTurbulence type='fractalNoise' baseFrequency='0.5 0.012' numOctaves='2' seed='7' stitchTiles='stitch'/%3E%3CfeColorMatrix type='saturate' values='0'/%3E%3C/filter%3E%3Crect width='220' height='220' filter='url(%23v)' opacity='0.045'/%3E%3C/svg%3E\")";
const THEMES: { id: ThemeName; label: string; bg: string; fg: string; accent: string; tex?: string; texSize?: string }[] = [
  { id: 'cyber', label: 'Neon', bg: '#020202', fg: '#F4F4F5', accent: '#00F3FF', tex: 'linear-gradient(to right, rgba(30,41,59,0.7) 1px, transparent 1px), linear-gradient(to bottom, rgba(30,41,59,0.7) 1px, transparent 1px)', texSize: '10px 10px' },
  { id: 'midnight', label: 'Nebula', bg: '#16202F', fg: '#E2E8F0', accent: '#38BDF8', tex: 'radial-gradient(ellipse 70% 60% at 78% -8%, rgba(56,189,248,0.1), transparent 62%), radial-gradient(1.4px 1.4px at 9px 16px, rgba(226,232,240,0.7), transparent), radial-gradient(1px 1px at 46px 29px, rgba(226,232,240,0.5), transparent), radial-gradient(1.6px 1.6px at 78px 14px, rgba(165,243,252,0.6), transparent), radial-gradient(1.1px 1.1px at 29px 5px, rgba(226,232,240,0.55), transparent), radial-gradient(1.4px 1.4px at 65px 33px, rgba(167,139,250,0.45), transparent)', texSize: 'auto, 130px 130px, 130px 130px, 130px 130px, 130px 130px, 130px 130px' },
  { id: 'paper', label: 'Swiss', bg: '#FBFBFD', fg: '#111111', accent: '#005A9C', tex: LINEN_PREVIEW, texSize: '110px 110px, 110px 110px' },
  { id: 'sepia', label: 'Sepia', bg: '#F8F1DF', fg: '#241B10', accent: '#1D4E5F', tex: 'radial-gradient(ellipse 120% 100% at 50% 45%, transparent 46%, rgba(112,80,36,0.2) 100%), radial-gradient(ellipse 48% 80% at 15% 20%, rgba(139,106,52,0.18), transparent 62%), radial-gradient(ellipse 52% 90% at 86% 74%, rgba(126,92,44,0.16), transparent 60%), radial-gradient(ellipse 36% 70% at 60% 30%, rgba(146,110,56,0.12), transparent 65%)' },
];


// Per-theme highlight-slot names (hover titles follow the ACTIVE theme's palette, not cyber's).
const THEME_HUE_NAMES: Record<string, Record<ThemeColor, string>> = {
  cyber:    { indigo: 'Neon Blue',    emerald: 'Matrix Green', rose: 'Laser Red',  amber: 'Solar Amber',  violet: 'Ultra Violet', pink: 'Neural Pink', yellow: 'Cyber Yellow' },
  paper:    { indigo: 'Cobalt Blue',   emerald: 'Alpine Pine',     rose: 'Signal Red',   amber: 'Safety Orange', violet: 'Deep Plum',   pink: 'Magenta Rose', yellow: 'Mustard Yellow' },
  sepia:    { indigo: 'Prussian Blue', emerald: 'Verdigris Green', rose: 'Oxblood Red', amber: 'Burnt Sienna', violet: 'Tyrian Purple', pink: 'Faded Rose',   yellow: 'Antique Gold' },
  midnight: { indigo: 'Sirius Blue',   emerald: 'Aurora Green',    rose: 'Antares Red', amber: 'Saturn Gold',  violet: 'Nebula Violet', pink: 'Rosette Pink', yellow: 'Solar Yellow' },
};
const COLORS: { id: ThemeColor; label: string; class: string }[] = [
  { id: 'indigo', label: 'Neon Blue', class: 'bg-neon-cyan' },
  { id: 'emerald', label: 'Matrix Green', class: 'bg-emerald-500' },
  { id: 'rose', label: 'Laser Red', class: 'bg-neon-red' },
  { id: 'amber', label: 'Solar Amber', class: 'bg-amber-500' },
  { id: 'violet', label: 'Ultra Violet', class: 'bg-violet-400' },
  { id: 'pink', label: 'Neural Pink', class: 'bg-neon-pink' },
  { id: 'yellow', label: 'Cyber Yellow', class: 'bg-neon-yellow' },
];

const INK_LINES: { id: AppSettings['inkLine']; label: string; style: 'solid' | 'wavy' | 'dotted' }[] = [
  { id: 'full', label: 'Full', style: 'solid' },
  { id: 'curvy', label: 'Curvy', style: 'wavy' },
  { id: 'dotted', label: 'Dotted', style: 'dotted' },
];

const FONTS = [
    'Inter',
    'Merriweather',
    'Playfair Display',
    'Roboto Mono',
    'Open Sans',
    'Orbitron',
    'Cinzel',
    'Source Code Pro',
    'Crimson Text',
    'Lora',
    'Libre Baskerville',
    'EB Garamond',
    'Literata',
    'Spectral',
    'Noto Sans',
    'Noto Serif',
    'Noto Sans SC',
    'Noto Serif SC',
    'LXGW WenKai',
    'Ma Shan Zheng',
    'Zhi Mang Xing',
    'Noto Sans TC',
    'Noto Serif TC',
];

// (Model/provider picker arrays removed — users don't choose models; they're admin-set per
// FUNCTION_MODELS in services/gemini.ts. This was dead code and the only place provider names
// — Google / OpenAI / Anthropic / ByteDance — would have surfaced in the UI.)

const LANGUAGES = [
  'Original',
  'Arabic',
  'Chinese (Simplified)',
  'Chinese (Traditional)',
  'Dutch',
  'English',
  'French',
  'German',
  'Hindi',
  'Indonesian',
  'Italian',
  'Japanese',
  'Korean',
  'Polish',
  'Portuguese',
  'Russian',
  'Spanish',
  'Swedish',
  'Thai',
  'Turkish',
  'Vietnamese'
];

export const SettingsModal: React.FC<Props> = ({ isOpen, onClose, settings, onUpdate, genMode, onModeChange }) => {
  // The wavy ink preview embeds the color in an SVG data-URI — var() is dead there; resolve the hex.
  const accentHex = (typeof window !== 'undefined' && getComputedStyle(document.documentElement).getPropertyValue('--neon-cyan').trim()) || '#00f3ff';
  useEffect(() => {
    if (!isOpen) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  return (
    <div role="dialog" aria-modal="true" aria-label="Settings" className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-void-0/90 backdrop-blur-md animate-fade-in font-sans" onClick={onClose}>
      <div className="bg-void-1 border-x border-b border-zinc-800 rounded-lg w-full max-w-2xl h-[90dvh] shadow-[0_0_50px_rgba(0,0,0,0.8)] flex flex-col overflow-hidden animate-fade-in-up scale-in relative" onClick={e => e.stopPropagation()}>
        <div className="absolute top-0 left-0 w-full h-[2px] bg-gradient-to-r from-neon-cyan to-neon-red"></div>

        <div className="px-5 md:px-6 py-[14px] md:py-[19px] border-b border-zinc-800 flex items-center justify-between shrink-0">
          <h2 className="text-xl font-black text-fg-hi uppercase tracking-widest font-mono">System_Config</h2>
          <CloseButton onClick={onClose} />
        </div>

        <div className="flex-1 min-h-0 flex flex-col">
        <div className="flex-1 min-h-0 overflow-y-auto px-5 md:px-6 py-6 space-y-[1.6rem] custom-scrollbar">
          {/* LLM engines are admin-set per function in services/gemini.ts (FUNCTION_MODELS)
              + the media model defaults; users don't choose them. */}

          {/* Language */}
          <div className="space-y-3">
            <div className="flex items-center gap-2 text-neon-cyan mb-2">
              <Globe size={18} />
              <label className="text-xs font-bold uppercase tracking-widest font-mono">Target_Language</label>
            </div>
            <NativeSelect
              value={settings.targetLanguage}
              onChange={(e) => onUpdate({ ...settings, targetLanguage: e.target.value })}
              className="block w-full bg-void-1 border border-zinc-800 text-neon-cyan font-mono text-xs uppercase focus:border-neon-cyan outline-none rounded-sm px-3 py-2 min-h-[42px] transition-all cursor-pointer"
            >
              {LANGUAGES.map((lang) => (
                <option key={lang} value={lang}>{lang}</option>
              ))}
            </NativeSelect>
          </div>

          <section className="space-y-3" aria-labelledby="generation-mode-title">
            <h3 id="generation-mode-title" className="flex items-center gap-2 text-xs font-bold uppercase tracking-widest font-mono text-neon-cyan">
              <Sparkles size={18} /> Generation_Mode
            </h3>
            <div className="content-panel space-y-2 rounded-sm p-3 font-mono">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-bold text-neon-cyan">{genMode === 'premium' ? 'Ultra' : 'Core'}</span>
                <button
                  type="button"
                  role="switch"
                  aria-label="Ultra generation mode"
                  aria-checked={genMode === 'premium'}
                  onClick={() => onModeChange(genMode === 'premium' ? 'balanced' : 'premium')}
                  className={`relative h-4 w-8 !min-h-0 shrink-0 rounded-full transition-colors ${genMode === 'premium' ? 'bg-neon-cyan/30' : 'bg-zinc-700'}`}
                >
                  <span className={`absolute top-0.5 left-0.5 h-3 w-3 rounded-full bg-neon-cyan transition-transform ${genMode === 'premium' ? 'translate-x-4' : ''}`} />
                </button>
              </div>
              <div className="flex items-start justify-between gap-2">
                <p className="text-[10px] leading-3 text-zinc-500">
                  {genMode === 'premium' ? 'Deeper analysis with more capable models where available. May use more credits.' : 'Everyday reading with lower credit use.'}
                </p>
                <a href="/docs/core-vs-ultra" target="_blank" rel="noopener" className="flex shrink-0 items-center gap-1 text-[9px] uppercase tracking-widest text-zinc-500 transition hover:text-neon-cyan">
                  <ExternalLink size={9} /> Compare
                </a>
              </div>
            </div>
          </section>

          {/* Interface Theme — picks the background/texture AND remaps the 7 highlight slots below.
              Hidden while the prod theme launch is gated (types.ts themesEnabled). */}
          {themesEnabled() && <div className="space-y-3">
            <div className="flex items-center gap-2 text-neon-cyan mb-2">
              <Palette size={18} />
              <label className="text-xs font-bold uppercase tracking-widest font-mono">Interface_Theme</label>
            </div>
            <div className="grid grid-cols-4 gap-2">
              {THEMES.map((t) => (
                <button
                  key={t.id}
                  onClick={() => { document.documentElement.dataset.theme = t.id; onUpdate({ ...settings, theme: t.id }); }}
                  className={`!min-h-0 rounded-sm border overflow-hidden transition-all active:scale-[0.97] ${
                    (settings.theme || 'cyber') === t.id ? 'border-neon-cyan ring-1 ring-neon-cyan' : 'border-zinc-700 hover:border-zinc-500'
                  }`}
                  title={t.label}
                >
                  <div style={{ backgroundColor: t.bg, backgroundImage: t.tex, backgroundSize: t.texSize }} className="h-9 flex items-center justify-center gap-1.5">
                    <span style={{ color: t.accent }} className="font-mono text-[11px] font-bold">A</span>
                    <span style={{ color: t.fg }} className="font-mono text-[11px]">Aa</span>
                  </div>
                  <div className="text-[9px] font-mono uppercase tracking-wider py-1 text-zinc-300 bg-zinc-900 text-center">{t.label}</div>
                </button>
              ))}
            </div>
          </div>}

          {/* Highlight Color */}
          <div className="space-y-3">
             <div className="flex items-center gap-2 text-neon-cyan mb-2">
              <Highlighter size={18} />
              <label className="text-xs font-bold uppercase tracking-widest font-mono">Highlight_Hue</label>
            </div>
            <div className="flex flex-wrap gap-2 md:gap-4">
              {COLORS.map((c) => (
                <button
                  key={c.id}
                  onClick={() => onUpdate({ ...settings, highlightColor: c.id })}
                  className={`w-8 h-8 !min-h-0 aspect-square rounded-full flex items-center justify-center transition-all ${c.class} ${
                    settings.highlightColor === c.id ? 'ring-2 ring-fg-hi scale-110 shadow-[0_0_15px_currentColor]' : 'opacity-40 hover:opacity-100'
                  }`}
                  title={(THEME_HUE_NAMES[settings.theme || 'cyber'] || THEME_HUE_NAMES.cyber)[c.id]}
                />
              ))}
            </div>
          </div>

          {/* Ink Line Style */}
          <div className="space-y-3">
            <div className="flex items-center gap-2 text-neon-cyan mb-2">
              <PenLine size={18} />
              <label className="text-xs font-bold uppercase tracking-widest font-mono">Ink_Line</label>
            </div>
            <div className="flex gap-3">
              {INK_LINES.map((line) => (
                <button
                  key={line.id}
                  onClick={() => onUpdate({ ...settings, inkLine: line.id })}
                  className={`flex-1 !min-h-0 px-3 py-2 rounded-sm border text-[10px] font-mono uppercase tracking-wider transition-all ${
                    (settings.inkLine || 'full') === line.id
                      ? 'border-neon-cyan text-fg-hi bg-neon-cyan/10'
                      : 'border-zinc-800 text-zinc-500 hover:text-zinc-300 hover:border-zinc-600'
                  }`}
                  title={`${line.label} ink line`}
                >
                  <span style={inkLineStyle(line.id, accentHex) as React.CSSProperties}>
                    {line.label}
                  </span>
                </button>
              ))}
            </div>
          </div>


          {/* Typography Settings */}
          <div className="space-y-3">
            <div className="flex items-center gap-2 text-neon-cyan mb-2">
              <Type size={18} />
              <label className="text-xs font-bold uppercase tracking-widest font-mono">Typography_Modules</label>
            </div>

            {/* Font Family */}
            <div className="space-y-1.5">
                 <div className="flex items-center gap-2 text-zinc-500 text-[10px] font-mono uppercase">
                    <CaseSensitive size={14} />
                    <span>Font_Family</span>
                 </div>
                 <NativeSelect
                    value={settings.font || 'Inter'}
                    onChange={(e) => onUpdate({ ...settings, font: e.target.value as any })}
                    className="w-full bg-void-1 border border-zinc-800 text-zinc-300 font-mono text-xs focus:border-neon-cyan outline-none rounded-sm px-3 py-2 min-h-[42px] transition-all cursor-pointer"
                 >
                    {FONTS.map(f => (
                        <option key={f} value={f}>{f}</option>
                    ))}
                 </NativeSelect>
            </div>

            {/* Font Size */}
            <div className="space-y-1.5">
                <div className="flex items-center gap-2 text-zinc-500 text-[10px] font-mono uppercase">
                    <ALargeSmall size={14} />
                    <span>Font_Scale</span>
                </div>
                <div className="flex bg-zinc-900 p-1 rounded-sm border border-zinc-800">
                {(['sm', 'base', 'lg', 'xl'] as const).map((size) => (
                    <button
                    key={size}
                    onClick={() => onUpdate({ ...settings, textSize: size })}
                    className={`flex-1 !min-h-0 py-1.5 rounded-sm text-[10px] font-bold uppercase tracking-wide transition-colors ${
                        settings.textSize === size ? 'bg-zinc-800 text-neon-cyan shadow' : 'text-zinc-500 hover:text-zinc-300'
                    }`}
                    >
                    {size}
                    </button>
                ))}
                </div>
            </div>

            {/* Line Height */}
            <div className="space-y-1.5">
                 <div className="flex items-center gap-2 text-zinc-500 text-[10px] font-mono uppercase">
                    <AlignJustify size={14} />
                    <span>Line_Height</span>
                 </div>
                <div className="flex bg-zinc-900 p-1 rounded-sm border border-zinc-800">
                {(['tight', 'normal', 'relaxed', 'loose'] as const).map((lh) => (
                    <button
                    key={lh}
                    onClick={() => onUpdate({ ...settings, lineHeight: lh })}
                    className={`flex-1 !min-h-0 py-1.5 rounded-sm text-[10px] font-bold uppercase tracking-wide transition-colors ${
                        settings.lineHeight === lh ? 'bg-zinc-800 text-neon-cyan shadow' : 'text-zinc-500 hover:text-zinc-300'
                    }`}
                    >
                    {lh}
                    </button>
                ))}
                </div>
            </div>

             {/* Letter Spacing */}
             <div className="space-y-2">
                 <div className="flex items-center gap-2 text-zinc-500 text-[10px] font-mono uppercase">
                    <MoveHorizontal size={14} />
                    <span>Char_Spacing</span>
                 </div>
                <div className="flex bg-zinc-900 p-1 rounded-sm border border-zinc-800">
                {(['tighter', 'normal', 'wide', 'wider'] as const).map((ls) => (
                    <button
                    key={ls}
                    onClick={() => onUpdate({ ...settings, letterSpacing: ls })}
                    className={`flex-1 !min-h-0 py-1.5 rounded-sm text-[10px] font-bold uppercase tracking-wide transition-colors ${
                        settings.letterSpacing === ls ? 'bg-zinc-800 text-neon-cyan shadow' : 'text-zinc-500 hover:text-zinc-300'
                    }`}
                    >
                    {ls}
                    </button>
                ))}
                </div>
            </div>

             {/* Text Alignment */}
             <div className="space-y-2">
                 <div className="flex items-center gap-2 text-zinc-500 text-[10px] font-mono uppercase">
                    <AlignLeft size={14} />
                    <span>Alignment</span>
                 </div>
                <div className="flex bg-zinc-900 p-1 rounded-sm border border-zinc-800">
                {(['auto', 'justify', 'left', 'right'] as const).map((al) => (
                    <button
                    key={al}
                    onClick={() => onUpdate({ ...settings, textAlign: al })}
                    title={al === 'auto' ? 'Mirror the source (justify + hyphenation when the book is justified)' : al === 'justify' ? 'Justify with hyphenation' : al === 'right' ? 'Right-aligned (ragged left)' : 'Left-aligned (ragged right)'}
                    className={`flex-1 !min-h-0 py-1.5 rounded-sm text-[10px] font-bold uppercase tracking-wide transition-colors ${
                        (settings.textAlign ?? 'auto') === al ? 'bg-zinc-800 text-neon-cyan shadow' : 'text-zinc-500 hover:text-zinc-300'
                    }`}
                    >
                    {al}
                    </button>
                ))}
                </div>
            </div>
          </div>
        </div>

        <div className="px-5 md:px-6 py-4 bg-zinc-900 border-t border-zinc-800 flex justify-end shrink-0">
           <button
             onClick={onClose}
             className="btn-action btn-go"
           >
             <Send size={14} /> APPLY
           </button>
        </div>
        </div>
      </div>
    </div>
  );
};
