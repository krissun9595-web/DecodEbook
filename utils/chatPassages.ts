import { MAX_EMBEDDING_BYTES, MAX_EMBEDDING_CHARS, MAX_EMBEDDING_TEXTS } from './chatEmbeddingLimits';

const CHUNK_SIZE = 1200;
const OVERLAP = 160;

export type Passage = { start: number; end: number; text: string };

export function splitBook(text: string): Passage[] {
  const clean = text.replace(/\r/g, '').trim();
  if (!clean) return [];
  const out: Passage[] = [];
  let start = 0;
  while (start < clean.length) {
    let end = Math.min(clean.length, start + CHUNK_SIZE);
    if (end < clean.length) {
      // Limit the backward search to this window, including on long books with no punctuation.
      const window = clean.slice(start, end+1);
      const boundary = start + Math.max(window.lastIndexOf('\n\n'), window.lastIndexOf('. '), window.lastIndexOf('。'));
      if (boundary > start + CHUNK_SIZE * 0.55) end = boundary + 1;
      if (/[\uD800-\uDBFF]/.test(clean[end-1])) end--;
    }
    const value = clean.slice(start, end).trim();
    if (value) out.push({ start, end, text: value });
    if (end >= clean.length) break;
    start = Math.max(start + 1, end - OVERLAP);
    if (/[\uDC00-\uDFFF]/.test(clean[start])) start--;
  }
  return out;
}

// Count the bytes of JSON-escaped strings, including quotes and separators.
// A fixed number of CJK passages can exceed the Worker limit even at 1,200 characters each.
export function documentBatch(passages: Passage[], start: number): string[] {
  const encoder = new TextEncoder();
  const texts: string[] = [];
  let bytes = encoder.encode(JSON.stringify({ texts, task: 'document' })).length;
  let chars = 0;
  for (let i = start; i < passages.length && texts.length < MAX_EMBEDDING_TEXTS; i++) {
    const text = passages[i].text;
    bytes += encoder.encode(JSON.stringify(text)).length + (texts.length ? 1 : 0);
    chars += text.length;
    if (bytes > MAX_EMBEDDING_BYTES || chars > MAX_EMBEDDING_CHARS) break;
    texts.push(text);
  }
  if (!texts.length) throw new Error('Book passage is too large.');
  return texts;
}

function cosine(a: number[], b: number[]): number {
  let dot = 0, aa = 0, bb = 0;
  for (let i = 0; i < a.length; i++) { dot += a[i] * b[i]; aa += a[i] * a[i]; bb += b[i] * b[i]; }
  return aa && bb ? dot / Math.sqrt(aa * bb) : 0;
}

const queryTerms = (s: string) => new Set((s.toLocaleLowerCase().match(/[\p{L}\p{N}]{2,}/gu) || []).slice(0, 80));
function lexical(terms: Set<string>, passage: string): number {
  if (!terms.size) return 0;
  const words = passage.toLocaleLowerCase().match(/[\p{L}\p{N}]{2,}/gu) || [];
  const present = new Set(words);
  let hits = 0;
  for (const term of terms) if (present.has(term)) hits++;
  return hits / Math.sqrt(terms.size * Math.max(1, present.size));
}

export function searchQuery(question: string) {
  return question.trim().slice(0, CHUNK_SIZE).replace(/[\uD800-\uDBFF]$/, '');
}

// A short follow-up may have no searchable subject of its own. Carry one user
// question into this lookup only. Do not use generated answers as search evidence.
function refersBack(text: string) {
  return text.length <= 320 && (/\b(?:it|its|them|they|their|these|those|that|this|he|she|his|her)\b/i.test(text)
    || /^(?:why|how|continue|say more|elaborate|give (?:an|another) example|tell me more)[?.!\s]*$/i.test(text)
    || /(?:它们?|他们|她们|这(?:些|个|种|里|两|三)|那(?:些|个|种|里)|上述|前者|后者|上文|两者|刚才)|^(?:为什么|然后呢|继续|举个例子|展开说说)[?？。！\s]*$/.test(text));
}

export function retrievalTopic(question: string, previousQuestions: string[]): string {
  const current = question.trim();
  if (current && !refersBack(current)) return current;
  const prior = [...previousQuestions].reverse().find(q => q.trim() && !refersBack(q.trim())) ?? previousQuestions.at(-1);
  if (!prior) return current;
  const subject = prior.trim().slice(0, 420).replace(/[\uD800-\uDBFF]$/, '');
  return current ? current + '\n' + subject : subject;
}

function formatPassages(passages: Passage[]) {
  return passages.map((p, i) => `[Excerpt ${i + 1}; source characters ${p.start}-${p.end}]\n${p.text}`).join('\n\n');
}

// Raw microphone input has no transcript when browser dictation is unavailable.
// In a new chat, use a bounded sample without indexing a placeholder as a query.
export function sampleBookPassages(passages: Passage[]) {
  if (passages.length <= 8) return formatPassages(passages);
  return formatPassages(Array.from({length: 8}, (_, i) => passages[Math.round(i * (passages.length - 1) / 7)]));
}

// Keep ranked candidates separate from the final, source-ordered selection.
// This lets offline QA measure recall at k before deduplication and formatting.
export function rankBookPassages(passages: Passage[], vectors: number[][], queryVector: number[], question: string) {
  const query = queryTerms(question);
  const rows = passages.map((passage, i) => {
    const semantic = queryVector.length ? cosine(queryVector, vectors[i]) : 0;
    const terms = lexical(query, passage.text);
    return { passage, semantic, terms };
  });
  const maxTerms = Math.max(...rows.map(row => row.terms), 1e-6);
  return rows.map(row => ({ ...row, score: row.semantic * 0.82 + row.terms / maxTerms * 0.18 }))
    .sort((a, b) => b.score - a.score);
}

export function selectBookPassages(passages: Passage[], vectors: number[][], queryVector: number[], question: string) {
  const ranked = rankBookPassages(passages, vectors, queryVector, question);

  const crossChapter = /(?:\bcompare\b|\bcontrast\b|\bacross\b|\bthroughout\b|\boverall\b|\bboth\b|\bdifference\b|\bsimilar\b|发展|比较|对比|全书|整体|变化)/i.test(question);
  const separated = ranked.length > 2 ? ranked[0].score - ranked[2].score : 0;
  const lowConfidence = ranked[0].semantic < 0.48 || separated < 0.025;
  const limit = crossChapter || lowConfidence ? 8 : ranked[0].semantic > 0.68 && separated > 0.08 ? 3 : 5;
  const chosen: typeof ranked = [];
  for (const item of ranked) {
    if (chosen.length >= limit) break;
    // Prevent adjacent overlapping chunks from taking the whole context window.
    if (chosen.some(c => Math.abs(c.passage.start - item.passage.start) < CHUNK_SIZE * 1.4)) continue;
    chosen.push(item);
  }
  // Short sources may have only adjacent chunks. Preserve the missing evidence there.
  if (chosen.length < limit) {
    for (const item of ranked) {
      if (!chosen.includes(item)) chosen.push(item);
      if (chosen.length >= limit) break;
    }
  }
  chosen.sort((a, b) => a.passage.start - b.passage.start);
  return formatPassages(chosen.map(c => c.passage));
}
