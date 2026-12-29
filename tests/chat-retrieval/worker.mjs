// Fixed synthetic fixture, available for one authenticated request in a short-lived preview.
// No request body, arbitrary prompt, customer account, persistent route, secret export or database.
import { start, metrics, finish } from './provider.mjs';
import { cases, text, book, hasEvidence, isCorrect } from './fixture.mjs';
import { handleChatEmbeddings } from '../../worker/chatEmbeddings.ts';
import { handleChat } from '../../worker/chat.ts';
import { creditsForAction } from '../../services/pricing.ts';
import { chatDocumentVersion, retrievedChatPrompt } from '../../utils/chatDocument.ts';
import { splitBook, documentBatch, searchQuery, selectBookPassages } from '../../utils/chatPassages.ts';
const model='gemini-3.6-flash', owner='synthetic-reader', bookId='field-notes-v1';
const encode=payload=>new Request('https://lab.invalid/',{method:'POST',body:JSON.stringify(payload)});
const check=(condition,code)=>{ if(!condition) throw Error(code); };
const credit=(input,output)=>creditsForAction('chat',model,{inTok:input,outTok:output,cachedTok:0});
async function experiment(env,emit) {
  const passages=splitBook(text), vectors=[];
  let stage='initial', passed=0;
  try {
    start(env);
    check(passages.length>12 && passages.length+cases.length<=48,'size');
    emit({stage,characters:text.length,passages:passages.length,queries:cases.length,at:Date.now()});
    const embed=async(texts,task)=>{
      // The isolated synthetic experiment has its own hard cap in provider.mjs.
      const res=await handleChatEmbeddings(encode({texts,task}),owner,env.GEMINI_EMBEDDING_API_KEY,
        async (_,count)=>metrics().embeddings+count<=48?'allow':'limit');
      check(res.ok && metrics().last?.kind==='vectors','embedding');
      const data=await res.json();
      check(data.vectors?.length===texts.length,'dimensions');
      return data.vectors;
    };
    stage='index';
    const t0=Date.now();
    while(vectors.length<passages.length) {
      const batch=documentBatch(passages,vectors.length);
      vectors.push(...await embed(batch,'document'));
    }
    emit({stage,ms:Date.now()-t0,vectors:vectors.length,dimensions:vectors[0].length,requests:metrics().vectorCalls});
    const extractor='["txt","qa-1"]';
    const source={bookId,extractor,hash:await chatDocumentVersion(owner,bookId,extractor,{text})};
    let current,measurement,dispatched;
    async function rpc(name,p) {
      check(p.p_user===owner,'owner');
      if(name==='billing_chat_quote'){
        current=p; measurement=null; dispatched=false;
        return {id:p.p_quote,state:'quoted',available:1000,maximum:p.p_max,expires:new Date(Date.now()+120000).toISOString()};
      }
      check(current && p.p_quote===current.p_quote,'quote');
      if(name==='billing_chat_start'){
        check(!dispatched && current.p_fingerprint===p.p_fingerprint && p.p_max===current.p_max,'start');
        dispatched=true;
        return {state:'running',dispatch:true,maximum:p.p_max};
      }
      check(name==='billing_chat_finish' && dispatched && !measurement,'finish');
      measurement=p.p_result;
      if(measurement.outcome!=='measured')return {state:'released'};
      return {state:'settled',charged:Math.min(measurement.credits,current.p_max),maximum:current.p_max};
    }
    const call=async (route,prompt)=>{
      const res=await handleChat(encode(prompt),route,owner,env.GEMINI_API_KEY,rpc);
      const data=await res.json();
      check(res.ok && data.state===(route==='quote'?'quoted':'settled'),route);
      return data;
    };
    for (const sample of cases) {
      stage=sample.id;
      const question=sample.question, t1=Date.now();
      const [q]=await embed([searchQuery(question)],'query');
      const queryMs=Date.now()-t1;
      const excerpts=selectBookPassages(passages,vectors,q,question);
      const evidence=sample.evidence.length ? hasEvidence(sample,excerpts) : null;
      const prompt=await retrievedChatPrompt(owner,source,book,model,excerpts,[],[{text:question}]);
      const whole={book,model,source,contents:[{role:'user',parts:[{text}]},prompt.contents.at(-1)]};
      const baseline=await call('quote',whole);
      const fullTokens=current.p_input;
      const quote=await call('quote',prompt);
      const retrievedTokens=current.p_input;
      const fields={stage,evidence,excerpts:(excerpts.match(/\[Excerpt /g)||[]).length,queryMs,
        fullTokens,retrievedTokens,fullMax:baseline.maximum,max:quote.maximum};
      if(evidence===false) {
        emit({...fields,skipped:true});
        continue;
      }
      const t2=Date.now();
      const result=await call('send',{...prompt,id:quote.id,maximum:quote.maximum});
      const {input,output,cached,thoughts,credits,supplier}=measurement;
      const correct=isCorrect(sample,result.text);
      const ok=correct && !result.partial && input===retrievedTokens && result.charged===credits;
      if(ok) passed++;
      emit({...fields,ok,correct,input,output,cached,thoughts,credits,supplier,fullAtSameOutput:credit(fullTokens,output),
        generationMs:Date.now()-t2});
    }
    const counts=metrics();
    emit({stage:'complete',passed,...counts,ok:counts.matches===cases.length && passed===cases.length &&
      counts.generations===cases.length && counts.samePrompt && counts.micro<=46000,at:Date.now()});
  } catch (err) {
    const code=['bindings','size','embedding','dimensions','quote','send','generation','budget','usage'].includes(err?.message)
      ? err.message:'execution';
    emit({stage,code,ok:false,stopped:true,...metrics()});
  } finally { finish(); }
}
let used=false;
export default {
  fetch(req,env) {
    const deadline=Math.min(__END__,Date.UTC(2027,0,1)-600000);
    if (req.headers.get('X-Preview-Key')!==__ACCESS__ || Date.now()>=deadline ||
      new URL(req.url).pathname!=='/synthetic' || env.ENVIRONMENT!=='staging')return new Response(null,{status:404});
    const ready=!!env.GEMINI_API_KEY && !!env.GEMINI_EMBEDDING_API_KEY &&
      env.GEMINI_API_KEY.trim()!==env.GEMINI_EMBEDDING_API_KEY.trim();
    if(req.method==='GET')return Response.json({ready,id:__ID__});
    if(!ready || req.method!=='POST' || used || !__ENABLED__ || req.headers.get('X-Run')!==__ID__)return new Response(null,{status:409});
    used=true;
    const encoder=new TextEncoder();
    const stream=new ReadableStream({
      async start(controller) {
        try {
          await experiment(env,event=>controller.enqueue(encoder.encode(JSON.stringify({id:__ID__,...event})+'\n')));
        } finally {controller.close();}
      },
    });
    return new Response(stream,{headers:{'Content-Type':'application/x-ndjson','Cache-Control':'no-store'}});
  },
};
