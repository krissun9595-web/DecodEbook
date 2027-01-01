import { LibraryItem, Chapter } from '../types';

// ─────────────────────────────────────────────────────────────────────────────
// Built-in welcome guide — a permanent, undeletable starter book so a brand-new
// account has something to read (and every module to try) before uploading
// anything. Injected locally from this bundled constant:
//   · chapters are PRE-BAKED (no analyzeBookStructure call → zero credits,
//     works offline, instant)
//   · ensured on every load (missing or outdated version → re-injected)
//   · excluded from cloud library sync (each device injects its own copy)
//   · delete UI + handler no-op for GUIDE_BOOK_ID
// Editing the text? Update docs/welcome-guide.md too (authoring copy), and bump
// GUIDE_VERSION so existing users receive the new content.
// ─────────────────────────────────────────────────────────────────────────────

export const GUIDE_BOOK_ID = 'builtin-welcome-guide';
export const GUIDE_VERSION = 5;

const T = (s: TemplateStringsArray) => s[0].trim() + '\n';

const CH1 = T`
1. What DecodEbook Does

DecodEbook turns any book into a bilingual, multimodal learning experience. Upload a PDF, EPUB, or text file and read the original side by side with a translation, listen to synced narration, generate chapter podcasts, visualize concepts, and ask an AI tutor that knows exactly what page you are on.

This guide is itself a book inside your library — every feature described below works right here. Try them as you read.
`;

const CH2 = T`
2. Reading in Two Languages

Open any chapter and press SPLIT to see the original text and its translation side by side, aligned paragraph by paragraph. The translation never replaces the source — the original always stays on the page.

Set your target language from the language selector in the top bar. Tap or select any word to get an instant definition in context; long-press (or right-click) a sentence to retry its translation. Fonts, text size, line spacing, and reading themes are all adjustable in SYS_CONFIG.
`;

const CH3 = T`
3. Listening — Synced Audio

In VOICE_SYNTH, press play and the chapter is narrated sentence by sentence, with the current sentence highlighted as it is read. Adjust the playback speed to your pace. Audio is generated once per page and cached, so replaying is free.
`;

const CH4 = T`
4. Chapter Podcasts

NET_CAST turns the current chapter into a two-host podcast. Choose the tone (serious to humorous) and the language, then press INITIATE. The script is readable alongside the audio, and both can be downloaded. Regenerate any time for a fresh take.
`;

const CH5 = T`
5. Seeing the Ideas — Visuals and Video

VISUAL_CORE creates reference images for the chapter's key concepts in the art style and aspect ratio you choose. In Core, CINE_RENDER turns a scene from the chapter into a 5-second clip at 720p with ambient sound. Rendering costs 195 credits. A new scene description uses extra credits. Resume reuses the saved description and charges only for a completed render. Replaying a saved clip is free.
`;

const CH6 = T`
6. Your Notebook and Mind Maps

While reading, save words, sentences, or your own notes — select text and choose "save". Everything lands in MEM_LOG, organized by book. From there, one tap draws your saved items into a mind map of the chapter's ideas and your thinking path. Export it as PDF, Word, or XMind, or share a sticky-note card of any single thought.
`;

const CH7 = T`
7. Asking the AI Tutor

The chat bubble in the corner opens your AI tutor. It reads the same chapter you do, so you can ask about grammar, word nuance, cultural context, or plot — and get answers grounded in the actual text, not generic explanations. Voice input is supported.
`;

const CH8 = T`
8. Your Files, Credits, and Plan

Everything you generate — audio, scripts, images, videos, mind maps — is yours. GEN_FILES lists them all, filterable by book and type, with one-click download, cloud sync across devices, and batch export.

New accounts start with 500 free credits — a one-time grant, enough to decode your first chapters with full AI support. Translation and definitions are light on credits; podcasts, images, and videos cost more. Your balance and history live in MY_ACCOUNT. Plus adds 1,000 credits every month, and Pro 5,000 — with more cloud space and one-time credit packs you can buy anytime. Core and Ultra quality modes are available to everyone — credits are the only meter.
`;

