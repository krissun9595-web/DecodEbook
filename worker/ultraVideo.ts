import { CORE_VIDEO_SIZE, ULTRA_VIDEO_FORMAT, ULTRA_VIDEO_MODEL, ULTRA_VIDEO_SECONDS,
  VIDEO_CLIP_CREDITS } from '../services/pricing';
import { costUUID, type CostObserver, type Observation } from './aiCost';
import { guardDelivery } from './aiDelivery';

type Trial = Parameters<typeof guardDelivery>[0] & {
  ULTRA_VIDEO_TRIAL_ACCOUNT?: string;
  ULTRA_VIDEO_RELEASE?: string;
  GEMINI_API_KEY?: string;
  SUPABASE_SERVICE_ROLE_KEY?: string;
};
type Identity = {userId:string; email?:string; emailConfirmed?:boolean};

// A tier response is a UI hint only. Re-check the verified identity at both
// paid endpoints, including when an old tab is reusing a scene description.
export async function ultraPreview(env:Trial, user:Identity):Promise<boolean> {
  if (!guardDelivery(env) || !env.GEMINI_API_KEY ||
      !env.SUPABASE_SERVICE_ROLE_KEY || !user.emailConfirmed || !user.email ||
      !costUUID(user.userId)) return false;
  if (env.ENVIRONMENT==='production') return !env.ULTRA_VIDEO_TRIAL_ACCOUNT && env.ULTRA_VIDEO_RELEASE===ULTRA_VIDEO_FORMAT;
  if (env.ENVIRONMENT!=='staging' || env.ULTRA_VIDEO_RELEASE || !/^[a-f0-9]{64}$/.test(env.ULTRA_VIDEO_TRIAL_ACCOUNT || '')) return false;
  const email = new TextEncoder().encode(user.email.trim().toLowerCase());
  const digest = await crypto.subtle.digest('SHA-256', email);
  return Array.from(new Uint8Array(digest), n => n.toString(16).padStart(2,'0')).join('') === env.ULTRA_VIDEO_TRIAL_ACCOUNT;
}

const MAX_REPLY = 16 * 1024 * 1024;
async function boundedJson(message:Request | Response, max:number) {
  if (Number(message.headers.get('content-length')) > max) throw Error();
  const reader = message.body?.getReader();
  if (!reader) throw Error();
  const decoder = new TextDecoder('utf-8',{fatal:true});
  const parts:string[] = [];
  let n = 0;
  try {
    for (;;) {
      const {done,value} = await reader.read();
      if (done) break;
      n += value.byteLength;
      if (n > max) throw Error();
      parts.push(decoder.decode(value,{stream:true}));
    }
    parts.push(decoder.decode());
    return JSON.parse(parts.join(''));
  } catch {
    void reader.cancel().catch(()=>{});
    throw Error('Invalid response');
  }
}

// Walk ISO BMFF boxes by declared lengths. A JSON success, a thumbnail,
// or an ftyp prefix alone is insufficient evidence for a paid render.
type Box = {kind:string; start:number; end:number};
export function clipInfo(bytes:Uint8Array) {
  const view = new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
  const u32 = (n:number) => view.getUint32(n);
  const tag = (n:number) => String.fromCharCode(...bytes.subarray(n,n+4));
  const boxes = (parent:Box):Box[] => {
    const out:Box[]=[];
    for (let i=parent.start;i<parent.end;) {
      if (out.length>=1024 || i+8>parent.end) throw Error();
      const size = u32(i), header = size===1 ? 16 : 8;
      const end = !size ? parent.end : i+(size===1 ? Number(view.getBigUint64(i+8)) : size);
      if (end>parent.end || end<i+header) throw Error();
      out.push({kind:tag(i+4),start:i+header,end});
      i=end;
    }
    return out;
  };
  try {
    const root = boxes({kind:'',start:0,end:bytes.length});
    const movie = root.find(b=>b.kind==='moov');
    if (!movie || !root.some(b=>b.kind==='ftyp') ||
        !root.some(b=>b.kind==='mdat' && b.end-b.start>=1024)) return;
    let duration=0, audio=0, width=0, height=0;
    for (const track of boxes(movie).filter(b=>b.kind==='trak')) {
      const entries=boxes(track);
      const media=entries.find(b=>b.kind==='mdia');
      if (!media) continue;
      const stream=boxes(media);
      const handler=stream.find(b=>b.kind==='hdlr');
      const header=stream.find(b=>b.kind==='mdhd');
      if (!handler || !header || handler.start+12>handler.end) continue;
      const type=tag(handler.start+8);
      if (type!=='vide' && type!=='soun') continue;
      const wide=bytes[header.start]===1;
      const scale=header.start+(wide ? 20 : 12);
      if (scale+(wide?12:8)>header.end || u32(scale)===0) return;
      const seconds=(wide ? Number(view.getBigUint64(scale+4)) : u32(scale+4)) / u32(scale);
      if (type==='soun') { audio=seconds; continue; }
      const tk=entries.find(b=>b.kind==='tkhd');
      if (!tk || tk.end-tk.start<84 || duration) return;
      width=u32(tk.end-8)/65536;
      height=u32(tk.end-4)/65536;
      duration=seconds;
    }
    return {duration,audio,width,height};
  } catch { return; }
}

