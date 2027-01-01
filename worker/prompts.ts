// ============================================================================
// Server-side prompt registry. The client ships NO prompt text — each call site
// sends a sentinel part `@@DBP@@{"k":"<key>","v":{...vars}}` and the worker
// expands it here before forwarding to the model. Templates are verbatim ports
// of the former client strings (services/gemini.ts) — change them ONLY here.
// ============================================================================

import { CORE_VIDEO_SECONDS, ULTRA_VIDEO_MODEL, videoTier } from '../services/pricing';

export const PROMPT_SENTINEL = '@@DBP@@';

type Vars = Record<string, any>;

// Podcast host personas by tone (formerly HOST_CONFIG desc1/desc2 in PodcastPlayer.tsx).
const PODCAST_PERSONAS: Record<string, { desc1: string; desc2: string }> = {
  'Engaging':       { desc1: 'warm male narrator, curious and enthusiastic', desc2: 'sharp female analyst, adds depth and counterpoints' },
  'Aggressive':     { desc1: 'intense male commander, speaks with raw energy', desc2: 'calculating female operative, cold precision in every word' },
  'Incisive':       { desc1: 'quick-witted male investigator, asks piercing questions', desc2: 'all-knowing female oracle, delivers insights melodically' },
  'Humorous':       { desc1: 'bold male comedian, delivers punchlines with gravel voice', desc2: 'witty female sidekick, quick comebacks and wordplay' },
  'Instructive':    { desc1: 'authoritative male professor, explains with deep resonant voice', desc2: 'eager female learner, asks thoughtful questions softly' },
  'Cyber-Noir':     { desc1: 'gruff male private eye, speaks in short hard-boiled sentences', desc2: 'mysterious female informant, speaks smoothly with hidden motives' },
  'Sarcastic':      { desc1: 'sardonic male hacker, dripping with irony', desc2: 'deadpan female AI, responds literally to sarcasm' },
  'Philosophical':  { desc1: 'deep-voiced male elder, speaks in measured profound statements', desc2: 'gentle female questioner, probes with calm curiosity' },
  'Debate':         { desc1: 'confident male advocate, builds arguments persuasively', desc2: 'fierce female challenger, dismantles arguments with eloquence' },
  'Street-Samurai': { desc1: 'battle-hardened male warrior, speaks with gruff authority', desc2: 'elegant female strategist, precise and melodic' },
  'Corpo-Rat':      { desc1: 'deep-voiced male executive, speaks with boardroom authority', desc2: 'sharp female corporate climber, energetic and agreeable' },
};

// Apply the audio direction to the final render too. A resumed scene may
// have been prepared before audio was enabled and must remain reusable.
export const coreRenderPrompt = (scene: string) =>
  `${scene.trim()}\nSound: Only natural ambient sounds synchronized with the scene. No dialogue, narration, singing or music.`;

const videoGuidance = (model: string): string => {
  if (videoTier(model) === 'core') {
    return `Describe one ${CORE_VIDEO_SECONDS}-second widescreen shot in concise English. Include one or two natural ambient sounds that match the action. No dialogue, narration, singing or music. No on-screen text, subtitles, captions or watermarks. Return only the scene description.`;
  }
  const base = 'The output video MUST NOT contain any text, subtitles, captions, or watermarks. Focus entirely on purely visual storytelling and atmosphere.';
  if (model === ULTRA_VIDEO_MODEL) {
    return `Describe a single eight-second, widescreen shot in concise English, up to 120 words. Use representative places and objects, no recognizable people or characters. Specify natural ambient sounds. No speech, narration or music. Return only the scene. ${base}`;
  }
  if (/^veo/i.test(model || '')) {
    return `Depict ideas SYMBOLICALLY and CONCEPTUALLY — do NOT depict or name real, identifiable public figures or specific real individuals (this model rejects them, so the whole generation fails after a long wait); use representative scenes, anonymous silhouettes, environments, objects, and abstract imagery instead. ${base}`;
  }
  return base;
};