const CH9 = T`
9. FAQ

**Which file formats are supported?**
PDF, EPUB, TXT, MD, and HTML, up to 50 MB. Chapters, figures, footnotes, and indexes are preserved faithfully.

**Is my book private?**
Your files are processed for you alone and stored in your own library and cloud space. Nobody else can see them.

**Do my free credits reset?**
No — the 500 free credits are a one-time starter grant that does not renew. Paid plans (Plus and Pro) receive a fresh monthly allowance that resets each cycle, while credit packs you buy never expire. Check MY_ACCOUNT for your balance and history.

**What happens when I run out of credits?**
Reading, replaying cached audio, and your saved files keep working. New AI generations pause until you upgrade to Plus or Pro for a monthly allowance, or buy a one-time credit pack.

**Can I use DecodEbook on my phone?**
Yes — the full app works in any modern mobile browser. Your library and generated files sync across devices through the cloud.

**A generation failed — was I charged?**
You pay for completed steps. If video rendering fails, a completed scene description still costs credits. If the render finishes but the download fails, the render is still charged. Check Credit History for details.

**Can I delete this guide?**
This guide stays in your library. Reading it is free and takes no cloud storage. Generating new content from it uses credits.

Now upload a book of your own — and read it the way you have always wanted to.
`;

const SECTIONS: { title: string; body: string; description: string }[] = [
  { title: '1. What DecodEbook Does', body: CH1, description: 'What this app is and how to use this guide' },
  { title: '2. Reading in Two Languages', body: CH2, description: 'Split view, definitions, and reading settings' },
  { title: '3. Listening — Synced Audio', body: CH3, description: 'Sentence-synced narration' },
  { title: '4. Chapter Podcasts', body: CH4, description: 'Two-host podcasts from any chapter' },
  { title: '5. Seeing the Ideas — Visuals and Video', body: CH5, description: 'Concept images and video summaries' },
  { title: '6. Your Notebook and Mind Maps', body: CH6, description: 'Saving, mind maps, and exports' },
  { title: '7. Asking the AI Tutor', body: CH7, description: 'Chapter-grounded questions and answers' },
  { title: '8. Your Files, Credits, and Plan', body: CH8, description: 'Generated files, credits, and Pro' },
  { title: '9. FAQ', body: CH9, description: 'Frequent questions' },
];

const GUIDE_CONTENT = SECTIONS.map(s => s.body).join('\n');

// Offsets computed against the EXACT stored content (offset/content invariant).
const buildChapters = (): Chapter[] => {
  let cursor = 0;
  return SECTIONS.map((s, i) => {
    const start = GUIDE_CONTENT.indexOf(s.title, cursor);
    const next = i + 1 < SECTIONS.length ? GUIDE_CONTENT.indexOf(SECTIONS[i + 1].title, start + s.title.length) : GUIDE_CONTENT.length;
    cursor = next;
    return {
      id: i + 1,
      title: s.title,
      description: s.description,
      sourceHeading: s.title,
      sourceStart: start,
      sourceEnd: next,
      sourceMethod: 'heading' as const,
    };
  });
};

export const buildWelcomeGuideItem = (): LibraryItem => ({
  book: {
    id: GUIDE_BOOK_ID,
    title: 'Welcome to DecodEbook',
    author: 'DecodEbook Team',
    chapters: buildChapters(),
    bookmarks: [],
  },
  fileContext: {
    content: GUIDE_CONTENT,
    mimeType: 'text/plain',
    isText: true,
    sourceKind: 'text',
    sourceFileName: `welcome-guide-v${GUIDE_VERSION}.txt`,
  },
  uploadDate: 0, // stable epoch — never looks "newer" than the user's own books
});

// True when the library already holds the CURRENT guide (right version, content present).
export const hasCurrentGuide = (items: LibraryItem[]): boolean =>
  items.some(it =>
    it.book.id === GUIDE_BOOK_ID &&
    it.fileContext?.sourceFileName === `welcome-guide-v${GUIDE_VERSION}.txt` &&
    !!it.fileContext?.content,
  );
