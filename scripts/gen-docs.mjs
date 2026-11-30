// Generates PRD.docx, TDD.docx, SDD.docx for DecodEbook from the current codebase survey.
// Run: node scripts/gen-docs.mjs   (from the project root, so `docx` resolves)
import {
  Document, Packer, Paragraph, TextRun, HeadingLevel, AlignmentType,
  Table, TableRow, TableCell, WidthType, BorderStyle, ShadingType, PageBreak, LevelFormat
} from 'docx';
import { writeFileSync, mkdirSync } from 'fs';

const CYAN = '0B6E75';
const DARK = '1A1A1A';
const GREY = '666666';

// ---- helpers -------------------------------------------------------------
const T = (text, opts = {}) => new TextRun({ text, ...opts });
const P = (children, opts = {}) =>
  new Paragraph({ children: Array.isArray(children) ? children : [T(String(children))], spacing: { after: 120 }, ...opts });
const H1 = (text) => new Paragraph({ text, heading: HeadingLevel.HEADING_1, spacing: { before: 280, after: 140 } });
const H2 = (text) => new Paragraph({ text, heading: HeadingLevel.HEADING_2, spacing: { before: 220, after: 110 } });
const H3 = (text) => new Paragraph({ text, heading: HeadingLevel.HEADING_3, spacing: { before: 160, after: 90 } });
const B = (text, level = 0) => new Paragraph({ children: [T(text)], bullet: { level }, spacing: { after: 60 } });
const KV = (k, v) => new Paragraph({ children: [T(k + ': ', { bold: true }), T(v)], spacing: { after: 60 } });
const NOTE = (text) => new Paragraph({ children: [T('Note — ', { bold: true, color: CYAN }), T(text, { italics: true })], spacing: { after: 120 } });
const PBREAK = () => new Paragraph({ children: [new PageBreak()] });

const cell = (text, { bold = false, shade = null, width = null } = {}) =>
  new TableCell({
    width: width ? { size: width, type: WidthType.PERCENTAGE } : undefined,
    shading: shade ? { type: ShadingType.CLEAR, fill: shade } : undefined,
    margins: { top: 40, bottom: 40, left: 80, right: 80 },
    children: [new Paragraph({ children: [T(String(text), { bold, color: bold ? 'FFFFFF' : DARK, size: 18 })], spacing: { after: 0 } })],
  });

const TABLE = (headers, rows, widths = null) => new Table({
  width: { size: 100, type: WidthType.PERCENTAGE },
  columnWidths: widths || undefined,
  borders: {
    top: { style: BorderStyle.SINGLE, size: 2, color: 'CCCCCC' },
    bottom: { style: BorderStyle.SINGLE, size: 2, color: 'CCCCCC' },
    left: { style: BorderStyle.SINGLE, size: 2, color: 'CCCCCC' },
    right: { style: BorderStyle.SINGLE, size: 2, color: 'CCCCCC' },
    insideHorizontal: { style: BorderStyle.SINGLE, size: 1, color: 'DDDDDD' },
    insideVertical: { style: BorderStyle.SINGLE, size: 1, color: 'DDDDDD' },
  },
  rows: [
    new TableRow({ tableHeader: true, children: headers.map((h) => cell(h, { bold: true, shade: CYAN })) }),
    ...rows.map((r, i) => new TableRow({ children: r.map((c) => cell(c, { shade: i % 2 ? 'F3F6F7' : null })) })),
  ],
});

const titlePage = (title, subtitle, meta) => [
  new Paragraph({ spacing: { before: 2400 } }),
  new Paragraph({ alignment: AlignmentType.CENTER, children: [T('DecodEbook', { bold: true, size: 36, color: CYAN })] }),
  new Paragraph({ alignment: AlignmentType.CENTER, spacing: { after: 240 }, children: [T(title, { bold: true, size: 56, color: DARK })] }),
  new Paragraph({ alignment: AlignmentType.CENTER, spacing: { after: 600 }, children: [T(subtitle, { size: 24, color: GREY, italics: true })] }),
  ...meta.map(([k, v]) => new Paragraph({ alignment: AlignmentType.CENTER, spacing: { after: 40 }, children: [T(k + ':  ', { bold: true, color: GREY }), T(v, { color: GREY })] })),
  PBREAK(),
];

const docStyles = {
  default: { document: { run: { font: 'Calibri', size: 21, color: DARK }, paragraph: { spacing: { line: 276 } } } },
  paragraphStyles: [
    { id: 'Heading1', name: 'Heading 1', basedOn: 'Normal', next: 'Normal', quickFormat: true, run: { size: 30, bold: true, color: CYAN }, paragraph: { spacing: { before: 280, after: 140 } } },
    { id: 'Heading2', name: 'Heading 2', basedOn: 'Normal', next: 'Normal', quickFormat: true, run: { size: 25, bold: true, color: '0E5A60' }, paragraph: { spacing: { before: 220, after: 110 } } },
    { id: 'Heading3', name: 'Heading 3', basedOn: 'Normal', next: 'Normal', quickFormat: true, run: { size: 22, bold: true, color: DARK }, paragraph: { spacing: { before: 160, after: 80 } } },
    { id: 'Title', name: 'Title', basedOn: 'Normal', run: { size: 56, bold: true } },
  ],
};

function build(title, subtitle, meta, body) {
  return new Document({
    creator: 'DecodEbook Engineering',
    title: 'DecodEbook ' + title,
    styles: docStyles,
    sections: [{
      properties: { page: { margin: { top: 1000, bottom: 1000, left: 1100, right: 1100 } } },
      children: [...titlePage(title, subtitle, meta), ...body],
    }],
  });
}

const META = (ver) => [['Version', ver], ['Status', 'Draft for review'], ['Date', '2026-10-09'], ['Owner', 'DecodEbook Core Team'], ['Basis', 'Current production codebase (prod decodebook0219 @ decodebook.app)']];