const TEMPLATES: Record<string, (v: Vars) => string> = {
  // ── figures ────────────────────────────────────────────────────────────────
  figureLabels: ({ lang }) =>
    `This image is a figure/diagram from a book. Find EVERY piece of text rendered inside it (node/box labels, axis labels, captions drawn on the image) and translate each into ${lang}. Return {"labels": [...]} where each label is {"box":[ymin,xmin,ymax,xmax] as INTEGERS 0–1000 normalized to the image height/width (ymin,xmin = top-left; ymax,xmax = bottom-right — the TIGHT rectangle around exactly that text run), "original": the source text, "translated": the ${lang} text}. Give one label per distinct text run; make each box tight. Keep acronyms and untranslatable proper nouns as-is. Return {"labels": []} if the image has no text.`,

  figureRedraw: ({ lang, width, height }) =>
    `You are editing this existing diagram image. Output an image with the EXACT SAME pixel dimensions${width && height ? ` (${width}×${height} pixels)` : ''}, aspect ratio, and framing as the input, with the diagram filling the whole frame edge-to-edge just like the input (no added margin, padding, border, or background bars). Translate ONLY the text into ${lang}. CRITICAL: keep every box, rectangle, circle, arrow, connector, line, icon, colour, and their SIZES and POSITIONS pixel-for-pixel identical to the input. Do NOT resize, shrink, enlarge, re-space, move, or re-layout any box or element to fit the translated text — even when the translation is shorter or longer than the original, the box stays the exact same size and place; fit the translated text inside the original box, shrinking the font if needed. Only the text characters change; the geometry is frozen. Keep acronyms and untranslatable proper nouns as-is. Output only the edited image.`,

  // ── document structure ─────────────────────────────────────────────────────
  docStructure: () =>
    `Analyze the document structure. Return a valid JSON object with 'title', 'author', and 'chapters' (an array of ordered readable sections with 'id' (number), 'title' (string), 'description' (string), optional 'sourceHeading' with the exact visible heading text, and optional 'pageStart'/'pageEnd' numbers if page markers like [[PAGE N]] are present). Include readable front/back matter such as foreword, preface, introduction, prologue, epilogue, afterword, appendices, notes, and bibliography when they appear as substantial sections. Do NOT include title page, cover page, copyright page, contents, or table of contents as chapters. Ensure the JSON is clean and strictly follows this schema.`,

  docStructureSys: () =>
    `You are a specialized document parser. Your output must be ONLY a valid JSON object. Do not include markdown code blocks (\`\`\`json), conversational text, or introductions. If the document is large or represented by a LONG_SOURCE_OUTLINE, identify ordered readable sections from the heading candidates, including foreword and afterword pages, and preserve exact headings in sourceHeading. Never return title page, cover page, copyright page, contents, or table of contents as chapters.`,

  // ── translation ────────────────────────────────────────────────────────────
  phrase: ({ lang, fragment }) =>
    `Translate this short phrase to ${lang}. Return ONLY the translation, no added context.\n\n${fragment}`,

  passage: ({ lang, tokenPrefix, passage }) =>
    `Translate this single complete passage to ${lang}. Return ONLY the translated passage as one string. Do not split semicolon-separated names into separate list items. Tokens like [[${tokenPrefix}_0]] are protected personal names: copy every token exactly, keep each token in its original position, and do not translate or alter tokens. Preserve the paragraph meaning.\n\nPassage:\n${passage}`,

  segments: ({ lang, count, batchJson }) =>
    `Translate these source segments to ${lang}.\n\nReturn ONLY a JSON array of objects. Every output object MUST have exactly these fields:\n- "id": copy the input id exactly\n- "translation": the translation for only that same input segment\n\nHard alignment rules:\n- Return exactly ${count} objects.\n- Copy every id exactly once. Do not invent, omit, rename, sort, merge, or split ids.\n- Translate each segment independently. Never attach translation from a previous or later segment.\n- If a segment is a sentence fragment, translate only that fragment; do not complete it from surrounding context.\n- Preserve personal names exactly, including initials and generational suffixes such as "V. Harwood Bocker, III" and "Robert Lawrence, III".\n- Do not treat "III" or a single-letter initial period as a sentence boundary.\n\nInput segments:\n${batchJson}`,

  translate: ({ lang, text }) =>
    `Translate the following to ${lang}. Return ONLY translation.\n\n${text}`,

  // ── definitions ────────────────────────────────────────────────────────────
  defineIn: ({ lang, text }) =>
    `Act as a reading assistant. Analyze and define this text in ${lang}: "${text}". Output strictly a concise, insightful definition or explanation. No introductory phrases.`,

  defineOwn: ({ text }) =>
    `Act as a reading assistant. Analyze and define this text in its own language: "${text}". Output strictly a concise, insightful definition or explanation. No introductory phrases.`,

  defineBoth: ({ lang, text }) =>
    `Act as a reading assistant. For the text "${text}", give two concise, insightful definitions: "original" in the text's own language, and "translated" in ${lang}. No introductory phrases.`,

  // ── podcast ────────────────────────────────────────────────────────────────
  podcastScript: ({ tone, lang, title, host1, host2, desc1, desc2 }) => {
    const p = PODCAST_PERSONAS[tone] || { desc1: desc1 || 'leads the discussion', desc2: desc2 || 'responds and adds counterpoints' };
    return `Create a ${tone} podcast dialogue about the chapter "${title}" in ${lang}. Keep the conversation concise (max 600 words). Use EXACTLY these two hosts:\n\n- ${host1}: ${p.desc1}\n- ${host2}: ${p.desc2}\n\nCHARACTER CONSISTENCY RULES (CRITICAL):\n- ${host1} speaks with the SAME energy, vocabulary, and attitude in EVERY single line. If they are gruff, they are gruff even when agreeing. If they are enthusiastic, they stay enthusiastic even when confused. NEVER let a character become generic or neutral.\n- ${host2} speaks with the SAME energy, vocabulary, and attitude in EVERY single line. Their style must be distinctly DIFFERENT from ${host1} in sentence length, word choice, and tone.\n- Write each line so it could ONLY have been said by that character. A reader should identify the speaker without seeing the name prefix.\n- Alternate speakers frequently. Never have the same speaker talk for more than 3 consecutive lines.\n\nFORMAT RULES:\n- Output JSON with 'episodeTitle' and 'script'.\n- The 'script' MUST be formatted as lines of dialogue, one per line.\n- Each line MUST start with EXACTLY "${host1}:" or "${host2}:" (no bold, no brackets, no variations).\n- Example:\n${host1}: Welcome to the show!\n${host2}: Thanks for having me.`;
  },

  // ── concepts / video ───────────────────────────────────────────────────────
  concepts: ({ title }) =>
    `Identify 3 key concepts from "${title}". Return as JSON array of objects with 'term', 'definition', and 'visualPrompt'.`,

  videoScene: ({ title, style, videoModel }) =>
    `Create a cinematic visual description for a summary of "${title}" in ${style} style. IMPORTANT: ${videoGuidance(videoModel)}`,

  // ── chat ───────────────────────────────────────────────────────────────────
  chatSys: () =>
    `You are a reading assistant. The user message begins with a stable book reference, followed by selected excerpts from that book. Answer from the selected excerpts and relevant recent conversation only. Never invent book facts. If the excerpts do not support a reliable answer, say what is missing instead of guessing. Refer to excerpt labels when useful, but do not expose character offsets. Format replies in clean Markdown with short paragraphs, lists when helpful, and **bold** for key terms.`,
};

