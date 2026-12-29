import type { Content, Part } from '@google/genai';

// The browser versions its source locally. The Worker binds this opaque version and the
// exact submitted excerpts into the quote fingerprint without receiving the whole book.
export const CHAT_SOURCE_VERSION = 'doc1:';
export const CHAT_EXCERPT_VERSION = 'excerpts1:';
export type ChatSource = { bookId: string; extractor: string; hash: string };

export async function digestChatInput(fields: unknown[]): Promise<string> {
  const bytes = new TextEncoder().encode(JSON.stringify(fields));
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  return Array.from(digest, b => b.toString(16).padStart(2, '0')).join('');
}

export async function chatDocumentVersion(
  owner: string, bookId: string, extractor: string, part: Part,
): Promise<string> {
  // Frame text and binary separately. Do not normalize whitespace, Unicode or page markers.
  const data = typeof part.text === 'string'
    ? ['text', part.text]
    : ['inline', part.inlineData?.mimeType, part.inlineData?.data];
  return CHAT_SOURCE_VERSION + await digestChatInput([CHAT_SOURCE_VERSION, owner, bookId, extractor, data]);
}

// Keep the full local revision for IndexedDB and history. The Worker can independently
// version this small reference, which incorporates that revision, without seeing the source file.
export async function retrievedChatPrompt(owner: string, source: ChatSource, book: string, model: string,
    excerpts: string, history: Content[], question: Part[]) {
  const part = { text: `Book reference: ${book || 'Untitled'}\nSource revision: ${source.hash}\nAnswer only from the selected excerpts. If they do not support an answer, say so.` };
  const extractor = CHAT_EXCERPT_VERSION + source.extractor;
  const hash = await chatDocumentVersion(owner, source.bookId, extractor, part);
  return {
    book, model, source: {bookId:source.bookId, extractor, hash},
    contents: [
      {role:'user', parts:[part]},
      {role:'user', parts:[{text:`Selected book excerpts:\n\n${excerpts}`}]},
      ...history,
      {role:'user', parts:question},
    ],
  };
}