// =========================================================================
// PRD
// =========================================================================
const prd = () => [
  H1('1. Document Control'),
  TABLE(['Field', 'Value'], [
    ['Document', 'Product Requirements Document (PRD)'],
    ['Audience', 'Product, Design, Engineering, Growth, Support'],
    ['Product', 'DecodEbook — bilingual AI reading environment'],
    ['Platforms', 'Responsive web app (desktop / tablet / mobile browsers; PWA-capable)'],
    ['Status', 'Reflects shipped behavior as of 2026-10-09'],
  ], [30, 70]),

  H1('2. Executive Summary'),
  P('DecodEbook turns an uploaded book (PDF, EPUB or TXT) in any language into an interactive bilingual learning environment. The reader shows the original text and a translation into the user’s target language, aligned sentence-by-sentence, with synchronized text-to-speech, tap-to-define contextual meanings, and five complementary AI comprehension modes plus an AI tutor.'),
  P([T('Core promise: ', { bold: true }), T('“Finish the book, not just start it.” Original-language books are abandoned early because word-by-word lookup breaks reading flow. DecodEbook keeps the flow by giving the reader meaning in context (not dictionary head-words), audio alignment, and multiple generative angles on each chapter.')]),

  H1('3. Problem & Target Users'),
  H2('3.1 Problem'),
  B('Dictionaries give head-word definitions, not the meaning a word carries in a specific passage (idiom, literary phrasing, cultural nuance).'),
  B('Switching between the book and a translator/dictionary breaks immersion and comprehension.'),
  B('Learners lose their place and abandon foreign-language books within the first few pages.'),
  H2('3.2 Personas'),
  TABLE(['Persona', 'Goal', 'Key features'], [
    ['Language learner', 'Read real books in a target language without stalling', 'Bilingual split view, sentence TTS, contextual Define, Pronounce (free/HD)'],
    ['Student / researcher', 'Understand and retain dense material fast', 'Podcast discussion, concept images, video summary, AI tutor, notebook + mind map'],
    ['Re-reader / book lover', 'Revisit a book with richer comprehension', 'All modes; notebook of saved passages'],
    ['Slow / accessibility reader', 'Listen while reading; adjustable pace/size', 'TTS alignment, playback rate, font/size/spacing settings'],
  ], [22, 38, 40]),

  H1('4. Product Principles'),
  B('Fidelity to the source — reproduce the book’s structure and layout faithfully; never “tidy” the original.'),
  B('Meaning in context — definitions, translations and tutoring are passage-aware, not generic.'),
  B('Offline-friendly reading — books, notebook and settings sync to the cloud; generated media is cached locally.'),
  B('Transparent cost — every AI action shows its credit cost before it runs; gating is clear.'),
  B('Privacy — uploads are private, never indexed or shared, and never used for model training.'),

  H1('5. Onboarding & Core Flow'),
  P('Land → Sign up → Upload → Read. The primary journey:'),
  B('1. Landing page (Version E is the production variant) communicates the value and routes to sign up / sign in.'),
  B('2. Authentication: email + password or OAuth (Google, GitHub, X, Discord); Terms + Privacy consent stamped at signup.'),
  B('3. Upload a PDF / EPUB / TXT. The app extracts text and structure (chapters, outline, figures), runs an AI structure analysis to confirm title/author/chapters, and strips piracy watermarks.'),
  B('4. Read: open a chapter and use the six module tabs. Reading position, library, notebook and settings sync across devices.'),
  NOTE('The original uploaded file is retained so a book can be re-extracted automatically when the extraction engine is upgraded (a version gate prompts re-upload only when needed).'),

  H1('6. Feature Requirements'),
  P('The reader exposes six module tabs plus a generated-files manager. All generative actions are per-chapter (except chat). “Gate cost” is the pre-check ceiling shown to the user; the actual charge is metered from real usage and is usually lower.'),

  H2('6.1 VOICE_SYNTH — Read, Translate, Listen, Define'),
  P('Bilingual audiobook reader. Read the original and its translation side-by-side; a TTS voice reads sentence-by-sentence with the current sentence highlighted on both sides; tap any word for a contextual definition or pronunciation.'),
  TABLE(['Action', 'Output', 'Gating', 'Gate cost'], [
    ['Generate translation (chapter)', 'Translated sentences (cached)', 'Free & Pro', '7 credits'],
    ['Generate TTS (chapter)', 'WAV audio + per-sentence timings', 'Pro', '15 credits'],
    ['Define word/phrase', 'Contextual definition (original + target), saved to Notebook', 'Free (≈100/mo) & Pro', '1 credit'],
    ['Pronounce word', 'On-device Web Speech audio', 'Free', '0'],
    ['HD Pronounce word', 'Gemini TTS audio (cached, higher quality)', 'Pro', '≈1 credit'],
    ['Ink / highlight', 'Persistent highlight saved to Notebook', 'Free', '0'],
    ['Comment / annotate', 'Annotation saved to Notebook', 'Free', '0'],
  ], [34, 34, 18, 14]),
  H3('Options'),
  B('Voices: Puck, Charon, Kore, Fenrir, Zephyr. Playback rate: 0.5×–2×.'),
  B('View: single (original) or split (original left / translation right, per-entry aligned).'),
  B('Target language: Original or 20+ languages (Arabic, Chinese Simplified/Traditional, Dutch, English, French, German, Hindi, Indonesian, Italian, Japanese, Korean, Polish, Portuguese, Russian, Spanish, Swedish, Thai, Turkish, Vietnamese).'),
  B('Auto-scroll on/off; highlight color (7 themes); font/size/spacing from SYS_CONFIG.'),
  H3('UX details'),
  B('Pronounce defaults to free on-device Web Speech (with an automatic language hint so foreign words use the right voice); HD is the paid Gemini option. A cached HD clip is replayed for free.'),
  B('Cross-layer selection is prevented (you select from the original OR the translation, never both); copy extracts only the selected layer.'),
  B('Audio/translation cached by chapter+voice+language; returning resumes position.'),

  H2('6.2 NET_CAST — AI Podcast'),
  P('Turns a chapter into a two-host AI podcast in the chosen language, with a selectable tone/persona pairing, plus a downloadable transcript.'),
  TABLE(['Action', 'Output', 'Gating', 'Gate cost'], [
    ['Generate podcast', 'WAV audio + transcript + AI episode title', 'Pro', '≈100–200 credits'],
    ['Play / speed / download / share', 'Playback, 0.5×–2×, .wav / .txt, share', 'Free (playback)', '0'],
  ], [34, 34, 18, 14]),
  B('12 tone/persona pairings (Engaging, Aggressive, Incisive, Humorous, Instructive, Cyber-Noir, Sarcastic, Philosophical, Debate, Street-Samurai, Corpo-Rat, Netrunner), each with two named hosts + voices.'),
  B('Language independent of the book; audio uses per-line single-speaker TTS for voice consistency; generation survives tab switches (module-level in-flight store).'),

  H2('6.3 VISUAL_CORE — Concept Imagery'),
  P('Extracts a chapter’s key concepts and generates one image per concept in a chosen art style and aspect ratio.'),
  TABLE(['Action', 'Output', 'Gating', 'Gate cost'], [
    ['Extract concepts (INITIATE)', '≈5–10 concepts (term, definition, visual prompt)', 'Pro', 'folded into image gate'],
    ['Generate image (per concept)', 'PNG (cached by style+ratio)', 'Pro', '40 credits'],
  ], [34, 34, 18, 14]),
  B('Styles from a configurable set (Cyberpunk, Cinematic, Watercolor, Line Drawing, Abstract, Retro, …); ratios 1:1, 16:9, 4:3, 3:2, 9:16, 3:4, 2:3. Style/ratio remembered.'),
  B('INITIATE flips to STOP for both the extraction and image phases; controls lock while generating; image action overlay is tap-toggle on touch devices.'),

  H2('6.4 CINE_RENDER — Video Summary'),
  P('Generates a short narrated video summary of the chapter.'),
  TABLE(['Action', 'Output', 'Gating', 'Gate cost'], [
    ['Generate video', 'MP4 (720p or 1080p) narrated in target language', 'Pro', '≈200–360 credits'],
    ['Play / speed / mute / fullscreen / download / share', 'HTML5 playback + export', 'Free (playback)', '0'],
  ], [34, 34, 18, 14]),
  B('Balanced mode uses Dreamina Seedance; Premium uses Veo 3.1-fast. Veo refuses identifiable real people (RAI); the UI explains a blocked render and the video is not charged (only the small prompt step).'),

  H2('6.5 MEM_LOG — Notebook & Mind Map'),
  P('Central hub for saved words, phrases, sentences, inks and comments; filter, pronounce items, generate a mind map, and export.'),
  B('Filter by type (word / phrase / sentence) and by chapter (defaults to the chapter open in the reader).'),
  B('Pronounce a saved item: prefers a cached HD clip (free replay), else free Web Speech.'),
  B('Generate a mind map of saved concepts; export sticky notes (PNG), mind map (PDF / DOCX / XMind), notes.'),
  B('Notebook syncs to the cloud (Pro); items store context (source chapter, book, inked flag, comment).'),

  H2('6.6 AI_ASSISTANT — Tutor Chat'),
  P('A book-specific tutor chat. Ask about grammar, idioms, culture, characters, predictions. Multiple conversations per book with history and timestamps.'),
  TABLE(['Action', 'Output', 'Gating', 'Gate cost'], [
    ['Send message', 'Context-aware answer (book text as cached prompt prefix)', 'Free & Pro', '50 credits'],
    ['New / pin / delete / edit draft / copy', 'Session management', 'Free', '0'],
  ], [34, 34, 18, 14]),
  B('Light Markdown rendering (bold, inline code, lists) with no HTML injection; history persisted per book and synced.'),
  B('On mobile the panel opens full-screen, sized like the other sidebar panels, and stays anchored above the on-screen keyboard.'),

  H2('6.7 Selection Menu (reader)'),
  P('Selecting text shows a context menu (desktop) / full-width bottom bar (mobile) with: Define · Pronounce · HD · Ink/Unink · Comment. The Definition popup shows ORIGINAL and target-language sections; Ink toggles a persistent highlight.'),

  H2('6.8 GEN_FILES — Generated Media Manager'),
  B('Lists generated media (audio, podcast, images, video, translations) with local vs cloud status, storage meter, and sync / download / export / share / delete.'),
  B('Opens instantly (eagerly loaded).'),

  H2('6.9 MY_ACCOUNT, SYS_CONFIG, MY_INBOX, Landing'),
  B('MY_ACCOUNT (account panel): identity + linked providers, subscription/credits, credit history, referral program, account deletion (2-step).'),
  B('SYS_CONFIG (settings): highlight color, ink line style, font, size, alignment, line spacing, generation mode (Balanced/Premium), and advanced per-modality model pickers.'),
  B('MY_INBOX (notifications): updates, bonus-credit grants, 90%-usage alerts; read/cleared state syncs across devices.'),
  B('Landing page: production Version E (transformation scroll) presenting the six modules; legal /terms and /privacy pages.'),

  H1('7. Credit & Subscription Model (User View)'),
  TABLE(['Tier', 'Price', 'Monthly credits', 'Highlights'], [
    ['Free', '$0', '100 (metered from signup)', 'Reading, translation, Define, free Web-Speech pronounce, chat (limited)'],
    ['Pro', '$9.99 / mo (annual available)', '1000 (resets each period)', 'TTS, podcast, images, video, HD pronounce, cloud sync of media, credit packs'],
  ], [14, 26, 24, 36]),
  H2('7.1 Credit packs (Pro)'),
  TABLE(['Pack', 'Credits', 'Price'], [['S', '1,000', '$9.99'], ['M', '2,500', '$19.99'], ['L', '4,000', '$29.99']], [20, 30, 50]),
  B('Packs never expire and persist after a downgrade.'),
  H2('7.2 Representative per-action costs (gate / typical)'),
  TABLE(['Action', 'Gate', 'Typical'], [
    ['Define (word)', '1', '≈1'],
    ['Translate (chapter)', '7', '≈7'],
    ['Read-aloud TTS (chapter)', '15', '≈5–13'],
    ['Podcast (script + audio)', '≈200', '≈80–160'],
    ['Concept image', '40', '≈15–40'],
    ['Video 720p / 1080p', '200 / 360', '≈180–340'],
    ['Chat message', '50', '≈10–45'],
  ], [40, 30, 30]),
  H2('7.3 Referral'),
  B('Signup-only model: a referred friend who verifies email and uses the product (spends ≥20 free credits) grants the referrer 100 bonus credits, capped at 10 rewards (1,000 credits) per referrer, with anti-abuse guards (email verification, canonical-inbox and same-IP checks).'),
  B('Bonus credits are permanent and spent before pack credits.'),

  H1('8. Non-Functional / Product Requirements'),
  B('Privacy & data: private uploads; account deletion erases all user data and stored media; consent captured at signup.'),
  B('Reliability: credit charges are idempotent and durable; out-of-credits is enforced server-side (users are never silently over-charged or under-charged for retries).'),
  B('Responsiveness: distinct desktop / tablet / mobile layouts; touch-optimized controls; iOS WebKit workarounds for audio/video.'),
  B('Performance: content modules are code-split and load on demand; generated media and reader text are cached locally for instant re-open.'),
  B('Accessibility: adjustable font/size/spacing/contrast (dark theme), ARIA labels and keyboard navigation on dialogs (target WCAG 2.1 AA).'),

  H1('9. Analytics & Success Metrics'),
  B('Instrumented events: auth, uploads, per-module generations (success/failure), notebook actions, referrals, settings changes (no PII beyond user/session id).'),
  B('North-star & KPIs: chapter-completion rate, session reading time, module adoption, credits consumed/user/month, 7-day retention, referral-driven signups, Pro churn, NPS.'),

  H1('10. Roadmap & Out of Scope'),
  H2('10.1 Known limitations'),
  B('Generated media (audio/image/video) is cached locally and not yet cloud-synced across devices.'),
  B('No native mobile app; no real-time collaboration; no video captions; fixed TTS voice set; UI is English-only.'),
  H2('10.2 Candidate roadmap'),
  B('Cloud sync of generated media (per-user storage bucket); figure translation/redraw; video captions; study-group mode; spaced-repetition review; citation export.'),
];

