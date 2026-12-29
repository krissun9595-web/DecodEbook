// This module is linked only by the opt-in local test build.
import { getSession } from '../../services/supabase';
import { createPreparedSearch } from '../../services/preparedBookSearch';
import { retrieveBookPassages as local } from '../../services/chatRetrieval';
import { GUIDE_BOOK_ID } from '../../services/welcomeGuide';
import type { BookIndexRef } from '../../services/bookSearchCache';
export { INDEX_RETRY_EVENT, SearchLimitError } from '../../services/chatRetrieval';

function forAccount(owner:string){
  async function lookup(action:string,data:object,signal:AbortSignal) {
    const session=await getSession();
    if(location.origin!=='https://decodebook.test'||!session?.access_token||session.user.id!==owner)throw Error('Sign in again.');
    const response=await fetch('/qa/book-search/'+action,{method:'POST',body:JSON.stringify(data),signal,
      cache:'no-store',redirect:'error',headers:{'Content-Type':'application/json',Authorization:'Bearer '+session.access_token}});
    if(!response.ok)throw Error('Book search is unavailable.');
    return response.json();
  }
  return createPreparedSearch({
    manifest:(data,signal)=>lookup('manifest',data,signal),
    block:(data,signal)=>lookup('block',data,signal),
    query:(data,signal)=>lookup('query',data,signal),
  });
}
export async function restoreBookIndex(ref:BookIndexRef,signal:AbortSignal) {
  await forAccount(ref.owner)(ref.owner,ref.bookId,ref.content,signal);
}
export async function retrieveBookPassages(owner:string,bookId:string,sourceHash:string,sourceText:string,
  question:string,signal:AbortSignal,localOnly=false,fullText?:string) {
  if (localOnly || !question || !fullText || bookId===GUIDE_BOOK_ID) {
    return local(owner,bookId,sourceHash,sourceText,question,signal,true);
  }
  return forAccount(owner)(owner,bookId,fullText,signal,question);
}
