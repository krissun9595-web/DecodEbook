import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { Part } from '@google/genai';
import type { FileContext } from '../types';
import { resolveModel, sendPersonalChat, usesPersonalChatKey, type ChatSession, type GenMode } from '../services/gemini';
import { checkChat, confirmChat, pendingChat, quoteChat, rememberChat,
  type ChatOffer, type ChatPrompt, type ChatStatus, type Shortfall, type Ticket } from '../services/chatBilling';
import { retrieveBookPassages, SearchLimitError } from '../services/chatRetrieval';
import { retrievedChatPrompt } from '../utils/chatDocument';
import { retrievalTopic } from '../utils/chatPassages';
import type { RetrievalOperation } from '../utils/retrievalOperation';

export const RECORDED_QUESTION = '[Audio Input]';

export interface Message {
  role: 'user' | 'model';
  text: string;
  charged?: number;
  partial?: boolean;
  localGreeting?: true;
}

// Use only displayed conversation pairs. Prior retrieval prompts, the panel greeting and
// audio attachments must never be copied into the next billable request.
const recentHistory=(messages:Message[],limit=24000)=>{
  const kept:Message[]=[];
  let remaining=limit;
  for(let i=messages.length-1;i>0 && kept.length<10;i-=2){
    const question=messages[i-1], answer=messages[i];
    if(question.role!=='user' || answer.role!=='model' || answer.localGreeting) break;
    const length=question.text.length+answer.text.length;
    if(length>remaining) break;
    kept.unshift(question,answer);
    remaining-=length;
  }
  return kept.map(m=>({role:m.role,parts:[{text:m.text}]}));
};

type Turn = {
  prompt: ChatPrompt;
  question: string;
  prefix?: Message[];
  voice: boolean;
  quote: ChatOffer | null; // null only in personal-key mode
};
type Options = {
  owner?: string;
  mode: GenMode;
  file: FileContext | null;
  title?: string;
  bookId?: string;
  activeId: string | null;
  session: ChatSession | null;
  messages: Message[];
  visible: boolean;
  refreshBalance: (owner: string) => Promise<void>;
  onAnswer: (turn:Turn,reply:Message) => void;
};
const expired='The request changed before it could be sent. Please send it again.';
export const creditLabel=(n:number)=>n.toLocaleString('en-US')+(n===1?' credit':' credits');

