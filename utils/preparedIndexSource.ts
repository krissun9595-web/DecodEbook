// Shared by the candidate server and retrieval client. Profile changes
// invalidate the whole prepared index, even if output dimensions are equal.
export const PREPARED_INDEX_PROFILE = 'text-v2-768-s1';

export function preparedIndexSource(source:string) {
  const text=source.replace(/\r\n?/g,'\n').normalize('NFC');
  const covered=text.slice(0,2_000_000).replace(/[\uD800-\uDBFF]$/, '');
  return {text,covered};
}
