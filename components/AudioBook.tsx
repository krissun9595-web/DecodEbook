
import React, { useState, useEffect, useRef } from 'react';
import { exportBlob, applyExportWatermark, confirmFreeExport } from '../utils/exportGate';
import { NativeSelect } from './ui/NativeSelect';
import { Play, Pause, ChevronLeft, ChevronRight, Eye, Headphones, Download, RotateCcw, RotateCw, Columns, Globe, Settings2, Square, RefreshCw, Volume2, Minimize2, Maximize2, Activity, Share2, Copy, Languages } from 'lucide-react';
import { Sparkles } from 'lucide-react';
import { genButton } from '../utils/genButton';
import { Chapter, FileContext, AppSettings, ThemeColor, ReaderPageTarget, PdfFigure } from '../types';
import { extractChapterText, generateSpeech, translateSentences, translateFigureText, redrawFigureTranslated, logGenerationPartial, beginUsageSession, endUsageSession, getGenerationMode } from '../services/gemini';
import { ensureCredits, isInsufficientCreditsError, getCachedTier, openAccount } from '../services/credits';
import { creditsForAction } from '../services/pricing';
import { getSelectedVoice as getVoicePref, setSelectedVoice as setVoicePref } from '../services/voicePreference';
import { CreditNotice } from './ui/CreditNotice';
import { StatusMessage } from './ui/StatusMessage';
import { Loader } from './ui/Loader';
import { LoaderScroll } from './ui/LoaderScroll';
import { EmptyState } from './ui/EmptyState';
import { pcmToWav } from '../utils/audio';
import { createPortal } from 'react-dom';
import { saveFile, getFile, deleteFile, deleteMatchingKeys, buildCacheKey } from '../services/fileCache';
import { uploadFigureToCloud, fetchFigureFromCloud, uploadGenFileToCloud } from '../services/supabase';
import { syncBookFiguresToCloud, getFileOrCloud } from '../services/figureSync';
import { shareFile } from '../utils/share';
import { titleCase, chapterFileLabel } from '../utils/filename';
import { trackGeneration, trackShare, logError } from '../utils/analytics';
import { scrubVendor } from '../utils/scrubVendor';
import { rearrangeAndCleanText } from '../utils/textCleanup';
import { canvasFade, vizL, isLightTheme, vizHue, vizSat, canvasFadeFor } from '../utils/themeCanvas';
import {
  findTopicHeadingForExtractedText,
  findTopicHeadingAtOffset,
  findTopicHeadingBeforeOffset,
  normalizeNotesReaderText,
  paginateReaderText,
  computePageTargetSize,
  type ReaderBlock,
  type ReaderPage,
  type ReaderTopicBlock,
} from '../utils/readerStructure';
import { splitIntoSentences } from '../utils/sentenceSplit';
import { looksLikeAttributionAuthor, looksLikePersonName } from '../utils/personName';
import { inkLineStyle } from '../utils/inkLine';
import { isIOS, isTouch } from '../utils/device';
import {
  isBibleReferenceAtEnd,
  isBibleReferenceMarkerCandidate,
  isNumericTextMarkerCandidate,
  isStandaloneYearAtEnd,
} from '../utils/footnotes';

interface Props {
  chapter: Chapter;
  allChapters: Chapter[];
  fileContext: FileContext;
  settings: AppSettings;
  onSettingsUpdate: (settings: AppSettings) => void;
  bookId: string;
  bookTitle?: string;
  initialPageTarget?: ReaderPageTarget;
  onChapterChange?: (chapterId: number, pageTarget?: ReaderPageTarget) => void;
  // Report the size the reader is CURRENTLY paginating with, so the search index (only shown while the
  // sidebar is open) paginates identically and its "PG.NN" matches what the reader displays in that state.
  onPageSizeComputed?: (size: number) => void;
  // Report the current in-chapter reading position (as a pagination-independent anchor) so switching
  // modules and coming back restores the page the reader was on, not page 1.
  onReadingPositionChange?: (target: ReaderPageTarget) => void;
}

interface QuantumParticle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  size: number;
  hue: number;
  alpha: number;
  targetSize: number;
  intensity: number;
  angle: number;
  type: 'pixel' | 'data' | 'shimmer';
  life: number;
}

const VOICES = [
  { name: 'Puck', label: 'Puck (Male)', tone: 'NARRATIVE' },
  { name: 'Charon', label: 'Charon (Male)', tone: 'RESONANT' },
  { name: 'Kore', label: 'Kore (Female)', tone: 'MELODIC' },
  { name: 'Fenrir', label: 'Fenrir (Male)', tone: 'RUGGED' },
  { name: 'Zephyr', label: 'Zephyr (Female)', tone: 'SERENE' }
];

const LANGUAGES = [
  'Original', 'Arabic', 'Chinese (Simplified)', 'Chinese (Traditional)', 'Dutch', 'English', 'French', 'German', 'Hindi', 'Indonesian', 'Italian', 'Japanese', 'Korean', 'Polish', 'Portuguese', 'Russian', 'Spanish', 'Swedish', 'Thai', 'Turkish', 'Vietnamese'
];

const RATES = [0.5, 0.75, 1, 1.25, 1.5, 2];
const CONCURRENCY_LIMIT = 3;
const TTS_BATCH_SIZE = 4;
const CHAPTER_TEXT_CACHE_VERSION = 'v252-grid-colfr-fix';
const AUDIO_CACHE_VERSION = 'v10-3.8-multiblock-audio'; // v10: abandon broken 3.8 audio that kept only the LAST audio block per batch (truncated sentences + misaligned timings)
const TRANSLATION_CACHE_VERSION = 'v21-keep-index-pageref-numbers';

// Module-level store for in-flight audio generation.
// Survives component unmount/remount so generation isn't lost on tab switch.
interface InFlightAudio {
  promise: Promise<{ blob: Blob; timings: ChunkTiming[] } | null>;
  abort: () => void;
}
const inflightAudioMap = new Map<string, InFlightAudio>();

// Persist user selections across unmount/remount
let lastAudioVoice: string | null = null;
let lastAudioLanguage: string | null = null;
let lastViewMode: 'single' | 'split' | null = null;
let lastAutoScroll: boolean | null = null;
let lastVoiceSynthMinimized: boolean | null = null;

const readStoredValue = (key: string): string | null => {
  if (typeof window === 'undefined') return null;
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
};

const writeStoredValue = (key: string, value: string): void => {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // Ignore storage failures; in-memory defaults still work for this session.
  }
};

const initialAudioLanguage = (): string => {
  if (lastAudioLanguage) return lastAudioLanguage;
  const stored = readStoredValue('audiobook_audio_language');
  lastAudioLanguage = stored || 'Original';
  return lastAudioLanguage;
};

const initialViewMode = (): 'single' | 'split' => {
  if (lastViewMode) return lastViewMode;
  const stored = readStoredValue('audiobook_view_mode');
  lastViewMode = stored === 'single' ? 'single' : 'split';
  return lastViewMode;
};

const initialAutoScroll = (): boolean => {
  if (lastAutoScroll !== null) return lastAutoScroll;
  const stored = readStoredValue('audiobook_auto_scroll');
  lastAutoScroll = stored === null ? true : stored !== 'false';
  return lastAutoScroll;
};

const initialVoiceSynthMinimized = (): boolean => {
  if (lastVoiceSynthMinimized !== null) return lastVoiceSynthMinimized;
  const stored = readStoredValue('voice_synth_player_minimized');
  lastVoiceSynthMinimized = stored === null ? true : stored !== 'false';
  return lastVoiceSynthMinimized;
};

// Module-level cache for timings (keyed same as audio cache)
const timingsCache = new Map<string, ChunkTiming[]>();
// memKeys whose chapter-memory we've already back-filled to the cloud this session (push once, not on
// every chapter open) — see the cold-seed in loadOrGeneratePageTranslation.
const translationMemPushed = new Set<string>();
// Serializes translation work per chapter+language key so concurrent page/prefetch requests share one
// accumulating map instead of each re-translating and re-saving.
const translationJobMap = new Map<string, Promise<unknown>>();
// Per chapter+language key: a map of normalized-sentence -> translation. Sentence text is the STABLE
// identity (pagination-independent), so re-flowing a chapter never re-translates or re-saves.
const translationMemoryCache = new Map<string, Map<string, string>>();
// Remembers the last playback position per audio (cache key) so leaving the module
// — e.g. clicking a footnote — and returning resumes where the user left off instead
// of snapping the progress bar back to the start.
const audioPlaybackPositions = new Map<string, number>();

interface ChunkTiming {
  text: string;
  start: number;
  end: number;
  isWhitespace: boolean;
}

const timingStorageKeyFor = (audioKey: string): string => `decodebook_audio_timings:${audioKey}`;

const readStoredTimings = (audioKey: string): ChunkTiming[] | null => {
  if (typeof window === 'undefined') return null;
  try {
    const parsed = JSON.parse(window.localStorage.getItem(timingStorageKeyFor(audioKey)) || 'null');
    if (!Array.isArray(parsed)) return null;
    const timings = parsed
      .map((entry): ChunkTiming | null => {
        if (!entry || typeof entry.start !== 'number' || typeof entry.end !== 'number') return null;
        return {
          text: typeof entry.text === 'string' ? entry.text : '',
          start: entry.start,
          end: entry.end,
          isWhitespace: Boolean(entry.isWhitespace),
        };
      })
      .filter(Boolean) as ChunkTiming[];
    return timings.length > 0 ? timings : null;
  } catch {
    return null;
  }
};

const writeStoredTimings = (audioKey: string, timings: ChunkTiming[]): void => {
  if (typeof window === 'undefined' || timings.length === 0) return;
  try {
    window.localStorage.setItem(timingStorageKeyFor(audioKey), JSON.stringify(timings));
  } catch {
    // Timing persistence is best-effort; audio generation should not fail if storage is full.
  }
};

// Estimate per-sentence timings from an audio's total duration + the spoken sentences, distributing
// time in proportion to text length. Generation uses this same proportional model, so it reproduces
// equivalent timings on ANY device with NO synced sidecar — the fallback used when a loaded audio has
// none (so the reading-sentence highlight still follows playback). One entry per sentence, in order.
const buildFallbackTimings = (sentences: string[], duration: number): ChunkTiming[] => {
  const totalChars = sentences.reduce((a, s) => a + (s ? s.length : 0), 0) || 1;
  let acc = 0;
  return sentences.map((text) => {
    const dur = ((text ? text.length : 0) / totalChars) * duration;
    const start = acc; acc += dur;
    return { text, start, end: start + dur, isWhitespace: false };
  });
};

interface SentenceMap {
    pIndex: number;
    sIndex: number;
    globalIndex: number;
    text: string;
    lineBreakAfter?: boolean;
}

interface SentenceRun {
    text: string;
    globalIndex: number;
}

interface ParagraphLineRun {
    sentence: string;
    sIdx: number;
    globalIndex: number;
}

interface InkedSelection {
  text: string;
  sentenceIndex: number;
  startOffset?: number;
  source?: string;
}

interface ParagraphData {
    original: string[];
    translated: string[];
    indent?: number;
    align?: 'right' | 'center' | 'left';
    role?: 'list' | 'heading';
    // The source paragraph's FIRST line is flush (no first-line indent) — a section's opening
    // paragraph in a first-line-indent book (U+E018 from extraction). Reader drops its fixed indent.
    flushFirstLine?: boolean;
    blockQuote?: boolean;
    setoffAbove?: boolean;
    paraGap?: boolean;
    firstLineIndented?: boolean;
    setoffBelow?: boolean;
    // Whole-paragraph ITALIC (U+E026) — an epigraph/quote the source sets italic (e.g. `blockquote p{italic}`,
    // a descendant selector). Applied to the whole paragraph so it survives sentence splitting; inner <em>
    // stays as-is (it inherits the same italic in the source).
    italic?: boolean;
    // Whole-paragraph SMALL-CAPS (U+E02C) — a section head / epigraph attribution / chart-data title the
    // source sets `font-variant:small-caps`. Applied to the whole paragraph (fontVariant on the container) so
    // the ORIGINAL mixed-case text renders as true small caps instead of the flat all-caps it decoded to.
    smallCaps?: boolean;
    // Chapter-opener DROP CAP (U+E02E) — the source floats an oversized ::first-letter. Reproduced by a
    // `::first-letter` CSS class on the paragraph's first line (an inline style can't target the pseudo).
    dropCap?: boolean;
    // A heading/paragraph the source COLORS (U+E030-E035) — the reader-palette accent nearest the source
    // color by hue (Transurfing's teal headings → cyan). Kept as a hex the render applies as `color`.
    accentColor?: string;
    // A VERSE/poem stanza (U+E024 hard line breaks from extraction). Its lines render TIGHT (each on its own
    // line via lineBreakAfter, no per-line paragraph gap) and each stanza is a paragraph, so a stanza gap
    // (mt-4) sits between them — matching the source's `.poem` (margin:0) / `.poemb` (stanza break) layout.
    verse?: boolean;
    // A hanging-list entry (dialogue speaker turn / CIP field, U+E01A from extraction): the label hangs
    // at the outdent and wrapped lines indent to `indent` (the NBSP tier). Reader renders it hanging.
    hangingEntry?: boolean;
    sizeEm?: number;
    rightMarker?: boolean;
    // A side-by-side two-column region (from a two-column PDF page): each column an array of
    // paragraphs, each paragraph its sentences with a global index (so the sentences translate and
    // highlight like any other). Rendered as side-by-side columns; in split view the translated
    // columns render in the right half.
    columns?: { left: ColumnPara[]; right: ColumnPara[] };
    // An extracted PDF figure: the image bytes live in the file cache (fileType 'figure-image',
    // key bookId + id). Rendered as an inline image; carries no sentences (invisible to TTS/
    // translation/highlighting).
    figure?: { id: string };
    // A decorative horizontal rule from the source (epigraph/section divider). Carries no sentences;
    // rendered as a thin centred line in the attribution grey.
    divider?: boolean;
    dividerDouble?: boolean; // a DOUBLE rule (two close parallel lines) — a chapter deck bracket, not a single line
    // A row-major DATA TABLE (a ditto/numeric frequency table — Sovereign's dice table; an EPUB <table>).
    // Each row is a list of tokens, each token positioned at its source x-fraction (0..1 of the table's
    // width) so every column aligns exactly as the original. Rendered as absolutely-positioned rows. In
    // split view the right pane shows the same grid with WORD tokens (letter-bearing — "The sum of",
    // "spots will appear once.", "times.") translated and numbers/dittos kept verbatim; `word` marks which
    // tokens are translatable (they carry a real `gi`; numbers/dittos have gi=-1 and are never translated).
    table?: { rows: { x: number; text: string; gi: number; word: boolean }[][] };
    // A <pre> CODE / PROMPT block (U+E031 from extraction) — rendered as a set-off bordered panel with
    // `white-space:pre-wrap` in the reader's own font, preserving the source line breaks/indentation.
    code?: string;
    // The block's translatable-sentence global index — its translation fills the RIGHT panel in split view.
    codeGi?: number;
    // A 2-column LABEL|CONTENT table (U+E037 from a <th>label</th><td>content</td> table, e.g. agentic's
    // Table 11-1). Each row: a bold label + a verbatim multi-line content cell; both translatable (gi) so
    // the split-view right panel shows the translated table.
    codeTable?: { rows: { label: string; content: string; labelGi: number; contentGi: number }[] };
    // A GENERAL N-column bordered TABLE (U+E03E) — from a PDF border-grid or an EPUB <table>. Each row is a
    // list of cells (text + translatable gi + colspan); `header` marks a header row (bold). Rendered as a
    // bordered grid; split view shows the translated grid alongside. ncols = the table's column count.
    gridTable?: { cells: { paras: { text: string; gi: number }[]; row: number; col: number; rowspan: number; colspan: number; align: 'left' | 'center' | 'right'; header: boolean; noTopBorder: boolean }[]; ncols: number; nrows: number; colFr?: number[] | null; widthFrac?: number; fontEm?: number; bordered: boolean; centered: boolean };
    // An ADMONITION callout (note/tip/warning, U+E03B-E03D) — the paragraph renders inside a labelled
    // bordered box (type label on top; warning gets a red-tinted border). Body stays normal translatable prose.
    calloutType?: 'note' | 'tip' | 'warning';
    // A PDF admonition's O'Reilly icon (green monkey=tip / blue crow=note / red scorpion=warning), captured
    // as a figure-image and rendered inside the callout box. Undefined for EPUB callouts (text label only).
    calloutIconId?: string;
}

interface ColumnPara { sentences: { text: string; gi: number }[] }

const HIGHLIGHT_STYLES: Record<ThemeColor, string> = {
  indigo: 'text-neon-cyan drop-shadow-[0_0_2px_rgba(0,243,255,0.8)]',
  emerald: 'text-emerald-400 drop-shadow-[0_0_2px_rgba(52,211,153,0.8)]',
  rose: 'text-neon-red drop-shadow-[0_0_2px_rgba(255,0,60,0.8)]',
  amber: 'text-amber-400 drop-shadow-[0_0_2px_rgba(251,191,36,0.8)]',
  violet: 'text-violet-400 drop-shadow-[0_0_2px_rgba(167,139,250,0.8)]',
  pink: 'text-neon-pink drop-shadow-[0_0_2px_rgba(255,79,216,0.8)]',
  yellow: 'text-neon-yellow drop-shadow-[0_0_2px_rgba(252,238,10,0.8)]',
};

// Hyperlinks render in the app's selected accent colour (not the PDF's original link colour), so a
// link is unmistakable and easy to match against the coloured link in the source. Static strings so
// Tailwind keeps the classes.
const LINK_STYLES: Record<ThemeColor, string> = {
  indigo: 'text-neon-cyan underline decoration-neon-cyan/70 underline-offset-4 hover:text-fg-hi',
  emerald: 'text-emerald-400 underline decoration-emerald-400/70 underline-offset-4 hover:text-fg-hi',
  rose: 'text-neon-red underline decoration-neon-red/70 underline-offset-4 hover:text-fg-hi',
  amber: 'text-amber-400 underline decoration-amber-400/70 underline-offset-4 hover:text-fg-hi',
  violet: 'text-violet-400 underline decoration-violet-400/70 underline-offset-4 hover:text-fg-hi',
  pink: 'text-neon-pink underline decoration-neon-pink/70 underline-offset-4 hover:text-fg-hi',
  yellow: 'text-neon-yellow underline decoration-neon-yellow/70 underline-offset-4 hover:text-fg-hi',
};

const HIGHLIGHT_TEXT_COLORS: Record<ThemeColor, string> = {
  indigo: '#00f3ff',
  emerald: '#34d399',
  rose: '#ff003c',
  amber: '#fbbf24',
  violet: '#a78bfa',
  pink: '#ff4fd8',
  yellow: '#FCEE0A',
};

const INK_LINE_COLORS: Record<ThemeColor, string> = {
  indigo: '#00f3ff',
  emerald: '#34d399',
  rose: '#ff003c',
  amber: '#fbbf24',
  violet: '#a78bfa',
  pink: '#ff4fd8',
  yellow: '#FCEE0A',
};

// ── Interface-theme awareness ─────────────────────────────────────────────────
// Each theme remaps the 7 highlight SLOTS (same ids, same order). Inline-hex
// consumers (highlight text color, ink underline) read the active theme's value;
// class-based styles swap to a glow-free variant on light themes (a drop-shadow
// glow reads as smear on white/sepia — bold carries the emphasis instead).
const THEME_SLOT_HEX: Record<string, Record<ThemeColor, string>> = {
  cyber: HIGHLIGHT_TEXT_COLORS,
  paper: { indigo: '#005A9C', emerald: '#1B7F5C', rose: '#D62828', amber: '#E85D04', violet: '#5A189A', pink: '#C9184A', yellow: '#E09F3E' }, // Swiss set — keep in sync with index.css [data-theme='paper']
  sepia: { indigo: '#1D4E5F', emerald: '#556B2F', rose: '#8C2F39', amber: '#A0522D', violet: '#5E3A60', pink: '#A14D5A', yellow: '#8A6D1F' },
  midnight: { indigo: '#38BDF8', emerald: '#34D399', rose: '#FB7185', amber: '#FBBF24', violet: '#A78BFA', pink: '#F472B6', yellow: '#FDE047' },
};
const LIGHT_THEMES = new Set(['paper', 'sepia']);
// Same hue classes as HIGHLIGHT_STYLES (the utilities are theme-mapped via CSS vars),
// minus the glow, plus weight.
const LIGHT_HIGHLIGHT_STYLES: Record<ThemeColor, string> = {
  indigo: 'text-neon-cyan font-semibold',
  emerald: 'text-emerald-400 font-semibold',
  rose: 'text-neon-red font-semibold',
  amber: 'text-amber-400 font-semibold',
  violet: 'text-violet-400 font-semibold',
  pink: 'text-neon-pink font-semibold',
  yellow: 'text-neon-yellow font-semibold',
};
const LIGHT_LINK_STYLES: Record<ThemeColor, string> = {
  indigo: 'text-neon-cyan underline decoration-neon-cyan/70 underline-offset-4 hover:text-black',
  emerald: 'text-emerald-400 underline decoration-emerald-400/70 underline-offset-4 hover:text-black',
  rose: 'text-neon-red underline decoration-neon-red/70 underline-offset-4 hover:text-black',
  amber: 'text-amber-400 underline decoration-amber-400/70 underline-offset-4 hover:text-black',
  violet: 'text-violet-400 underline decoration-violet-400/70 underline-offset-4 hover:text-black',
  pink: 'text-neon-pink underline decoration-neon-pink/70 underline-offset-4 hover:text-black',
  yellow: 'text-neon-yellow underline decoration-neon-yellow/70 underline-offset-4 hover:text-black',
};
export const slotHexFor = (s: AppSettings): string =>
  (THEME_SLOT_HEX[s.theme || 'cyber'] || HIGHLIGHT_TEXT_COLORS)[s.highlightColor];
const hlStylesFor = (s: AppSettings): string =>
  (LIGHT_THEMES.has(s.theme || 'cyber') ? LIGHT_HIGHLIGHT_STYLES : HIGHLIGHT_STYLES)[s.highlightColor];
const linkStylesFor = (s: AppSettings): string =>
  (LIGHT_THEMES.has(s.theme || 'cyber') ? LIGHT_LINK_STYLES : LINK_STYLES)[s.highlightColor];

const TEXT_SIZES: Record<string, string> = {
  sm: 'text-[14px]',
  base: 'text-[16px]',
  lg: 'text-[18px]',
  xl: 'text-[22px]',
};
// The px behind each TEXT_SIZES class — used to scale a table's font to its SOURCE ratio (tables are often set
// smaller than body, e.g. BHI 0.75×) while still tracking the reader's chosen size.
const TEXT_SIZE_PX: Record<string, number> = { sm: 14, base: 16, lg: 18, xl: 22 };

const LINE_HEIGHTS: Record<string, string> = {
  tight: 'leading-tight',
  normal: 'leading-normal',
  relaxed: 'leading-relaxed',
  loose: 'leading-loose',
};

// The praise pages use 10pt type on 12pt baselines. Their repeating baseline deltas are 16pt from
// quote to credit and 32pt from the credit's final line to the next quote: 4pt and 20pt of extra space.
export const sourcePraiseRhythmFor = ({
  isAttribution,
  isContinuation,
  hasContinuation,
  isFirstLine,
  isLastLine,
}: {
  isAttribution: boolean;
  isContinuation: boolean;
  hasContinuation: boolean;
  isFirstLine: boolean;
  isLastLine: boolean;
}) => ({
  lineHeight: 1.2,
  marginTopEm: isAttribution && !isContinuation && isFirstLine ? 0.4 : 0,
  marginBottomEm: isAttribution && !hasContinuation && isLastLine ? 2 : 0,
});

export const shouldSuppressPraiseBodyItalic = (
  sourceKind: string | undefined,
  isPraiseQuoteBody: boolean,
): boolean => sourceKind === 'pdf' && isPraiseQuoteBody;

const LETTER_SPACINGS: Record<string, string> = {
  tighter: 'tracking-tighter',
  normal: 'tracking-normal',
  wide: 'tracking-wide',
  wider: 'tracking-wider',
};

type InlineFormat = 'plain' | 'bold' | 'italic' | 'underline' | 'strike' | 'smallcaps' | 'link' | 'attribution' | 'attributionFootnote' | 'footnote' | 'referenceMarker' | 'lineBreak';

interface InlineSegment {
  text: string;
  format: InlineFormat;
  href?: string;
  marker?: string;
  // Emphasis that WRAPPED this segment in the source (a bold/italic TOC entry is a bold LINK, not plain
  // bold text). Carried so a link/footnote extracted out of a `**…**` run still renders with that weight.
  emphasis?: 'bold' | 'italic' | 'underline';
  // A LEADING note-ENTRY marker (the label that opens a footnote/endnote body, e.g. BHI's "*"). In the
  // source it sits INLINE at the note's own size, not as a raised superscript — so it renders inline even
  // outside a Notes chapter (where it would otherwise fall to the superscript reference-marker branch).
  noteEntry?: boolean;
  // Size-based small-caps (a class that pre-uppercases + shrinks the text, no font-variant) — the exact
  // source font-size ratio (em). Rendered as a reduced inline font-size instead of all-small-caps.
  sizeEm?: number;
  // The source rendered this segment in SMALL CAPS (an attribution "—Arthur C. Clarke" built from
  // `<span class="smallcaps">` runs). The attribution path flattens inline markup, so this flag carries the
  // small-caps intent to the render (font-variant:small-caps over the reconstructed mixed case).
  smallCaps?: boolean;
}

// An attribution built from small-caps SPANS ("—A<span class=smallcaps>RTHUR</span> C. C<span…>LARKE</span>")
// carries the reader's inline small-caps sentinels (E02F<ratio>…E02F size-based / E02D…E02D all-small-caps),
// with the span text UPPER-CASED by extraction. The attribution path strips those sentinels → a flat all-caps
// credit. Reconstruct: lower-case each wrapped run (its true case) and strip the sentinels, so the credit
// reads mixed-case ("Arthur C. Clarke"); the caller renders it font-variant:small-caps (caps stay full, the
// lower-cased runs become small capitals) — matching the PDF small-caps reconstruction.
const reconstructAttributionSmallCaps = (value) => {
  let smallCaps = false;
  const text = value
    .replace(/\uE02F[\uE100-\uE1FF]?([^\uE02F]*)\uE02F/gu, (_m, c) => { smallCaps = true; return c.toLowerCase(); })
    .replace(/\uE02D([^\uE02D]*)\uE02D/gu, (_m, c) => { smallCaps = true; return c.toLowerCase(); });
  return { text, smallCaps };
};

interface FootnoteRef {
  marker: string;
  href?: string;
  // True for a roman/reference marker (rendered as a superscript), false for a
  // numeric footnote (rendered as a subscript).
  isReference?: boolean;
  // True when the reference marker labels the start of the line (a note-definition
  // label, e.g. "I. Nomenklaturas are…"). Such markers render BEFORE the translated
  // content to mirror the original, instead of being appended at the end.
  isLeading?: boolean;
  // The marker's display text including its trailing separator (e.g. "I."), so the
  // translated leading marker reads exactly like the original.
  displayText?: string;
}

interface PositionedFootnoteRef extends FootnoteRef {
  sentenceIndex: number;
}

interface LeadingNoteRef extends FootnoteRef {
  noteKey?: string;
}

interface InlineParseOptions {
  internalNoteLinksAsFootnotes?: boolean;
  inferBareFootnotes?: boolean;
  romanMarkersAsReferences?: boolean;
  // In the Notes chapter, a leading note-ENTRY marker ("[18](#…) V. L. Yu et al…") is a reference NUMBER,
  // not a hyperlink — render it as a non-underlined referenceMarker (matching the PDF + the translation
  // column), not the neon-blue link style. Numeric OR roman; a real URL in the note stays a link.
  noteEntryMarkersAsReferences?: boolean;
  // Suppress the standalone-citation italic fabrication (looksLikeStandaloneCitation) for this render.
  // A fully-quoted DIALOGUE sentence ("Let's thin it up a bit.") is otherwise italicised as if it were an
  // epigraph — unfaithful. The render sets this true when the CONTAINING paragraph reads as spoken dialogue
  // (holds a speech verb like "said"/"asked" in a sibling sentence), which the per-sentence check can't see.
  suppressCitationItalic?: boolean;
  // Render a right-aligned source credit exactly as paragraph text: no attribution block styling and no
  // synthetic double dash. Used for PDF bylines/credits whose geometry already carries the alignment.
  sourceFaithfulAttributionLine?: boolean;
  // The CONTAINING paragraph is small-caps (a PDF small-caps attribution carries the flag at the PARAGRAPH
  // level via E02C, not in the segment like the EPUB span sentinels). Mark attribution segments small-caps
  // so the render obeys the source: small-caps + drop the synthetic house italic and the extra 0.82em shrink.
  attributionSmallCaps?: boolean;
  // Drop broad, likely fabricated/source-global italic markup on praise/endorsement pages while preserving
  // short inline emphasis such as book titles.
  suppressBroadItalic?: boolean;
  skipAttributionLine?: boolean;
}

// A flattened footnote marker is a small digit that PDF flattening dropped inline. We only
// recover it after strong, low-ambiguity signals: sentence punctuation or a closing quote
// ("…end.27", "…word.”27"). We deliberately do NOT treat a digit glued to a plain word
// ("Zip2", "Model3", "COVID19") as a footnote — that content-only guess has no PDF backing
// and misfires on product names and identifiers. Real markers backed by a link annotation
// are emitted by the extractor as explicit "[N](#pdffn…)" / "[N](#pdfnote…)" links and are
// handled by the link parser above, not here.
// The right single quote ’ is AMBIGUOUS: a closing quote ("…word’27") OR the ELIDED-YEAR
// apostrophe ("in ’97", "the ’90s"). As a BARE closer (no preceding sentence punctuation) it
// only counts when it follows a LETTER — a real word-closing quote — via (?<=\p{L})’; a leading
// elision apostrophe (preceded by a space/paren) is NOT a footnote, so "degree in ’97 when"
// stops being mis-read as footnote 97. (After sentence punctuation, ’ stays a valid optional
// closer — an elided year never follows a ".,;:" so there's no ambiguity there.)
const FOOTNOTE_MARKER_PATTERN = /((?<!\d)[.!?。！？,;:][”"’")\]]?|[”")\]]|(?<=\p{L})’)(\d{1,3})(?=(?:\s|$|(?:——|--|—|–|-)))/gu;

const stripInlineMarkupSyntax = (value: string): string => value
  .replace(/\[([^\]]+)\]\s*\(([^)]+)\)/g, '$1')
  .replace(/\*\*([^*]+)\*\*/g, '$1')
  .replace(/__([^_]+)__/g, '$1')
  .replace(/~~([^~]+)~~/g, '$1')
  .replace(/([^]+)/g, '$1')
  .replace(/\*([^*]+)\*/g, '$1')
  .replace(//g, '')
  .replace(/[\uE02F\uE100-\uE1FF]/g, '');

const stripOrphanDisplayMarkers = (value: string): string =>
  // Strip orphan emphasis markers — but KEEP: (a) a tilde used as an approximation sign ("~1.1", "~50") — a
  // lone `~` directly before a digit is math ("2⁵⁰ = ~1.1 x 10¹⁵"), not a stray strikethrough; (b) a RUN of
  // ≥3 underscores, which is a FILL-IN-THE-BLANK from the source (a worksheet blank, e.g. "then x equals ___"),
  // NOT stray markup — a balanced "__underline__" is already consumed upstream, so a bare underscore run here
  // is content. Deleting it dropped the blank and tampered with the meaning. Both PDF and EPUB.
  value.replace(/(_{3,})|[*_]|~(?!\s*\d)/g, (_m, blank) => blank || '');

const normalizeInternalLinkMarkup = (value: string): string =>
  value.replace(/\[\s*([^\]\n]{1,120}?)\s*\]\s*\(([^)\n]+)\)/g, (match, rawLabel: string, rawHref: string) => {
    const label = rawLabel.replace(/\s+/g, ' ').trim();
    const href = rawHref.trim();
    return label && href ? `[${label}](${href})` : match;
  });

// A PDF index: processPdf emits one entry per line and encodes each entry's depth as
// leading non-breaking spaces (4 per level). Drop the page markers, make each entry its
// own paragraph (so buildPageSentenceData captures the per-entry indent), and keep the
// leading NBSP so the renderer applies the matching left padding. EPUB indexes keep their
// own light cleanup path; this runs only for PDF sources.
const formatPdfIndexEntries = (rawText: string): string =>
  normalizeInternalLinkMarkup(rawText)
    .replace(/\[\[PAGE\s+\d+\]\]/g, '')
    .split('\n')
    .map(line => {
      const indent = line.match(/^ +/)?.[0] ?? '';
      const body = line.slice(indent.length).trim();
      return body ? indent + body : '';
    })
    .filter(Boolean)
    .join('\n\n');

const stripFootnoteMarkers = (value: string): string => value.replace(
  FOOTNOTE_MARKER_PATTERN,
  (match, punctuation: string, _marker: string, offset: number, source: string) => {
    const previous = source[offset - 1] || '';
    if (punctuation === '.' && /\d/u.test(previous)) return match;
    if (isBibleReferenceMarkerCandidate(source, offset, punctuation, _marker)) return match;
    if (isNumericTextMarkerCandidate(source, offset, punctuation, _marker)) return match;
    return punctuation;
  }
);

// Remove internal footnote/reference links entirely — the marker is not content.
// Done before the generic link->label flattening, otherwise a footnote after a number
// ("1999.[2](...#...)") would flatten to a bare "1999.2" whose "2" the decimal guard
// in stripFootnoteMarkers then keeps, leaking the number into translation/audio.
const stripInternalFootnoteLinks = (value: string): string =>
  value
    // A leading note/reference marker ("[I](#...). " at the very start of a line) is a
    // label, not content. Strip the marker AND its trailing separator punctuation so the
    // remaining text (used for translation/audio/matching) does not begin with a stray
    // ". " — otherwise the translation keeps the leading period, which splits into its own
    // sentence and the inherited reference marker latches onto it, rendering ".¹" with the
    // period before the numeral instead of after it.
    .replace(/^([ \t ]*)\[\s*(?:fn\s*)?[0-9ivxlcdm]{1,8}[.)]?\s*\]\s*\([^)\n]*#[^)\n]*\)[.)]?[ \t ]*/iu, '$1')
    // An index PAGE reference ("[330](#pdfref-p360)") is CONTENT — the page number must survive into
    // translation/audio/matching (else "330-332" becomes "-332"). Only a footnote/note marker
    // ("[2](#pdffn-…)", "[i](#en1)") is a label to strip. Keep the label for a #pdfref-p page link.
    .replace(/\[\s*(?:fn\s*)?([0-9ivxlcdm]{1,8}[.)]?)\s*\]\s*\(([^)\n]*#[^)\n]*)\)/giu, (_m, label, url) => /#pdfref-p/i.test(url) ? label : '');

// Drop orphan emphasis markers (e.g. a lone "*" left by a blockquote's tangled
// emphasis) before stripping footnote markers, otherwise a stray "*" between the
// punctuation and a footnote number prevents the number from being stripped — so it
// leaks into translation/audio input and gets echoed as prose.
const stripInlineFormatSyntax = (value: string): string =>
  stripFootnoteMarkers(stripOrphanDisplayMarkers(stripInlineMarkupSyntax(stripInternalFootnoteLinks(value))));

// The emphasis wrapper a whole sentence is in (e.g. "*...*" for an italic quote,
// "**...**" for bold), ignoring a trailing footnote link. Used so the translated
// layer can match the original's italic/bold formatting. Returns '' if none.
const wholeSentenceEmphasisWrapper = (value: string): string => {
  const core = value.trim().replace(/\[[^\]\n]*\]\([^)\n]*\)\s*$/u, '').trim();
  for (const wrapper of ['**', '__', '~~', '*', '_', '~']) {
    if (core.length > wrapper.length * 2 && core.startsWith(wrapper) && core.endsWith(wrapper)) {
      const inner = core.slice(wrapper.length, core.length - wrapper.length);
      if (!inner.includes(wrapper)) return wrapper;
    }
  }
  return '';
};

const escapeRegExp = (value: string): string => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const cleanNoteMarkerLabel = (value: string): string =>
  value.replace(/^\[|\]$/g, '').replace(/[.)]+$/g, '').trim();

// A numbered note marker: a bare 1–3 digit number, OR the literal "fn"-prefixed form some
// books print for page-bottom / chapter-end footnotes ("fn3"). Both render as the footnote
// marker with their ORIGINAL text preserved — "fn3" shows as "fn3", not a synthesized "3".
const isNumericNoteMarkerText = (value: string): boolean =>
  /^(?:fn\s*)?\d{1,3}[.)]?$/iu.test(cleanNoteMarkerLabel(value));

const isRomanNoteMarkerText = (value: string): boolean =>
  /^[ivxlcdm]{1,8}[.)]?$/iu.test(cleanNoteMarkerLabel(value));

// A SYMBOL footnote marker (bottom-of-page * † ‡ § ‖ ¶, sometimes doubled **). Trade nonfiction uses these
// for author footnotes alongside numbered endnotes; they carry a real internal note href, so treat them as
// footnotes too — the marker is short and paired to a note body, exactly like a numeric marker.
const isSymbolNoteMarkerText = (value: string): boolean =>
  /^[*†‡§‖¶]{1,4}$/u.test(cleanNoteMarkerLabel(value));

const noteKeyFromHref = (href?: string): string | undefined => {
  if (!href) return undefined;
  // Two PDF footnote href schemes coexist:
  //  - "#pdffn-…" (annotation-backed): the marker's real link destination, and the same
  //    key is injected onto the note entry, so it pairs exactly like an EPUB anchor — it
  //    must yield a key (handled by the normaliser below, since it isn't "#pdfnote-").
  //  - "#pdfnote-<page>-<n>" (geometry-only, no link annotation): the note entry has no
  //    matching anchor, so a derived key could never match and would only make the
  //    resolver give up and suppress the back-link. Treat it as anchorless and let the
  //    chapter-scope path (chapter + marker number) resolve it, as anchorless EPUB notes
  //    do. (EPUB anchors never start with "#pdfnote", so EPUB note keys are unaffected.)
  if (/^#pdfnote-/iu.test(href)) return undefined;
  const hash = href.match(/#([^#/?]+)/u)?.[1];
  const raw = hash || href;
  const normalized = raw.toLowerCase().replace(/[^a-z0-9]+/gu, '');
  return normalized || undefined;
};

const isNotesChapterTitle = (value: string): boolean =>
  /^(?:chapter\s+)?(?:notes|endnotes|footnotes|references)\b|(?:notes|endnotes|footnotes)$/iu.test(value.trim());

const isIndexChapterTitle = (value: string): boolean =>
  /^(?:chapter\s+)?index\b|\bindex$/iu.test(value.trim());

// A Table of Contents (and List of Figures/Tables) is the SAME structure as a back-of-book index —
// the isListPage extractor emits it one entry per line with NBSP-encoded sub-entry depth. It must get
// the index's entry-per-paragraph formatting, NOT rearrangeAndCleanText, which reflows the entries
// into run-on paragraphs (the "Table of Contents" chapter was falling through to the prose path).
const isContentsChapterTitle = (value: string): boolean =>
  /^(?:table\s+of\s+)?contents$|^list\s+of\s+(?:figures|tables|illustrations)$/iu.test(value.trim());

const normalizeDisplayText = (value: string): string =>
  stripInlineFormatSyntax(value || '')
    .replace(/[\u0000-\u001F\uE000-\uF8FF]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();

const isPraiseHeadingText = (value: string): boolean =>
  /^(?:advance\s+)?praise(?:\s+for\b|$)|^endorsements?\b|^what\s+(?:people|leaders|experts)\s+are\s+saying\b/iu.test(normalizeDisplayText(value));

const isPraiseChapterTitle = (value: string): boolean =>
  isPraiseHeadingText(value);

const containsPraiseHeading = (value: string): boolean =>
  (value || '').split(/\n+/u).some(isPraiseHeadingText);

const hasEmbeddedAttribution = (value: string): boolean => {
  const match = normalizeDisplayText(value).match(/(?:^|\s)(?:——|--|—|–)\s*([^—–]{2,180})$/u);
  return !!match && looksLikeAttributionAuthor(match[1]);
};

// Normalize a heading/title for a robust equality match: drop a leading chapter number, unify
// quotes/dashes, collapse whitespace, uppercase (mirrors sourceIndex's normalizeHeadingText). Used to
// match a Contents/TOC entry's label to a chapter title.
const normalizeChapterTitleForMatch = (value: string): string =>
  stripInlineFormatSyntax(value || '')
    .replace(/^\s*\d+[.)\s]+/u, '')
    .replace(/[’‘`]/gu, "'")
    .replace(/[‐‑–—]/gu, '-')
    .replace(/\s+/gu, ' ')
    .trim()
    .toUpperCase();

const normalizeNoteScopeText = (value?: string): string =>
  stripInlineFormatSyntax(value || '')
    .toLowerCase()
    .replace(/^(?:chapter|part|book)\s+\d+[\).:\-–—]?\s*/iu, '')
    .replace(/[^a-z0-9]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();

const explicitChapterNumberFrom = (...values: Array<string | undefined>): number | undefined => {
  for (const value of values) {
    const clean = stripInlineFormatSyntax(value || '').trim();
    const match = clean.match(/^(?:chapter\s*)?(\d{1,3})[\).:\-–—\s]/iu);
    if (match) return Number(match[1]);
  }
  return undefined;
};

const noteMarkerSourceFor = (marker: string): string => {
  const escaped = escapeRegExp(marker);
  return `(?:\\[${escaped}\\]|(?:no\\.?|note)\\s*${escaped}[.)]?|${escaped}[.)]?)`;
};

const linkedNoteMarkerSourceFor = (marker: string): string =>
  `(?:\\[${noteMarkerSourceFor(marker)}\\]\\([^)]+\\)|${noteMarkerSourceFor(marker)})`;

const noteStartPatternFor = (marker: string): RegExp => {
  const esc = escapeRegExp(marker);
  // A note ENTRY begins with the marker as a LABEL: a linked "[I](#…)", a bracketed "[I]", an explicit
  // "no./note I", or the bare marker with a trailing separator. For a ROMAN-numeral marker the trailing
  // separator on the BARE form is REQUIRED ("I." not "I ") — otherwise the note-page lookup matches a
  // sentence that simply begins with the pronoun/word "I" (or "V"/"X"…), so a chapter-end Roman note
  // never resolves uniquely and its bidirectional link/back navigation fails. Numeric markers can't
  // collide with a word, so they keep the lenient optional separator.
  const isRoman = /^[ivxlcdm]+$/i.test(cleanNoteMarkerLabel(marker));
  const bare = isRoman ? `${esc}[.)]` : `${esc}[.)]?`;
  const label = `(?:\\[\\s*${esc}[.)]?\\s*\\](?:\\s*\\([^)\\n]*\\))?|(?:no\\.?|note)\\s*${esc}[.)]?|${bare})`;
  return new RegExp(`(?:^|\\n)\\s*${label}(?:[.)])?(?:\\s+|$)`, 'iu');
};

const parseLeadingNoteMarker = (
  value: string,
  marker: string
): { label: string; rest: string; href?: string; noteKey?: string } | null => {
  // Strip leading block sentinels (size tier / flush-first-line / align) as well as whitespace: a footnote
  // entry now opens with its shrink-size sentinel ("<E01B><E018>[fn2](#pdffn…)"), and a bare trimStart left
  // those PUA chars in front of the "[" so the ^-anchored marker match failed and note navigation missed.
  const clean = value.replace(/^[\s\u00A0\uE010-\uE023\uE028-\uE02B]+/u, '');
  const linkedMatch = clean.match(new RegExp(`^\\[(${noteMarkerSourceFor(marker)})\\]\\(([^)]+)\\)(?:[.)])?(?:\\s+|$)`, 'iu'));
  if (linkedMatch) {
    return {
      label: cleanNoteMarkerLabel(linkedMatch[1]),
      rest: clean.slice(linkedMatch[0].length),
      href: linkedMatch[2],
      noteKey: noteKeyFromHref(linkedMatch[2]),
    };
  }
  const match = clean.match(new RegExp(`^(${noteMarkerSourceFor(marker)})(?:\\s+|$)`, 'iu'));
  if (!match) return null;
  return {
    label: cleanNoteMarkerLabel(match[1]),
    rest: clean.slice(match[0].length),
  };
};

const sentenceStartsWithNoteMarker = (value: string, marker: string, noteKey?: string): boolean => {
  const linked = parseLeadingNoteMarker(value, marker);
  if (linked) return noteKey ? linked.noteKey === noteKey : true;
  if (noteKey) return false;
  return new RegExp(`^\\s*${linkedNoteMarkerSourceFor(marker)}(?:[.)])?(?:\\s+|$)`, 'iu').test(value) ||
    new RegExp(`^\\s*${noteMarkerSourceFor(marker)}(?:\\s+|$)`, 'iu').test(stripInlineFormatSyntax(value));
};

// A paragraph that OPENS a footnote/endnote ENTRY — its text begins with a note-marker LINK whose href
// is a note destination (#pdffn / #pdfnote / #en / #fn…, not a #pdfref page cross-ref). Marker-agnostic
// (fn-prefixed, numeric, or roman) so an in-chapter footnote section ("[fn2](#pdffn…) …") is recognised
// without needing the whole chapter to be the Notes chapter. Used to render such entries hanging + tight
// (consecutive footnotes flow like the source's footnote block, with a set-off only before the first).
const paraStartsFootnoteEntry = (para?: { original?: string[] }): boolean => {
  const t = (para?.original || []).join(' ').replace(/^[\s -]+/u, '');
  // Href note-anchor schemes: the reader/PDF's own (#pdffn/#pdfnote/#en/#fn/#ftn) PLUS a calibre EPUB's
  // chapter-prefixed footnote id (#ch01fn1) — a cross-file in-chapter footnote keyed by the mutual-pair
  // path. Require a digit after the trailing "fn" so a plain "en"-containing anchor can't false-match.
  return /^["'“]?\s*\[\s*(?:fn\.?\s?)?(?:[0-9ivxlcdm]{1,8}|[*†‡§‖¶]{1,4})\s*\]\s*\(#(?:pdffn|pdfnote|en|fn|ftn|[a-z0-9_-]+fn\d)/iu.test(t);
};

const splitLeadingNoteMarker = (value: string, marker: string, noteKey?: string): { label: string; rest: string } | null => {
  const parsed = parseLeadingNoteMarker(value, marker);
  if (!parsed || (noteKey && parsed.noteKey !== noteKey)) return null;
  return { label: parsed.label, rest: parsed.rest };
};

const isInternalEbookHref = (href: string): boolean =>
  Boolean(href) && !/^(?:https?:|mailto:|tel:|blob:|data:)/iu.test(href);

// A page-locator anchor ("…#page_160") — an Index page number or a "see page N" cross-reference, NOT a
// footnote. EPUB pagebreak anchors carry a numeric label too, so without this a body cross-ref "[53](#page_53)"
// would be mis-rendered as footnote 53 (matches processEpub's own `/pag/i` note-detection exclusion).
const isPageAnchorHref = (href?: string): boolean => {
  const frag = href && href.includes('#') ? href.slice(href.indexOf('#') + 1) : '';
  return /pag(?:e|ina)?[-_]?\d/iu.test(frag);
};
const isLikelyInternalNoteLink = (text: string, href?: string): boolean =>
  Boolean(href && href.includes('#') && isInternalEbookHref(href) && (isNumericNoteMarkerText(text) || isSymbolNoteMarkerText(text)) && !isPageAnchorHref(href));

const isLikelyInternalRomanReferenceLink = (text: string, href?: string): boolean =>
  Boolean(href && href.includes('#') && isInternalEbookHref(href) && isRomanNoteMarkerText(text));

// A long URL shown as its own link text has no spaces, so it can't wrap: the browser jumps the
// whole token to the next line and leaves a ragged blank gap on the line before it. Insert a <wbr>
// (a zero-width break OPPORTUNITY — invisible, and not included when the text is copied) after each
// run of URL delimiters (/ . - ? = & : _), so the URL wraps at natural points and fills the line.
// Only applied to URL-looking text; a short custom label ("click here") is returned unchanged so it
// never breaks. Purely visual — the copied/selected text and the href are untouched.
const renderUrlWithBreaks = (value: string, keyBase: string): React.ReactNode => {
  if (!/:\/\//.test(value) && !/^["'(<]*\s*www\./iu.test(value)) return value;
  const parts = value.split(/([/.\-?=&:_]+)/u);
  if (parts.length < 4) return value;
  const nodes: React.ReactNode[] = [];
  for (let i = 0; i < parts.length; i += 2) {
    const chunk = (parts[i] || '') + (parts[i + 1] || '');
    if (chunk) nodes.push(chunk);
    if (parts[i + 1] && i + 2 < parts.length) nodes.push(<wbr key={`${keyBase}-wbr-${i}`} />);
  }
  return nodes;
};

const attributionTailFor = (value: string): { body: string; attribution: string } | null => {
  const clean = value.replace(/\s+/g, ' ').trim();
  const match = clean.match(/^(.{20,900}?[.!?。！？"”’](?:\d{1,3})?[*_~]{0,2})\s*(?:——|--|—|–|-)\s*([A-Z][^!?\n]{2,140})$/u);
  if (!match) return null;
  const body = match[1].trim();
  const attribution = stripOrphanDisplayMarkers(match[2]).trim();
  if (!/^[“"‘']|\*[“"‘']/.test(body)) return null;
  // The tail must read as an attribution (person name with initials/particles/suffixes,
  // or a short source) rather than a stray sentence.
  if (!looksLikeAttributionAuthor(attribution)) return null;
  return { body, attribution };
};

const looksLikeStandaloneCitation = (value: string): boolean => {
  const clean = stripInlineMarkupSyntax(value).replace(/\s+/g, ' ').trim();
  if (!/^[“"‘']/.test(clean) || clean.length < 24 || clean.length > 700) return false;
  if (/\b(?:asked|said|responded|replied|answered|whispered|shouted|muttered)\b/i.test(clean)) return false;
  return /[”"’](?:[.!?。！？])?(?:\d{1,3})?$/.test(clean);
};

// A paragraph reads as spoken DIALOGUE when it carries a speech verb — even if a given quoted SENTENCE
// inside it doesn't ("Let's thin it up a bit." sits beside "…Musk said."). Used to suppress the
// standalone-citation italic on dialogue while leaving genuine (speech-verb-free) epigraphs italic.
const PARAGRAPH_SPEECH_RE = /\b(?:said|says|asked|asks|responded|replied|answered|whispered|shouted|muttered|tells|told|recalls|recalled|remarked)\b/i;

const looksLikeAttributionLine = (value: string): boolean => {
  const clean = stripInlineFormatSyntax(value).replace(/\s+/g, ' ').trim();
  if (!/^(?:——|--|—|–|-)\s*\S/u.test(clean)) return false;
  return looksLikeAttributionAuthor(clean.replace(/^(?:——|--|—|–|-)\s*/u, ''));
};

const normalizeAttributionAuthor = (value: string): string =>
  stripOrphanDisplayMarkers(stripInlineMarkupSyntax(value).replace(/^(?:——|--|—|–|-)\s*/u, '')).replace(/\s+/g, ' ').trim();

const normalizeSourceAttributionLine = (value: string): string => {
  const author = normalizeAttributionAuthor(value);
  return author ? `— ${author}` : stripOrphanDisplayMarkers(stripInlineMarkupSyntax(value)).replace(/\s+/g, ' ').trim();
};

export const normalizeSourceAttributionMarkup = (value: string): string => {
  const clean = value.replace(/\s+/g, ' ').trim();
  // Normalize only the dash itself. The surrounding markup came from the source font runs and must
  // survive: `*— Credit*` is an italic credit, while `*and author of* Book Title` deliberately mixes
  // italic and Roman text. Unwrapping the markers here made the later praise-page cleanup irreversible.
  const lead = clean.match(/^([*_~`]{0,2})\s*(?:——|--|—|–|-)\s*/u);
  if (!lead) return clean || normalizeSourceAttributionLine(value);
  return `${lead[1] || ''}— ${clean.slice(lead[0].length)}`.trim();
};

const broadItalicCoverageRatio = (value: string): number => {
  const visibleLength = stripInlineMarkupSyntax(value).replace(/\s+/g, ' ').trim().length;
  if (visibleLength < 24) return 0;
  let italicLength = 0;
  const italicRun = /(^|[^*])\*([^*]+)\*(?!\*)/gu;
  let match: RegExpExecArray | null;
  while ((match = italicRun.exec(value)) !== null) {
    italicLength += stripInlineMarkupSyntax(match[2]).replace(/\s+/g, ' ').trim().length;
  }
  return italicLength / visibleLength;
};

const attributionLineSegmentsFor = (
  value: string,
  options: InlineParseOptions
): InlineSegment[] | null => {
  if (!looksLikeAttributionLine(value)) return null;

  // A geometry-identified PDF/EPUB credit already carries the source's font-run markup. Parse that
  // markup normally and bypass the synthetic attribution style, which would otherwise flatten mixed
  // italic/Roman credits and fabricate a second dash. In particular, do not apply the praise-page
  // broad-italic suppression to a real source attribution.
  if (options.sourceFaithfulAttributionLine) {
    return parseInlineFormatting(normalizeSourceAttributionMarkup(value), {
      ...options,
      sourceFaithfulAttributionLine: false,
      suppressBroadItalic: false,
      skipAttributionLine: true,
    });
  }

  // Reconstruct any small-caps SPAN runs to mixed case (an EPUB credit "—A<smallcaps>RTHUR</smallcaps>…")
  // before flattening, and carry the small-caps intent onto the segment so the render sets font-variant.
  const { text: _reconValue, smallCaps: _attrSmallCaps } = reconstructAttributionSmallCaps(value);
  const clean = _reconValue.replace(/\s+/g, ' ').trim();
  const body = clean.replace(/^(?:——|--|—|–|-)\s*/u, '');
  const linkedMarker = body.match(/^(.*?)\s*\[([0-9ivxlcdm]{1,8}[.)]?)\]\(([^)]+)\)\s*$/iu);
  if (
    linkedMarker &&
    options.internalNoteLinksAsFootnotes &&
    isLikelyInternalNoteLink(linkedMarker[2], linkedMarker[3])
  ) {
    const author = normalizeAttributionAuthor(linkedMarker[1]);
    if (author) {
      return [{
        text: `—— ${author}`,
        format: 'attributionFootnote',
        marker: cleanNoteMarkerLabel(linkedMarker[2]),
        href: linkedMarker[3],
        smallCaps: _attrSmallCaps,
      }];
    }
  }

  const bareMarker = body.match(/^(.+?)(?:\s*)(\d{1,3})[.)]?\s*$/u);
  if (bareMarker) {
    const author = normalizeAttributionAuthor(bareMarker[1]);
    const markerStart = body.length - (bareMarker[2]?.length || 0);
    const markerIsAttached = markerStart > 0 && !/\s/u.test(body[markerStart - 1] || '');
    if (
      author &&
      markerIsAttached &&
      author.split(/\s+/).length <= 18 &&
      /^[\p{Lu}\p{Lo}"“‘]/u.test(author) &&
      !isBibleReferenceAtEnd(`${author}${bareMarker[2]}`) &&
      !isStandaloneYearAtEnd(body)
    ) {
      return [{
        text: `—— ${author}`,
        format: 'attributionFootnote',
        marker: cleanNoteMarkerLabel(bareMarker[2]),
        smallCaps: _attrSmallCaps,
      }];
    }
  }

  return [{
    text: `—— ${normalizeAttributionAuthor(_reconValue)}`,
    format: 'attribution',
    smallCaps: _attrSmallCaps,
  }];
};

export const parseInlineFormatting = (value: string, options: InlineParseOptions = {}): InlineSegment[] => {
  value = normalizeInternalLinkMarkup(value);
  const attribution = attributionTailFor(value);
  if (attribution) {
    return [
      ...parseInlineFormatting(`*${stripOrphanDisplayMarkers(stripInlineMarkupSyntax(attribution.body))}*`, options),
      { text: `—— ${attribution.attribution}`, format: 'attribution' },
    ];
  }
  if (!options.suppressCitationItalic && looksLikeStandaloneCitation(value)) {
    // Split off a trailing footnote/reference link BEFORE wrapping the quote in emphasis. Wrapping
    // the whole value would run the link through stripInlineMarkupSyntax, collapsing "[1](#pdffn…)"
    // to a bare "1" and destroying the note href (the reader then infers a hrefless footnote and the
    // note can't be resolved). Wrap only the quote body and re-append the link so it parses as a
    // footnote WITH its href. Skip when the body is already emphasised — this is also what prevents
    // infinite recursion, since the re-appended link keeps the value from ending in "*".
    const trimmed = value.trim();
    const trail = trimmed.match(/(\[[^\]\n]+\]\([^)\n]+\))\s*$/u);
    const body = trail ? trimmed.slice(0, trail.index).trim() : trimmed;
    if (!/^\*[\s\S]*\*$/u.test(body)) {
      return parseInlineFormatting(`*${stripOrphanDisplayMarkers(stripInlineMarkupSyntax(body))}*${trail ? trail[1] : ''}`, options);
    }
  }
  const attributionLine = options.skipAttributionLine ? null : attributionLineSegmentsFor(value, options);
  if (attributionLine) return attributionLine;

  const segments: InlineSegment[] = [];
  // An emphasis span (e.g. a blockquote/epigraph extracted as *...*) can contain a
  // footnote/reference link. The emphasis regex would otherwise swallow the link as
  // plain text, so it renders as raw markdown. Pull nested links out, converting note
  // links to footnote/reference markers and keeping the rest in the emphasis format.
  const pushEmphasisContent = (inner: string, format: InlineFormat) => {
    const linkRe = /\[([^\]]+)\]\s*\(([^)]+)\)/g;
    let last = 0;
    let linkMatch: RegExpExecArray | null;
    let matchedLink = false;
    while ((linkMatch = linkRe.exec(inner)) !== null) {
      matchedLink = true;
      if (linkMatch.index > last) segments.push({ text: inner.slice(last, linkMatch.index), format });
      const label = cleanNoteMarkerLabel(linkMatch[1]);
      const hasBodyBefore = inner.slice(0, linkMatch.index).trim().length > 0;
      if (options.internalNoteLinksAsFootnotes && hasBodyBefore && (isLikelyInternalNoteLink(label, linkMatch[2]) || isLikelyInternalRomanReferenceLink(label, linkMatch[2]))) {
        segments.push({ text: label, format: 'footnote', href: linkMatch[2] });
      } else if (options.internalNoteLinksAsFootnotes && isLikelyInternalRomanReferenceLink(label, linkMatch[2])) {
        segments.push({ text: label, format: 'referenceMarker', href: linkMatch[2] });
      } else {
        // Keep the wrapping emphasis on the link — a bold/italic TOC entry ("**[Chapter 1: …](ch1.xhtml)**")
        // must render as a BOLD clickable link, not plain link text (which is why the TOC looked un-bold).
        // ALSO carry INNER emphasis: a phrase-keyed note opens with its keyed phrase as an ITALIC link
        // ("[*"just like one of the family"*](#pdfref-p16)") — the `*` is INSIDE the brackets, so the outer
        // `format` is plain. Detect a wholly-italic link TEXT and render the link italic (emphasis→'italic'
        // maps to the `italic` class), stripping the inner markers, so the phrase-key is italic while the
        // roman interpretation after it stays roman — matching the source.
        const _lt = linkMatch[1].trim();
        const _innerItalic = /^\*[^*]+\*$/u.test(_lt) || /^_[^_]+_$/u.test(_lt);
        const _emph = (format === 'bold' || format === 'italic' || format === 'underline' ? format : undefined)
          || (_innerItalic ? 'italic' : undefined);
        segments.push({ text: _innerItalic ? _lt.replace(/^[*_]|[*_]$/gu, '') : linkMatch[1], format: 'link', href: linkMatch[2], emphasis: _emph });
      }
      last = linkRe.lastIndex;
    }
    if (!matchedLink) {
      segments.push({ text: inner, format });
      return;
    }
    if (last < inner.length) segments.push({ text: inner.slice(last), format });
  };
  const leadingRomanReference = options.romanMarkersAsReferences
    ? value.match(/^\s*([ivxlcdm]{1,8})([.)])(?:\s|\u00a0)+(?=[\p{Lu}"“‘《])/u)
    : null;
  let cursor = 0;
  if (leadingRomanReference) {
    segments.push({ text: `${cleanNoteMarkerLabel(leadingRomanReference[1])}${leadingRomanReference[2]}`, format: 'referenceMarker', noteEntry: true });
    cursor = leadingRomanReference[0].length;
  }
  const pattern = /\[([^\]]+)\]\s*\(([^)]+)\)|\*\*([^*]+)\*\*|__([^_]+)__|~~([^~]+)~~|\*([^*]+)\*|([^]+)|([-])([^]+)/g;
  const suppressItalicRuns = !!options.suppressBroadItalic && broadItalicCoverageRatio(value) >= 0.72;
  let match: RegExpExecArray | null;
  pattern.lastIndex = cursor;

  while ((match = pattern.exec(value)) !== null) {
    if (match.index > cursor) {
      segments.push({ text: value.slice(cursor, match.index), format: 'plain' });
    }
    if (match[1]) {
      const label = cleanNoteMarkerLabel(match[1]);
      const hasBodyTextBeforeLink = value.slice(0, match.index).trim().length > 0;
      // A body footnote marker can be SPLIT off into its own sentence when the annotated clause
      // ends in "…!**[2]" (terminal punctuation + a closing bold right before the marker), leaving
      // the marker alone with no text before it. Treat a marker that is alone (nothing before AND
      // nothing after) as a footnote too — only a note-ENTRY number ("[II] Adam Smith…", text
      // after, none before) should stay plain.
      const hasTextAfterLink = value.slice(pattern.lastIndex).trim().length > 0;
      const isBodyNoteMarker = hasBodyTextBeforeLink || !hasTextAfterLink;
      if (
        options.internalNoteLinksAsFootnotes && isBodyNoteMarker &&
        (isLikelyInternalNoteLink(label, match[2]) || isLikelyInternalRomanReferenceLink(label, match[2]))
      ) {
        // A note marker embedded in body prose — numeric OR Roman ("nomenklaturas,ᴵ") — navigates
        // to its note and back, exactly like a numbered footnote. Only a LEADING Roman label (a
        // note ENTRY, text after but none before) stays a non-interactive reference marker below.
        segments.push({ text: label, format: 'footnote', href: match[2] });
      } else if (options.internalNoteLinksAsFootnotes && isLikelyInternalRomanReferenceLink(label, match[2])) {
        const labelPunctuation = match[1].match(/[.)]\s*$/u)?.[0]?.trim() || '';
        const trailingPunctuation = labelPunctuation || (value[pattern.lastIndex] === '.' ? '.' : '');
        segments.push({ text: `${label}${trailingPunctuation}`, format: 'referenceMarker', href: match[2], noteEntry: true });
        if (!labelPunctuation && trailingPunctuation) pattern.lastIndex += 1;
      } else if (
        options.noteEntryMarkersAsReferences && !hasBodyTextBeforeLink && hasTextAfterLink &&
        (isLikelyInternalNoteLink(label, match[2]) || isLikelyInternalRomanReferenceLink(label, match[2]))
      ) {
        // A LEADING note-ENTRY marker in the Notes chapter ("[18](#…) V. L. Yu et al…") is a reference
        // NUMBER, not a hyperlink — render it non-underlined (like the roman note-entry case above, the
        // translation column, and the PDF), NOT the neon-blue link style. A real URL in the note (its label
        // is the URL text, not a bare number) fails isLikelyInternalNoteLink and stays a real link.
        const _lp = match[1].match(/[.)]\s*$/u)?.[0]?.trim() || '';
        // A PHRASE-keyed note marker is the keyed phrase set ITALIC in the source (e.g.
        // *"just like one of the family"*) — keep it italic (the notes-chapter referenceMarker render
        // applies the emphasis class); a numeric/roman marker isn't italic.
        const _mt = match[1].trim();
        const _phraseItalic = /^\*[^*]+\*$/u.test(_mt) || /^_[^_]+_$/u.test(_mt);
        segments.push({ text: `${label}${_lp}`, format: 'referenceMarker', noteEntry: true, ...(_phraseItalic ? { emphasis: 'italic' as const } : {}) });
      } else if (
        options.noteEntryMarkersAsReferences && !hasBodyTextBeforeLink && hasTextAfterLink &&
        /#(?:pdffn|pdffnn|pdfref|note|fn)/i.test(match[2]) &&
        /[A-Za-z]/u.test(match[1]) && (/\s/u.test(match[1].trim()) || /["'“”‘’]/u.test(match[1]))
      ) {
        // A PHRASE-keyed note ENTRY opens with its keyed phrase as a clickable link whose TEXT is set
        // ITALIC in the source ("["just like one of the family"](#pdffn-p16): …"). The PDF font subset
        // drops the italic glyph flag so the extractor emits a bare (or inner-`*`) link — it fell through
        // to the generic link render below UPRIGHT. (The EPUB form "*[phrase](#note):*" italicises via the
        // emphasis path, so only the PDF was broken; 4c71bca's _innerItalic only reaches pushEmphasisContent,
        // never a top-level link.) A leading, NON-numeric/roman (phrase-like: has a space or quote) note-entry
        // link IS the italic keyed phrase — render it italic, matching the source; the roman interpretation
        // after the colon stays roman. Keep it a real clickable LINK (like the source / EPUB / other readers).
        const _pk = match[1].trim();
        const _pkInner = /^\*[^*]+\*$/u.test(_pk) || /^_[^_]+_$/u.test(_pk);
        segments.push({ text: _pkInner ? _pk.replace(/^[*_]|[*_]$/gu, '') : match[1], format: 'link', href: match[2], emphasis: 'italic' });
      } else {
        // A link's boundary whitespace belongs OUTSIDE the link: when a URL's annotation
        // rect covers the leading space ("…at [ https://…]"), keep that space as plain text
        // so the preceding word isn't glued to the link ("athttps://…").
        const parts = match[1].match(/^(\s*)([\s\S]*?)(\s*)$/);
        if (parts && (parts[1] || parts[3])) {
          if (parts[1]) segments.push({ text: parts[1], format: 'plain' });
          segments.push({ text: parts[2], format: 'link', href: match[2] });
          if (parts[3]) segments.push({ text: parts[3], format: 'plain' });
        } else {
          segments.push({ text: match[1], format: 'link', href: match[2] });
        }
      }
    } else if (match[3]) {
      pushEmphasisContent(match[3], 'bold');
    } else if (match[4]) {
      pushEmphasisContent(match[4], 'underline');
    } else if (match[5]) {
      pushEmphasisContent(match[5], 'strike');
    } else if (match[6]) {
      pushEmphasisContent(match[6], suppressItalicRuns ? 'plain' : 'italic');
    } else if (match[7]) {
      pushEmphasisContent(match[7], 'smallcaps');
    } else if (match[8]) {
      // Size-based small-caps: reproduce the source's exact reduced font-size (ratio encoded in match[8]).
      // The run may ALSO be italic/bold (a small-caps book-TITLE citation) — its `*`/`**` markers ride
      // INSIDE the sentinel; strip them and re-apply the emphasis so the title stays small-caps-sized AND
      // italic (not flattened, and not blown up to full size).
      let _scText = match[9];
      let _scEmph: 'bold' | 'italic' | undefined;
      if (/^\*\*[\s\S]+\*\*$/u.test(_scText)) { _scEmph = 'bold'; _scText = _scText.slice(2, -2); }
      else if (/^\*[^*][\s\S]*\*$/u.test(_scText) || /^_[\s\S]+_$/u.test(_scText)) { _scEmph = 'italic'; _scText = _scText.slice(1, -1); }
      segments.push({ text: _scText, format: 'smallcaps', sizeEm: (match[8].charCodeAt(0) - 0xE100) / 100, ...(_scEmph ? { emphasis: _scEmph } : {}) });
    }
    cursor = pattern.lastIndex;
  }

  if (cursor < value.length) segments.push({ text: value.slice(cursor), format: 'plain' });
  // A small-caps run split across a sentence boundary leaves a LONE U+E02D (no partner in this sentence) in a
  // plain segment — strip it so no stray glyph renders (matched smallcaps segments hold delimiter-free text).
  for (const _s of segments) if (_s.format === 'plain' && _s.text && /[\uE02D\uE02F\uE100-\uE1FF]/u.test(_s.text)) _s.text = _s.text.replace(/[\uE02D\uE02F\uE100-\uE1FF]/g, '');
  return segments
    .flatMap(segment => {
      if (segment.format === 'footnote' || segment.format === 'referenceMarker' || segment.format === 'lineBreak') return [segment];
      // A digit inside a link (a URL hash like "…59763136bdd7", or already-linked text) is part
      // of that link, not a footnote marker — never split a marker out of a link segment.
      if (segment.href) return [segment];
      if (options.inferBareFootnotes === false) return [segment];
      const split: InlineSegment[] = [];
      let localCursor = 0;
      let footnoteMatch: RegExpExecArray | null;
      FOOTNOTE_MARKER_PATTERN.lastIndex = 0;
      while ((footnoteMatch = FOOTNOTE_MARKER_PATTERN.exec(segment.text)) !== null) {
        const punctuation = footnoteMatch[1];
        const marker = footnoteMatch[2];
        const previous = segment.text[footnoteMatch.index - 1] || '';
        if (punctuation === '.' && /\d/u.test(previous)) continue;
        if (isBibleReferenceMarkerCandidate(segment.text, footnoteMatch.index, punctuation, marker)) continue;
        if (isNumericTextMarkerCandidate(segment.text, footnoteMatch.index, punctuation, marker)) continue;
        if (footnoteMatch.index > localCursor) {
          split.push({
            text: stripOrphanDisplayMarkers(segment.text.slice(localCursor, footnoteMatch.index)),
            format: segment.format,
            href: segment.href,
          });
        }
        split.push({ text: stripOrphanDisplayMarkers(punctuation), format: segment.format, href: segment.href });
        split.push({ text: marker, format: 'footnote' });
        localCursor = footnoteMatch.index + footnoteMatch[0].length;
      }
      if (localCursor < segment.text.length) {
        split.push({ text: stripOrphanDisplayMarkers(segment.text.slice(localCursor)), format: segment.format, href: segment.href });
      }
      return split.length > 0 ? split : [segment];
    })
    .map(segment => segment.format === 'footnote' || segment.format === 'referenceMarker' || segment.format === 'lineBreak'
      ? segment
      : { ...segment, text: stripOrphanDisplayMarkers(segment.text) }
    )
    .filter(segment => segment.text.length > 0);
};

const footnoteRefsForText = (value: string, options: InlineParseOptions = {}): FootnoteRef[] => {
  const refs: FootnoteRef[] = [];
  let seenContent = false;
  parseInlineFormatting(value, { internalNoteLinksAsFootnotes: true, ...options }).forEach(segment => {
    if (segment.format !== 'footnote' && segment.format !== 'attributionFootnote' && segment.format !== 'referenceMarker') {
      if (segment.text.trim().length > 0) seenContent = true;
      return;
    }
    // A leading roman reference marker (a list "i.") carries no href and isn't a
    // footnote — only inherit reference markers that link to a note.
    if (segment.format === 'referenceMarker' && !segment.href) { seenContent = true; return; }
    const marker = cleanNoteMarkerLabel(segment.marker || segment.text);
    if (!marker) return;
    const isReference = segment.format === 'referenceMarker';
    // A reference marker with no content before it labels the start of the line.
    const isLeading = isReference && !seenContent;
    seenContent = true;
    const exists = refs.some(ref => ref.marker === marker && (ref.href || '') === (segment.href || ''));
    if (!exists) refs.push({ marker, href: segment.href, isReference, isLeading, displayText: segment.text });
  });
  return refs;
};

const hasFootnoteRef = (value: string, ref: FootnoteRef, options: InlineParseOptions = {}): boolean =>
  footnoteRefsForText(value, options).some(candidate => candidate.marker === ref.marker);

const stripInheritedFootnoteMarkerText = (value: string, refs: FootnoteRef[]): string => {
  if (!value || refs.length === 0) return value;
  return refs.reduce((text, ref) => {
    const marker = cleanNoteMarkerLabel(ref.marker);
    if (!marker || !/^\d{1,3}$/u.test(marker)) return text;
    const source = `(?:\\[\\s*${escapeRegExp(marker)}\\s*\\]\\s*\\([^)]+\\)|\\[\\s*${escapeRegExp(marker)}\\s*\\]|${escapeRegExp(marker)})[.)]?`;
    return text
      .replace(new RegExp(`(?:\\s|\\u00a0)*${source}(?:\\s|\\u00a0)*$`, 'u'), '')
      .replace(new RegExp(`^(?:\\s|\\u00a0)*${source}(?=(?:\\s|\\u00a0|[,.，。;；:：!?！？]))`, 'u'), '')
      .trim();
  }, value);
};

const positionedFootnoteRefsForText = (value: string, options: InlineParseOptions = {}): PositionedFootnoteRef[] => {
  const sentences = splitIntoSentences(value);
  const sentenceTexts = sentences.length ? sentences : (value.trim() ? [value.trim()] : []);
  return sentenceTexts.flatMap((sentence, sentenceIndex) =>
    footnoteRefsForText(sentence, options).map(ref => ({ ...ref, sentenceIndex }))
  );
};

const leadingNoteRefForText = (value: string): LeadingNoteRef | null => {
  const clean = value.trimStart();
  const linked = clean.match(/^\[((?:fn\.?\s?)?(?:[0-9ivxlcdm]{1,8}|[*†‡§‖¶]{1,4})[.)]?)\]\(([^)]+)\)(?:[.)])?(?:\s+|$)/iu);
  if (linked) {
    return {
      marker: cleanNoteMarkerLabel(linked[1]),
      href: linked[2],
      noteKey: noteKeyFromHref(linked[2]),
    };
  }
  const bare = clean.match(/^((?:fn\.?\s?)?[0-9ivxlcdm]{1,8})[.)](?:\s+|$)/iu);
  if (!bare) return null;
  return { marker: cleanNoteMarkerLabel(bare[1]) };
};

const formatTime = (seconds: number): string => {
  if (!seconds || isNaN(seconds)) return "00:00";
  const mins = Math.floor(seconds / 60);
  const secs = Math.floor(seconds % 60);
  return `${mins.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}`;
};

const textFingerprint = (text: string): string => {
  let hash = 2166136261;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return `${text.length.toString(36)}-${(hash >>> 0).toString(16).padStart(8, '0')}`;
};

const normalizeTranslationArray = (
  value: unknown,
  expectedCount: number,
  requireComplete: boolean
): string[] | null => {
  if (!Array.isArray(value)) return null;

  const translations = value.map(item => typeof item === 'string' ? item.trim() : '');
  if (requireComplete && translations.length < expectedCount) return null;
  while (translations.length < expectedCount) translations.push('');

  const sized = translations.slice(0, expectedCount);
  return sized.some(Boolean) ? sized : null;
};

const normalizeSentenceForCache = (value: string): string => value.replace(/\s+/g, ' ').trim();

const sentenceSignatureFor = (sentenceMap: SentenceMap[]): string => {
  return textFingerprint(
    sentenceMap
      .map(mapping => `${mapping.globalIndex}:${normalizeSentenceForCache(mapping.text)}`)
      .join('\n')
  );
};

const parseCachedTranslationPayload = (
  value: unknown,
  allSentences: string[]
): string[] | null => {
  const expectedSources = allSentences.map(normalizeSentenceForCache);
  if (Array.isArray(value)) return null;
  if (!value || typeof value !== 'object') return null;

  const payload = value as { sourceSentences?: unknown; translations?: unknown };
  if (!Array.isArray(payload.sourceSentences)) return null;
  const cachedSources = payload.sourceSentences.map(item => typeof item === 'string' ? normalizeSentenceForCache(item) : '');
  if (
    cachedSources.length !== expectedSources.length ||
    cachedSources.some((source, index) => source !== expectedSources[index])
  ) {
    return null;
  }

  return normalizeTranslationArray(payload.translations, allSentences.length, true);
};

const leadingTopicHeadingFor = (chapter: Chapter, sourceText?: string, chapterText?: string): string => {
  const inferredFromExtractedText =
    sourceText && chapterText
      ? findTopicHeadingForExtractedText(sourceText, chapterText)
      : null;
  const inferredFromSource =
    sourceText && typeof chapter.sourceStart === 'number'
      ? findTopicHeadingAtOffset(sourceText, chapter.sourceStart) ||
        findTopicHeadingBeforeOffset(sourceText, chapter.sourceStart)
      : null;
  const candidates = [
    inferredFromExtractedText,
    inferredFromSource,
    chapter.sourceHeading,
    ...(chapter.sourceHeadingVariants || []),
    chapter.title,
  ].filter(Boolean) as string[];

  return candidates.find(candidate =>
    /^(?:#{1,6}\s*)?(?:(?:topic|day|lesson)\s+)?\d{1,3}[\).:\-–—|]\s+\S/iu.test(candidate.trim())
  ) || chapter.sourceHeading || chapter.title;
};

const processQueue = async <T, R>(
  items: T[],
  concurrency: number,
  fn: (item: T, index: number) => Promise<R>,
  checkAbort?: () => boolean
): Promise<(R | null)[]> => {
  const results: (R | null)[] = new Array(items.length).fill(null);
  const queue = items.map((item, index) => ({ item, index }));
  const worker = async (workerIdx: number) => {
    // Stagger worker start to avoid simultaneous API bursts
    if (workerIdx > 0) await new Promise(resolve => setTimeout(resolve, workerIdx * 300));
    while (queue.length > 0) {
      if (checkAbort && checkAbort()) break;
      const task = queue.shift();
      if (!task) break;
      const { item, index } = task;
      try {
        const result = await fn(item, index);
        results[index] = result;
      } catch (e: any) {
        results[index] = null;
      }
    }
  };
  const workers = Array.from({ length: concurrency }).map((_, i) => worker(i));
  await Promise.all(workers);
  return results;
};

export const buildPageSentenceData = (pageText: string): {
  paragraphData: ParagraphData[];
  flatSentenceMap: SentenceMap[];
} => {
  // Page markers ("[[PAGE n]]") are navigation metadata kept through cleanup/pagination
  // (they carry cross-page sentence continuations) but must never display. Drop them here,
  // at display-prep — after pagination is done — collapsing the surrounding spaces so an
  // inline marker ("…update on [[PAGE 54]] 01/04/00") closes up cleanly. (Notes and index
  // strip their own markers upstream; this covers the main reading body.)
  // U+E017 marks a two-column index page (drives the reader's 2-col grid); strip it from display text.
  const cleanedPageText = pageText.replace(//gu, '').replace(/[^\S\n]*\[\[PAGE\s+\d+\]\][^\S\n]*/gi, ' ');
  const rawParagraphs = cleanedPageText.split(/\n\s*\n/).filter(p => p.trim().length > 0)
    // Drop a paragraph that is ONLY a piracy re-distribution watermark ("OceanofPDF.com" / Z-Library / … —
    // a stray line/link the SOURCE never had, stamped at page tops + before notes). Reader-side so it clears
    // on reload for already-uploaded files; ≤40 visible chars guards against nuking real prose that mentions
    // a site. (Kept in sync with App.tsx WATERMARK_RE — a tiny duplication to avoid a circular import.)
    .filter(p => { const v = p.replace(/\[([^\]\n]*)\]\([^)\n]*\)/g, '$1').replace(/[*_~`]/g, '').replace(/[^\x20-\x7e]/g, '').trim(); return !(v.length <= 40 && /\b(?:oceanofpdf|z-?lib(?:rary)?|1lib|b-ok|libgen|annas?[-\s]?archive|pdfdrive|dokumen\.pub)\b/i.test(v)); })
    // A figure marker can arrive GLUED to its caption ("[[FIG p14n1]] To maximize comparability…").
    // Split it into two paragraphs — the marker (→ figure) and the caption (→ text) — so every
    // rawParagraph still maps to exactly ONE rendered paragraph, keeping sentence/translation/highlight
    // indexing aligned (pushing two paragraphs from one iteration would shift everything after it).
    .flatMap(p => {
      // Tolerate a leading block-alignment sentinel (U+E010–E013): a CENTERED figure (e.g. this EPUB's
      // `.img_style{text-align:center}`) extracts as "‹E010›[[FIG id]]", and the caption keeps its own
      // sentinel. Pull the marker out as its own (unaligned — the figure centres itself) paragraph.
      const m = p.trimStart().match(/^([- ]*)(\[\[FIG\s+[^\]]+\]\])\s*([\s\S]+)$/i);
      return m && m[3].trim() ? [m[2], `${m[1]}${m[3]}`] : [p];
    });

  const paragraphData: ParagraphData[] = [];
  const flatSentenceMap: SentenceMap[] = [];
  let globalIdx = 0;

  rawParagraphs.forEach((rawPText, pIndex) => {
    // DATA TABLE: a row-major table (Sovereign dice-frequency, an EPUB <table>) is encoded by the
    // extractor as U+E025 <rows joined by U+E024>, each row a run of tokens, each token a single PUA
    // position char (U+E200 + permille of its x-fraction) followed by its text. Parse it into rows of
    // positioned tokens BEFORE the verse check (a table payload also contains U+E024). Each row is one
    // searchable sentence (its tokens joined by spaces); its tokens share that sentence's global index.
    const _tblRaw = rawPText.replace(/\[\[PAGE\s+\d+\]\]/gi, '').replace(/^\s+/u, '');
    const _tblM = _tblRaw.match(/^[\uE010-\uE024]*\uE025([\s\S]*)$/u);
    if (_tblM) {
      const rows = _tblM[1].split('').map(rowStr => {
        const toks: { x: number; text: string; gi: number; word: boolean }[] = [];
        const re = /([-])([^-]*)/gu;
        let m: RegExpExecArray | null;
        while ((m = re.exec(rowStr)) !== null) {
          const text = m[2].replace(/\s+/g, ' ').trim();
          if (!text) continue;
          const x = (m[1].charCodeAt(0) - 0xE200) / 1000;
          // A WORD token (letter-bearing) is translatable and gets its own global index; numbers and
          // ditto marks are kept verbatim (gi = -1, never translated).
          const word = /\p{L}/u.test(text);
          let gi = -1;
          if (word) { gi = globalIdx++; flatSentenceMap.push({ pIndex, sIndex: gi, globalIndex: gi, text: stripInlineFormatSyntax(text) }); }
          toks.push({ x, text, gi, word });
        }
        return toks;
      }).filter(r => r.length);
      if (rows.length) { paragraphData.push({ original: [], translated: [], table: { rows } }); return; }
    }
    // CODE / PROMPT block (U+E031 leading flag from a <pre>): keep the raw text (line breaks encoded as
    // U+E024) as one unit and render it in a set-off pre-wrap panel — NOT split into sentences/verse.
    const _codeM = rawPText.match(/^[\uE010-\uE035]*\uE036([\s\S]*)$/u);
    if (_codeM) {
      const codeText = _codeM[1].replace(/\uE024/gu, '\n');
      // Register the whole block as ONE translatable sentence \u2014 its translation fills the split-view right panel.
      const _gi = globalIdx++;
      flatSentenceMap.push({ pIndex, sIndex: 0, globalIndex: _gi, text: stripInlineFormatSyntax(codeText).replace(/\s+/gu, ' ').trim() });
      paragraphData.push({ original: [codeText], translated: [], code: codeText, codeGi: _gi });
      return;
    }
    // LABEL|CONTENT TABLE (U+E037): rows joined by U+E039, each row = label U+E038 content, content lines
    // joined by U+E024. Both label and content are registered as translatable sentences so the split-view
    // right panel shows the translated table; content is kept verbatim (rendered plain, no markdown).
    const _lcM = rawPText.match(/^[\uE010-\uE036]*\uE037([\s\S]*)$/u);
    if (_lcM) {
      const rows = _lcM[1].split('\uE039').map(r => {
        const si = r.indexOf('\uE038');
        const label = (si >= 0 ? r.slice(0, si) : r).trim();
        const content = (si >= 0 ? r.slice(si + 1) : '').replace(/\uE024/gu, '\n');
        const labelGi = globalIdx++;
        flatSentenceMap.push({ pIndex, sIndex: 0, globalIndex: labelGi, text: stripInlineFormatSyntax(label).replace(/\s+/gu, ' ').trim() });
        const contentGi = globalIdx++;
        flatSentenceMap.push({ pIndex, sIndex: 0, globalIndex: contentGi, text: stripInlineFormatSyntax(content).replace(/\s+/gu, ' ').trim() });
        return { label, content, labelGi, contentGi };
      }).filter(r => r.label || r.content);
      if (rows.length) { paragraphData.push({ original: [], translated: [], codeTable: { rows } }); return; }
    }
    // GENERAL GRID TABLE (U+E03E): a bordered N-column table (PDF border-grid OR EPUB <table>). Optional
    // column-width meta opens with U+E24E (one permille char per column, ended by the first U+E039). Rows
    // joined U+E039; a row may open with U+E24F (header row → bold). Each cell = [U+E250+colspan]?[U+E270+align]?
    // text (align 1=center 2=right, absent=left), cells joined U+E038; an internal U+E024 is a soft break.
    // Every non-empty cell is a translatable sentence (gi drives split-view translation + highlight).
    const _gtM = rawPText.match(/^[\uE010-\uE036]*\uE03E([\s\S]*)$/u);
    if (_gtM) {
      let body = _gtM[1];
      // Leading flags: U+E24B = source table CENTRED in its column; U+E24D = BORDERLESS alignment layout.
      let centered = false, bordered = true;
      if (body.charCodeAt(0) === 0xE24B) { centered = true; body = body.slice(1); }
      if (body.charCodeAt(0) === 0xE24D) { bordered = false; body = body.slice(1); }
      let colFr: number[] | null = null;
      let widthFrac: number | undefined, fontEm: number | undefined;
      // Width meta: U+E24E + widthFrac permille + fontEm permille + U+E039 (fontEm = source table font \u00F7 body font).
      if (body.charCodeAt(0) === 0xE24E) {
        const end = body.indexOf('\uE039');
        if (end > 0) { const spec = [...body.slice(1, end)].map(ch => (ch.charCodeAt(0) - 0xE200) / 1000); widthFrac = spec[0]; fontEm = spec[1]; if (spec.length > 2) colFr = spec.slice(2); body = body.slice(end + 1); }
      }
      // Build explicit cell PLACEMENT from the source rows: a cell = [E250+colspan][E260+rowspan]?[E270+align]?text.
      // Place each at its (row,col) skipping slots covered by a rowspan/colspan from above/left, so a rowspan cell
      // (Singularity Epoch "Third"/"Cerebellum") renders as a real MERGED cell spanning rows, not a blank row.
      const srcRows = body.split('\uE039');
      const gcells: { paras: { text: string; gi: number }[]; row: number; col: number; rowspan: number; colspan: number; align: 'left' | 'center' | 'right'; header: boolean; noTopBorder: boolean }[] = [];
      const occ = new Set<string>();
      let ncols = 0;
      srcRows.forEach((row, r) => {
        let rr = row, header = false;
        if (rr.charCodeAt(0) === 0xE24F) { header = true; rr = rr.slice(1); }
        let c = 0;
        for (const raw of rr.split('\uE038')) {
          if (!raw) continue; // all-covered (rowspan) band → empty payload row: no cell, row index still advances
          let cc = raw, colspan = 1, rowspan = 1, noTopBorder = false; let align: 'left' | 'center' | 'right' = 'left';
          if (cc.charCodeAt(0) === 0xE24C) { noTopBorder = true; cc = cc.slice(1); } // source suppressed this cell's top border (merges into the cell above \u2192 multi-paragraph look)
          let k = cc.charCodeAt(0);
          if (k >= 0xE250 && k < 0xE260) { colspan = k - 0xE250; cc = cc.slice(1); k = cc.charCodeAt(0); }
          if (k >= 0xE260 && k < 0xE270) { rowspan = k - 0xE260; cc = cc.slice(1); k = cc.charCodeAt(0); }
          if (k >= 0xE270 && k < 0xE273) { align = k === 0xE271 ? 'center' : k === 0xE272 ? 'right' : 'left'; cc = cc.slice(1); }
          colspan = Math.max(1, colspan); rowspan = Math.max(1, rowspan);
          const text = cc.replace(/[ \t]+/gu, ' ').replace(/^\s+|\s+$/gu, ''); // keep U+E024 breaks + markdown; trim edges
          while (occ.has(`${r},${c}`)) c++;
          // Each U+E024-separated PARAGRAPH gets its OWN translatable gi so the translation panel can
          // reproduce the source's per-paragraph breaks + whole-paragraph italic/bold (like prose does).
          const paras = text.split('\uE024').map(seg => {
            const t = seg.replace(/[ \t]+/gu, ' ').trim();
            if (!t) return null;
            const flat = stripInlineFormatSyntax(t).replace(/\s+/gu, ' ').trim();
            let gi = -1;
            if (flat) { gi = globalIdx++; flatSentenceMap.push({ pIndex, sIndex: 0, globalIndex: gi, text: flat }); }
            return { text: t, gi };
          }).filter((p): p is { text: string; gi: number } => !!p);
          for (let dr = 0; dr < rowspan; dr++) for (let dc = 0; dc < colspan; dc++) occ.add(`${r + dr},${c + dc}`);
          gcells.push({ paras, row: r, col: c, rowspan, colspan, align, header, noTopBorder });
          c += colspan;
          ncols = Math.max(ncols, c);
        }
      });
      if (gcells.some(cl => cl.paras.length)) {
        // Cross-page PDF fragments of one table arrive as CONSECUTIVE gridTable paragraphs, each content-sized
        // → their columns don't line up and the header repeats. Merge a fragment into the previous gridTable
        // (same column count) so it's ONE continuous, column-aligned table; drop the fragment's repeated header.
        const _prev = paragraphData[paragraphData.length - 1]?.gridTable;
        if (_prev && _prev.ncols === ncols && _prev.bordered === bordered) {
          const _off = _prev.nrows;
          const _dropHdr = _prev.cells.some(c => c.header) && gcells.some(c => c.row === 0 && c.header) ? 1 : 0;
          for (const c of gcells) { if (c.row < _dropHdr) continue; _prev.cells.push({ ...c, row: c.row - _dropHdr + _off }); }
          _prev.nrows += srcRows.length - _dropHdr;
          return;
        }
        paragraphData.push({ original: [], translated: [], gridTable: { cells: gcells, ncols, nrows: srcRows.length, colFr, widthFrac, fontEm, bordered, centered } }); return;
      }
    }
    // VERSE: a poem stanza carries its line breaks as U+E024 (a hard-break sentinel that survives the
    // chapter-build whitespace collapse, unlike a raw \n). Restore them to \n here so the line splitter
    // below yields one line per verse line (lineBreakAfter → tight <br> lines), and flag the paragraph.
    const isVerse = rawPText.includes('');
    if (isVerse) rawPText = rawPText.replace(//g, '\n');
    // Safety net: strip any figure marker still sitting INSIDE a text paragraph, so an internal marker
    // never surfaces to the reader as literal text. A LEADING marker glued to its caption is already
    // split into its own paragraph upstream (splitFigureMarkerParagraphs), preserving the 1
    // rawParagraph : 1 paragraph mapping the sentence/translation indexing relies on; this only catches
    // a stray mid-paragraph one. (Don't touch a paragraph that IS just the marker — handled next.)
    // A PDF admonition callout carries its O'Reilly icon as a LEADING callout-marker + [[FIG id]] - pull the
    // icon id out and remove that [[FIG]] token HERE, before the internal-figure-marker safety net below
    // strips it (that was blanking the icon ref -> the callout fell back to the text-label render). Keep the
    // callout marker so calloutType still parses.
    let _calloutIconId;
    {
      const _cm = rawPText.match(/^[\uE03B-\uE03D]\s*\[\[FIG\s+([^\]]+)\]\]/u);
      if (_cm) { _calloutIconId = _cm[1].trim(); rawPText = rawPText.replace(/\[\[FIG\s+[^\]]+\]\]/i, ''); }
    }
    if (!/^\s*[- ]*\s*\[\[FIG\s+[^\]]+\]\]\s*$/i.test(rawPText) && /\[\[FIG\s+[^\]]+\]\]/i.test(rawPText)) {
      rawPText = rawPText.replace(/\[\[FIG\s+[^\]]+\]\]/gi, ' ').replace(/\s{2,}/g, ' ').trim();
      if (!rawPText) return;
    }
    // A decorative horizontal RULE (U+E021) — an epigraph/section divider from the source. Its own
    // paragraph with no sentences (invisible to TTS/translation/search); the renderer draws a thin grey
    // line in the attribution colour.
    const _divM = rawPText.replace(/\[\[PAGE\s+\d+\]\]/gi, '').match(/^\s*(+)\s*$/u);
    if (_divM) {
      paragraphData.push({ original: [], translated: [], divider: true, dividerDouble: _divM[1].length >= 2 });
      return;
    }
    // An extracted figure marker "[[FIG id]]" — its own paragraph. No sentences (so it's invisible to
    // TTS/translation/highlighting); the renderer swaps it for the cached image.
    const figMatch = rawPText.trim().replace(/^[- ]+/u, '').match(/^\[\[FIG\s+([^\]]+)\]\]$/i);
    if (figMatch) {
      paragraphData.push({ original: [], translated: [], figure: { id: figMatch[1].trim() } });
      return;
    }
    // A side-by-side two-column region, encoded by the extractor as U+E014 <left ¶s joined by U+E016>
    // U+E015 <right ¶s>. Split it into the two columns' paragraphs (stripping the role sentinels and
    // any page marker) and hand it to the renderer as a `columns` paragraph.
    if (rawPText.includes('\uE014')) {
      const [leftRaw, rightRaw = ''] = rawPText.replace(/\uE014/gu, '').split('\uE015');
      const toCol = (s: string): ColumnPara[] => s.split('\uE016')
        .map(p => p.replace(/[\uE010-\uE020\uE023]/gu, '').replace(/\[\[PAGE\s+\d+\]\]/gi, '').replace(/\s+/g, ' ').trim())
        .filter(Boolean)
        .map(pText => ({ sentences: splitIntoSentences(pText).map(sent => { const gi = globalIdx++; flatSentenceMap.push({ pIndex, sIndex: gi, globalIndex: gi, text: stripInlineFormatSyntax(sent) }); return { text: sent, gi }; }) }));
      const left = toCol(leftRaw), right = toCol(rightRaw);
      paragraphData.push({ original: [], translated: [], columns: { left, right } });
      return;
    }
    // Block-role / alignment sentinels carried from extraction (private-use chars):
    // U+E010 centre, U+E011 right (display alignment); U+E012 list (block role). They may
    // sit just after a stripped page marker's whitespace, so allow leading space. Capture
    // them as para metadata, then strip every sentinel so none reaches text, TTS, or search.
    // A leading emphasis marker (*, _, ~) sitting BEFORE the block sentinels (an <i>/<em> that wrapped a
    // BLOCK-level element in the source, so its * landed OUTSIDE the sentinel run) breaks the ^-anchored
    // sentinel + NBSP-indent capture below — the whole block then reads as un-styled body (a set-off quote
    // lost its size tier / block-quote role / indent). Hoist the marker back to just before the text (after
    // the sentinels + any NBSP indent); the closing marker at the block end stays, so the inline italic/bold
    // is preserved AND the block role/size/indent parse correctly.
    rawPText = rawPText.replace(/^([*_~]{1,3})([\uE010-\uE02C\s]+)/u, '$2$1');
    const ctrl = rawPText.match(/^\s*[----]+/);
    const ctrlChars = ctrl ? ctrl[0] : '';
    
    const align: 'right' | 'center' | 'left' | undefined =
      ctrlChars.includes('\uE011') ? 'right' : ctrlChars.includes('\uE010') ? 'center' : ctrlChars.includes('\uE023') ? 'left' : undefined;
    const role: 'list' | 'heading' | undefined =
      ctrlChars.includes('\uE013') ? 'heading' : ctrlChars.includes('\uE012') ? 'list' : undefined;
    // U+E018 \u2014 the source paragraph's first line is flush (no first-line indent).
    const blockQuote = ctrlChars.includes('\uE019');
    const italic = ctrlChars.includes(''); // whole-paragraph italic (epigraph/quote)
    // A small-caps flag (U+E02C) may sit AFTER a leading NBSP indent or bold markers (block-emit inserts
    // the size tier + indent, and the text can open with **) — so it is NOT contiguous with the leading control
    // run. Detect it anywhere in the leading METADATA region (controls + whitespace + emphasis markers).
    const smallCaps = /^[\uE000-\uF8FF\s*_~]*\uE02C/u.test(rawPText); // whole-paragraph small-caps
    const dropCap = ctrlChars.includes(''); // chapter-opener drop cap
    // A drop-cap paragraph is always flush (no first-line indent) — the floated ::first-letter starts at
    // the margin; an indent would push it right. (E018 flush sentinel OR the drop cap itself.)
    const flushFirstLine = ctrlChars.includes('') || dropCap;
    const calloutType = ctrlChars.includes('') ? 'tip' as const : ctrlChars.includes('') ? 'warning' as const : ctrlChars.includes('') ? 'note' as const : undefined;
    const _accCode = [...ctrlChars].map(c => c.charCodeAt(0)).find(cc => cc >= 0xE030 && cc <= 0xE035);
    const accentColor = _accCode != null ? ['#00f3ff', '#ff003c', '#ff4fd8', '#a78bfa', '#fbbf24', '#FCEE0A'][_accCode - 0xE030] : undefined;
    // U+E022 — the source has a genuine SET-OFF gap above this block-quote (>=1.75x the line gap):
    // a real epigraph/callout. Absent = the quote flows from its lead-in (e.g. a colon-introduced definition).
    const setoffAbove = ctrlChars.includes('');
    const paraGap = ctrlChars.includes('\uE028'); // U+E028 — measured modest paragraph gap above
    // U+E029 - a block-indented SET-OFF extract paragraph whose source DECLARES a positive first-line
    // indent (`extract_indented`, text-indent:1em). The block indent (para.indent>0) otherwise drops all
    // first-line indent; this positive flag restores it (on top of the block padding) so the extract keeps
    // its per-paragraph structure (first paragraph flush via E018, continuations first-line-indented).
    const firstLineIndented = ctrlChars.includes('');
    // U+E027 \u2014 the source gives this block a set-off gap BELOW (its own margin-bottom \u2014 a labelled list's
    // closing THEN: label). Reproduced as a bottom margin so the block sets off from the following prose.
    const setoffBelow = ctrlChars.includes('');
    // U+E01A \u2014 a hanging-list entry (dialogue speaker turn / CIP field): the label hangs at the
    // outdent, wraps indent to the tier encoded by the following NBSP run (\u2192 `indent`, below).
    const hangingEntry = ctrlChars.includes('\uE01A');
    // U+E01B-E01F relative FONT-SIZE tier (em multiple of base). U+E020 right-aligned marker gutter.
    // Display tiers are DAMPENED vs the source's print ratios (chapter 1.80\u00D7, section 1.40\u00D7, sub-head 1.13\u00D7):
    // print display type is set large for a physical page, so the same ratio reads oversized on a reflowed
    // screen. Compress the top of the scale (chapter 1.5em, section 1.25em, sub-head 1.15em) for on-screen
    // comfort while preserving the hierarchy; the small tiers (caption 0.72em, 0.86em) stay faithful.
    const sizeEm = ctrlChars.includes('\uE01F') ? 1.5 : ctrlChars.includes('\uE01E') ? 1.25
      : ctrlChars.includes('\uE01D') ? 1.15 : ctrlChars.includes('\uE01B') ? 0.72
      : ctrlChars.includes('\uE01C') ? 0.86 : undefined;
    // A big tier on a LONG paragraph ending in sentence punctuation is a drop-cap body paragraph, not a
    // heading -- don't blow it up (mirrors the isHeadingRole long-sentence guard at render).
    const sizeStripped = stripInlineFormatSyntax(rawPText).replace(/^[\s\u00a0]+/u, '');
    const effectiveSizeEm = sizeEm && sizeEm > 1 && sizeStripped.length > 90 && /[.!?\u3002\uff01\uff1f]["\u2019\u201d\u0027)\]]?$/u.test(sizeStripped) ? undefined : sizeEm;
    const rightMarker = ctrlChars.includes('\uE020');
    const narrowAttribution = ctrlChars.includes('\uE02B'); // U+E02B: source width-constrained right attribution (praise credit width:80%) -> reader insets it
    const alignStripped = rawPText.replace(/[\uE010-\uE013\uE018-\uE020\uE022\uE023\uE026-\uE029\uE02B\uE02C\uE02E\uE030-\uE035\uE03B-\uE03D]/g, '');
    const indentMatch = alignStripped.match(/^ +/);
    const indent = indentMatch ? indentMatch[0].length : 0;
    let pText = indent ? alignStripped.slice(indentMatch![0].length) : alignStripped;
    // A callout's body content carries a leading type-LABEL word (Tip/Note/Warning) kept for SEARCH; the
    // reader regenerates the styled label from calloutType, so strip that one leading word from the display.
    // A PDF admonition also carries a leading "[[FIG id]]" for its O'Reilly icon — extract it (rendered
    // inside the box) then strip the label word. (EPUB callouts have no icon → calloutIconId undefined.)
    // The icon id was pulled out above (before the figure-marker safety net); strip only the label word here.
    const calloutIconId = _calloutIconId;
    if (calloutType) {
      pText = pText.replace(new RegExp(`^\\s*${calloutType === 'tip' ? 'Tip' : calloutType === 'warning' ? 'Warning' : 'Note'}\\s+`, 'iu'), '');
    }
    const lines = pText.split('\n').map(line => line.trim()).filter(Boolean);
    const sentences: string[] = [];

    lines.forEach((line, lineIndex) => {
      const lineSentences = splitIntoSentences(line);
      lineSentences.forEach((s, lineSentenceIndex) => {
        const sIndex = sentences.length;
        sentences.push(s);
        flatSentenceMap.push({
          pIndex,
          sIndex,
          globalIndex: globalIdx,
          text: stripInlineFormatSyntax(s),
          lineBreakAfter: lineIndex < lines.length - 1 && lineSentenceIndex === lineSentences.length - 1,
        });
        globalIdx++;
      });
    });

    if (lines.length === 0) {
      const fallbackSentences = splitIntoSentences(pText);
      fallbackSentences.forEach((s, sIndex) => {
        sentences.push(s);
        flatSentenceMap.push({ pIndex, sIndex, globalIndex: globalIdx, text: stripInlineFormatSyntax(s) });
        globalIdx++;
      });
    }

    paragraphData.push({ original: sentences, translated: [], indent, align, role, flushFirstLine, blockQuote, hangingEntry, sizeEm: effectiveSizeEm, rightMarker, setoffAbove, setoffBelow, paraGap, firstLineIndented, verse: isVerse, italic, smallCaps, dropCap, accentColor, calloutType, calloutIconId, narrowAttribution });
  });

  return { paragraphData, flatSentenceMap };
};

const blobToBase64 = (blob: Blob): Promise<string> => new Promise((resolve, reject) => {
  const r = new FileReader();
  r.onload = () => resolve((r.result as string).split(',')[1] || '');
  r.onerror = reject;
  r.readAsDataURL(blob);
});

// Safety net: strip any internal translation placeholder ([[DBNAME_0]], [[DBSEG_0007]]) the model
// mangled and left behind, so a raw token never renders — covers already-cached bad translations too.
const stripLeakedTokens = (s: string): string => s.replace(/\[\[\s*DB(?:NAME|SEG)[^\]]*\]\]/gi, '').replace(/[ \t]{2,}/g, ' ').trim();

// Paint the translated labels over a copy of the figure: cover each label's box with its local
// background colour, then draw the translation fitted to the box. Rough but layout-preserving —
// good for diagram labels on solid backgrounds. Returns the composited JPEG.
const overlayTranslations = async (blob: Blob, labels: { box: [number, number, number, number]; translated: string }[]): Promise<Blob> => {
  const bmp = await createImageBitmap(blob);
  const c = new OffscreenCanvas(bmp.width, bmp.height);
  const ctx = c.getContext('2d')!;
  ctx.drawImage(bmp, 0, 0);
  // Gemini returns boxes on a 0..1000 scale (its native convention), or occasionally 0..1 fractions —
  // map either to image pixels. (Treating them as fractions drew every label off-canvas.)
  const maxV = Math.max(1, ...labels.flatMap(l => l.box.map(v => Math.abs(v || 0))));
  const div = maxV <= 1.5 ? 1 : 1000; // 0..1 fractions vs Gemini's native 0..1000
  for (const l of labels) {
    // Gemini native detection: box = [ymin, xmin, ymax, xmax] (top, left, bottom, right).
    const ymin = (l.box[0] || 0) / div, xmin = (l.box[1] || 0) / div, ymax = (l.box[2] || 0) / div, xmax = (l.box[3] || 0) / div;
    let px = xmin * bmp.width, py = ymin * bmp.height;
    let pw = Math.max(2, (xmax - xmin) * bmp.width), ph = Math.max(2, (ymax - ymin) * bmp.height);
    px = Math.max(0, Math.min(bmp.width - 2, px)); py = Math.max(0, Math.min(bmp.height - 2, py));
    pw = Math.min(bmp.width - px, pw); ph = Math.min(bmp.height - py, ph);
    // Robust background: MEDIAN colour of a ring of points just OUTSIDE the box, so one stray sample
    // landing on a line/glyph doesn't give a wrong patch colour (that was the "wrong background" bug).
    const ring: [number, number][] = [[px + pw / 2, py - 4], [px + pw / 2, py + ph + 4], [px - 4, py + ph / 2], [px + pw + 4, py + ph / 2], [px - 4, py - 4], [px + pw + 4, py + ph + 4]];
    const rs: number[] = [], gs: number[] = [], bs: number[] = [];
    for (const [rx, ry] of ring) { const cx = Math.max(0, Math.min(bmp.width - 1, Math.round(rx))), cy = Math.max(0, Math.min(bmp.height - 1, Math.round(ry))); const d = ctx.getImageData(cx, cy, 1, 1).data; rs.push(d[0]); gs.push(d[1]); bs.push(d[2]); }
    const med = (a: number[]) => a.sort((x, y) => x - y)[a.length >> 1];
    const br = med(rs), bgc = med(gs), bb = med(bs);
    const lum = 0.299 * br + 0.587 * bgc + 0.114 * bb;
    const pad = Math.max(2, ph * 0.18);
    ctx.fillStyle = `rgb(${br},${bgc},${bb})`;
    ctx.fillRect(px - pad, py - pad, pw + 2 * pad, ph + 2 * pad);
    // Fit the translation to the box (width AND height), vertically centred, contrasting colour.
    ctx.fillStyle = lum > 145 ? '#111111' : '#f2f2f2';
    ctx.textBaseline = 'middle'; ctx.textAlign = 'left';
    let fs = Math.min(ph * 0.74, 40); ctx.font = `600 ${fs}px sans-serif`;
    while (fs > 7 && ctx.measureText(l.translated).width > pw) { fs -= 0.5; ctx.font = `600 ${fs}px sans-serif`; }
    ctx.fillText(l.translated, px + 1, py + ph / 2);
  }
  return await c.convertToBlob({ type: 'image/jpeg', quality: 0.9 });
};

// Trim uniform background margins the image model sometimes bakes around a redrawn figure, so it fills
// the frame and matches the original's size. Corner colour = background; crop the empty border rows/cols.
const trimBorders = async (blob: Blob): Promise<Blob> => {
  try {
    const bmp = await createImageBitmap(blob);
    const w = bmp.width, h = bmp.height;
    const c = new OffscreenCanvas(w, h); const ctx = c.getContext('2d'); if (!ctx) return blob;
    ctx.drawImage(bmp, 0, 0);
    const data = ctx.getImageData(0, 0, w, h).data;
    const bg = [data[0], data[1], data[2]];
    const isBg = (x: number, y: number) => { const i = (y * w + x) * 4; return Math.abs(data[i] - bg[0]) + Math.abs(data[i + 1] - bg[1]) + Math.abs(data[i + 2] - bg[2]) < 36; };
    const rowBg = (y: number) => { for (let x = 0; x < w; x++) if (!isBg(x, y)) return false; return true; };
    const colBg = (x: number) => { for (let y = 0; y < h; y++) if (!isBg(x, y)) return false; return true; };
    let top = 0, bottom = h - 1, left = 0, right = w - 1;
    while (top < bottom && rowBg(top)) top++;
    while (bottom > top && rowBg(bottom)) bottom--;
    while (left < right && colBg(left)) left++;
    while (right > left && colBg(right)) right--;
    const cw = right - left + 1, ch = bottom - top + 1;
    if (cw >= w - 2 && ch >= h - 2) return blob;      // no border to trim
    if (cw < w * 0.4 || ch < h * 0.4) return blob;    // suspicious over-crop — keep original
    const oc = new OffscreenCanvas(cw, ch); const octx = oc.getContext('2d'); if (!octx) return blob;
    octx.drawImage(bmp, left, top, cw, ch, 0, 0, cw, ch);
    return await oc.convertToBlob({ type: 'image/png', quality: 0.95 });
  } catch { return blob; }
};

// Build a descriptive filename base for a translated figure, e.g.
// "Translation-French-Ch15-Figure15-1-AgenticMeshRoadmap". The figure's number ("Figure 15-1") and
// name ("Agentic mesh roadmap") are read from the adjacent CAPTION when present — the figure manifest
// carries neither — so this is a heuristic that falls back to the figure id when no caption is found.
const buildFigureTranslationBase = (caption: string, figId: string, chapterLabel: string, lang: string): string => {
  const cap = (caption || '').replace(/\s+/g, ' ').trim();
  // Leading "Figure 15-1" / "Fig. 3" / "Table 2.1" etc. — keep the number's own separators (15-1).
  const m = cap.match(/^(figure|fig|table|chart|diagram|plate|exhibit)\.?\s+([0-9ivxlcdm]+(?:[.\-–][0-9]+)*)/i);
  const label = m ? `${m[1].charAt(0).toUpperCase()}${m[1].slice(1).toLowerCase()}${m[2].replace(/–/g, '-')}` : '';
  const name = m ? cap.slice(m[0].length).replace(/^[.\s:—–-]+/, '').trim() : '';
  const parts = ['Translation', titleCase(lang, 20), chapterLabel, label || figId];
  if (name) parts.push(titleCase(name, 40));
  return parts.filter(Boolean).join('-');
};

// A small O'Reilly admonition ICON (note/tip/warning silhouette) rendered inside a PDF callout box. Loads
// the cached blob ('figure-image', same store as figures) by id; renders nothing until ready (the box +
// type-tinted border already convey the callout, so a missing icon degrades gracefully).
const CalloutIcon: React.FC<{ iconId: string; bookId: string; alt: string }> = ({ iconId, bookId, alt }) => {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    let alive = true; let obj: string | null = null;
    (async () => {
      try { const rec = await getFile(buildCacheKey(bookId, 0, 'figure-image', iconId)); if (alive && rec?.blob) { obj = URL.createObjectURL(rec.blob); setUrl(obj); } } catch { /* icon is decorative */ }
    })();
    return () => { alive = false; if (obj) URL.revokeObjectURL(obj); };
  }, [iconId, bookId]);
  if (!url) return null;
  // Source ratio: the O'Reilly icon is ~5.3x the body font tall (55.8pt icon / 10.5pt font). Height in em
  // (of the reader body font) keeps that proportion at any text size; auto width preserves each icon's aspect.
  return <img src={url} alt={alt} className="shrink-0 object-contain mt-0.5" style={{ height: '5.3em', width: 'auto' }} />;
};

// An extracted PDF figure rendered inline. Loads the cached blob ('figure-image'), reserves its
// aspect-ratio box so text doesn't jump on load, and offers Copy / Translate figure via a right-click /
// double-click / long-press menu. Translating (redraw or overlay) auto-saves the result to the file
// cache as a 'translation'. In split view it renders in both halves; the right half shows the
// translated figure (on demand). Carries no text — invisible to TTS/translation.
// Figures cached in IndexedDB can come back as a Blob with an EMPTY `.type` (the stored bytes lost
// their MIME), which the image model rejects with a 400 "Unsupported MIME type: ". Sniff PNG/JPEG/…
// from the magic bytes and fall back to JPEG so inlineData always declares a valid type.
const sniffImageMime = async (b: Blob): Promise<string> => {
  // Trust the blob's type ONLY when it's a real image/* — a cached figure can come back as '' OR a
  // generic 'application/octet-stream', both of which the model rejects. Otherwise sniff the bytes.
  if (b.type && b.type.startsWith('image/')) return b.type;
  try {
    const h = new Uint8Array(await b.slice(0, 4).arrayBuffer());
    if (h[0] === 0x89 && h[1] === 0x50 && h[2] === 0x4e && h[3] === 0x47) return 'image/png';
    if (h[0] === 0xff && h[1] === 0xd8 && h[2] === 0xff) return 'image/jpeg';
    if (h[0] === 0x47 && h[1] === 0x49 && h[2] === 0x46) return 'image/gif';
    if (h[0] === 0x52 && h[1] === 0x49 && h[2] === 0x46) return 'image/webp'; // RIFF/WEBP container
  } catch { /* fall through to default */ }
  return 'image/jpeg';
};
// Turn a raw model error into a short human message. The premium Redraw model (Nano Banana Pro) is
// geo-restricted; Google returns FAILED_PRECONDITION "location not supported" — surface the actionable
// fix (use Overlay) rather than a JSON blob.
const figFailMsg = (e: unknown): string => {
  const raw = String((e as any)?.message || e);
  const short = isTouch(); // mobile figures are small → keep the message tight so it can't spill
  if (/FAILED_PRECONDITION|location is not supported|not supported for the API use|user location/i.test(raw))
    return short ? 'Redraw blocked here — use Overlay.' : 'HD Redraw isn’t available in your region. Switch to Core mode to use Overlay instead.';
  // Generic failures show a clean message — never the raw provider/model error (it can leak model
  // names / endpoints). The real error still goes to console.warn for debugging.
  return short ? 'Translation failed — long-press to retry.' : 'Translation failed — right-click to retry.';
};
const PdfFigureBlock: React.FC<{ figId: string; bookId: string; bookTitle?: string; meta?: PdfFigure; split: boolean; targetLang: string; chapterLabel: string; caption: string; captionOrig?: React.ReactNode; captionTrans?: React.ReactNode; attribOrig?: React.ReactNode; attribTrans?: React.ReactNode; captionFontPx?: number; captionTextClass?: string }> = ({ figId, bookId, bookTitle, meta, split, targetLang, chapterLabel, caption, captionOrig, captionTrans, attribOrig, attribTrans, captionFontPx, captionTextClass }) => {
  const [url, setUrl] = useState<string | null>(null);
  const [state, setState] = useState<'loading' | 'ready' | 'missing'>('loading');
  const [menu, setMenu] = useState<{ x: number; y: number; pane: 'orig' | 'trans' } | null>(null);
  const [tr, setTr] = useState<{ state: 'idle' | 'rendering' | 'done' | 'fail' | 'nocredits'; url?: string; msg?: string }>({ state: 'idle' });
  const [zoom, setZoom] = useState<string | null>(null); // lightbox: the src shown expanded full-screen, or null
  const blobRef = useRef<Blob | null>(null);
  const pressTimer = useRef<number | null>(null);
  const longPressed = useRef(false); // suppress the click that fires right after a long-press opened the menu
  const menuTs = useRef(0);  // when the menu opened — so the opening tap's GHOST click can't instantly dismiss it
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    let alive = true; let obj: string | null = null;
    (async () => {
      try {
        const rec = await getFile(buildCacheKey(bookId, 0, 'figure-image', figId));
        if (!alive) return;
        if (rec?.blob) {
          blobRef.current = rec.blob; obj = URL.createObjectURL(rec.blob); setUrl(obj); setState('ready');
          // Backfill the cloud copy so OTHER devices can pull this figure (best-effort, de-duped).
          uploadFigureToCloud(bookId, figId, rec.blob);
          return;
        }
        // Local miss (e.g. a device that only received the synced text) — try the cloud, then
        // cache it locally so subsequent loads are instant and offline.
        const cloud = await fetchFigureFromCloud(bookId, figId);
        if (!alive) { return; }
        if (cloud) {
          blobRef.current = cloud; obj = URL.createObjectURL(cloud); setUrl(obj); setState('ready');
          saveFile(buildCacheKey(bookId, 0, 'figure-image', figId), cloud, { filename: `${figId}.jpg`, mimeType: cloud.type || 'image/jpeg', timestamp: Date.now(), bookId, bookTitle, chapterId: 0, componentSource: 'CloudSync', fileType: 'figure-image' }).catch(() => {});
        } else setState('missing');
      } catch { if (alive) setState('missing'); }
    })();
    return () => { alive = false; if (obj) URL.revokeObjectURL(obj); };
  }, [figId, bookId]);
  useEffect(() => () => { if (tr.url) URL.revokeObjectURL(tr.url); }, [tr.url]);
  // Restore a previously-generated translation (redraw preferred, else overlay) on mount, so it
  // persists across page changes instead of reverting to the original until you click again.
  useEffect(() => {
    let alive = true;
    (async () => {
      for (const seg of ['rdv4', 'trv3']) {
        try {
          const rec = await getFile(buildCacheKey(bookId, 0, 'figure-image', figId, seg, targetLang));
          // Same free-tier watermark as the generate path — a reload restores via THIS path, and
          // skipping it here silently un-watermarked every translated figure (2026-12-06 report).
          if (rec?.blob) { const wmBlob = await applyExportWatermark(rec.blob, 'figure.png'); if (!alive) return; setTr({ state: 'done', url: URL.createObjectURL(wmBlob) }); return; }
        } catch { /* ignore */ }
      }
    })();
    return () => { alive = false; };
  }, [figId, bookId, targetLang]);

  const aspect = meta && meta.wPx && meta.hPx ? meta.wPx / meta.hPx : 4 / 3;
  // Size the figure by its real fraction of the page's text column (from extraction), so it reads
  // proportionally to the surrounding text. Falls back to a nominal column width for older manifests.
  const widthPct = meta?.colFrac ? Math.max(40, Math.min(100, Math.round(meta.colFrac * 100)))
    : meta?.wPts ? Math.max(40, Math.min(100, Math.round((meta.wPts / 380) * 100)))
    : 100;
  const openMenu = (x: number, y: number, pane: 'orig' | 'trans') => { menuTs.current = performance.now(); setMenu({ x, y, pane }); };
  // The gesture that opens the menu (double-tap / long-press release) fires a synthetic click+touch a
  // moment later; without this guard it lands on the backdrop and closes the bar before the user can
  // pick an action. Ignore backdrop dismissals within 500ms of opening.
  const dismissMenu = () => { if (performance.now() - menuTs.current < 500) return; setMenu(null); };
  // The async clipboard only reliably writes image/png (Chrome rejects image/jpeg — why "copy image"
  // silently did nothing on JPEG figures). Convert to PNG first; pass a Promise<Blob> to ClipboardItem
  // so Safari keeps the user-gesture while the canvas encode resolves.
  const blobToPng = async (b: Blob): Promise<Blob> => {
    if (b.type === 'image/png') return b;
    const bmp = await createImageBitmap(b);
    const c = document.createElement('canvas'); c.width = bmp.width; c.height = bmp.height;
    c.getContext('2d')!.drawImage(bmp, 0, 0);
    return await new Promise<Blob>((res, rej) => c.toBlob(bb => bb ? res(bb) : rej(new Error('toBlob failed')), 'image/png'));
  };
  const copyImage = async () => {
    const pane = menu?.pane; setMenu(null);
    try {
      // Copy whichever image the menu was opened on: the translated result on the translated pane,
      // else the original.
      const src = (pane === 'trans' && tr.state === 'done' && tr.url) ? await (await fetch(tr.url)).blob() : blobRef.current;
      if (!src) return;
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': blobToPng(src) })]);
    } catch { /* clipboard image unsupported */ }
  };
  // Clicking a translate action again while it's rendering cancels the in-flight model call (aborts
  // the request so no further tokens are spent) and reverts to the original.
  const stopRender = () => { setMenu(null); abortRef.current?.abort(); abortRef.current = null; setTr({ state: 'idle' }); };
  const translateFigure = async () => {
    setMenu(null);
    const b = blobRef.current;
    if (!b || tr.state === 'rendering') return;
    const ctrl = new AbortController(); abortRef.current = ctrl;
    setTr({ state: 'rendering' });
    try {
      const key = buildCacheKey(bookId, 0, 'figure-image', figId, 'trv3', targetLang);
      const cached = await getFile(key);
      let out = cached?.blob || null;
      if (!out) {
        const b64 = await blobToBase64(b);
        const labels = await translateFigureText(b64, await sniffImageMime(b), targetLang, ctrl.signal);
        if (ctrl.signal.aborted) return;
        out = labels.length ? await overlayTranslations(b, labels) : b;
        if (labels.length) await saveFile(key, out, { filename: `${buildFigureTranslationBase(caption, figId, chapterLabel, targetLang)}-Overlay.png`, mimeType: out.type, timestamp: Date.now(), bookId, bookTitle, chapterId: 0, componentSource: 'Reader_Figure', fileType: 'translation' }).catch(() => {});
      }
      if (ctrl.signal.aborted) return;
      setTr({ state: 'done', url: URL.createObjectURL(await applyExportWatermark(out, 'figure.png')) });
    } catch (e) { if (ctrl.signal.aborted) return; console.warn('[figure overlay] failed', e); if (!isInsufficientCreditsError(e)) logError('figure_translation', 'overlay', e); setTr({ state: isInsufficientCreditsError(e) ? 'nocredits' : 'fail', msg: figFailMsg(e) }); }
  };
  const redrawFigure = async () => {
    setMenu(null);
    const b = blobRef.current;
    if (!b || tr.state === 'rendering') return;
    const ctrl = new AbortController(); abortRef.current = ctrl;
    setTr({ state: 'rendering' });
    try {
      const key = buildCacheKey(bookId, 0, 'figure-image', figId, 'rdv4', targetLang);
      const cached = await getFile(key);
      let out = cached?.blob || null;
      if (!out) {
        // Measure the original figure's exact pixels so the model is constrained to the same shape.
        let ow = meta?.wPx, oh = meta?.hPx;
        try { const bmp = await createImageBitmap(b); ow = bmp.width; oh = bmp.height; } catch { /* fall back to manifest */ }
        const dataUrl = await redrawFigureTranslated(await blobToBase64(b), await sniffImageMime(b), targetLang, ctrl.signal, ow, oh);
        if (ctrl.signal.aborted) return;
        if (!dataUrl) { setTr({ state: 'fail', msg: 'Image model returned no image' }); return; }
        out = await trimBorders(await (await fetch(dataUrl)).blob()); // trim any margin the model baked in
        await saveFile(key, out, { filename: `${buildFigureTranslationBase(caption, figId, chapterLabel, targetLang)}-Redraw.png`, mimeType: out.type, timestamp: Date.now(), bookId, bookTitle, chapterId: 0, componentSource: 'Reader_Figure', fileType: 'translation' }).catch(() => {});
      }
      if (ctrl.signal.aborted) return;
      setTr({ state: 'done', url: URL.createObjectURL(await applyExportWatermark(out, 'figure.png')) });
    } catch (e) { if (ctrl.signal.aborted) return; console.warn('[figure redraw] failed', e); if (!isInsufficientCreditsError(e)) logError('figure_translation', 'redraw', e); setTr({ state: isInsufficientCreditsError(e) ? 'nocredits' : 'fail', msg: figFailMsg(e) }); }
  };

  // `natural`: size the box to the image's OWN aspect (used for a translated/redrawn image, whose
  // dimensions differ from the original) instead of forcing the original's aspect-ratio box, which
  // would letterbox it and make it look smaller.
  const imageBox = (src: string | null, loading: boolean, note: string, natural = false, pane: 'orig' | 'trans' = 'orig') => (
    <div
      className={`relative w-full overflow-hidden rounded-sm border border-zinc-800/60 bg-void-2 select-none ${src ? 'cursor-zoom-in' : ''}`}
      style={natural && src ? undefined : { aspectRatio: String(aspect) }}
      // Single click / tap EXPANDS the figure (lightbox). The action menu is a long-press (touch) or
      // right-click (mouse) — so a plain tap is free to zoom. `longPressed` swallows the click that
      // fires right after a long-press so it doesn't also zoom.
      onClick={() => { if (longPressed.current) { longPressed.current = false; return; } if (src) setZoom(src); }}
      onContextMenu={e => { e.preventDefault(); openMenu(e.clientX, e.clientY, pane); }}
      onTouchStart={e => {
        const t = e.touches[0];
        longPressed.current = false;
        pressTimer.current = window.setTimeout(() => { longPressed.current = true; openMenu(t.clientX, t.clientY, pane); }, 500);
      }}
      onTouchEnd={() => { if (pressTimer.current) { clearTimeout(pressTimer.current); pressTimer.current = null; } }}
    >
      {src
        ? <img src={src} alt={`Figure ${figId}`} draggable={false} className={`w-full ${natural ? 'h-auto block' : 'h-full'} object-contain`} />
        : <div className={`w-full h-full flex items-center justify-center text-[11px] text-zinc-600 font-mono ${loading ? 'animate-pulse' : ''}`}>{note}</div>}
    </div>
  );

  // When the figure MANIFEST is absent (e.g. a figure pulled from cloud on another device — the
  // pdfFigures manifest doesn't sync, only the image bytes do), `aspect` falls back to 4/3 and the
  // wide/short image gets letterboxed inside a too-tall framed box. In that case size the box to the
  // image's OWN aspect (natural) so the frame hugs the picture — no empty band above/below.
  const haveAspect = !!(meta && meta.wPx && meta.hPx);
  const box = imageBox(state === 'ready' ? url : null, state === 'loading', state === 'loading' ? 'loading figure…' : 'figure unavailable', !haveAspect);
  // The translated pane shows the ORIGINAL image until a translation is ready — same size as the left
  // box. Its menu (pane='trans') offers Copy only; the translate actions live on the original figure.
  const transBox = imageBox(state === 'ready' ? url : null, state === 'loading', state === 'loading' ? 'loading figure…' : 'figure unavailable', !haveAspect, 'trans');
  const figCreditTier: 'free' | 'plus' | 'pro' = getCachedTier()?.tier ?? 'free';
  // Every non-ready state is drawn as a CENTERED OVERLAY on the full-size original image — never a
  // block that pushes the caption down or a smaller placeholder that shrinks the frame. The credit
  // block (nocredits) and failure (fail) float over the figure instead of occupying layout space.
  const trPane = tr.state === 'rendering'
      ? <div className="relative">{transBox}<div className="absolute inset-0 flex items-center justify-center bg-void-2/70 backdrop-blur-[1px] rounded-sm text-[11px] text-neon-cyan font-mono animate-pulse pointer-events-none">Rendering…</div></div>
    : tr.state === 'done' && tr.url ? imageBox(tr.url, false, '', true, 'trans')
    : tr.state === 'nocredits' ? <div className="relative">{transBox}<div className="absolute inset-0 flex items-center justify-center p-2 bg-void-0/85 backdrop-blur-[1px] rounded-sm overflow-auto animate-fade-in"><div className="max-w-full"><CreditNotice tier={figCreditTier} /></div></div></div>
    : tr.state === 'fail' ? <div className="relative">{transBox}<div className="absolute inset-0 flex items-center justify-center p-2 bg-void-0/85 backdrop-blur-[1px] rounded-sm overflow-hidden text-neon-red font-mono text-center animate-fade-in"><div className="text-[10px] leading-tight break-words max-w-full">⚠ {tr.msg || 'Translation failed — long-press to retry.'}</div></div></div>
    : transBox;

  // The publisher sets the caption + credit in a column the WIDTH OF THE FIGURE (source `div.fig_NN`
  // wraps image + caption + credit), 0.9em, justified/flush, no indent — the credit additionally italic.
  // Render them INSIDE the same width box, directly under the image, so they inherit the figure width and
  // centring for free (no main-loop cascade). In split view the ORIGINAL caption/credit sit under the
  // original image and the TRANSLATED ones under the translated image, each still carrying their sentence
  // ids/handlers (audio highlight, click, translation flow untouched — the parent renders the nodes).
  const capStyle: React.CSSProperties = { fontSize: captionFontPx ? `${captionFontPx}px` : undefined, textAlign: 'justify' };
  const texts = (cap: React.ReactNode, attr: React.ReactNode) => (cap || attr) ? (
    <div className={`w-full ${captionTextClass || ''} break-words`}>
      {cap ? <div className="mt-2" style={capStyle}>{cap}</div> : null}
      {attr ? <div className="mt-1" style={{ ...capStyle, fontStyle: 'italic' }}>{attr}</div> : null}
    </div>
  ) : null;
  return (
    <div className="w-full my-4">
      {split
        // Split view: each half mirrors the text pane's padding (pr-6 / pl-6) and sizes the figure at
        // its book proportion, centred — so it matches the text measure instead of filling the half.
        ? <div className="w-full flex items-start">
            <div className="w-1/2 min-w-0 pr-3 flex justify-center"><div style={{ width: `${widthPct}%`, maxWidth: '100%' }}>{box}{texts(captionOrig, attribOrig)}</div></div>
            <div className="w-1/2 min-w-0 pl-3 flex justify-center"><div style={{ width: `${widthPct}%`, maxWidth: '100%' }}>{trPane}{texts(captionTrans, attribTrans)}</div></div>
          </div>
        // Single view: match the text's centering — justify-center around a max-w-3xl column, figure
        // centred within at its book proportion.
        : <div className="w-full flex justify-center"><div className="w-full max-w-3xl flex justify-center"><div style={{ width: `${widthPct}%`, maxWidth: '100%' }}>{box}{texts(captionOrig, attribOrig)}</div></div></div>}
      {menu && (() => {
        // Translate lives on the ORIGINAL (source) figure's menu — acting on the source, the result
        // renders into the translated pane. Only in split view (there's a translated pane to fill).
        const showTranslate = split && menu.pane === 'orig';
        const rendering = tr.state === 'rendering';
        // The translate action follows the generation MODE: Premium = Redraw HD (Pro image model),
        // Balanced = Overlay (cheap text-model labels). One option, not two.
        const premium = getGenerationMode() === 'premium';
        const runTranslate = premium ? redrawFigure : translateFigure;
        const translateLabel = premium ? 'Translate redraw' : 'Translate overlay';
        if (isTouch()) {
          // Mobile: full-width horizontal icon bar that JUMPS up (mirrors the word-selection bar).
          return (
            <>
              <div className="fixed inset-0 z-40" onClick={dismissMenu} onTouchStart={dismissMenu} />
              <div className="fixed z-50 flex items-stretch gap-0.5 bg-void-2 border border-cyan-900/50 shadow-[0_0_20px_rgba(0,0,0,0.8)] rounded-2xl p-1 animate-fade-in-up" style={{ left: 16, width: 'calc(100vw - 32px)', top: Math.min(menu.y, window.innerHeight - 76) }}>
                <button onTouchEnd={e => { e.preventDefault(); copyImage(); }} className="flex-1 min-w-0 flex flex-col items-center justify-center gap-1 px-1 py-1.5 text-zinc-300 active:text-neon-cyan active:bg-neon-cyan/10 text-[9px] font-tech uppercase tracking-wide rounded-xl transition-colors"><Copy size={16} />Copy image</button>
                {showTranslate && (rendering
                  ? <button onTouchEnd={e => { e.preventDefault(); stopRender(); }} className="flex-1 min-w-0 flex flex-col items-center justify-center gap-1 px-1 py-1.5 text-neon-red active:bg-neon-red/10 text-[9px] font-tech uppercase tracking-wide rounded-xl transition-colors"><Square size={16} fill="currentColor" />Stop</button>
                  : <button onTouchEnd={e => { e.preventDefault(); runTranslate(); }} className="flex-1 min-w-0 flex flex-col items-center justify-center gap-1 px-1 py-1.5 text-zinc-300 active:text-neon-cyan active:bg-neon-cyan/10 text-[9px] font-tech uppercase tracking-wide rounded-xl transition-colors"><Languages size={16} />{translateLabel}</button>)}
              </div>
            </>
          );
        }
        // Desktop: narrow vertical icon dropdown — mirrors the word-selection context menu.
        return (
          <>
            <div className="fixed inset-0 z-40" onClick={() => setMenu(null)} onContextMenu={e => { e.preventDefault(); setMenu(null); }} />
            <div className="fixed z-50 min-w-[132px] rounded-sm border border-cyan-900/50 bg-void-2 shadow-[0_0_20px_rgba(0,0,0,0.8)] p-1 text-xs font-mono animate-fade-in" style={{ left: Math.min(menu.x, window.innerWidth - 150), top: Math.min(menu.y, window.innerHeight - 120) }}>
              <button onClick={copyImage} className="w-full text-left px-3 py-2 flex items-center gap-2 text-zinc-300 hover:bg-neon-cyan/10 hover:text-neon-cyan uppercase rounded-sm transition-colors"><Copy size={14} />Copy image</button>
              {showTranslate && (rendering
                ? <button onClick={stopRender} className="w-full text-left px-3 py-2 flex items-center gap-2 text-neon-red hover:bg-neon-red/10 uppercase rounded-sm transition-colors"><Square size={14} fill="currentColor" />Stop</button>
                : <button onClick={runTranslate} className="w-full text-left px-3 py-2 flex items-center gap-2 text-zinc-300 hover:bg-neon-cyan/10 hover:text-neon-cyan uppercase rounded-sm transition-colors"><Languages size={14} />{translateLabel}</button>)}
            </div>
          </>
        );
      })()}
      {/* Lightbox: a tap/click expands the figure full-screen above the reader; tap anywhere to return it. */}
      {zoom && createPortal(
        <div className="fixed inset-0 z-[120] bg-void-0/95 backdrop-blur-md flex items-center justify-center p-4 animate-fade-in cursor-zoom-out" onClick={() => setZoom(null)}>
          <img src={zoom} alt="Figure (expanded)" className="max-w-full max-h-full object-contain select-none" draggable={false} />
        </div>,
        document.body
      )}
    </div>
  );
};

export const AudioBook: React.FC<Props> = ({ chapter, allChapters, fileContext, settings, onSettingsUpdate, bookId, bookTitle, initialPageTarget = 'first', onChapterChange, onPageSizeComputed, onReadingPositionChange }) => {
  const [pages, setPages] = useState<ReaderPage[]>([]);
  // The current chapter's cleaned source text, kept so we can RE-paginate on a text-size / viewport
  // change without re-fetching, preserving the reading position.
  const cleanTextRef = useRef<string>('');
  const [paragraphData, setParagraphData] = useState<ParagraphData[]>([]);
  const [flatSentenceMap, setFlatSentenceMap] = useState<SentenceMap[]>([]);
  // The exact page text that flatSentenceMap was built from. flatSentenceMap is rebuilt one render AFTER
  // currentPage/pages change, so during re-pagination it briefly belongs to the PREVIOUS page — this ref
  // lets the translation effect skip that transient and only act when the map matches the current page.
  const flatMapTextRef = useRef('');
  // Page count of the last pagination, so when a chapter re-paginates to FEWER pages (font/line-spacing
  // change) we can delete the now-orphan higher-page translation files instead of leaving them stale.
  const paginatedPageCountRef = useRef(0);
  const [translationState, setTranslationState] = useState<{ identity: string; byIndex: Record<number, string> }>({ identity: '', byIndex: {} });
  const [sourceError, setSourceError] = useState<string | null>(null);
  const [translationError, setTranslationError] = useState<string | null>(null);
  const [currentPage, setCurrentPage] = useState(0);
  const [isLoadingText, setIsLoadingText] = useState(false);
  const [isTranslating, setIsTranslating] = useState(false);
  const [viewMode, setViewMode] = useState<'single' | 'split'>(initialViewMode);
  const [audioSrc, setAudioSrc] = useState<string | null>(null);
  // The cache key of the audio currently attached to audioSrc. A ref (not the racy audioSrc state) so the
  // "load cached audio" effect can tell whether THIS page's audio is already showing — fixing audio not
  // re-attaching when returning to a page after the first pagination/measure churn on mount.
  const attachedAudioKeyRef = useRef<string>('');
  const fallbackTimingsKeyRef = useRef<string>(''); // audio key we've already built estimated timings for
  const [timings, setTimings] = useState<ChunkTiming[]>([]);
  // Proactively mirror ALL of this book's extracted figures to the cloud (once per session) so every
  // figure — not just the pages viewed on the upload device — is available on the user's other devices.
  useEffect(() => { if (bookId) syncBookFiguresToCloud(bookId); }, [bookId]);
  const [isGenerating, setIsGenerating] = useState(false);
  const [hasInitiated, setHasInitiated] = useState(false);
  const [readPartial, setReadPartial] = useState(false); // stopped mid-page → RESUME (finished batches reused, not re-charged)
  const [generationProgress, setGenerationProgress] = useState("");
  // Non-null → out of credits; the audio module + translation panel show the HAZARD notice.
  const [creditTier, setCreditTier] = useState<'free' | 'plus' | 'pro' | null>(null);
  const outOfCredits = () => setCreditTier(getCachedTier()?.tier ?? 'free');
  // Non-null → a non-credit read-aloud failure (transient); shown in the audio module.
  const [audioError, setAudioError] = useState<string | null>(null);
  const [isPlaying, setIsPlaying] = useState(false);
  const [playbackProgress, setPlaybackProgress] = useState(0);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [playbackRate, setPlaybackRate] = useState<number>(() => { const v = Number(readStoredValue('audiobook_playback_rate')); return RATES.includes(v) ? v : 1; });
  const [selectedVoice, setSelectedVoice] = useState(lastAudioVoice || getVoicePref());
  const [audioLanguage, setAudioLanguage] = useState(initialAudioLanguage);
  const [autoScroll, setAutoScroll] = useState(initialAutoScroll);
  const [activeSentenceIndex, setActiveSentenceIndex] = useState<number>(-1);
  const [navigationSentenceIndex, setNavigationSentenceIndex] = useState<number>(-1);
  const [pendingNavigationTarget, setPendingNavigationTarget] = useState<ReaderPageTarget | null>(null);
  const [isModuleMinimized, setIsModuleMinimized] = useState(initialVoiceSynthMinimized);
  const [inkedSelections, setInkedSelections] = useState<InkedSelection[]>([]);

  const audioRef = useRef<HTMLAudioElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const readerScrollRef = useRef<HTMLDivElement | null>(null);
  const abortGenerationRef = useRef<boolean>(false);
  const latestTranslationRequestRef = useRef<string>('');
  const animationRef = useRef<number | null>(null);
  const sentencePointerRef = useRef<{ x: number; y: number; time: number } | null>(null);
  
  const audioContextRef = useRef<AudioContext | null>(null);
  const analyserRef = useRef<AnalyserNode | null>(null);
  const particlesRef = useRef<QuantumParticle[]>([]);

  const resetAudioState = () => {
    if (audioRef.current) {
        audioRef.current.pause();
        audioRef.current.currentTime = 0;
        audioRef.current.playbackRate = 1.0;
    }
    
    if (audioSrc) URL.revokeObjectURL(audioSrc);
    setAudioSrc(null);
    attachedAudioKeyRef.current = '';
    setTimings([]);
    setIsPlaying(false);
    setPlaybackProgress(0);
    setCurrentTime(0);
    setDuration(0);
    // NOTE: playbackRate is intentionally NOT reset — the chosen speed persists across content changes
    // (and is saved per-module), so a chapter/voice/language switch keeps the user's speed.
    setActiveSentenceIndex(-1);
    setGenerationProgress("");
    setHasInitiated(false);
    setReadPartial(false);
  };

  const changePage = (next: boolean) => {
    const curIdx = allChapters.findIndex(c => c.id === chapter.id);
    if (next && currentPage < pages.length - 1) {
      setNavigationSentenceIndex(-1);
      setPendingNavigationTarget(null);
      setCurrentPage(prev => prev + 1);
    } else if (next && currentPage === pages.length - 1 && onChapterChange) {
      if (curIdx >= 0 && curIdx < allChapters.length - 1) {
        onChapterChange(allChapters[curIdx + 1].id, 'first');
      }
    } else if (!next && currentPage > 0) {
      setNavigationSentenceIndex(-1);
      setPendingNavigationTarget(null);
      setCurrentPage(prev => prev - 1);
    } else if (!next && currentPage === 0 && onChapterChange && curIdx > 0) {
      onChapterChange(allChapters[curIdx - 1].id, 'last');
    }
  };

  const pageIndexForNoteTarget = (
    target: Extract<ReaderPageTarget, { type: 'note' }>,
    readerPages: ReaderPage[]
  ): number => {
    // A note's anchor key uniquely identifies it even across chapters whose note
    // numbers restart at 1. Resolve by key first — this mirrors the active-note
    // highlight and avoids landing on a same-numbered note in the wrong chapter.
    if (target.noteKey) {
      const keyedPageIndex = readerPages.findIndex(page =>
        page.text
          .split(/\n+/)
          .some(line => sentenceStartsWithNoteMarker(line, target.marker, target.noteKey))
      );
      if (keyedPageIndex >= 0) return keyedPageIndex;
    }
    const combinedParts: string[] = [];
    const pageStarts: number[] = [];
    readerPages.forEach(page => {
      pageStarts.push(combinedParts.join('\n\n').length);
      combinedParts.push(page.text);
    });
    // Neutralise block-role/alignment sentinels (U+E010–E013) to spaces — SAME LENGTH so the
    // pageStarts offsets above stay valid. The notes' per-chapter "CHAPTER N: …" headers carry the
    // U+E013 heading sentinel, which the section-scope regex's `\s*[*_~]*` prefix does not allow, so
    // without this the resolver finds ZERO chapter sections and every key-less footnote (a
    // geometry-only marker with no anchor) fails to scope → SOURCE_REQUIRED.
    const combinedText = combinedParts.join('\n\n').replace(/[\uE010-\uE013\uE018-\uE020\uE022\uE023-\uE029\uE200-\uE5E8]/g, ' ');
    const pageIndexAtOffset = (offset: number): number => {
      let index = 0;
      for (let i = 0; i < pageStarts.length; i++) {
        if (pageStarts[i] <= offset) index = i;
        else break;
      }
      return index;
    };
    const scopeNeedles = [
      target.sourceChapterHeading,
      target.sourceChapterTitle,
    ]
      .map(normalizeNoteScopeText)
      .filter(needle => needle.length >= 4);
    const sectionMatches = [...combinedText.matchAll(/(^|\n{2,})\s*[*_~]*(?:#{1,6}\s*)?((?:chapter\s+\d+|afterword|epilogue|prologue|introduction)\b[^\n*]{0,220})[*_~]*/giu)]
      .map(match => ({
        start: (match.index ?? 0) + match[1].length,
        title: match[2],
      }));
    const titleScopedSectionIndex = scopeNeedles.length > 0
      ? sectionMatches.findIndex(section => {
          const normalized = normalizeNoteScopeText(section.title);
          // Guard against empty/near-empty section titles (e.g. an italicized
          // heading truncated to "Chapter 9. "), which would otherwise match every
          // needle via needle.includes("") and pick the wrong section.
          return normalized.length >= 4 &&
            scopeNeedles.some(needle => normalized.includes(needle) || needle.includes(normalized));
        })
      : -1;
    const numberedChapterIndex = typeof target.sourceChapterIndex === 'number'
      ? allChapters
          .slice(0, target.sourceChapterIndex + 1)
          .filter(candidate =>
            !isNotesChapterTitle(candidate.title) &&
            !isNotesChapterTitle(candidate.sourceHeading || '') &&
            !isIndexChapterTitle(candidate.title) &&
            !isIndexChapterTitle(candidate.sourceHeading || '')
          ).length
      : -1;
    const targetChapterNumber = target.sourceChapterNumber || numberedChapterIndex;
    const orderScopedSectionIndex = titleScopedSectionIndex === -1 && numberedChapterIndex >= 0
      ? sectionMatches.findIndex(section => {
          const match = section.title.match(/^chapter\s+(\d+)/iu);
          if (!match) return false;
          return Number(match[1]) === targetChapterNumber;
        })
      : -1;
    const namedScopedSectionIndex = titleScopedSectionIndex === -1 && orderScopedSectionIndex === -1 && scopeNeedles.length > 0
      ? sectionMatches.findIndex(section => {
          const normalized = normalizeNoteScopeText(section.title);
          return /^(afterword|epilogue|prologue|introduction)\b/iu.test(section.title) &&
            scopeNeedles.some(needle => normalized.includes(needle) || needle.includes(normalized));
        })
      : -1;
    const scopedSectionIndex = titleScopedSectionIndex >= 0
      ? titleScopedSectionIndex
      : orderScopedSectionIndex >= 0
        ? orderScopedSectionIndex
        : namedScopedSectionIndex;
    if (scopedSectionIndex >= 0) {
      const sectionStart = sectionMatches[scopedSectionIndex].start;
      const sectionEnd = sectionMatches[scopedSectionIndex + 1]?.start ?? combinedText.length;
      const sectionText = combinedText.slice(sectionStart, sectionEnd);

      if (target.noteKey) {
        const localLines = sectionText.split(/\n+/);
        let cursor = sectionStart;
        for (const line of localLines) {
          if (sentenceStartsWithNoteMarker(line, target.marker, target.noteKey)) return pageIndexAtOffset(cursor);
          cursor += line.length + 1;
        }
      }

      const sectionPattern = noteStartPatternFor(target.marker);
      const sectionMatch = sectionText.match(sectionPattern);
      if (sectionMatch && typeof sectionMatch.index === 'number') {
        return pageIndexAtOffset(sectionStart + sectionMatch.index);
      }
    }

    if (target.noteKey) {
      const exactIndex = readerPages.findIndex(page =>
        page.text
          .split(/\n+/)
          .some(line => sentenceStartsWithNoteMarker(line, target.marker, target.noteKey))
      );
      if (exactIndex >= 0) return exactIndex;
      return -1;
    }

    const notePattern = noteStartPatternFor(target.marker);
    const matchingPageIndexes = readerPages
      .map((page, index) => notePattern.test(page.text) ? index : -1)
      .filter(index => index >= 0);
    const uniqueMatches = [...new Set(matchingPageIndexes)];
    return uniqueMatches.length === 1 ? uniqueMatches[0] : -1;
  };

  // Resolve a SOURCE page (1-based PDF page) to the reader page that displays it. The reader pages
  // drop the "[[PAGE n]]" markers, so match by content: take the readable words right after the
  // "[[PAGE n]]" marker in the full source and find the reader page whose text contains them.
  // Returns -1 when the page can't be located (caller falls back to the chapter start).
  const wordsOnly = (s: string): string =>
    s.replace(/[-]/gu, ' ').replace(/\[\[[^\]]*\]\]/gu, ' ').replace(/\[([^\]]*)\]\([^)]*\)/gu, '$1')
      .replace(/[^\p{L}\p{N}]+/gu, ' ').trim().toLowerCase();
  const pageIndexForSourcePage = (srcPage: number, readerPages: ReaderPage[]): number => {
    const content = fileContext.content || '';
    const token = `[[PAGE ${srcPage}]]`;
    const at = content.indexOf(token);
    if (at < 0) return -1;
    const anchor = wordsOnly(content.slice(at + token.length, at + token.length + 400)).split(' ').slice(0, 6).join(' ');
    if (anchor.length < 8) return -1;
    return readerPages.findIndex(p => wordsOnly(p.text).includes(anchor));
  };

  const pageIndexForTarget = (target: ReaderPageTarget, readerPages: ReaderPage[]): number => {
    if (target === 'last') return Math.max(0, readerPages.length - 1);
    if (target === 'first') return 0;
    if (target.type === 'page') {
      return Math.min(Math.max(0, target.pageIndex), Math.max(0, readerPages.length - 1));
    }
    if (target.type === 'source-page') {
      const idx = pageIndexForSourcePage(target.page, readerPages);
      return idx >= 0 ? idx : 0;
    }
    if (target.type === 'text') {
      const a = wordsOnly(target.anchor);
      if (a.length >= 4) {
        const idx = readerPages.findIndex(p => wordsOnly(p.text).includes(a));
        if (idx >= 0) return idx;
        // The anchor may straddle a page boundary in this pagination — retry with its first half.
        const half = a.slice(0, Math.max(10, Math.floor(a.length / 2))).trim();
        const idx2 = readerPages.findIndex(p => wordsOnly(p.text).includes(half));
        if (idx2 >= 0) return idx2;
      }
      return 0;
    }
    const foundIndex = pageIndexForNoteTarget(target, readerPages);
    return foundIndex >= 0 ? foundIndex : 0;
  };

  useEffect(() => {
    return () => { if (audioSrc) URL.revokeObjectURL(audioSrc); };
  }, [audioSrc]);

  // Paginate the current chapter's cleaned text with the reader's live page size (viewport + text/
  // line settings). Shared by the initial load and re-pagination so both stay identical.
  const paginateChapterText = (cleanText: string): ReaderPage[] => {
    const isNotes = isNotesChapterTitle(chapter.title) || isNotesChapterTitle(chapter.sourceHeading || '') || ['endnotes', 'footnotes', 'notes'].includes(chapter.semanticType || '');
    const isIndex = isIndexChapterTitle(chapter.title) || isIndexChapterTitle(chapter.sourceHeading || '')
      || isContentsChapterTitle(chapter.title) || isContentsChapterTitle(chapter.sourceHeading || '');
    const baseSize = computePageTargetSize(settings.textSize, settings.lineHeight);
    // The index renders as TWO side-by-side columns (reproducing the source layout), so a reader page
    // holds ~2× a single column's worth of entries — double the per-page budget so both columns fill.
    // The NOTES chapter renders its entries ~0.83em (smaller than body). A smaller font fits more chars in
    // BOTH dimensions — more chars per line AND more lines per page — so the page holds ~1/size² more than
    // the body-font-calibrated budget assumes (NOT 1/size). Scale by 1/0.83² ≈ 1.45 so the smaller-font
    // pages fill instead of leaving a large blank band. (Uniform per-chapter scale: the notes render at the
    // reader's fixed 0.83 note size — the source tier is stripped for note-grouping — so there's no
    // per-paragraph sentinel to weight; a body page with a few footnotes is mixed and stays unscaled.)
    const NOTE_EM = 0.83;
    const size = isIndex ? Math.round(baseSize * 2) : isNotes ? Math.round(baseSize / (NOTE_EM * NOTE_EM)) : baseSize;
    onPageSizeComputed?.(size); // report the current size so the search index paginates identically
    return paginateReaderText(cleanText, size, {
      topicsPerPage: 10,
      leadingHeading: leadingTopicHeadingFor(chapter, fileContext.content, cleanText),
      measureVisibleLength: isIndex, // index is link-dense; size by visible text so pages fill
      preferLineBreaks: isNotes || isIndex, // notes/index are item-per-line lists
    });
  };

  // Re-paginate the current chapter when the page size changes (text-size / line-height / viewport),
  // preserving the reading position: anchor on the first words of the current page, then land on the
  // new page that contains them. Kept in a ref so the resize listener always calls the latest closure
  // without re-subscribing every render.
  const repaginateRef = useRef<() => void>(() => {});
  // Tracks which chapter text we've already re-paginated against the MEASURED zone, so the one-time
  // post-render correction (below) runs once per chapter, not on every pages change.
  const measuredForTextRef = useRef<string | null>(null);
  repaginateRef.current = () => {
    const cleanText = cleanTextRef.current;
    if (!cleanText || pages.length === 0) return;
    const anchor = wordsOnly(pages[currentPage]?.text || '').split(' ').slice(0, 8).join(' ');
    const newPages = paginateChapterText(cleanText);
    if (newPages.length === 0) return;
    let newIdx = 0;
    const pend = pendingNavigationTarget;
    if (pend === 'last') {
      // Preserve a "previous chapter → its LAST page" arrival. The one-time post-render re-paginate (and
      // any resize) fires before the user acts; the anchor path below would reset it to page 0 whenever
      // the measured pagination differs from the pre-render estimate and the last page's opening words
      // don't re-locate (a short final page) — the "lands on the first page of the previous chapter" bug.
      newIdx = newPages.length - 1;
    } else if (pend === 'first') {
      newIdx = 0;
    } else if (pend && typeof pend === 'object' && pend.type === 'text') {
      // A search navigation is pending — re-locate the matched content in the NEW pagination so a
      // width change (e.g. the sidebar closing after a result click) still lands on its exact page.
      newIdx = pageIndexForTarget(pend, newPages);
    } else if (anchor.length >= 8) {
      const found = newPages.findIndex(p => wordsOnly(p.text).includes(anchor));
      if (found >= 0) newIdx = found;
    }
    setPages(newPages);
    setPendingNavigationTarget(null);
    setNavigationSentenceIndex(-1);
    setCurrentPage(Math.min(newIdx, newPages.length - 1));
  };

  // Text-size / line-height change → re-paginate (skip first mount; loadContent handles that).
  useEffect(() => {
    if (cleanTextRef.current) repaginateRef.current();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [settings.textSize, settings.lineHeight]);

  // Re-paginate whenever the reader's page ZONE changes size — its first real layout (so the measured
  // page budget replaces the pre-render estimate), window resize, and browser ZOOM (which rescales the
  // zone in CSS px). A ResizeObserver on the zone catches width AND height (the old height-only window
  // listener missed horizontal resize and zoom). Only re-flows on a SIGNIFICANT change — a zoom step
  // (~10% ⇒ tens–hundreds of px) or a real window resize — and IGNORES casual nudges: a mobile
  // address-bar show/hide (~60px height), sub-pixel jitter, and small drags. This matters because a
  // re-flow shifts page boundaries and thus invalidates the per-page audio/translation caches (keyed on
  // page text), so churning on every tiny nudge would force needless regeneration. Width is the bigger
  // lever (chars per line) so it has the lower threshold; height uses a higher one to clear the address
  // bar. First render + split toggles are handled elsewhere, so the observer only handles later resizes.
  useEffect(() => {
    const zone = readerScrollRef.current;
    if (!zone) return;
    let timer: ReturnType<typeof setTimeout>;
    let last = { w: zone.clientWidth, h: zone.clientHeight };
    let primed = false; // the observer's initial callback is the baseline, not a change to react to
    const onZoneResize = () => {
      const w = zone.clientWidth, h = zone.clientHeight;
      // Ignore a COLLAPSED zone: during a re-render (chapter switch, view toggle) the scroll zone blinks to
      // 0×0, then back. Re-paginating against 0 (or reacting to the blink) would replace the real page
      // budget with a bogus one and shift every page number — skip until it has real dimensions again.
      if (w < 100 || h < 100) { last = { w, h }; return; }
      if (!primed) { primed = true; last = { w, h }; return; }
      if (Math.abs(w - last.w) < 56 && Math.abs(h - last.h) < 120) return;
      last = { w, h };
      clearTimeout(timer);
      timer = setTimeout(() => { if (cleanTextRef.current) repaginateRef.current(); }, 320);
    };
    if (typeof ResizeObserver !== 'undefined') {
      const ro = new ResizeObserver(onZoneResize);
      ro.observe(zone);
      return () => { clearTimeout(timer); ro.disconnect(); };
    }
    window.addEventListener('resize', onZoneResize);
    return () => { clearTimeout(timer); window.removeEventListener('resize', onZoneResize); };
  }, []);

  // Split toggle changes the text column width (max-w-3xl ↔ w-1/2), so the measured page budget
  // changes — re-paginate against the new column. (Skips first mount; loadContent handles that.)
  const didMountSplitRef = useRef(false);
  useEffect(() => {
    if (!didMountSplitRef.current) { didMountSplitRef.current = true; return; }
    if (cleanTextRef.current) repaginateRef.current();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [viewMode]);

  // The FIRST pagination of a chapter runs before its text column is on screen, so computePageTargetSize
  // falls back to the viewport estimate. Once the page has rendered (text element measurable), re-
  // paginate ONCE against the measured zone for an exact fill. Guarded per-chapter so it can't loop
  // (the re-paginate changes `pages`, which re-fires this effect — the ref check makes that a no-op).
  useEffect(() => {
    if (!pages.length || !cleanTextRef.current) return;
    if (measuredForTextRef.current === cleanTextRef.current) return;
    measuredForTextRef.current = cleanTextRef.current;
    const id = requestAnimationFrame(() => { if (cleanTextRef.current) repaginateRef.current(); });
    return () => cancelAnimationFrame(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pages]);

  const loadContent = async () => {
    setIsLoadingText(true);
    setSourceError(null);
    setPages([]);
    setCurrentPage(0);
    setNavigationSentenceIndex(-1);
    setPendingNavigationTarget(null);
    resetAudioState();
    try {
      const sourceFingerprint = fileContext.sourceHash || `legacy-${fileContext.content.length}`;
      const chapterScopeFingerprint = textFingerprint([
        chapter.title,
        chapter.sourceHeading || '',
        chapter.sourceStart ?? '',
        chapter.sourceEnd ?? '',
      ].join('|'));
      const textCacheKey = buildCacheKey(
        bookId,
        chapter.id,
        'chapter-text',
        CHAPTER_TEXT_CACHE_VERSION,
        // Tie the cached chapter text to the EXTRACTION version of the source it was derived from.
        // Without this, bumping PDF_TEXT_EXTRACTION_VERSION (a better extractor) never invalidates
        // the per-chapter cache — the reader keeps serving text extracted under an old version, so
        // extraction fixes silently never reach the render. Re-extracting the source to a new
        // version changes sourceExtractorVersion, which now changes this key and regenerates.
        (fileContext as any).sourceExtractorVersion || 'noext',
        sourceFingerprint,
        chapterScopeFingerprint
      );
      let cleanText = '';

      // Try loading cached chapter text first
      const cached = await getFile(textCacheKey).catch(() => null);
      if (cached) {
        cleanText = await cached.blob.text();
      } else {
        if (!fileContext.content) {
          throw new Error('Original source content is missing. Re-upload this book to extract full chapter text.');
        }
        const rawText = await extractChapterText(fileContext, chapter, allChapters);
        // An index is a structured list, not prose: rearrangeAndCleanText would
        // reflow its one-entry-per-line layout into joined paragraphs and strip the
        // sub-entry indentation. Use a light cleanup that preserves both.
        const isIndexChapterSource =
          isIndexChapterTitle(chapter.title) || isIndexChapterTitle(chapter.sourceHeading || '') ||
          isContentsChapterTitle(chapter.title) || isContentsChapterTitle(chapter.sourceHeading || '');
        // A PDF source (its extraction carries "[[PAGE n]]" markers) encodes index
        // sub-entry depth as leading non-breaking spaces and emits one entry per line, so
        // it needs its own entry-per-paragraph formatting; EPUB indexes keep the existing
        // light cleanup untouched.
        const isPdfSource = fileContext.content.includes('[[PAGE ');
        cleanText = isIndexChapterSource
          ? isPdfSource
            ? formatPdfIndexEntries(rawText)
            : normalizeInternalLinkMarkup(normalizeInternalLinkMarkup(rawText).replace(/\n{3,}/g, '\n\n').trim())
          : normalizeInternalLinkMarkup(rearrangeAndCleanText(normalizeInternalLinkMarkup(rawText)));
        // Cache the extracted text for future visits
        const textBlob = new Blob([cleanText], { type: 'text/plain' });
        saveFile(textCacheKey, textBlob, {
          filename: `text-${chapterFileLabel(chapter, allChapters)}.txt`,
          mimeType: 'text/plain',
          timestamp: Date.now(),
          bookId,
          chapterId: chapter.id,
          componentSource: 'audiobook',
          fileType: 'chapter-text',
        }).catch(e => console.warn('Text cache save failed:', e));
      }

      if (isNotesChapterTitle(chapter.title) || isNotesChapterTitle(chapter.sourceHeading || '') || ['endnotes', 'footnotes', 'notes'].includes(chapter.semanticType || '')) {
        cleanText = normalizeNotesReaderText(cleanText, fileContext.sourceKind === 'epub');
      }

      // Notes/index cleaning strips (notes) or mis-tags as a list (‹E012› index) the chapter TITLE's heading,
      // so "NOTES"/"INDEX" rendered as small body/list text — out of step with other chapter titles. When the
      // first content line IS this chapter's title, re-tag it a heading (‹E013› + 1.5em ‹E01F›) so all
      // top-level titles render uniformly. Gated to notes/index (Introduction etc. already keep their heading).
      {
        const _isNotesCh = isNotesChapterTitle(chapter.title) || isNotesChapterTitle(chapter.sourceHeading || '') || ['endnotes', 'footnotes', 'notes'].includes(chapter.semanticType || '');
        const _isIndexCh = isIndexChapterTitle(chapter.title) || isIndexChapterTitle(chapter.sourceHeading || '');
        if (_isNotesCh || _isIndexCh) {
          const _nlEnd = cleanText.indexOf('\n');
          const _first = _nlEnd < 0 ? cleanText : cleanText.slice(0, _nlEnd);
          const _rest = _nlEnd < 0 ? '' : cleanText.slice(_nlEnd);
          const _norm = (s) => s.replace(/\[([^\]\n]*)\]\([^)\n]*\)/gu, '$1').replace(/[\uE000-\uF8FF*_~`\[\]]/gu, '').replace(/\s+/gu, ' ').trim().toUpperCase();
          if (_norm(_first) && _norm(_first) === _norm(chapter.title)) {
            cleanText = '\uE013\uE01F' + _first.replace(/[\uE010-\uE020]/gu, '') + _rest;
          }
        }
      }
      cleanTextRef.current = cleanText;
      const paginatedPages = paginateChapterText(cleanText);
      setPages(paginatedPages);
      if (typeof initialPageTarget === 'object' && initialPageTarget.type === 'note') {
        const notePageIndex = pageIndexForNoteTarget(initialPageTarget, paginatedPages);
        if (notePageIndex < 0) {
          setSourceError(`Could not locate note ${initialPageTarget.marker} in the chapter-specific notes section.`);
          setCurrentPage(0);
        } else {
          setCurrentPage(notePageIndex);
        }
      } else {
        setCurrentPage(pageIndexForTarget(initialPageTarget, paginatedPages));
      }
      setPendingNavigationTarget(initialPageTarget);
    } catch (err: any) {
      console.error(err);
      setSourceError(err?.message || 'Failed to extract chapter text from the original source.');
    } finally {
      setIsLoadingText(false);
    }
  };

  useEffect(() => { loadContent(); }, [chapter, fileContext, initialPageTarget]);


  const sourceFingerprint = fileContext.sourceHash || `legacy-${fileContext.content.length}`;
  const currentPageText = pages[currentPage]?.text || '';
  const translationIdentityFor = (
    pageIndex: number,
    pageText: string,
    sentenceMap: SentenceMap[],
    targetLanguage: string
  ): string => [
    bookId,
    chapter.id,
    sourceFingerprint,
    targetLanguage,
    `page${pageIndex}`,
    textFingerprint(pageText),
    sentenceSignatureFor(sentenceMap),
  ].join(':');
  const inkStorageKey = `decodebook_inked:${bookId}:${chapter.id}`;
  const audioCacheKeyFor = (pageIndex: number, pageText: string, voice: string, language: string): string => {
    return buildCacheKey(
      bookId,
      chapter.id,
      'audio',
      AUDIO_CACHE_VERSION,
      sourceFingerprint,
      `page${pageIndex}`,
      textFingerprint(pageText),
      voice,
      language
    );
  };
  // Content-addressed per-BATCH TTS cache (voice + exact spoken text). A batch synthesized once is
  // reused everywhere with no re-charge — so a stopped read-aloud keeps its finished batches and a
  // re-run only pays for the missing ones, exactly like the translation cache reuses sentences.
  const batchAudioKey = (voice: string, batchText: string): string => {
    let h = 5381;
    for (let i = 0; i < batchText.length; i++) h = ((h << 5) + h + batchText.charCodeAt(i)) >>> 0;
    return buildCacheKey(bookId, chapter.id, 'audio-batch', AUDIO_CACHE_VERSION, voice, h.toString(36) + '-' + batchText.length);
  };
  const cleanInkSelectionText = (value: string): string => stripFootnoteMarkers(value).replace(/\s+/g, ' ').trim();
  const normalizeInkText = (value: string): string => cleanInkSelectionText(value).toLowerCase();

  const persistInkedSelections = (nextSelections: InkedSelection[]) => {
    if (typeof window === 'undefined') return;
    try {
      window.localStorage.setItem(inkStorageKey, JSON.stringify(nextSelections));
    } catch {
      // Inking is visual state; notebook sync still records the saved item.
    }
  };

  useEffect(() => {
    if (typeof window === 'undefined') return;
    try {
      const stored = JSON.parse(window.localStorage.getItem(inkStorageKey) || '[]');
      const normalized = Array.isArray(stored)
        ? stored
            .map((entry): InkedSelection | null => {
              if (typeof entry === 'string') return null;
              if (!entry || typeof entry.text !== 'string' || typeof entry.sentenceIndex !== 'number') return null;
              return {
                text: entry.text,
                sentenceIndex: entry.sentenceIndex,
                startOffset: typeof entry.startOffset === 'number' ? entry.startOffset : undefined,
                source: entry.source
              };
            })
            .filter(Boolean) as InkedSelection[]
        : [];
      setInkedSelections(normalized);
    } catch {
      setInkedSelections([]);
    }
  }, [inkStorageKey]);

  useEffect(() => {
    const handleInkSelection = (event: Event) => {
      const detail = (event as CustomEvent<{ text?: string; source?: string; sentenceIndex?: number; startOffset?: number; inked?: boolean }>).detail;
      const text = cleanInkSelectionText(detail?.text || '');
      if (!text) return;

      const resolveSentenceIndex = (): number | undefined => {
        if (typeof detail?.sentenceIndex === 'number' && detail.sentenceIndex >= 0) return detail.sentenceIndex;

        const selected = normalizeInkText(text);
        const source = detail?.source || '';
        const candidates = flatSentenceMap
          .map(mapping => {
            const candidateText = /translated/i.test(source)
              ? translationState.byIndex[mapping.globalIndex] || ''
              : mapping.text;
            return {
              globalIndex: mapping.globalIndex,
              normalized: normalizeInkText(candidateText),
            };
          })
          .filter(candidate => candidate.normalized && candidate.normalized.includes(selected));

        const exact = candidates.filter(candidate => candidate.normalized === selected);
        if (exact.length > 0) return exact[0].globalIndex;
        return candidates.length === 1 ? candidates[0].globalIndex : undefined;
      };

      const resolvedSentenceIndex = resolveSentenceIndex();
      if (typeof resolvedSentenceIndex !== 'number') return;

      setInkedSelections(prev => {
        const matchesSelection = (item: InkedSelection) =>
          item.sentenceIndex === resolvedSentenceIndex &&
          normalizeInkText(item.text) === normalizeInkText(text) &&
          (typeof detail.startOffset !== 'number' || item.startOffset === detail.startOffset);
        const exists = prev.some(matchesSelection);
        const shouldInk = detail.inked !== undefined ? detail.inked : !exists;
        const next = shouldInk
          ? (exists ? prev : [...prev, { text, sentenceIndex: resolvedSentenceIndex, startOffset: detail.startOffset, source: detail.source }])
          : prev.filter(item => !matchesSelection(item));
        persistInkedSelections(next);
        return next;
      });
    };

    window.addEventListener('decodebook:ink-selection', handleInkSelection);
    return () => window.removeEventListener('decodebook:ink-selection', handleInkSelection);
  }, [inkStorageKey, flatSentenceMap, translationState.byIndex]);

  // Rebuild sentence data and reset audio/translation only when the page itself
  // changes — NOT when pendingNavigationTarget changes. Clicking a sentence clears
  // that target, and including it here used to re-fire this effect and wipe the
  // page's audio (play button dead, waveform gone) after any footnote/page jump.
  useEffect(() => {
     if (!pages[currentPage]) return;
     const { paragraphData: newParagraphData, flatSentenceMap: newSentenceMap } =
       buildPageSentenceData(pages[currentPage].text);

     setParagraphData(newParagraphData);
     setFlatSentenceMap(newSentenceMap);
     flatMapTextRef.current = pages[currentPage].text;
     resetAudioState();
     setActiveSentenceIndex(-1);
     abortGenerationRef.current = true;
     latestTranslationRequestRef.current = '';
     setIsTranslating(false);
     setTranslationError(null);
     setTranslationState({ identity: '', byIndex: {} });
  }, [currentPage, pages]);

  // Resolve the navigation target (footnote/page jump) to a sentence to highlight.
  // Separate from the page reset above so it doesn't touch the audio.
  useEffect(() => {
    if (pendingNavigationTarget && typeof pendingNavigationTarget === 'object') {
      if (pendingNavigationTarget.type === 'page') {
        setNavigationSentenceIndex(pendingNavigationTarget.sentenceIndex ?? -1);
      } else if (pendingNavigationTarget.type === 'note') {
        const target = flatSentenceMap.find(mapping => sentenceStartsWithNoteMarker(mapping.text, pendingNavigationTarget.marker, pendingNavigationTarget.noteKey));
        setNavigationSentenceIndex(target?.globalIndex ?? -1);
      }
    } else {
      setNavigationSentenceIndex(-1);
    }
  }, [pendingNavigationTarget, flatSentenceMap]);

  useEffect(() => {
    let cancelled = false;
    const loadCached = async () => {
      if (!currentPageText || pages.length === 0 || isGenerating) return;
      const key = audioCacheKeyFor(currentPage, currentPageText, selectedVoice, audioLanguage);
      // Compare against the ATTACHED key (a ref, always current) rather than the audioSrc state, which
      // can be transiently stale during the first-mount pagination/measure churn — that stale read was
      // why cached audio failed to re-attach until a page change forced a clean reset.
      if (attachedAudioKeyRef.current === key) return;
      // The attached track belongs to ANOTHER page/voice/language — detach it NOW.
      // Leaving it attached let per-page sentence indexes alias into the stale
      // timings: clicking a page-2 sentence replayed page-1 audio with mismatched
      // highlights and an incoherent player state (stop/progress dead).
      if (attachedAudioKeyRef.current) {
        if (audioRef.current) { audioRef.current.pause(); audioRef.current.currentTime = 0; }
        setAudioSrc(prev => { if (prev) URL.revokeObjectURL(prev); return null; });
        attachedAudioKeyRef.current = '';
        setTimings([]);
        setIsPlaying(false);
        setPlaybackProgress(0);
        setCurrentTime(0);
        setDuration(0);
        setActiveSentenceIndex(-1);
        setHasInitiated(false);
      }
      try {
        const cached = await getFileOrCloud(key);
        if (cached && !cancelled) {
          setAudioSrc(prev => { if (prev) URL.revokeObjectURL(prev); return URL.createObjectURL(cached.blob); });
          attachedAudioKeyRef.current = key;
          setHasInitiated(true);
          // Restore timings from memory or localStorage; older cached audio may not have persisted timings.
          const cachedTimings = timingsCache.get(key) || readStoredTimings(key);
          if (cachedTimings) timingsCache.set(key, cachedTimings);
          setTimings(cachedTimings || []);
        }
      } catch (e) { /* cache miss is fine */ }
    };
    loadCached();
    return () => { cancelled = true; };
  }, [currentPage, selectedVoice, audioLanguage, bookId, chapter.id, pages, currentPageText, sourceFingerprint, isGenerating]);

  // Opportunistic cleanup of this chapter's OBSOLETE per-page translation JSONs, run 4s AFTER pagination
  // settles (debounced so a transient mid-measure page count can't delete live files). A per-page key is
  // `bookId:chapter:translation:VERSION:sourceFingerprint:pgN:language`; we drop those that are either a
  // superseded cache generation (different VERSION / sourceFingerprint) OR sit at a page index beyond the
  // current pagination (orphaned by a re-flow to fewer pages). Current-pagination files (idx < pages.length,
  // current version+fingerprint) are never touched. SAFE: the chapter MEMORY holds every paid sentence
  // (pagination-independent), so anything pruned re-creates for FREE if a page needs it again — this only
  // reclaims dead cache, never paid content. The 'translation-doc' .txt / 'translation-mem' / figure files
  // don't match the predicate, so they're left alone.
  useEffect(() => {
    if (!bookId || pages.length === 0) return;
    const maxPage = pages.length;
    const timer = setTimeout(() => {
      deleteMatchingKeys(k => {
        const p = k.split(':');
        if (p.length < 7 || p[0] !== bookId || p[1] !== String(chapter.id) || p[2] !== 'translation' || !p[5].startsWith('pg')) return false;
        if (p[3] !== TRANSLATION_CACHE_VERSION || p[4] !== sourceFingerprint) return true; // superseded generation
        const idx = parseInt(p[5].slice(2), 10);
        return Number.isFinite(idx) && idx >= maxPage; // orphaned by the current (coarser) pagination
      }).catch(() => {});
    }, 4000);
    return () => clearTimeout(timer);
  }, [bookId, chapter.id, pages.length, sourceFingerprint]);

  // The PERSISTED file is per PAGE, self-contained and in reading order, keyed by page NUMBER only (no
  // page text / sentence-signature) — so re-flowing the chapter overwrites the same page file instead
  // of minting a new one (which stacked duplicate rows). Credits are saved separately by an in-memory
  // per-chapter sentence map, so re-pagination / revisits translate only sentences not seen before.
  // All keyed by LANGUAGE (defaults to the reader's target language). The read-aloud path passes the
  // audio language so it reuses the SAME per-language cache/memory/doc as the split-view path — same
  // language ⇒ same keys ⇒ zero re-translation of anything already paid for.
  const translationSentenceMapKey = (language: string = settings.targetLanguage): string =>
    buildCacheKey(bookId, chapter.id, 'translation-mem', TRANSLATION_CACHE_VERSION, sourceFingerprint, language);

  const translationPageFileKey = (pageIndex: number, language: string = settings.targetLanguage): string =>
    buildCacheKey(bookId, chapter.id, 'translation', TRANSLATION_CACHE_VERSION, sourceFingerprint, `pg${pageIndex}`, language);

  // The user PAID for these translations, so keep a readable, downloadable bilingual copy.
  const translationDocKey = (language: string = settings.targetLanguage): string =>
    buildCacheKey(bookId, chapter.id, 'translation-doc', TRANSLATION_CACHE_VERSION, sourceFingerprint, language);

  // Strip reader sentinels (PUA) + markdown so the exported text is clean prose.
  const cleanForDoc = (s: string): string =>
    (s || '').replace(/[-]/g, '').replace(/\*\*|\*|__|_/g, '').replace(/\s+/g, ' ').trim();

  // Rebuild the bilingual .txt from ALL of this chapter's per-page files, in page order, deduped by
  // source sentence. Rebuild-and-OVERWRITE (never append) + the dedup set guarantee that refreshing
  // and revisiting pages any number of times can't produce duplicate lines. Contains ONLY the pages
  // the user actually translated (partial if the chapter isn't fully read) — never any unpaid content.
  const rebuildTranslationDoc = async (language: string = settings.targetLanguage) => {
    if (language === 'Original') return;
    try {
      const seen = new Set<string>();
      const norm = (s: string) => normalizeSentenceForCache(s);
      const blocks: string[] = [];
      for (let i = 0; i < pages.length; i++) {
        const f = await getFile(translationPageFileKey(i, language)).catch(() => null);
        if (!f) continue;
        let parsed: any;
        try { parsed = JSON.parse(await f.blob.text()); } catch { continue; }
        const src = parsed?.sourceSentences, tr = parsed?.translations;
        if (!Array.isArray(src) || !Array.isArray(tr)) continue;
        for (let j = 0; j < src.length; j++) {
          const o = cleanForDoc(typeof src[j] === 'string' ? src[j] : '');
          const t = cleanForDoc(typeof tr[j] === 'string' ? tr[j] : '');
          if (!o && !t) continue;
          const key = norm(typeof src[j] === 'string' ? src[j] : o);
          if (key && seen.has(key)) continue;      // already exported (page overlap after re-pagination)
          if (key) seen.add(key);
          blocks.push(t ? `${o}\n${t}` : o);
        }
      }
      if (blocks.length === 0) return;
      const header = `${chapter.title}\n${language}\n${'─'.repeat(32)}\n\n`;
      const content = header + blocks.join('\n\n') + '\n';
      await saveFile(translationDocKey(language), new Blob([content], { type: 'text/plain' }), {
        filename: `translation-${chapterFileLabel(chapter, allChapters)}-${titleCase(language, 20)}.txt`,
        mimeType: 'text/plain',
        timestamp: Date.now(),
        bookId,
        bookTitle,
        chapterId: chapter.id,
        componentSource: 'audiobook',
        fileType: 'translation',
      }).catch(e => console.warn('[tdoc] translation doc save failed:', e));
    } catch (e) { console.warn('[tdoc] translation doc rebuild failed:', e); }
  };

  const loadOrGeneratePageTranslation = async (
    pageIndex: number,
    _pageText: string,
    sentenceMap: SentenceMap[],
    language: string = settings.targetLanguage,
    creditSession?: string // when set, this page's translation charge joins that shared credit line
  ): Promise<string[] | null> => {
    if (language === 'Original' || sentenceMap.length === 0) return null;

    const pageSentences = sentenceMap.map(m => m.text);
    if (pageSentences.length === 0) return null;

    const mapKey = translationSentenceMapKey(language);
    const memKey = translationSentenceMapKey(language); // chapter-level memory FILE (pagination-independent)
    const pageKey = translationPageFileKey(pageIndex, language);
    const norm = (s: string) => normalizeSentenceForCache(s);

    // Serialize on the chapter+language key so concurrent page + prefetch requests share one growing
    // sentence map (each translating only what's new) rather than racing.
    const run = (translationJobMap.get(mapKey) || Promise.resolve()).then(async () => {
      let map = translationMemoryCache.get(mapKey);
      const coldMap = !map; // fresh mount / reload → nothing in memory yet
      if (!map) { map = new Map<string, string>(); translationMemoryCache.set(mapKey, map); }

      // COLD map (reload / new session): seed from the persisted CHAPTER memory FIRST. It's keyed by
      // chapter+lang+fingerprint+version but NOT by page, so a sentence that shifted across a page
      // boundary since the per-page files were written is still covered → no re-translation. Guarded:
      // a missing/invalid mem file silently falls back to the per-page seed below (today's behavior).
      if (coldMap) {
        try {
          const memName = `translation-memory-${chapterFileLabel(chapter, allChapters)}-${titleCase(language, 20)}.json`;
          // Local-first: if THIS device already translated the chapter, seed from the local memory and
          // back-fill it to the cloud ONCE per session — so a device that never translated it can reuse
          // it (covers chapters done BEFORE cross-device memory sync existed). Otherwise PULL the memory
          // from the cloud (getFileOrCloud) so every sentence already paid for seeds the map → no
          // re-charge. Pagination-independent, so it also covers pages that reflowed differently.
          let memFile = await getFile(memKey).catch(() => null);
          if (memFile?.blob && !translationMemPushed.has(memKey)) {
            translationMemPushed.add(memKey);
            uploadGenFileToCloud(memKey, memFile.blob, { filename: memName, fileType: 'translation-mem', bookId, bookTitle, size: memFile.blob.size }).catch(() => {});
          }
          if (!memFile) memFile = await getFileOrCloud(memKey).catch(() => null);
          if (memFile) {
            const memObj = JSON.parse(await memFile.blob.text());
            if (memObj && typeof memObj === 'object') {
              for (const [k, v] of Object.entries(memObj)) {
                if (typeof v === 'string' && v) map!.set(k, stripLeakedTokens(v));
              }
            }
          }
        } catch (memErr) { console.warn('[tcache] chapter-memory seed ignored:', memErr); }
      }

      const stillMissing = () => pageSentences.filter(s => { const n = norm(s); return n && !map!.get(n); });

      // Read this page's already-saved file ONCE — to seed the map (cross-session reuse, no model call)
      // AND to know its current stored content so we only re-save when it would actually change.
      let existingText: string | null = null;
      const cached = await getFileOrCloud(pageKey).catch(() => null);
      if (cached) {
        try {
          existingText = await cached.blob.text();
          const parsed = JSON.parse(existingText);
          const src = parsed?.sourceSentences, tr = parsed?.translations;
          if (Array.isArray(src) && Array.isArray(tr)) {
            src.forEach((s: unknown, i: number) => {
              const t = tr[i];
              if (typeof s === 'string' && typeof t === 'string' && t) map!.set(norm(s), stripLeakedTokens(t));
            });
          }
        } catch (cacheError) {
          console.warn('Ignoring invalid translation cache:', cacheError);
        }
      }

      const missing = stillMissing();
      if (missing.length > 0) {
        const originalByNorm = new Map<string, string>(); // dedupe identical sentences within the page
        missing.forEach(s => { const n = norm(s); if (!originalByNorm.has(n)) originalByNorm.set(n, s); });
        const originals = [...originalByNorm.values()];
        const translated = normalizeTranslationArray(
          (await translateSentences(originals, language, creditSession)).map(stripLeakedTokens),
          originals.length,
          false
        );
        if (translated) originals.forEach((orig, i) => { const t = translated[i]; if (t) map!.set(norm(orig), t); });
        // New sentences were translated → persist the whole (merged) chapter memory so a future reload
        // reuses them regardless of pagination. Only written when the map actually grew (guarded above),
        // so pure cache-hit revisits never touch disk.
        try {
          const memBlob = new Blob([JSON.stringify(Object.fromEntries(map!))], { type: 'application/json' });
          const memName = `translation-memory-${chapterFileLabel(chapter, allChapters)}-${titleCase(language, 20)}.json`;
          await saveFile(memKey, memBlob, {
            filename: memName,
            mimeType: 'application/json',
            timestamp: Date.now(),
            bookId,
            bookTitle,
            chapterId: chapter.id,
            componentSource: 'audiobook',
            fileType: 'translation-mem',
          }).catch(e => console.warn('[tcache] chapter-memory save failed:', e));
          // Push the grown chapter MEMORY to the cloud so ANOTHER device seeds from it and never
          // re-charges for sentences already paid for. One file per chapter+language, pagination-
          // independent; 'translation-mem' is a HIDDEN_TYPE so it never clutters Cloud mode. Best-effort.
          uploadGenFileToCloud(memKey, memBlob, { filename: memName, fileType: 'translation-mem', bookId, bookTitle, size: memBlob.size }).catch(() => {});
        } catch (memSaveErr) { console.warn('[tcache] chapter-memory save error:', memSaveErr); }
      }

      const pageTranslations = pageSentences.map(s => map!.get(norm(s)) || '');

      // Save only when the file's content would actually change. This both CORRECTS a stale file left by
      // a previous pagination (its sentences no longer match this page) and avoids re-writing an identical
      // file — so returning to a page (all sentences already in the map) does nothing: no model call, no
      // timestamp churn.
      const payload = JSON.stringify({ sourceSentences: pageSentences, translations: pageTranslations });
      if (payload !== existingText && pageTranslations.some(Boolean)) {
        await saveFile(pageKey, new Blob([payload], { type: 'application/json' }), {
          filename: `translation-${chapterFileLabel(chapter, allChapters)}-pg${pageIndex + 1}-${titleCase(language, 20)}.json`,
          mimeType: 'application/json',
          timestamp: Date.now(),
          bookId,
          bookTitle,
          chapterId: chapter.id,
          componentSource: 'audiobook',
          fileType: 'translation',
        }).catch(e => console.warn('Translation cache save failed:', e));
        // A page's translation just changed → refresh the readable bilingual .txt (rebuild-and-
        // overwrite from all page files, so revisits/refreshes never duplicate). Fire-and-forget.
        rebuildTranslationDoc(language);
      }

      return pageTranslations;
    });

    translationJobMap.set(mapKey, run.catch(() => {}));
    return run;
  };

  useEffect(() => {
    let ignore = false;
    const loadTranslation = async () => {
      const pageText = pages[currentPage]?.text || '';
      // Only act when flatSentenceMap belongs to the CURRENT page. During re-pagination it lags by a
      // render, and translating/saving then would write the new page number's file with the previous
      // pagination's sentence slice (content that starts and ends mid-page).
      if (settings.targetLanguage === 'Original' || flatSentenceMap.length === 0 || flatMapTextRef.current !== pageText) {
        setIsTranslating(false);
        return;
      }

      const allSentences = flatSentenceMap.map(m => m.text);
      if (allSentences.length === 0) return;

      setIsTranslating(true);
      setTranslationError(null);
      setCreditTier(null);
      try {
        const requestSentenceMap = [...flatSentenceMap];
        const requestIdentity = translationIdentityFor(
          currentPage,
          pageText,
          requestSentenceMap,
          settings.targetLanguage
        );
        latestTranslationRequestRef.current = requestIdentity;
        // One session for this page-VIEW: the current page + its next-page prefetch bill into ONE line.
        const viewSession = `Translation#${(typeof crypto !== 'undefined' && (crypto as any).randomUUID) ? (crypto as any).randomUUID() : String(currentPage)}`;
        const translations = await loadOrGeneratePageTranslation(currentPage, pageText, requestSentenceMap, settings.targetLanguage, viewSession);
        if (!translations) {
          setIsTranslating(false);
          return;
        }

        if (ignore || latestTranslationRequestRef.current !== requestIdentity) return;

        setTranslationState(() => {
          const byIndex: Record<number, string> = {};
          requestSentenceMap.forEach((mapping, index) => {
            byIndex[mapping.globalIndex] = translations[index] || '';
          });
          return { identity: requestIdentity, byIndex };
        });

        // Prefetch ONLY the next page so turning the page is instant — billed into THIS view's line
        // (same session), so it's one record, not a separate charge. Runs after the current page renders.
        const nextIdx = currentPage + 1;
        if (!ignore && nextIdx < pages.length && pages[nextIdx]?.text) {
          try {
            const { flatSentenceMap: nextMap } = buildPageSentenceData(pages[nextIdx].text);
            if (nextMap.length) await loadOrGeneratePageTranslation(nextIdx, pages[nextIdx].text, nextMap, settings.targetLanguage, viewSession);
          } catch (e) { console.warn('Next-page prefetch translation failed:', e); }
        }
      } catch(e) {
        console.error("Translation error", e);
        if (!ignore) {
          if (isInsufficientCreditsError(e)) outOfCredits();
          else { logError('translation', 'chapter_translate', e); setTranslationError(e instanceof Error && e.message ? scrubVendor(e.message) : 'Translation failed. Please try again.'); }
        }
      } finally {
        if (!ignore) setIsTranslating(false);
      }
    };

    loadTranslation();
    return () => { ignore = true; };
  }, [
    bookId,
    chapter.id,
    chapter.title,
    currentPage,
    fileContext.content.length,
    fileContext.sourceHash,
    flatSentenceMap,
    pages,
    settings.targetLanguage,
  ]);

  // Next-page prefetch now runs inside the current-page translation effect above (billed into the same
  // credit line), so a separate +3 prefetch effect is no longer needed.

  // Keep the per-page translation files in sync with the CURRENT pagination whenever it changes (bigger
  // font / more line spacing repacks words per page). The reader's live translation only touches the
  // current page + a forward prefetch, so pages BEHIND the cursor would otherwise keep their old, larger
  // slice — producing stale files whose content overlaps the neighbouring page. Here we:
  //   - re-write the file of every page whose sentences are ALL already translated, rebuilt from the
  //     current page text. This ONLY re-emits from the in-memory map — it never calls the model, so it
  //     costs no credits and never touches pages the user hasn't translated yet.
  //   - delete files for pages that no longer exist (page count shrank), so no orphans linger.
  useEffect(() => {
    if (settings.targetLanguage === 'Original') return;
    const newCount = pages.length;
    if (newCount === 0) return;
    const prev = paginatedPageCountRef.current;
    paginatedPageCountRef.current = newCount;

    const mapKey = translationSentenceMapKey();
    const map = translationMemoryCache.get(mapKey);
    const norm = (s: string) => normalizeSentenceForCache(s);
    const pagesSnapshot = pages;
    let cancelled = false;

    const run = (translationJobMap.get(mapKey) || Promise.resolve()).then(async () => {
      if (prev > newCount) {
        for (let i = newCount; i < prev; i++) deleteFile(translationPageFileKey(i)).catch(() => {});
      }
      if (!map) return;
      for (let i = 0; i < pagesSnapshot.length; i++) {
        if (cancelled) return;
        const text = pagesSnapshot[i]?.text;
        if (!text) continue;
        const { flatSentenceMap: sm } = buildPageSentenceData(text);
        const sents = sm.map(m => m.text);
        if (sents.length === 0) continue;
        // Only rewrite pages that are FULLY translated already — never translate here (no eager credits).
        if (!sents.every(s => { const n = norm(s); return !n || map.get(n); })) continue;
        const translations = sents.map(s => map.get(norm(s)) || '');
        if (!translations.some(Boolean)) continue;
        const key = translationPageFileKey(i);
        const payload = JSON.stringify({ sourceSentences: sents, translations });
        const existing = await getFile(key).catch(() => null);
        const existingText = existing ? await existing.blob.text() : null;
        if (payload !== existingText) {
          await saveFile(key, new Blob([payload], { type: 'application/json' }), {
            filename: `translation-${chapterFileLabel(chapter, allChapters)}-pg${i + 1}-${titleCase(settings.targetLanguage, 20)}.json`,
            mimeType: 'application/json',
            timestamp: Date.now(),
            bookId,
            bookTitle,
            chapterId: chapter.id,
            componentSource: 'audiobook',
            fileType: 'translation',
          }).catch(e => console.warn('Translation re-sync save failed:', e));
        }
      }
    });
    translationJobMap.set(mapKey, run.catch(() => {}));
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pages, settings.targetLanguage]);

  const initAudioVisualizer = () => {
    if (!audioRef.current || audioContextRef.current) return;
    // iOS Safari: createMediaElementSource captures the <audio> element → pause() stops being reliable
    // and 2x playback skips/drops words. Skip the analyser on iOS (visualizer idle; audio plays/pauses
    // and changes speed natively & correctly). Same workaround as PodcastPlayer.
    if (isIOS()) return;
    try {
      const AudioContext = window.AudioContext || (window as any).webkitAudioContext;
      const ctx = new AudioContext();
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 512;
      const source = ctx.createMediaElementSource(audioRef.current);
      source.connect(analyser);
      analyser.connect(ctx.destination);
      audioContextRef.current = ctx;
      analyserRef.current = analyser;

      const particles: QuantumParticle[] = [];
      const particleCount = 200;
      for (let i = 0; i < particleCount; i++) {
        const typeRand = Math.random();
        particles.push({
          x: Math.random() * 1800,
          y: Math.random() * 250,
          vx: (Math.random() - 0.5) * 2,
          vy: (Math.random() - 0.5) * 2,
          size: Math.random() * 2 + 0.5,
          targetSize: 1,
          hue: 180 + Math.random() * 40,
          alpha: Math.random() * 0.4 + 0.1,
          intensity: 0,
          angle: Math.random() * Math.PI * 2,
          type: typeRand > 0.9 ? 'data' : typeRand > 0.7 ? 'shimmer' : 'pixel',
          life: Math.random()
        });
      }
      particlesRef.current = particles;
    } catch (e) { console.warn("Visualizer failed", e); }
  };

  useEffect(() => {
    if (audioRef.current) {
        audioRef.current.playbackRate = playbackRate;
    }
  }, [playbackRate, audioSrc]);
  // Persist the chosen speed per-module → survives content changes AND remounts (module switch / revisit).
  useEffect(() => { writeStoredValue('audiobook_playback_rate', String(playbackRate)); }, [playbackRate]);

  // Synchronize state with audio element clock
  const handleTimeUpdate = () => {
    // INVARIANT: with no attached track, element events are stale (the old page's
    // <audio> fires a final timeupdate right after a page flip resets state) —
    // processing them let the fallback-timings synthesiser rebuild PAGE-2 timings
    // against PAGE-1 audio. Ignore everything until a track is attached again.
    if (!attachedAudioKeyRef.current) return;
    if (audioRef.current) {
      const audio = audioRef.current;
      const t = audio.currentTime;
      setCurrentTime(t);
      const d = audio.duration || 0;
      setDuration(d);
      setPlaybackProgress(d > 0 ? (t / d) * 100 : 0);
      // Remember where we are so returning to this audio resumes here.
      if (loadedAudioKeyRef.current && t > 0.1) audioPlaybackPositions.set(loadedAudioKeyRef.current, t);

      // If the loaded audio has NO timings — a cached/pulled file whose timings didn't travel with it,
      // an older file predating timings persistence, or one whose layout-dependent key differs from
      // where the sidecar lives — synthesise them locally: the audio speaks flatSentenceMap in order, so
      // distribute its total duration across those sentences in proportion to text length. That's the
      // SAME proportional model generation uses (see buildAudioFromResults), so the reading-sentence
      // highlight follows playback on any device with NO dependency on a synced timings sidecar. Built
      // once per audio (ref-guarded); real generation-time timings still win whenever they're present.
      let liveTimings = timings;
      if (timings.length === 0 && d > 0 && flatSentenceMap.length > 0 && attachedAudioKeyRef.current === loadedAudioKeyRef.current && fallbackTimingsKeyRef.current !== loadedAudioKeyRef.current) {
        fallbackTimingsKeyRef.current = loadedAudioKeyRef.current;
        liveTimings = buildFallbackTimings(flatSentenceMap.map(m => m.text), d);
        setTimings(liveTimings);
        if (loadedAudioKeyRef.current) timingsCache.set(loadedAudioKeyRef.current, liveTimings);
      }
      const activeIdx = liveTimings.findIndex(chunk => !chunk.isWhitespace && t >= chunk.start && t < chunk.end);
      if (activeIdx !== -1 && activeIdx !== activeSentenceIndex) {
          setActiveSentenceIndex(activeIdx);
      }
    }
  };

  // Dedicated visualizer loop
  useEffect(() => {
    if (!isPlaying) return;
    const onIOS = isIOS();

    const draw = () => {
        if (canvasRef.current && (analyserRef.current || onIOS) && !isModuleMinimized) {
            const canvas = canvasRef.current;
            const ctx = canvas.getContext('2d');
            if (ctx) {
                const bufferLength = analyserRef.current ? analyserRef.current.frequencyBinCount : 256;
                const dataArray = new Uint8Array(bufferLength);
                if (analyserRef.current) {
                    analyserRef.current.getByteFrequencyData(dataArray);
                } else {
                    // iOS: no Web Audio analyser → synthesize a playback-driven spectrum so the bars move.
                    const t = audioRef.current?.currentTime || 0;
                    for (let i = 0; i < bufferLength; i++) {
                        const wave = Math.sin(t * 4 + i * 0.25) * 0.5 + 0.5;
                        const flicker = Math.sin(t * 13 + i * 1.3) * 0.3 + 0.3;
                        const rolloff = 1 - (i / bufferLength) * 0.6;
                        dataArray[i] = Math.min(255, Math.floor((wave * 0.6 + flicker * 0.4) * 210 * rolloff));
                    }
                }

                let bass = 0; 
                let mid = 0;
                let high = 0;
                const split1 = Math.floor(bufferLength * 0.1);
                const split2 = Math.floor(bufferLength * 0.4);

                for (let i = 0; i < split1; i++) bass += dataArray[i];
                for (let i = split1; i < split2; i++) mid += dataArray[i];
                for (let i = split2; i < bufferLength; i++) high += dataArray[i];

                bass = (bass / split1) / 255;
                mid = (mid / (split2 - split1)) / 255;
                high = (high / (bufferLength - split2)) / 255;

                ctx.fillStyle = canvasFadeFor(ctx, 0.2);
                ctx.fillRect(0, 0, canvas.width, canvas.height);
                const centerX = canvas.width / 2;
                const centerY = canvas.height / 2;

                ctx.save();
                ctx.globalCompositeOperation = isLightTheme() ? 'source-over' : 'lighter';
                for (let w = 0; w < 3; w++) {
                    ctx.beginPath();
                    ctx.lineWidth = 1.5 + (w * 0.5);
                    ctx.strokeStyle = `hsla(${vizHue(w * 20)}, ${vizSat()}%, ${vizL(70)}%, ${0.2 + mid * 0.5})`;
                    const amplitude = (60 + w * 20) * (bass + mid * 0.5);
                    const freq = 0.005 + (w * 0.002);
                    const offset = Date.now() * 0.002 + (w * Math.PI);
                    ctx.moveTo(0, centerY);
                    for (let x = 0; x < canvas.width; x += 10) {
                        const y = centerY + Math.sin(x * freq + offset) * amplitude * Math.sin(x / canvas.width * Math.PI);
                        ctx.lineTo(x, y);
                    }
                    ctx.stroke();
                }
                ctx.restore();

                const barWidth = (canvas.width / bufferLength) * 2.5;
                let barX = 0;
                ctx.save();
                ctx.globalCompositeOperation = isLightTheme() ? 'source-over' : 'screen';
                for (let i = 0; i < bufferLength / 2; i++) {
                    const barHeight = (dataArray[i] / 255) * 120;
                    const hue = 180 + (i / bufferLength) * 100;
                    const drawBar = (x: number) => {
                        const grad = ctx.createLinearGradient(x, centerY - barHeight/2, x, centerY + barHeight/2);
                        grad.addColorStop(0, `hsla(${vizHue(hue - 180)}, ${vizSat()}%, 50%, 0)`);
                        grad.addColorStop(0.5, `hsla(${vizHue(hue - 180)}, ${vizSat()}%, ${vizL(70)}%, ${0.6 * mid})`);
                        grad.addColorStop(1, `hsla(${vizHue(hue - 180)}, ${vizSat()}%, 50%, 0)`);
                        ctx.fillStyle = grad;
                        ctx.fillRect(x, centerY - barHeight/2, barWidth - 1, barHeight);
                    };
                    drawBar(centerX + barX);
                    drawBar(centerX - barX - barWidth);
                    barX += barWidth;
                }
                ctx.restore();
                
                particlesRef.current.forEach((p) => {
                    p.life -= 0.002;
                    if (p.life <= 0) { p.life = 1; p.x = Math.random() * canvas.width; p.y = Math.random() * canvas.height; }
                    const driftForce = (mid * 1.5) + 0.2;
                    p.vx += (Math.random() - 0.5) * driftForce; p.vy += (Math.random() - 0.5) * driftForce;
                    p.vx *= 0.98; p.vy *= 0.98; p.x += p.vx; p.y += p.vy;
                    const alpha = p.life * (0.1 + high * 0.8);
                    ctx.fillStyle = `hsla(${vizHue(p.hue - 180)}, ${vizSat()}%, ${vizL(80)}%, ${alpha})`;
                    if (p.type === 'data') { ctx.font = '6px monospace'; ctx.fillText(Math.random() > 0.5 ? '1' : '0', p.x, p.y); }
                    else { ctx.beginPath(); ctx.arc(p.x, p.y, p.size, 0, Math.PI * 2); ctx.fill(); }
                });
            }
        }
        animationRef.current = requestAnimationFrame(draw);
    };
    animationRef.current = requestAnimationFrame(draw);
    return () => { if (animationRef.current) cancelAnimationFrame(animationRef.current); };
  }, [isPlaying, isModuleMinimized]);

  useEffect(() => {
    const targetIndex = navigationSentenceIndex !== -1 ? navigationSentenceIndex : (autoScroll ? activeSentenceIndex : -1);
    if (targetIndex !== -1 && flatSentenceMap.some(mapping => mapping.globalIndex === targetIndex)) {
        const sentenceEl = document.getElementById(`original-sent-${targetIndex}`);
        const container = readerScrollRef.current;
        if (sentenceEl && container) {
            const elTop = sentenceEl.offsetTop;
            const elHeight = sentenceEl.offsetHeight;
            const containerHeight = container.clientHeight;
            const target = elTop - containerHeight / 2 + elHeight / 2;
            container.scrollTo({ top: target, behavior: 'smooth' });
        }
    }
  }, [activeSentenceIndex, navigationSentenceIndex, autoScroll, flatSentenceMap]);

  const audioGenKeyRef = useRef('');

  // The cache key of the audio currently loaded, kept in a ref so timeupdate/seek can
  // read it without recomputing the (hashed) key on every tick.
  const loadedAudioKeyRef = useRef('');
  useEffect(() => {
    loadedAudioKeyRef.current = currentPageText
      ? audioCacheKeyFor(currentPage, currentPageText, selectedVoice, audioLanguage)
      : '';
  }, [currentPage, currentPageText, selectedVoice, audioLanguage]);

  // Report the current page as a pagination-independent reading position, so leaving the module and
  // returning restores this page (not page 1). Page 0 reports 'first'; later pages report a text anchor
  // (their opening words) that re-locates in whatever pagination the reader has on return.
  useEffect(() => {
    if (!onReadingPositionChange || pages.length === 0) return;
    const text = pages[currentPage]?.text;
    if (!text) return;
    if (currentPage === 0) { onReadingPositionChange('first'); return; }
    const anchor = wordsOnly(text).split(' ').slice(0, 8).join(' ');
    onReadingPositionChange(anchor.length >= 8 ? { type: 'text', anchor } : 'first');
  }, [currentPage, pages, onReadingPositionChange]);

  // On mount, re-attach to any in-flight generation for this page/voice/language
  useEffect(() => {
    if (!currentPageText) return;
    const key = audioCacheKeyFor(currentPage, currentPageText, selectedVoice, audioLanguage);
    audioGenKeyRef.current = key;
    const inflight = inflightAudioMap.get(key);
    if (inflight && !audioSrc) {
      setIsGenerating(true);
      setHasInitiated(true);
      setGenerationProgress("RESUMING...");
      inflight.promise.then(result => {
        if (audioGenKeyRef.current !== key) return; // stale
        if (result) {
          const url = URL.createObjectURL(result.blob);
          setTimings(result.timings);
          setAudioSrc(url);
          attachedAudioKeyRef.current = key;
        }
      }).catch((e) => {
        if (isInsufficientCreditsError(e)) outOfCredits();
        else setAudioError("Failed to generate audio, try again later.");
        setGenerationProgress("");
      }).finally(() => {
        if (audioGenKeyRef.current === key) setIsGenerating(false);
      });
    }
  }, [currentPage, selectedVoice, audioLanguage, bookId, chapter.id, currentPageText, sourceFingerprint, audioSrc]);

  const handleInitiateToggle = async () => {
    if (isGenerating) {
        abortGenerationRef.current = true;
        const key = audioGenKeyRef.current;
        const inflight = inflightAudioMap.get(key);
        if (inflight) inflight.abort();
        inflightAudioMap.delete(key);
        setIsGenerating(false);
        setHasInitiated(true);
        setReadPartial(true); // finished batches are cached → RESUME reuses them (no re-charge)
        logGenerationPartial('tts'); // stopped part-way → tag the delivered audio "(Partial)"
        return;
    }
    setReadPartial(false);
    generatePageAudio();
  };

  const generatePageAudio = async () => {
    if (isGenerating || !flatSentenceMap.length || !currentPageText) return;
    const genKey = audioCacheKeyFor(currentPage, currentPageText, selectedVoice, audioLanguage);
    audioGenKeyRef.current = genKey;
    // Any audio previously cached for THIS page + voice + language but a DIFFERENT page text (i.e. a
    // pre-reflow version of the page) shares the same filename and is now stale. Match it by key so we can
    // drop it once the fresh audio is saved — regenerating UPDATES the file instead of leaving a duplicate.
    const staleAudioMatch = (k: string) =>
      k.startsWith(`${bookId}:${chapter.id}:audio:${AUDIO_CACHE_VERSION}:${sourceFingerprint}:page${currentPage}:`)
      && k.endsWith(`:${selectedVoice}:${audioLanguage}`)
      && k !== genKey;

    // If already in-flight (e.g. double-click), just attach
    if (inflightAudioMap.has(genKey)) return;

    // Read-aloud synthesizes the WHOLE page in several TTS batches, so gate on the page's estimated
    // total cost (from its characters), not one flat batch. Conservative 1.3x headroom covers the
    // per-char cost difference of translated (esp. CJK) output vs the source text.
    const spokenText = flatSentenceMap.map(m => m.text).join('');
    const estCjk = (spokenText.match(/[㐀-鿿豈-﫿぀-ヿ가-힯]/g) || []).length;
    const estTts = Math.ceil(creditsForAction('tts', 'gemini-3.1-flash-tts', { chars: spokenText.length, cjkChars: estCjk }) * 1.3);
    const gate = await ensureCredits('tts', estTts);
    if (!gate.ok) { setCreditTier(gate.tier); return; }
    setCreditTier(null);
    setAudioError(null);

    abortGenerationRef.current = false;
    // Cancels in-flight TTS requests on STOP so a stopped batch isn't billed (see inflight.abort below).
    const abortController = new AbortController();
    setIsGenerating(true);
    setHasInitiated(true);
    setGenerationProgress("INIT_VOICE_CORE...");

    const BYTES_PER_SEC = 48000;

    const buildAudioFromResults = (results: (string | null)[], sentences: string[]) => {
      const audioBuffers: Uint8Array[] = [];
      const newTimings: ChunkTiming[] = [];
      let currentByteOffset = 0;

      for (let i = 0; i < results.length; i++) {
        const b64 = results[i];
        const startIndex = i * TTS_BATCH_SIZE;
        const endIndex = Math.min(startIndex + TTS_BATCH_SIZE, sentences.length);
        const batchSentencesSubset = sentences.slice(startIndex, endIndex);
        const sentenceCount = batchSentencesSubset.length;

        if (!b64) {
          for (let k = 0; k < sentenceCount; k++) {
            newTimings.push({ text: sentences[startIndex + k], start: currentByteOffset / BYTES_PER_SEC, end: currentByteOffset / BYTES_PER_SEC, isWhitespace: true });
          }
          continue;
        }

        const binaryString = atob(b64);
        const bytes = new Uint8Array(binaryString.length);
        for (let k = 0; k < binaryString.length; k++) bytes[k] = binaryString.charCodeAt(k);
        audioBuffers.push(bytes);

        const durationSec = bytes.length / BYTES_PER_SEC;
        const totalCharsInBatch = batchSentencesSubset.reduce((acc, s) => acc + s.length, 0);
        let batchOffset = 0;
        for (let k = 0; k < sentenceCount; k++) {
          const sText = batchSentencesSubset[k];
          const sDuration = (sText.length / (totalCharsInBatch || 1)) * durationSec;
          const startSec = (currentByteOffset / BYTES_PER_SEC) + batchOffset;
          newTimings.push({ text: sText, start: startSec, end: startSec + sDuration, isWhitespace: false });
          batchOffset += sDuration;
        }
        currentByteOffset += bytes.length;
      }

      const mergedBuffer = new Uint8Array(currentByteOffset);
      let offset = 0;
      for (const buf of audioBuffers) { mergedBuffer.set(buf, offset); offset += buf.length; }
      return { mergedBuffer, newTimings, totalBytes: currentByteOffset };
    };

    // Capture values needed by the generation closure (survives unmount)
    const capturedSentenceMap = [...flatSentenceMap];
    const capturedAudioLanguage = audioLanguage;
    const capturedVoice = selectedVoice;
    const capturedBookId = bookId;
    const capturedBookTitle = bookTitle;
    const capturedChapterId = chapter.id;
    const capturedPage = currentPage;
    const capturedChapterLabel = chapterFileLabel(chapter, allChapters);

    // The core generation runs as a standalone promise stored at module level
    const genPromise = (async (): Promise<{ blob: Blob; timings: ChunkTiming[] } | null> => {
      try {
        let sentencesToSpeak: string[] = [];
        if (capturedAudioLanguage === 'Original') {
          sentencesToSpeak = capturedSentenceMap.map(m => m.text);
        } else {
          setGenerationProgress("AUDIO_TRANS...");
          // Route through the SAME per-language translation cache the split-view path uses (translate
          // only genuinely-missing sentences, serialized on the shared job map). When the voice language
          // matches the reader language, any page already viewed in split view costs ZERO here — no more
          // re-translating what was already paid for. It also feeds that language's memory + .txt.
          const translated = await loadOrGeneratePageTranslation(capturedPage, '', capturedSentenceMap, capturedAudioLanguage);
          sentencesToSpeak = (translated && translated.length === capturedSentenceMap.length)
            ? translated.map((t, i) => t || capturedSentenceMap[i].text) // fall back to original if a sentence didn't translate (no silent gaps)
            : capturedSentenceMap.map(m => m.text);
        }

        const batchedSentences: string[] = [];
        for (let i = 0; i < sentencesToSpeak.length; i += TTS_BATCH_SIZE) {
          batchedSentences.push(sentencesToSpeak.slice(i, i + TTS_BATCH_SIZE).join(' '));
        }

        // This execution's TTS batches group into ONE "Audio generation" credit line (a re-run gets its
        // own new line). Translation above already ran under its own 'Translation' session.
        beginUsageSession('Audio generation');

        const audioResults: (string | null)[] = new Array(batchedSentences.length).fill(null);
        let lastStreamedPrefix = 0;
        // Longest run of finished batches starting at 0. We only ever stream/save this CONTIGUOUS
        // prefix, so a partial always begins at the first sentence (never a stray later batch) even
        // though batches finish out of order under concurrency.
        const contiguousPrefixLen = () => { let k = 0; while (k < audioResults.length && audioResults[k] != null) k++; return k; };
        const buildPrefix = () => {
          const k = contiguousPrefixLen();
          const truncated = audioResults.map((r, i) => (i < k ? r : null));
          return { k, ...buildAudioFromResults(truncated, sentencesToSpeak) };
        };
        const streamContiguousPrefix = () => {
          const p = buildPrefix();
          if (p.k <= lastStreamedPrefix || p.totalBytes <= 0) return;
          lastStreamedPrefix = p.k;
          const url = URL.createObjectURL(pcmToWav(p.mergedBuffer.buffer, 24000));
            setTimings(p.newTimings);
          setAudioSrc(url);
        };

        await processQueue<string, string | null>(
          batchedSentences,
          CONCURRENCY_LIMIT,
          async (batchText, idx) => {
            if (abortGenerationRef.current) return null;
            // Reuse a previously-synthesized batch (same voice + exact text) — no charge, no API call.
            try {
              const cachedBatch = await getFile(batchAudioKey(capturedVoice, batchText));
              if (cachedBatch) { const b64 = await cachedBatch.blob.text(); audioResults[idx] = b64; streamContiguousPrefix(); return b64; }
            } catch { /* not cached → synthesize */ }
            if (abortGenerationRef.current) return null;
            setGenerationProgress(`PACKET_${idx + 1}_OF_${batchedSentences.length}`);
            let result: string | null = null;
            try {
              result = await generateSpeech(batchText, capturedVoice, abortController.signal);
            } catch (e: any) {
              if (abortGenerationRef.current || e?.name === 'AbortError') return null; // stopped → not billed
              throw e;
            }
            audioResults[idx] = result;
            if (result) {
              // Persist this batch so a re-run / resume reuses it with no re-charge (translation-style).
              saveFile(batchAudioKey(capturedVoice, batchText), new Blob([result], { type: 'text/plain' }), {
                filename: `Voice-batch-${capturedChapterLabel}-${capturedVoice.toUpperCase()}.txt`,
                mimeType: 'text/plain', timestamp: Date.now(),
                bookId: capturedBookId, bookTitle: capturedBookTitle, chapterId: capturedChapterId,
                componentSource: 'audiobook', fileType: 'audio-batch',
              }).catch(() => {});
              streamContiguousPrefix();
            }
            return result;
          },
          () => abortGenerationRef.current
        );

        if (abortGenerationRef.current) {
          // Stopped part-way: save the delivered contiguous prefix under the page key so returning to
          // the page replays it (instead of losing it). The per-batch cache above already lets a re-run
          // reuse the finished batches without re-charging.
          const p = buildPrefix();
          if (p.k > 0 && p.totalBytes > 0) {
            const pblob = pcmToWav(p.mergedBuffer.buffer, 24000);
            saveFile(genKey, pblob, {
              filename: `Voice-${capturedAudioLanguage}-${capturedChapterLabel}-pg${capturedPage + 1}-${capturedVoice.toUpperCase()}.wav`,
              mimeType: 'audio/wav', timestamp: Date.now(),
              bookId: capturedBookId, bookTitle: capturedBookTitle, chapterId: capturedChapterId,
              componentSource: 'audiobook', fileType: 'audio',
            }).catch(e => console.warn('Partial audio cache save failed:', e));
            deleteMatchingKeys(staleAudioMatch).catch(() => {});
            timingsCache.set(genKey, p.newTimings);
            writeStoredTimings(genKey, p.newTimings);
            return { blob: pblob, timings: p.newTimings };
          }
          return null;
        }

        // Build final complete audio
        const final = buildAudioFromResults(audioResults, sentencesToSpeak);
        const blob = pcmToWav(final.mergedBuffer.buffer, 24000);

        // Cache the complete result (runs even if component is unmounted)
        saveFile(genKey, blob, {
          filename: `Voice-${capturedAudioLanguage}-${capturedChapterLabel}-pg${capturedPage + 1}-${capturedVoice.toUpperCase()}.wav`,
          mimeType: 'audio/wav',
          timestamp: Date.now(),
          bookId: capturedBookId,
          bookTitle: capturedBookTitle,
          chapterId: capturedChapterId,
          componentSource: 'audiobook',
          fileType: 'audio',
        }).catch(e => console.warn('Cache save failed:', e));

        // Drop the now-superseded pre-reflow audio for this page + voice (same filename, old page text).
        deleteMatchingKeys(staleAudioMatch).catch(() => {});

        // Persist timings at module level so they survive remount
        timingsCache.set(genKey, final.newTimings);
        writeStoredTimings(genKey, final.newTimings);

        trackGeneration({ bookId: capturedBookId, chapterIndex: capturedChapterId, module: 'voice', provider: 'gemini', model: 'tts', inputChars: sentencesToSpeak.join('').length, outputDurationMs: Math.round((final.totalBytes / BYTES_PER_SEC) * 1000) });
        return { blob, timings: final.newTimings };
      } catch (e: any) {
        console.error('TTS generation failed:', e);
        trackGeneration({ bookId: capturedBookId, chapterIndex: capturedChapterId, module: 'voice', status: 'failed', errorMessage: e.message });
        if (isInsufficientCreditsError(e)) { outOfCredits(); setGenerationProgress(""); return null; }
        setAudioError("Failed to generate audio, try again later.");
        setGenerationProgress("");
        return null;
      } finally {
        endUsageSession();
        inflightAudioMap.delete(genKey);
      }
    })();

    inflightAudioMap.set(genKey, { promise: genPromise, abort: () => { abortGenerationRef.current = true; abortController.abort(); } });

    try {
      const result = await genPromise;
      if (audioGenKeyRef.current === genKey && result) {
        const url = URL.createObjectURL(result.blob);
        setTimings(result.timings);
        setAudioSrc(url);
        attachedAudioKeyRef.current = genKey;
      }
    } catch (e: any) {
      if (isInsufficientCreditsError(e)) { outOfCredits(); setGenerationProgress(""); }
      else { setAudioError("Failed to generate audio, try again later."); setGenerationProgress(""); }
    } finally {
      if (audioGenKeyRef.current === genKey) setIsGenerating(false);
    }
  };

  const togglePlay = async () => {
    if (!audioSrc || !audioRef.current) return;
    try {
      if (isPlaying) {
        audioRef.current.pause();
        setIsPlaying(false);
      } else {
        if (!audioContextRef.current) initAudioVisualizer();
        if (audioContextRef.current?.state === 'suspended') audioContextRef.current.resume();
        const playPromise = audioRef.current.play();
        if (playPromise !== undefined) {
          await playPromise.catch(e => { if (e.name !== 'AbortError') throw e; });
          setIsPlaying(true);
        }
      }
    } catch (err) {
      // A rejected play() was previously swallowed as a warning, so a real mobile playback
      // failure (a revoked/stale blob, an unsupported source, an iOS Web-Audio route error)
      // looked like "the button does nothing". Surface it so the user sees why and can Retry.
      const e = err as { name?: string; message?: string };
      console.error("Playback failed:", e?.name, e?.message, err);
      setIsPlaying(false);
      setAudioError(`Playback failed (${e?.name || 'error'}). Tap Retry to regenerate this page's audio.`);
    }
  };

  const handleSeek = (e: React.ChangeEvent<HTMLInputElement>) => {
    const val = parseFloat(e.target.value);
    if (audioRef.current && duration) {
       audioRef.current.currentTime = (val / 100) * duration;
    }
  };

  const currentReaderPage = pages[currentPage];
  const isNotesChapter = isNotesChapterTitle(chapter.title) || isNotesChapterTitle(chapter.sourceHeading || '') || ['endnotes', 'footnotes', 'notes'].includes(chapter.semanticType || '');
  const isPraiseChapter = isPraiseChapterTitle(chapter.title) || isPraiseChapterTitle(chapter.sourceHeading || '');
  const isPdfReaderSource = fileContext.sourceKind === 'pdf';
  const isStructuredReaderSource = fileContext.sourceKind === 'pdf' || fileContext.sourceKind === 'epub';
  const currentPageParagraphTexts = (currentReaderPage?.text || '')
    .split(/\n{2,}/u)
    .map(normalizeDisplayText)
    .filter(Boolean);
  const praiseAttributionCount = currentPageParagraphTexts.filter(text => looksLikeAttributionLine(text) || hasEmbeddedAttribution(text)).length;
  const chapterHasPraiseHeading = isPraiseChapter || pages.slice(0, 3).some(page => containsPraiseHeading(page.text));
  const isPraisePage = isStructuredReaderSource && (
    isPraiseChapter ||
    containsPraiseHeading(currentReaderPage?.text || '') ||
    praiseAttributionCount >= 2 ||
    (chapterHasPraiseHeading && praiseAttributionCount >= 1)
  );
  // A Table of Contents (and List of Figures/Tables) is the SAME structured entry-per-line list as a
  // back-of-book index — it must render with the index's sub-entry INDENTATION (NBSP depth) and, crucially,
  // its page-number links must render as PLAIN links, NOT footnote/reference markers. Without this the TOC
  // chapter fell to the prose render path: indentation dropped, and each "[76](#pdfref)" page number was
  // parsed as a reference marker and broken onto its own line. (Mirrors the extraction-side gate.)
  const isIndexChapter = isIndexChapterTitle(chapter.title) || isIndexChapterTitle(chapter.sourceHeading || '')
    || isContentsChapterTitle(chapter.title) || isContentsChapterTitle(chapter.sourceHeading || '')
    || chapter.semanticType === 'index' || chapter.semanticType === 'toc';
  // Contents-ONLY (not a back-of-book index): a Table of Contents is where numbered chapter LINKS live, so
  // only here do we apply the hanging-NUMBER gutter (a real index entry can open with a year like "1984, 42"
  // and must not be guttered).
  const isContentsChapter = isContentsChapterTitle(chapter.title) || isContentsChapterTitle(chapter.sourceHeading || '');
  const activeNoteTarget =
    typeof pendingNavigationTarget === 'object' && pendingNavigationTarget?.type === 'note'
      ? pendingNavigationTarget
      : typeof initialPageTarget === 'object' && initialPageTarget.type === 'note'
        ? initialPageTarget
        : null;
  const isStructuredPage =
    currentReaderPage?.mode === 'principle-topic' &&
    currentReaderPage.blocks.some(block => block.type === 'principle-topic');
  const currentChapterIndex = allChapters.findIndex(c => c.id === chapter.id);
  const canGoPrevious = currentPage > 0 || currentChapterIndex > 0;
  const canGoNext =
    currentPage < pages.length - 1 ||
    (onChapterChange && currentChapterIndex >= 0 && currentChapterIndex < allChapters.length - 1);

  const currentTranslationIdentity = translationIdentityFor(
    currentPage,
    currentPageText,
    flatSentenceMap,
    settings.targetLanguage
  );
  const translationByIndex = new Map<number, string>();
  if (translationState.identity === currentTranslationIdentity) {
    Object.entries(translationState.byIndex).forEach(([index, translated]) => {
      if (translated) translationByIndex.set(Number(index), translated);
    });
  }

  const seekToSentence = async (globalIdx: number) => {
    if (globalIdx < 0 || !audioRef.current || !timings[globalIdx]) return;
    audioRef.current.currentTime = timings[globalIdx].start;
    if (!isPlaying) {
      if (!audioContextRef.current) initAudioVisualizer();
      if (audioContextRef.current?.state === 'suspended') audioContextRef.current.resume();
      try {
        await audioRef.current.play();
        setIsPlaying(true);
      } catch (e) {
        // Browser autoplay policies can reject play() until the next user gesture.
      }
    }
  };

  const hasActiveTextSelection = (): boolean => {
    if (typeof window === 'undefined') return false;
    return Boolean(window.getSelection()?.toString().trim());
  };

  const handleSentencePointerDown = (event: React.PointerEvent<HTMLElement>) => {
    sentencePointerRef.current = {
      x: event.clientX,
      y: event.clientY,
      time: Date.now(),
    };
  };

  const shouldIgnoreSentenceClick = (event: React.MouseEvent<HTMLElement>): boolean => {
    if (event.detail > 1 || hasActiveTextSelection()) return true;
    // A click on a footnote/reference marker must navigate to the note, not be
    // treated as a click on the surrounding sentence (which would seek + play it).
    if ((event.target as HTMLElement)?.closest?.('[data-footnote-marker],[data-reference-marker]')) return true;

    const start = sentencePointerRef.current;
    if (!start) return false;

    const moved = Math.hypot(event.clientX - start.x, event.clientY - start.y);
    const elapsed = Date.now() - start.time;
    sentencePointerRef.current = null;

    return moved > 6 || elapsed > 900;
  };

  const handleSentenceClick = (globalIdx: number, event: React.MouseEvent<HTMLElement>) => {
    if (shouldIgnoreSentenceClick(event)) return;
    setNavigationSentenceIndex(-1);
    setPendingNavigationTarget(null);
    seekToSentence(globalIdx);
  };

  const findNotesChapter = (): Chapter | null => {
    const currentIndex = allChapters.findIndex(candidate => candidate.id === chapter.id);
    const notes = allChapters
      .map((candidate, index) => ({ candidate, index }))
      .filter(entry => isNotesChapterTitle(entry.candidate.title) || isNotesChapterTitle(entry.candidate.sourceHeading || ''));
    if (notes.length === 0) return null;
    return (
      notes.find(entry => currentIndex === -1 || entry.index > currentIndex)?.candidate ||
      notes[notes.length - 1]?.candidate ||
      null
    );
  };

  // Additive fallback for EPUB endnotes. An EPUB "notes file" is detected STRUCTURALLY (≥3 forward note
  // links point into it — see processEpub), NOT by title, so its outline title may not read as
  // "Notes"/"Endnotes". When it doesn't, findNotesChapter() (title-based) returns null and a keyed
  // endnote click would silently no-op. Locate the chapter whose SOURCE text actually holds this note's
  // BODY — a line that STARTS with the keyed marker, e.g. "[5](#en5) …", the exact anchor A emits for
  // both the reference and the body; only the body starts a line, so that tells the body apart from a
  // mid-sentence reference to the same note. Keyed-only: a keyless PDF marker has no cross-chapter anchor
  // to match and keeps its existing geometry/section resolution. Prefer a chapter at/after the current
  // one (endnotes sit at the back) but accept any, so a mid-book note block still resolves.
  const findChapterContainingKeyedNote = (
    target: Extract<ReaderPageTarget, { type: 'note' }>
  ): Chapter | null => {
    if (!target.noteKey) return null;
    const content = fileContext.content || '';
    const currentIndex = allChapters.findIndex(candidate => candidate.id === chapter.id);
    const containsBody = (candidate: Chapter): boolean => {
      if (candidate.id === chapter.id || candidate.sourceStart == null || candidate.sourceEnd == null) return false;
      return content
        .slice(candidate.sourceStart, candidate.sourceEnd)
        .split(/\n+/)
        .some(line => sentenceStartsWithNoteMarker(line, target.marker, target.noteKey));
    };
    return (
      allChapters.find((candidate, index) => (currentIndex === -1 || index >= currentIndex) && containsBody(candidate)) ||
      allChapters.find(candidate => containsBody(candidate)) ||
      null
    );
  };

  const handleFootnoteNavigation = (
    marker: string,
    globalIndex: number,
    event: React.MouseEvent<HTMLElement>,
    targetHref?: string
  ) => {
    event.preventDefault();
    event.stopPropagation();
    const noteTarget: Extract<ReaderPageTarget, { type: 'note' }> = {
      type: 'note',
      marker: cleanNoteMarkerLabel(marker),
      targetHref,
      noteKey: noteKeyFromHref(targetHref),
      sourceChapterId: chapter.id,
      sourceChapterIndex: currentChapterIndex,
      sourceChapterNumber: explicitChapterNumberFrom(chapter.sourceHeading, chapter.title),
      sourceChapterTitle: chapter.title,
      sourceChapterHeading: chapter.sourceHeading,
      returnTarget: {
        chapterId: chapter.id,
        pageIndex: currentPage,
        sentenceIndex: globalIndex >= 0 ? globalIndex : undefined,
      },
    };

    // Resolve the note IN THIS CHAPTER first — not only when we're already in a Notes chapter.
    // Page-bottom / chapter-end footnotes (this book's "fn3 …") live in the same chapter as their
    // marker, anchored with the marker's key, so the keyed lookup finds them here.
    //
    // BUT a KEYED footnote whose destination page lies OUTSIDE this chapter is a numbered ENDNOTE:
    // its note is in the separate Notes chapter. Scanning THIS chapter for it is not just useless —
    // pageIndexForNoteTarget's pattern fallback (noteStartPatternFor) would match an unrelated
    // numbered LIST item in the body ("1. There were rising returns…"), sending the reader to the
    // wrong place. Detect that by mapping the key's dest page to a content OFFSET (via the reliable
    // "[[PAGE n]]" markers) and testing it against THIS chapter's re-anchored offset range — offsets,
    // not the raw bookmark page numbers, which are broken in z-library PDFs. Keyless markers (Roman /
    // geometry in-chapter footnotes) have no dest page and still resolve locally, where their pattern
    // can't collide with a numeric list.
    // noteKey is the NORMALISED href (noteKeyFromHref strips non-alphanumerics), so "#pdffn-p537-y620"
    // arrives as "pdffnp537y620" — match that form, not the hyphenated raw href.
    const keyDestPage = Number(noteTarget.noteKey?.match(/^pdffn-?p(\d+)/u)?.[1]) || 0;
    let keyedEndnote = false;
    if (keyDestPage > 0 && chapter.sourceStart != null && chapter.sourceEnd != null) {
      const destOff = (fileContext.content || '').indexOf(`[[PAGE ${keyDestPage}]]`);
      if (destOff >= 0) keyedEndnote = destOff < chapter.sourceStart || destOff >= chapter.sourceEnd;
    }

    // EPUB endnote — the SAME endnote-vs-local-scan hazard as the PDF #pdffn case above, but the key is
    // an EPUB fragment ("ch02en1"), not a "#pdffn-p{page}" the offset check understands. Locate the
    // chapter whose SOURCE holds the note BODY (findChapterContainingKeyedNote, keyed + excludes THIS
    // chapter): if it's a DIFFERENT chapter, this is an endnote, so SKIP the local scan and route there.
    // Why skipping matters: pageIndexForNoteTarget's section-scoped pattern fallback (noteStartPatternFor)
    // fires here because this chapter's OWN title is "Chapter N" (→ scopedSectionIndex ≥ 0), and it then
    // matches a body numbered LIST ("1. A shift in the megapolitical…") instead of the note — landing on
    // the wrong number in this chapter. An in-chapter footnote keeps its body in THIS chapter, so
    // findChapterContainingKeyedNote returns null and the local (keyed) scan still resolves it. PDF keys
    // ("pdf…") keep the well-tested page-offset path above untouched.
    // GATE on the body NOT being in THIS chapter: an in-chapter footnote's note body is in the current
    // chapter, so resolve it locally. Per-chapter footnote keys REPEAT across chapters (this Elon EPUB
    // restarts at "fn1" every chapter), and findChapterContainingKeyedNote EXCLUDES this chapter — so
    // without this gate a Ch4 "fn1" click would find Ch5's "fn1" and wrongly route there. Check the
    // current pages by KEY (a line-leading "[fn1](#fn1)"); unlike pageIndexForNoteTarget's section-scoped
    // pattern fallback, a keyed line-start can't be fooled by a body numbered list.
    const keyedBodyInThisChapter = !!noteTarget.noteKey && pages.some(page =>
      page.text.split(/\n+/).some(line => sentenceStartsWithNoteMarker(line, noteTarget.marker, noteTarget.noteKey)));
    const epubEndnoteChapter =
      !keyedBodyInThisChapter && noteTarget.noteKey && !/^pdf/u.test(noteTarget.noteKey)
        ? findChapterContainingKeyedNote(noteTarget) : null;

    if (!keyedEndnote && !epubEndnoteChapter) {
      const localPageIndex = pageIndexForNoteTarget(noteTarget, pages);
      if (localPageIndex >= 0) {
        setPendingNavigationTarget(noteTarget);
        setNavigationSentenceIndex(-1);
        setCurrentPage(localPageIndex);
        return;
      }
    }

    const notesChapter = epubEndnoteChapter || findNotesChapter() || findChapterContainingKeyedNote(noteTarget);
    if (!notesChapter || !onChapterChange) return;
    onChapterChange(notesChapter.id, noteTarget);
  };

  const handleNoteBackNavigation = (
    event: React.MouseEvent<HTMLElement>
  ) => {
    event.preventDefault();
    event.stopPropagation();
    if (!activeNoteTarget) return;
    const pageTarget: ReaderPageTarget = {
      type: 'page',
      pageIndex: activeNoteTarget.returnTarget.pageIndex,
      sentenceIndex: activeNoteTarget.returnTarget.sentenceIndex,
    };
    if (activeNoteTarget.returnTarget.chapterId === chapter.id) {
      setPendingNavigationTarget(pageTarget);
      setCurrentPage(pageTarget.pageIndex);
      setNavigationSentenceIndex(pageTarget.sentenceIndex ?? -1);
      return;
    }
    if (!onChapterChange) return;
    onChapterChange(activeNoteTarget.returnTarget.chapterId, pageTarget);
  };

  // A cross-reference ("… see Appendix 2 .") is a ONE-WAY jump to the chapter that contains the
  // link's destination page — no return marker, unlike a footnote. Resolve the destination page to
  // a content offset via the reliable "[[PAGE n]]" markers (kept through cleanup as navigation
  // metadata), then find the chapter whose source range spans that offset. This never trusts the
  // broken bookmark page numbers — it uses the page markers extraction actually emitted plus the
  // corrected chapter offsets.
  const handleCrossReferenceNavigation = (
    destPage: number,
    event: React.MouseEvent<HTMLElement>,
    navLetter?: string
  ) => {
    event.preventDefault();
    event.stopPropagation();
    if (!onChapterChange) return;
    const content = fileContext.content || '';
    // Index alphabet-nav letter: land on the letter's SECTION heading (a lone capital on its own line
    // within the destination page's span), not the page top — U's section starts mid-page below the tail
    // of T, so page-level navigation lands on T. Search the destination page's content span for the lone
    // letter and navigate to that reader page by its text anchor.
    if (navLetter) {
      const marker = `[[PAGE ${destPage}]]`;
      const at = content.indexOf(marker);
      if (at >= 0) {
        const nextRel = content.slice(at + marker.length).search(/\[\[PAGE\s+\d+\]\]/);
        const span = content.slice(at + marker.length, nextRel < 0 ? undefined : at + marker.length + nextRel);
        // The section heading is the letter on its own line, bold-wrapped ("**U**"), followed by the first
        // index entry ("uncanny valley, …"). Anchor on that first ENTRY, not the lone letter: the entry text
        // is distinctive and survives into the rendered page, whereas a lone "U" is ambiguous. Strip the
        // "[label](url)" link markup and emphasis so the anchor matches the rendered (markup-free) page text.
        const m = span.match(new RegExp(`(?:^|\\n)[ \\t]*\\*{0,2}${navLetter}\\*{0,2}[ \\t]*\\n+[ \\t]*([^\\n]{3,})`, 'u'));
        const firstEntry = m
          ? m[1].replace(/\[([^\]]*)\]\([^)]*\)/gu, '$1').replace(/[*_~`]/gu, '').replace(/^\s+/u, '')
          : '';
        // Take the leading term (up to the first page-number/comma) — enough to be distinctive.
        const anchorText = firstEntry.replace(/,.*$/u, '').slice(0, 30).trim();
        const idx = anchorText.length >= 3 ? pageIndexForTarget({ type: 'text', anchor: anchorText }, pages) : -1;
        if (idx >= 0) {
          setPendingNavigationTarget({ type: 'text', anchor: anchorText });
          setNavigationSentenceIndex(-1);
          if (idx !== currentPage) setCurrentPage(idx);
          return;
        }
      }
    }
    let pageStart = content.indexOf(`[[PAGE ${destPage}]]`);
    if (pageStart < 0) {
      const re = /\[\[PAGE\s+(\d+)\]\]/g;
      let m: RegExpExecArray | null;
      let best = -1;
      while ((m = re.exec(content)) !== null) {
        const p = Number(m[1]);
        if (p <= destPage && p > best) { best = p; pageStart = m.index; }
      }
    }
    if (pageStart < 0) return;
    // The destination page's offset span (up to the next page marker). A cross-reference points at
    // a chapter's START, and the chapter HEADING sits just after the "[[PAGE n]]" marker on that
    // page — so "the chapter whose source offset lands ON this page" is the target. (Using the raw
    // page offset instead resolves to the PREVIOUS chapter, because the page marker precedes the
    // heading — the off-by-one seen with Appendix 2 → Appendix 1.)
    const nextRel = content.slice(pageStart + 1).search(/\[\[PAGE\s+\d+\]\]/);
    const pageEnd = nextRel < 0 ? content.length : pageStart + 1 + nextRel;
    const startsOnPage = allChapters
      .filter(c => c.sourceStart != null && c.sourceStart >= pageStart && c.sourceStart < pageEnd)
      .sort((a, b) => (a.sourceStart ?? 0) - (b.sourceStart ?? 0))[0];
    // Fallback for a reference into the MIDDLE of a chapter (no chapter starts on that page): the
    // chapter whose range spans the page offset.
    const containing = allChapters.find(
      c => c.sourceStart != null && pageStart >= c.sourceStart && (c.sourceEnd == null || pageStart < c.sourceEnd)
    );
    const target = startsOnPage ?? containing ?? [...allChapters]
      .filter(c => c.sourceStart != null && c.sourceStart <= pageStart)
      .sort((a, b) => (b.sourceStart ?? 0) - (a.sourceStart ?? 0))[0];
    if (!target) return;
    if (target.id === chapter.id) {
      // Same chapter — scroll to the destination page within the current pages (a figure/table
      // referenced from its own chapter) rather than no-op.
      const idx = pageIndexForSourcePage(destPage, pages);
      if (idx >= 0 && idx !== currentPage) {
        setPendingNavigationTarget(null);
        setNavigationSentenceIndex(-1);
        setCurrentPage(idx);
      }
      return;
    }
    // Cross-chapter — land on the destination page inside the target chapter (page-precise for a
    // figure/table deep in the chapter; equals the chapter start for an Appendix/Chapter ref).
    onChapterChange(target.id, { type: 'source-page', page: destPage });
  };

  // EPUB internal link (Contents/TOC entry, Index page-locator, inline cross-reference) — a ONE-WAY jump
  // to the fragment's location, the EPUB analog of handleCrossReferenceNavigation. EPUB has no page
  // numbers, so resolve the fragment via the epubAnchors snippet map (fragment id → the readable words
  // just after that anchor), then find the chapter whose SOURCE contains that snippet and land on its
  // page via the pagination-independent {type:'text'} anchor. No return marker (unlike a footnote).
  // Resolve an internal href to its anchor snippet: prefer the "#fragment" target, else fall back to the
  // whole-FILE opening ("@file:basename") for a Contents/cross-ref link that points at a file with no
  // fragment ("text00019.html" / "see Appendix 1"). Returns undefined when the book has no matching anchor.
  const epubAnchorSnippetFor = (href: string): string | undefined => {
    const anchors = fileContext.epubAnchors;
    if (!anchors || !href) return undefined;
    const hashIdx = href.indexOf('#');
    const frag = hashIdx >= 0 ? decodeURIComponent(href.slice(hashIdx + 1)).trim() : '';
    if (frag && anchors[frag]) return anchors[frag];
    const filePart = (hashIdx >= 0 ? href.slice(0, hashIdx) : href).split('/').pop() || '';
    return filePart ? anchors['@file:' + filePart] : undefined;
  };

  const handleEpubLinkNavigation = (href: string, event: React.MouseEvent<HTMLElement>, label?: string) => {
    event.preventDefault();
    event.stopPropagation();
    // A Contents/TOC entry NAMES a chapter — match its label to a chapter TITLE first. This is immune to
    // a split heading in the source: this Elon EPUB opens a chapter with a lone "<h2>5</h2>" number and a
    // divider image BEFORE "<h2>PAYPAL MAFIA BOSS</h2>", so findHeadingOffsetByTitle anchors the chapter
    // at the TITLE while the entry's target FILE opens at the number — a content-offset resolution then
    // lands a few chars before the chapter's start and picks the PREVIOUS chapter. Title-matching
    // sidesteps the offset entirely. (A numeric Index page-locator normalizes to "" here → skipped → it
    // still resolves by content offset below.)
    const labelNorm = normalizeChapterTitleForMatch(label || '');
    if (labelNorm.length >= 3 && /[A-Z]/u.test(labelNorm) && onChapterChange) {
      const byTitle = allChapters.find(c => c.id !== chapter.id && normalizeChapterTitleForMatch(c.title) === labelNorm);
      if (byTitle) { onChapterChange(byTitle.id, 'first'); return; }
    }
    const snippet = epubAnchorSnippetFor(href);
    if (!snippet) return;
    const anchor = wordsOnly(snippet);
    if (anchor.length < 4) return;
    const content = fileContext.content || '';
    // Locate the snippet's OFFSET in the full content by its word sequence (words separated by any
    // non-word chars), then map the offset to its chapter by range. This is robust where a per-chapter
    // substring test is not: the snippet often straddles a heading→body break or a chapter boundary
    // (a Contents entry's target file opens with its chapter heading), so no single chapter slice
    // contains it verbatim — which silently no-ops the click.
    const words = anchor.split(' ').filter(Boolean).slice(0, 8);
    let at = -1;
    if (words.length >= 2) {
      // Find the first occurrence of the word sequence OUTSIDE the current chapter. Skipping the current
      // chapter is load-bearing: a Contents/TOC entry's own label ("11 THE UNIFIED FIELD THEORY…") also
      // sits in the Contents list we're clicking from, and it precedes the real chapter — so the first
      // raw match would resolve back onto the Contents page (a no-op) instead of the destination.
      const seqRe = new RegExp(words.map(w => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('[^A-Za-z0-9]+'), 'gi');
      const inCurrent = (i: number) => chapter.sourceStart != null && i >= chapter.sourceStart
        && (chapter.sourceEnd == null || i < chapter.sourceEnd);
      let m: RegExpExecArray | null;
      while ((m = seqRe.exec(content)) !== null) { if (!inCurrent(m.index)) { at = m.index; break; } }
    }
    const target = at >= 0
      ? allChapters.find(c => c.sourceStart != null && at >= c.sourceStart && (c.sourceEnd == null || at < c.sourceEnd))
        || [...allChapters].filter(c => c.sourceStart != null && c.sourceStart <= at).sort((a, b) => (b.sourceStart ?? 0) - (a.sourceStart ?? 0))[0]
      : undefined;
    if (target && target.id !== chapter.id) {
      if (onChapterChange) onChapterChange(target.id, { type: 'text', anchor: snippet });
      return;
    }
    // Same chapter (or unresolved) — scroll to the snippet's page within the current pages.
    const idx = pages.findIndex(p => wordsOnly(p.text).includes(anchor));
    if (idx >= 0 && idx !== currentPage) {
      setPendingNavigationTarget(null);
      setNavigationSentenceIndex(-1);
      setCurrentPage(idx);
    }
  };

  const readerTextClass = `${TEXT_SIZES[settings.textSize]} ${LINE_HEIGHTS[settings.lineHeight]} ${LETTER_SPACINGS[settings.letterSpacing]}`;
  // The size TIER (para.sizeEm) must scale off the BODY text size, not the browser-default 16px parent that a
  // bare `em` resolves against — else a 1.25em section head is 1.25*16=20px while body is 14px (=1.43x, not
  // 1.25x). Multiply by the actual body px so the tier is a faithful multiple of body across all text sizes.
  const bodyPx = ({ sm: 14, base: 16, lg: 18, xl: 22 } as Record<string, number>)[settings.textSize] ?? 16;
  const sizeEmPx = (em?: number) => (em ? `${em * bodyPx}px` : undefined);
  const noIndentStyle: React.CSSProperties = { textIndent: 0, paddingLeft: 0, marginLeft: 0 };
  const noTextIndentStyle: React.CSSProperties = { textIndent: 0, marginLeft: 0 };
  // First-line indent = the source's MEASURED magnitude (em, from extraction) when available, else the
  // 1.75em default. Applied as em so it scales with each paragraph's font-size — body and the smaller
  // chapter-end notes both reproduce the printed indent (this book prints 1.0em; 1.75em read ~2x deep).
  const firstLineIndentEm = fileContext.sourceFirstLineIndentEm ?? 1.75;
  // EPUB carries EXPLICIT per-paragraph CSS margins, so its inter-paragraph spacing is MEASURED at
  // extraction (the U+E028 gap sentinel). The reader's CONTENT-heuristic gaps (paragraphSpacingClassFor's
  // "starts with a quote → citation → mt-5", "short all-caps → subtitle → mt-8") are a PDF-era backup for
  // when geometry couldn't see a set-off block; on an EPUB they OVER-FIRE (every quoted body paragraph in a
  // biography opens with a quote mark) and invent gaps the source's margin:0 doesn't have. Suppress those
  // guesses for EPUB and let E028 own the spacing — genuine EPUB set-off quotes come through structurally
  // (blockQuote/extract → E028, headings → heading role), so nothing set-off loses its gap.
  const isEpubSource = fileContext.sourceKind === 'epub';
  // NB: no `paddingLeft: 0` here — it would be an inline style that overrides the split view's `pl-3`
  // gutter class on indented paragraphs (padding-left is already 0 by default everywhere else).
  const bodyParagraphStyle: React.CSSProperties = { textIndent: `${firstLineIndentEm}em`, marginLeft: 0 };
  // Per-type hanging-indent magnitudes measured from the source (em, size-invariant), falling back to the
  // reader's original constants when the book gave too few samples to measure a given list type.
  const bulletHangEm = fileContext.sourceHangs?.bullet ?? 1;
  const listHangEm = fileContext.sourceHangs?.list ?? 1.5;
  const indexHangEm = fileContext.sourceHangs?.index ?? 1;
  // Theme-aware: white+glow pops on dark themes, but turns text INVISIBLE on paper/sepia —
  // light themes darken to black with a soft dark halo instead.
  const sentenceHoverClass = LIGHT_THEMES.has(settings.theme || 'cyber')
    ? 'hover:text-black hover:drop-shadow-[0_0_3px_rgba(0,0,0,0.2)] cursor-pointer'
    : 'hover:text-fg-hi hover:drop-shadow-[0_0_4px_rgba(255,255,255,0.45)] cursor-pointer';
  const normalizeSentenceForMatch = (value: string): string => stripInlineFormatSyntax(value).replace(/\s+/g, ' ').trim();
  const isPlainSubtitleParagraph = (sentences: string[]): boolean => {
    // Strip wrapping emphasis so an italic subtitle ("*Genius and Nemesis*") is detected.
    const text = stripOrphanDisplayMarkers(sentences.join(' ')).replace(/\s+/g, ' ').trim();
    if (!text || text.length > 90 || sentences.length !== 1) return false;
    if (/[.!?。！？]$/u.test(text)) return false;
    if (/[;,]/u.test(text)) return false;
    const words = text.split(/\s+/).filter(Boolean);
    if (words.length > 12) return false;
    const contentWords = words.filter(word => !/^(?:a|an|and|as|at|but|by|for|from|in|into|of|on|or|the|to|with)$/iu.test(word));
    return contentWords.length >= 2 && contentWords.every(word => /^[\p{Lu}\d"“‘]/u.test(word));
  };
  const looksLikeSignatureLine = (value: string): boolean => {
    const clean = stripInlineFormatSyntax(value).replace(/\s+/g, ' ').trim();
    if (!clean || clean.length > 120) return false;
    if (/\b(?:January|February|March|April|May|June|July|August|September|October|November|December)\s+\d{1,2},\s+\d{4}\b/u.test(clean)) return true;
    // ≥2 tokens: a lone capitalised word is a heading fragment, not a signature.
    if (/\s/.test(clean) && looksLikePersonName(clean)) return true;
    return /^(?:Los Angeles|New York|London|Paris|Berlin|Beijing|Shanghai|Tokyo|Hong Kong|Singapore|San Francisco|Washington(?:,\s*D\.C\.)?)$/u.test(clean);
  };
  // An email/memo header field line — "From: …", "Date: …", "To: …", "Subject: …" — as reproduced in
  // an appendix (e.g. Elon Musk App. 3). In the source these sit as a uniform block: all flush at the
  // body margin, one line each, same weight, no blank lines between. Left to the generic prose
  // heuristics each line is classified differently (From:/Subject: read as Title-Case subtitles → bold;
  // Date: reads as a dateline signature; To:/… fall through to indented body prose), shattering the
  // block. Detect the header lines so the reader can render them uniformly (flush, un-bold, tight).
  const EMAIL_HEADER_LABEL = /^(?:From|To|Cc|Bcc|Date|Sent|Subject|Reply-To)\s*:\s/iu;
  const isEmailHeaderLine = (sentences: string[]): boolean => {
    if (sentences.length !== 1) return false;
    const clean = stripInlineFormatSyntax(sentences[0]).replace(/\s+/g, ' ').trim();
    return clean.length <= 100 && EMAIL_HEADER_LABEL.test(clean);
  };
  const looksLikeNotesSectionHeading = (value: string): boolean => {
    const clean = stripInlineFormatSyntax(value)
      .replace(/^(?:[*_~]\s*)+/, '')
      .replace(/(?:\s*[*_~])+$/u, '')
      .replace(/\s+/g, ' ')
      .trim();
    return /^(?:chapter\s+\d+|afterword|epilogue|prologue|introduction)\b/iu.test(clean);
  };
  // A notes section header ("Chapter N. Title") can SPLIT into multiple sentences — the "Chapter 1."
  // ordinal is one, the title clause another (and a title with an internal ". " splits further). The old
  // `length === 1` gate silently dropped every multi-sentence title (most of them) → they rendered as plain
  // body text while short single-sentence titles enlarged: the inconsistency. Detect on the JOINED text
  // instead (a note entry opens with its "[n]" marker, never "Chapter n", so it can't false-match).
  const isNotesSectionHeadingParagraph = (sentences: string[]): boolean =>
    isNotesChapter && sentences.length >= 1 && looksLikeNotesSectionHeading(sentences.join(' '));
  // A multi-paragraph footnote/note indents ALL of its paragraphs, but only the paragraph that OPENS with the
  // marker is detected as a note entry — so a long note's 2nd/3rd paragraphs lost the note's left indent and
  // ran out to the full margin. Mark each CONTINUATION paragraph (a non-heading paragraph inside a note block
  // that doesn't itself open a marker) so it gets the note's left padding (no hang — there's no marker here).
  const noteContinuationSet = (() => {
    // Map (not Set): continuation pIdx -> its ENTRY's sizeEm, so a note's continuations render at the
    // SAME size as the entry (an EPUB footnote entry carries a smaller size tier; guessing 0.83 for the
    // continuations left them bigger than the entry). undefined -> the reader's 0.83 default.
    const set = new Map<number, number | undefined>();
    const NOTE_LINK_RE = /^["'\u201c]?\s*\[\s*(?:fn\.?\s?)?[0-9ivxlcdm]{1,8}\s*\]\s*\(#(?:pdffn|pdfnote|en|fn|ftn)/i;
    const NOTE_NUM_RE = /^["'\u201c]?\s*(?:\[\s*[0-9ivxlcdm]{1,8}\s*\]|[0-9]{1,3}[.)])/;
    // SEED from PRIOR pages: a footnote can span a page break, so a page that STARTS mid-note (its marker
    // paragraph paginated onto the previous page) must inherit inNote=true, else its carried-over paragraphs
    // lose the indent and run to the full margin. Scan earlier pages' raw text (heading resets, entry sets).
    let inNote = false;
    let entrySizeEm: number | undefined;
    for (let pi = 0; pi < currentPage; pi++) {
      for (const para of (pages[pi]?.text || '').split(/\n{2,}/)) {
        const lead = (para.match(/^[\u0000-\u001F\uE000-\uF8FF\s]*/u) || [''])[0];
        const bare = para.slice(lead.length);
        if (!bare.trim()) continue;
        if (lead.includes(String.fromCharCode(0xE013)) || (isNotesChapter && looksLikeNotesSectionHeading(bare))) { inNote = false; continue; }
        if (NOTE_LINK_RE.test(bare) || (isNotesChapter && NOTE_NUM_RE.test(bare))) { inNote = true; continue; }
      }
    }
    for (let i = 0; i < paragraphData.length; i++) {
      const p = paragraphData[i];
      const ht = (p.original || []).join(' ').replace(/\s+/g, ' ').trim();
      // A notes section header ("Chapter N.") loses its E013 role in normalizeNotesReaderText, so also
      // recognise it by wording \u2014 else it isn't a heading NOR a note entry and gets swept into the previous
      // note's continuation set (\u2192 a spurious 1.5em hang indent from chapter 2 onward).
      const isHead = (p.role === 'heading' || isNotesSectionHeadingParagraph(p.original)) && !(ht.length > 90 && /[.!?\u3002\uff01\uff1f]["'\u201d\u2019)\]]?$/u.test(ht));
      if (isHead) { inNote = false; continue; }
      const isEntry = paraStartsFootnoteEntry(p)
        || (isNotesChapter && !isNotesSectionHeadingParagraph(p.original) && NOTE_NUM_RE.test((p.original || []).join(' ').replace(/^[\s\u00a0]+/u, '')));
      if (isEntry) { inNote = true; entrySizeEm = p.sizeEm; continue; }
      if (inNote && (p.original || []).join('').trim()) set.set(i, entrySizeEm);
    }
    return set;
  })();
  const plainParagraphStyleFor = (sentences: string[], align?: 'right' | 'center' | 'left', flushFirstLine?: boolean): React.CSSProperties => {
    const text = sentences.join(' ').replace(/\s+/g, ' ').trim();
    // The source is BLOCK-style (paragraphs flush, separated by space — detected at extraction): render
    // prose flush instead of forcing the default first-line indent the source doesn't have. Any real
    // per-block left indent (a definition description) still comes through as padding from para.indent.
    if (fileContext.sourceFirstLineIndent === false) return noTextIndentStyle;
    // GEOMETRY (per-paragraph, from extraction U+E018): THIS paragraph's first line is flush in the
    // source — the opening paragraph of a section in an otherwise first-line-indent book ("Premonitions"
    // → "The coming of the year 2000…"). Drop the fixed indent for it only; sibling paragraphs keep it.
    if (flushFirstLine) return noTextIndentStyle;
    // Index entries are list items, not prose — no first-line indent.
    if (isIndexChapter) return noTextIndentStyle;
    if (isNotesSectionHeadingParagraph(sentences)) return noTextIndentStyle;
    // Email/memo header fields are flush at the margin, never first-line indented (the "To:" line
    // would otherwise fall through to indented body prose while its siblings stay flush).
    if (isEmailHeaderLine(sentences)) return noTextIndentStyle;
    // PRIOR (geometry): a right/centre-aligned block — carried from extraction as an alignment
    // sentinel, e.g. a right-aligned epigraph credit "—NORMAN COHN" — is set off, so no first-line
    // indent. Authoritative typographic signal; runs BEFORE the text heuristics below.
    if (align === 'right' || align === 'center') return noTextIndentStyle;
    // BACKUP (text), for lines geometry did not set off. A note is always a citation (never a
    // signature); and a citation that merely CONTAINS a date — recognisable by a URL or a quoted
    // title — is not a dateline (note 54 vs 55). Gate the heuristics on both so they can't misfire.
    const citationLike = /:\/\//u.test(text) || /["“][^"”\n]{3,}["”]/u.test(text);
    if (!isNotesChapter && !citationLike && (isPlainSubtitleParagraph(sentences) || looksLikeAttributionLine(text) || looksLikeSignatureLine(text))) return noTextIndentStyle;
    return bodyParagraphStyle;
  };
  const structuredParagraphStyleFor = (paragraph: string): React.CSSProperties => {
    const clean = paragraph.replace(/\s+/g, ' ').trim();
    if (!clean) return noTextIndentStyle;
    if (looksLikeAttributionLine(clean) || looksLikeSignatureLine(clean)) return noTextIndentStyle;
    return bodyParagraphStyle;
  };
  const looksLikeCitationParagraph = (value: string): boolean => {
    const clean = value.replace(/\s+/g, ' ').trim();
    if (!clean || clean.length > 900) return false;
    // Allow any leading emphasis markers: a blockquote wrapping already-italic text
    // yields a quote that starts with "**" (tangled emphasis), which a single "\*?"
    // would miss — so the quote wouldn't get its citation spacing (blank line before).
    if (/^[*_~]*[“"‘']/.test(clean)) return true;
    return /^[*_~]{1,2}[^*]{20,900}[*_~]{1,2}$/.test(clean);
  };
  const paragraphSpacingClassFor = (value: string): string => {
    const clean = value.replace(/\s+/g, ' ').trim();
    // Index entries are a tight list — no prose/citation top margins (an entry like
    // "“Adult Literacy in America,” 227" would otherwise be treated as a quote).
    if (isIndexChapter) return '';
    if (isNotesChapter && looksLikeNotesSectionHeading(clean)) return 'mt-10 mb-3';
    // Each chapter-end NOTE is one structured line, stacked at space-y-0 with no gap, so adjacent
    // notes (80, 81, …) ran together. Give every note entry (a line opening with its number/roman +
    // ".)" ) a small top margin so consecutive notes read as separate entries.
    if (isNotesChapter && /^["'“]?\s*(?:\d{1,3}|[ivxlcdm]{1,4})[.)]\s/iu.test(clean)) return 'mt-3';
    // A section subtitle (e.g. "THE END OF NATIONS", "PROMETHEUS UNBOUND: ...") is
    // rendered bold but otherwise got no spacing, so it ran right into the
    // surrounding prose. Give it room above and a little below.
    if (!isEpubSource && isPlainSubtitleParagraph([clean])) return 'mt-8 mb-3';
    if (!isEpubSource && looksLikeCitationParagraph(clean)) return 'mt-5';
    // The author/attribution line already carries its own block margins
    // (mt-0.5 mb-4 from the 'attribution' segment style); adding paragraph-level
    // mt-2/mb-5 on top stacked them, leaving too much space above and below. Let
    // the segment's own margins stand so the author sits snugly under its quote.
    // An epigraph/quote attribution ("—MATTHEW 10:26") sits TIGHT under its quote (its own segment
    // carries a small top margin) but closes the set-off unit — give it a break BELOW so the body that
    // resumes reads as a new content type, not a run-on.
    if (looksLikeAttributionLine(clean)) return 'mb-8';
    if (looksLikeSignatureLine(clean)) return 'mt-1';
    return '';
  };
  const paragraphLineRunsFor = (pIdx: number, sentences: string[]): ParagraphLineRun[][] => {
    const lines: ParagraphLineRun[][] = [[]];
    sentences.forEach((sentence, sIdx) => {
      const mapping = flatSentenceMap.find(m => m.pIndex === pIdx && m.sIndex === sIdx);
      const run = {
        sentence,
        sIdx,
        globalIndex: mapping?.globalIndex ?? -1,
      };
      lines[lines.length - 1].push(run);
      if (mapping?.lineBreakAfter && sIdx < sentences.length - 1) {
        lines.push([]);
      }
    });
    return lines.filter(line => line.length > 0);
  };
  let structuredSentenceCursor = 0;

  const inkRangesForText = (text: string, globalIndex: number): { start: number; end: number }[] => {
    if (!text || globalIndex < 0) return [];
    const candidates = inkedSelections
      .filter(item => item.sentenceIndex === globalIndex && item.text.trim().length > 0)
      .map(item => ({ text: item.text.trim(), startOffset: item.startOffset }))
      .sort((a, b) => b.text.length - a.text.length);
    if (candidates.length === 0) return [];

    const lowerText = text.toLowerCase();
    const matches: { start: number; end: number }[] = [];
    for (const candidate of candidates) {
      const needle = candidate.text.toLowerCase();
      if (!needle) continue;
      if (typeof candidate.startOffset === 'number' && candidate.startOffset >= 0) {
        const offsetMatch = lowerText.indexOf(needle, candidate.startOffset);
        const start = offsetMatch >= 0 && Math.abs(offsetMatch - candidate.startOffset) <= 2
          ? offsetMatch
          : lowerText.indexOf(needle);
        if (start !== -1) {
          const end = start + needle.length;
          const overlaps = matches.some(match => start < match.end && end > match.start);
          if (!overlaps) matches.push({ start, end });
        }
        continue;
      }

      const start = lowerText.indexOf(needle);
      if (start !== -1) {
        const end = start + needle.length;
        const overlaps = matches.some(match => start < match.end && end > match.start);
        if (!overlaps) matches.push({ start, end });
      }
    }

    matches.sort((a, b) => a.start - b.start);
    return matches;
  };

  const splitTextByInk = (text: string, globalIndex: number): { text: string; inked: boolean }[] => {
    const matches = inkRangesForText(text, globalIndex);
    if (matches.length === 0) return [{ text, inked: false }];
    const parts: { text: string; inked: boolean }[] = [];
    let cursor = 0;
    for (const match of matches) {
      if (match.start > cursor) parts.push({ text: text.slice(cursor, match.start), inked: false });
      parts.push({ text: text.slice(match.start, match.end), inked: true });
      cursor = match.end;
    }
    if (cursor < text.length) parts.push({ text: text.slice(cursor), inked: false });
    return parts;
  };

  const inlineFormatClassFor = (format: InlineFormat): string => {
    switch (format) {
      case 'bold':
        return 'font-bold text-zinc-100';
      case 'italic':
        return 'italic text-zinc-200';
      case 'underline':
        return 'underline decoration-neon-cyan/70 underline-offset-4 text-zinc-100';
      case 'strike':
        return 'line-through decoration-neon-red/70 text-zinc-500';
      case 'smallcaps':
        // all-small-caps (not small-caps): the source runs are stored ALL-UPPERCASE (brief_history's run-in
        // openers "LIFE EXISTED ON") where plain small-caps is a no-op — all-small-caps renders uppercase as
        // small capitals too. Lowercase source (Singularity SCAP) renders the same either way. No mixed-case
        // inline small-caps in the corpus, so no large-initial is lost.
        return '[font-variant-caps:all-small-caps]';
      case 'link':
        return linkStylesFor(settings);
      case 'attribution':
      case 'attributionFootnote':
        return 'block mt-0.5 mb-4 leading-tight text-right text-zinc-500 italic text-[0.82em]';
      case 'footnote':
        return 'ml-[2px] text-[0.86em] leading-none text-neon-cyan not-italic';
      case 'referenceMarker':
        return 'ml-[2px] text-[0.86em] leading-none text-zinc-400 not-italic';
      default:
        return '';
    }
  };

  const renderTextLeaf = (
    text: string,
    key: string,
    format: InlineFormat,
    inked: boolean,
    href?: string,
    onFootnoteClick?: (marker: string, event: React.MouseEvent<HTMLElement>, href?: string) => void,
    playbackActive = false,
    marker?: string,
    emphasis?: 'bold' | 'italic' | 'underline',
    noteEntry = false,
    sizeEm?: number,
    smallCaps?: boolean
  ) => {
    if (format === 'lineBreak') return <br key={key} />;
    const className = [
      // A SIZE-based small-caps run reproduces the source's exact reduced font-size (below) — not the
      // all-small-caps letterforms — so drop the smallcaps class for it.
      // A source-formatted SMALL-CAPS attribution (e.g. Sovereign's roman `.att` "—Arthur C. Clarke", NOT
      // italic, at the SAME 0.833em as its epigraph quote) must obey the source: drop the synthetic house
      // italic + the extra 0.82em shrink, so it stays roman and renders at its OWN paragraph size tier (the
      // same tier the quote gets) instead of compounding below it.
      (format === 'attribution' || format === 'attributionFootnote') && smallCaps
        ? inlineFormatClassFor(format).replace(' italic', '').replace(' text-[0.82em]', '')
        : format === 'smallcaps' && sizeEm != null ? '' : inlineFormatClassFor(format),
      inked ? 'transition-colors text-zinc-300' : '',
      // Source emphasis wrapping a link/marker (a bold TOC entry) — apply the weight ON TOP of the link style.
      emphasis === 'bold' ? 'font-bold' : emphasis === 'italic' ? 'italic' : emphasis === 'underline' ? 'underline' : '',
    ].filter(Boolean).join(' ');
    const style = {
      ...(inked ? inkLineStyle(settings.inkLine || 'full', slotHexFor(settings)) : {}),
      ...(playbackActive && format !== 'footnote' ? {
        color: slotHexFor(settings),
      } : {}),
      ...(sizeEm != null ? { fontSize: `${sizeEm}em` } : {}),
      ...(smallCaps ? { fontVariant: 'small-caps' as const } : {}),
    } as React.CSSProperties;
    const leafStyle = Object.keys(style).length > 0 ? style : undefined;

    if (!['footnote', 'referenceMarker', 'link', 'attributionFootnote'].includes(format)) {
      const internalLinkPattern = /\[\s*([^\]\n]{1,80}?)\s*\]\s*\(([^)\n]+#[^)\n]+)\)/giu;
      const parts: React.ReactNode[] = [];
      let cursor = 0;
      let linkMatch: RegExpExecArray | null;
      while ((linkMatch = internalLinkPattern.exec(text)) !== null) {
        const before = text.slice(cursor, linkMatch.index);
        if (before) {
          parts.push(
            <span key={`${key}-safe-${parts.length}`} data-inked-selection={inked ? 'true' : undefined} className={className} style={leafStyle}>
              {before}
            </span>
          );
        }
        const label = cleanNoteMarkerLabel(linkMatch[1]);
        const hrefValue = linkMatch[2].trim();
        if (isRomanNoteMarkerText(label)) {
          parts.push(renderTextLeaf(label, `${key}-safe-${parts.length}`, 'referenceMarker', false, hrefValue, onFootnoteClick, playbackActive));
        } else if (isNumericNoteMarkerText(label)) {
          parts.push(renderTextLeaf(label, `${key}-safe-${parts.length}`, 'footnote', false, hrefValue, onFootnoteClick, playbackActive));
        } else {
          parts.push(
            <span key={`${key}-safe-${parts.length}`} className={className} style={leafStyle}>
              {linkMatch[1].replace(/\s+/g, ' ').trim()}
            </span>
          );
        }
        cursor = internalLinkPattern.lastIndex;
      }
      if (parts.length > 0) {
        const rest = text.slice(cursor);
        if (rest) {
          parts.push(
            <span key={`${key}-safe-${parts.length}`} data-inked-selection={inked ? 'true' : undefined} className={className} style={leafStyle}>
              {rest}
            </span>
          );
        }
        return <React.Fragment key={key}>{parts}</React.Fragment>;
      }
    }

    if (format === 'attributionFootnote') {
      return (
        <span key={key} className={className} style={leafStyle}>
          {text}
          {marker ? (
            <sub data-footnote-marker="true" className="align-sub leading-none select-none">
              {onFootnoteClick ? (
                <button
                  type="button"
                  className="ml-[2px] text-[0.86em] leading-none text-neon-cyan not-italic hover:text-fg-hi focus:outline-none focus:text-fg-hi"
                  title={`Go to note ${marker}`}
                  draggable={false}
                  onClick={(event) => onFootnoteClick(marker, event, href)}
                >
                  {marker}
                </button>
              ) : (
                <span className="ml-[2px] text-[0.86em] leading-none text-neon-cyan not-italic">{marker}</span>
              )}
            </sub>
          ) : null}
        </span>
      );
    }

    if (format === 'footnote') {
      if (onFootnoteClick) {
        return (
          <sub key={key} data-footnote-marker="true" className="align-sub leading-none select-none">
            <button
              type="button"
              className={`${className} select-none cursor-pointer hover:text-fg-hi focus:outline-none focus:text-fg-hi`}
              title={`Go to note ${text}`}
              draggable={false}
              onClick={(event) => onFootnoteClick(text, event, href)}
            >
              {text}
            </button>
          </sub>
        );
      }
      return (
        <sub key={key} data-footnote-marker="true" className={`align-sub select-none ${className}`}>
          {text}
        </sub>
      );
    }

    if (format === 'referenceMarker') {
      // A note-ENTRY marker that opens a footnote/endnote body OUTSIDE a Notes chapter (e.g. BHI's "*"
      // footnotes grouped in a back-matter chapter). In the source it sits INLINE at the note's own size
      // and colour — NOT a raised, shrunken superscript, which floats above the line and collides with the
      // previous note's last line. Render it inline, inheriting the note text's size/colour, so it reads as
      // the note's own label. (In a Notes chapter the dashed-underline branch below already handles this.)
      if (noteEntry && !isNotesChapter) {
        return (
          <span key={key} data-reference-marker="true" className="select-none not-italic">
            {text}
          </span>
        );
      }
      // In the NOTES chapter the note-ENTRY marker is, in the source, a normal-size INLINE number ("1.")
      // with a dashed underline (.calibre4) — a note list, NOT raised superscripts. Render it inline at the
      // note's own size so it reads faithfully; the ACTIVE (navigated-to) state still shows the neon
      // back-link "shrink" highlight via the backLink <sup> branch, so clicking still has its effect.
      if (isNotesChapter) {
        return (
          <span key={key} data-reference-marker="true" className={`select-none ${className}`} style={{ borderBottom: '1px dashed currentColor' }}>
            {text}
          </span>
        );
      }
      // Roman reference markers are non-interactive by design — they label the note,
      // they don't navigate. Render plain superscript text with no button/href.
      return (
        <sup key={key} data-reference-marker="true" className={`align-super select-none ${className}`}>
          {text}
        </sup>
      );
    }

    if (format === 'link' && href) {
      const isActiveNoteBacklink =
        activeNoteTarget &&
        isNotesChapter &&
        sentenceStartsWithNoteMarker(text, activeNoteTarget.marker, activeNoteTarget.noteKey);
      if (isActiveNoteBacklink) {
        return (
          <sup key={key} className="align-super leading-none">
            <button
              type="button"
              className="ml-[2px] text-[0.86em] leading-none text-neon-cyan not-italic hover:text-fg-hi focus:outline-none focus:text-fg-hi"
              title="Back to footnote"
              onClick={handleNoteBackNavigation}
            >
              {stripInlineFormatSyntax(text)}
            </button>
          </sup>
        );
      }
      const crossRefPage = href.match(/^#pdfref-p(\d+)(?:-y(\d+))?$/iu);
      if (crossRefPage) {
        const destPage = Number(crossRefPage[1]);
        const destY = crossRefPage[2] ? Number(crossRefPage[2]) : undefined;
        // An index alphabet-nav letter carries a destY (its section start) and its own single-letter text
        // → land at the SECTION (a letter's section can begin mid-page), not just the page top.
        const navLetter = destY != null && /^[A-Z]$/u.test((text || '').trim()) ? (text || '').trim() : undefined;
        return (
          <button
            key={key}
            type="button"
            className={`${className} cursor-pointer hover:text-fg-hi focus:outline-none focus:text-fg-hi`}
            style={leafStyle}
            title="Go to referenced section"
            draggable={false}
            onClick={(event) => handleCrossReferenceNavigation(destPage, event, navLetter)}
          >
            {text}
          </button>
        );
      }
      if (isInternalEbookHref(href)) {
        // A Contents/TOC entry, Index page-locator, or inline cross-reference the reader can RESOLVE
        // (fragment OR whole-file target in epubAnchors) → a clickable one-way jump. Else inert text.
        if (epubAnchorSnippetFor(href)) {
          return (
            <button
              key={key}
              type="button"
              className={`${className} cursor-pointer hover:text-fg-hi focus:outline-none focus:text-fg-hi`}
              style={leafStyle}
              title="Go to referenced location"
              draggable={false}
              onClick={(event) => handleEpubLinkNavigation(href, event, text)}
            >
              {text}
            </button>
          );
        }
        return (
          <span
            key={key}
            className="text-zinc-300"
            style={leafStyle}
            title="Internal ebook link is handled inside the reader"
          >
            {text}
          </span>
        );
      }
      return (
        <a
          key={key}
          href={href}
          target="_blank"
          rel="noreferrer"
          className={className}
          style={leafStyle}
          onClick={(event) => event.stopPropagation()}
        >
          {renderUrlWithBreaks(text, key)}
        </a>
      );
    }

    return (
      <span key={key} data-inked-selection={inked ? 'true' : undefined} className={className} style={leafStyle}>
        {text}
      </span>
    );
  };

  const renderInkableText = (
    text: string,
    globalIndex: number,
    playbackActive = false,
    inheritedFootnotes: FootnoteRef[] = [],
    leadingNoteRef?: LeadingNoteRef | null,
    inlineOptions: InlineParseOptions = {}
  ) => {
    const shouldStripInheritedMarkerText =
      inheritedFootnotes.length > 0 &&
      inlineOptions.internalNoteLinksAsFootnotes === false &&
      inlineOptions.inferBareFootnotes === false;
    const displayText = shouldStripInheritedMarkerText
      ? stripInheritedFootnoteMarkerText(text, inheritedFootnotes)
      : text;
    // leadingNoteRef is only passed for a note/footnote ENTRY (Notes chapter OR in-chapter footnote), so
    // gate the styled+clickable leading marker on its PRESENCE, not isNotesChapter — else an in-chapter
    // footnote's translation marker renders plain/unclickable (or, for fn-prefixed markers, not at all).
    const hasNotesLeadingMarker = Boolean(leadingNoteRef);
    const textWithInheritedLeadingMarker =
      leadingNoteRef && sentenceStartsWithNoteMarker(displayText, leadingNoteRef.marker)
        ? displayText
        : leadingNoteRef
          ? `${leadingNoteRef.marker}. ${displayText}`
          : displayText;
    const inheritedLeadingMarker = leadingNoteRef
      ? splitLeadingNoteMarker(textWithInheritedLeadingMarker, leadingNoteRef.marker)
      : null;
    const activeLeadingMatches =
      activeNoteTarget &&
      leadingNoteRef &&
      activeNoteTarget.marker === leadingNoteRef.marker &&
      (!activeNoteTarget.noteKey || !leadingNoteRef.noteKey || activeNoteTarget.noteKey === leadingNoteRef.noteKey);
    const backLink =
      activeNoteTarget && sentenceStartsWithNoteMarker(textWithInheritedLeadingMarker, activeNoteTarget.marker, activeNoteTarget.noteKey)
        ? splitLeadingNoteMarker(textWithInheritedLeadingMarker, activeNoteTarget.marker, activeNoteTarget.noteKey)
        : activeLeadingMatches
          ? inheritedLeadingMarker
          : null;
    const textToRender = backLink
      ? backLink.rest
      : hasNotesLeadingMarker
        ? textWithInheritedLeadingMarker
        : text;
    const parseOptions = {
      internalNoteLinksAsFootnotes: !isNotesChapter && !isIndexChapter,
      inferBareFootnotes: !isIndexChapter,
      romanMarkersAsReferences: !isNotesChapter && !isIndexChapter,
      noteEntryMarkersAsReferences: isNotesChapter || Boolean(leadingNoteRef),
      ...inlineOptions,
    };
    const segments = parseInlineFormatting(textToRender, {
      internalNoteLinksAsFootnotes: parseOptions.internalNoteLinksAsFootnotes,
      inferBareFootnotes: parseOptions.inferBareFootnotes,
      romanMarkersAsReferences: parseOptions.romanMarkersAsReferences,
      noteEntryMarkersAsReferences: parseOptions.noteEntryMarkersAsReferences,
      suppressCitationItalic: parseOptions.suppressCitationItalic,
      sourceFaithfulAttributionLine: parseOptions.sourceFaithfulAttributionLine,
      suppressBroadItalic: parseOptions.suppressBroadItalic,
    });
    // A small-caps CONTAINING paragraph (a PDF attribution flagged at the paragraph level) → mark its
    // attribution segment small-caps so the render drops the house italic/0.82em and stays roman + sized to
    // its own tier (the EPUB path already sets this on the segment via reconstructAttributionSmallCaps).
    if (parseOptions.attributionSmallCaps) for (const _s of segments) if (_s.format === 'attribution' || _s.format === 'attributionFootnote') _s.smallCaps = true;
    // If this line is an attribution (e.g. translated author/source) and its footnote
    // was stripped from the translation, attach the inherited footnote inside the
    // attribution block so it sits at the end of the right-aligned author line — not
    // dumped on a new line after it.
    let consumedInheritedFootnote: FootnoteRef | undefined;
    if (inheritedFootnotes.length > 0) {
      const attributionSegment = [...segments].reverse().find(segment => segment.format === 'attribution');
      if (attributionSegment) {
        consumedInheritedFootnote = inheritedFootnotes[0];
        attributionSegment.format = 'attributionFootnote';
        attributionSegment.marker = consumedInheritedFootnote.marker;
        attributionSegment.href = consumedInheritedFootnote.href;
      }
    }
    const visibleText = segments
      .filter(segment => segment.format !== 'footnote' && segment.format !== 'lineBreak')
      .map(segment => segment.text)
      .join('');
    const inkRanges = inkRangesForText(visibleText, globalIndex);
    let visibleCursor = 0;
    const nodes: React.ReactNode[] = [];
    const footnoteClickHandler = !isNotesChapter
      ? (marker: string, event: React.MouseEvent<HTMLElement>, href?: string) => handleFootnoteNavigation(marker, globalIndex, event, href)
      : undefined;

    if (backLink) {
      nodes.push(
        <sup key="note-back-link" className="mr-1 align-super leading-none">
          <button
            type="button"
            className="text-[0.86em] leading-none text-neon-cyan hover:text-fg-hi focus:outline-none focus:text-fg-hi"
            title="Back to footnote"
            onClick={handleNoteBackNavigation}
          >
            {backLink.label}
          </button>
        </sup>
      );
    }

    segments.forEach((segment, segmentIndex) => {
      if (segment.format === 'footnote' || segment.format === 'lineBreak') {
        nodes.push(renderTextLeaf(segment.text, `${segmentIndex}-plain`, segment.format, false, segment.href, footnoteClickHandler, playbackActive, segment.marker, segment.emphasis, segment.noteEntry, segment.sizeEm, segment.smallCaps));
        return;
      }
      if (segment.format === 'attributionFootnote') {
        nodes.push(renderTextLeaf(segment.text, `${segmentIndex}-plain`, segment.format, false, segment.href, footnoteClickHandler, playbackActive, segment.marker, segment.emphasis, segment.noteEntry, segment.sizeEm, segment.smallCaps));
        visibleCursor += segment.text.length;
        return;
      }

      let localCursor = 0;
      const segmentStart = visibleCursor;
      const segmentEnd = segmentStart + segment.text.length;
      const relevantRanges = inkRanges.filter(range => range.start < segmentEnd && range.end > segmentStart);

      if (relevantRanges.length === 0) {
        nodes.push(renderTextLeaf(segment.text, `${segmentIndex}-plain`, segment.format, false, segment.href, footnoteClickHandler, playbackActive, segment.marker, segment.emphasis, segment.noteEntry, segment.sizeEm, segment.smallCaps));
      } else {
        relevantRanges.forEach((range, rangeIndex) => {
          const localStart = Math.max(0, range.start - segmentStart);
          const localEnd = Math.min(segment.text.length, range.end - segmentStart);
          if (localStart > localCursor) {
            nodes.push(renderTextLeaf(segment.text.slice(localCursor, localStart), `${segmentIndex}-${rangeIndex}-pre`, segment.format, false, segment.href, footnoteClickHandler, playbackActive, segment.marker, segment.emphasis, segment.noteEntry, segment.sizeEm, segment.smallCaps));
          }
          if (localEnd > localStart) {
            nodes.push(renderTextLeaf(segment.text.slice(localStart, localEnd), `${segmentIndex}-${rangeIndex}-ink`, segment.format, true, segment.href, footnoteClickHandler, playbackActive, segment.marker, segment.emphasis, segment.noteEntry, segment.sizeEm, segment.smallCaps));
          }
          localCursor = Math.max(localCursor, localEnd);
        });
        if (localCursor < segment.text.length) {
          nodes.push(renderTextLeaf(segment.text.slice(localCursor), `${segmentIndex}-post`, segment.format, false, segment.href, footnoteClickHandler, playbackActive, segment.marker, segment.emphasis, segment.noteEntry, segment.sizeEm, segment.smallCaps));
        }
      }
      visibleCursor = segmentEnd;
    });

    const inheritedToRender = inheritedFootnotes
      .filter(ref => ref !== consumedInheritedFootnote && !hasFootnoteRef(textToRender, ref, parseOptions));
    // A leading reference marker labels a note-definition line ("I. Nomenklaturas…").
    // Render it BEFORE the translated content so it mirrors the original's layout —
    // unless the notes-chapter leading-marker logic already prepended one.
    const leadingInherited = hasNotesLeadingMarker ? [] : inheritedToRender.filter(ref => ref.isReference && ref.isLeading);
    leadingInherited.forEach((ref, refIndex) => {
      nodes.unshift(
        <React.Fragment key={`inherited-leading-sp-${ref.marker}-${refIndex}`}>{' '}</React.Fragment>
      );
      nodes.unshift(renderTextLeaf(ref.displayText || ref.marker, `inherited-leading-${ref.marker}-${refIndex}`, 'referenceMarker', false, ref.href, footnoteClickHandler, playbackActive));
    });
    inheritedToRender
      .filter(ref => !leadingInherited.includes(ref))
      .forEach((ref, refIndex) => {
        // Roman reference markers render as a superscript (referenceMarker) to match
        // the original; numeric footnotes as a subscript (footnote).
        const inheritedFormat = ref.isReference ? 'referenceMarker' : 'footnote';
        nodes.push(renderTextLeaf(ref.marker, `inherited-footnote-${ref.marker}-${refIndex}`, inheritedFormat, false, ref.href, footnoteClickHandler, playbackActive));
      });

    return nodes;
  };

  const buildStructuredRuns = (text: string): SentenceRun[] => {
    const split = splitIntoSentences(text);
    const sentences = split.length ? split : (text.trim() ? [text.trim()] : []);
    return sentences.map(sentence => {
      const normalized = normalizeSentenceForMatch(sentence);
      let foundIndex = -1;
      for (let i = structuredSentenceCursor; i < flatSentenceMap.length; i++) {
        if (normalizeSentenceForMatch(flatSentenceMap[i].text) === normalized) {
          foundIndex = i;
          break;
        }
      }
      if (foundIndex === -1 && structuredSentenceCursor < flatSentenceMap.length) {
        foundIndex = structuredSentenceCursor;
      }
      if (foundIndex !== -1) structuredSentenceCursor = foundIndex + 1;
      return {
        text: sentence,
        globalIndex: foundIndex !== -1 ? flatSentenceMap[foundIndex].globalIndex : -1,
      };
    });
  };

  const renderOriginalRuns = (runs: SentenceRun[], className = '') => runs.map((run, idx) => {
    const isAudioActive = autoScroll && run.globalIndex === activeSentenceIndex;
    return (
      <span
        key={`o-${currentTranslationIdentity}-${run.globalIndex}-${idx}-${run.text.slice(0, 8)}`}
        id={run.globalIndex >= 0 ? `original-sent-${run.globalIndex}` : undefined}
        data-source="Original_Layer"
        data-sentence-index={run.globalIndex}
        className={`transition-all duration-300 px-[2px] ${className} ${isAudioActive ? hlStylesFor(settings) : sentenceHoverClass}`}
        onPointerDown={handleSentencePointerDown}
        onClick={(event) => handleSentenceClick(run.globalIndex, event)}
      >
        {renderInkableText(run.text, run.globalIndex, isAudioActive)}{' '}
      </span>
    );
  });

  // When out of credits, the inline translation slots render NOTHING (so they never strut a row) —
  // the full CreditNotice BLOCK is shown ONCE at the top of the reading pane instead (see below),
  // unified with every other module's credit reminder.
  const renderTranslatedRuns = (runs: SentenceRun[]) => {
    const hasTranslation = runs.some(run => translationByIndex.has(run.globalIndex));
    if (isTranslating && !hasTranslation) {
      return <span className="block w-full text-center truncate animate-pulse text-[10px] font-mono text-zinc-500 uppercase">Decoding_Translation…</span>;
    }
    if (creditTier && !hasTranslation) return null;
    if (translationError && !hasTranslation) {
      return <span className="text-[10px] font-mono text-neon-red/80 uppercase">{translationError}</span>;
    }
    return runs.map((run, idx) => {
      const isActive = autoScroll && run.globalIndex === activeSentenceIndex;
      const translatedText = translationByIndex.get(run.globalIndex) || '';
      const translatedSentences = splitIntoSentences(translatedText);
      const translatedParts = translatedSentences.length
        ? translatedSentences
        : (translatedText.trim() ? [translatedText] : ['']);
      const positionedRefs = isIndexChapter ? [] : positionedFootnoteRefsForText(run.text);
      const leadingNoteRef = isNotesChapter ? leadingNoteRefForText(run.text) : null;
      // Match the original's italic/bold so the translation reads as the same quote.
      const emphasisWrapper = wholeSentenceEmphasisWrapper(run.text);
      const refsForTranslatedPart = (partIndex: number): FootnoteRef[] =>
        positionedRefs.filter(ref =>
          Math.min(ref.sentenceIndex, translatedParts.length - 1) === partIndex
        );
      return (
        <span
          key={`t-${currentTranslationIdentity}-${run.globalIndex}-${idx}-${run.text.slice(0, 8)}`}
          data-source="Translated_Layer"
          data-sentence-index={run.globalIndex}
          className={`transition-all duration-300 px-[2px] ${isActive ? hlStylesFor(settings) : sentenceHoverClass}`}
          onPointerDown={handleSentencePointerDown}
          onClick={(event) => handleSentenceClick(run.globalIndex, event)}
        >
          {translatedParts.map((part, partIndex) => (
            <React.Fragment key={`tp-${partIndex}`}>
              {renderInkableText(
                emphasisWrapper && part.trim() ? `${emphasisWrapper}${part}${emphasisWrapper}` : part,
                run.globalIndex,
                isActive,
                refsForTranslatedPart(partIndex),
                partIndex === 0 ? leadingNoteRef : null,
                { internalNoteLinksAsFootnotes: false, inferBareFootnotes: false, romanMarkersAsReferences: false }
              )}
              {partIndex < translatedParts.length - 1 ? ' ' : ''}
            </React.Fragment>
          ))}{' '}
        </span>
      );
    });
  };

  // Render-runs for a WHOLE paragraph BY INDEX (no structuredSentenceCursor): paragraphData[pIdx].original
  // (marked sentences) and flatSentenceMap's entries for that pIndex are the same splitIntoSentences pass in
  // the same order, so zip them to recover each sentence's globalIndex. Lets a figure render its caption /
  // attribution paragraphs INSIDE the figure box (audio highlight + click + split translation all intact,
  // since the parent renders the nodes with the real machinery) while the body loop skips them.
  const runsForParagraph = (pIdx: number): SentenceRun[] => {
    const marked = paragraphData[pIdx]?.original || [];
    const maps = flatSentenceMap.filter(m => m.pIndex === pIdx);
    return marked.map((text, i) => ({ text, globalIndex: maps[i]?.globalIndex ?? -1 }));
  };
  // FIGURE UNIT association: the publisher sets image + caption + credit in ONE box (source `div.fig_NN`),
  // so render the caption/attribution INSIDE the figure block at the figure's width. Pair each figure with
  // the nearest FOLLOWING caption paragraph (a page marker / blank can intervene) and, after it, a credit
  // paragraph (whole-italic, or a "Photograph/Courtesy/Source…" line). `figConsumed` are then skipped by the
  // body loop so they don't ALSO render full-width below. Only FORWARD pairing (matches the source order;
  // never reorders a caption that sits above its figure — that just renders normally as before).
  // A figure CAPTION opens with the label + a NUMBER ("Figure 1", "Fig. 4.3", "Table 2"). Requiring the
  // number is load-bearing: a CREDIT can also open with the label ("Figure by Max Bennett…", "Photo by…")
  // — without the digit it matched here and got EXCLUDED from isCreditPara, so the credit was never attached
  // to the figure and fell into the body flow outdented (BHI "Figure by Max Bennett" under the triune-brain fig).
  const FIG_UNIT_CAP_RE = /^\s*(figure|fig\.?|table|chart|diagram|plate|exhibit)\s*\d/i;
  const figUnitByFig = new Map<number, { cap: number; attr: number }>();
  const figConsumed = new Set<number>();
  const usableFigPara = (j: number): ParagraphData | null => {
    const p = paragraphData[j];
    return p && !p.figure && !p.table && !p.columns && !p.divider && p.code == null && p.codeTable == null && p.gridTable == null && p.original.length ? p : null;
  };
  const isCreditPara = (p: ParagraphData | null): boolean => {
    if (!p) return false;
    const bare = stripInlineFormatSyntax(p.original.join(' ')).replace(/^\s+/u, '').trim();
    return (!!p.italic || /^\*[^*][\s\S]*\*$/u.test(p.original.join(' ').trim())
      || /^(?:photograph|photo|illustration|image|drawing|diagram|courtesy|source|credit|reprinted|adapted|\u00a9|copyright|figure by|art by|map by|original art)\b/i.test(bare))
      && !FIG_UNIT_CAP_RE.test(bare);
  };
  // A DESCRIPTIVE caption (no "Figure N" prefix — a Part-divider's "Your brain 600 million years ago",
  // source <p class="image_caption">) is a SHORT, single-line, non-terminal fragment; recognise it only
  // when a CREDIT follows, so a real body paragraph after a figure is never mistaken for a caption.
  const isDescriptiveCaption = (p: ParagraphData | null): boolean => {
    if (!p || isCreditPara(p)) return false;
    const bare = stripInlineFormatSyntax(p.original.join(' ')).replace(/^\s+/u, '').trim();
    return bare.length > 0 && bare.length <= 70 && p.original.length <= 1 && !/[.!?]$/u.test(bare.replace(/[)"'\u201d\u2019]$/u, ''));
  };
  for (let i = 0; i < paragraphData.length; i++) {
    if (!paragraphData[i]?.figure) continue;
    let cap = -1;
    // Prefer a "Figure N…" caption in the next 1-2 paragraphs.
    for (const j of [i + 1, i + 2]) { const p = usableFigPara(j); if (p && FIG_UNIT_CAP_RE.test(p.original.join(' '))) { cap = j; break; } }
    // Else CREDIT-ANCHORED: figure -> short descriptive caption -> credit (Part-divider figures, and any
    // book whose figures use descriptive captions). The credit is the reliable anchor.
    if (cap < 0 && isDescriptiveCaption(usableFigPara(i + 1)) && isCreditPara(usableFigPara(i + 2))) cap = i + 1;
    if (cap < 0) {
      // CREDIT-ONLY figure (no caption) — a full illustration whose only text is its credit ("Original art by
      // Mesa Schumacher"). Attach the credit right after the figure so it renders INSIDE the figure box (left-
      // aligned to the figure), not outdented in the body flow.
      const credOnly = isCreditPara(usableFigPara(i + 1)) ? i + 1 : -1;
      if (credOnly >= 0) { figUnitByFig.set(i, { cap: -1, attr: credOnly }); figConsumed.add(credOnly); }
      continue;
    }
    const attr = isCreditPara(usableFigPara(cap + 1)) ? cap + 1 : -1;
    figUnitByFig.set(i, { cap, attr });
    figConsumed.add(cap); if (attr >= 0) figConsumed.add(attr);
  }

  const renderStructuredTextParagraphs = (text: string, tone: 'body' | 'muted' = 'body') => {
    const paragraphs = text.split(/\n\s*\n/).map(p => p.trim()).filter(Boolean);
    return paragraphs.map((paragraph, idx) => {
      const lines = paragraph.split('\n').map(line => line.trim()).filter(Boolean);
      return (
        <div key={`${currentTranslationIdentity}-structured-p-${idx}`} className="w-full space-y-0">
          {lines.map((line, lineIdx) => {
            const runs = buildStructuredRuns(line);
            const spacingClass = paragraphSpacingClassFor(line);
            return (
              <div key={`${currentTranslationIdentity}-structured-p-${idx}-line-${lineIdx}`} className={`w-full ${spacingClass} ${viewMode === 'split' ? 'flex items-start' : ''}`}>
                <p
                  className={`${viewMode === 'split' ? 'w-1/2 pr-3 border-r border-zinc-800/20' : 'w-full p-0'} ${readerTextClass} text-zinc-300 font-medium text-left m-0 break-words min-w-0`}
                  style={structuredParagraphStyleFor(line)}
                >
                  {renderOriginalRuns(runs)}
                </p>
                {viewMode === 'split' && (
                  <p className={`w-1/2 pl-3 ${readerTextClass} text-zinc-300 font-medium text-left m-0`} style={structuredParagraphStyleFor(line)}>
                    {renderTranslatedRuns(runs)}
                  </p>
                )}
              </div>
            );
          })}
        </div>
      );
    });
  };

  const renderStructuredSection = (
    label: string,
    text: string,
    tone: 'principle' | 'interpretation'
  ) => {
    const labelRuns = buildStructuredRuns(label);

    return (
      <section className="space-y-1.5">
        <p className={`${readerTextClass} font-bold text-zinc-100 text-left m-0 p-0`} style={noIndentStyle}>
          {renderOriginalRuns(labelRuns)}
        </p>
        <div className="space-y-0">
          {renderStructuredTextParagraphs(text)}
        </div>
      </section>
    );
  };

  const renderTopicBlock = (block: ReaderTopicBlock, index: number) => {
    const displayHeading = block.headingText.includes('\n')
      ? `${block.number}. ${block.title}`
      : block.headingText;
    const titleRuns = buildStructuredRuns(displayHeading);
    return (
      <article key={`${currentTranslationIdentity}-topic-${block.number}-${index}`} className="space-y-3">
        <header className={`w-full ${viewMode === 'split' ? 'flex items-start' : 'space-y-1'}`}>
          <h4
            className={`${viewMode === 'split' ? 'w-1/2 pr-3 border-r border-zinc-800/20' : 'w-full p-0'} ${readerTextClass} text-zinc-100 font-bold text-left m-0 break-words min-w-0`}
            style={viewMode === 'split' ? noTextIndentStyle : noIndentStyle}
          >
            {renderOriginalRuns(titleRuns, 'text-zinc-100')}
          </h4>
          {viewMode === 'split' && (
            <div className={`w-1/2 pl-3 ${readerTextClass} text-zinc-300 font-medium text-left m-0`} style={noTextIndentStyle}>
              {renderTranslatedRuns(titleRuns)}
            </div>
          )}
        </header>
        <div className="space-y-3">
          {renderStructuredSection(block.principleLabel, block.principle, 'principle')}
          {renderStructuredSection(block.interpretationLabel, block.interpretation, 'interpretation')}
        </div>
      </article>
    );
  };

  const renderStructuredBlock = (block: ReaderBlock, index: number) => {
    if (block.type === 'principle-topic') return renderTopicBlock(block, index);
    return (
      <div key={`${currentTranslationIdentity}-paragraph-${index}`} className="space-y-3">
        {renderStructuredTextParagraphs(block.text, 'muted')}
      </div>
    );
  };

  const renderStructuredPage = (page: ReaderPage) => {
    structuredSentenceCursor = 0;
    return (
      <div className={`w-full flex ${viewMode === 'split' ? '' : 'justify-center'}`}>
        <div className={`${viewMode === 'split' ? 'w-full' : 'w-full max-w-3xl'} space-y-4 md:space-y-6 text-left`} style={noIndentStyle}>
          {page.blocks.map(renderStructuredBlock)}
        </div>
      </div>
    );
  };

  return (
    <div className="h-full flex flex-col gap-1.5 md:gap-2 animate-fade-in relative font-sans text-zinc-100 text-left overflow-hidden">
      <audio
        ref={audioRef} 
        src={audioSrc || undefined} 
        onEnded={() => setIsPlaying(false)} 
        onTimeUpdate={handleTimeUpdate}
        onLoadedMetadata={() => {
          if (!audioRef.current) return;
          const d = audioRef.current.duration || 0;
          setDuration(d);
          // Restore the saved playback position so progress isn't lost when returning
          // to this audio after leaving the module (e.g. via a footnote).
          const saved = loadedAudioKeyRef.current ? audioPlaybackPositions.get(loadedAudioKeyRef.current) : undefined;
          if (saved !== undefined && saved > 0.1 && saved < d - 0.1) {
            audioRef.current.currentTime = saved;
            setCurrentTime(saved);
            setPlaybackProgress(d > 0 ? (saved / d) * 100 : 0);
          }
        }}
        onPlay={() => { if(audioRef.current) audioRef.current.playbackRate = playbackRate; }}
        className="hidden"
      />

      {/* Controller Toolbar */}
      <div className="hud-panel !p-1 md:!p-2 flex items-center justify-between shrink-0 w-full gap-2 z-20">
          <div className="hidden md:flex items-center gap-4">
              <div className="flex items-center gap-2 text-fg-hi font-bold tracking-widest uppercase font-mono text-[11px]">
                 <Headphones size={16} className="text-neon-cyan" />
                 <span>Voice_Synth</span>
              </div>
          </div>
          <div className="flex items-center gap-2 md:gap-3 flex-1 md:flex-none justify-between md:justify-end">
              <div className="select-group">
                 <div className="p-1 md:p-1.5 text-zinc-500"><Settings2 size={13} /></div>
                 <NativeSelect value={selectedVoice} onChange={(e) => { setSelectedVoice(e.target.value); lastAudioVoice = e.target.value; setVoicePref(e.target.value); resetAudioState(); }} className="bg-transparent text-[10px] md:text-[11px] text-neon-cyan outline-none cursor-pointer font-mono uppercase w-[80px] md:w-[112px] bg-void-1">
                    {VOICES.map(v => <option key={v.name} value={v.name}>{v.name}</option>)}
                 </NativeSelect>
                 <div className="w-[1px] h-3.5 bg-zinc-700"></div>
                 <div className="p-1 md:p-1.5 text-zinc-500"><Globe size={13} /></div>
                 <NativeSelect value={audioLanguage} onChange={(e) => { setAudioLanguage(e.target.value); lastAudioLanguage = e.target.value; writeStoredValue('audiobook_audio_language', e.target.value); resetAudioState(); }} className="bg-transparent text-[10px] md:text-[11px] text-neon-cyan outline-none font-mono uppercase w-[80px] md:w-[112px] bg-void-1 cursor-pointer">
                    {LANGUAGES.map(lang => <option key={lang} value={lang}>{lang}</option>)}
                 </NativeSelect>
              </div>
              <button
                onClick={handleInitiateToggle}
                title={genButton({ generating: isGenerating, pending: readPartial ? 1 : 0, resultExists: hasInitiated }).title}
                className={`btn-action !min-h-0 ${isGenerating ? 'btn-stop' : 'btn-go'}`}
              >
                 {isGenerating ? <Square size={13} fill="currentColor" /> : readPartial ? <Play size={13} fill="currentColor" /> : hasInitiated ? <RefreshCw size={13} /> : <Sparkles size={13} />}
                 {genButton({ generating: isGenerating, pending: readPartial ? 1 : 0, resultExists: hasInitiated }).label}
              </button>
          </div>
      </div>

      {/* Advanced Visualizer Module */}
      <div className={`content-panel rounded-lg p-0 relative overflow-hidden shrink-0 flex flex-col shadow-2xl transition-all duration-300 ease-in-out ${isModuleMinimized ? 'h-[42px] md:h-[50px]' : 'aspect-[2/1] md:aspect-auto md:h-[277px]'}`}>
          {!isModuleMinimized && (
              <div className="flex-1 bg-void-0 w-full flex items-center justify-center overflow-hidden relative group border-b border-zinc-900">
                 {isGenerating ? (
                    <div className="z-20 animate-fade-in"><Loader text={generationProgress} /></div>
                 ) : creditTier ? (
                    <div className="z-20 animate-fade-in"><CreditNotice tier={creditTier} /></div>
                 ) : audioError ? (
                    <div className="z-20 animate-fade-in"><StatusMessage variant="error" title={audioError} action={{ label: 'Retry', onClick: handleInitiateToggle }} /></div>
                 ) : audioSrc ? (
                    <>
                        <div className="absolute inset-0 flex items-center justify-center z-50 pointer-events-none isolate">
                            <div className="relative max-w-[90%] px-8 py-4 overflow-hidden">
                                <span className="content-font font-black text-neon-red uppercase italic flex items-center gap-4 justify-center text-center leading-tight whitespace-nowrap" style={{ fontSize: 'clamp(10px, 2.5vw, 16px)', letterSpacing: '0.2em' }}>
                                    <div className="w-3 h-3 rounded-full bg-neon-red shadow-glow-red animate-pulse shrink-0"></div>
                                    {chapter.title} — PG.{String(currentPage + 1).padStart(2,'0')}
                                </span>
                            </div>
                        </div>
                        <canvas ref={canvasRef} width={1800} height={250} className="w-full h-full opacity-100" />
                    </>
                 ) : (
                    <EmptyState icon={Headphones} label="Voice_Core_Idle" />
                 )}
                 <div className="absolute bottom-0 left-0 w-full h-0.5 md:h-1 bg-zinc-900 z-30 group cursor-pointer">
                    <input type="range" min="0" max="100" step="0.01" value={playbackProgress} onChange={handleSeek} disabled={!audioSrc} className="absolute inset-0 w-full h-full opacity-0 cursor-pointer z-40" />
                    <div className="h-full bg-neon-cyan relative transition-none shadow-glow-sm" style={{ width: `${playbackProgress}%` }} />
                 </div>
              </div>
          )}

          <div className={`bg-void-0 p-1 md:p-2 ${isModuleMinimized ? 'h-full' : 'h-[42px] md:h-[50px]'} flex items-center gap-1 overflow-hidden min-w-0`}>
              <div className="flex-1 flex items-center gap-1 min-w-0">
                  <NativeSelect value={playbackRate} onChange={(e) => setPlaybackRate(Number(e.target.value))} className="md:hidden bg-void-1 text-[10px] text-neon-cyan font-mono uppercase text-center appearance-none outline-none border border-zinc-800 rounded-sm px-1 py-1 w-[44px] shrink-0">{RATES.map(s => <option key={s} value={s}>{s.toFixed(2)}x</option>)}</NativeSelect>
                  <span className="md:hidden text-[8px] font-mono text-zinc-600 shrink-0">{formatTime(currentTime)}/{formatTime(duration)}</span>
                  <div className="hidden md:flex items-center gap-3 text-[10px] font-mono uppercase overflow-hidden">
                       {RATES.map(s => (
                         <button key={s} onClick={() => setPlaybackRate(s)} className={`transition-colors font-mono ${playbackRate === s ? 'text-neon-cyan font-bold underline underline-offset-4' : 'text-zinc-600 hover:text-zinc-400'}`}>{s.toFixed(2)}x</button>
                       ))}
                  </div>
              </div>
              <div className="flex items-center justify-center gap-2 md:gap-5 shrink-0">
                  <button aria-label="Rewind 15 seconds" onClick={() => { if(audioRef.current) audioRef.current.currentTime -= 15; }} disabled={!audioSrc} className="p-1 md:p-1.5 !min-h-0 aspect-square text-zinc-500 hover:text-neon-cyan transition hover:bg-zinc-900 rounded-full disabled:opacity-30 active:scale-90"><RotateCcw size={14} /></button>
                  <button aria-label="Play or pause" onClick={togglePlay} disabled={!audioSrc} className={`w-7 h-7 md:w-8 md:h-8 !min-h-0 rounded-full flex items-center justify-center border-2 shrink-0 transition-transform active:scale-95 ${isPlaying ? 'bg-transparent border-neon-cyan text-neon-cyan shadow-glow-cyan' : 'bg-neon-cyan border-neon-cyan text-[var(--on-accent)] shadow-glow-press hover:scale-105'}`}>
                    {isPlaying ? <Pause size={14} fill="currentColor" /> : <Play size={14} fill="currentColor" className="ml-0.5" />}
                  </button>
                  <button aria-label="Forward 15 seconds" onClick={() => { if(audioRef.current) audioRef.current.currentTime += 15; }} disabled={!audioSrc} className="p-1 md:p-1.5 !min-h-0 aspect-square text-zinc-500 hover:text-neon-cyan transition hover:bg-zinc-900 rounded-full disabled:opacity-30 active:scale-90"><RotateCw size={14} /></button>
              </div>
              <div className="flex-1 flex items-center justify-end gap-0.5 md:gap-2 min-w-0">
                  <span className="hidden md:inline text-[10px] font-mono text-zinc-600 shrink-0">{formatTime(currentTime)}/{formatTime(duration)}</span>
                  <a aria-label="Export audio" title="Export" href={audioSrc || '#'} download={`Voice-${audioLanguage}-${chapterFileLabel(chapter, allChapters)}-pg${currentPage + 1}-${selectedVoice.toUpperCase()}.wav`} className={`p-1 md:p-2 !min-h-0 aspect-square text-zinc-600 transition rounded-full shrink-0 active:scale-90 ${audioSrc ? 'hover:text-neon-cyan hover:bg-zinc-900' : 'opacity-30'}`} onClick={async (e) => { e.preventDefault(); if (!audioSrc) return; const b = await fetch(audioSrc).then(r => r.blob()); await exportBlob(b, `Voice-${audioLanguage}-${chapterFileLabel(chapter, allChapters)}-pg${currentPage + 1}-${selectedVoice.toUpperCase()}.wav`); }}><Download size={14} /></a>
                  <button onClick={async () => { if (!audioSrc) return; const r = await fetch(audioSrc); const b = await r.blob(); const fn = `Voice-${audioLanguage}-${chapterFileLabel(chapter, allChapters)}-pg${currentPage + 1}-${selectedVoice.toUpperCase()}.wav`; shareFile(b, fn, `${chapter.title} - Page ${currentPage + 1}`); }} disabled={!audioSrc} className={`p-1 md:p-2 !min-h-0 aspect-square text-zinc-600 transition rounded-full shrink-0 active:scale-90 ${audioSrc ? 'hover:text-neon-cyan hover:bg-zinc-900' : 'opacity-30'}`} title="Share"><Share2 size={14} /></button>
                  <button aria-label="Minimize or maximize player" onClick={() => {
                    const nextMinimized = !isModuleMinimized;
                    setIsModuleMinimized(nextMinimized);
                    lastVoiceSynthMinimized = nextMinimized;
                    writeStoredValue('voice_synth_player_minimized', String(nextMinimized));
                  }} className="p-1 md:p-2 !min-h-0 aspect-square text-zinc-600 hover:text-neon-cyan transition rounded-full bg-zinc-900/50 shrink-0 active:scale-90 flex items-center justify-center">{isModuleMinimized ? <Maximize2 size={14} /> : <Minimize2 size={14} />}</button>
              </div>
          </div>
      </div>

      {isLoadingText ? (
        <div className="flex-1 flex items-center justify-center min-h-[200px]">
           <Loader text="DECODING_TEXT_BLOCK..." />
        </div>
      ) : sourceError ? (
        <div className="flex-1 flex items-center justify-center min-h-[220px] rounded-sm border border-neon-red/30 bg-void-1 px-6">
          <StatusMessage variant="error" title="Source required" sub={sourceError} />
        </div>
      ) : (
        <>
           {/* Reader Mode Controls */}
           <div className="flex shrink-0 border border-zinc-800 bg-void-1/90 backdrop-blur-md rounded-sm z-10 w-full flex-col overflow-hidden">
              <div className="flex items-center justify-between p-1.5 md:p-2 gap-1">
                   <div className="flex items-center gap-1 md:gap-2">
                      <button aria-label="Previous page" onClick={() => changePage(false)} disabled={!canGoPrevious} className="flex items-center justify-center w-7 h-7 md:w-8 md:h-8 !min-h-0 rounded-sm bg-zinc-900 border border-zinc-800 hover:border-neon-cyan text-zinc-400 disabled:opacity-30 transition-all"><ChevronLeft size={14} /></button>
                      <h3 className="text-[9px] md:text-[10px] font-bold text-neon-cyan font-tech uppercase tracking-widest px-2 md:px-4 flex items-center gap-2">
                        <span>PG.{String(currentPage + 1).padStart(2,'0')}</span>
                        {currentReaderPage?.label && <span className="hidden sm:inline text-zinc-600">{currentReaderPage.label}</span>}
                      </h3>
                      <button aria-label="Next page" onClick={() => changePage(true)} disabled={!canGoNext} className="flex items-center justify-center w-7 h-7 md:w-8 md:h-8 !min-h-0 rounded-sm bg-zinc-900 border border-zinc-800 hover:border-neon-cyan text-zinc-400 disabled:opacity-30 transition-all"><ChevronRight size={14} /></button>
                  </div>
                  <div className="flex items-center gap-1 md:gap-2">
                      <button onClick={() => {
                        const nextMode = viewMode === 'split' ? 'single' : 'split';
                        setViewMode(nextMode);
                        lastViewMode = nextMode;
                        writeStoredValue('audiobook_view_mode', nextMode);
                      }} className={`flex items-center gap-1 md:gap-2 w-7 h-7 sm:w-auto sm:h-auto !min-h-0 px-2 md:px-4 py-1 md:py-1.5 rounded-sm text-[9px] md:text-[10px] font-bold font-mono uppercase transition-all justify-center ${viewMode === 'split' ? 'text-neon-cyan bg-neon-cyan/5' : 'text-zinc-500 hover:text-zinc-300'}`}><Columns size={12} /> <span className="hidden sm:inline">SPLIT</span></button>
                      <button onClick={() => {
                        const nextAutoScroll = !autoScroll;
                        setAutoScroll(nextAutoScroll);
                        lastAutoScroll = nextAutoScroll;
                        writeStoredValue('audiobook_auto_scroll', String(nextAutoScroll));
                      }} className={`flex items-center gap-1 md:gap-2 w-7 h-7 sm:w-auto sm:h-auto !min-h-0 px-2 md:px-4 py-1 md:py-1.5 rounded-sm text-[9px] md:text-[10px] font-bold font-mono uppercase transition-all justify-center ${autoScroll ? 'text-neon-cyan bg-neon-cyan/5' : 'text-zinc-500 hover:text-zinc-300'}`}><Eye size={12} /> <span className="hidden sm:inline">SYNC</span></button>
                   </div>
              </div>
          </div>

          <div className="flex-1 overflow-hidden rounded-sm border border-zinc-800 bg-void-1 relative flex flex-col hud-border text-left">
             {/* Out-of-credits: a FLOATING CreditNotice over the TRANSLATED (right) half — vertically
                 centered, doesn't push content or strut rows. pointer-events-none lets the reader
                 scroll/select behind it; the block itself stays interactive. Single view → centered. */}
             {creditTier && (
               <div className={`absolute inset-y-0 z-30 flex items-center justify-center px-3 pointer-events-none animate-fade-in ${viewMode === 'split' ? 'right-0 w-1/2' : 'inset-x-0'}`}>
                 <div className="pointer-events-auto w-full max-w-md">
                   <CreditNotice tier={creditTier} />
                 </div>
               </div>
             )}
             <div ref={readerScrollRef} data-reader-zone="" className="flex-1 overflow-y-auto custom-scrollbar p-3 md:p-6 space-y-0 pb-32 content-font select-text [-webkit-user-select:text] [-webkit-touch-callout:none]">
                {/* Zero-height, always-present probe with the EXACT text-column width + font — computePageTargetSize
                    measures THIS instead of the per-line divs, which are absent before render and can be a
                    transient narrow width mid-render (→ a broken 160-page count that then sticks). */}
                <div data-reader-measure="" aria-hidden="true" className={`${viewMode === 'split' ? 'w-1/2' : 'w-full max-w-3xl'} ${TEXT_SIZES[settings.textSize]} ${LINE_HEIGHTS[settings.lineHeight]} ${LETTER_SPACINGS[settings.letterSpacing]}`} style={{ height: 0, overflow: 'hidden' }} />
                {isStructuredPage && currentReaderPage ? renderStructuredPage(currentReaderPage) : isIndexChapter && !!currentReaderPage?.text?.includes(String.fromCharCode(0xE017)) ? (() => {
                  // A two-column index rendered with a CSS GRID: the source's left column is the first
                  // half of the (column-major) entries, the right column the second half. In split view
                  // the grid has 4 columns — original-left, original-right | translation-left,
                  // translation-right — so each entry-row shares ONE grid row track: its height is the
                  // max of its cells, forcing original and its translation onto the SAME row (per-entry
                  // alignment) while ORIGINAL stays in the left window and TRANSLATION in the right.
                  // Single-window: 2 columns (original only). Reading order stays column-major.
                  const N = paragraphData.length;
                  const mid = Math.ceil(N / 2);
                  const split = viewMode === 'split';
                  const renderCell = (pIdx: number, translated: boolean, rightWindowStart: boolean): React.ReactNode => {
                    if (pIdx >= N) return <div key={`c-${translated}-${pIdx}`} />;
                    const para = paragraphData[pIdx];
                    // A decorative divider (epigraph/section rule) is full-width content with no sentences —
                    // render the thin grey line in its cell too, so split/two-column view shows it instead of
                    // dropping it as an empty cell (the same line the single-window flow draws).
                    if (para.divider) return <div key={`c-${translated}-${pIdx}`} className="flex justify-center my-6"><span className={para.dividerDouble ? "block h-1 w-full border-t border-b border-zinc-500/60" : "block h-px w-full bg-zinc-500/60"} /></div>;
                    if (!para.original.length) return <div key={`c-${translated}-${pIdx}`} />;
                    const isHeadingRole = para.role === 'heading';
                    const tierPad = para.indent && !isHeadingRole ? (para.indent / 4) * 1.5 : 0;
                    const lineRuns = paragraphLineRunsFor(pIdx, para.original);
                    return (
                      <div
                        key={`c-${translated}-${pIdx}`}
                        className={`${TEXT_SIZES[settings.textSize]} ${LINE_HEIGHTS[settings.lineHeight]} ${LETTER_SPACINGS[settings.letterSpacing]} ${isHeadingRole ? 'text-zinc-100 font-bold' : 'text-zinc-300 font-medium'} break-words min-w-0 ${rightWindowStart ? 'border-l border-zinc-800/20 pl-3 md:pl-5' : ''}`}
                        style={{ paddingLeft: `${tierPad}em`, fontSize: sizeEmPx(para.sizeEm) }}
                      >
                        {lineRuns.map((line, li) => (
                          <div key={li} style={isHeadingRole ? undefined : { textIndent: '-1em', paddingLeft: '1em' }}>
                            {line.map(({ sentence, sIdx, globalIndex }) => {
                              const active = autoScroll && globalIndex === activeSentenceIndex;
                              const cls = `transition-all duration-300 px-[2px] ${active ? hlStylesFor(settings) : sentenceHoverClass}`;
                              if (translated) {
                                const t = translationByIndex.get(globalIndex) || '';
                                return <span key={sIdx} data-source="Translated_Layer" data-sentence-index={globalIndex} className={cls} onPointerDown={handleSentencePointerDown} onClick={(e) => handleSentenceClick(globalIndex, e)}>{t ? renderInkableText(t, globalIndex, active) : ''}{' '}</span>;
                              }
                              return <span key={sIdx} id={globalIndex >= 0 ? `original-sent-${globalIndex}` : undefined} data-source="Original_Layer" data-sentence-index={globalIndex} className={cls} onPointerDown={handleSentencePointerDown} onClick={(e) => handleSentenceClick(globalIndex, e)}>{renderInkableText(sentence, globalIndex, active)}{' '}</span>;
                            })}
                          </div>
                        ))}
                      </div>
                    );
                  };
                  return (
                    <div
                      className={split ? 'w-full' : 'w-full max-w-3xl mx-auto'}
                      style={{ display: 'grid', gridTemplateColumns: split ? '1fr 1fr 1fr 1fr' : '1fr 1fr', columnGap: '1rem', rowGap: '0.15rem', alignItems: 'start' } as React.CSSProperties}
                    >
                      {Array.from({ length: mid }).map((_, r) => (
                        <React.Fragment key={r}>
                          {renderCell(r, false, false)}
                          {renderCell(mid + r, false, false)}
                          {split && renderCell(r, true, true)}
                          {split && renderCell(mid + r, true, false)}
                        </React.Fragment>
                      ))}
                    </div>
                  );
                })() : (
                <div style={{ display: 'contents' }}>
                {paragraphData.map((para, pIdx) => {
                  // A figure caption / credit that belongs to a figure UNIT is rendered INSIDE its figure
                  // block (at the figure width) — skip it here so it doesn't also render full-width below.
                  if (figConsumed.has(pIdx)) return null;
                  // Does THIS paragraph read as spoken dialogue (a sibling sentence carries a speech verb)?
                  // If so, suppress the standalone-citation italic so a fully-quoted dialogue line
                  // ("Let's thin it up a bit.") stays roman instead of being italicised like an epigraph.
                  // In an EPUB Notes chapter the source ALREADY carries its own italic markup (book/journal
                  // titles as `*…*`, the keyed phrase as an italic hyperlink). The citation-italic heuristic
                  // (looksLikeStandaloneCitation → wrap the whole "standalone citation" in italic) then mis-fires
                  // on a note that reads like a citation ("*[phrase](#note1):* "Rosey's Boyfriend." *The Jetsons,*
                  // …") — it stripInlineMarkupSyntax'es the body, DESTROYING the phrase-key link and bleeding
                  // italic across the roman note text. EPUB source markup is authoritative, so suppress the
                  // auto-italic there and render each note verbatim per its own `*…*`/link markup.
                  // Same fabrication hits a PDF phrase-keyed note: its first entry ("just like one of the
                  // family": "Rosey's Boyfriend."…) reads like a standalone citation, so the heuristic strips
                  // its leading phrase-key link ([*"phrase"*](#pdfref-pN):) and italicises the roman body.
                  // Suppress whenever a Notes paragraph LEADS with a keyed-phrase link (EPUB or PDF) — that
                  // link markup is authoritative; a numeric endnote leads with a number, not a link, so it
                  // is unaffected.
                  const _leadsPhraseKeyLink = isNotesChapter && /^\s*\*?\[[^\]\n]+\]\(#[^)\n]+\)/u.test((para.original || []).join(' '));
                  const _suppressCitationItalic = PARAGRAPH_SPEECH_RE.test((para.original || []).join(' ')) || (isNotesChapter && isEpubSource) || _leadsPhraseKeyLink;
                  // A decorative horizontal rule from the source (epigraph/section divider): a thin centred
                  // line in the attribution grey, with room above and below so it reads as a content break.
                  if (para.divider) {
                    // A divider HUGS the epigraph it brackets and gives the body room (source: rule→quote ~16px,
                    // attribution→rule ~8px, rule→body ~30px). Detect top vs bottom by which side the block-quote
                    // is on: a TOP rule (quote follows) → room above (body), tight below; a BOTTOM rule (epigraph
                    // precedes) → tight above (attribution), room below. (-mt cancels the attribution's margin.)
                    const prevBq = !!paragraphData[pIdx - 1]?.blockQuote;
                    const nextBq = !!paragraphData[pIdx + 1]?.blockQuote;
                    // OUTSIDE (rule↔body) ≈ mt-5/mb-5 (~20px, source ~15.7pt); INSIDE (rule↔quote/attribution)
                    // ≈ mt-1/mb-1 (~4px, source ~3pt). The attribution's inner 'block' segment carries an mb-4
                    // that would push the rule ~18px below the text; the attribution line div zeroes it
                    // ([&_span.block]:!mb-0) so the rule lands ~4px under the actual attribution glyphs.
                    const prevHd = paragraphData[pIdx - 1]?.role === 'heading';
                    const nextHd = paragraphData[pIdx + 1]?.role === 'heading';
                    // "Attribution above" — an epigraph credit ("—— MATTHEW 10:26") that the rule must hug
                    // (mt-1). PDF attributions are right-aligned lines, NOT block-quotes (prevBq=false), so key
                    // off the em-dash lead-in (robust to footnote markers / trailing years, which defeat
                    // looksLikeAttributionLine) after stripping leading sentinels/quotes.
                    const prevAttr = /^[\s -"'“‘]*(?:——|—|–|--)\s*\S/u.test((paragraphData[pIdx - 1]?.original || []).join(' '));
                    // Compute the rule's top and bottom margins INDEPENDENTLY from what sits above vs below —
                    // so "attribution above" always hugs (mt-1), even when a heading follows (an epigraph
                    // whose next block is a chapter/section head). A heading neighbour hugs tight (mt-2/mb-2,
                    // the deck bracket), a block-quote hugs (attribution/quote side), body keeps room (5).
                    const mt = prevHd ? 'mt-2' : (prevBq || prevAttr) ? 'mt-1' : nextHd ? 'mt-6' : 'mt-5';
                    const mb = nextHd ? 'mb-2' : prevHd ? 'mb-6' : nextBq ? 'mb-1' : 'mb-5';
                    const dm = `${mt} ${mb}`;
                    // A DOUBLE rule (chapter deck bracket) draws two close parallel lines (source: two ~0.75pt
                    // lines ~2pt apart) via a top+bottom border on a 2px box; a single rule is one thin line.
                    const ruleCls = (extra = '') => para.dividerDouble
                      ? `block h-1 w-full ${extra} border-t border-b border-zinc-500/60`
                      : `block h-px w-full ${extra} bg-zinc-500/60`;
                    // Split view: a SEPARATE rule inside each layer (original left, translation right) with the
                    // centre gutter between them — never one line spanning both windows. Single view: a rule
                    // that scales to the text-column width, not a fixed length.
                    return viewMode === 'split' ? (
                      <div key={`div-${pIdx}`} className={`w-full flex ${dm} items-center`}>
                        <div className="w-1/2 pr-3 border-r border-zinc-800/20"><span className={ruleCls()} /></div>
                        <div className="w-1/2 pl-3"><span className={ruleCls()} /></div>
                      </div>
                    ) : (
                      <div key={`div-${pIdx}`} className={`w-full flex justify-center ${dm}`}><span className={ruleCls('max-w-3xl')} /></div>
                    );
                  }
                  // An extracted PDF figure — inline image loaded from the cache.
                  if (para.figure) {
                    // The figure's number + name live in its caption (the manifest has neither); the caption is
                    // the adjacent paragraph — prefer the one AFTER the marker, else the one before, and only if
                    // it actually reads like a figure caption. chapterLabel prefixes the saved translation's name.
                    const chapterLabel = chapterFileLabel(chapter, allChapters);
                    const capRe = /^\s*(figure|fig\.?|table|chart|diagram|plate|exhibit)\b/i;
                    // Scan the few paragraphs on either side (a page marker or a stray blank can sit between the
                    // image and its caption), taking the nearest one that reads like a figure caption.
                    const capText = (j: number) => paragraphData[j]?.original.join(' ') || '';
                    const caption = [pIdx + 1, pIdx + 2, pIdx - 1, pIdx + 3]
                      .map(capText).find(t => capRe.test(t)) || '';
                    // Render the caption + credit that belong to THIS figure inside the figure box (the body
                    // loop skips them). Original nodes always; translated nodes only in split view (they read
                    // translationByIndex, which the page translation pass fills for these sentences' indices).
                    const _unit = figUnitByFig.get(pIdx);
                    const _split = viewMode === 'split';
                    const capOrig = _unit && _unit.cap >= 0 ? renderOriginalRuns(runsForParagraph(_unit.cap)) : undefined;
                    const capTrans = _unit && _unit.cap >= 0 && _split ? renderTranslatedRuns(runsForParagraph(_unit.cap)) : undefined;
                    const attrOrig = _unit && _unit.attr >= 0 ? renderOriginalRuns(runsForParagraph(_unit.attr)) : undefined;
                    const attrTrans = _unit && _unit.attr >= 0 && _split ? renderTranslatedRuns(runsForParagraph(_unit.attr)) : undefined;
                    return <PdfFigureBlock key={`fig-${pIdx}`} figId={para.figure.id} bookId={bookId} bookTitle={bookTitle} meta={fileContext.pdfFigures?.find(f => f.id === para.figure!.id)} split={_split} targetLang={settings.targetLanguage} chapterLabel={chapterLabel} caption={caption} captionOrig={capOrig} captionTrans={capTrans} attribOrig={attrOrig} attribTrans={attrTrans} captionFontPx={Math.round(bodyPx * 0.9)} captionTextClass={TEXT_SIZES[settings.textSize]} />;
                  }
                  // A row-major DATA TABLE (ditto/numeric frequency table). Each token is absolutely
                  // positioned at its source x-fraction so every column aligns exactly as the original —
                  // the ditto marks sit under the words they repeat, numbers line up, nothing is mashed
                  // into one cell (the two-column-cut bug this replaces). In split view the right pane shows
                  // the same grid with WORD tokens translated and numbers/dittos kept verbatim (a data
                  // table's numbers are universal; only its descriptive words carry meaning).
                  if (para.codeTable) {
                    // A 2-column label|content table: bold label column + verbatim pre-wrap content column,
                    // striped rows, bordered panel. Split view: original grid (left) | translated grid (right).
                    const lcGrid = (translated: boolean) => (
                      <div className={`${TEXT_SIZES[settings.textSize]} ${LINE_HEIGHTS[settings.lineHeight]} ${LETTER_SPACINGS[settings.letterSpacing]} border border-zinc-700/50 rounded-md overflow-hidden`}>
                        {para.codeTable!.rows.map((row, r) => {
                          const labelTxt = (translated && translationByIndex.get(row.labelGi)) || row.label;
                          const contentTxt = (translated && translationByIndex.get(row.contentGi)) || row.content;
                          return (
                            <div key={r} className={`flex gap-3 md:gap-4 px-3 md:px-4 py-3 ${r % 2 ? 'bg-zinc-900/40' : ''} ${r > 0 ? 'border-t border-zinc-800/40' : ''}`}>
                              <div className="w-24 md:w-32 shrink-0 font-bold text-zinc-100">{labelTxt}</div>
                              <div className="flex-1 whitespace-pre-wrap break-words text-zinc-300 min-w-0">{contentTxt}</div>
                            </div>
                          );
                        })}
                      </div>
                    );
                    if (viewMode === 'split') {
                      return (
                        <div key={`lct-${pIdx}`} className="w-full flex items-start my-4">
                          <div className="w-1/2 pr-3 border-r border-zinc-800/20">{lcGrid(false)}</div>
                          <div className="w-1/2 pl-3">{lcGrid(true)}</div>
                        </div>
                      );
                    }
                    return <div key={`lct-${pIdx}`} className="w-full max-w-3xl mx-auto my-4">{lcGrid(false)}</div>;
                  }
                  if (para.gridTable) {
                    // Rendered as a real HTML <table> (table-layout:auto): columns size to CONTENT and the table
                    // SHRINKS to fit (occupying less width like the source design), wrapping long cells — which a
                    // CSS grid's even `fr` columns can't do. rowspan/colspan are native (Epoch merged cells). A
                    // cell whose source top border was suppressed (border-top:none continuation) drops its top rule
                    // so two paragraphs read as ONE cell. SPLIT view is ONE table with a spacer column between the
                    // original and translated halves, so their rows stay height-aligned.
                    const gt = para.gridTable!;
                    const prevIsGrid = !!paragraphData[pIdx - 1]?.gridTable;
                    const nextIsGrid = !!paragraphData[pIdx + 1]?.gridTable;
                    const marginCls = `${prevIsGrid ? 'mt-0' : 'mt-4'} ${nextIsGrid ? 'mb-0' : 'mb-4'}`;
                    const bd = gt.bordered;
                    const BORDER = '1px solid rgb(82 82 91 / 0.5)';
                    const byRow: (typeof gt.cells)[] = Array.from({ length: gt.nrows }, () => [] as typeof gt.cells);
                    for (const c of gt.cells) byRow[c.row]?.push(c);
                    byRow.forEach(rowCells => rowCells.sort((a, b) => a.col - b.col));
                    const cellNode = (cell: typeof gt.cells[0], translated: boolean, key: string) => {
                      // Each source paragraph on its own line. ORIGINAL: renderInkableText parses *italic*/**bold**.
                      // TRANSLATED: each paragraph's OWN translation, wrapped in its whole-emphasis so it inherits
                      // the italic/bold + the paragraph break — matching how prose translations inherit formatting.
                      return (
                        <td key={key} rowSpan={cell.rowspan} colSpan={cell.colspan}
                          className={`${bd ? 'px-2.5 md:px-3 py-2' : 'px-1.5 py-0.5'} align-top break-words ${cell.header ? 'font-bold text-zinc-100' + (bd ? ' bg-zinc-900/40' : '') : 'text-zinc-300'}`}
                          style={{ textAlign: cell.align, ...(bd ? { borderLeft: BORDER, borderRight: BORDER, ...(cell.noTopBorder ? {} : { borderTop: BORDER }) } : {}) }}
                        >{cell.paras.map((p, pi) => {
                          const active = autoScroll && p.gi >= 0 && p.gi === activeSentenceIndex;
                          const inner = translated
                            ? (() => { const emph = wholeSentenceEmphasisWrapper(p.text); const tr = (p.gi >= 0 ? translationByIndex.get(p.gi) : '') || stripInlineFormatSyntax(p.text); return renderInkableText(emph && tr.trim() ? `${emph}${tr}${emph}` : tr, p.gi, active, [], null, { suppressCitationItalic: _suppressCitationItalic }); })()
                            : renderInkableText(p.text, p.gi, active, [], null, { suppressCitationItalic: _suppressCitationItalic });
                          return (
                            <div key={pi} className={`${pi ? 'mt-1.5' : ''} ${active ? hlStylesFor(settings) : (p.gi >= 0 && !translated ? sentenceHoverClass : '')}`}
                              {...(p.gi >= 0 && !translated ? { 'data-sentence-index': p.gi, onClick: (e: React.MouseEvent) => handleSentenceClick(p.gi, e) } : {})}
                            >{inner}</div>
                          );
                        })}</td>
                      );
                    };
                    // Cells draw top/left/right only; the <table> supplies the bottom edge — so a border-top:none
                    // continuation cell has no rule above it (its neighbour above has no bottom rule either).
                    // Font size = the SOURCE table's ratio to body (BHI tables ≈ 0.75×, Singularity 1.0×), applied
                    // over the reader's chosen size — so the table reads at its designed (usually smaller) size.
                    const _fontRatio = gt.fontEm && gt.fontEm > 0.3 && gt.fontEm < 1.4 ? gt.fontEm : 1;
                    // Source column proportions applied to BOTH tables (original & translated) via <colgroup> +
                    // fixed layout → their columns MATCH and reproduce the book's column design (not per-panel auto-fit).
                    const _colFr = gt.colFr && gt.colFr.length === gt.ncols ? gt.colFr : null;
                    const tableStyle: React.CSSProperties = { borderCollapse: 'collapse', tableLayout: _colFr ? 'fixed' : 'auto', ...(_colFr ? { width: '100%' } : {}), fontSize: `${(_fontRatio * (TEXT_SIZE_PX[settings.textSize] || 16)).toFixed(1)}px`, ...(bd ? { borderBottom: BORDER } : {}) };
                    const tblCls = `${LINE_HEIGHTS[settings.lineHeight]} ${LETTER_SPACINGS[settings.letterSpacing]}`;
                    const maxW = gt.widthFrac && gt.widthFrac < 0.98 ? `${(gt.widthFrac * 100).toFixed(1)}%` : '100%';
                    const tableEl = (translated: boolean) => (
                      <table className={tblCls} style={{ ...tableStyle, maxWidth: maxW }}>
                        {_colFr && <colgroup>{_colFr.map((f, i) => <col key={i} style={{ width: `${(f * 100).toFixed(2)}%` }} />)}</colgroup>}
                        <tbody>
                          {byRow.map((rowCells, r) => (
                            <tr key={r}>{rowCells.map(c => cellNode(c, translated, `${translated ? 't' : 'o'}-${r}-${c.col}`))}</tr>
                          ))}
                        </tbody>
                      </table>
                    );
                    // Split view: TWO separate tables, one per half (w-1/2) — a UNIVERSAL split-window design:
                    // ORIGINAL stays in the LEFT window, TRANSLATION in the RIGHT, neither overflowing. Columns are
                    // matched to the source proportions (colFr) on each side; row heights are NOT synced across the
                    // two tables (that would need fragile per-row JS measurement — deliberately avoided).
                    if (viewMode === 'split') {
                      const _ctr = gt.centered ? 'flex justify-center' : '';
                      return (
                        <div key={`gt-${pIdx}`} className={`w-full flex items-start ${marginCls}`}>
                          <div className={`w-1/2 min-w-0 pr-3 border-r border-zinc-800/20 overflow-x-auto ${_ctr}`}>{tableEl(false)}</div>
                          <div className={`w-1/2 min-w-0 pl-3 overflow-x-auto ${_ctr}`}>{tableEl(true)}</div>
                        </div>
                      );
                    }
                    return <div key={`gt-${pIdx}`} className={`w-full max-w-3xl mx-auto ${marginCls} overflow-x-auto ${gt.centered ? 'flex justify-center' : ''}`}>{tableEl(false)}</div>;
                  }
                  if (para.code != null) {
                    // A <pre> code / prompt block: set-off bordered panel, `white-space:pre-wrap` in the
                    // reader's OWN font so the source line breaks/indentation survive without monospace.
                    // Split view: ORIGINAL panel on the left, its TRANSLATION panel on the right (same box).
                    const codeBox = (content: string) => (
                      <div className={`${TEXT_SIZES[settings.textSize]} ${LINE_HEIGHTS[settings.lineHeight]} ${LETTER_SPACINGS[settings.letterSpacing]} text-zinc-300 bg-zinc-900/50 border border-zinc-700/50 rounded-md px-4 py-3 whitespace-pre-wrap break-words`}>
                        {content}
                      </div>
                    );
                    if (viewMode === 'split') {
                      const codeTrans = (para.codeGi != null ? translationByIndex.get(para.codeGi) : '') || '';
                      return (
                        <div key={`code-${pIdx}`} className="w-full flex items-start my-4">
                          <div className="w-1/2 pr-3 border-r border-zinc-800/20">{codeBox(para.code!)}</div>
                          <div className="w-1/2 pl-3">{codeBox(codeTrans || para.code!)}</div>
                        </div>
                      );
                    }
                    return <div key={`code-${pIdx}`} className="w-full max-w-3xl mx-auto my-4">{codeBox(para.code)}</div>;
                  }
                  if (para.table) {
                    const tcls = `${TEXT_SIZES[settings.textSize]} ${LETTER_SPACINGS[settings.letterSpacing]} text-zinc-300 font-medium`;
                    // A table that SPANS PAGES arrives as consecutive `table` paragraphs (one per source
                    // page). Collapse the inter-fragment margin so the fragments read as one continuous
                    // table (no blank band at the page seam), while keeping the normal set-off gap before
                    // the first fragment and after the last.
                    const prevIsTable = !!paragraphData[pIdx - 1]?.table;
                    const nextIsTable = !!paragraphData[pIdx + 1]?.table;
                    const marginCls = `${prevIsTable ? 'mt-0' : 'mt-4'} ${nextIsTable ? 'mb-0' : 'mb-4'}`;
                    // translated=false → the original grid; translated=true → the same positions with each
                    // WORD token replaced by its translation (falling back to the original until it lands),
                    // numbers/dittos untouched. Only word tokens carry a real gi (highlight/click); numbers
                    // and dittos are inert.
                    const tableGrid = (translated: boolean) => (
                      <div className={`w-full ${tcls}`}>
                        {para.table!.rows.map((row, r) => (
                          <div key={r} className="relative w-full" style={{ height: '1.7em' }}>
                            {row.map((tok, ci) => {
                              const active = autoScroll && tok.word && tok.gi === activeSentenceIndex;
                              const content = translated
                                ? (tok.word ? (translationByIndex.get(tok.gi) || tok.text) : tok.text)
                                : renderInkableText(tok.text, tok.gi, active, [], null, { suppressCitationItalic: _suppressCitationItalic });
                              return (
                                <span
                                  key={ci}
                                  {...(tok.word ? { 'data-sentence-index': tok.gi, onClick: (e: React.MouseEvent) => handleSentenceClick(tok.gi, e) } : {})}
                                  className={`absolute whitespace-nowrap px-[1px] transition-all duration-300 ${active ? hlStylesFor(settings) : (tok.word ? sentenceHoverClass : '')}`}
                                  style={{ left: `${(tok.x * 100).toFixed(2)}%`, top: 0 }}
                                >{content}</span>
                              );
                            })}
                          </div>
                        ))}
                      </div>
                    );
                    if (viewMode === 'split') {
                      return (
                        <div key={`tbl-${pIdx}`} className={`w-full flex items-start ${marginCls}`}>
                          <div className="w-1/2 pr-3 border-r border-zinc-800/20">{tableGrid(false)}</div>
                          <div className="w-1/2 pl-3">{tableGrid(true)}</div>
                        </div>
                      );
                    }
                    return <div key={`tbl-${pIdx}`} className={`w-full max-w-3xl mx-auto ${marginCls}`}>{tableGrid(false)}</div>;
                  }
                  // A side-by-side two-column region. Original columns render side by side; in split
                  // view the TRANSLATED columns render in the right half (original-L | original-R ||
                  // translated-L | translated-R). Sentences carry a global index so they highlight
                  // and translate like any other.
                  if (para.columns) {
                    // Two-column block (back-cover bullets|bio, colophon Role:Name). Render with a CSS GRID
                    // sharing row tracks — in split view 4 columns (orig-left, orig-right | trans-left,
                    // trans-right) so each entry-row's height is the max of its cells, forcing the original
                    // and its translation onto the SAME row (per-entry alignment), original in the left
                    // window and translation in the right. Single-window: 2 columns (original only).
                    const colClass = `${TEXT_SIZES[settings.textSize]} ${LINE_HEIGHTS[settings.lineHeight]} ${LETTER_SPACINGS[settings.letterSpacing]} text-zinc-300 font-medium break-words min-w-0`;
                    const left = para.columns.left, right = para.columns.right;
                    const split = viewMode === 'split';
                    const rowCount = Math.max(left.length, right.length);
                    const renderCell = (cp: ColumnPara | undefined, translated: boolean, rightWindowStart: boolean): React.ReactNode => {
                      if (!cp) return <div />;
                      return (
                        <div className={`${colClass} ${rightWindowStart ? 'border-l border-zinc-800/20 pl-3 md:pl-5' : ''}`}>
                          {cp.sentences.map(({ text, gi }) => {
                            const active = autoScroll && gi === activeSentenceIndex;
                            const cls = `transition-all duration-300 px-[2px] ${active ? hlStylesFor(settings) : sentenceHoverClass}`;
                            if (translated) return <span key={gi} data-sentence-index={gi} onClick={(e) => handleSentenceClick(gi, e)} className={cls}>{translationByIndex.get(gi) || ''}{' '}</span>;
                            return <span key={gi} id={`original-sent-${gi}`} data-sentence-index={gi} onClick={(e) => handleSentenceClick(gi, e)} className={cls}>{renderInkableText(text, gi, active, [], null, { suppressCitationItalic: _suppressCitationItalic })}{' '}</span>;
                          })}
                        </div>
                      );
                    };
                    return (
                      <div
                        key={`cols-${pIdx}`}
                        className={split ? 'w-full my-2' : 'w-full max-w-3xl mx-auto my-2'}
                        style={{ display: 'grid', gridTemplateColumns: split ? '1fr 1fr 1fr 1fr' : '1fr 1fr', columnGap: '1rem', rowGap: '0.5rem', alignItems: 'start' } as React.CSSProperties}
                      >
                        {Array.from({ length: rowCount }).map((_, r) => (
                          <React.Fragment key={r}>
                            {renderCell(left[r], false, false)}
                            {renderCell(right[r], false, false)}
                            {split && renderCell(left[r], true, true)}
                            {split && renderCell(right[r], true, false)}
                          </React.Fragment>
                        ))}
                      </div>
                    );
                  }
                  const lineRuns = paragraphLineRunsFor(pIdx, para.original);
                  // Trust the geometry-decided block role (carried from extraction as
                  // para.role) BEFORE any prose heuristic: a 'list' block — a table of
                  // contents, an "also by" list — renders uniformly (body weight, no
                  // first-line indent), instead of letting isPlainSubtitleParagraph bold some
                  // of its entries as if they were section subtitles.
                  const isListRole = para.role === 'list';
                  // Trust the geometry-decided heading role (carried from extraction as U+E013):
                  // a block set in the heading font family renders as a heading (bold, no indent),
                  // regardless of whether a prose wording heuristic recognises it — this is what
                  // styles a notes-section header ("CHAPTER 7: PERIL") the wording rules miss. It is
                  // safe to bold by role because the role is now assigned by FONT FAMILY, so it
                  // covers only genuine headings — epigraphs, quotes, and attributions stay in the
                  // body family and never carry it (the v31 over-bold regression came from a
                  // size-based role that swept those in).
                  // A geometry-tagged 'heading' that is actually a long prose SENTENCE is a
                  // mis-tag — e.g. a drop-cap body paragraph whose decorative initial sits in the
                  // display/heading font family, so the extractor flags its first line as a heading
                  // and the reader merges it into the paragraph. A real heading is short and does
                  // not end in sentence punctuation; a long line ending in "." / "?" / "!" is prose,
                  // so do not render it (bold, no-indent) as a heading.
                  const headingRoleText = para.original.join(' ').replace(/\s+/g, ' ').trim();
                  const isHeadingRole = para.role === 'heading'
                    && !(headingRoleText.length > 90 && /[.!?。！？]["'”’)\]]?$/u.test(headingRoleText));
                  // The first paragraph of a page that pagination split MID-paragraph is a continuation
                  // of the previous page's last paragraph — render it flush (no first-line indent) so it
                  // doesn't read as a spurious new paragraph.
                  const isParagraphContinuation = pIdx === 0 && !!currentReaderPage?.continuesParagraph;
                  // A block-indented paragraph (definition description, block quote — para.indent>0) is a
                  // SET-OFF block: it must NOT also get the body's first-line indent (that stacked a stray
                  // 1.75em textIndent on top of the block's left padding).
                  // A SIZED-UP block (para.sizeEm>1 — a bold sub-head like the Dad-Bot Q&A questions) is
                  // heading-like and must never take the body first-line indent, regardless of the source
                  // geometry (which flips when a sub-head shares a page with a differently-margined section).
                  const isSizedHeadingPara = !!para.sizeEm && para.sizeEm > 1;
                  // A Contents entry that opens with a chapter NUMBER ("[10 THE REVENGE…](href)", no period)
                  // uses a hanging-number layout in the source (negative text-indent + matching margin so the
                  // TITLE aligns while the wider "10"/"11" hang left of the 1-digit numbers). Reproduce it: put
                  // the number in a fixed-width LEFT gutter and align every title at ONE column (tocNumColEm),
                  // so 1- and 2-digit chapters line up at the first letter. Gate on a LONE chapter LINK opening
                  // with a number (an index locator "1984, 42" is not a lone link, so it's never guttered).
                  const _tocRaw = para.original.join(' ').replace(/^[\s\u0000-\u001F\uE000-\uF8FF]+/u, '').trim();
                  const tocNumMarker = isContentsChapter && !isHeadingRole
                    && /^(?:\*\*|\*)?\[\d{1,3}\s+[^\]]+\]\([^)\n]+\)(?:\*\*|\*)?$/u.test(_tocRaw)
                    ? (_tocRaw.match(/^(?:\*\*|\*)?\[(\d{1,3})\s/u)?.[1] || '')
                    : '';
                  const tocNumColEm = 1.6;
                  // PARAGRAPH-level emphasis (for the TRANSLATION to inherit the original's italic/bold): a wholly
                  // italic/bold block — an epigraph or a set-off quote — wraps the WHOLE paragraph in one `*…*`
                  // (or `**…**`) run. Per-SENTENCE detection (wholeSentenceEmphasisWrapper) then fails on a
                  // MULTI-sentence quote (each sentence isn't individually wrapped — the opener has the leading `*`,
                  // the closer the trailing one), so the translated sentences lost the emphasis the original shows
                  // inline. Compute it once from the combined original so every translated sentence can fall back to it.
                  const paraEmphasisWrapper = ((): string => {
                    const c = (para.original ?? []).join(' ').replace(/\[[^\]\n]*\]\([^)\n]*\)/gu, '').trim();
                    if (!c) return '';
                    // WHOLLY bold/italic even across MULTIPLE runs: a multi-line PDF epigraph wraps EACH line
                    // (`*l1* *l2* *l3*`), so a single start/end test misses it. Remove every emphasis run; if no
                    // letters remain (only spaces/punctuation) and there was at least one run, the whole block
                    // is that emphasis. Bold checked first (** is a superset of *).
                    const hasBold = /\*\*[^*]+\*\*|__[^_]+__/u.test(c);
                    if (hasBold && !/[A-Za-zÀ-ɏ]/u.test(c.replace(/\*\*[^*]+\*\*/gu, '').replace(/__[^_]+__/gu, ''))) return '**';
                    const hasItal = /\*[^*]+\*|_[^_]+_/u.test(c);
                    if (hasItal && !/[A-Za-zÀ-ɏ]/u.test(c.replace(/\*[^*]+\*/gu, '').replace(/_[^_]+_/gu, ''))) return '*';
                    return '';
                  })();
                  // A FIGURE / TABLE caption ("Figure 1-3. …", "Table 2. …") is a complete set-off unit — give the
                  // body that FOLLOWS it a top gap so the caption reads as attached to its figure, not run into the
                  // prose (they were merged before; the merge fix left them tight). Body-side gap → gated on line 0.
                  const prevCombined = stripInlineFormatSyntax((paragraphData[pIdx - 1]?.original ?? []).join(' ')).replace(/\s+/g, ' ').trim();
                  // …but NOT in a Notes chapter: there a "Figure 2.8: Photograph by…" entry is a figure-CREDIT
                  // ENDNOTE, not a real caption, so it must not push a mt-4 gap onto the following note (BHI's
                  // notes ran with a stray blank line after every figure-credit note).
                  const prevIsFigCaption = !isNotesChapter && /^(?:figure|table|fig\.|plate|exhibit|chart|diagram|scheme|listing)\s+\d/iu.test(prevCombined);
                  // A block-indented paragraph (para.indent>0) normally drops ALL first-line indent. But a SET-OFF
                  // EXTRACT keeps its per-paragraph structure: the source flags a continuation paragraph that carries
                  // a first-line indent (U+E029 → para.firstLineIndented, e.g. `extract_indented` text-indent:1em),
                  // so restore its first-line indent ON TOP of the block padding (bodyBlockPadStyle, spread after).
                  // Positive flag, only on plain body extracts — a blockquote/list/index/dialogue never carries it.
                  const _extractFirstIndent = (para.indent ?? 0) > 0 && !!para.firstLineIndented && !isListRole && !isHeadingRole && !isSizedHeadingPara && !isParagraphContinuation && !tocNumMarker && !para.blockQuote;
                  const paragraphStyle = (isListRole || isHeadingRole || isSizedHeadingPara || isParagraphContinuation || !!tocNumMarker || (para.indent ?? 0) > 0)
                    ? (_extractFirstIndent ? plainParagraphStyleFor(para.original, para.align, para.flushFirstLine) : noTextIndentStyle)
                    : plainParagraphStyleFor(para.original, para.align, para.flushFirstLine);
                  // A short Title-Case line that INTRODUCES an indented set-off block (its next paragraph is
                  // block-indented) is a definition-list TERM, not a section subtitle — keep its own
                  // emphasis (usually italic) instead of bolding it. (e.g. "Agentic AI" above its indented
                  // definition, which isPlainSubtitleParagraph would otherwise promote to a bold heading.)
                  // EXCEPT an ALL-CAPS line ("LIBRARY OF CONGRESS CATALOGING-IN-PUBLICATION DATA" above the
                  // indented CIP fields): that's a SECTION HEADER, never a definition term — a def-term is
                  // Title-Case/has lowercase. Keep it a bold, set-off subtitle even though a list follows.
                  const paraHeaderFlat = stripInlineFormatSyntax(para.original.join(' ')).replace(/\s+/g, ' ').trim();
                  const isAllCapsSectionHeader = para.original.length === 1 && /\p{Lu}/u.test(paraHeaderFlat)
                    && !/\p{Ll}/u.test(paraHeaderFlat) && isPlainSubtitleParagraph(para.original);
                  const introducesIndentedBlock = (paragraphData[pIdx + 1]?.indent || 0) > 0 && !isAllCapsSectionHeader;
                  // An email/memo header field ("From:", "Subject:", …) is regular-weight body text, not a
                  // heading — keep the generic subtitle/heading heuristics from bolding "From: Elon Musk".
                  const isEmailHeader = isEmailHeaderLine(para.original);
                  // The body that follows an email/memo header block is set off from it by a blank line
                  // in the source (the header fields stack tight, then a gap, then the message). The
                  // reader otherwise separates prose paragraphs by first-line indent alone, so add an
                  // explicit top margin to reinstate that blank line on the first body paragraph.
                  const followsEmailHeader = !isEmailHeader && pIdx > 0
                    && isEmailHeaderLine(paragraphData[pIdx - 1]?.original || []);
                  // A sign-off / signature block at the end of a foreword or letter — the author's name, a
                  // dateline and a place ("Peter Thiel" / "January 6, 2020" / "Los Angeles") — stacks as tight,
                  // regular-weight lines in the source. Two of them ("Peter Thiel", "Los Angeles") are two
                  // capitalised words, which isPlainSubtitleParagraph would otherwise promote to bold section
                  // subtitles with a big gap. Detect the block so it renders un-bold and tight, set off from the
                  // body only above its first line. (A genuine name heading keeps para.role==='heading'.)
                  const paraSignatureText = para.original.length === 1
                    ? stripInlineFormatSyntax(para.original[0]).replace(/\s+/g, ' ').trim() : '';
                  const isSignatureLine = !isHeadingRole && !isAllCapsSectionHeader && !!paraSignatureText && looksLikeSignatureLine(paraSignatureText);
                  const prevSigPara = paragraphData[pIdx - 1];
                  const prevIsSignatureLine = !!prevSigPara && prevSigPara.original?.length === 1
                    && looksLikeSignatureLine(stripInlineFormatSyntax(prevSigPara.original[0]).replace(/\s+/g, ' ').trim());
                  const paragraphTextClass = !isListRole && !isHeadingRole && (introducesIndentedBlock || isEmailHeader)
                    ? 'text-zinc-300 font-medium'
                    : !isListRole && (isHeadingRole || isNotesSectionHeadingParagraph(para.original) || (isPlainSubtitleParagraph(para.original) && !isSignatureLine && para.align !== 'center'))
                    // The CONTENTS heading is NOT bold in either source (EPUB `h1–h6{font-weight:normal}` global
                    // reset, PDF same non-bold font as the entries) — keep it centred + enlarged but un-bold it.
                    ? (isContentsChapter && isHeadingRole ? 'text-zinc-100 font-normal' : 'text-zinc-100 font-bold')
                    : 'text-zinc-300 font-medium';
                  const hasParagraphTranslation = para.original.some((_, sIdx) => {
                    const mapping = flatSentenceMap.find(m => m.pIndex === pIdx && m.sIndex === sIdx);
                    return mapping ? translationByIndex.has(mapping.globalIndex) : false;
                  });
                  const showTranslationPlaceholder = isTranslating && !hasParagraphTranslation;
                  const showTranslationError = (Boolean(translationError) || Boolean(creditTier)) && !hasParagraphTranslation;
                  // Index and table-of-contents entries carry an indent depth (4 non-breaking
                  // spaces per level, captured upstream from the PDF x-position); render it as
                  // left padding.
                  // para.indent (leading NBSP tiers) → left padding. Set for index/list entries AND, from
                  // the PDF geometry, for a body block whose whole text is indented under the margin (a
                  // definition description). para.indent is 0 for ordinary flush prose, so this only ever
                  // pads genuinely-indented blocks.
                  // A true block quote (U+E019: indented on BOTH margins in the source) gets a matching
                  // RIGHT padding so the whole paragraph is narrower than the body, not just left-indented.
                  // INDEX/TOC chapters: the padding goes on the OUTER wrapper (their text div is w-full, so
                  // it insets correctly). A BODY block-indent must NOT use the wrapper (see bodyBlockPadStyle).
                  // CONTENTS alignment: every entry's TITLE sits on ONE column (tocNumColEm) — the same column
                  // the numbered chapters' titles land on via the gutter — so front/back matter aligns with the
                  // chapter titles (the shared source design). Numbered chapters HANG their number, so their own
                  // para.indent is the number position, not the title column; exclude them and take the shallowest
                  // NON-numbered indent as the base. That base renders at tocNumColEm; a genuinely deeper entry
                  // (a nested sub-entry / EPILOGUE) is offset beyond it. This lands BOTH the PDF (front matter
                  // over-indented by tocTiers → pulled back to the column) and the EPUB (front matter shallow →
                  // pushed out to the column) on the same column without flattening real hierarchy.
                  const contentsBaseIndent = isContentsChapter
                    ? (() => {
                        const counts: Record<number, number> = {};
                        for (const p of paragraphData) {
                          if (p.role === 'heading') continue;
                          const t = (p.original?.join(' ') || '').replace(/^[\u0000-\u001F\uE000-\uF8FF\s]+/u, '');
                          if (/^\*{0,2}\[?\**\d{1,3}[.)\s]/u.test(t)) continue; // skip hanging numbered chapters
                          const iv = p.indent ?? 0; counts[iv] = (counts[iv] || 0) + 1;
                        }
                        let best = 0, bestN = -1;
                        for (const k of Object.keys(counts)) { if (counts[+k] > bestN) { bestN = counts[+k]; best = +k; } }
                        return best;
                      })()
                    : 0;
                  const indexIndentStyle = tocNumMarker
                    ? { paddingLeft: `${tocNumColEm}em` }
                    : isContentsChapter && !isHeadingRole
                      ? { paddingLeft: `${(tocNumColEm + Math.max(0, (para.indent ?? 0) - contentsBaseIndent) / 4 * 1.5).toFixed(3)}em` }
                      : isIndexChapter && para.indent && !isHeadingRole
                        ? { paddingLeft: `${(para.indent / 4) * 1.5}em` }
                        : undefined;
                  // A BODY block-indent (definition description / block quote) must pad the TEXT element, not
                  // the outer wrapper: in single view the text is max-w-3xl and CENTRED (wrapper padding is
                  // swallowed by the centring); in split view the wrapper holds BOTH the original and its
                  // translation, so its right padding shrinks the whole row rather than the original's right
                  // edge. Padding the text div insets the paragraph within its OWN column — left AND right —
                  // in both views. Right padding only for a true block quote (U+E019); a left-only definition
                  // description keeps its right edge at the body margin.
                  // In SPLIT view the original text div already carries a pr-2/md:pr-6 (~1.5rem) gutter to the
                  // divider border; an inline paddingRight would OVERRIDE it (1.5em ≈ 1.5rem), leaving the
                  // block quote's right edge equal to the body's — no visible right inset. Fold the gutter in
                  // so the quote sits INSIDE it, matching the left inset. Single view has no gutter (the text
                  // div is max-w-3xl), so a plain em there.
                  // A right-aligned attribution sits flush at the text margin in the source — regardless of how
                  // wide or narrow its quote is (a one-line quote and a long wrapped one both take an attribution
                  // at the same right margin). Its own para.indent reflects only its short right-shifted position,
                  // which the block-quote's symmetric padding would turn into a large right inset, pushing the
                  // credit well inside the margin. Zero it so the attribution hugs the content margin like the source.
                  let effectiveIndent = para.indent ?? 0;
                  if (para.blockQuote && looksLikeAttributionLine(stripInlineFormatSyntax((para.original ?? []).join(' ')).replace(/\s+/g, ' ').trim())) {
                    effectiveIndent = 0;
                  }
                  const blockPadEm = (effectiveIndent / 4) * 1.5;
                  const bodyBlockPadStyle = !isIndexChapter && !isHeadingRole && para.indent
                    ? {
                        paddingLeft: `${blockPadEm}em`,
                        ...(para.blockQuote
                          ? { paddingRight: viewMode === 'split' ? `calc(${blockPadEm}em + 1.5rem)` : `${blockPadEm}em` }
                          // A CENTRED set-off block with a source left margin is inset on BOTH sides (this book's
                          // epigraph `.epic`/`.epicr`: margin-left AND margin-right 1.5em) — mirror the padding so
                          // it narrows symmetrically. In SPLIT view the div's paddingRight ALSO carries the
                          // column gutter (className pr-6), so the block indent must be ADDED to it
                          // (calc(indent + 1.5rem)) — otherwise the 1.5em just re-creates the gutter and the
                          // right inset vanishes (right margin looked narrower than the left).
                          : para.align === 'center'
                          ? { paddingRight: viewMode === 'split' ? `calc(${blockPadEm}em + 1.5rem)` : `${blockPadEm}em` }
                          : {}),
                      }
                    : undefined;
                  // Index HANGING indent: a wrapped multi-locator entry ("agriculture, 15, … 333, 394")
                  // continues on lines that sit DEEPER than the first, like the source's `text-indent:-Xem`
                  // on index entries. Applied to the text element (which wraps): pull the first line back
                  // by `hang` and pad the block by `hang`, so the entry's opening stays at its computed
                  // indent while continuation lines hang under it. Skip the "INDEX" heading.
                  // The index INTRO NOTE ("The page numbers in this index refer…", "Page numbers in italics…")
                  // is PROSE, not an entry: an index entry ends in a page reference (a number/range/locator
                  // link → its stripped tail ends in a digit), the note ends in a WORD. Don't give the note the
                  // entry hanging indent (first line flush, continuations indented) — render it flush.
                  const _idxRaw = stripInlineFormatSyntax(para.original.join(' ')).replace(/\s+/gu, ' ').trim();
                  const _idxTail = _idxRaw.replace(/["'”’)\]\s.!?]+$/u, '');
                  const isIndexIntroNote = isIndexChapter && !isContentsChapter && _idxTail.length > 30 && /\p{L}$/u.test(_idxTail) && /[.!?]["'”’]?$/u.test(_idxRaw);
                  const indexHangStyle: React.CSSProperties | undefined =
                    isIndexChapter && !isContentsChapter && !isHeadingRole && !tocNumMarker && !isIndexIntroNote ? { textIndent: `-${indexHangEm}em`, paddingLeft: `${indexHangEm}em` } : undefined;
                  // A bullet-list item ("• Simon Torrance …") arrives as a plain body paragraph whose
                  // text opens with a bullet glyph — role='list' is reserved for whole list PAGES
                  // (index/TOC), not for individual bullets embedded in prose. The source indents such
                  // items with a HANGING indent: the marker sits in a left gutter and wrapped lines
                  // align under the text, not under the bullet. Reproduce it — pad the block (gutter)
                  // and pull the first line (the bullet) back by the same amount so it hangs.
                  const isBulletParagraph = !isHeadingRole
                    && /^[•‣▪●◦⁃∙○■]/u.test(stripInlineFormatSyntax(para.original.join(' ')).replace(/^[\s ]+/u, ''));
                  const bulletBlockStyle = isBulletParagraph ? { paddingLeft: '1.5em' } : undefined;
                  const bulletHangStyle: React.CSSProperties | undefined =
                    isBulletParagraph ? { textIndent: `-${bulletHangEm}em`, paddingLeft: `${bulletHangEm}em` } : undefined;
                  // A block-indented rule / numbered-list item ("1. …", "IF:", "THEN:") hangs: the marker
                  // or label sits at the block's left margin and wrapped lines align under the text. Gated
                  // on para.indent>0 so it only fires inside a block-indented rule (a normal paragraph that
                  // merely opens with a number isn't caught). Fold the block indent into paddingLeft (a
                  // later paddingLeft in the spread would otherwise override bodyBlockPadStyle's and drop it).
                  // A list item hangs its marker: a block-indented sub-item (para.indent>0) at its tier,
                  // and a top-level item (flush at the margin, para.flushFirstLine — its number aligns with
                  // the body, blockPadEm=0) at the margin. Both keep their marker outdented with wraps
                  // tucked under the text.
                  const isRuleItem = !isHeadingRole && ((para.indent ?? 0) > 0 || !!para.flushFirstLine)
                    && /^(?:IF:|THEN:|\d{1,2}[.)]|(?:[a-z]|[ivxlcdm]{2,7})[.)])(?:\s|$)/u.test(stripInlineFormatSyntax(para.original.join(' ')).replace(/^[\s ]+/u, ''));
                  // In a first-line-indent book, a set-off list "starts" like a paragraph: its top-level
                  // marker sits at the paragraph first-line-indent tier (aligned with the "W" that opens the
                  // preceding paragraph), not flush at the body margin — and the whole item hangs under that,
                  // sub-items nesting one hang deeper. Add the book's first-line-indent (1.75em, the same
                  // value bodyParagraphStyle applies) as a uniform list-start offset so top and sub keep
                  // their geometric gap while the list as a whole aligns with the paragraph indent. A block-
                  // style book (no first-line indent) keeps its lists flush at the margin (offset 0).
                  const listStartOffsetEm = fileContext.sourceFirstLineIndent ? firstLineIndentEm : 0;
                  // A RIGHT-ALIGNED marker gutter (para.rightMarker, U+E020): the source right-tabs the marker
                  // so the dots align while the marker left edges vary by width (roman i./ii./iii./iv.). Render
                  // the marker in a fixed-width right-aligned gutter (below) and pad the body past it, instead of
                  // the normal left-aligned hang. 2.2em fits "viii." etc.
                  const ruleGutterEm = 2.2;
                  const rightMarkerText = isRuleItem && para.rightMarker
                    ? (stripInlineFormatSyntax(para.original.join(' ')).replace(/^[\s ]+/u, '').match(/^(?:IF:|THEN:|\d{1,2}[.)]|(?:[a-z]|[ivxlcdm]{2,7})[.)])/u)?.[0] || '')
                    : '';
                  // A right-aligned roman sub-list is ONE level under its bullet, and must sit CLEARLY right
                  // of it: the bullet renders with its "•" at 0em and body at 1em (bulletHangStyle), so the
                  // roman gutter's LEFT edge (2.5em) clears the bullet body by ~1.5em and its widest markers
                  // ("iii."/"iv.", right-aligned) still start well right of the bullet column — reproducing
                  // the source's ~2.5em marker step / ~3.7em body step past the bullet. NOT the geometry
                  // block-indent (the source's absolute set-in is deep and the extra gutter double-counts);
                  // fixed keeps every page of a page-split list identical.
                  const ruleHangStyle: React.CSSProperties | undefined =
                    !isRuleItem ? undefined
                      : para.rightMarker
                        ? { textIndent: 0, paddingLeft: `calc(2.5em + ${ruleGutterEm}em)` }
                        : { textIndent: `-${listHangEm}em`, paddingLeft: `calc(${blockPadEm}em + ${listHangEm}em + ${listStartOffsetEm}em)` };
                  // A NOTE entry HANGS: the "N" marker sits at the left margin and continuation lines
                  // indent under the citation (the source outdents the marker: marker x=89 < text x=103).
                  // The reader was instead applying its first-line indent inconsistently (some notes flush,
                  // some marker-indented). Give every note entry the same hanging indent so the notes read
                  // as a clean numbered list. Matches a leading "N."/"N)"/"[N]"/roman marker + space.
                  // Test the RAW text, NOT stripInlineFormatSyntax — the latter DELETES the footnote
                  // marker "[25](#pdffn…)" entirely (leaving "For an excellent…"), so the number is gone
                  // and no note ever matched. Match the bracketed-link marker "[N](href)"/"[N]" OR a bare
                  // "N."/"N)" (Sovereign notes).
                  const _noteHead = para.original.join(' ').replace(/^[\s ]+/u, '');
                  const _noteNumericKey = /^["'“]?\s*(?:\[\s*[0-9ivxlcdm]{1,8}\s*\](?:\s*\([^)\n]*\))?|[0-9]{1,3}[.)])/iu.test(_noteHead);
                  // A PHRASE-keyed endnote (e.g. "A Brief History of Intelligence"): the note opens with its
                  // keyed phrase as an italic hyperlink back to the reference — "*[phrase](…#note27):*" or the
                  // figure-credit "[*Figure 1.5*](…#note28):" — NOT a number. It's still a note ENTRY (own
                  // paragraph, TIGHT spacing), so recognise it here; otherwise it fell through to default body
                  // rendering and picked up a first-line indent + uneven content-heuristic gaps (a "Figure N"
                  // credit line matched a citation spacing rule). Since the source `.notes { margin:0;
                  // text-indent:0 }` flushes it (a long phrase can't hang like a number), it renders FLUSH.
                  const _notePhraseKey = !_noteNumericKey && /^\*?\[[^\]\n]+\]\([^)\n]*#[^)\n]+\)/u.test(_noteHead);
                  const isNoteEntry = isNotesChapter && !isHeadingRole && !isNotesSectionHeadingParagraph(para.original)
                    && (_noteNumericKey || _notePhraseKey);
                  // In-chapter footnote entries (a footnote section at the END of a normal chapter, not the
                  // Notes chapter) — same hanging indent as note entries, and reproduced TIGHT: consecutive
                  // footnotes flow like the source's footnote block (measured ~1 line gap, no blank line), with
                  // a set-off only BEFORE the first one (the gap the source puts between body and the section).
                  const isFnEntry = !isHeadingRole && paraStartsFootnoteEntry(para);
                  const prevFnEntry = paraStartsFootnoteEntry(paragraphData[pIdx - 1]);
                  // Note hang = 1.5em: the marker sits at the page margin, the note body/wrap tier one hang
                  // deeper (Elon p242: margin x=72 → wrap x=88.2 = 16.2pt = 1.08× the 15pt body font). The
                  // note renders at the 0.72 size tier, so 1.5em × 0.72 = 1.08 body-units = the printed hang
                  // exactly. (The earlier over-indent was the CONTINUATION first-line indent, not this hang —
                  // fixed via the calculated firstLineIndentEm, which these entries also pick up.)
                  // A continuation block that OPENS a new paragraph follows a sentence-ending block; one that is
                  // just a wrap of the SAME sentence (extraction split a long paragraph) follows a non-terminal
                  // block ("…you can get" → "O2, which gives you combustion"). Only give the FIRST-LINE indent to
                  // the former, else a mid-sentence wrap gets a spurious paragraph indent (Elon fn4 "O2").
                  const _prevContPara = paragraphData[pIdx - 1];
                  const _prevEndsTerminal = !!_prevContPara && /[.!?。！？]["'”’)\]]?$/u.test((_prevContPara.original || []).join(' ').replace(/[^\x20-\x7e。！？”’]/g, '').trim());
                  const notesHangStyle: React.CSSProperties | undefined =
                    (isNoteEntry || isFnEntry)
                      // A note whose SOURCE is flush-left (EPUB `.footnote`/`.notes` with margin-left:0 AND
                      // text-indent:0 — e.g. "A Brief History of Intelligence"'s * footnotes) must render
                      // FLUSH, not with the default marker-hanging indent. Only trust this OUTSIDE a Notes
                      // chapter: normalizeNotesReaderText strips the E01A/indent sentinels there, so
                      // hangingEntry/indent read false even for genuinely-hanging endnotes (Elon .notes_1/2).
                      // A truly-hanging footnote in a non-notes chapter carries E01A (para.hangingEntry) from
                      // the extractor's hang detector (Agentic/Elon p.footnote ml≈-text-indent), so it stays
                      // hanging; only the flush case (no hang, no block indent) goes flush.
                      // Flush when: (a) a PHRASE-keyed Notes endnote (BHI, EPUB *or* PDF) — its `.notes`/source
                      // is flush and a long phrase key can't hang; or (b) a non-Notes-chapter EPUB footnote
                      // whose source is flush (no hang, no indent). NUMERIC endnotes (Singularity `<li>`) keep
                      // the marker-hanging indent.
                      ? ((_notePhraseKey || (isEpubSource && isFnEntry && !isNotesChapter && !para.hangingEntry && !para.indent))
                          ? { textIndent: 0 }
                          : { textIndent: '-1.5em', paddingLeft: '1.5em' })
                      // A multi-paragraph footnote/note CONTINUATION: the source flows it TIGHT within the note's
                      // text column (no blank line) and marks each NEW paragraph with a FIRST-LINE indent (Elon
                      // fn4: wrap x=88, new-para first line x=99 ≈ 1em), not a gap. A wrap keeps no indent.
                      : noteContinuationSet.has(pIdx) ? { paddingLeft: '1.5em', ...(_prevEndsTerminal ? { textIndent: '1em' } : {}) } : undefined;
                  // The Notes chapter's per-chapter section header ("Chapter N. …") is, in the source, an
                  // <h2> (1.29em, bold) whose text is wholly italic (<i>) — so it must render bigger + bold +
                  // italic, not the body-size bold the wording rule alone gives. (normalizeNotesReaderText
                  // strips the size/italic/heading sentinels so its note-grouping detection sees clean text,
                  // so re-apply the styling here.) A NOTE ENTRY is set 0.83em (source .endnotes) — smaller
                  // than body; the sentinel that would carry that is likewise stripped, so size it here too.
                  const isNotesHeading = isNotesSectionHeadingParagraph(para.original);
                  // The per-chapter notes header ("Chapter N.") is bigger + italic in BOTH sources (Sovereign
                  // EPUB .h2a 1.29em bold + <i>; the PDF is the same book) — normalizeNotesReaderText strips the
                  // size/italic sentinels for its detection, so restore them here for PDF and EPUB alike. The
                  // note-BODY 0.83em shrink stays EPUB-only (measured from .endnotes; PDF note size is uncertain).
                  const _notesEpub = fileContext.sourceKind === 'epub';
                  // A note/footnote CONTINUATION renders at its ENTRY's size (propagated via noteContinuationSet)
                  // — an EPUB footnote entry carries a smaller size tier, so the continuations must match it, not
                  // a fixed 0.83 (which left them visibly bigger than the entry). Notes-chapter entries have no
                  // tier (stripped) so they + their continuations fall to the 0.83 default; the header stays 1.25.
                  // An in-chapter footnote (source `<p class="footnote">` ~0.8em) is routed through the EPUB
                  // note-body emit path, which does NOT carry the size tier — so isFnEntry ENTRIES arrive with
                  // no para.sizeEm and rendered BODY-size while their continuations were shrunk → inconsistent.
                  // Shrink the ENTRY too (EPUB), and continuations inherit the ENTRY's size (propagated map);
                  // where no tier survives, both fall to the 0.83 default so the whole footnote is uniform.
                  const notesFaithfulSizeStyle: React.CSSProperties | undefined =
                    isNotesHeading ? { fontSize: sizeEmPx(1.25), fontStyle: 'italic' as const }
                      : _notesEpub && (isFnEntry || isNoteEntry) ? { fontSize: sizeEmPx(para.sizeEm ?? 0.83) }
                      : _notesEpub && noteContinuationSet.has(pIdx) ? { fontSize: sizeEmPx(noteContinuationSet.get(pIdx) ?? 0.83) }
                      // A note CONTINUATION paragraph (BHI `.notes_in`, font-size:0.9em, text-indent:1.5em) —
                      // the 2nd+ paragraph of a multi-paragraph endnote. It carries no phrase key, so it isn't a
                      // note ENTRY, but the WHOLE Notes chapter is set small; without this it reverted to body
                      // size ("Dopamine generates…" jumped a tier). Every non-heading paragraph in an EPUB Notes
                      // chapter is note text → size it to match the entries.
                      : _notesEpub && isNotesChapter && !isHeadingRole ? { fontSize: sizeEmPx(para.sizeEm ?? 0.83) } : undefined;
                  // A hanging-list entry (dialogue speaker turn / CIP field, para.hangingEntry from the
                  // U+E01A sentinel): the label HANGS at the outdent, wrapped lines indent to the tier.
                  // para.indent (the NBSP tier) already gives noTextIndent (drops the 1.75em) + the left
                  // padding via bodyBlockPadStyle; add the matching NEGATIVE text-indent so the first line
                  // (the label) pulls back to the margin while continuations stay at blockPadEm — hanging.
                  const dialogueHangStyle: React.CSSProperties | undefined =
                    para.hangingEntry && !isHeadingRole && blockPadEm > 0 ? { textIndent: `-${blockPadEm}em` } : undefined;
                  // A display block (title page, "also by" list, dedication) keeps its
                  // original right/centre alignment, captured upstream as para.align. A display
                  // block's FIRST line can lose its alignment sentinel upstream (the chapter slice
                  // begins just after it), leaving it left-aligned while the rest of the block
                  // centres. If a short single-line body paragraph directly precedes an aligned
                  // display paragraph, inherit that alignment so the block stays coherent (e.g. a
                  // dedication's opening "To …" line above its centred epigraph).
                  const neighborAlign = paragraphData[pIdx + 1]?.align;
                  const isStrayDisplayLine = !para.role
                    && !para.blockQuote
                    && para.original.length === 1
                    && stripInlineFormatSyntax(para.original.join(' ')).replace(/\s+/g, ' ').trim().length <= 90;
                  // A list item (isRuleItem — opens a numbered/lettered/IF-THEN marker, rendered with a hanging
                  // marker) is LEFT-aligned by construction; it can't also be centered. The geometry's centre
                  // detector false-fires on a SHORT list line whose margins look symmetric (MYCIN "4. The patient
                  // is not a compromised host, and" was tagged centre while its siblings were left), so drop a
                  // spurious centre tag on a rule item.
                  // A rule item (hanging list marker) is left-aligned by construction — never centre it, whether
                  // from its OWN mis-detected centre tag (MYCIN "4.") OR one inherited from a centred neighbour
                  // via isStrayDisplayLine (MYCIN "3." sat next to the mis-centred "4." and inherited it). Suppress
                  // on the FINAL align so both paths are covered.
                  // Only inherit a CENTRE neighbour (a display block whose first line lost its sentinel — a
                  // dedication's "To …" above its centred epigraph). NEVER inherit a RIGHT neighbour: that is
                  // almost always an ATTRIBUTION ("—JOHAN HUIZINGA"), whose right-align must not bleed UP onto
                  // the flush-left epigraph quote above it (Sovereign ch2 opener was right-aligned only in PDF —
                  // the EPUB tags the quote a blockquote so isStrayDisplayLine never fired there).
                  const rawAlign = para.align || (neighborAlign === 'center' && isStrayDisplayLine ? neighborAlign : undefined);
                  // The CONTENTS heading is centred in both sources (EPUB `h2.chapter_number{text-align:center}`,
                  // PDF centred at the page middle). Force-centre it so the shared design's heading matches.
                  // A short TITLE line directly above a CENTRED table is that table's caption — centre it AND
                  // constrain it to the table's width so it sits OVER the (narrower, centred) table, not full-bleed.
                  const _capTbl = paragraphData[pIdx + 1]?.gridTable;
                  const _capText = (para.original || []).join(' ').replace(/[*_~]/gu, '').trim();
                  const _isTableCaption = !isHeadingRole && !isRuleItem && !!_capTbl && _capTbl.centered
                    && _capText.length > 0 && _capText.length < 130 && !/[.!?][)"'”’]?\s*$/u.test(_capText);
                  const cleanParagraphText = stripInlineFormatSyntax((para.original || []).join(' ')).replace(/\s+/g, ' ').trim();
                  // A praise-page CREDIT whose right-align sentinel is missing (Brief History's "—Joseph LeDoux …"
                  // with italic book titles lost its right-align — EPUB emitted E018-flush not E011-right; a PDF
                  // credit can likewise miss the geometry right-attribution tag — while a plain sibling credit
                  // keeps it): it still reads as an attribution line, so recover the right alignment. This routes
                  // it through the SAME source-faithful path as the intact credits (roman + default colour, source
                  // italic on the book titles) instead of the grey-italic house style. Format-agnostic: isPraisePage
                  // already requires a structured (PDF or EPUB) source; gated to a dash-led attribution line with
                  // NO align of its own, so a blurb body (no leading dash) and intact right credits never match.
                  const _isRecoveredPraiseCredit = isPraisePage
                    && !isHeadingRole && !isListRole && !isIndexChapter && !isRuleItem && !rawAlign
                    && looksLikeAttributionLine(cleanParagraphText);
                  const effectiveAlign = _isTableCaption ? 'center' : (isContentsChapter && isHeadingRole) ? 'center' : (isRuleItem && rawAlign === 'center') ? undefined : (_isRecoveredPraiseCredit ? 'right' : rawAlign);
                  const alignStyle: React.CSSProperties | undefined = _isTableCaption
                    ? { textAlign: 'center', maxWidth: `${Math.round((_capTbl!.widthFrac && _capTbl!.widthFrac < 0.98 ? _capTbl!.widthFrac : 0.9) * 100)}%`, marginLeft: 'auto', marginRight: 'auto' }
                    : effectiveAlign ? { textAlign: effectiveAlign } : undefined;
                  const prevParagraph = paragraphData[pIdx - 1];
                  const nextParagraph = paragraphData[pIdx + 1];
                  const cleanPrevParagraphText = stripInlineFormatSyntax((prevParagraph?.original || []).join(' ')).replace(/\s+/g, ' ').trim();
                  const cleanNextParagraphText = stripInlineFormatSyntax((nextParagraph?.original || []).join(' ')).replace(/\s+/g, ' ').trim();
                  const plainRightAttributionSource = isPdfReaderSource
                    || (fileContext.sourceKind === 'epub' && isPraisePage);
                  const rightAlignedCreditCandidate = plainRightAttributionSource
                    && effectiveAlign === 'right'
                    && !isHeadingRole
                    && !isListRole
                    && !isIndexChapter
                    && !isRuleItem
                    && cleanParagraphText.length > 0;
                  const isRightAttributionLead = rightAlignedCreditCandidate && looksLikeAttributionLine(cleanParagraphText);
                  const isRightAttributionContinuation = rightAlignedCreditCandidate
                    && !!prevParagraph
                    && prevParagraph.align === 'right'
                    && looksLikeAttributionLine(cleanPrevParagraphText)
                    && cleanParagraphText.length <= 90;
                  const isSourceFaithfulRightAttribution = isRightAttributionLead || isRightAttributionContinuation;
                  const nextIsRightAttributionContinuation = isRightAttributionLead
                    && !!nextParagraph
                    && nextParagraph.align === 'right'
                    && cleanNextParagraphText.length > 0
                    && cleanNextParagraphText.length <= 90
                    && !looksLikeAttributionLine(cleanNextParagraphText);
                  const isPraiseTextParagraph = isPraisePage
                    && !isHeadingRole
                    && !isListRole
                    && !isIndexChapter;
                  const isPraiseQuoteBody = isPraiseTextParagraph && !isSourceFaithfulRightAttribution;
                  const suppressPraiseBodyItalic = shouldSuppressPraiseBodyItalic(fileContext.sourceKind, isPraiseQuoteBody);
                  const isPdfPraiseTextParagraph = isPdfReaderSource && isPraiseTextParagraph;
                  const praiseTextStyle: React.CSSProperties | undefined = isPdfPraiseTextParagraph
                    ? {
                        lineHeight: 1.2,
                        ...(suppressPraiseBodyItalic ? { fontStyle: 'normal' as const } : {}),
                      }
                    : undefined;
                  // Body-text alignment. 'auto' mirrors the source (justify + hyphenation when the PDF
                  // is justified, else the default left); 'justify'/'left' force it. Never applied to a
                  // heading, list, index, or an explicitly aligned display block.
                  const alignPref = settings.textAlign ?? 'auto';
                  const justifyBody = !isListRole && !isHeadingRole && !isIndexChapter && !effectiveAlign && !isBulletParagraph
                    && !isNotesSectionHeadingParagraph(para.original)
                    && (alignPref === 'justify' || (alignPref === 'auto' && fileContext.sourceJustified === true));
                  const justifyStyle: React.CSSProperties = justifyBody
                    ? ({ textAlign: 'justify', hyphens: 'auto', WebkitHyphens: 'auto', overflowWrap: 'break-word' } as React.CSSProperties)
                    : (alignPref === 'left' && !effectiveAlign ? { textAlign: 'left' } : {});

                  const _plainBody = (
                    <div key={`${currentTranslationIdentity}-plain-p-${pIdx}`} className="w-full space-y-0" style={{ ...bulletBlockStyle, ...indexIndentStyle, ...(isIndexChapter ? { breakInside: 'avoid' } : {}) }}>
                      {lineRuns.map((line, lineIdx) => {
                        const lineText = line.map(run => run.sentence).join(' ');
                        // A heading-role block (U+E013) gets the section-heading spacing directly — the
                        // sentinel is stripped from lineText, so paragraphSpacingClassFor can't see it, and
                        // its text heuristic (isPlainSubtitleParagraph) misses sentence-case/single-word
                        // headings ("You get what you do not want"), leaving them with no blank line above.
                        // A definition-list term that introduces an indented block is not a section
                        // subtitle — don't give it the subtitle's big top margin (an unwanted blank line
                        // above e.g. "Agentic AI").
                        // A set-off quotation / epigraph (U+E019 block quote) is a CONTENT-TYPE change: give it a
                        // clear break above so it doesn't read as continuous body (the source leaves ~2 line-
                        // heights; a first-line-indent book otherwise spaces it like any paragraph). Its
                        // attribution keeps the break BELOW (mb-8 via paragraphSpacingClassFor) so the quote+
                        // credit read as one unit with body space on both sides.
                        // When the source draws a divider around the epigraph, the divider block already
                        // provides the break — don't ALSO add the fallback mt-8/mb-8 (which would double the
                        // gap). Only apply the spacing fallback when there's no adjacent divider.
                        const prevIsDivider = !!paragraphData[pIdx - 1]?.divider;
                        const nextIsDivider = !!paragraphData[pIdx + 1]?.divider;
                        // The mt-8 set-off break belongs at the START of a block-quote run only. When the previous
                        // paragraph is itself a block quote, this one is a CONTINUATION (a wrapped multi-paragraph
                        // quotation, or the items of an indented rule list like MYCIN's "IF: / 1. / 2. / … / THEN:")
                        // — it must flow tight, not open a 32px gap before every item.
                        const prevIsBlockQuote = !!paragraphData[pIdx - 1]?.blockQuote;
                        const prevIsVerse = !!paragraphData[pIdx - 1]?.verse;
                        // A multi-line heading (chapter № / title / deck) is emitted as consecutive heading
                        // paragraphs. The first opens the mt-8 chapter-top break; the rest stack TIGHT under it
                        // (mt-1) so the number/title/deck read as one cohesive heading block, not three gaps.
                        const prevIsHeading = paragraphData[pIdx - 1]?.role === 'heading';
                        // An attribution the SOURCE explicitly centres (this book's epigraph `.epicr`
                        // "—JEREMY BENTHAM, …" is text-align:center, emitted as E010) must stay centred — the
                        // `—CREDIT` content heuristic otherwise force-right-aligns it, unfaithfully. Respect an
                        // explicit centre; a genuinely right/unaligned attribution still right-aligns.
                        const isAttrLine = looksLikeAttributionLine(lineText.replace(/\s+/g, ' ').trim()) && effectiveAlign !== 'center';
                        // The attribution ("—MATTHEW 10:26") is itself inside the block-quote (bq=1), so exclude
                        // it from the mt-8 break — it sits TIGHT under its quote, not a paragraph-gap below it.
                        // When a divider follows the attribution, cancel the attribution segment's own mb-4 with
                        // -mb-4 so only the divider's small top margin (mt-2 ≈ 8px) sets the attribution→rule gap,
                        // matching the source. (Without this the mb-4 stacks on top and reads too wide.)
                        // A bullet list item is never a set-off quotation, even when the extraction flakily tags
                        // some bullets as block quotes (bq alternates across a list) — exclude bullets from the
                        // mt-8 block-quote break so a bulleted list flows tight (single-spaced) like the source
                        // instead of opening a 32px gap before the mis-tagged items.
                        // A demoted INDENTED list-head (an <h2 class="x07-List-Head">-style label too long to
                        // stay a heading, e.g. the MYCIN "THEN: There is suggestive evidence…" clause) keeps the
                        // set-off gap its source margin gives it — a blank line before and after — so it doesn't
                        // run into the sub-list above or the body below. Real headings (isHeadingRole) already
                        // get mt-8/mb-3 above; ordinary paragraphs are unaffected (gated on role=heading+indent).
                        // Source set-off gaps (U+E022 top / U+E027 bottom) read from the block's OWN margins —
                        // e.g. a labelled list's IF: (margin-top) and THEN: (margin-bottom). Gated to a rule-item
                        // LABEL so blockquotes (which also carry E022) keep their own spacing branch below.
                        const _sourceGap = [(isRuleItem && para.setoffAbove && lineIdx === 0) ? 'mt-5' : '', (isRuleItem && para.setoffBelow && lineIdx === 0) ? 'mb-5' : ''].filter(Boolean).join(' ');
                        const praiseRhythm = isPdfPraiseTextParagraph
                          ? sourcePraiseRhythmFor({
                              isAttribution: isSourceFaithfulRightAttribution,
                              isContinuation: isRightAttributionContinuation,
                              hasContinuation: nextIsRightAttributionContinuation,
                              isFirstLine: lineIdx === 0,
                              isLastLine: lineIdx === lineRuns.length - 1,
                            })
                          : undefined;
                        const praiseFontPx = (para.sizeEm || 1) * bodyPx;
                        const praiseSpacingStyle: React.CSSProperties | undefined = praiseRhythm
                          ? {
                              ...(praiseRhythm.marginTopEm ? { marginTop: `${praiseRhythm.marginTopEm * praiseFontPx}px` } : {}),
                              ...(praiseRhythm.marginBottomEm ? { marginBottom: `${praiseRhythm.marginBottomEm * praiseFontPx}px` } : {}),
                            }
                          : undefined;
                        const spacingClass = (_sourceGap ? _sourceGap + ' ' : '') + (prevIsFigCaption && lineIdx === 0 ? 'mt-4 ' : '') + (isListRole ? '' : isHeadingRole ? (prevIsDivider ? 'mt-2 mb-2' : prevIsHeading ? 'mt-1 mb-3' : 'mt-8 mb-3') : isPdfPraiseTextParagraph ? '' : isFnEntry ? (lineIdx === 0 && !prevFnEntry ? 'mt-6' : '') : (isNoteEntry || noteContinuationSet.has(pIdx)) ? '' : (para.verse && lineIdx === 0) ? (prevIsVerse ? 'mt-4' : 'mt-6') : (para.blockQuote && lineIdx === 0 && !isAttrLine && !prevIsBlockQuote && !isBulletParagraph && !isRuleItem) ? (prevIsDivider ? '' : 'mt-4') : (introducesIndentedBlock || isEmailHeader) ? ((para.paraGap && lineIdx === 0) ? 'mt-2' : '') : (followsEmailHeader && lineIdx === 0) ? 'mt-5' : (isAttrLine && nextIsDivider) ? '' : (isSourceFaithfulRightAttribution && nextIsRightAttributionContinuation && lineIdx === lineRuns.length - 1) ? 'mb-1' : (isSourceFaithfulRightAttribution && isRightAttributionContinuation && lineIdx === 0) ? '' : (isSignatureLine && lineIdx === 0) ? (prevIsSignatureLine ? 'mt-1' : 'mt-6') : (effectiveAlign === 'center' && lineIdx === 0) ? (paragraphData[pIdx - 1]?.align === 'center' ? 'mt-1' : 'mt-4') : (isAllCapsSectionHeader && lineIdx === 0) ? 'my-6' : (!para.blockQuote && !para.verse && lineIdx === 0 && (prevIsBlockQuote || prevIsVerse)) ? (prevIsVerse ? 'mt-6' : 'mt-4') : ((para.paraGap && lineIdx === 0) && (paragraphSpacingClassFor(lineText) === '' || paragraphSpacingClassFor(lineText) === 'mt-5') ? 'mt-2'  // a MEASURED source gap (E028) is authoritative — override a spurious citation-rule mt-5 (the           // "Agent … framework components:" section intro matched it) so it stays consistent with the layer           // terms' mt-2; keep genuine bigger psf gaps (subtitle mt-8, notes mt-10) untouched.
                        : (paragraphSpacingClassFor(lineText) || '')));
                        // Single view: the reading column is a max-w-3xl child CENTERED in the w-full row
                        // (justify-center). justify-start pins that 768px child to the page's LEFT edge —
                        // correct ONLY for an index chapter, whose child is w-full (fills, justify moot). Any
                        // NON-index paragraph (body, a rule/list item, a role=list page inside a normal chapter)
                        // MUST stay justify-center or it juts out left of the body column (the MYCIN IF/THEN
                        // block did exactly this).
                        return (
                        <div key={`${currentTranslationIdentity}-plain-p-${pIdx}-line-${lineIdx}`} className={`w-full flex ${spacingClass} ${viewMode === 'split' ? 'items-start' : isIndexChapter ? 'justify-start' : 'justify-center'}`} style={praiseSpacingStyle}>
                          <div
                            lang={justifyBody ? 'en' : undefined}
                            data-reader-text=""
                            className={`${viewMode === 'split' ? 'w-1/2 pr-3 border-r border-zinc-800/20' : isIndexChapter ? 'w-full' : 'w-full max-w-3xl'} ${isAttrLine ? 'text-right' : ''} ${TEXT_SIZES[settings.textSize]} ${nextIsDivider ? '[&_span.block]:!mb-0 [&_span.block]:!mt-0 ' : ''}${isAttrLine && nextIsDivider ? 'leading-tight' : LINE_HEIGHTS[settings.lineHeight]} ${LETTER_SPACINGS[settings.letterSpacing]} ${paragraphTextClass} ${para.dropCap && lineIdx === 0 ? 'epub-drop-cap' : ''} break-words min-w-0`}
                            style={{ ...paragraphStyle, ...bodyBlockPadStyle, ...indexHangStyle, ...bulletHangStyle, ...ruleHangStyle, ...notesHangStyle, ...dialogueHangStyle, ...alignStyle, ...justifyStyle, ...(para.sizeEm ? { fontSize: sizeEmPx(para.sizeEm) } : {}), ...(para.italic ? { fontStyle: 'italic' as const } : {}), ...(para.smallCaps ? { fontVariant: 'small-caps' as const } : {}), ...(para.accentColor ? { color: para.accentColor } : {}), ...(notesFaithfulSizeStyle || {}), ...(praiseTextStyle || {}), ...(isAttrLine ? { textAlign: 'right' as const, ...(para.narrowAttribution ? { paddingRight: viewMode === 'split' ? '7%' : '14%', boxSizing: 'border-box' as const } : {}) } : {}) }}
                          >
                            {line.map(({ sentence, sIdx, globalIndex }, sentInLine) => {
                              const isAudioActive = autoScroll && globalIndex === activeSentenceIndex;
                              // Right-aligned marker gutter: on the paragraph's FIRST sentence, emit the marker in
                              // a fixed-width right-aligned box pulled into the left gutter (dots align) and strip
                              // it from the body so the body left-aligns after the gutter.
                              const renderMarker = lineIdx === 0 && sentInLine === 0 && !!rightMarkerText;
                              // TOC hanging-number gutter: on the entry's FIRST sentence, pull the chapter number
                              // into a fixed-width LEFT gutter and drop it from the link body, so every title
                              // aligns at tocNumColEm regardless of 1- vs 2-digit width. The number lives INSIDE
                              // the link ("[10 THE REVENGE](href)"); lift it out of the brackets, leaving the title
                              // as the clickable link.
                              const renderTocNum = lineIdx === 0 && sentInLine === 0 && !!tocNumMarker;
                              // On a right-marker item, trim leading whitespace from every body sentence so the
                              // marker→body gap is uniform. The source right-TABS the marker, so when the item's
                              // body starts with a capital ("i.  Set…") splitIntoSentences peels "i." into its own
                              // sentence and the NEXT sentence keeps the tab's leading spaces ("  Set…") — wider
                              // than a lowercase item ("i. the…", one sentence, stripped). Trimming both, plus the
                              // single space added after the gutter below, makes every item read "i. body".
                              const bodySentence = renderMarker
                                ? sentence.replace(/^\s*(?:IF:|THEN:|\d{1,2}[.)]|(?:[a-z]|[ivxlcdm]{2,7})[.)])(?:\s+|$)/u, '').replace(/^\s+/u, '')
                                : renderTocNum
                                ? sentence.replace(/^(\s*(?:\*\*|\*)?\[?)\s*\d{1,3}\s+(?=\S)/u, '$1')
                                : (rightMarkerText ? sentence.replace(/^\s+/u, '') : sentence);
                              return (
                                <span
                                  key={`o-${currentTranslationIdentity}-${globalIndex}-${pIdx}-${sIdx}`}
                                  id={globalIndex >= 0 ? `original-sent-${globalIndex}` : undefined}
	                                  data-source="Original_Layer"
	                                  data-sentence-index={globalIndex}
	                                  className={`transition-all duration-300 px-[2px] ${isAttrLine ? (nextIsDivider ? 'inline-block align-bottom' : 'inline-block align-top') : ''} ${isAudioActive ? hlStylesFor(settings) : sentenceHoverClass}`}
	                                  onPointerDown={handleSentencePointerDown}
	                                  onClick={(event) => handleSentenceClick(globalIndex, event)}
	                                >
                                  {renderMarker && (
                                    <span aria-hidden="true" style={{ display: 'inline-block', width: `${ruleGutterEm}em`, paddingRight: '0.45em', boxSizing: 'border-box', textAlign: 'right', marginLeft: `-${ruleGutterEm}em` }}>{rightMarkerText}</span>
                                  )}
                                  {renderTocNum && (
                                    <span aria-hidden="true" style={{ display: 'inline-block', width: `${tocNumColEm}em`, boxSizing: 'border-box', textAlign: 'left', marginLeft: `-${tocNumColEm}em` }}>{tocNumMarker}</span>
                                  )}
                                  {/* A marker whose body stays on the SAME sentence ("i. the outputs…", lowercase
                                      continuation) strips to a bare body with no leading gap; a marker split into its
                                      own sentence ("i." | "Set…", capital) already gets a space from the {' '} join.
                                      Add one space after the gutter in the former case so both read "i. body". */}
                                  {renderMarker && bodySentence ? ' ' : null}
                                  {renderInkableText(bodySentence, globalIndex, isAudioActive, [], null, { suppressCitationItalic: _suppressCitationItalic || suppressPraiseBodyItalic, sourceFaithfulAttributionLine: isSourceFaithfulRightAttribution || effectiveAlign === 'center', suppressBroadItalic: suppressPraiseBodyItalic, attributionSmallCaps: para.smallCaps, noteEntryMarkersAsReferences: isNotesChapter || isFnEntry })}{isAttrLine && nextIsDivider ? null : ' '}
                                </span>
                              );
                            })}
                          </div>
                          {viewMode === 'split' && (
                            <div
                              className={`w-1/2 pl-3 ${isAttrLine ? 'text-right' : ''} ${TEXT_SIZES[settings.textSize]} ${nextIsDivider ? '[&_span.block]:!mb-0 [&_span.block]:!mt-0 ' : ''}${isAttrLine && nextIsDivider ? 'leading-tight' : LINE_HEIGHTS[settings.lineHeight]} ${LETTER_SPACINGS[settings.letterSpacing]} ${paragraphTextClass} break-words min-w-0`}
                              /* Translation INHERITS the original's paragraph formatting (size tier, italic, block
                                 indent + hanging, alignment) so the same entry matches height/indent in split view —
                                 no vertical gap when the original is a heading/sized/indented paragraph. */
                              style={{ ...paragraphStyle, ...bodyBlockPadStyle, ...indexHangStyle, ...bulletHangStyle, ...ruleHangStyle, ...notesHangStyle, ...dialogueHangStyle, ...alignStyle, ...justifyStyle, ...(para.sizeEm ? { fontSize: sizeEmPx(para.sizeEm) } : {}), ...(para.italic ? { fontStyle: 'italic' as const } : {}), ...(para.smallCaps ? { fontVariant: 'small-caps' as const } : {}), ...(para.accentColor ? { color: para.accentColor } : {}), ...(notesFaithfulSizeStyle || {}), ...(praiseTextStyle || {}), ...(isAttrLine ? { textAlign: 'right' as const, ...(para.narrowAttribution ? { paddingRight: viewMode === 'split' ? '7%' : '14%', boxSizing: 'border-box' as const } : {}) } : {}) }}
                            >
                              {showTranslationPlaceholder && lineIdx === 0 ? (
                                <span className="block w-full text-center truncate animate-pulse text-[10px] font-mono text-zinc-500 uppercase">Decoding_Translation…</span>
                              ) : showTranslationError && lineIdx === 0 ? (
                                creditTier
                                  ? null
                                  : <span className="text-[10px] font-mono text-neon-red/80 uppercase">{translationError}</span>
                              ) : !showTranslationPlaceholder && !showTranslationError ? (
                                line.map(({ sentence, sIdx, globalIndex }) => {
                                  const isActive = autoScroll && globalIndex === activeSentenceIndex;
                                  const tText = translationByIndex.get(globalIndex) || "";
                                  const translatedSentences = splitIntoSentences(tText);
                                  const translatedParts = translatedSentences.length
                                    ? translatedSentences
                                    : (tText.trim() ? [tText] : ['']);
                                  // Mirror the ORIGINAL render's parse options (romanMarkersAsReferences off in a
                                  // notes/index chapter) so the translation shows the SAME footnote refs — otherwise
                                  // a roman marker in a note is detected here and superscripted at the end of the
                                  // translated note, which the original (roman-off) never shows.
                                  const positionedRefs = isIndexChapter ? [] : positionedFootnoteRefsForText(sentence, {
                                    internalNoteLinksAsFootnotes: !isNotesChapter && !isIndexChapter,
                                    inferBareFootnotes: !isIndexChapter,
                                    romanMarkersAsReferences: !isNotesChapter && !isIndexChapter,
                                    noteEntryMarkersAsReferences: isNotesChapter || isFnEntry,
                                  });
                                  // Show the entry's leading marker on the TRANSLATION too (the translated text
                                  // drops the "[fnN](#…)" link) — for a Notes-chapter entry AND an in-chapter
                                  // footnote entry (isFnEntry), so the translation's note hang isn't a marker-less
                                  // gap next to the original's "fn2 …".
                                  const leadingNoteRef = (isNotesChapter || isFnEntry) ? leadingNoteRefForText(sentence) : null;
                                  // Match the original's italic/bold in the translation — per-sentence, else the
                                  // whole-paragraph emphasis (a multi-sentence italic epigraph/quote).
                                  const emphasisWrapper = suppressPraiseBodyItalic ? '' : wholeSentenceEmphasisWrapper(sentence) || paraEmphasisWrapper;
                                  const refsForTranslatedPart = (partIndex: number): FootnoteRef[] =>
                                    positionedRefs.filter(ref =>
                                      // The LEADING marker of a note/footnote ENTRY is rendered at the START via
                                      // leadingNoteRef (a hanging superscript, the navigation-highlight target); it
                                      // must NOT also be emitted here as a positioned ref, or it doubles as a stray
                                      // superscript at the END of the translated note (the PDF footnote case).
                                      !(ref.isLeading && !!leadingNoteRef) &&
                                      Math.min(ref.sentenceIndex, translatedParts.length - 1) === partIndex
                                    );
                                  return (
                                    <span
                                      key={`t-${currentTranslationIdentity}-${globalIndex}-${pIdx}-${sIdx}`}
	                                      data-source="Translated_Layer"
	                                      data-sentence-index={globalIndex}
	                                      className={`transition-all duration-300 px-[2px] ${isAttrLine ? (nextIsDivider ? 'inline-block align-bottom' : 'inline-block align-top') : ''} ${isActive ? hlStylesFor(settings) : sentenceHoverClass}`}
	                                      onPointerDown={handleSentencePointerDown}
	                                      onClick={(event) => handleSentenceClick(globalIndex, event)}
	                                    >
                                      {translatedParts.map((part, partIndex) => {
                                        // The translator often re-emits the note/footnote marker ("I."/"1.") at the
                                        // START of its output, but the reader renders the marker itself via
                                        // leadingNoteRef (a hanging superscript matching the original). Strip the
                                        // translator's leading marker on the first part so it isn't shown twice
                                        // (an inline "I." next to the superscript). Only when a note marker is expected.
                                        const cleanPart = (partIndex === 0 && !!leadingNoteRef)
                                          ? part.replace(/^\s*(?:[ivxlcdm]{1,8}|\d{1,3})\s*[.).、]\s*/iu, '')
                                          : part;
                                        return (
                                        <React.Fragment key={`tp-${partIndex}`}>
                                          {renderInkableText(
                                            emphasisWrapper && cleanPart.trim() ? `${emphasisWrapper}${cleanPart}${emphasisWrapper}` : cleanPart,
                                            globalIndex,
                                            isActive,
                                            refsForTranslatedPart(partIndex),
                                            partIndex === 0 ? leadingNoteRef : null,
                                            { internalNoteLinksAsFootnotes: false, inferBareFootnotes: false, romanMarkersAsReferences: false, suppressCitationItalic: _suppressCitationItalic || suppressPraiseBodyItalic, sourceFaithfulAttributionLine: isSourceFaithfulRightAttribution || effectiveAlign === 'center', suppressBroadItalic: suppressPraiseBodyItalic, attributionSmallCaps: para.smallCaps }
                                          )}
                                          {partIndex < translatedParts.length - 1 ? ' ' : ''}
                                        </React.Fragment>
                                        );
                                      })}{' '}
                                    </span>
                                  );
                                })
                              ) : null}
                            </div>
                          )}
                        </div>
                      );})}
                    </div>
                  );
                  if (para.calloutType) {
                    // An admonition callout: a labelled bordered box. Warning gets a red-tinted border+label
                    // (reader neon-red), note/tip neutral. In SPLIT view render TWO boxes side by side
                    // (original left, translation right) — like code/table — so the middle orig/trans divider
                    // doesn't cut through a single box (that was the "incorrect border"). Single view: one box.
                    const _label = para.calloutType === 'tip' ? 'Tip' : para.calloutType === 'warning' ? 'Warning' : 'Note';
                    const _warn = para.calloutType === 'warning';
                    const _iconId = para.calloutIconId;
                    const _boxCls = `h-full border rounded-md px-4 py-3 ${_warn ? 'border-neon-red/40 bg-neon-red/5' : 'border-zinc-700/50 bg-zinc-900/30'}`;
                    const _labelCls = `text-xs font-bold uppercase tracking-wide mb-2 ${_warn ? 'text-neon-red' : 'text-zinc-400'}`;
                    // PDF admonition: show the O'Reilly ICON on the left (in place of the text label); EPUB has
                    // no icon → the text label on top.
                    // PDF admonition body is ~0.91x the regular body font in the source (9.6pt vs 10.5pt) — apply
                    // it to the TEXT only (not the icon, which is sized off the full body font above).
                    // Icon (PDF) box: set the em base to the reader body px so the icon (5.3em) and body
                    // (0.91em) scale off the reader's text size. The body renders via renderOriginalRuns so its
                    // size cascades (unlike _plainBody, which hard-sets TEXT_SIZES and ignored the reduction).
                    const _calloutBox = (inner: React.ReactNode) => (
                      _iconId
                        ? <div className={`${_boxCls} flex gap-3 items-start`} style={{ fontSize: `${bodyPx}px` }}><CalloutIcon iconId={_iconId} bookId={bookId} alt={_label} /><div className="min-w-0 flex-1" style={{ fontSize: '0.91em' }}>{inner}</div></div>
                        : <div className={_boxCls}><div className={_labelCls}>{_label}</div>{inner}</div>
                    );
                    if (viewMode === 'split') {
                      const _runs = runsForParagraph(pIdx);
                      return (
                        <div key={`callout-${pIdx}`} className="w-full flex items-stretch my-4">
                          <div className="w-1/2 pr-3 border-r border-zinc-800/20">{_calloutBox(<div className="w-full space-y-0">{renderOriginalRuns(_runs)}</div>)}</div>
                          <div className="w-1/2 pl-3">{_calloutBox(<div className="w-full space-y-0">{renderTranslatedRuns(_runs)}</div>)}</div>
                        </div>
                      );
                    }
                    const _singleBody = _iconId ? <div className="w-full space-y-0">{renderOriginalRuns(runsForParagraph(pIdx))}</div> : _plainBody;
                    return <div key={`callout-${pIdx}`} className="w-full max-w-3xl mx-auto my-4">{_calloutBox(_singleBody)}</div>;
                  }
                  return _plainBody;
                })}
                </div>
                )}
             </div>
          </div>
        </>
      )}
    </div>
  );
};