// =========================================================================
// TDD
// =========================================================================
const tdd = () => [
  H1('1. Document Control'),
  TABLE(['Field', 'Value'], [
    ['Document', 'Technical Design Document (TDD)'],
    ['Audience', 'Engineering leads, backend/platform, security, SRE'],
    ['Scope', 'System architecture, backend worker, data model, billing, integrations, NFRs'],
    ['Basis', 'worker/index.ts, wrangler.jsonc, schema.sql + sql/ migrations, services/*'],
  ], [26, 74]),

  H1('2. System Overview'),
  P('DecodEbook is a single-page React application served from, and proxied by, a single Cloudflare Worker. The browser never holds provider API keys; all AI and billing calls go through the Worker, which authenticates the user (Supabase JWT), gates and meters credits, injects provider keys, and proxies to Google Gemini, BytePlus Seedance, FAL, OpenAI/Anthropic/DeepSeek, Stripe and Supabase.'),
  H2('2.1 Logical components'),
  B('Client SPA (React 19 + Vite) — reader, six modules, services layer, local caches.'),
  B('Edge Worker (Cloudflare) — secure proxy, auth, rate limiting, credit gate/reserve, server-authoritative media metering, Stripe, static asset serving.'),
  B('Supabase (Postgres + Auth + Storage) — identity, subscriptions/credits, usage ledger, cloud library/notebook/reading-state, analytics.'),
  B('External providers — Gemini (text/image/TTS/Veo video), Seedance (video), FAL (image), OpenAI/Anthropic/DeepSeek (text), Stripe (billing).'),
  H2('2.2 Request lifecycle (AI call)'),
  B('1. SPA calls /api/… with the Supabase bearer token and X-Db-* usage headers.'),
  B('2. Worker verifies the JWT (fail-closed), checks the per-user rate limit (KV), and gates/reserves credits.'),
  B('3. Worker rewrites billing headers server-side, injects the provider key, and proxies the request.'),
  B('4. On completion the Worker records usage to Supabase idempotently (usage_id) via ctx.waitUntil (fire-and-forget).'),

  H1('3. Technology Stack'),
  TABLE(['Layer', 'Technology', 'Version / notes'], [
    ['UI', 'React + React-DOM', '19.2.0'],
    ['Build', 'Vite + @vitejs/plugin-react', '6.2.0 / 5.0.0'],
    ['Language', 'TypeScript', '~5.8.2 (ES2022, react-jsx)'],
    ['Styling', 'Tailwind CSS + PostCSS + Autoprefixer', '3.4.19 (custom neon/void palette)'],
    ['AI SDK', '@google/genai', '1.30.0 (PINNED — later versions regressed analyzeBookStructure)'],
    ['Auth/DB', '@supabase/supabase-js', '2.101.1'],
    ['Docs/PDF', 'pdfjs-dist / jszip / docx / jspdf / svg2pdf.js / html-to-image', '6.0.227 / 3.10.1 / 8.5.0 / 2.5.1 / …'],
    ['Visual/anim', 'gsap / motion / matter-js / ogl / lucide-react', '3.15 / 12.41 / 0.20 / 1.0.11 / 0.555'],
    ['Edge/deploy', 'Cloudflare Workers + Wrangler', '4.0.0'],
    ['Billing', 'Stripe (REST, live mode)', '—'],
  ], [16, 44, 40]),

  H1('4. Deployment Topology'),
  TABLE(['Aspect', 'Production', 'Staging'], [
    ['Worker', 'decodebook0219 @ decodebook.app', 'decodebook0219-staging @ *.workers.dev'],
    ['Stripe', 'Live price IDs (vars)', 'Test keys'],
    ['Rate-limit KV', '48a66e5ac6d246449e07c02fc2b3f51c', '7a30e45009e14647922ca96a562ea2c8'],
    ['Supabase', 'prod project', 'separate staging project'],
    ['Deploy', 'wrangler deploy', 'wrangler deploy --env staging'],
  ], [20, 40, 40]),
  B('Static assets: Vite builds to dist/; the Worker serves them via the ASSETS binding, falling back to index.html for SPA routes.'),
  B('Secrets (encrypted, never in config): GEMINI/OPENAI/ANTHROPIC/DEEPSEEK/BYTEPLUS/FAL/STRIPE keys, STRIPE_WEBHOOK_SECRET, SUPABASE_SERVICE_ROLE_KEY. Public: Stripe price IDs (vars), SUPABASE_URL/ANON_KEY. A postbuild scan fails the build if any secret leaks into dist/.'),

  H1('5. Frontend Architecture (overview)'),
  B('App.tsx is the SPA orchestrator (AppView: UPLOAD/READER; Tab enum for the six modules) holding top-level state: library, activeBook/Chapter, settings, user, tier, notebook, genMode.'),
  B('The five content modules (VOICE_SYNTH, NET_CAST, VISUAL_CORE, CINE_RENDER, MEM_LOG) are React.lazy + Suspense code-split (with lazyRetry); GEN_FILES, SYS_CONFIG, MY_ACCOUNT, MY_INBOX, AI_ASSISTANT and the selection layer (GlobalContextLayer) are eager.'),
  B('Detailed component and service design is in the SDD.'),

  H1('6. Backend Worker'),
  H2('6.1 Route map'),
  TABLE(['Route', 'Auth', 'Purpose'], [
    ['GET /api/config', 'none', 'Public config (Supabase URL/anon key, Stripe price IDs, geo country)'],
    ['POST /api/llm/generate', 'JWT', 'Unified text LLM proxy (Gemini/OpenAI/Anthropic/DeepSeek); rate + credit gated'],
    ['POST /api/gemini/…', 'JWT', 'Gemini proxy: generateContent (text/image/TTS), Veo predictLongRunning, operation poll, video-download'],
    ['POST /api/fal/image', 'JWT', 'FAL image generation (reserve-gated)'],
    ['POST /api/seedance/generate|poll|download', 'JWT', 'Seedance video task create / poll / download (model stashed at create)'],
    ['POST /api/stripe/checkout|portal|pack-checkout', 'JWT', 'Subscription checkout, billing portal, credit-pack checkout'],
    ['POST /api/stripe/webhook', 'signature', 'Stripe events (checkout, subscription, invoice, refund, dispute)'],
    ['GET /api/user/tier', 'JWT', 'get_user_credits (tier + balances)'],
    ['POST /api/account/delete', 'JWT', 'GDPR/CCPA erasure (non-cascade deletes → storage → auth admin delete)'],
    ['GET/POST /api/ref/code|stats|track|signup', 'mixed', 'Referral code/stats (JWT) and click/signup tracking'],
    ['GET /*', 'none', 'Serve SPA static assets (ASSETS binding)'],
  ], [34, 14, 52]),
  H2('6.2 Authentication'),
  B('getUserIdFromAuth(): POST Supabase /auth/v1/user with the bearer token; fail-closed — missing config → 503, invalid/expired → 401.'),
  H2('6.3 Credit gating & reservation'),
  B('checkCreditBalance(): pre-flight read of get_user_credits; fail-closed for media on transient Supabase errors, fail-open for cheap text. Cost = flat GATE_COSTS for text, real header-derived cost for media.'),
  B('reserveMedia() → reserve_credits RPC: atomic per-user hold keyed by usage_id (advisory lock, 10-min TTL) to prevent concurrent over-commit; releaseReservation() after the response.'),
  H2('6.4 Server-authoritative media metering'),
  B('withServerMediaBilling(): rewrites X-Db-* headers from the server’s own view — ensures X-Db-Usage-Id exists (unskippable charge), derives X-Db-Model from the request path, counts TTS chars + CJK chars from the body, sets X-Db-Images=1.'),
  B('injectVideoBilling(): sets real model + a constant X-Db-Seconds (duration-agnostic video pricing).'),
  B('Video model stashing: stashVideoModel(key→model, KV 1h) at generate; resolveVideoModel() at poll-success so the charge uses the real model even though billing lands at completion.'),
  B('recordUsage(): writes usage_logs idempotently (ON CONFLICT usage_id DO NOTHING), fired via ctx.waitUntil so it never blocks or corrupts a streamed media response.'),
  H2('6.5 Security'),
  B('SSRF: safeFetchUrl() requires HTTPS, rejects private/link-local hosts, and (for secret-bearing fetches) restricts to an allowlist (e.g. googleapis.com for Veo downloads).'),
  B('Key isolation: provider keys are env secrets injected only into upstream calls; never returned to the client.'),
  B('Stripe webhooks: HMAC-SHA256 verification with a 5-minute replay window and constant-time hex comparison; idempotent event handling.'),
  B('Rate limiting: checkRateLimit() — 100 requests / 60s per user via KV (bucketed, best-effort, no-op if KV unbound).'),
  B('Input validation: task ids and referral codes are regex-whitelisted and URL-encoded before upstream interpolation.'),
  H2('6.6 Stripe lifecycle'),
  B('Checkout (subscription + packs) and portal with a “No such customer” self-heal (clear the stale stripe_customer_id and retry by email).'),
  B('Webhook events: checkout.session.completed (pack → add_pack_credits; subscription → upsert + Free→Pro carry-over), subscription.updated/deleted, invoice.payment_failed/succeeded, charge.refunded (refund_pack_credits), charge.dispute.created.'),

  H1('7. Data Model'),
  H2('7.1 Core tables (Supabase/Postgres)'),
  TABLE(['Table', 'Purpose'], [
    ['profiles', 'Extended user profile (1:1 auth.users); first_seen_at drives free-tier metering; free_carried_over flag'],
    ['subscriptions', 'One row/user (UNIQUE): tier, status, Stripe ids, period, pack_credits_balance/purchased'],
    ['user_settings', 'Preferences + BYOK keys + per-modality model choices'],
    ['usage_logs', 'Append-only audit of every credit action (action, model, tokens, credits_cost, usage_id UNIQUE, session_id, book)'],
    ['bonus_credits', 'Permanent bonus pool (referral/promo/carry-over), balance per user'],
    ['credit_pack_purchases', 'Stripe pack purchases (session UNIQUE, refunded flag)'],
    ['credit_ledger', 'Immutable additions (purchase/bonus/renewal/refund) for history'],
    ['credit_reservations', 'Transient holds during generation (usage_id PK, 10-min TTL)'],
    ['user_books', 'Cloud library (metadata, chapters, bookmarks, text for TXT, pdf_outline, pdf_figures)'],
    ['user_notebook', 'Saved words/phrases/sentences/definitions/comments'],
    ['user_reading_state', 'Per-book active chapter'],
    ['user_synced_files', 'Metadata mirror of synced files'],
    ['referral_codes / referral_signups / referral_clicks', 'Referral codes, signup rewards (signup-only), legacy clicks'],
    ['user_notifications', 'Cross-device inbox state (read/cleared/items/bonus_seen/usage_period)'],
    ['sessions / events / generations', 'Analytics (visits, events, media generations) + reporting views'],
  ], [34, 66]),
  B('RLS: every user-owned table restricts rows to auth.uid(); service-role (Worker) performs privileged writes (usage/ledger/reservations/referral rewards).'),
  H2('7.2 Key RPCs'),
  TABLE(['Function', 'Behavior'], [
    ['get_user_credits(uid)', 'Returns tier, period, credits_used (capped), pack_credits, pack_purchased, bonus_credits'],
    ['deplete_wallet_on_usage()', 'AFTER-INSERT trigger on usage_logs; draws monthly → bonus → pack (never clamps history)'],
    ['reserve_credits / release_reservation', 'Atomic per-user hold / release keyed by usage_id (idempotent)'],
    ['add_pack_credits(uid, n)', 'Bump pack balance + purchased; ledger "purchase"'],
    ['add_bonus_credits[_reason](uid, n[, reason])', 'Upsert bonus balance; ledger "bonus"'],
    ['carry_over_free_credits(uid)', 'Once-ever atomic claim; convert unused free allowance to permanent bonus on upgrade'],
    ['refund_pack_credits / add_credit_note', 'Reverse a refunded pack / write a delta-0 history note'],
    ['award_referral_on_engagement()', 'Signup reward under caps + anti-abuse checks'],
  ], [34, 66]),

  H1('8. Credit & Billing Model'),
  B('Formula: credits = max(1, ceil(realCostCents × MARGIN / CENTS_PER_CREDIT)); MARGIN=3, CENTS_PER_CREDIT=1.'),
  B('Spend order (per charge): monthly allowance → bonus → pack. Media one-shot actions are rounded up to a multiple of 5 (ROUND5); high-frequency text stays cost-derived.'),
  B('Text billing uses real provider tokens for file-scaled actions (translate, chat, podcastScript, analyzeBookStructure, extractConcepts, extractChapterText, videoPrompt); other actions use a calibrated token footprint. Gemini cached input is billed at 10%.'),
  B('Media billing: TTS is script-aware (CJK ≈7.1 audio-tok/char, Latin ≈2.65) at ~$28.35/M audio-tokens; images per-unit by model; video per-second (constant 8s footprint).'),
  B('Tiers: free = 100 credits metered from signup (lifetime); pro = 1000 credits per Stripe period. Packs persist across downgrade; effective Pro model access only while active/trialing.'),
  NOTE('Known prod/staging drift was reconciled across migrations 029–039 (missing usage_logs columns, atomic reserve, one-row-per-user, packs-persist, refund/cancel records). Fingerprint prod vs staging before any billing migration.'),

  H1('9. External Integrations'),
  TABLE(['Provider', 'Used for', 'Auth injected by Worker'], [
    ['Google Gemini', 'Text, image, TTS, Veo video', 'x-goog-api-key / ?key='],
    ['BytePlus Seedance', 'Video (balanced)', 'Authorization: Bearer'],
    ['FAL.ai', 'Image (alt)', 'Authorization: Key'],
    ['OpenAI / DeepSeek', 'Text (OpenAI-compatible)', 'Authorization: Bearer'],
    ['Anthropic', 'Text (Claude)', 'x-api-key'],
    ['Stripe', 'Subscriptions, packs, portal, webhooks', 'Authorization: Basic (secret)'],
    ['Supabase', 'Auth, DB, Storage, RPC', 'anon + service-role keys'],
  ], [22, 40, 38]),

  H1('10. Non-Functional Requirements'),
  B('Security: fail-closed auth and media gating; server-authoritative metering; SSRF allowlist; signed idempotent webhooks; secret isolation + build-time scan.'),
  B('Reliability: idempotent usage (usage_id) and durable client-side write queue; atomic reservations prevent race over-spend; webhook/reward idempotency.'),
  B('Performance: edge proxy; code-split modules; local IndexedDB caches for reader text and generated media; context-cached chat prompts.'),
  B('Scalability: stateless Worker at the edge; per-user KV rate limit; Postgres triggers keep balances consistent.'),
  B('Observability: Cloudflare logs (full sampling, persisted); structured warn/error on provider/metering/webhook failures.'),

  H1('11. Build, Deploy & Operations'),
  B('npm run build → Vite → dist/ (+ postbuild secret scan). npm run test runs esbuild-bundled Node tests (source index, structure analysis, reader structure, audiobook formatting, rollback version, regression reader/chapters).'),
  B('Deploy: staging first (wrangler deploy --env staging), verify, then prod (wrangler deploy). Commit/push on request.'),
  B('Operational playbooks: calibrate ACTION_TOKENS/GATE_COSTS from usage_logs; audit credit_ledger vs usage_logs; monitor referral caps; fingerprint schemas before billing migrations.'),
  H2('11.1 Static-asset caching (deploy must be instant)'),
  B('Build emits CONTENT-HASHED chunks (new build = new filename). The HTML shell names those chunks, so a stale shell silently serves OLD chunks after a deploy ("shipped but still looks old").'),
  B('Default trap: Cloudflare serves static assets DIRECTLY, bypassing the Worker, and the edge cached index.html — so Worker response headers never applied and deploys lagged behind the edge TTL.'),
  B('Fix (three layers): (1) wrangler assets.run_worker_first=true (both envs) so the Worker intercepts asset responses; (2) Worker sets HTML → Cache-Control: no-store, must-revalidate, and /assets/* → public, max-age=31536000, immutable; (3) a Cloudflare Cache Rule — path eq "/" OR ends_with(path, ".html") → Bypass cache. CRITICAL: the SPA shell loads at "/", NOT "/index.html", so the rule MUST match "/". Net: the shell is never cached (instant deploys); hashed assets cache forever.'),
  B('Verify a deploy is live by the lazy CHUNK, not index-*.js (code-split: e.g. AudioBook-*.js has its own hash); fetch the chunk and grep -a a unique string marker (minified bundles read as binary).'),

  H1('12. Risks & Open Items'),
  B('Generated media not cloud-synced (local only) — future per-user storage bucket.'),
  B('@google/genai pinned at 1.30.0 (upgrades regressed structure analysis) — upgrades require re-testing.'),
  B('Per-line TTS cost scales with API quota; voice set is fixed; UI English-only.'),
];

