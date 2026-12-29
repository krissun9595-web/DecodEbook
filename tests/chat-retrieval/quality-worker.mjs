// A private synthetic comparison, never a deployed route. Real passage
// selection and chat Worker, isolated RPC fixture, aggregate output only.
import {startQuality,endQuality,vectors as embed} from './quality-provider.mjs';
import {questions,topicFor} from './quality-fixture.mjs';
import {text,book,hasEvidence,isCorrect} from './fixture.mjs';
import {handleChat} from '../../worker/chat.ts';
import {chatDocumentVersion,retrievedChatPrompt} from '../../utils/chatDocument.ts';
import {splitBook,searchQuery,rankBookPassages,selectBookPassages,retrievalTopic} from '../../utils/chatPassages.ts';
const model='gemini-3.6-flash', owner='synthetic-reader', bookId='field-notes-v1';
const encode=payload=>new Request('https://lab.invalid/',{method:'POST',body:JSON.stringify(payload)});
const check=(condition,code)=>{ if(!condition) throw Error(code); };
const statuses=['size','generation','usage','vector_http','vector_input','count','quote','send','budget','key','start','finish','delivery'];
async function experiment(env,emit) {
  let stage='setup';
  try{
    startQuality(env);
    const started=Date.now();
    const passages=splitBook(text);
    check(passages.length===30 && questions.length===9,'size');
    emit({stage,started,characters:text.length,passages:passages.length});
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

    for(const version of ['old','candidate']){
      stage=version+'-index';
      const start=Date.now();
      const index=await embed(version,passages.map(p=>p.text),'document');
      const indexMs=Date.now()-start;
      emit({stage,indexMs,tokens:index.meter.tokens,dimensions:index.vectors[0].length});
      for(const [i,sample] of questions.entries()){
        stage=version+'-'+sample.id;
        const question=sample.question;
        const topic=topicFor(sample,retrievalTopic);
        const t=Date.now();
        const query=await embed(version,[searchQuery(topic)],'query');
        const queryMs=Date.now()-t;
        const q=query.vectors[0];
        const ranked=rankBookPassages(passages,index.vectors,q,topic);
        const hit=k=>sample.evidence.length?hasEvidence(sample,ranked.slice(0,k).map(r=>r.passage.text).join('\n')):null;
        const chosen=selectBookPassages(passages,index.vectors,q,topic);
        const evidence=sample.evidence.length?hasEvidence(sample,chosen):null;
        const fields={stage,queryMs,queryTokens:query.meter.tokens,hit3:hit(3),hit8:hit(8),
          evidence,parts:(chosen.match(/\[Excerpt /g)||[]).length};
        // First answer sampled with both models. Other baseline rows measure retrieval only.
        if(version==='old' && i>0 || evidence===false){emit({...fields,skipped:true});continue;}
        const prior=sample.prior?[{role:'user',parts:[{text:sample.prior}]},
          {role:'model',parts:[{text:'What detail are you looking for?'}]}]:[];
        const prompt=await retrievedChatPrompt(owner,source,book,model,chosen,prior,[{text:question}]);
        const quote=await call('quote',prompt);
        const result=await call('send',{...prompt,id:quote.id,maximum:quote.maximum});
        check(!result.partial && current.p_input===measurement.input && result.charged===measurement.credits,'delivery');
        const elapsed=Date.now()-t;
        emit({...fields,correct:isCorrect(sample,result.text),input:measurement.input,output:measurement.output,
          cached:measurement.cached,credits:measurement.credits,replyMs:elapsed,
          ...(i===0?{firstMs:elapsed+(version==='old'?indexMs:0)}:{})});
      }
    }
    const m=endQuality();
    emit({stage:'complete',...m,ok:m.old===39 && m.candidate===39 && m.micro<=120000,ended:Date.now()});
  }catch(e){
    emit({stage,ok:false,stopped:true,reason:statuses.includes(e?.message)?e.message:'execution',...endQuality()});
  }
}
let used=false;
export default {
  async fetch(req,env) {
    const deadline=Math.min(__END__,Date.UTC(2027,0,1)-600000);
    if (req.headers.get('X-Preview-Key')!==__ACCESS__ || Date.now()>=deadline ||
      new URL(req.url).pathname!=='/synthetic' || env.ENVIRONMENT!=='staging')return new Response(null,{status:404});
    const ready=!!env.GEMINI_API_KEY && !!env.GEMINI_EMBEDDING_API_KEY &&
      env.GEMINI_API_KEY.trim()!==env.GEMINI_EMBEDDING_API_KEY.trim();
    if(req.method==='GET')return Response.json({ready,id:__ID__});
    if(!ready || req.method!=='POST' || used || !__ENABLED__ || req.headers.get('X-Run')!==__ID__)return new Response(null,{status:409});
    if((req.body && (await req.arrayBuffer()).byteLength) || used || Date.now()>=deadline)return new Response(null,{status:409});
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