const amount = (n:unknown):number|null => Number.isSafeInteger(n) && (n as number)>=0 && (n as number)<1e8 ? n as number : null;
export function videoCounters(usage:any) {
  const split = usage?.output_tokens_by_modality;
  const byType = (kind:string) => {
    if (!Array.isArray(split)) return null;
    const rows = split.filter(part=>part?.modality===kind);
    return rows.length===1 ? amount(rows[0].tokens) : null;
  };
  // Modalities, totals, and thoughts can overlap. Preserve them independently.
  return {input:amount(usage?.total_input_tokens),cached:amount(usage?.total_cached_tokens),
    output:amount(usage?.total_output_tokens),video:byType('video'),text:byType('text'),audio:byType('audio'),
    thoughts:amount(usage?.total_thought_tokens),tools:amount(usage?.total_tool_use_tokens),
    total:amount(usage?.total_tokens)};
}

function readClip(reply:any) {
  if (reply?.status!=='completed' || reply.model?.replace?.(/^models\//,'')!==ULTRA_VIDEO_MODEL ||
      !Array.isArray(reply.steps)) return;
  const clips=reply.steps.flatMap(step=>step?.type==='model_output' && Array.isArray(step.content)
    ? step.content.filter(item=>item?.type==='video') : []);
  if (clips.length!==1 || clips[0].mime_type!=='video/mp4' || typeof clips[0].data!=='string') return;
  const raw=atob(clips[0].data);
  const data=new Uint8Array(raw.length);
  for (let i=0;i<raw.length;i++) data[i]=raw.charCodeAt(i);
  const info=clipInfo(data);
  if (!info || info.width!==1280 || info.height!==720 || Math.abs(info.duration-ULTRA_VIDEO_SECONDS)>0.1 ||
      Math.abs(info.audio-ULTRA_VIDEO_SECONDS)>0.25) return;
  return {data,info};
}

interface VideoWallet {
  reserve:(id:string,credits:number)=>Promise<number|Response>;
  release:(id:string)=>Promise<void>;
  settle:(id:string,counters:ReturnType<typeof videoCounters>)=>Promise<boolean>;
}

const fail=(status:number,error:string) => Response.json({error},{status,headers:{'cache-control':'no-store'}});
const failed=() => fail(502,'No verified clip was returned. No rendering credits were used.');
const inactive=() => fail(410,'Ultra video is unavailable for new clips.');

// A single inline request, with no saved vendor interaction or background job.
// Never retry a render. Only the idempotent wallet insert may be retried.
export async function renderUltra(request:Request,env:Trial,auth:Identity,wallet:VideoWallet,observe?:CostObserver) {
  if (!(await ultraPreview(env,auth))) return inactive();
  const id=costUUID(request.headers.get('X-Db-Usage-Id'));
  if (!id || request.headers.get('X-Db-Action')!=='videoUltra' ||
      request.headers.get('X-Db-Session')!=='Video generation#'+id ||
      !/^application\/json\b/i.test(request.headers.get('content-type') || ''))
    return fail(400,'Invalid video request.');
  const body=await boundedJson(request,32*1024).catch(()=>null);
  if (body?.format!==ULTRA_VIDEO_FORMAT || typeof body.scene!=='string' || !body.scene.trim() ||
      body.scene.length>8000 || Object.keys(body).length!==2) return fail(400,'Refresh the app and check your video options.');
  const started=Date.now();
  const reserved=await wallet.reserve(id,VIDEO_CLIP_CREDITS.ultra);
  if (reserved instanceof Response) return reserved;
  let settlementStarted=false;
  let outcome='failed', status:number|null=null;
  let counts=videoCounters(null);
  let info:ReturnType<typeof clipInfo>;
  let finish:ReturnType<CostObserver>|undefined;
  let observation:Observation={outcome:'unknown'};
  try {
    if (reserved!==VIDEO_CLIP_CREDITS.ultra) return fail(503,'Could not verify your credits.');
    try {
      finish=observe?.({source:'video_inline',action:'videoUltra',model:ULTRA_VIDEO_MODEL,
        reference:id,requestedSize:CORE_VIDEO_SIZE,requestedSeconds:ULTRA_VIDEO_SECONDS,api:'interactions_v1beta'});
    } catch { /* Measurement cannot block dispatch. */ }
    const upstream=await fetch('https://generativelanguage.googleapis.com/v1beta/interactions',{
      method:'POST',redirect:'error',signal:AbortSignal.timeout(240000),
      headers:{'content-type':'application/json','x-goog-api-key':env.GEMINI_API_KEY!},
      body:JSON.stringify({
        model:ULTRA_VIDEO_MODEL,
        input:body.scene.trim()+'\nUse only natural ambient sounds for the scene. No dialogue, narration, singing, music, captions or on-screen text.',
        response_format:{type:'video',duration:ULTRA_VIDEO_SECONDS+'s',resolution:CORE_VIDEO_SIZE,aspect_ratio:'16:9'},
        store:false,background:false,stream:false,
      }),
    });
    status=upstream.status;
    if (!upstream.ok) {
      observation.outcome='failed';
      void upstream.body?.cancel().catch(()=>{});
      if (status===429) return fail(503,'Video rendering is busy. Try again later.');
      return failed();
    }
    const reply=await boundedJson(upstream,MAX_REPLY);
    // No generated data, scene, provider error or interaction ID enters the observer.
    observation={outcome:'invalid',data:{model:reply?.model,usage:reply?.usage}};
    counts=videoCounters(reply?.usage);
    const clip=readClip(reply);
    if (!clip || Date.now()-started>=9*60000) { outcome='invalid'; return failed(); }
    info=clip.info;
    observation.outcome='output';
    observation.data.duration=Math.round(info.duration);
    observation.data.resolution=info.height+'p';
    // Acquisition and wallet settlement are independent evidence. A lost
    // settlement reply must not make a successful provider call disappear.
    try { finish?.(observation); } catch { /* Observation only. */ }
    finish=undefined;
    settlementStarted=true;
    outcome='unconfirmed';
    if (!await wallet.settle(id,counts)) return fail(503,'Check Credit History before starting another render.');
    outcome='settled';
    return new Response(clip.data,{headers:{'Content-Type':'video/mp4','Cache-Control':'private, no-store',
      'X-Content-Type-Options':'nosniff'}});
  } catch {
    if (!settlementStarted) outcome='unknown';
    return fail(502,'Check Credit History before starting another render.');
  } finally {
    try { finish?.(observation); } catch { /* Preserve the result and release. */ }
    if (!settlementStarted) await wallet.release(id);
    // One-account Staging verification only. No prompt, title, account, key,
    // provider response or generated content is logged.
    if (env.ENVIRONMENT==='staging') console.info(JSON.stringify({event:'ultra_video_trial',status,outcome,elapsedMs:Date.now()-started,
      counts,info,credits:outcome==='settled'?VIDEO_CLIP_CREDITS.ultra:settlementStarted?null:0}));
  }
}
