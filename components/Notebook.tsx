
import { slotHexFor } from './AudioBook';
import React, { useState, useEffect, useMemo, useRef } from 'react';
import { NativeSelect } from './ui/NativeSelect';
import { NotebookItem, AppSettings, Chapter, MindMapNode } from '../types';
import { Trash2, Book, BookOpen, ImageDown, Volume2, Settings2, Type, Loader2, Network, Download, FileText, Share2, ZoomIn, ZoomOut, RefreshCw, Hash, X, Notebook as NotebookIcon, Play, Square, ChevronRight, ChevronDown, Minus, Plus, LogOut, FileDown, Scan, Move } from 'lucide-react';
import { Sparkles } from 'lucide-react';
import { genButton } from '../utils/genButton';
import { Quote } from './ui/icons';
import JSZip from 'jszip';
import { isFreeTier, themedWordmarkCanvas } from '../utils/exportGate';
import { Document, Packer, Paragraph, TextRun, HeadingLevel, ImageRun, AlignmentType, Footer } from 'docx';
import jsPDF from 'jspdf';

import { Loader } from './ui/Loader';
import { LoaderScroll } from './ui/LoaderScroll';
import { StatusMessage } from './ui/StatusMessage';
import { EmptyState } from './ui/EmptyState';
import { saveFile, buildCacheKey } from '../services/fileCache';
import { playPronunciationAudio, stopPronunciationAudio } from '../services/pronunciationAudio';
import { guessSpeechLang } from '../utils/lang';
import { shareFile } from '../utils/share';
import { titleCase, formatDateTime } from '../utils/filename';
import { trackNotebook, logError } from '../utils/analytics';
import { isInsufficientCreditsError } from '../services/credits';
import { inkLineStyle } from '../utils/inkLine';

// Raw ink-line colours (match the reader's INK_LINE_COLORS) so the notebook's inked underline uses
// the SAME full/curvy/dotted style + colour as the reader instead of a hardcoded solid line.
const INK_LINE_COLORS: Record<AppSettings['highlightColor'], string> = {
  indigo: '#00f3ff',
  emerald: '#34d399',
  rose: '#ff003c',
  amber: '#fbbf24',
  violet: '#a78bfa',
  pink: '#ff4fd8',
  yellow: '#FCEE0A',
};
// Resolve a highlight-slot hex from the ACTIVE theme's CSS vars (curvy underline embeds the color
// in an SVG data-URI, so a concrete hex is required — var() is dead there).
const SLOT_VAR: Record<AppSettings['highlightColor'], string> = {
  indigo: '--neon-cyan', emerald: '--slot-green', rose: '--neon-red', amber: '--neon-amber',
  violet: '--neon-violet', pink: '--neon-pink', yellow: '--neon-yellow',
};
const themeHex = (varName: string, fallback: string): string => {
  try { return getComputedStyle(document.documentElement).getPropertyValue(varName).trim() || fallback; } catch { return fallback; }
};
const inkHex = (c: AppSettings['highlightColor']): string => themeHex(SLOT_VAR[c] || '--neon-cyan', INK_LINE_COLORS[c] || INK_LINE_COLORS.indigo);


// iOS zooms the viewport when a field with font-size < 16px is focused. Pin maximum-scale=1 while the
// (12px) annotation box is focused and restore it on blur — suppresses the zoom WITHOUT permanently
// disabling pinch-zoom elsewhere.
const VIEWPORT_BASE = 'width=device-width, initial-scale=1.0, viewport-fit=cover';
const lockViewportZoom = (lock: boolean) => {
  const vp = document.querySelector('meta[name="viewport"]');
  if (vp) vp.setAttribute('content', lock ? `${VIEWPORT_BASE}, maximum-scale=1` : VIEWPORT_BASE);
};

interface Props {
  items: NotebookItem[];
  userName?: string;
  onDelete: (id: string) => void;
  onBulkDelete: (ids: string[]) => void;
  onUpdateComment: (id: string, comment: string) => void;
  onBatchUpdateDefinitions?: (updates: Record<string, string>) => void;
  settings: AppSettings;
  activeChapter?: Chapter | null;
  bookTitle?: string;
  bookId?: string;
  /** Chapter titles in CATALOGUE (table-of-contents) order — drives the chapter dropdown ordering. */
  chapterOrder?: string[];
}

type FilterType = 'all' | 'word' | 'phrase' | 'sentence';

const INK_BADGE_STYLES: Record<AppSettings['highlightColor'], string> = {
  indigo: 'bg-neon-cyan/10 border-neon-cyan/30 text-neon-cyan',
  emerald: 'bg-emerald-500/10 border-emerald-500/30 text-emerald-400',
  rose: 'bg-neon-red/10 border-neon-red/30 text-neon-red',
  amber: 'bg-amber-500/10 border-amber-500/30 text-amber-400',
  violet: 'bg-violet-500/10 border-violet-500/30 text-violet-400',
  pink: 'bg-neon-pink/10 border-neon-pink/30 text-neon-pink',
  yellow: 'bg-neon-yellow/10 border-neon-yellow/30 text-neon-yellow',
};

interface LayoutNode {
    id: string;
    label: string;
    x: number;
    y: number;
    width: number;
    height: number;
    depth: number;
    branchIndex: number;
    data: MindMapNode;
    isCollapsed: boolean;
    hasChildren: boolean;
    lines: string[];
}

interface LayoutLink {
    id: string;
    source: { x: number, y: number };
    target: { x: number, y: number };
    branchIndex: number;
    depth: number;
}

