// Read-only interface for the integrated workflow. No document generation,
// wallet, or upload methods exist on this path. A missing response from a
// prepared edition cannot silently switch to a different vector space.
import { readIndex, writeIndex } from './chatIndex';
import { checksum, decodeVectorPacket, encodeVectors } from '../utils/bookIndexVectors';
import { PREPARED_INDEX_PROFILE as profile, preparedIndexSource } from '../utils/preparedIndexSource';
import { isEmbeddingVector, MAX_EMBEDDING_TEXTS } from '../utils/chatEmbeddingLimits';
import { splitBook, selectBookPassages, searchQuery } from '../utils/chatPassages';

type Book = {bookId:string; source:string};
type Part = {ordinal:number;count:number;checksum:string};
type Manifest = Book & {profile:string; revision:string; parts:Part[]};
type Bound = Book & {profile:string;revision:string};
export type PreparedSearchTransport = {
  manifest(book:Book, signal:AbortSignal):Promise<Manifest|null>;
  block(ref:Bound & {ordinal:number}, signal:AbortSignal):Promise<Part & {body:string;revision:string;profile:string}>;
  query(ref:Bound & {question:string}, signal:AbortSignal):Promise<{revision:string;profile:string;vector:number[]}>;
};
const digest=/^[a-f0-9]{64}$/;
const unavailable=()=>new Error('Book search is not ready yet.');

export function createPreparedSearch(transport:PreparedSearchTransport) {
  return async (owner:string,bookId:string,content:string,signal:AbortSignal,question?:string)=>{
    if (!owner || !bookId || !content?.trim()) throw unavailable();
    const source=await checksum(new TextEncoder().encode(content));
    const ref={bookId,source};
    const passages=splitBook(preparedIndexSource(content).covered);
    if (!passages.length || passages.length>4096) throw unavailable();
    const load=async()=>{
      signal.throwIfAborted();
      const meta=await transport.manifest(ref,signal);
      signal.throwIfAborted();
      if (meta===null && question===undefined) return null;
      if (!meta || meta.bookId!==bookId || meta.source!==source || meta.profile!==profile ||
          typeof meta.revision!=='string' || !digest.test(meta.revision) ||
          !Array.isArray(meta.parts) || !meta.parts.length || meta.parts.length>passages.length ||
          !meta.parts.every((p,i)=>p?.ordinal===i+1 && Number.isSafeInteger(p.count) &&
            p.count>0 && p.count<=MAX_EMBEDDING_TEXTS && typeof p.checksum==='string' && digest.test(p.checksum)) ||
          meta.parts.reduce((sum,p)=>sum+p.count,0)!==passages.length) throw unavailable();
      const {revision}=meta;
      const bound={...ref,profile,revision};
      const prefix=owner+':'+bookId+':'+profile+':';
      const key=prefix+revision;
      const local=await readIndex(key);
      const vectors:number[][]=[];
      let changed=false;
      for (const part of meta.parts) {
        signal.throwIfAborted();
        if (local?.count===passages.length && Array.isArray(local.vectors) && local.vectors.length===passages.length){
          const slice=local.vectors.slice(vectors.length,vectors.length+part.count);
          const cached=await encodeVectors(slice).catch(()=>null);
          if (cached?.checksum===part.checksum) { vectors.push(...slice); continue; }
        }
        const packet=await transport.block({...bound,ordinal:part.ordinal},signal);
        if (packet?.ordinal!==part.ordinal || packet.checksum!==part.checksum) throw unavailable();
        const rows=await decodeVectorPacket(packet,profile,revision,part.count);
        if(rows.some(row=>!row.some(x=>x!==0)))throw unavailable();
        vectors.push(...rows);
        changed=true;
      }
      signal.throwIfAborted();
      if (changed) await writeIndex({key,count:vectors.length,vectors,updatedAt:Date.now()},prefix,signal).catch(()=>{});
      return {vectors,bound};
    };
    const entry=typeof navigator!=='undefined' && navigator.locks
      ? await navigator.locks.request('decodebook-prepare-'+owner+'-'+source,{signal},load)
      : await load();
    signal.throwIfAborted();
    if (question===undefined) return '';
    if (!entry || !question.trim()) throw unavailable();
    const result=await transport.query({...entry.bound,question:searchQuery(question)},signal);
    signal.throwIfAborted();
    if (result?.profile!==profile || result.revision!==entry.bound.revision ||
      !isEmbeddingVector(result.vector) || !result.vector.some(x=>x!==0)) throw unavailable();
    return selectBookPassages(passages,entry.vectors,result.vector,question);
  };
}
