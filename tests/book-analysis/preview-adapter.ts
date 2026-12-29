// Only wired into the isolated QA build. Every call is intercepted by Playwright.
// A production build never imports this module.
import type { PrepareBook } from '../../services/bookPreparation';

async function call(action:string, data:object, signal:AbortSignal) {
  if (location.origin!=='https://decodebook.test') throw Error('Verification origin required');
  const response=await fetch('/qa/book-analysis/'+action,{
    method:'POST',body:JSON.stringify(data),signal,redirect:'error',cache:'no-store',
    headers:{'Content-Type':'application/json'},
  });
  if (!response.ok) throw Error('Book preparation is temporarily unavailable.');
  return response.json();
}

export const prepareBook:PrepareBook=async (_owner,file,signal,onStored)=>{
  const start=await call('begin',{content:file.content,kind:file.sourceKind,extractor:file.sourceExtractorVersion},signal);
  if (start.state==='insufficient') return {state:'insufficient',tier:start.tier};
  if (!start.job || !start.structure || !(start.total>=1 && start.total<=4096)) throw Error('Could not prepare this book.');
  if (start.state!=='reused') {
    onStored(0,start.total);
    for(let i=1;i<=start.total;i++){
      const ack=await call('batch',{job:start.job,ordinal:i},signal);
      if (ack.saved!==i) throw Error('Book search is incomplete.');
      onStored(ack.saved,start.total);
    }
  }
  return {state:'prepared',structure:start.structure,commit:async(item,active)=>{
    const result=await call('commit',{job:start.job,book:item.book,uploadDate:item.uploadDate},active);
    if(result.state!=='settled')throw Error('Could not verify the saved book.');
  }};
};