// =========================================================================
// SDD
// =========================================================================
const sdd = () => [
  H1('1. Document Control'),
  TABLE(['Field', 'Value'], [
    ['Document', 'Software Design Document (SDD)'],
    ['Audience', 'Engineers implementing/maintaining the client, services and extraction pipeline'],
    ['Scope', 'Module design, services layer, extraction/reader pipeline, data structures, caching/sync, cross-cutting concerns, testing'],
  ], [26, 74]),

  H1('2. Architectural Overview'),
  P('The client is a layered React SPA: (1) an orchestrator (App.tsx) and UI components/modules; (2) a services layer wrapping AI, auth, billing, caching and sync; (3) a pure-utility layer for extraction, structure, pagination, sentence splitting and search. The Worker (see TDD) is the only backend the client talks to.'),

  H1('3. Frontend Module Design'),
  H2('3.1 Orchestration (App.tsx)'),
  B('Owns top-level state (library, activeBook/Chapter, activeTab, settings, user, tier, notebook, genMode, sidebar, notifUnread) and the UPLOAD vs READER views.'),
  B('Routes the active Tab to one of five lazy content modules via Suspense; passes a uniform prop bundle: { chapter, allChapters, fileContext, settings, bookId, bookTitle, callbacks }.'),
  B('lazyRetry wraps dynamic imports to reload once on a chunk fetch failure; ErrorBoundary isolates module crashes.'),
  B('Builds a full-text search index lazily (debounced) keyed by bookId + page width; navigation is pagination-independent (text anchors / source page / note link).'),
  H2('3.2 Content modules'),
  TABLE(['Module (file)', 'Responsibility'], [
    ['AudioBook.tsx (VOICE_SYNTH)', 'Reader render, bilingual split view, pagination, TTS playback + sentence alignment, translation, Define/Pronounce, ink/comment render'],
    ['PodcastPlayer.tsx (NET_CAST)', 'Podcast generation (per-line TTS), script segment sync, playback, in-flight survival across tab switches'],
    ['Visualizer.tsx (VISUAL_CORE)', 'Concept extraction, per-concept image generation, style/ratio cache keys, INITIATE/STOP state, tap-toggle overlay'],
    ['VideoSummary.tsx (CINE_RENDER)', 'Video generation (Veo/Seedance), player, iOS blob workarounds, RAI-blocked messaging'],
    ['Notebook.tsx (MEM_LOG)', 'Saved items list, filters, pronounce (cached-HD-or-free), mind map, exports (PNG/PDF/DOCX/XMind)'],
    ['AIAssistant.tsx (AI_ASSISTANT)', 'Tutor chat, multi-session history, Markdown render, mobile keyboard-aware full-screen panel'],
    ['GlobalContextLayer.tsx (selection layer)', 'Selection menu + Definition/Comment popups; layer-scoped selection; pronounce routing (free/HD)'],
    ['GeneratedFilesPanel.tsx (GEN_FILES)', 'Local/cloud media inventory, storage meter, sync/export/delete'],
  ], [32, 68]),
  H2('3.3 Shared UI (components/ui)'),
  B('Loader (CPU/engine spinner) is the single initiating-state loader everywhere (SCREAMING_SNAKE text). Alternate loaders (Scroll/Spinner/Matrix/Breath/Glitch + QuantumField) and TextType exist on disk but are intentionally not applied.'),
  B('EmptyState (idle states, module-icon + *_Core_Idle label), StatusMessage (error/success/hazard), CreditNotice, BrandMark (>_), ErrorBoundary.'),

  H1('4. Services Layer'),
  H2('4.1 gemini.ts (central AI service)'),
  B('getAi(): returns a GoogleGenAI client in direct-key mode (user BYOK) or proxy mode (baseUrl /api/gemini) so provider keys never enter the bundle.'),
  B('Model policy: GenMode (balanced/premium) + resolveModel map per function (translate, chat, quickDefinition, podcastScript → balanced/premium pairs; internal functions fixed to gemini-3-flash). setTTSModel/setImageModel/setVideoModel.'),
  B('Usage tracking: beginUsageSession/endUsageSession group a multi-call flow into one history line; trackUsage → optimistic local charge + logUsage with a usage_id (idempotent). Media units passed via X-Db-* headers.'),
  B('Generation functions: getBilingualDefinition, batchGetDefinitions, translate (dedup cache), createChatSession/sendMessageToChat, extractConcepts, generateConceptImage, generateSpeech (TTS), generatePodcastAudio (per-line), analyzeBookStructure, video (Veo/Seedance poll loops; VIDEO_BLOCKED on RAI/no-uri).'),
  H2('4.2 Other services'),
  B('supabase.ts: auth (email/OAuth/reset, consent stamping), getSession/getUser, logUsage (ON CONFLICT usage_id), account deletion.'),
  B('credits.ts: ensureCredits() pre-gate (cached-tier fast path), applyLocalCharge() (mirrors server spend order), INSUFFICIENT_CREDITS / VIDEO_BLOCKED sentinels, OPEN_ACCOUNT_EVENT.'),
  B('pricing.ts: cost registries + creditsForAction() (MARGIN/ROUND5), GATE_COSTS, ACTION_TOKENS, script-aware TTS costing.'),
  B('stripe.ts: checkout/pack/portal calls; getAvailableCredits().'),
  B('notifications.ts, referral.ts, analytics(utils): inbox derivation, referral codes/share, event/session tracking.'),

  H1('5. Extraction & Reader Pipeline'),
  P('The most complex subsystem: raw PDF/EPUB/TXT → structured text annotated with Private-Use-Area (PUA) sentinels → pagination-stable chapters → faithful reader render with per-sentence navigation.'),
  H2('5.1 Ingestion'),
  B('PDF (pdfjs-dist): getTextContent (glyphs + geometry), getStructTree (tagged roles), annotations (URL links), operator-list parsing for exact glyph positions, two-column detection, running header/footer removal, figure extraction (raster XObjects, area gate) → [[FIG id]] markers, [[PAGE n]] page markers.'),
  B('EPUB (jszip): native nav/NCX chapters, h1–h6 headings, img figures, CSS text-align/display → the same sentinels and markers as PDF, with offsets from native nav.'),
  B('TXT: heuristic heading detection (numbered/standalone titles) + topic expansion.'),
  H2('5.2 Structure derivation'),
  B('buildChaptersFromOutline (PDF/EPUB) and local heuristics build an ordered chapter list with [sourceStart, sourceEnd) offsets; multi-level hierarchy (Part→Chapter); analyzeBookStructure (Gemini) confirms title/author/chapters.'),
  B('Offset/content invariant: every character belongs to exactly one chapter; reading order = source order; offsets are stable only while sourceExtractorVersion matches.'),
  H2('5.3 PUA sentinels (representative)'),
  TABLE(['Sentinel', 'Meaning'], [
    ['U+E010 / E011 / E023', 'Center / right / explicit-left aligned block'],
    ['U+E012 / E013', 'List item / heading'],
    ['U+E018 / E029', 'First line flush / first-line indented'],
    ['U+E019 / E01A', 'Block quote / hanging entry (dialogue, CIP)'],
    ['U+E01B–E01F', 'Font-size tiers (0.72 → 1.50 em)'],
    ['U+E021 / E022 / E024', 'Decorative rule / set-off gap / verse hard break'],
    ['U+E02A / E02B / E02C', 'Hard page break / narrow attribution / small caps'],
    ['U+E014–E016', 'Two-column region markers'],
    ['[[PAGE n]] / [[FIG id]]', 'Page marker / figure placeholder (stripped before display)'],
  ], [30, 70]),
  NOTE('All PUA sentinels are stripped before display, TTS, translation and search — they never reach the user. grep files with PUA content using -a.'),
  H2('5.4 Rendering'),
  B('Pagination: computePageTargetSize() measures the real reader zone (width × height × font via DOM/canvas) so page budget tracks window/zoom/split/text-size; break priority: hard page-break → paragraph → line (lists/index) → sentence → forward sentence → soft space → figure keep-together.'),
  B('Bilingual split view: a CSS grid with shared row tracks (original-left / translation-right, each entry row aligned horizontally); 2-column-per-side layouts use the grid, not CSS multi-column.'),
  B('Footnotes: in-chapter (leading marker, resolved by key) vs endnotes (routed to Notes); markers gated against citations/times/years.'),
  B('Figures: PdfFigureBlock renders [[FIG id]] at the manifest colFrac width with caption/credit kept together.'),
  B('buildPageSentenceData() maps page text to a flat sentence map {pIndex,sIndex,globalIndex,text} for TTS/translation; tables split row-major, verse restores line breaks.'),
  H2('5.5 Versioning & tests'),
  B('sourceExtractorVersion gates render/load and purges stale cache; CHAPTER_TEXT_CACHE_VERSION bumps when the reader text pipeline changes.'),
  B('Node tests (esbuild-bundled): sourceIndex, structureAnalysis, readerStructure, audioBookFormatting, plus regression reader/chapters against golden output.'),

  H1('6. Key Data Structures (types.ts)'),
  B('Chapter — id, title, sourceStart/End, level/parentId, sourceHeading variants, page range.'),
  B('FileContext — extracted text + sourceKind, sourceFileName, sourceExtractorVersion, pdfOutline, pdfFigures, justified/first-line-indent flags.'),
  B('NotebookItem — text, type (word/phrase/sentence), definition, sourceChapter, book, comment, contextSource, inked.'),
  B('AppSettings — targetLanguage, highlightColor, inkLine, font, textSize, lineHeight, letterSpacing, textAlign, per-modality model ids.'),
  B('ReaderPageTarget — pagination-independent jump (text anchor / source page / note link).'),

  H1('7. Caching & Sync Design'),
  B('fileCache.ts (IndexedDB): generated media + reader text; LRU eviction with a ~1GB soft cap (protect source/figure files, evict regenerable media). Cache keys: bookId:chapterId:fileType:… (audio/podcast/video/concept-image/translation/figure-image).'),
  B('librarySync.ts: cloud-sync books, notebook, reading positions, notification state via Supabase; mergeLibrary/mergeNotebook dedup on login (book identity = title+format or filename+format; winner = newest/highest-version/with-content); debounced writes.'),
  B('figureSync.ts: getFileOrCloud (local-first, then cloud) for figures/concepts + sidecar metadata (audio timings, podcast title); figure sweep to back-fill cloud.'),
  B('Generated media (audio/image/video) is local-only today; books/notebook/reading-state/settings/notifications sync to the cloud.'),
  H2('7.1 Generated-file naming'),
  B('Every exported/saved file name is capitalized on the first segment and encodes its full scope so different-scope artifacts never collide. Formats: Voice-{Language}-{chapter}-pg{n}-{VOICE}.wav · Translation-{Language}-{chapter}-{figLabel}-{name}-Overlay.png | -Redraw.png · Podcast-{Language}-{chapter}-{Tone}-{host1}&{host2}.wav (Script-… .txt) · Concept-{chapter}-{Term}-{Style}-{Ratio}.png · Video-{chapter}-{Style}-{Resolution}.mp4 · Note-{chapter}-{type}-{text}.png · Mindmap-{book}-{chapterScope}-{itemTypeScope}.{pdf|docx|xmind} (scope = ALL_CHAPTERS/ALL_ITEMS when unfiltered, via mindMapFileBase()). Helpers: chapterFileLabel(), titleCase(x,max).'),
  B('The name is STAMPED at save time → already-cached files keep their old name; a rename only affects new generations. Internal caches are NOT user files: fileType \'concepts\' (the extracted concept list, Concepts-{chapter}.json, replayed to skip re-charging extractConcepts) is in HIDDEN_TYPES alongside chapter-text/source-file/figure-image/audio-batch/translation-mem, so GEN_FILES never shows it.'),

  H1('8. Cross-Cutting Concerns'),
  B('device.ts: isIOS()/isTouch() + WebKit workarounds (video prefers data/blob URL rules; skip Web-Audio analyser on iOS; tap-toggle hover overlays).'),
  B('Pronounce engine (pronunciationAudio.ts): free Web Speech default (with guessSpeechLang hint from utils/lang.ts), paid HD via Gemini TTS; iOS trap — the cache check before Web Speech must be synchronous (speak() is blocked once the tap gesture is lost to an await); a watchdog prevents stuck playing state; preferCached replays an already-paid HD clip for free.'),
  B('AI Assistant mobile keyboard: anchor the panel top to a constant (not visualViewport.top) and shrink height from the bottom; re-measure after the keyboard settles (iOS emits transient resize events).'),
  B('Loaders/idle: one CPU Loader for all initiating states; EmptyState idle; StatusMessage pruned to error/success/hazard.'),

  H1('9. Testing & Quality'),
  B('Automated: the npm test suite (pure-function reader/structure/index tests + regression against golden files) is the guardrail for the extraction pipeline — run headless across the test corpus before shipping any shared-helper edit.'),
  B('Manual: verify on real files (/root/testfiles), live console audits on the running pipeline (extraction + reader) rather than offline repros; audit the RENDER, not just extraction.'),
  B('Release flow: build → staging deploy → verify → prod deploy → commit/push on request; secret scan in postbuild.'),

  H1('10. Conventions'),
  B('TypeScript + React 19; Tailwind utility classes with a custom neon/void palette; lucide-react icons; Share Tech Mono for HUD/tech text.'),
  B('No HTML injection (Markdown rendered to React elements); PUA sentinels are internal-only; credit-affecting changes require server-authoritative enforcement.'),
];

