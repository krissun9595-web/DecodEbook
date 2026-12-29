// This opaque hint belongs to a single question. Never persist it in a book,
// a pending chat ticket or a user message. It cannot authorize a quote or debit.
export const RETRIEVAL_HEADER = 'X-Db-Retrieval';
export const isRetrievalToken = (s:unknown):s is string =>
  typeof s==='string' && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(s);

export type RetrievalOperation = {token?:string};

export function retrievalHeaders(operation?:RetrievalOperation):Record<string,string> {
  return isRetrievalToken(operation?.token) ? {[RETRIEVAL_HEADER]:operation.token} : {};
}

export function rememberRetrieval(operation:RetrievalOperation|undefined,response:Response) {
  if (!operation || !response.ok) return;
  const token=response.headers?.get?.(RETRIEVAL_HEADER);
  if (isRetrievalToken(token)) operation.token=token;
}