export const Notebook: React.FC<Props> = ({ userName, items, onDelete, onBulkDelete, onUpdateComment, onBatchUpdateDefinitions, settings, activeChapter, bookTitle, bookId, chapterOrder }) => {
  const fontStyle = {}; // Font now applied globally via CSS --content-font variable
  const [playingId, setPlayingId] = useState<string | null>(null);
  const playingRef = useRef<string | null>(null); // synchronous mirror of playingId — the one-at-a-time gate (state is async; rapid taps would race it)
  const pronunciationPrefetchTimer = useRef<number | null>(null);
  const [activeFilter, setActiveFilter] = useState<FilterType>('all');
  const [activeChapterFilter, setActiveChapterFilter] = useState<string>('all');
  // This app is about ONE book, so the scope selector is by CHAPTER within the active book. List only
  // chapters that HAVE notes, but ordered by the book's CATALOGUE (table of contents) — never
  // alphabetical or note-insertion order.
  const chapterTitles = useMemo(() => {
    const present = new Set(
      items.filter(i => !bookTitle || i.bookTitle === bookTitle).map(i => i.sourceChapter).filter(Boolean) as string[],
    );
    if (chapterOrder && chapterOrder.length) {
      const seen = new Set<string>();
      const ordered: string[] = [];
      for (const t of chapterOrder) {
        if (present.has(t) && !seen.has(t)) { seen.add(t); ordered.push(t); }
      }
      // Any note whose chapter isn't in the catalogue (shouldn't normally happen) trails at the end.
      const extras = [...present].filter(t => !seen.has(t));
      return [...ordered, ...extras];
    }
    return [...present];
  }, [items, bookTitle, chapterOrder]);
  
  // Mind Map State
  const [isMindMapMode, setIsMindMapMode] = useState(false);
  const [mindMapData, setMindMapData] = useState<MindMapNode | null>(null);
  const [isGeneratingMap, setIsGeneratingMap] = useState(false);
  const [mapError, setMapError] = useState<string | null>(null);
  const [hasInitiatedMap, setHasInitiatedMap] = useState(false);
  const [collapsedNodeIds, setCollapsedNodeIds] = useState<Set<string>>(new Set());
  const [mapZoom, setMapZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [isPanning, setIsPanning] = useState(false);
  const mapContainerRef = useRef<HTMLDivElement>(null);
  const lastMousePos = useRef({ x: 0, y: 0 });
  const abortMapRef = useRef<boolean>(false);

  const NEON_BLUE = themeHex('--neon-cyan', '#00f3ff');
  const NEON_YELLOW = themeHex('--neon-yellow', '#facc15');
  const NEON_RED = themeHex('--neon-red', '#ff003c');
  const NEON_GREEN = themeHex('--slot-green', '#39ff14');

  const filteredItems = useMemo(() => {
      let result = [...items];
      // Single-book app: never show cross-book notes — limit to the active book, then narrow by
      // chapter and item type.
      if (bookTitle) {
          result = result.filter(item => item.bookTitle === bookTitle);
      }
      if (activeChapterFilter !== 'all') {
          result = result.filter(item => item.sourceChapter === activeChapterFilter);
      }
      if (activeFilter !== 'all') {
          result = result.filter(item => item.type === activeFilter);
      }
      result.sort((a, b) => b.timestamp - a.timestamp);
      return result;
  }, [items, activeFilter, activeChapterFilter, bookTitle]);

  // Mind-map export filename: Mindmap-{book}-{chapter scope}-{item-type scope}. Encodes BOTH scope
  // selectors (ALL_CHAPTERS / a chapter, ALL_ITEMS / a type) so different-scope maps get distinct names.
  const mindMapFileBase = (): string => {
    const book = titleCase(bookTitle || mindMapData?.label || activeChapter?.title || 'Export', 30);
    const chap = activeChapterFilter === 'all' ? 'ALL_CHAPTERS' : titleCase(activeChapterFilter, 30);
    const type = activeFilter === 'all' ? 'ALL_ITEMS' : titleCase(activeFilter, 20);
    return `Mindmap-${book}-${chap}-${type}`;
  };

  useEffect(() => () => {
    if (pronunciationPrefetchTimer.current !== null) window.clearTimeout(pronunciationPrefetchTimer.current);
  }, []);

  // Default the chapter filter to the chapter currently open in the reader (if it has notes), so opening
  // Mem_Log shows that chapter rather than ALL. Applied once per mount; the user can switch freely after.
  const didInitChapterFilter = useRef(false);
  useEffect(() => {
    if (didInitChapterFilter.current || !chapterTitles.length) return;
    if (activeChapter?.title && chapterTitles.includes(activeChapter.title)) {
      setActiveChapterFilter(activeChapter.title);
    }
    didInitChapterFilter.current = true;
  }, [chapterTitles, activeChapter?.title]);

  const playPronunciation = async (id: string, text: string) => {
     // Toggle: clicking the item that's currently playing stops it; a different item is ignored while
     // one plays (its button is disabled in the UI).
     if (playingRef.current === id) { stopPronunciationAudio(text, "Puck"); playingRef.current = null; setPlayingId(null); return; }
     if (playingRef.current) return; // another is already playing — one at a time
     playingRef.current = id;
     setPlayingId(id);
     try {
          // Prefer an already-cached HD clip (free to replay); otherwise free Web Speech.
          await playPronunciationAudio(text, "Puck", false, guessSpeechLang(text), true);
      } catch (e) {
          console.error("Playback failed:", e);
          logError('notebook', 'pronounce_play', e);
      } finally {
          playingRef.current = null;
          setPlayingId(null);
      }
  };


  
// Share-card linen: the SAME SVG tiles the upload screen uses (pixel-identical texture),
// preloaded at module init so the sync canvas painter can pattern-fill them.
const LINEN_TILE_URIS = ["data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='220' height='220'%3E%3Cfilter id='h'%3E%3CfeTurbulence type='fractalNoise' baseFrequency='0.012 0.5' numOctaves='2' seed='3' stitchTiles='stitch'/%3E%3CfeColorMatrix type='saturate' values='0'/%3E%3C/filter%3E%3Crect width='220' height='220' filter='url(%23h)' opacity='0.055'/%3E%3C/svg%3E", "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='220' height='220'%3E%3Cfilter id='v'%3E%3CfeTurbulence type='fractalNoise' baseFrequency='0.5 0.012' numOctaves='2' seed='7' stitchTiles='stitch'/%3E%3CfeColorMatrix type='saturate' values='0'/%3E%3C/filter%3E%3Crect width='220' height='220' filter='url(%23v)' opacity='0.045'/%3E%3C/svg%3E"];
let _linenTiles: HTMLImageElement[] | null = null;
if (typeof Image !== 'undefined') { _linenTiles = LINEN_TILE_URIS.map(u => { const im = new Image(); im.src = u; return im; }); }
const buildStickyNoteCanvas = (item: NotebookItem): HTMLCanvasElement | null => {
      const canvas = document.createElement('canvas');
      const ctx = canvas.getContext('2d');
      if (!ctx) return null;
      const W = 800;
      const H = 800;
      const margin = 70;
      const contentWidth = W - (margin * 2);
      const mainFont = settings.font ? `"${settings.font}", sans-serif` : 'Georgia';
      const FOOTER_HEIGHT = 60;
      const footerTop = H - FOOTER_HEIGHT;
      const bodyBottom = footerTop - 70; // keeps the signature/date clear of the brand row

      const wrapLines = (text: string, font: string, width = contentWidth): string[] => {
        ctx.font = font;
        const ws = text.replace(/\s+/g, ' ').trim().split(' ').filter(Boolean);
        const result: string[] = [];
        let cur = '';
        const pushToken = (token: string) => {
          let remaining = token;
          while (ctx.measureText(remaining).width > width && remaining.length > 1) {
            let cut = remaining.length;
            while (cut > 1 && ctx.measureText(remaining.slice(0, cut)).width > width) cut--;
            if (cur.trim()) {
              result.push(cur.trim());
              cur = '';
            }
            result.push(remaining.slice(0, cut));
            remaining = remaining.slice(cut);
          }
          const test = cur ? `${cur} ${remaining}` : remaining;
          if (ctx.measureText(test).width > width && cur) {
            result.push(cur.trim());
            cur = remaining;
          } else {
            cur = test;
          }
        };
        ws.forEach(pushToken);
        if (cur.trim()) result.push(cur.trim());
        return result.length ? result : [''];
      };

      const clampLines = (value: string[], maxLines: number): string[] => {
        if (value.length <= maxLines) return value;
        const next = value.slice(0, maxLines);
        let last = next[next.length - 1].replace(/\s+$/g, '');
        while (last.length > 1 && ctx.measureText(`${last}...`).width > contentWidth) {
          last = last.slice(0, -1);
        }
        next[next.length - 1] = `${last}...`;
        return next;
      };

      // Quote + user input auto-size TOGETHER toward 50% of the card height; same family,
      // the input one size below the quote.
      // Quote + definition + user input auto-size TOGETHER toward 50% of the card height.
      // Definition shows only the translation/meaning — a leading repeat of the original text
      // (the dictionary-style "word:" label) is stripped; the quote above already IS the original.
      const defText = (() => {
        if (!item.definition) return '';
        // Define saves a bilingual block: "Original:\n<src def>\n\n<Language>:\n<translated def>"
        // (GlobalContextLayer combinedDef). The card shows ONLY the translation — the quote above
        // already is the original. Fall back: Original-section content, then a legacy "word:" strip.
        let best = '', orig = '';
        for (const part of item.definition.split(/\n{2,}/)) {
          const m = part.match(/^([A-Z][A-Za-z() -]{0,30}):\s*\n?([\s\S]*)$/);
          if (!m) continue;
          if (/^original$/i.test(m[1])) orig = m[2].trim();
          else if (!best) best = m[2].trim();
        }
        if (best) return best;
        if (orig) return orig;
        const esc = item.text.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        return item.definition.replace(new RegExp(`^\\s*(?:${esc})\\s*[:：—–-]*\\s*`, 'i'), '').trim();
      })();
      // Export casing by item type: words shout (UPPERCASE), phrases get a leading capital,
      // sentences stay exactly as highlighted.
      const quoteText = item.type === 'word' ? item.text.toUpperCase()
        : item.type === 'phrase' ? item.text.charAt(0).toUpperCase() + item.text.slice(1)
        : item.text;
      const BODY_BUDGET = H * 0.5;
      // Poster sizing (option A): short content earns LARGE type — the cap scales by item type
      // and the 50% budget (unchanged) shrinks it back down for long content. Words must stay
      // on ONE line at their size.
      let fontSize = item.type === 'word' ? 96 : item.type === 'phrase' ? 84 : 72;
      let lineHeight = fontSize * 1.5;
      let annSize = Math.round(fontSize * 0.8);
      let annLead = Math.round(annSize * 1.5);
      let defSize = Math.round(fontSize * 0.7);
      let defLead = Math.round(defSize * 1.5);
      let lines: string[] = [];
      let commentLines: string[] = [];
      let defLines: string[] = [];
      let inputIndent = 0;
      // gap = the empty line between blocks (full line, or half when space is tight)
      const bodyH = (gap: number) => lines.length * lineHeight
        + (defLines.length ? gap + defLines.length * defLead : 0)
        + (commentLines.length ? gap + annSize * 3 + commentLines.length * annLead : 0);
      do {
        lineHeight = fontSize * 1.5;
        annSize = Math.max(12, Math.round(fontSize * 0.8));  // RATIO model: stays 80% of the quote at every size
        annLead = Math.round(annSize * 1.5);
        defSize = Math.max(10, Math.round(fontSize * 0.7));   // 70% of the quote
        defLead = Math.round(defSize * 1.5);
        lines = wrapLines(quoteText, `${fontSize}px ${mainFont}`);
        defLines = defText ? wrapLines(defText, `italic ${defSize}px ${mainFont}`) : [];
        ctx.font = `italic bold ${annSize * 2}px ${mainFont}`;
        const mm = ctx.measureText('"');
        inputIndent = Math.ceil(((mm.actualBoundingBoxLeft ?? 0) + (mm.actualBoundingBoxRight ?? mm.width)) || mm.width); // measured INK width
        commentLines = item.comment ? wrapLines(item.comment, `italic ${annSize}px ${mainFont}`, contentWidth - 2 * inputIndent) : [];
        if ((bodyH(lineHeight) <= BODY_BUDGET && (item.type !== 'word' || lines.length === 1)) || fontSize <= 16) break;
        fontSize -= 2;
      } while (fontSize > 16);
      const gapExtra = bodyH(lineHeight) <= BODY_BUDGET ? lineHeight : Math.round(lineHeight / 2);
      // JOINT budget: the three blocks together may NEVER exceed BODY_BUDGET. At the font floor,
      // lines are trimmed one at a time from whichever block is furthest above its minimum
      // (quote>=3 / definition>=3 / input>=2 lines), so the watermark zone is guaranteed.
      {
        const trim = (arr: string[], font: string) => { ctx.font = font; return clampLines(arr, arr.length - 1); };
        let guard = 200;
        while (bodyH(gapExtra) > BODY_BUDGET && guard-- > 0) {
          const overQ = lines.length - 3, overD = defLines.length - 3, overC = commentLines.length - 2;
          if (overD >= overC && overD >= overQ && overD > 0) defLines = trim(defLines, `italic ${defSize}px ${mainFont}`);
          else if (overC >= overQ && overC > 0) commentLines = trim(commentLines, `italic ${annSize}px ${mainFont}`);
          else if (overQ > 0) lines = trim(lines, `${fontSize}px ${mainFont}`);
          else break;
        }
      }

      // --- Pass 2: draw ---
      const SCALE = 2; // export at 1600×1600 so zoomed/retina text stays crisp (free — pure canvas)
      canvas.width = W * SCALE;
      canvas.height = H * SCALE;
      ctx.setTransform(SCALE, 0, 0, SCALE, 0, 0);
      ctx.fillStyle = themeHex('--void-1', '#050505');
      ctx.fillRect(0, 0, W, H);
      // Theme-true card texture (per the proposal): paper=纸纹(grain) · sepia=斑驳(mottle+vignette) · midnight=星空(starfield)
      { const t = document.documentElement.dataset.theme;
        if (t === 'paper') {
          // linen weave — same SVG tiles as the upload screen (createPattern); canvas-segment fallback if not yet loaded
          if (_linenTiles && _linenTiles.every(im => im.complete && im.naturalWidth > 0)) {
            for (const im of _linenTiles) {
              const pat = ctx.createPattern(im, 'repeat');
              if (pat) { ctx.fillStyle = pat; ctx.fillRect(0, 0, W, H); }
            }
          } else {
            ctx.lineWidth = 1;
            for (let i = 0; i < Math.floor((W * H) / 48); i++) {
              const horiz = i % 2 === 0;
              const x = Math.random() * W, y = Math.random() * H, len = 3 + Math.random() * 9;
              ctx.strokeStyle = `rgba(0, 0, 0, ${0.02 + Math.random() * 0.035})`;
              ctx.beginPath();
              if (horiz) { ctx.moveTo(x, y); ctx.lineTo(x + len, y); } else { ctx.moveTo(x, y); ctx.lineTo(x, y + len); }
              ctx.stroke();
            }
          }
        } else if (t === 'sepia') {
          for (let i = 0; i < 7; i++) { // large soft warm blotches (mottle)
            const bx = Math.random() * W, by = Math.random() * H, br = Math.min(W, H) * (0.18 + Math.random() * 0.22);
            const g = ctx.createRadialGradient(bx, by, 0, bx, by, br);
            g.addColorStop(0, `rgba(133, 98, 48, ${0.06 + Math.random() * 0.06})`); g.addColorStop(1, 'rgba(133, 98, 48, 0)');
            ctx.fillStyle = g; ctx.beginPath(); ctx.arc(bx, by, br, 0, Math.PI * 2); ctx.fill();
          }
          const vg = ctx.createRadialGradient(W / 2, H / 2, Math.min(W, H) * 0.4, W / 2, H / 2, Math.max(W, H) * 0.72);
          vg.addColorStop(0, 'rgba(112, 80, 36, 0)'); vg.addColorStop(1, 'rgba(112, 80, 36, 0.13)');
          ctx.fillStyle = vg; ctx.fillRect(0, 0, W, H);
        } else if (t === 'midnight') {
          const tints = ['226,232,240', '165,243,252', '167,139,250'];
          for (let i = 0; i < 46; i++) { // sparse stars, three temperatures
            ctx.fillStyle = `rgba(${tints[i % 3]}, ${0.3 + Math.random() * 0.45})`;
            ctx.beginPath(); ctx.arc(Math.random() * W, Math.random() * H, 0.5 + Math.random() * 1.2, 0, Math.PI * 2); ctx.fill();
          }
          const ng = ctx.createRadialGradient(W * 0.8, 0, 0, W * 0.8, 0, Math.max(W, H) * 0.6);
          ng.addColorStop(0, 'rgba(56, 189, 248, 0.07)'); ng.addColorStop(1, 'rgba(56, 189, 248, 0)');
          ctx.fillStyle = ng; ctx.fillRect(0, 0, W, H);
        } }
      if ((document.documentElement.dataset.theme || 'cyber') === 'cyber') { // grid = cyber-only; other themes carry their own texture
        ctx.strokeStyle = themeHex('--void-2', '#1f2937'); ctx.lineWidth = 1;
        for (let i = 0; i < W; i += 40) { ctx.beginPath(); ctx.moveTo(i, 0); ctx.lineTo(i, H); ctx.stroke(); }
        for (let i = 0; i < H; i += 40) { ctx.beginPath(); ctx.moveTo(0, i); ctx.lineTo(W, i); ctx.stroke(); }
      }

      ctx.fillStyle = themeHex('--neon-cyan', '#00f3ff');
      const cs = 8;
      ctx.fillRect(margin, margin, cs, cs);
      ctx.fillRect(W - margin - cs, margin, cs, cs);
      ctx.fillRect(margin, H - margin - cs, cs, cs);
      ctx.fillRect(W - margin - cs, H - margin - cs, cs, cs);

      // ── Layout (user spec v3): title+author at top in the theme accent; body (old-style
      //    single open quote sized like the text, quote in REGULAR face with the reader's ink
      //    underline, user input one size smaller italic accent) centered; signature+date
      //    (another size down, italic accent, right-aligned) mirror the title's top distance.
      const accent = themeHex('--neon-cyan', '#00f3ff');
      // Personal hue — title/author, both quote marks and the name watermark follow the reader's
      // highlight-slot colour. When the hue sits close to the card background (mustard on white),
      // the translucent elements get an alpha boost so they stay legible.
      const hue = (() => { const h = slotHexFor(settings); return /^#[0-9a-fA-F]{6}$/.test(h) ? h : '#fbbf24'; })();
      const lumOf = (hex: string) => {
        const n = parseInt(hex.slice(1), 16);
        const f = (c: number) => { const x = c / 255; return x <= 0.03928 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4); };
        return 0.2126 * f((n >> 16) & 255) + 0.7152 * f((n >> 8) & 255) + 0.0722 * f(n & 255);
      };
      const bgRaw = themeHex('--void-1', '#050505');
      const bgLum = /^#[0-9a-fA-F]{6}$/.test(bgRaw) ? lumOf(bgRaw) : 0;
      const hueLum = lumOf(hue);
      const hueContrast = (Math.max(hueLum, bgLum) + 0.05) / (Math.min(hueLum, bgLum) + 0.05);
      const alphaBoost = hueContrast < 3 ? 1.6 : 1;
      const markAlpha = Math.min(1, 0.5 * alphaBoost);
      const topRuleY = margin + 28;
      ctx.strokeStyle = themeHex('--fg-dim', '#334155'); ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(margin, topRuleY); ctx.lineTo(W - margin, topRuleY); ctx.stroke();
      const bottomRuleY = H - margin - 28; // watermark anchor line (not drawn)
      { // wordmark top-right — truly centred on the corner squares (middle baseline)
        const cy = margin + cs / 2;
        ctx.font = 'bold 16px "Share Tech Mono", "Courier New", monospace';
        ctx.lineWidth = 0.6;
        ctx.textBaseline = 'middle';
        const dw = ctx.measureText('Decod').width;
        const x0 = W - margin - cs - 12 - dw - ctx.measureText('Ebook').width;
        ctx.textAlign = 'left';
        ctx.fillStyle = themeHex('--fg-hi', '#e2e8f0'); ctx.strokeStyle = themeHex('--fg-hi', '#e2e8f0');
        ctx.fillText('Decod', x0, cy); ctx.strokeText('Decod', x0, cy);
        ctx.fillStyle = accent; ctx.strokeStyle = accent;
        ctx.fillText('Ebook', x0 + dw, cy); ctx.strokeText('Ebook', x0 + dw, cy);
        ctx.textBaseline = 'alphabetic';
      }
      // Title fills ~75% of the measure on one line — the size is derived from a reference
      // measurement and clamped; the author always sits one size below it.
      let titleSize = 22;
      if (item.bookTitle) {
        ctx.font = `bold 22px ${mainFont}`;
        const w22 = Math.max(1, ctx.measureText(item.bookTitle).width);
        titleSize = Math.max(14, Math.min(34, Math.round(22 * (contentWidth * 0.75) / w22)));
      }
      let y = topRuleY + 24 + Math.round(titleSize * 0.8);
      const titleBaseline = y;
      ctx.textAlign = 'left';
      if (item.bookTitle) {
        const headInk = hue;
        ctx.fillStyle = headInk; ctx.font = `bold ${titleSize}px ${mainFont}`;
        ctx.strokeStyle = headInk; ctx.lineWidth = Math.max(0.6, titleSize / 28);
        const titleLine = clampLines(wrapLines(item.bookTitle, `bold ${titleSize}px ${mainFont}`), 1)[0];
        ctx.fillText(titleLine, margin, y); ctx.strokeText(titleLine, margin, y);
        y += Math.round(titleSize * 1.3);
        if (item.bookAuthor) {
          const authorSize = titleSize - 4; // two sizes below the title
          ctx.font = `italic ${authorSize}px ${mainFont}`;
          const aLine = clampLines(wrapLines(item.bookAuthor, `italic ${authorSize}px ${mainFont}`), 1)[0];
          ctx.fillText(aLine, margin, y); y += Math.round(authorSize * 1.4);
        }
      }
      const headBottom = y;

      // signature block: same distance from the bottom edge as the title from the top edge
      const sigSize = Math.max(10, annSize - 6); // three sizes below the user input
      const edgeGap = titleBaseline - Math.round(titleSize * 0.72); // top edge → title glyph top
      const dateBaseline = H - edgeGap;
      const nameBaseline = dateBaseline; // no date line — the name itself anchors the bottom

      const groupH = bodyH(gapExtra); // definition is counted inside bodyH now
      const bandBottom = nameBaseline - sigSize * 2.2;
      y = Math.max(headBottom + 30, headBottom + (bandBottom - headBottom - groupH) / 2) + fontSize;
      ctx.font = `${fontSize}px ${mainFont}`;
      ctx.fillStyle = themeHex('--fg-hi', '#e2e8f0');
      // Alignment follows the reader setting at export time; justify spreads word gaps
      // (except the last line / sparse lines), mirroring the reader's behaviour.
      const justifyBody = true; // quote/definition/input are always justified; single & last lines stay left
      // Emoji (and other pictographs) stay UPRIGHT inside italic runs — the canvas has no
      // per-glyph style, so lines are split into text/emoji segments and emoji draw with the
      // italic keyword stripped from the current font.
      const EMOJI_SPLIT = /(\p{Extended_Pictographic}(?:[\u200D\uFE0F]|\p{Extended_Pictographic}|[\u{1F3FB}-\u{1F3FF}])*)/gu;
      const fillSeg = (text: string, x: number, baseline: number) => {
        if (!/\p{Extended_Pictographic}/u.test(text)) { ctx.fillText(text, x, baseline); return; }
        const styled = ctx.font;
        const upright = styled.replace(/italic\s+/, '');
        let cx = x;
        for (const [i, seg] of text.split(EMOJI_SPLIT).entries()) {
          if (!seg) continue;
          ctx.font = i % 2 ? upright : styled;
          ctx.fillText(seg, cx, baseline);
          cx += ctx.measureText(seg).width;
        }
        ctx.font = styled;
      };
      const drawBodyLine = (text: string, baseline: number, isLast: boolean, x0 = margin, width = contentWidth, doJust = true): number => {
        const m0 = ctx.measureText(text);
        const leftFix = m0.actualBoundingBoxLeft !== undefined ? m0.actualBoundingBoxLeft : 0; // ink-left = x - leftFix
        const xs = x0 + leftFix;
        const natural = m0.width;
        const words = text.split(' ').filter(Boolean);
        if (!justifyBody || !doJust || isLast || words.length < 2 || natural < width * 0.6) {
          fillSeg(text, xs, baseline);
          return natural;
        }
        const wordsW = words.reduce((sum, w) => sum + ctx.measureText(w).width, 0);
        const lastM = ctx.measureText(words[words.length - 1]);
        const rightGap = lastM.actualBoundingBoxRight !== undefined ? lastM.width - lastM.actualBoundingBoxRight : 0;
        const gap = (width - wordsW - leftFix + rightGap) / (words.length - 1);
        let x = xs;
        for (const w of words) { fillSeg(w, x, baseline); x += ctx.measureText(w).width + gap; }
        return width;
      };
      for (let i = 0; i < lines.length && y < bodyBottom; i++) {
        drawBodyLine(lines[i], y, i === lines.length - 1, margin, contentWidth, false); // quote: left-aligned
        y += lineHeight;
      }
      y -= lineHeight; // sit on the last baseline — each block below adds the SAME gap
      if (defLines.length && y < bodyBottom) {
        y += gapExtra + defLead;
        ctx.fillStyle = themeHex('--fg-hi', '#e2e8f0'); ctx.font = `italic ${defSize}px ${mainFont}`;
        for (let i = 0; i < defLines.length; i++) { if (y > bodyBottom + defLead) break; drawBodyLine(defLines[i], y, i === defLines.length - 1); y += defLead; }
        y -= defLead; // back onto the last baseline
      }
      if (commentLines.length) {
        y += gapExtra + annSize;
        ctx.font = `italic bold ${annSize * 2}px ${mainFont}`; // the open quote now marks the USER voice
        ctx.fillStyle = hue;
        ctx.save(); ctx.globalAlpha = markAlpha;
        {
          const q = ctx.measureText('"');
          ctx.fillText('"', margin + (q.actualBoundingBoxLeft ?? 0), y); // INK-left on the margin line
        }
        ctx.restore();
        y += Math.round(annLead * 0.425); // half the previous mark→text gap
        ctx.fillStyle = accent; ctx.font = `italic ${annSize}px ${mainFont}`;
        for (let i = 0; i < commentLines.length; i++) {
          if (y > bodyBottom + annLead) break;
          drawBodyLine(commentLines[i], y, i === commentLines.length - 1, margin + inputIndent, contentWidth - 2 * inputIndent, false); // input: left-aligned
          y += annLead;
        }
        // closing mark — half a line below the input's LAST line; INK-right on the margin line
        ctx.font = `italic bold ${annSize * 2}px ${mainFont}`;
        ctx.fillStyle = hue;
        ctx.save(); ctx.globalAlpha = markAlpha;
        {
          const q = ctx.measureText('"');
          ctx.fillText('"', W - margin - (q.actualBoundingBoxRight ?? q.width), y + annSize);
        }
        ctx.restore();
      }
      if (userName) {
        // Watermark name (trial) — ABOVE the mirrored bottom rule, auto-sized into the free zone
        // between the body's end and the rule: never intrudes into the 50% body band, never
        // crosses the rule.
        const zoneTop = y + (commentLines.length ? annSize : 0) + 10;
        const baseline = bottomRuleY - 5;
        ctx.font = `bold 40px ${mainFont}`;
        const w40 = Math.max(1, ctx.measureText(userName).width);
        let wmSize = Math.max(12, Math.min(54, Math.round(40 * (contentWidth * 0.5) / w40)));
        const maxByZone = Math.floor((baseline - zoneTop) * 0.9);
        wmSize = Math.max(12, Math.min(wmSize, maxByZone));
        ctx.font = `bold ${wmSize}px ${mainFont}`;
        const n = parseInt(hue.slice(1), 16);
        const rgba = (a: number) => `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${Math.min(1, a * alphaBoost)})`;
        const g = ctx.createLinearGradient(0, baseline - wmSize, 0, baseline);
        // Shallow fade: CJK glyphs carry stroke information across the WHOLE em box, so the
        // floor stays legible (0.18) while the top-to-bottom sheen (3x) keeps the watermark feel.
        g.addColorStop(0, rgba(0.55));
        g.addColorStop(0.8, rgba(0.25));
        g.addColorStop(1, rgba(0.18));
        ctx.textAlign = 'center';
        ctx.fillStyle = g;
        ctx.fillText(userName, W / 2, baseline);
        ctx.textAlign = 'left';
      }
      // Footer brand — centred on the bottom-squares line; site line below. Both in the
      // catalogue's unselected text colour (themed zinc-400) and the SYSTEM font.
      {
        const z400 = `rgb(${themeHex('--z-400-rgb', '161 161 170')})`;
        ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillStyle = z400;
        ctx.font = `12px ${mainFont}`;
        ctx.fillText('Made with DecodEbook', W / 2, H - margin - cs / 2);
        ctx.font = `8px ${mainFont}`;
        ctx.fillText('decodebook.app', W / 2, H - margin - cs / 2 + 16);
        ctx.textBaseline = 'alphabetic'; ctx.textAlign = 'left';
      }

      return canvas;
  };

  const generateStickyNote = (item: NotebookItem) => {
      const canvas = buildStickyNoteCanvas(item);
      if (!canvas) return;
      const chapterSlug = item.sourceChapter ? titleCase(item.sourceChapter, 20) : 'Unfiled';
      const filename = `Note-${chapterSlug}-${item.type}-${titleCase(item.text.substring(0, 40), 30)}.png`;
      const link = document.createElement('a');
      link.download = filename;
      link.href = canvas.toDataURL();
      link.click();
      if (bookId) {
        canvas.toBlob((blob) => {
          if (blob) {
            const key = buildCacheKey(bookId, activeChapter?.id || 0, 'sticky-note', item.id);
            saveFile(key, blob, {
              filename,
              mimeType: 'image/png',
              timestamp: Date.now(),
              bookId,
              bookTitle,
              chapterId: activeChapter?.id || 0,
              componentSource: 'notebook',
              fileType: 'sticky-note',
            }).catch(e => console.warn('Cache save failed:', e));
          }
        }, 'image/png');
      }
  };

  const handleInitiateMindMap = async () => {
    if (isGeneratingMap) {
        abortMapRef.current = true;
        setIsGeneratingMap(false);
        return;
    }
    setIsGeneratingMap(true);
    setHasInitiatedMap(true);
    setMapError(null);
    setMapZoom(1);
    setPan({ x: 0, y: 0 });
    setCollapsedNodeIds(new Set());
    abortMapRef.current = false;
    
    await new Promise(resolve => setTimeout(resolve, 800));
    
    try {
        // Build from the ACTUAL scope of the filtered notes (not the reader's current chapter/book) —
        // an "all books" view was previously mislabeled with one chapter as the root.
        const scopeBooks = [...new Set(filteredItems.map(i => i.bookTitle).filter(Boolean))] as string[];
        const scopeChapters = [...new Set(filteredItems.map(i => i.sourceChapter).filter(Boolean))] as string[];

        // Depth 4: Note Node (5th Layer)
        const createNoteNode = (item: NotebookItem): MindMapNode[] => {
            if (!item.comment) return [];
            return [{
                id: `${item.id}-note`,
                label: item.comment,
                note: null as any,
                type: 'note',
                children: [] // Leaf
            }];
        };

        // Definition node (yellow card). Semantic type drives the badge/card — NOT depth, which shifts
        // by one in multi-book maps (extra "book" level) and mislabelled every card.
        const createDefinitionNode = (item: NotebookItem): MindMapNode => ({
            id: `${item.id}-def`,
            label: item.definition || '',
            note: null as any,
            type: 'definition',
            children: createNoteNode(item) // Nest note here as child
        });
        
        // Depth 2: Item Node (3rd Layer)
        const createCategoryNode = (label: string, items: NotebookItem[], catId: string): MindMapNode => ({
            id: catId,
            label: label,
            type: 'category',
            children: items.map(item => ({
                id: item.id,
                label: item.text,
                type: 'item',
                // No definition → no placeholder node; notes hang off the item directly.
                children: item.definition ? [createDefinitionNode(item)] : createNoteNode(item)
            }))
        });

        const makeCategories = (list: NotebookItem[], suffix: string): MindMapNode[] => {
            const out: MindMapNode[] = [];
            const w = list.filter(i => i.type === 'word');
            const p = list.filter(i => i.type === 'phrase');
            const s = list.filter(i => i.type === 'sentence');
            if (w.length) out.push(createCategoryNode('WORDS', w, `cat-word-${suffix}`));
            if (p.length) out.push(createCategoryNode('PHRASES', p, `cat-phrase-${suffix}`));
            if (s.length) out.push(createCategoryNode('SENTENCES', s, `cat-sentence-${suffix}`));
            return out;
        };

        let rootLabel: string;
        let children: MindMapNode[];
        let preCollapse: string[] = [];
        if (scopeBooks.length > 1) {
            // Multiple books in scope → group by BOOK so a large cross-book map stays organized and
            // each book is collapsible. Root is a neutral scope label, never a single chapter (the bug).
            rootLabel = 'ALL NOTES';
            children = scopeBooks.map((bt, idx) => ({
                id: `book-${idx}`,
                label: bt,
                type: 'category',
                children: makeCategories(filteredItems.filter(i => i.bookTitle === bt), String(idx)),
            }));
            // Open compact: show the book list collapsed, expand a book on demand (keeps huge maps sane).
            preCollapse = children.map(c => c.id);
        } else {
            // Single book in scope → root is that book, or the single chapter if every note is from one.
            const theBook = scopeBooks[0] || bookTitle;
            rootLabel = (scopeChapters.length === 1 ? scopeChapters[0] : theBook) || activeChapter?.title || bookTitle || 'CATALOG_INDEX';
            children = makeCategories(filteredItems, 'all');
        }

        const structure: MindMapNode = {
            id: 'root',
            label: rootLabel,
            type: 'root',
            children: children
        };

        if (abortMapRef.current) return;
        setCollapsedNodeIds(new Set(preCollapse));
        setMindMapData(structure);
        setIsMindMapMode(true);
    } catch (e) {
        if (!abortMapRef.current) { console.error("Failed to generate mind map:", e); if (!isInsufficientCreditsError(e)) logError('notebook', 'mindmap_generate', e); setMapError("Failed to generate mind map, try again later."); }
    } finally {
        if (!abortMapRef.current) setIsGeneratingMap(false);
    }
  };

  const toggleNodeCollapse = (id: string, e?: React.MouseEvent) => {
      if (e) e.stopPropagation();
      setCollapsedNodeIds(prev => {
          const next = new Set(prev);
          if (next.has(id)) next.delete(id);
          else next.add(id);
          return next;
      });
  };

  const layoutMap = useMemo(() => {
    if (!mindMapData) return { nodes: [], links: [] };
    
    // Increased gaps for better card visibility
    const GAP_X = 280;
    const GAP_Y = 40;

    // Exact text width via canvas measureText with the ACTUAL render font (13px sans-serif). A flat
    // per-char estimate over-counted spaces/narrow glyphs and broke lines ~20% early (big right gap).
    const _mc = (typeof document !== 'undefined') ? document.createElement('canvas').getContext('2d') : null;
    if (_mc) _mc.font = '13px sans-serif';
    const measureW = (str) => _mc ? _mc.measureText(str).width : str.length * 7;

    // 1. Measure phase
    const measure = (node: MindMapNode, depth: number): any => {
        const fontSize = Math.max(10, 16 - depth * 1.5);
        const padding = 24;
        
        let width = 0;
        let height = 0;
        let lines: string[] = [];
        
        // Card vs. text node is driven by the node's SEMANTIC TYPE, not depth — in a multi-book map the
        // extra "book" level shifts depths by one, which mislabelled every card.
        const isContainer = node.type === 'item' || node.type === 'definition' || node.type === 'note';
        const text = node.label || '';

        if (isContainer) {
             const maxWidth = 320; 
             
             // Word-aware wrap measured with the ACTUAL font so lines fill the card. Latin breaks at spaces
             // (never mid-word); CJK breaks per character; an overlong token hard-breaks by char.
             const textW = maxWidth - 32; // body starts at x=16 with a 16px right pad -> 320-32=288
             const isWide = (ch) => /[^\u0000-\u00ff]/.test(ch);
             const toks = [];
             for (let j = 0; j < text.length; ) {
                 const ch = text[j];
                 if (ch === ' ') { toks.push(' '); j++; }
                 else if (isWide(ch)) { toks.push(ch); j++; }
                 else { let w = ''; while (j < text.length && text[j] !== ' ' && !isWide(text[j])) { w += text[j]; j++; } toks.push(w); }
             }
             lines = [];
             let line = '';
             for (const tk of toks) {
                 if (tk === ' ') { if (line !== '') line += ' '; continue; }
                 if (measureW(tk) > textW) {
                     if (line.trim() !== '') { lines.push(line.replace(/\s+$/, '')); line = ''; }
                     let seg = '';
                     for (const ch of tk) { if (measureW(seg + ch) > textW && seg !== '') { lines.push(seg); seg = ''; } seg += ch; }
                     line = seg;
                     continue;
                 }
                 const cand = line + tk;
                 if (measureW(cand) > textW && line.trim() !== '') { lines.push(line.replace(/\s+$/, '')); line = tk; }
                 else { line = cand; }
             }
             if (line.trim() !== '') lines.push(line.replace(/\s+$/, ''));
             if (lines.length === 0) lines = [text];

             width = maxWidth;
             // Calculate height based on lines + padding + metadata space
             // Metadata (badge) ~ 20px, Spacing ~ 10px, Buffer ~ 30px
             height = (lines.length + 2) * 22; 
        } else {
             // Text Nodes (Root & Categories)
             // Simple estimation
             let estimatedWidth = 0;
             for (let i = 0; i < text.length; i++) {
                estimatedWidth += /[^\u0000-\u00ff]/.test(text[i]) ? fontSize : fontSize * 0.65;
             }
             width = Math.max(100, estimatedWidth + padding * 2);
             if (width > 348) width = 348; // cap to the wrap width (maxTextW 300 + padding*2)
             
             // Wrap long labels so a CENTERED label never overflows sideways onto the connector
             // lines (long book titles did this). Cap at 4 lines with an ellipsis.
             const maxTextW = 300;
             let cur = '', curW = 0;
             lines = [];
             for (let i = 0; i < text.length; i++) {
                 const cw = /[^ -ÿ]/.test(text[i]) ? fontSize : fontSize * 0.65;
                 if (curW + cw > maxTextW && cur) { lines.push(cur); cur = text[i]; curW = cw; }
                 else { cur += text[i]; curW += cw; }
             }
             if (cur) lines.push(cur);
             if (lines.length === 0) lines = [text];
             if (lines.length > 4) { lines = lines.slice(0, 4); lines[3] = lines[3].slice(0, -1) + '…'; }
             height = (lines.length * (fontSize * 1.4)) + 20;
        }

        const isCollapsed = collapsedNodeIds.has(node.id);
        
        if (!node.children || node.children.length === 0 || isCollapsed) {
            return { node, width, height, outerHeight: height, children: [], lines };
        }

        const children = node.children.map(c => measure(c, depth + 1));
        const childrenTotalHeight = children.reduce((acc, c) => acc + c.outerHeight, 0) + (children.length - 1) * GAP_Y;
        
        return { 
            node, 
            width, 
            height, 
            outerHeight: Math.max(height, childrenTotalHeight), 
            children,
            lines
        };
    };

    const rootMetrics = measure(mindMapData, 0);

    // 2. Uniform Width per Layer Pass
    const depthMaxWidths = new Map<number, number>();
    const collectWidths = (metric: any, depth: number) => {
        const current = depthMaxWidths.get(depth) || 0;
        depthMaxWidths.set(depth, Math.max(current, metric.width));
        if (metric.children) metric.children.forEach((c: any) => collectWidths(c, depth + 1));
    };
    collectWidths(rootMetrics, 0);

    const applyWidths = (metric: any, depth: number) => {
        // Only apply uniform width for depths < 2 (Root & Categories)
        if (depth < 2) {
             metric.width = depthMaxWidths.get(depth) || metric.width;
        }
        if (metric.children) metric.children.forEach((c: any) => applyWidths(c, depth + 1));
    };
    applyWidths(rootMetrics, 0);

    // 3. Position phase
    const nodes: LayoutNode[] = [];
    const links: LayoutLink[] = [];

    const position = (item: any, x: number, y: number, depth: number, branchIndex: number) => {
        nodes.push({
            id: item.node.id,
            label: item.node.label,
            x,
            y,
            width: item.width,
            height: item.height,
            depth,
            branchIndex,
            data: item.node,
            isCollapsed: collapsedNodeIds.has(item.node.id),
            hasChildren: item.node.children && item.node.children.length > 0,
            lines: item.lines
        });

        if (item.children.length > 0) {
            let currentY = y - (item.outerHeight / 2);
            // Re-center children block if it's smaller than parent
            if (item.outerHeight < item.height) {
                 currentY = y - (item.outerHeight / 2);
            } else {
                 // Standard tree alignment: centers children block relative to parent center Y
                 currentY = y - (item.children.reduce((acc:number, c:any) => acc + c.outerHeight, 0) + (item.children.length - 1) * GAP_Y) / 2;
            }
            
            item.children.forEach((child: any, idx: number) => {
                const nextBranchIndex = depth === 0 ? idx : branchIndex;
                const childY = currentY + (child.outerHeight / 2);
                
                // Link Generation
                links.push({
                    id: `${item.node.id}-${child.node.id}`,
                    source: { x: x + item.width, y },
                    target: { x: x + item.width + GAP_X, y: childY },
                    branchIndex: nextBranchIndex,
                    depth
                });

                position(child, x + item.width + GAP_X, childY, depth + 1, nextBranchIndex);
                currentY += child.outerHeight + GAP_Y;
            });
        }
    };

    position(rootMetrics, 0, 0, 0, 0);

    return { nodes, links };
  }, [mindMapData, collapsedNodeIds]);

  // Fit the WHOLE map to the viewport: measure the node bounding box and the container, then solve the
  // zoom + pan that centres it. The old version hardcoded pan/zoom, so wide maps were clipped (the
  // right-hand nodes ran off-screen). The <g> uses transformOrigin:center, so a local point p maps to
  // screen as  zoom*p + pan + (size/2)*(1-zoom)  →  pan = zoom*(size/2 - centre).
  const handleFitView = () => {
    const el = mapContainerRef.current;
    if (!el || layoutMap.nodes.length === 0) return;
    const rect = el.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (const n of layoutMap.nodes) {
      minX = Math.min(minX, n.x);
      maxX = Math.max(maxX, n.x + n.width);
      minY = Math.min(minY, n.y - n.height / 2);
      maxY = Math.max(maxY, n.y + n.height / 2);
    }
    // Depth-2+ nodes draw an "// ENTRY" badge + comment box to the RIGHT of node.width that the layout
    // metrics don't account for — so pad the right edge more generously than the left.
    const padL = 60, padR = 150, padY = 60;
    const bw = (maxX - minX) + padL + padR;
    const bh = (maxY - minY) + padY * 2;
    const mx = ((minX - padL) + (maxX + padR)) / 2;
    const my = (minY + maxY) / 2;
    const zoom = Math.max(0.2, Math.min(1.5, Math.min(rect.width / bw, rect.height / bh)));
    setMapZoom(zoom);
    setPan({ x: zoom * (rect.width / 2 - mx), y: zoom * (rect.height / 2 - my) });
  };

  // Auto-fit whenever the map opens or its data changes (rAF so the container has measured its size).
  useEffect(() => {
    if (!isMindMapMode || !mindMapData) return;
    const id = requestAnimationFrame(() => handleFitView());
    return () => cancelAnimationFrame(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isMindMapMode, mindMapData, layoutMap]);

  const touchState = useRef<{ mode: 'none' | 'pan' | 'pinch'; lastX: number; lastY: number; startDist: number; startZoom: number }>({ mode: 'none', lastX: 0, lastY: 0, startDist: 0, startZoom: 1 });

  const handleMapMouseDown = (e: React.MouseEvent) => {
    if (e.button !== 0) return;
    setIsPanning(true);
    lastMousePos.current = { x: e.clientX, y: e.clientY };
  };

  const handleMapMouseMove = (e: React.MouseEvent) => {
    if (!isPanning) return;
    const dx = e.clientX - lastMousePos.current.x;
    const dy = e.clientY - lastMousePos.current.y;
    setPan(prev => ({ x: prev.x + dx, y: prev.y + dy }));
    lastMousePos.current = { x: e.clientX, y: e.clientY };
  };

  const handleMapMouseUp = () => {
    setIsPanning(false);
  };

  // Touch: one-finger pan + two-finger pinch-zoom. The container also sets touch-action:none so the
  // browser doesn't hijack the gesture for page scroll/zoom. Without these the map was completely
  // immovable on mobile — only mouse events were wired (IMG_0908).
  const handleMapTouchStart = (e: React.TouchEvent) => {
    if (e.touches.length === 1) {
      touchState.current = { mode: 'pan', lastX: e.touches[0].clientX, lastY: e.touches[0].clientY, startDist: 0, startZoom: mapZoom };
      setIsPanning(true);
    } else if (e.touches.length === 2) {
      const dx = e.touches[0].clientX - e.touches[1].clientX;
      const dy = e.touches[0].clientY - e.touches[1].clientY;
      touchState.current = {
        mode: 'pinch',
        startDist: Math.hypot(dx, dy),
        startZoom: mapZoom,
        lastX: (e.touches[0].clientX + e.touches[1].clientX) / 2,
        lastY: (e.touches[0].clientY + e.touches[1].clientY) / 2,
      };
      setIsPanning(true);
    }
  };

  const handleMapTouchMove = (e: React.TouchEvent) => {
    const st = touchState.current;
    if (st.mode === 'pan' && e.touches.length === 1) {
      const dx = e.touches[0].clientX - st.lastX;
      const dy = e.touches[0].clientY - st.lastY;
      st.lastX = e.touches[0].clientX;
      st.lastY = e.touches[0].clientY;
      setPan(prev => ({ x: prev.x + dx, y: prev.y + dy }));
    } else if (st.mode === 'pinch' && e.touches.length === 2) {
      const dx = e.touches[0].clientX - e.touches[1].clientX;
      const dy = e.touches[0].clientY - e.touches[1].clientY;
      const dist = Math.hypot(dx, dy);
      if (st.startDist > 0) setMapZoom(Math.max(0.2, Math.min(3, st.startZoom * (dist / st.startDist))));
      const mx = (e.touches[0].clientX + e.touches[1].clientX) / 2;
      const my = (e.touches[0].clientY + e.touches[1].clientY) / 2;
      setPan(prev => ({ x: prev.x + (mx - st.lastX), y: prev.y + (my - st.lastY) }));
      st.lastX = mx;
      st.lastY = my;
    }
  };

  const handleMapTouchEnd = (e: React.TouchEvent) => {
    if (e.touches.length === 0) {
      touchState.current.mode = 'none';
      setIsPanning(false);
    } else if (e.touches.length === 1) {
      touchState.current.mode = 'pan';
      touchState.current.lastX = e.touches[0].clientX;
      touchState.current.lastY = e.touches[0].clientY;
    }
  };

  const exportToDocx = async () => {
    if (!mindMapData) return;
    
    const childrenToParagraphs = (node: MindMapNode, level: number): Paragraph[] => {
        const paras = [
             new Paragraph({
                // 规格：章节标题(二号44hp)/分类(三号32hp)/items(四号28hp)/bullets(五号21hp)；
                // 分类(WORDS/SENTENCES/PHRASES)=主题蓝，其余一律黑；标题+分类+items 加粗；
                // definition/comment 斜体。Word 底色恒白。
                children: [new TextRun({
                  text: node.label,
                  bold: level <= 1, // 标题+分类加粗；items 不加粗
                  italics: node.type === 'definition' || node.type === 'note',
                  size: level === 0 ? 44 : level === 1 ? 32 : level === 2 ? 28 : 21, // half-points: 二/三/四/五号
                  color: level === 1 ? themeHex('--neon-cyan', '#00f3ff').replace('#', '').toUpperCase() : '000000',
                })],
                heading: level === 0 ? HeadingLevel.TITLE : level === 1 ? HeadingLevel.HEADING_1 : level === 2 ? HeadingLevel.HEADING_2 : undefined,
                // Single-line definition/note: no bullets, both flush — items are separated by a
                // trailing blank line instead.
                bullet: undefined,
             })
        ];
        if (node.children) {
            node.children.forEach(child => {
                paras.push(...childrenToParagraphs(child, level + 1));
            });
        }
        if (node.type === 'item') paras.push(new Paragraph({})); // blank line closes each item
        return paras;
    };

    const docChildren = childrenToParagraphs(mindMapData, 0);
    // Watermark lives in the PAGE FOOTER (centred), not the body. Word pages are white, so
    // Decod renders in zinc instead of the theme's white.
    let wmFooter: Footer | undefined;
    if (isFreeTier()) {
      // Word pages are white. Ebook keeps the THEME BLUE untouched (user call); Decod uses the
      // theme's own dark fg on light themes and zinc on dark themes (whose white fg vanishes).
      const curTheme = document.documentElement.dataset.theme || 'cyber';
      const docxFg = (curTheme === 'paper' || curTheme === 'sepia') ? themeHex('--fg-hi', '#111111') : '#3F3F46';
      const wm = themedWordmarkCanvas(56, 0.7, { fg: docxFg, accent: themeHex('--neon-cyan', '#00f3ff') }); // hi-res raster — shown at 96pt
      if (wm) {
        const b64 = wm.canvas.toDataURL('image/png').split(',')[1];
        const bytes = Uint8Array.from(atob(b64), ch => ch.charCodeAt(0));
        wmFooter = new Footer({
          children: [new Paragraph({
            alignment: AlignmentType.CENTER,
            children: [new ImageRun({ data: bytes, transformation: { width: 96, height: Math.round(96 * wm.height / wm.width) } })],
          })],
        });
      }
    }
    const doc = new Document({
        sections: [{
            properties: {},
            ...(wmFooter ? { footers: { default: wmFooter } } : {}),
            children: docChildren,
        }],
    });

    const blob = await Packer.toBlob(doc);
    const filename = `${mindMapFileBase()}.docx`;
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.click();
    URL.revokeObjectURL(url);
    if (bookId) {
      const key = buildCacheKey(bookId, activeChapter?.id || 0, 'mind-map-docx', 'latest');
      saveFile(key, blob, {
        filename,
        mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        timestamp: Date.now(),
        bookId,
        bookTitle,
        chapterId: activeChapter?.id || 0,
        componentSource: 'notebook',
        fileType: 'mind-map-docx',
      }).catch(e => console.warn('Cache save failed:', e));
    }
  };

  const exportToXmind = async () => {
    if (!mindMapData) return;
    
    const zip = new JSZip();
    const mapNodeToTopic = (node: MindMapNode): any => {
        const topic: any = {
            "id": node.id,
            "title": node.label,
            "structureClass": "org.xmind.ui.map.unbalanced"
        };
        if (node.children && node.children.length > 0) {
            topic["children"] = {
                "attached": node.children.map(mapNodeToTopic)
            };
        }
        return topic;
    };

    const rootTopic = mapNodeToTopic(mindMapData);
    const manifestEntries: Record<string, object> = { "content.json": {}, "metadata.json": {} };
    if (isFreeTier()) {
      const wm = themedWordmarkCanvas(28, 0.7); // transparent — the sheet canvas is themed
      if (wm) {
        zip.file("resources/wordmark.png", wm.canvas.toDataURL('image/png').split(',')[1], { base64: true });
        rootTopic.image = { src: "xap:resources/wordmark.png", height: 36 };
        manifestEntries["resources/wordmark.png"] = {};
      }
    }
    // Sheet theme mirrors the APP theme: canvas = void-1, central topic = accent, branch/sub
    // cards = void-2 with themed text, lines = accent. XMind honours these zen-format keys.
    const accentHex = themeHex('--neon-cyan', '#00f3ff');
    const fgHex = themeHex('--fg-hi', '#e2e8f0');
    // v2 (user spec): title + category rows are FRAMELESS transparent text (title/categories
    // in theme blue); only concrete items get a card — no fill, theme-blue border, body text.
    const sheetTheme = {
      map: { properties: { 'svg:fill': themeHex('--void-1', '#050505'), 'line-color': accentHex } },
      centralTopic: { properties: { 'svg:fill': 'none', 'border-line-width': '0pt', 'fo:color': accentHex, 'fo:font-family': 'Share Tech Mono', 'line-color': accentHex } },
      mainTopic: { properties: { 'svg:fill': 'none', 'border-line-width': '0pt', 'fo:color': accentHex, 'line-color': accentHex } },
      subTopic: { properties: { 'svg:fill': 'none', 'border-line-width': '1pt', 'border-line-color': accentHex, 'fo:color': fgHex, 'line-color': accentHex } },
      floatingTopic: { properties: { 'svg:fill': 'none', 'fo:color': fgHex } },
    }
    const content = [
        {
            "id": "sheet-1",
            "class": "sheet",
            "title": "Sheet 1",
            "theme": sheetTheme,
            "rootTopic": rootTopic
        }
    ];

    zip.file("content.json", JSON.stringify(content));
    zip.file("manifest.json", JSON.stringify({
        "file-entries": manifestEntries
    }));
    zip.file("metadata.json", "{}");

    const blob = await zip.generateAsync({ type: "blob" });
    const filename = `${mindMapFileBase()}.xmind`;
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.click();
    URL.revokeObjectURL(url);
    if (bookId) {
      const key = buildCacheKey(bookId, activeChapter?.id || 0, 'mind-map-xmind', 'latest');
      saveFile(key, blob, {
        filename,
        mimeType: 'application/x-xmind',
        timestamp: Date.now(),
        bookId,
        bookTitle,
        chapterId: activeChapter?.id || 0,
        componentSource: 'notebook',
        fileType: 'mind-map-xmind',
      }).catch(e => console.warn('Cache save failed:', e));
    }
  };

  // kind 'png' returns the rendered map as a shareable image (≤2560px) instead of a PDF —
  // social targets (X, Instagram…) reject document attachments, so SHARE is always the PNG
  // while the pro formats (xmind/docx/pdf) stay download-only.
  const buildMindMapPdfBlob = async (kind: 'pdf' | 'png' = 'pdf'): Promise<{ blob: Blob; filename: string } | null> => {
    if (!layoutMap.nodes.length) return null;

    try {
        let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
        for (const node of layoutMap.nodes) {
            minX = Math.min(minX, node.x - 20);
            minY = Math.min(minY, node.y - node.height / 2 - 20);
            maxX = Math.max(maxX, node.x + node.width + 30);
            maxY = Math.max(maxY, node.y + node.height / 2 + 20);
        }
        for (const node of layoutMap.nodes) {
            if (node.hasChildren) {
                maxX = Math.max(maxX, node.x + node.width + 20);
            }
        }

        const NEON_BLUE_VAL = themeHex('--neon-cyan', '#00f3ff');
        const NEON_GREEN_VAL = themeHex('--slot-green', '#39ff14');
        const NEON_YELLOW_VAL = themeHex('--neon-yellow', '#facc15');
        const NEON_RED_VAL = themeHex('--neon-red', '#ff003c');

        const padding = 40;
        const fullW = maxX - minX + padding * 2;
        const fullH = maxY - minY + padding * 2;

        let svgParts: string[] = [];
        svgParts.push(`<svg xmlns="http://www.w3.org/2000/svg" width="${fullW}" height="${fullH}" viewBox="${minX - padding} ${minY - padding} ${fullW} ${fullH}">`);
        svgParts.push(`<rect x="${minX - padding}" y="${minY - padding}" width="${fullW}" height="${fullH}" fill="${themeHex('--void-1', '#050505')}"/>`);
        svgParts.push(`<defs><filter id="neon-glow-pdf" x="-10000" y="-10000" width="20000" height="20000" filterUnits="userSpaceOnUse"><feGaussianBlur stdDeviation="3" result="coloredBlur"/><feMerge><feMergeNode in="coloredBlur"/><feMergeNode in="SourceGraphic"/></feMerge></filter></defs>`);

        for (const link of layoutMap.links) {
            const pathD = `M ${link.source.x} ${link.source.y} C ${link.source.x + 80} ${link.source.y}, ${link.target.x - 80} ${link.target.y}, ${link.target.x} ${link.target.y}`;
            svgParts.push(`<path d="${pathD}" fill="none" stroke="${NEON_BLUE_VAL}" stroke-width="2" stroke-opacity="0.8" stroke-linecap="round" filter="url(#neon-glow-pdf)"/>`);
        }

        for (const node of layoutMap.nodes) {
            const isRoot = node.depth === 0;
            const fontSize = Math.max(12, 18 - node.depth * 2);
            const isContainer = node.data.type === 'item' || node.data.type === 'definition' || node.data.type === 'note';
            const ty = node.y - node.height / 2;

            let badgeColor = NEON_BLUE_VAL;
            let badgeText = "";
            if (node.data.type === 'item') { badgeText = "ENTRY"; badgeColor = NEON_GREEN_VAL; }
            else if (node.data.type === 'definition') { badgeText = "DEFINITION"; badgeColor = NEON_RED_VAL; }
            else if (node.data.type === 'note') { badgeText = "USER_NOTE"; badgeColor = NEON_YELLOW_VAL; }

            if (isContainer) {
                svgParts.push(`<rect x="${node.x}" y="${ty}" width="${node.width}" height="${node.height}" rx="8" ry="8" fill="${themeHex('--void-2', '#0a0a0c')}" stroke="${NEON_BLUE_VAL}50" stroke-width="1"/>`);
                svgParts.push(`<rect x="${node.x}" y="${ty}" width="4" height="${node.height}" rx="2" fill="${NEON_BLUE_VAL}"/>`);
                if (badgeText) {
                    svgParts.push(`<text x="${node.x + 16}" y="${ty + 16}" font-size="10" font-family="monospace" fill="${badgeColor}" letter-spacing="0.1em">${badgeText}</text>`);
                }
                const escapedLines = node.lines.map(l => l.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'));
                svgParts.push(`<text x="${node.x + 16}" y="${ty + 38}" font-size="13" font-family="sans-serif" fill="${themeHex('--fg-hi', '#f4f4f5')}">`);
                escapedLines.forEach((line, i) => {
                    svgParts.push(`<tspan x="${node.x + 16}" dy="${i === 0 ? 0 : 22}">${line}</tspan>`);
                });
                svgParts.push(`</text>`);
            } else {
                const escapedLines = node.lines.map(l => l.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'));
                svgParts.push(`<text x="${node.x + node.width / 2}" y="${ty + node.height / 2 + fontSize / 3 - (node.lines.length - 1) * fontSize * 0.6}" text-anchor="middle" fill="${NEON_BLUE_VAL}" font-size="${fontSize}" font-family="monospace" font-weight="${isRoot ? '900' : 'bold'}">`);
                escapedLines.forEach((line, i) => {
                    svgParts.push(`<tspan x="${node.x + node.width / 2}" dy="${i === 0 ? 0 : '1.2em'}">${line}</tspan>`);
                });
                svgParts.push(`</text>`);
                if (!isRoot) {
                    svgParts.push(`<line x1="${node.x}" y1="${ty + node.height}" x2="${node.x + node.width}" y2="${ty + node.height}" stroke="${NEON_BLUE_VAL}" stroke-width="1" stroke-opacity="0.5"/>`);
                }
                if (node.hasChildren) {
                    const cx = node.x + node.width + 12;
                    const cy = node.y;
                    svgParts.push(`<circle cx="${cx}" cy="${cy}" r="4" fill="${themeHex('--void-1', '#050505')}" stroke="${NEON_BLUE_VAL}" stroke-width="1.5"/>`);
                    if (node.isCollapsed) {
                        svgParts.push(`<path d="M ${cx - 2} ${cy} L ${cx + 2} ${cy} M ${cx} ${cy - 2} L ${cx} ${cy + 2}" stroke="${NEON_BLUE_VAL}" stroke-width="1.5" stroke-linecap="round"/>`);
                    } else {
                        svgParts.push(`<path d="M ${cx - 2} ${cy} L ${cx + 2} ${cy}" stroke="${NEON_BLUE_VAL}" stroke-width="1.5" stroke-linecap="round"/>`);
                    }
                }
            }
        }

        svgParts.push(`</svg>`);
        const svgString = svgParts.join('');

        const scaleFactor = 3;
        const canvas = document.createElement('canvas');
        canvas.width = fullW * scaleFactor;
        canvas.height = fullH * scaleFactor;
        const ctx = canvas.getContext('2d')!;

        const svgBlob = new Blob([svgString], { type: 'image/svg+xml;charset=utf-8' });
        const svgUrl = URL.createObjectURL(svgBlob);
        const img = new Image();
        img.src = svgUrl;
        await new Promise<void>((resolve, reject) => {
            img.onload = () => resolve();
            img.onerror = reject;
        });
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        URL.revokeObjectURL(svgUrl);
        if (kind === 'png') {
          // Share image = an A4-ratio "page" (orientation follows the map's aspect), map
          // fit-centred on the theme canvas — same layout rules as the PDF, raster ~200dpi.
          const wide = fullW >= fullH;
          const K = 2.78; // pt → px (≈200 dpi)
          const pw = Math.round((wide ? 841.89 : 595.28) * K);
          const ph = Math.round((wide ? 595.28 : 841.89) * K);
          const pm = Math.round(24 * K);
          const aw = pw - pm * 2, ah = ph - pm * 2;
          const fitPx = Math.min(aw / canvas.width, ah / canvas.height);
          const dw = Math.round(canvas.width * fitPx), dh = Math.round(canvas.height * fitPx);
          const page = document.createElement('canvas');
          page.width = pw; page.height = ph;
          const pctx = page.getContext('2d')!;
          pctx.fillStyle = themeHex('--void-1', '#050505');
          pctx.fillRect(0, 0, pw, ph);
          pctx.drawImage(canvas, (pw - dw) / 2, (ph - dh) / 2, dw, dh);
          const png: Blob | null = await new Promise(res => page.toBlob(b => res(b), 'image/png'));
          return png ? { blob: png, filename: `${mindMapFileBase()}.png` } : null;
        }
        // ONE A4 page, orientation auto (wide map → landscape). The whole map scales to fit
        // the printable area — PDF zooms losslessly, so pagination (which guillotined rows at
        // page seams) was the wrong tool. Free-tier wordmark sits centred in the bottom margin.
        const isWide = fullW >= fullH;
        const A4W = isWide ? 841.89 : 595.28, A4H = isWide ? 595.28 : 841.89, PM = 24, FOOTER = 26;
        const availW = A4W - PM * 2;
        const availH = A4H - PM * 2 - FOOTER;
        const fit = Math.min(availW / fullW, availH / fullH);
        const drawW = fullW * fit, drawH = fullH * fit;
        const doc = new jsPDF({ orientation: isWide ? 'landscape' : 'portrait', unit: 'pt', format: 'a4' });
        doc.setFillColor(themeHex('--void-1', '#050505'));
        doc.rect(0, 0, A4W, A4H, 'F');
        doc.addImage(canvas.toDataURL('image/jpeg', 0.9), 'JPEG', (A4W - drawW) / 2, PM + (availH - drawH) / 2, drawW, drawH);
        if (isFreeTier()) {
          const wmPng = themedWordmarkCanvas(48, 0.7);
          if (wmPng) {
            const w = 72, hW = w * (wmPng.height / wmPng.width); // 72pt = 1in, same as the DOCX mark
            doc.addImage(wmPng.canvas.toDataURL('image/png'), 'PNG', (A4W - w) / 2, A4H - PM - hW, w, hW);
          }
        }
        const filename = `${mindMapFileBase()}.pdf`;
        const pdfBlob = doc.output('blob');
        return { blob: pdfBlob, filename };
    } catch (e) {
        console.error("PDF generation failed:", e);
        logError('notebook', 'export_pdf', e);
        return null;
    }
  };

  const exportToPdf = async () => {
    const result = await buildMindMapPdfBlob();
    if (!result) return;
    const { blob, filename } = result;
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.click();
    URL.revokeObjectURL(url);
    if (bookId) {
        const key = buildCacheKey(bookId, activeChapter?.id || 0, 'mind-map-pdf', 'latest');
        saveFile(key, blob, {
            filename,
            mimeType: 'application/pdf',
            timestamp: Date.now(),
            bookId,
            bookTitle,
            chapterId: activeChapter?.id || 0,
            componentSource: 'notebook',
            fileType: 'mind-map-pdf',
        }).catch(e => console.warn('Cache save failed:', e));
    }
  };

  return (
    <div className="h-full flex flex-col font-sans text-zinc-100 text-left relative overflow-hidden" style={fontStyle}>
       {/* Inject scrollbar hide styles for cleaner container look */}
       <style>{`
          .hide-scrollbar::-webkit-scrollbar { width: 4px; background: transparent; }
          .hide-scrollbar:hover::-webkit-scrollbar { background: rgba(255, 255, 255, 0.05); }
          .hide-scrollbar::-webkit-scrollbar-thumb { background: transparent; border-radius: 4px; }
          .hide-scrollbar:hover::-webkit-scrollbar-thumb { background: rgba(0, 243, 255, 0.3); }
          .annot-ta::placeholder { font-size: 11px; }
       `}</style>

       <div className="hud-panel mb-1.5 md:mb-2 flex items-center justify-between shrink-0 w-full flex-wrap gap-2 z-20">
           <div className="hidden md:flex items-center gap-4">
               <div className="flex items-center gap-2 text-fg-hi font-bold tracking-widest uppercase font-mono text-[11px]">
                   <NotebookIcon size={16} className="text-neon-cyan" />
                   <span>Mem_Log</span>
               </div>
           </div>
           <div className="flex items-center gap-2 md:gap-3 flex-1 md:flex-none justify-between md:justify-end">
               <div className="select-group">
                    <div className="flex items-center gap-1 md:gap-1.5">
                        <div className="p-1 md:p-1.5 text-zinc-500"><BookOpen size={13} /></div>
                        <NativeSelect
                            value={activeChapterFilter}
                            onChange={(e) => setActiveChapterFilter(e.target.value)}
                            className="bg-transparent text-[10px] md:text-[11px] text-neon-cyan outline-none cursor-pointer font-mono uppercase w-[80px] md:w-[112px] bg-void-1"
                        >
                            <option value="all">ALL CHAPTERS</option>
                            {chapterTitles.map(t => <option key={t} value={t}>{t}</option>)}
                        </NativeSelect>
                    </div>
                    <div className="w-[1px] h-3.5 bg-zinc-700"></div>
                    <div className="flex items-center gap-1 md:gap-1.5">
                        <div className="p-1 md:p-1.5 text-zinc-500"><Quote size={13} /></div>
                        <NativeSelect
                            value={activeFilter}
                            onChange={(e) => setActiveFilter(e.target.value as FilterType)}
                            className="bg-transparent text-[10px] md:text-[11px] text-neon-cyan outline-none cursor-pointer font-mono uppercase w-[80px] md:w-[112px] bg-void-1"
                        >
                            <option value="all">ALL ITEMS</option>
                            <option value="word">WORDS</option>
                            <option value="phrase">PHRASES</option>
                            <option value="sentence">SENTENCES</option>
                        </NativeSelect>
                    </div>
               </div>

               <button
                  onClick={handleInitiateMindMap}
                  disabled={filteredItems.length === 0}
                  title={genButton({ generating: isGeneratingMap, resultExists: hasInitiatedMap }).title}
                  className={`btn-action ${isGeneratingMap ? 'btn-stop' : 'btn-go'}`}
               >
                   {isGeneratingMap ? <Square size={13} fill="currentColor" /> : hasInitiatedMap ? <RefreshCw size={13} /> : <Sparkles size={13} />}
                   {genButton({ generating: isGeneratingMap, resultExists: hasInitiatedMap }).label}
               </button>
           </div>
       </div>

       {isMindMapMode ? (
           <div
             className="flex-1 bg-void-1 border border-zinc-800 rounded-lg relative overflow-hidden flex flex-col items-center justify-center animate-fade-in group touch-none"
             ref={mapContainerRef}
             onMouseDown={handleMapMouseDown}
             onMouseMove={handleMapMouseMove}
             onMouseUp={handleMapMouseUp}
             onMouseLeave={handleMapMouseUp}
             onTouchStart={handleMapTouchStart}
             onTouchMove={handleMapTouchMove}
             onTouchEnd={handleMapTouchEnd}
             onWheel={(e) => setMapZoom(z => Math.max(0.2, Math.min(3, z - e.deltaY * 0.001)))}
           >
               {/* Background Grid */}
               <div className="absolute inset-0 upload-screen pointer-events-none"></div>
               
               {/* Floating Controls in Top Right */}
               <div className="absolute top-2 right-2 md:top-4 md:right-4 flex flex-wrap justify-end gap-1.5 md:gap-2 z-50 max-w-[calc(100%-16px)] md:max-w-none">
                    <button onClick={handleFitView} className="w-8 h-8 md:w-10 md:h-10 !min-h-0 flex items-center justify-center bg-void-1 border border-zinc-800 hover:border-neon-cyan text-zinc-400 hover:text-neon-cyan rounded-full transition-colors shadow-lg shrink-0" title="Fit View"><Scan size={14}/></button>
                    <button onClick={() => setMapZoom(z => Math.max(0.2, z - 0.1))} aria-label="Zoom out" className="w-8 h-8 md:w-10 md:h-10 !min-h-0 flex items-center justify-center bg-void-1 border border-zinc-800 hover:border-neon-cyan text-zinc-400 hover:text-neon-cyan rounded-full transition-colors shadow-lg shrink-0"><ZoomOut size={14}/></button>
                    <button onClick={() => setMapZoom(z => Math.min(3, z + 0.1))} aria-label="Zoom in" className="w-8 h-8 md:w-10 md:h-10 !min-h-0 flex items-center justify-center bg-void-1 border border-zinc-800 hover:border-neon-cyan text-zinc-400 hover:text-neon-cyan rounded-full transition-colors shadow-lg shrink-0"><ZoomIn size={14}/></button>
                    <div className="hidden md:block w-[1px] h-10 bg-zinc-800 mx-0.5"></div>
                    <button onClick={exportToXmind} className="w-8 h-8 md:w-10 md:h-10 !min-h-0 flex items-center justify-center bg-void-1 border border-zinc-800 hover:border-neon-cyan text-zinc-400 hover:text-neon-cyan rounded-full transition-colors shadow-lg shrink-0" title="Export as Xmind"><Network size={14}/></button>
                    <button onClick={exportToDocx} className="w-8 h-8 md:w-10 md:h-10 !min-h-0 flex items-center justify-center bg-void-1 border border-zinc-800 hover:border-neon-cyan text-zinc-400 hover:text-neon-cyan rounded-full transition-colors shadow-lg shrink-0" title="Export as Docx"><FileText size={14}/></button>
                    <button onClick={exportToPdf} className="w-8 h-8 md:w-10 md:h-10 !min-h-0 flex items-center justify-center bg-void-1 border border-zinc-800 hover:border-neon-cyan text-zinc-400 hover:text-neon-cyan rounded-full transition-colors shadow-lg shrink-0" title="Export as PDF"><FileDown size={14}/></button>
                    <button onClick={async () => { const result = await buildMindMapPdfBlob('png'); if (result) shareFile(result.blob, result.filename, `Mind Map - ${mindMapData?.label || activeChapter?.title || bookTitle || 'DecodEbook'}`); }} className="w-8 h-8 md:w-10 md:h-10 !min-h-0 flex items-center justify-center bg-void-1 border border-zinc-800 hover:border-neon-cyan text-zinc-400 hover:text-neon-cyan rounded-full transition-colors shadow-lg shrink-0" title="Share"><Share2 size={14}/></button>
                    <button onClick={() => setIsMindMapMode(false)} className="w-8 h-8 md:w-10 md:h-10 !min-h-0 flex items-center justify-center bg-void-1 border border-zinc-800 hover:border-neon-red text-neon-red rounded-full transition-colors shadow-lg shrink-0" title="Exit Map"><X size={14}/></button>
               </div>

               {isGeneratingMap ? (
                   <div className="z-10"><Loader text="GENERATING_MAP..." /></div>
               ) : mapError ? (
                   <div className="z-10 animate-fade-in"><StatusMessage variant="error" title={mapError} action={{ label: 'Retry', onClick: handleInitiateMindMap }} /></div>
               ) : mindMapData ? (
                   <div className="w-full h-full overflow-hidden flex items-center justify-center cursor-grab active:cursor-grabbing">
                       <svg 
                        width="100%" 
                        height="100%"
                        style={{ pointerEvents: 'none' }}
                       >
                         <defs>
                            <filter id="neon-glow" x="-10000" y="-10000" width="20000" height="20000" filterUnits="userSpaceOnUse">
                                <feGaussianBlur stdDeviation="3" result="coloredBlur"/>
                                <feMerge>
                                    <feMergeNode in="coloredBlur"/>
                                    <feMergeNode in="SourceGraphic"/>
                                </feMerge>
                            </filter>
                         </defs>
                         <g 
                            style={{ 
                                transform: `translate(${pan.x}px, ${pan.y}px) scale(${mapZoom})`, 
                                transition: isPanning ? 'none' : 'transform 0.3s cubic-bezier(0.25, 0.8, 0.25, 1)',
                                transformOrigin: 'center',
                                pointerEvents: 'auto',
                                willChange: 'transform'
                            }}
                         >
                            {/* Render Links First */}
                            {layoutMap.links.map(link => {
                                const pathD = `M ${link.source.x} ${link.source.y} C ${link.source.x + 80} ${link.source.y}, ${link.target.x - 80} ${link.target.y}, ${link.target.x} ${link.target.y}`;
                                return (
                                    <path 
                                        key={link.id}
                                        d={pathD}
                                        fill="none"
                                        stroke={NEON_BLUE}
                                        strokeWidth={2}
                                        strokeOpacity="0.9"
                                        strokeLinecap="round"
                                    />
                                );
                            })}

                            {/* Render Nodes */}
                            {layoutMap.nodes.map(node => {
                                const isRoot = node.depth === 0;
                                const fontSize = Math.max(12, 18 - node.depth * 2);
                                
                                const isContainer = node.data.type === 'item' || node.data.type === 'definition' || node.data.type === 'note';
                                
                                let badgeColor = NEON_BLUE;
                                let badgeText = "";
                                if (node.data.type === 'item') { badgeText = "ENTRY"; badgeColor = NEON_GREEN; }
                                else if (node.data.type === 'definition') { badgeText = "DEFINITION"; badgeColor = NEON_RED; }
                                else if (node.data.type === 'note') { badgeText = "USER_NOTE"; badgeColor = NEON_YELLOW; }

                                return (
                                    <g 
                                        key={node.id} 
                                        transform={`translate(${node.x},${node.y - node.height / 2})`}
                                        className="cursor-pointer"
                                        onClick={(e) => node.hasChildren ? toggleNodeCollapse(node.id, e) : null}
                                    >
                                        {isContainer ? (
                                            <>
                                                {/* Card background */}
                                                <rect
                                                    x={0} y={0}
                                                    width={node.width} height={node.height}
                                                    rx={8} ry={8}
                                                    fill="var(--void-2)"
                                                    stroke={`${NEON_BLUE}50`}
                                                    strokeWidth={1}
                                                />
                                                {/* Left accent bar */}
                                                <rect x={0} y={0} width={4} height={node.height} rx={2} fill={NEON_BLUE} />
                                                {/* Badge */}
                                                <text
                                                    x={16} y={16}
                                                    fontSize={10}
                                                    fontFamily="Share Tech Mono, monospace"
                                                    fill={badgeColor}
                                                    letterSpacing="0.1em"
                                                >
                                                    {badgeText}
                                                </text>
                                                {/* Body text */}
                                                <text
                                                    x={16} y={38}
                                                    fontSize={13}
                                                    fontFamily="sans-serif"
                                                    fill="var(--fg-hi)"
                                                >
                                                    {node.lines.map((line, i) => (
                                                        <tspan x={16} dy={i === 0 ? 0 : 22} key={i}>{line}</tspan>
                                                    ))}
                                                </text>
                                            </>
                                        ) : (
                                            <>
                                                {/* Invisible Hit Area */}
                                                <rect 
                                                    x={-10} 
                                                    y={-5} 
                                                    width={node.width + 20} 
                                                    height={node.height + 10} 
                                                    fill="transparent" 
                                                />
                                                
                                                <text
                                                    x={node.width / 2}
                                                    y={node.height / 2 + fontSize / 3 - (node.lines.length - 1) * fontSize * 0.6}
                                                    textAnchor="middle"
                                                    fill={NEON_BLUE} 
                                                    fontSize={fontSize} 
                                                    fontFamily="Share Tech Mono, monospace"
                                                    fontWeight={isRoot ? '900' : 'bold'}
                                                    pointerEvents="none"
                                                >
                                                    {node.lines.map((line, i) => (
                                                        <tspan x={node.width / 2} dy={i === 0 ? 0 : '1.2em'} key={i}>{line}</tspan>
                                                    ))}
                                                </text>

                                                {!isRoot && (
                                                    <line 
                                                        x1={0} y1={node.height} 
                                                        x2={node.width} y2={node.height} 
                                                        stroke={NEON_BLUE} 
                                                        strokeWidth={1}
                                                        strokeOpacity={0.5}
                                                    />
                                                )}
                                                
                                                {/* Expansion Indicator */}
                                                {node.hasChildren && (
                                                    <g transform={`translate(${node.width + 12}, ${node.height / 2})`}>
                                                        <circle r="4" fill="var(--void-1)" stroke={NEON_BLUE} strokeWidth="1.5" />
                                                        {node.isCollapsed ? (
                                                            <path d="M -2 0 L 2 0 M 0 -2 L 0 2" stroke={NEON_BLUE} strokeWidth="1.5" strokeLinecap="round" />
                                                        ) : (
                                                             <path d="M -2 0 L 2 0" stroke={NEON_BLUE} strokeWidth="1.5" strokeLinecap="round" />
                                                        )}
                                                    </g>
                                                )}
                                            </>
                                        )}
                                    </g>
                                );
                            })}
                         </g>
                       </svg>
                   </div>
               ) : (
                   <div className="text-zinc-500 font-mono text-sm">FAILED_TO_RENDER_MAP</div>
               )}
           </div>
       ) : (
           <>
               {isGeneratingMap ? (
                   <div className="flex-1 flex flex-col items-center justify-center animate-fade-in">
                       <Loader text="GENERATING_MAP..." />
                   </div>
               ) : items.length === 0 ? (
                   <EmptyState icon={NotebookIcon} label="Mem_Core_Idle" className="flex-1 animate-fade-in" />
               ) : filteredItems.length === 0 ? (
                   <EmptyState icon={NotebookIcon} label="No_Matching_Entries" className="flex-1 animate-fade-in" />
               ) : (
                   <div className="flex-1 overflow-y-auto pr-2 pb-10 custom-scrollbar space-y-1.5 content-font">
                       {filteredItems.map((item, idx) => {
                           return (
                           <div key={item.id} className="bg-void-2 border rounded-lg px-5 py-3 relative group transition-all animate-fade-in-up pr-14 border-zinc-800 hover:border-zinc-700" style={{ animationDelay: `${Math.min(idx * 30, 300)}ms` }}>
                               <div className="absolute top-2 right-2 flex flex-col gap-1 z-20">
	                                   <button onClick={() => playPronunciation(item.id, item.text)} disabled={!!playingId && playingId !== item.id} className={`p-1.5 !min-h-0 aspect-square flex items-center justify-center rounded border border-transparent transition-all ${playingId === item.id ? 'text-neon-cyan bg-neon-cyan/10 animate-pulse' : 'text-zinc-600 hover:text-neon-cyan bg-zinc-900/50 hover:bg-neon-cyan/10'}`} title={playingId === item.id ? 'Stop' : 'Pronounce'}>{playingId === item.id ? <Square size={14} fill="currentColor" /> : <Volume2 size={14} />}</button>
                                   <button onClick={() => generateStickyNote(item)} className="p-1.5 !min-h-0 aspect-square flex items-center justify-center text-zinc-600 hover:text-neon-cyan bg-zinc-900/50 hover:bg-neon-cyan/10 rounded border border-transparent hover:border-neon-cyan/20 transition-all" title="Export"><ImageDown size={14} /></button>
                                   <button onClick={() => { const canvas = buildStickyNoteCanvas(item); if (!canvas) return; canvas.toBlob((blob) => { if (blob) { const fn = `Note-${item.sourceChapter ? titleCase(item.sourceChapter, 20) : 'Unfiled'}-${item.type}-${titleCase(item.text.substring(0, 40), 30)}.png`; shareFile(blob, fn, item.text.substring(0, 50)); } }, 'image/png'); }} className="p-1.5 !min-h-0 aspect-square flex items-center justify-center text-zinc-600 hover:text-neon-cyan bg-zinc-900/50 hover:bg-neon-cyan/10 rounded border border-transparent hover:border-neon-cyan/20 transition-all" title="Share"><Share2 size={14} /></button>
                                   <button onClick={() => onDelete(item.id)} className="p-1.5 !min-h-0 aspect-square flex items-center justify-center text-zinc-600 hover:text-neon-red bg-zinc-900/50 hover:bg-neon-red/10 rounded border border-transparent hover:border-neon-red/20 transition-all" title="Purge Entry"><Trash2 size={14} /></button>
                               </div>
                               <div className="flex items-start gap-4">
                                   <div className="mt-1 shrink-0">{item.type === 'sentence' ? <Quote size={16} className="text-neon-cyan" /> : item.type === 'phrase' ? <Hash size={16} className="text-neon-cyan" style={{ transform: 'skewX(-12deg)' }} /> : <Type size={16} className="text-neon-cyan" />}</div>
                                   <div className="flex-1 min-w-0 space-y-3">
                                       <div><p className="text-fg-hi text-base font-medium leading-relaxed font-serif break-words"><span style={item.inked ? inkLineStyle(settings.inkLine || 'full', inkHex(settings.highlightColor)) : undefined}>{item.text}</span></p>
                                           <div className="flex items-center gap-2 mt-2 flex-nowrap min-w-0 text-[10px] font-mono text-zinc-500">
                                               {/* Single-book app → the book is implied; show only chapter + time. */}
                                               {item.sourceChapter && <><span className="truncate shrink min-w-0">{item.sourceChapter}</span><span className="text-zinc-600 shrink-0">|</span></>}
                                               <span className="shrink-0 whitespace-nowrap">{formatDateTime(item.timestamp)}</span>
                                           </div>
                                       </div>
                                       {item.definition && (
                                           <div className="bg-void-0/50 p-3 rounded border border-zinc-900"><p className="text-xs text-zinc-500 italic font-mono leading-relaxed whitespace-pre-line">{item.definition.replace(/:\s*\n+/g, ': ').replace(/\n{2,}/g, '\n').replace(/([.。!?？!])\s+([A-Z][A-Za-z() ]{2,28}):\s/g, '$1\n$2: ')}</p></div>
                                       )}
                                       <div className="mt-2"><textarea placeholder="Add annotations…" value={item.comment || ''} onChange={(e) => onUpdateComment(item.id, e.target.value)} onFocus={() => lockViewportZoom(true)} onBlur={() => lockViewportZoom(false)} className="annot-ta w-full bg-void-1 border border-zinc-800 rounded p-2 text-xs text-zinc-400 focus:border-neon-cyan focus:outline-none transition-colors min-h-[50px] resize-none font-mono" /></div>
                                   </div>
                               </div>
                           </div>
                           );
                       })}
                   </div>
               )}
           </>
       )}
    </div>
  );
};
