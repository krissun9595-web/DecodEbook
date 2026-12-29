// A one-shot, expiring preview using only countTokens on fixed synthetic
// material. No data from the caller, vector generation, replies or database.
import { text } from '../chat-retrieval/fixture.mjs';
import { splitBook } from '../../utils/chatPassages.ts';
import { textInput, INDEX_MODEL } from '../../worker/bookIndexUsage.ts';

const en=textInput('In the west wing of the gallery, a volunteer catalogued a brass clock. The note called for one inspection in late summer. '.repeat(9)).content;
const zh=textInput('冬至前，馆员在北侧阅览室整理旧档案。他把三十七份记录装进青色纸盒，放回第三层书架。窗外落起细雪，图书馆照常在下午五点闭馆。'.repeat(16)).content;
const archived=splitBook(text).map(p=>textInput(p.text).content);
const alternating=n=>Array.from({length:n},(_,i)=>[en,zh][i%2]);
const examples=[
  ['en',[en],241],['zh',[zh],838],['pair',[en,zh],1079],
  ['small',alternating(12),6474],['chapters',archived,7101],
  ['english96',Array(96).fill(en),23136],['mixed96',alternating(96),51792],
  ['chinese64',Array(64).fill(zh),53632],
];
let used=false;
export default {async fetch(request,env){
  const id=__ID__,key=env.GEMINI_EMBEDDING_API_KEY;
  if(env.ENVIRONMENT!=='staging'||Date.now()>=__END__||new URL(request.url).pathname!=='/synthetic'||
     request.headers.get('X-Preview-Key')!==__ACCESS__||request.headers.get('X-Run')!==id)return new Response(null,{status:404});
  const ready=!!key?.trim()&&key!==env.GEMINI_API_KEY;
  if(request.method==='GET')return Response.json({id,ready});
  if(request.method!=='POST'||!ready||used||(await request.arrayBuffer()).byteLength||used)return new Response(null,{status:409});
  used=true;
  const stream=new ReadableStream({async start(controller){
    const emit=v=>controller.enqueue(new TextEncoder().encode(JSON.stringify({id,...v})+'\n'));
    let count=0;
    try{
      emit({stage:'start',at:Date.now()});
      for(const [label,items,expected] of examples){
        for(const format of items.length===1?['contents']:['contents','parts']){
          const contents=format==='contents'?items:[{parts:items.flatMap(v=>v.parts)}];
          const body=JSON.stringify({contents});
          if(++count>14||Date.now()>=__END__||new TextEncoder().encode(body).length>250000)throw Error();
          const start=Date.now();
          const r=await fetch('https://generativelanguage.googleapis.com/v1beta/'+INDEX_MODEL+':countTokens',{
            method:'POST',redirect:'manual',headers:{'x-goog-api-key':key,'Content-Type':'application/json'},
            body,signal:AbortSignal.timeout(9000),
          });
          const tokens=r.ok?(await r.json()).totalTokens:null;
          emit({label,format,units:items.length,expected,tokens:Number.isSafeInteger(tokens)?tokens:null,status:r.status,ms:Date.now()-start});
          if(!r.ok&&r.status!==400&&r.status!==413)throw Error();
        }
      }
      emit({stage:'complete',ok:true,count,at:Date.now()});
    }catch{emit({stage:'stopped',ok:false,count});}
    finally{controller.close();}
  }});
  return new Response(stream,{headers:{'Content-Type':'application/x-ndjson','Cache-Control':'no-store'}});
}};