// =========================================================================
// DESIGN SYSTEM (front-end UI/UX design rules, requirements & philosophy)
// =========================================================================
const design = () => [
  H1('1. Purpose & How to Use'),
  P('A consolidated, reusable guide to the visual language, interaction rules, and design philosophy of DecodEbook. Written to be reused as a starting ruleset for new projects and understood by coding agents (e.g. Claude Code). The authoritative, agent-friendly source is docs/UI_UX_DESIGN_SYSTEM.md; this document mirrors it for human review.'),
  B('Assumed stack: React + TypeScript + Tailwind CSS (utility-first) + lucide-react icons; CSS variables + a mirrored Tailwind theme expose the same tokens.'),
  B('Agents: treat Principles, Components, Content/Voice and the Agent checklist as hard constraints; reuse recipe names, don’t invent one-offs.'),

  H1('2. Identity'),
  P('A dark, high-contrast, cyberpunk “HUD” aesthetic: near-black “void” backgrounds, a single neon-cyan accent, a monospaced “tech” voice for chrome, and restrained neon glow. Content is calm and readable; the cyberpunk lives in the chrome.'),

  H1('3. Design Philosophy'),
  B('Fidelity to content over decoration — the reading surface is calm and user-controlled; cyberpunk styling lives in the chrome, never the content.'),
  B('One accent, used with restraint — neon-cyan is the only interactive/brand color; red is reserved for danger/stop; glow is seasoning. Beyond those, users pick one of 7 named highlight themes — always name a color by its user-facing theme name, not the Tailwind token.'),
  B('Single source of truth for chrome — every repeating surface is defined once as a named recipe; components compose it, never re-implement.'),
  B('Consistency is a feature — identical bar heights, control sizes, loaders, idle states, microcopy across all modules; divergence is a bug.'),
  B('State is always explicit — every async surface has the same five states (idle → loading → result → error → out-of-credits).'),
  B('Mobile and desktop are both first-class; honesty in microcopy and cost; fix at the mechanism, not with per-component patches.'),

  H1('4. Color System'),
  TABLE(['Role', 'Token', 'Value'], [
    ['Primary accent / brand / interactive', 'neon.cyan', '#00f3ff'],
    ['Danger / stop', 'neon.red', '#ff003c'],
    ['User highlight themes (7, name not token)', 'Neon Blue / Matrix Green / Laser Red / Solar Amber / Ultra Violet / Neural Pink / Cyber Yellow', '#00f3ff / #10b981 / #ff003c / #f59e0b / #a78bfa / #ff4fd8 / #FCEE0A'],
    ['Backgrounds (deepest → raised)', 'void.0 / void.1 / void.2', '#020202 / #050505 / #0a0a0c'],
    ['Text high / mid / dim', 'fg.hi / fg.mid / fg.dim', '#f4f4f5 / #a1a1aa / #8b8b95'],
    ['HUD edge', 'edge', 'rgba(0,243,255,0.15)'],
  ], [30, 38, 32]),
  B('Three-step background depth ladder (void-0 app → void-1 panel → void-2 card); no mid-grey page backgrounds.'),
  B('fg-dim is the minimum body text color (passes 4.5:1 on void-0). Zinc borders = content hierarchy; cyan borders = interactive HUD.'),
  B('Naming rule: neon.cyan / neon.red / void.* are semantic tokens (referenced as tokens). The user-selectable highlight themes always go by their on-brand NAME (Neon Blue, Solar Amber, Neural Pink…), never the raw Tailwind class underneath — names are the design vocabulary, classes are implementation.'),
  H2('4.1 Glow scale (never hand-write neon shadows)'),
  TABLE(['Token', 'Value', 'When'], [
    ['glow-ambient', '0 0 15px rgba(0,243,255,0.05)', 'resting panel halo'],
    ['glow-sm / glow-cyan', '0 0 10–15px rgba(0,243,255,0.30)', 'resting interactive'],
    ['glow-press', '0 0 20px rgba(0,243,255,0.60)', 'active / pressed'],
    ['glow-lg', '0 0 30px rgba(0,243,255,0.30)', 'hover lift'],
    ['glow-red', '0 0 12px rgba(255,0,60,0.80)', 'danger'],
  ], [26, 44, 30]),

  H1('5. Typography & Icons'),
  B('Body/UI: Inter. HUD/“tech” voice: Share Tech Mono (.font-tech) — mono + uppercase + wide tracking for module labels, toolbars, loaders.'),
  B('Content font: user-selectable (.content-font) applied to all source-derived reading content.'),
  B('Chrome type is small/dense: text-[10px]/[11px], font-bold, uppercase; HUD labels are SCREAMING_SNAKE. Mobile inputs ≥16px to avoid iOS zoom.'),
  B('Icons: lucide-react; each module owns one icon reused in tab + header + idle state. Brand mark: >_ (chevron + blinking underscore, shared BrandMark).'),

  H1('6. Spacing, Sizing & the Bar System'),
  B('Bar height: h-[42px] md:h-[50px] for every toolbar / minimized player bar (.hud-panel).'),
  B('In-bar controls: h-7 md:h-8 (28/32px) so every module’s frame height matches.'),
  B('Round icon buttons are 1:1 (equal w/h or aspect-square) PLUS !min-h-0.'),
  B('Primary action pill keeps ONE width across INITIATE/REGENERATE/STOP (min-w-[104px] md:min-w-[122px]).'),
  B('Radii: rounded-sm chips/controls, rounded-lg cards, rounded-full round buttons, rounded-2xl floating bars.'),
  NOTE('Touch-min trap: a global @media (pointer: coarse) rule forces min-height:44px; compact chrome must opt out with !min-h-0, or it becomes non-square on touch (the #1 “non-square button” bug). Respect safe-area insets.'),

  H1('7. Component Recipes (define once, compose)'),
  TABLE(['Recipe', 'Role'], [
    ['.hud-panel', 'Cyan-edged fixed-height interactive toolbar surface'],
    ['.content-panel', 'bg-void-2 + zinc border content/card surface'],
    ['.btn-action + .btn-go/.btn-stop', 'Primary action pill; INITIATE → REGENERATE, STOP while generating (abortable)'],
    ['.select-group (appearance-none)', 'Inline selectors, uniform width regardless of longest option; locked while busy'],
    ['Loader (single engine spinner)', 'The ONLY initiating loader; SCREAMING_SNAKE label, no sub-line, never scaled'],
    ['EmptyState', 'Module icon + *_Core_Idle label, centered, no sub-text'],
    ['StatusMessage (error/success/hazard)', 'The only tip component; 14px mono, optional CTA'],
    ['CreditNotice (hazard)', 'Balance-aware blocked-action notice; blocks before charging'],
    ['Modal/sidebar container', 'fixed inset-0 p-4 backdrop + w-full max-w-2xl h-[90dvh] panel (one pattern for all)'],
    ['Selection menu / paired popups', 'Mobile = full-width equal (flex-1) buttons; paired popups share width + header sizes'],
  ], [34, 66]),
  H2('7.1 Message catalog (by type, with scenario)'),
  TABLE(['Message', 'When & where (scenario)', 'Icon · color', 'Layout'], [
    ['Status tip — error (StatusMessage)', 'A generation/auth/billing action FAILS — in the module that ran it: VOICE_SYNTH/NET_CAST/VISUAL_CORE/CINE_RENDER (Retry), AuthModal + MY_ACCOUNT (inline), and "Source required" when a chapter can’t be indexed', '⚠ AlertTriangle · neon-red', 'Centered; wraps (sub max-w-xs); CTA w-[200px] h-9 mobile → auto desktop'],
    ['Status tip — success (StatusMessage)', 'An auth/billing action SUCCEEDS — inline under the AuthModal / MY_ACCOUNT form', '✓ CheckCircle2 · cyan', 'Centered; inline = single line'],
    ['Credit notice (CreditNotice → hazard)', 'A PAID action blocked by insufficient balance (checked BEFORE generating) — every module, the Define popup, the upload area, the figure overlay', '⚠ AlertTriangle · cyan + CTA', 'Centered; sub wraps, nbsp-bound; CTA adaptive'],
    ['Idle / empty (EmptyState)', 'Module open but nothing generated yet — module content area (Voice/Cast/Visual/Cine_Core_Idle, Mem_log_idle)', 'Module icon 48px opacity-20', 'Centered; wraps; same both platforms'],
    ['Transient toast (notifToast)', 'A fresh notification arrives — update / bonus grant / 90%-usage — pinned bottom-center above all', '16px Megaphone·cyan / Gift·amber / ⚠·red', 'Left-aligned, single line (truncate+clamp); max-w fits mobile, md:left-64 clears sidebar'],
    ['Translation out-of-credits (reader)', 'Translation blocked by credits — a FLOATING frameless CreditNotice over the translated (right) half, centered; per-paragraph slots render empty', 'CreditNotice (frameless)', 'Floating overlay (absolute, pointer-events-none wrapper) — never inline, or a block would strut the row-aligned grid'],
    ['Figure overlay (rendering/fail/nocredits)', 'While translating a figure (Redraw/Overlay): generating / errored (incl. region block) / blocked by credits — centered over the translated figure', '— / ⚠ red / CreditNotice', 'Centered overlay, overflow-clipped; fail auto-shortens on mobile'],
    ['Initiating text (Loader)', 'While a module actively generates after INITIATE — center of the module content', 'CPU/engine spinner', 'SCREAMING_SNAKE mono, centered, one size'],
  ], [22, 40, 18, 20]),

  H1('8. Layout & Responsive'),
  B('Breakpoints: mobile <640, tablet 640–1024, desktop >1024. Desktop multi-column; mobile single column, slide-out sidebar, modules minimize, tabs merge into header.'),
  B('Mobile bars go full reader-width with equal flex-1 buttons + small margins (no content-width scroll).'),
  B('Side-by-side content that must align row-by-row AND keep left/right ownership uses a CSS grid with shared row tracks — NOT CSS multi-column (flows drift).'),
  B('Never put a tall notice inside a row-aligned cell — it stretches the shared row track so the OTHER side struts too. Status/credit overlays must float (absolute on the relative container, pointer-events-none wrapper so content scrolls behind), anchored to the relevant half.'),
  B('Measure real layout zones (width × height × font) for size-sensitive budgets instead of hard-coded constants.'),
  B('Flex truncation: text ellipsizes only with truncate + min-w-0 on every flex ancestor AND a shrinkable parent — a shrink-0 ancestor won’t yield width, so truncate never fires and the overlong text shoves its siblings off-screen. Make the variable item shrink; pin fixed chrome (tabs/badges) with shrink-0.'),

  H1('9. Interaction & Motion'),
  B('transition-all/colors; press active:scale-[0.95–0.97]; entrance animate-fade-in(-up); cursor animate-blink.'),
  B('Glow escalates with interaction: glow-sm → hover glow-lg → active glow-press.'),
  B('Restraint: quick, functional motion only; no long/looping animations in core flows. Hover is desktop-only (tap-toggle on touch).'),
  B('One element, two gestures: tap/click = primary (e.g. expand to a lightbox, tap again to return); long-press (touch) / right-click (mouse) = context menu. Don’t overload double-tap/double-click.'),
  B('Ghost-click guard: the gesture that opens a tap-dismissible popup fires a synthetic click ~300ms later that hits the backdrop and closes it — stamp the open time and ignore backdrop dismissals for ~500ms.'),

  H1('10. Accessibility'),
  B('Body text ≥ fg-dim (4.5:1 on void-0). Focus: 2px neon-cyan :focus-visible outline (keyboard), suppressed for pointer.'),
  B('Touch targets ≥44px by default; compact chrome opts out deliberately but stays tappable. Dialogs: role/aria-modal, Esc, labelled, keyboard-navigable. Icon-only buttons carry aria-label.'),

  H1('11. Platform Rules (iOS / WebKit) — required'),
  B('Keyboard: size against visualViewport; anchor a full-screen panel’s TOP to a constant and shrink height from the bottom (never add visualViewport.top). Re-measure after the keyboard settles (iOS emits transient resize events).'),
  B('Sticky :hover on touch → make hover-reveal overlays tap-toggle (detect coarse pointer / maxTouchPoints).'),
  B('Audio gesture unlock: speak()/play() are blocked once the tap gesture is lost to an await — do cache/decision checks synchronously before speaking; add a watchdog so a blocked call can’t hang state.'),
  B('Inputs <16px zoom the viewport on focus (use ≥16px or lock maximum-scale on focus). Video: drop the #t= blob seek on iOS.'),

  H1('12. Content, Voice & Microcopy'),
  B('HUD/system text is SCREAMING_SNAKE with trailing … on loaders (GENERATING_MAP…, LOADING_MODULE…).'),
  B('Fixed module vocabulary (VOICE_SYNTH/NET_CAST/VISUAL_CORE/CINE_RENDER/MEM_LOG/AI_ASSISTANT); idle = *_Core_Idle; short names on mobile.'),
  B('Be concrete, not vague — removed “neural” mood words in favor of precise ones. The 7 highlight themes are two-word on-brand names (Neon Blue, Matrix Green, Laser Red, Solar Amber, Ultra Violet, Neural Pink, Cyber Yellow); use these names in UI and docs, never the Tailwind class.'),
  B('Errors state what failed + next step; credit tips state balance + cost + one CTA.'),

  H1('13. The Five-State Model (every async surface)'),
  TABLE(['State', 'User sees'], [
    ['Idle', 'EmptyState: module icon + *_Core_Idle label; controls ready'],
    ['Loading', 'Single engine Loader + SCREAMING_SNAKE label; action pill = STOP (abortable); controls locked'],
    ['Result', 'The content; action pill = REGENERATE'],
    ['Error', 'StatusMessage variant="error" + retry'],
    ['Out-of-credits', 'CreditNotice (hazard) + CTA; action never started'],
  ], [22, 78]),

  H1('14. Rules for AI Agents (do / don’t)'),
  H2('14.1 Do'),
  B('Use existing tokens and recipes; keep bar heights 42/50 and controls 28/32; make icon buttons square with !min-h-0.'),
  B('Give every async surface the five-state model; flip the action pill to STOP on start and make STOP abort.'),
  B('Write HUD text in SCREAMING_SNAKE; use the module’s own icon in its idle state; match paired popups; surface cost before paid actions.'),
  B('Handle iOS: sync-before-speak, constant-top keyboard panels, tap-toggle hovers, ≥16px inputs.'),
  H2('14.2 Don’t'),
  B('Invent a new loader/error box/toolbar; hand-write neon glows; use mid-grey backgrounds or text dimmer than fg-dim.'),
  B('Use CSS multi-column where rows must align; add visualViewport.top to a mobile panel top; let an await precede an iOS speak().'),
  B('Ship compact buttons without !min-h-0; use vague mood words when a concrete word exists.'),

  H1('15. Portability — reusing for a new project'),
  B('Keep the token layers (CSS vars + Tailwind mirror), the three-step depth ladder, and fg-hi/mid/dim.'),
  B('Pick one accent hue (swap #00f3ff), keep red for danger, regenerate the glow scale from the new hue.'),
  B('Pick a 2-font pairing (calm body + one “voice” font). Keep SCREAMING_SNAKE for a terminal feel, or soften for a non-cyberpunk brand.'),
  B('Reuse verbatim: the bar/control sizing system, the component recipes, the five-state model, the platform rules, and the agent checklist — these are brand-neutral.'),
  B('Re-skin, don’t re-architect: the single-source-of-truth discipline and state model are what make the system cohere, not the neon.'),
];