/** Expand one sentinel string, or return it unchanged if it isn't one / is malformed. */
function expandString(s: string): string {
  if (!s.startsWith(PROMPT_SENTINEL)) return s;
  try {
    const { k, v } = JSON.parse(s.slice(PROMPT_SENTINEL.length));
    const tpl = TEMPLATES[k];
    return tpl ? tpl(v || {}) : s;
  } catch {
    return s;
  }
}

/** Recursively expand every sentinel string inside a request body (contents, parts,
 *  systemInstruction / system_instruction, messages — any shape). Mutates + returns the object. */
export function expandPromptSentinels<T>(node: T): T {
  if (typeof node === 'string') return expandString(node) as unknown as T;
  if (Array.isArray(node)) {
    for (let i = 0; i < node.length; i++) node[i] = expandPromptSentinels(node[i]);
    return node;
  }
  if (node && typeof node === 'object') {
    for (const key of Object.keys(node as any)) {
      (node as any)[key] = expandPromptSentinels((node as any)[key]);
    }
    return node;
  }
  return node;
}

/** If the raw JSON body contains the sentinel, parse → expand → rebuild the Request. */
export type SceneOptions = { videoModel?: string; resolution?: unknown; format?: unknown };
export async function maybeExpandRequestPrompts(request: Request, scene?: SceneOptions): Promise<Request> {
  if (request.method !== 'POST') return request;
  const raw = await request.clone().text();
  if (!raw.includes(PROMPT_SENTINEL)) return request;
  try {
    const body = JSON.parse(raw);
    // Read the actual scene template before expansion. No fee or token
    // estimate from the browser is trusted. Ignore sentinels in book text.
    if (scene && request.headers.get('X-Db-Action') === 'videoPrompt') {
      const last = body?.contents?.[0]?.parts?.at(-1)?.text;
      if (typeof last === 'string' && last.startsWith(PROMPT_SENTINEL)) {
        const ref = JSON.parse(last.slice(PROMPT_SENTINEL.length));
        if (ref?.k === 'videoScene' && typeof ref.v?.videoModel === 'string') {
          scene.videoModel = ref.v.videoModel;
          scene.resolution = ref.v.resolution;
          scene.format = ref.v.format;
        }
      }
    }
    const expanded = expandPromptSentinels(body);
    return new Request(request, { body: JSON.stringify(expanded) });
  } catch {
    return request;
  }
}
