
export interface Chapter {
  id: number;
  title: string;
  pageStart?: number; // Optional, AI estimated
  pageEnd?: number;   // Optional, AI estimated
  description?: string;
  sourceStart?: number;
  sourceEnd?: number;
  sourceHeading?: string;
  sourceHeadingVariants?: string[];
  sourcePageStart?: number;
  sourcePageEnd?: number;
  sourceMethod?: 'heading' | 'page' | 'hybrid' | 'outline';
  // Hierarchy for multi-level tables of contents (e.g. a Part → Chapter book). The reading
  // sequence stays a flat, ordered list (navigation/pagination/translation are unchanged); these
  // fields drive only the nested TOC rendering. level 0 = a top-level entry (front/back matter or a
  // Part divider); level 1 = a Chapter nested under a Part. parentId points at the enclosing Part.
  level?: number;
  parentId?: number;
  // EPUB only: the publisher's canonical epub:type / DPUB-ARIA token for this chapter's spine file
  // (endnotes/footnotes/index/toc/glossary/bibliography/cover/…). Authoritative structural signal —
  // the reader routes notes/index handling on THIS instead of matching the title/content.
  semanticType?: string;
}

// A PDF's built-in outline (bookmarks) entry, resolved to a 1-based page number.
// Captured during PDF extraction so chapters can be built from the document's own
// structure instead of heuristic chapter resolution.
export interface PdfOutlineItem {
  title: string;
  page: number;            // 1-based page number the bookmark points to
  level: number;           // 0 = top-level chapter/section, 1+ = nested sub-heading
  offset?: number;         // exact heading offset in the extracted content (Y-resolved), if found
  semanticType?: string;   // EPUB: the epub:type/DPUB-ARIA token for the spine file this entry falls in
}

export type ReaderPageTarget =
  | 'first'
  | 'last'
  | {
      type: 'page';
      pageIndex: number;
      sentenceIndex?: number;
    }
  | {
      // Jump to the reader page that CONTAINS a given text snippet — pagination-independent. Used by a
      // search result: the reader's page count depends on its live width (the sidebar narrows it), so a
      // fixed page index would land wrong; the anchor is located in whatever pagination the reader has and
      // re-located after a re-pagination, so it always settles on the matched content's page.
      type: 'text';
      anchor: string;
    }
  | {
      // Jump to the reader page that shows a given SOURCE page (1-based PDF page). Used by a
      // cross-reference to a figure/table so it lands on the figure's page inside the target
      // chapter, not just the chapter start. Resolved by anchoring on the text after "[[PAGE n]]".
      type: 'source-page';
      page: number;
    }
  | {
      type: 'note';
      marker: string;
      targetHref?: string;
      noteKey?: string;
      sourceChapterId?: number;
      sourceChapterIndex?: number;
      sourceChapterNumber?: number;
      sourceChapterTitle?: string;
      sourceChapterHeading?: string;
      returnTarget: {
        chapterId: number;
        pageIndex: number;
        sentenceIndex?: number;
      };
    };

export interface BookStructure {
  id: string; // Unique ID for the book in library
  title: string;
  author: string;
  chapters: Chapter[];
  bookmarks: number[]; // Array of chapter IDs
}

export interface Concept {
  term: string;
  definition: string;
  visualPrompt: string;
}

export interface DictionaryEntry {
  word: string;
  context: string;
  definition: string;
}

export interface PodcastState {
  audioUrl: string | null;
  isLoading: boolean;
  script: string | null;
}

export interface VisualState {
  concepts: Concept[];
  generatedImages: Record<string, string>; // term -> base64/url
  isLoading: boolean;
}

export interface DictionaryState {
  entries: DictionaryEntry[];
  isLoading: boolean;
}

export interface VideoState {
  videoUrl: string | null;
  isLoading: boolean;
  progressMessage: string;
}

// A figure (raster image) extracted from a PDF page. The image bytes live in the file cache
// (fileType 'figure-image', keyed by bookId + id); this is the lightweight manifest carried on the
// FileContext. The reader locates the figure in the flow by the [[FIG id]] marker in `content`.
export interface PdfFigure {
  id: string;            // stable id, e.g. "p42n1"
  page: number;          // 1-based source page
  wPts: number;          // placed size on the page, in PDF points (for column-proportion sizing)
  hPts: number;
  wPx: number;           // intrinsic pixel size of the stored (capped) image (aspect + max sharpness)
  hPx: number;
  mimeType: string;      // 'image/jpeg' | 'image/png'
  colFrac?: number;      // figure width as a fraction of its page's text-column width (for sizing)
}