// Keep editable text, previous turns and the active session intact until an answer arrives.
// A synchronous ref guards double clicks before React can disable a button.
export function useChatTurn({owner='',mode,file,title,bookId='',activeId,session,messages,visible,refreshBalance,onAnswer}:Options) {
  const [busy,setBusy]=useState<'checking'|'sending'|'stopping'|null>(null);
  const [releaseAt,setReleaseAt]=useState<number|null>(null);
  const [notice,setNotice]=useState('');
  const [shortfall,setShortfall]=useState<Shortfall|null>(null);
  const [ticket,setTicket]=useState<Ticket|null>(null);
  const [checkingStatus,setCheckingStatus]=useState(false);
  const active=useRef<AbortController|null>(null);
  const checking=useRef(false);
  const version=useRef(0);
  const attempts=useRef(0);
  const clearNotice=()=>{ setShortfall(null); setNotice(''); };
  const stop=()=>{
    if (busy==='sending') setBusy('stopping');
    active.current?.abort();
  };

  useLayoutEffect(()=>{
    clearNotice();
    setBusy(null);
    setReleaseAt(null);
    attempts.current=0;
    setCheckingStatus(false);
    setTicket(pendingChat(owner,bookId));
    return ()=>{
      version.current++;
      checking.current=false;
      active.current?.abort();
      active.current=null;
    };
  },[owner,bookId,activeId,file]);
  useLayoutEffect(()=>{
    if (busy==='checking') {
      active.current?.abort();
      setNotice('Mode changed. Send your question again.');
    }
    setShortfall(null);
  },[mode]);
  const request=async (question:string,prefix?:Message[],voiceParts?:Part[])=>{
    if (!question || !session || session.source.bookId!==bookId || !file || active.current || ticket) return;
    const controller=active.current=new AbortController();
    setBusy('checking');
    clearNotice();
    try {
      const personal=usesPersonalChatKey();
      const history=recentHistory(prefix ?? messages);
      const previousQuestions=history.filter(m=>m.role==='user' && m.parts[0].text!==RECORDED_QUESTION)
        .map(m=>m.parts[0].text);
      const topic=retrievalTopic(voiceParts ? '' : question,previousQuestions);
      const operation:RetrievalOperation|undefined=personal ? undefined : {};
      const passages=await retrieveBookPassages(owner,bookId,session.source.hash,session.searchText,topic,
        controller.signal,personal,file.isText ? file.content : undefined,operation);
      const prompt=await retrievedChatPrompt(owner,session.source,title || '',resolveModel('chat',mode),
        passages,history,voiceParts || [{text:question}]);
      if (controller.signal.aborted || active.current!==controller) return;
      if (personal!==usesPersonalChatKey()) { setNotice(expired); return; }
      const turn={prompt,question,prefix,voice:!!voiceParts};
      if (personal) {
        await sendTurn({...turn,quote:null},controller);
        return;
      }
      const q=await quoteChat(owner,prompt,controller.signal,operation);
      if (controller.signal.aborted || active.current!==controller) return;
      if (q.state==='quoted') {
        // Hold the same click guard across retrieval, quote and send, including in Strict Mode.
        await sendTurn({...turn,quote:q},controller);
      } else if (q.state==='insufficient') {
        setShortfall(q);
        void refreshBalance(owner);
      } else {
        setNotice({
          busy:'The service is busy. Please try again in a moment.',
          signed_out:'Please sign in again before sending.',
          too_large:'This question and its selected excerpts are too large to process. No credits used.',
          unsupported:'This input could not be processed in full. No credits used.',
          unavailable:'Could not check credits. No credits used. Please try again.',
        }[q.state]);
      }
    } catch (error) {
      if (!controller.signal.aborted && active.current===controller) {
        setNotice(error instanceof SearchLimitError ? error.message :
          'Could not search this book. No credits used. Please try again.');
      }
    } finally {
      if (active.current===controller) { active.current=null; setBusy(null); }
    }
  };

  const receipt=(t:Ticket,result:ChatStatus|Shortfall,turn?:Turn)=>{
    if (result.state==='pending') {
      setTicket(t);
      const expires=result.expires && Date.parse(result.expires);
      if (expires && Number.isFinite(expires)) setReleaseAt(expires);
      setNotice(result.held ? creditLabel(t.maximum)+' reserved. Checking the final charge.'
        : 'The charge is unconfirmed. Check the status before sending again.');
      return;
    }
    rememberChat(owner,bookId,null);
    setTicket(null);
    setReleaseAt(null);
    setNotice('');
    void refreshBalance(owner);
    if (result.state==='insufficient') setShortfall(result);
    if (result.state==='requote') setNotice('The request changed before it could be sent. Please send it again.');
    if (result.state==='released') setNotice('No credits used. Send your question again.');
    if (result.state==='settled') {
      if (result.text && turn) onAnswer(turn,{role:'model',text:result.text,charged:result.charged,partial:result.partial});
      else setNotice(creditLabel(result.charged)+' used. The reply was interrupted. See Credit History.');
    }
  };
  const check=async ()=>{
    if (!ticket || checking.current) return;
    const v=version.current;
    checking.current=true;
    setCheckingStatus(true);
    const result=await checkChat(owner,ticket);
    if (v!==version.current) return;
    checking.current=false;
    setCheckingStatus(false);
    receipt(ticket,result);
  };
  useEffect(()=>{
    if (!ticket || !visible || checkingStatus) return;
    // A dropped reply is polled briefly, then once more when its hold expires. An offline
    // tab also reconciles on reconnect. Neither of these paths can start another generation.
    const reconnect=()=>{ void check(); };
    window.addEventListener('online',reconnect);
    const delay=attempts.current===0 ? 1250 : attempts.current<3 ? 5000 :
      releaseAt && attempts.current===3 ? Math.max(1000,releaseAt-Date.now()+1000) : null;
    const timer=delay===null ? undefined : setTimeout(()=>{ attempts.current++; void check(); },delay);
    return ()=>{ clearTimeout(timer); window.removeEventListener('online',reconnect); };
  },[ticket,visible,checkingStatus,releaseAt]);

  const sendTurn=async (turn:Turn,controller:AbortController)=>{
    const {prompt,quote}=turn;
    if (prompt.model!==resolveModel('chat',mode) || !!quote===usesPersonalChatKey() ||
        (quote && Date.parse(quote.expires)<=Date.now())) { setNotice(expired); return; }
    setBusy('sending');
    attempts.current=0;
    try {
      if (!quote) {
        const text=await sendPersonalChat(prompt.model,prompt.contents,controller.signal);
        if (text && active.current===controller && !controller.signal.aborted) onAnswer(turn,{role:'model',text});
        return;
      }
      const t={id:quote.id,maximum:quote.maximum};
      rememberChat(owner,bookId,t);
      const result=await confirmChat(owner,prompt,t,controller.signal);
      if (active.current===controller) receipt(t,result,turn);
    } catch {
      if (active.current===controller) {
        if (quote) setTicket({id:quote.id,maximum:quote.maximum});
        else setNotice('Request interrupted. Check usage with your provider.');
      }
    }
  };

  return {busy,notice,shortfall,ticket,checkingStatus,clearNotice,request,stop,check,
    personal:usesPersonalChatKey()};
}
