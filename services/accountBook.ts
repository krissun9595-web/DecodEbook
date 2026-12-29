import { getSession } from './supabase';
import { createPreparedBookClient } from './preparedBookClient';
import { createPreparedSearch } from './preparedBookSearch';
import { rememberRetrieval, type RetrievalOperation } from '../utils/retrievalOperation';

const createClient=(operation?:RetrievalOperation)=>createPreparedBookClient(async(owner,action,data,signal)=>{
  const session=await getSession();
  if (!session?.access_token || session.user.id!==owner) throw new Error('Sign in again to access this book.');
  const response=await fetch('/api/book-preparation/'+action,{
    method:'POST',redirect:'error',cache:'no-store',signal,
    headers:{'Content-Type':'application/json',Authorization:'Bearer '+session.access_token},
    body:JSON.stringify(data),
  });
  if (action==='query') rememberRetrieval(operation,response);
  return response;
});

const client=createClient();
export const prepareAccountBook=client.prepare;
class LegacyEdition extends Error {}

// Only a positive owner-bound legacy classification authorizes the old path.
// An unavailable manifest, incomplete block or timeout must preserve the draft.
export async function searchAccountBook(owner:string,bookId:string,source:string,signal:AbortSignal,question?:string,
  operation?:RetrievalOperation) {
  const transport=(operation ? createClient(operation) : client).search(owner);
  const search=createPreparedSearch({...transport,async manifest(ref,active){
    const info=await transport.manifest(ref,active);
    if (info && 'state' in info && info.state==='legacy') throw new LegacyEdition();
    if (!info)throw new Error('Book search is temporarily unavailable.');
    return info;
  }});
  try { return await search(owner,bookId,source,signal,question); }
  catch(error) {
    if (error instanceof LegacyEdition) return null;
    throw error;
  }
}