export interface FileContext {
  content: string; // Base64 string for PDF, or raw text string for text files
  mimeType: string;
  isText: boolean; // Flag to determine how to send to Gemini
  sourceHash?: string;
  sourceKind?: 'pdf' | 'epub' | 'text';
  sourceExtractorVersion?: string;
  pdfOutline?: PdfOutlineItem[]; // PDF bookmarks (top-level), if the document has them
  docTitle?: string; // the PDF's own metadata Title, preferred over an inferred one
  sourceFileName?: string; // the uploaded file's name — a stable re-upload identity even if the title shifts
  pdfFigures?: PdfFigure[]; // figures extracted from the PDF; bytes cached separately
  // EPUB internal-navigation anchors: fragment id → a short text snippet just after that anchor's
  // element. Powers one-way jumps for Contents/TOC entries, Index page-locators, and inline
  // cross-references (the reader locates the snippet to resolve the jump to a chapter + page).
  epubAnchors?: Record<string, string>;
  sourceJustified?: boolean; // true when the source PDF sets its body text justified (fills the
  //                            right margin); the reader mirrors it (justify + hyphenation) under
  //                            the 'auto' alignment setting, so a ragged-left source stays ragged.
  sourceFirstLineIndent?: boolean; // false when the source is BLOCK-style (paragraphs flush, no
  //                            first-line indent — many technical books); the reader then renders prose
  //                            flush instead of forcing its default first-line indent. undefined → default.
  sourceFirstLineIndentEm?: number; // measured first-line-indent MAGNITUDE (em vs body font); the reader
  //                            uses it in place of its fixed 1.75em so the printed indent is reproduced
  //                            (as em it scales to body AND the smaller chapter-end notes). undefined → 1.75.
  sourceHangs?: { bullet?: number; list?: number; index?: number }; // measured hanging-indent magnitudes
  //                            (em vs body font) per list type; reader uses each in place of its fixed
  //                            bullet 1em / numbered 1.5em / index 1em. Any missing member → that constant.
}

export interface NotebookItem {
  id: string;
  text: string;
  type: 'word' | 'phrase' | 'sentence';
  definition?: string;
  timestamp: number;
  sourceChapter?: string;
  bookTitle?: string;
  bookAuthor?: string;
  comment?: string;
  contextSource?: string; // e.g. "Neural_Podcast", "Input_Stream", "Decoded_Layer"
  inked?: boolean;
}

export interface MindMapNode {
  id: string;
  label: string;
  children?: MindMapNode[];
  type?: 'root' | 'category' | 'item' | 'detail' | 'definition' | 'note';
  note?: string; // Additional context
  isCollapsed?: boolean; // UI state
}

export enum AppView {
  LANDING = 'LANDING',
  UPLOAD = 'UPLOAD',
  DASHBOARD = 'DASHBOARD'
}

export enum Tab {
  AUDIOBOOK = 'AUDIOBOOK',
  CONCEPTS = 'CONCEPTS',
  PODCAST = 'PODCAST',
  ANIMATION = 'ANIMATION',
  NOTEBOOK = 'NOTEBOOK',
  GEN_FILES = 'GEN_FILES'
}

export type ThemeColor = 'indigo' | 'emerald' | 'rose' | 'amber' | 'violet' | 'pink' | 'yellow';

export type ThemeName = 'cyber' | 'paper' | 'sepia' | 'midnight';

// Theme launch gate. One dist serves both environments, so the gate is runtime:
// themes are LIVE everywhere EXCEPT the prod domain until ENABLE_THEMES flips to
// true — that single flip (+ build + deploy) is the whole prod theme launch.
export const ENABLE_THEMES = false;
export const themesEnabled = (): boolean => {
  // `?themes=off` previews the gated (prod) state on staging. Note it also normalizes
  // the stored theme back to cyber — re-pick a theme after the preview.
  try {
    if (new URLSearchParams(location.search).get('themes') === 'off') return false;
  } catch { /* SSR/edge contexts: fall through */ }
  return ENABLE_THEMES || (typeof location !== 'undefined' && !/(^|\.)decodebook\.app$/.test(location.hostname));
};

export interface AppSettings {
  targetLanguage: string;
  // Interface theme — remaps background/texture + the 7 highlight slots + fixed semantic colors.
  theme?: ThemeName;
  highlightColor: ThemeColor;
  inkLine: 'full' | 'curvy' | 'dotted';
  textSize: 'sm' | 'base' | 'lg' | 'xl';
  lineHeight: 'tight' | 'normal' | 'relaxed' | 'loose';
  letterSpacing: 'tighter' | 'normal' | 'wide' | 'wider';
  // Body text alignment. 'auto' mirrors the source PDF (justify + hyphenation when the source is
  // justified, else left); 'justify'/'left' force it. Defaults to 'auto'.
  textAlign?: 'auto' | 'justify' | 'left';
  font: string;
  llmModel: string;
  ttsModel: string;
  imageModel: string;
  videoModel: string;
  geminiKey?: string;
  openrouterKey?: string;
}

export interface LibraryItem {
  book: BookStructure;
  fileContext: FileContext;
  uploadDate: number;
}

export type CachedFileType = 'source-file' | 'original-file' | 'audio' | 'podcast-audio' | 'podcast-script' | 'video' | 'concept-image' | 'sticky-note' | 'mind-map-pdf' | 'mind-map-docx' | 'mind-map-xmind' | 'chapter-text' | 'translation' | 'translation-mem' | 'audio-batch' | 'figure-image' | 'notebook-figure' | 'evict-log';

export interface CachedFileMetadata {
  key: string;
  filename: string;
  mimeType: string;
  size: number;
  timestamp: number;
  bookId: string;
  bookTitle?: string;   // captured at save time so the panel can name the book even after it leaves the library
  chapterId: number;
  componentSource: string;
  fileType: CachedFileType;
}

export interface CachedFile {
  metadata: CachedFileMetadata;
  blob: Blob;
}