// ---- bilingual (Chinese) support ----------------------------------------
const renderBlocks = (blocks) => (blocks || []).map((bl) => {
  switch (bl.k) {
    case 'h1': return H1(bl.t);
    case 'h2': return H2(bl.t);
    case 'h3': return H3(bl.t);
    case 'b': return B(bl.t);
    case 'note': return NOTE(bl.t);
    case 'table': return TABLE(bl.h || [], bl.r || []);
    case 'p': default: return P(bl.t || '');
  }
});
const zhBanner = (title) => [
  PBREAK(),
  new Paragraph({ alignment: AlignmentType.CENTER, spacing: { after: 60 }, children: [T('简体中文版 · Chinese (Simplified)', { color: GREY, size: 20 })] }),
  new Paragraph({ alignment: AlignmentType.CENTER, spacing: { after: 240 }, children: [T(title, { bold: true, size: 44, color: CYAN })] }),
];
async function loadZh(name) {
  try { const m = await import('./i18n/' + name + '.mjs'); return m.default || []; }
  catch (e) { console.warn('  (no Chinese blocks for ' + name + ': ' + e.message + ')'); return []; }
}

// ---- emit ----------------------------------------------------------------
mkdirSync('docs', { recursive: true });
const DEFS = [
  ['docs/DecodEbook_PRD.docx', 'Product Requirements Document', 'Bilingual AI Reading Environment', prd, 'prd_zh', '产品需求文档 (PRD)'],
  ['docs/DecodEbook_TDD.docx', 'Technical Design Document', 'System Architecture, Backend & Data', tdd, 'tdd_zh', '技术设计文档 (TDD)'],
  ['docs/DecodEbook_SDD.docx', 'Software Design Document', 'Client, Services & Extraction Pipeline', sdd, 'sdd_zh', '软件设计文档 (SDD)'],
  ['docs/DecodEbook_UI_UX_Design_System.docx', 'UI/UX Design System & Philosophy', 'Reusable Front-End Design Rules & Guidelines', design, 'design_zh', 'UI/UX 设计系统与理念'],
];
for (const [path, title, sub, fn, zhName, zhTitle] of DEFS) {
  const en = fn();
  const zhBlocks = await loadZh(zhName);
  const body = zhBlocks.length ? [...en, ...zhBanner(zhTitle), ...renderBlocks(zhBlocks)] : en;
  const doc = build(title, sub, META('1.0'), body);
  const buf = await Packer.toBuffer(doc);
  writeFileSync(path, buf);
  console.log(`wrote ${path} (${Math.round(buf.length / 1024)} KB; zh blocks: ${zhBlocks.length})`);
}
