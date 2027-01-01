// Private, observation-only. Neither this module nor its caller can post a debit.
// A count is absent unless it came from the upstream response. In particular, a
// requested zero budget does not establish that the reported thought count is 0.
import { creditsForAction } from '../services/pricing';

export type CostSource = 'sdk' | 'compatible' | 'chat' | 'structure' | 'index' | 'repair' |
  'query' | 'legacy_index' | 'legacy_query' | 'speech' | 'image' | 'fal' | 'video_start' | 'video_end' | 'video_inline';
export type Outcome = 'output' | 'empty' | 'invalid' | 'failed' | 'unknown' | 'accepted' | 'truncated';
export type CostTag = {
  source: CostSource;
  action: string;
  model: string;
  // A quote or job is resolved by the database under the authenticated owner.
  reference?: string;
  ordinal?: number;
  budget?: number;
  thinkingLevel?: unknown;
  api?:'v1'|'v1beta'|'interactions_v1'|'interactions_v1beta';
  requestedSeconds?: number;
  requestedSize?: string;
  characters?: number;
  cjkCharacters?: number;
  purpose?: string;
  // Issued by the text reservation. Never inferred from client counters.
  textHold?: {limit:number;mediumFull:boolean;fixed:boolean};
  session?: string;
  // Video termination is observed after the status request has finished.
  pollStarted?: number;
};
export type Observation = {
  data?: any;
  outcome: Outcome;
  indexTokens?: number | null;
  task?: string;
};
export type CostObserver = ((tag: CostTag) => (observation: Observation) => void) & {
  videoCount?:(model:string,usageId:string)=> (result:number|undefined,state:'dispatched'|'insufficient'|'failed'|'invalid')=>void;
  bookCount?:(model:string)=> (result?:number,failed?:boolean)=>void;
  bookResult?:(first?:{job?:string;state?:string})=>void;
  quoteCount?:(model:string)=> (result?:number,failed?:boolean)=>void;
  quoteResult?:(quote:string,state:import('./retrievalCosts').QuoteDecision,ceiling?:number)=>void;
  response?:(r:Response)=>Response;
  poll?:(action:'videoVeo'|'videoSeedance',started:number,task:unknown,outcome:'start'|'accepted'|'failed'|'unknown')=>void;
};

// Only these codes can appear in the private receipt, never an arbitrary path,
// model string, payload, error, header, title, task URI or prompt.
const models = [
  'gemini-3.6-flash', 'gemini-3.1-pro-preview', 'gemini-2.5-flash-lite',
  'deepseek-flash', 'deepseek-v4-pro', 'deepseek-v4-flash',
  'gemini-3.1-flash-image', 'gemini-3-pro-image-preview', 'gemini-3-pro-image',
  'gemini-3.8-flash-tts', 'gemini-embedding-2', 'gemini-embedding-001',
  'dreamina-seedance-2-0-mini-260615', 'dreamina-seedance-2-0-mini', 'dreamina-seedance-2-0-fast',
  'veo-3.1-fast-generate-preview', 'veo-3.1-fast', 'fal-ai/nano-banana-2',
  'gpt-4o-mini', 'gpt-4o', 'claude-haiku', 'claude-sonnet','gemini-omni-1.2-flash',
] as const;
export function costModel(value: unknown): string {
  if (typeof value !== 'string') return 'unknown';
  const id = value.replace(/^models\//, '');
  return models.find(m => id === m) ?? 'unknown';
}
const actions = new Set(['translate', 'podcastScript', 'quickDefinition', 'translateFigureText',
  'analyzeBookStructure', 'extractChapterText', 'extractConcepts', 'videoPrompt', 'chat', 'bookIndex', 'bookQuery',
  'tts', 'podcastAudio', 'generateImage', 'redrawFigureTranslated',
  'videoVeo', 'videoSeedance', 'videoSeedanceFast','videoUltra']);
const reasons = new Set(['page', 'prefetch', 'fallback', 'fragment', 'direct']);
const textActions = new Set(['translate', 'podcastScript', 'chat', 'analyzeBookStructure', 'extractChapterText', 'extractConcepts', 'videoPrompt']);
const vectors = new Set<CostSource>(['index','repair','query','legacy_query','legacy_index']);
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
export const costUUID = (v:unknown) => typeof v === 'string' && uuid.test(v) ? v.toLowerCase() : null;
type N = number | null;
type Basis = 'split' | 'included' | 'na' | 'unknown';
const count = (v:unknown): N => typeof v === 'number' && Number.isSafeInteger(v) && v>=0 && v<=100_000_000 ? v : null;
const size = (v:unknown) => typeof v==='string' && ['512','0.5K','1K','2K','4K','720p','1080p','480p'].includes(v) ? v : null;
type Counts = {
  input:N; output:N; cached:N; miss:N; thought:N; tools:N; total:N;
  image:N; audio:N; video?:N; text?:N; basis:Basis; conflict:boolean;
};

function readCounts(tag:CostTag, observation:Observation, model:string): Counts {
  const body = observation.data;
  const source = tag.source;
  const result:Counts = {input:null,output:null,cached:null,miss:null,thought:null,
    tools:null,total:null,image:null,audio:null,basis:'unknown',conflict:false};
  const read = (v:unknown) => {
    const n = count(v);
    if (v!=null && n===null) result.conflict = true;
    return n;
  };
  if (vectors.has(source)) {
    result.basis = 'na';
    result.input = read(observation.indexTokens);
    return result;
  }
  if (source==='video_start' || source==='video_end' || source==='fal') {
    result.basis = 'na';
    result.total = read(body?.usage?.total_tokens);
    if (source==='video_end' && tag.action==='videoSeedance') {
      // Billable video units come from completion_tokens. Never use the
      // render duration, text tokens or an absent counter as a substitute.
      result.output = read(body?.usage?.completion_tokens);
      if (result.output!=null && result.total!=null && result.total!==result.output) result.conflict=true;
    }
    return result;
  }
  const u = body?.usage;
  if (source==='compatible' && !model.startsWith('gemini-')) {
    result.basis = model.startsWith('deepseek') || model.startsWith('gpt-') || model.startsWith('claude-') ? 'included' : 'unknown';
    result.input = read(u?.prompt_tokens ?? u?.input_tokens);
    result.output = read(u?.completion_tokens ?? u?.output_tokens);
    result.thought = read(u?.completion_tokens_details?.reasoning_tokens);
    result.total = read(u?.total_tokens);
    const cached = read(u?.prompt_tokens_details?.cached_tokens);
    result.cached = read(u?.prompt_cache_hit_tokens) ?? cached;
    result.miss = read(u?.prompt_cache_miss_tokens);
    if (cached!=null && cached!==result.cached) result.conflict = true;
    if (result.thought!=null && result.output!=null && result.thought>result.output) result.conflict = true;
  } else if (source==='video_inline' || (source==='speech' && u)) {
    // Preserve reported modalities separately. Do not add total output to its parts.
    result.basis = 'split';
    if (!u) return result;
    result.input = read(u.total_input_tokens);
    result.output = read(u.total_output_tokens);
    result.thought = read(u.total_thought_tokens);
    result.cached = read(u.total_cached_tokens);
    result.tools = read(u.total_tool_use_tokens);
    result.total = read(u.total_tokens);
    const details=u.output_tokens_by_modality;
    // Some audio responses only provide a total. Keep that total separate
    // from an explicitly measured count of audio tokens.
    if (details!=null) {
      let sum=0;
      const seen=new Set<string>();
      if (!Array.isArray(details)) result.conflict=true;
      else for (const d of details) {
        const n=read(d?.tokens);
        const kind=typeof d?.modality==='string' ? d.modality.toLowerCase():'';
        if (n===null || !(['text','audio'].includes(kind) || (source==='video_inline' && kind==='video')) || seen.has(kind)) {
          result.conflict=true;
          continue;
        }
        seen.add(kind);
        if (kind==='audio') result.audio=n;
        if (kind==='video') result.video=n;
        if (kind==='text' && source==='video_inline') result.text=n;
        sum+=n;
      }
      if (seen.size && sum!==result.output && (source!=='video_inline' || result.output!==null)) result.conflict=true;
    }
  } else {
    const g = body?.usageMetadata;
    result.basis = 'split';
    result.input = read(g?.promptTokenCount);
    result.output = read(g?.candidatesTokenCount);
    result.thought = read(g?.thoughtsTokenCount);
    result.cached = read(g?.cachedContentTokenCount);
    result.tools = read(g?.toolUsePromptTokenCount);
    result.total = read(g?.totalTokenCount);
    const details = g?.candidatesTokensDetails;
    if (details!=null) {
      let sum = 0;
      const seen = new Set<string>();
      if (!Array.isArray(details)) result.conflict = true;
      else for (const item of details) {
        const n=read(item?.tokenCount), kind=item?.modality;
        if (n===null || !['TEXT','IMAGE','AUDIO'].includes(kind) || seen.has(kind)) {
          result.conflict=true;
          continue;
        }
        seen.add(kind);
        sum+=n;
        if (kind==='IMAGE') result.image=n;
        if (kind==='AUDIO') result.audio=n;
      }
      if (seen.size && result.output!==sum) result.conflict=true;
    }
  }
  const {input,output,thought,cached,miss,tools,total,basis} = result;
  if (input!=null && ((cached??0)>input || (miss??0)>input ||
      (cached!=null && miss!=null && cached+miss!==input))) result.conflict = true;
  if (total!=null && input!=null && output!=null) {
    const known = input + output + (basis==='split' ? (thought??0)+(tools??0) : 0);
    // An unexplained surplus is not evidence that an unreported field was zero.
    // Never allocate a project-level or total-minus-output gap to a user.
    if (known!==total) result.conflict=true;
  }
  return result;
}

// Read the same counters for the existing, measured text tariff. A missing
// or contradictory report cannot be replaced by the sample price table.
// Keep separate counters separate. A provider whose completion count already
// includes reasoning must never have that component added a second time.
export function measuredTextUnits(source:'sdk'|'compatible', action:string, model:string, data:any) {
  const counts = readCounts({source, action, model}, {outcome:'output', data}, model);
  const {input, output, cached, conflict, tools, audio, image} = counts;
  if (!input || !output || conflict || tools || audio || image ||
      reportedModel(model, data) === 'unknown' ||
      (Array.isArray(data?.candidates) && data.candidates.length > 1) ||
      (Array.isArray(data?.choices) && data.choices.length > 1)) return null;
  return { inTok: input, outTok: output, separateThoughts: counts.basis === 'split' ? counts.thought : null,
    cachedTok: source === 'compatible' && counts.basis === 'included' ? 0 : cached ?? 0 };
}

// USD nanos per token, frozen independently of the product tariff. Unknown
// price rows stay unknown. Pricing sources and date boundaries are in the QA note.
type Rate = [string, number, N, number, N];
function rates(model:string,input:N,at:number):Rate|null {
  const promo = at < Date.UTC(2027,0,1);
  switch (model) {
    case 'gemini-3.6-flash':
      return promo ? ['promo',750,75,3750,null] : ['standard',1500,150,7500,null];
    case 'gemini-3.1-pro-preview':
      if (input==null) return null;
      return input>200000 ? ['long',4000,400,18000,null] : ['standard',2000,200,12000,null];
    case 'gemini-2.5-flash-lite': return ['standard',100,10,400,null];
    case 'gemini-3.1-flash-image': return ['standard',500,null,3000,60000];
    case 'gemini-3-pro-image':
    case 'gemini-3-pro-image-preview': return ['standard',2000,null,12000,120000];
    case 'gemini-3.8-flash-tts':
      return promo ? ['promo',500,null,0,9000] : ['standard',1000,null,0,18000];
    case 'gemini-embedding-2': return ['standard',200,null,0,null];
    case 'gemini-embedding-001': return ['standard',150,null,0,null];
    case 'deepseek-flash': {
      const d=new Date(at), h=d.getUTCHours(), day=d.getUTCDay();
      // Do not guess statutory holidays. Flag the weekday high bound explicitly.
      const possiblePeak=day>0 && day<6 && ((h>=1 && h<4) || (h>=6 && h<10));
      return possiblePeak ? ['possible_peak',300,6,1200,null] : ['off_peak',150,3,600,null];
    }
    default: return null;
  }
}

function estimate(model:string, c:Counts, at:number, invalid:boolean) {
  const r = rates(model,c.input,at);
  const [band, inputPrice, cachedPrice, outputPrice, mediaPrice] = r ?? ['unknown',null,null,null,null];
  const rate = {band, input_rate:inputPrice, cached_rate:cachedPrice, output_rate:outputPrice, media_rate:mediaPrice};
  const none = { ...rate, supplier_nano:null, thought_nano:null, estimate:'unknown' };
  if (invalid || !r || inputPrice==null || outputPrice==null || c.basis==='unknown') return none;
  // Thought cost is a component of the supplier estimate, never an extra
  // ledger item. A missing thought counter does not become a zero observation.
  const thought = c.thought!=null && outputPrice>0 ? c.thought*outputPrice : null;
  if (c.input==null || c.input===0 || (c.basis!=='na' && c.output==null) || c.tools ||
      (c.cached && cachedPrice==null)) return {...none,thought_nano:thought};
  const media = (c.image??0)+(c.audio??0);
  if ((media && mediaPrice==null) || (mediaPrice!=null && !media) ||
      (c.audio && model!=='gemini-3.8-flash-tts') || (c.image && !model.includes('image')) ||
      (model==='gemini-3.8-flash-tts' && (media!==c.output || c.thought))) return {...none,thought_nano:thought};
  const cached = c.cached ?? (c.miss==null ? 0 : c.input-c.miss);
  const fresh = (c.input-cached)*inputPrice;
  const output = ((c.output??0)-media)*outputPrice + media*(mediaPrice??0);
  const approximate = band==='possible_peak' || (cachedPrice!=null && c.cached==null && c.miss==null) ||
    (c.basis==='split' && c.thought==null && outputPrice>0);
  return {...rate, thought_nano:thought, estimate:approximate?'partial':'standard',
    supplier_nano:fresh+cached*(cachedPrice??0)+output+(c.basis==='split' ? thought??0 : 0)};
}

// Frozen standard list prices in nanodollars. Video already includes native
// audio. A separate audio/tool/cache rate isn't documented for this path.
// Missing modality breakdowns cannot be replaced by 8 * tokens-per-second.
function inlineVideoEstimate(c:Counts, invalid:boolean) {
  const rate={band:'standard',input_rate:1500,output_rate:9000,media_rate:12000,cached_rate:null};
  const unknown={...rate,estimate:'unknown',supplier_nano:null,thought_nano:null};
  if (invalid || !c.input || !c.video || !c.output || c.tools || c.audio || c.cached ||
      c.video+(c.text??0)!==c.output) return unknown;
  const thought=c.thought==null ? null : c.thought*rate.output_rate;
  const subtotal=c.input*rate.input_rate+c.video*rate.media_rate+(c.text??0)*rate.output_rate;
  // Only a reconciled split establishes whether thoughts are additional.
  const verified=c.total!==null && c.thought!==null && c.input+c.output+c.thought===c.total;
  return {...rate,estimate:verified?'standard':'partial',supplier_nano:subtotal+(verified ? thought! : 0),
    thought_nano:verified ? thought:null};
}

// Internal replay only. Baseline is the original 054 tariff even while the
// Staging reader trial settles full_fee. Retain per-call rounding, including
// script rounding and the actual existing cache policy. A reported cache hit on
// the compatible route affects the supplier estimate but not that route's debit.
function compare(action:string, source:CostSource, model:string, c:Counts, valid:boolean) {
  const none={baseline:null,zero_fee:null,half_fee:null,full_fee:null};
  if (!valid || !textActions.has(action) || !c.input || !c.output || c.image || c.audio || c.tools ||
      !['gemini-3.1-pro-preview','gemini-3.6-flash','gemini-2.5-flash-lite','deepseek-flash'].includes(model)) return none;
  const price = (outTok:number) => creditsForAction(action,model,{
    inTok:c.input!,outTok,cachedTok:source==='compatible' && c.basis==='included' ? 0 : c.cached??0,
  });
  const baseline=price(c.output);
  if (c.thought==null || (c.basis!=='split' && c.basis!=='included')) return {...none,baseline};
  const visible=c.output-(c.basis==='included'?c.thought:0);
  if (visible<=0) return {...none,baseline};
  return {baseline,zero_fee:price(visible),half_fee:price(visible+c.thought/2),
    full_fee:price(visible+c.thought)};
}

function modeOf(action:string, model:string) {
  if (model==='unknown' || action==='other') return 'unknown';
  if (action==='quickDefinition') return model==='gemini-2.5-flash-lite' ? 'core' :
    model==='gemini-3.6-flash' ? 'ultra' : 'unknown';
  if (action==='videoUltra') return model==='gemini-omni-1.2-flash' ? 'ultra':'unknown';
  if (['chat','translate','podcastScript','generateImage','videoVeo','videoSeedance','videoSeedanceFast'].includes(action)) {
    if (/^(gemini-3(\.1)?-pro|veo-)/.test(model)) return 'ultra';
    if (/^(gemini-3(\.1|\.6)-flash|deepseek-flash|dreamina-)/.test(model)) return 'core';
    return 'unknown';
  }
  return 'fixed';
}

// No free-form text is included. Only an allowlisted model with an optional
// numeric release suffix can identify an upstream version.
function reportedModel(requested:string, data:any):string|null {
  const raw = data?.modelVersion ?? data?.model;
  if (raw==null) return null;
  if (typeof raw!=='string' || requested==='unknown') return 'unknown';
  const id = raw.replace(/^models\//,'');
  if (id===requested || (id.startsWith(requested+'-') && /^\d{1,10}$/.test(id.slice(requested.length+1)))) return id;
  return 'unknown';
}

// Only decode enough of a compressed header to check the returned dimensions.
// An unavailable or unsupported header is unknown. Never use requested resolution as delivery evidence.
function dimensions(base64:unknown):[N,N] {
  const none:[N,N]=[null,null];
  if (typeof base64!=='string') return none;
  try {
    const raw=atob(base64.slice(0,Math.min(4096,base64.length-base64.length%4)));
    const bytes=Uint8Array.from(raw,c=>c.charCodeAt(0));
    const view=new DataView(bytes.buffer);
    if (view.getUint32(0)===0x89504e47 && view.getUint32(4)===0x0d0a1a0a &&
        view.getUint32(12)===0x49484452) return [count(view.getUint32(16)),count(view.getUint32(20))];
    if (raw.startsWith('RIFF') && raw.slice(8,16)==='WEBPVP8X') {
      return [1+view.getUint16(24,true)+bytes[26]*65536, 1+view.getUint16(27,true)+bytes[29]*65536];
    }
    if (view.getUint16(0)===0xffd8) {
      for (let i=2; i+8<raw.length && bytes[i]===255;) {
        const mark=bytes[i+1], len=view.getUint16(i+2);
        if (len<2 || mark===0xda) break;
        if ([0xc0,0xc1,0xc2].includes(mark)) return [view.getUint16(i+7),view.getUint16(i+5)];
        i+=2+len;
      }
    }
  } catch { /* no reliable measurement */ }
  return none;
}

function mediaFacts(source:CostSource,body:any) {
  let w:N=null,h:N=null,items:N=null;
  if (source==='image') {
    const parts=body?.candidates?.[0]?.content?.parts;
    if (Array.isArray(parts)) {
      const images=parts.filter(p=>!p?.thought && typeof p?.inlineData?.data==='string' &&
        !!p.inlineData.data && (p.inlineData.mimeType==null || /^image\//.test(p.inlineData.mimeType)));
      items=images.length;
      if (items===1) [w,h]=dimensions(images[0].inlineData.data);
    }
  } else if (source==='fal' && Array.isArray(body?.images)) {
    const images=body.images.filter((i:any)=>typeof i?.url==='string' && i.url.trim());
    items=images.length;
    if (items===1) {w=count(images[0].width);h=count(images[0].height);}
  }
  const known=!!w && !!h && w<=65535 && h<=65535;
  return {image_count:items,width_px:known?w:null,height_px:known?h:null};
}

function protocol(tag:CostTag,model:string) {
  if (tag.source==='fal') return 'image_http';
  if (model.startsWith('dreamina-')) return 'video_v3';
  if (tag.source==='compatible' && !model.startsWith('gemini-')) {
    if (model.startsWith('claude')) return 'messages_v1';
    return model==='unknown' ? 'unknown':'chat_completions_v1';
  }
  return tag.api ?? 'v1beta';
}

function requestedThinking(tag:CostTag) {
  if (vectors.has(tag.source) || ['video_start','video_end','video_inline','fal','speech'].includes(tag.source)) return 'na';
  if (tag.thinkingLevel!=null) {
    if (tag.budget!=null || typeof tag.thinkingLevel!=='string') return 'unknown';
    const level=tag.thinkingLevel.toLowerCase();
    return ['minimal','low','medium','high'].includes(level) ? level : 'unknown';
  }
  if (tag.budget===0) return 'disabled';
  if (tag.budget===-1) return 'dynamic';
  if (tag.budget==null) return 'default';
  return count(tag.budget)!=null ? 'budget':'unknown';
}

// Shared upstream measurements. Production never runs the sandbox tariff comparison.
function measureCost(tag:CostTag, observation:Observation, at:number, attempt:string) {
  const action=actions.has(tag.action) ? tag.action : 'other';
  const model=costModel(tag.model);
  const source=tag.source;
  const reported=reportedModel(model,observation.data);
  const c=readCounts(tag,observation,model);
  const budget=count(tag.budget);
  const thinking=requestedThinking(tag);
  const unexpected = (budget===0 && (c.thought??0)>0) || !!c.tools || thinking==='unknown';
  const unknown = model==='unknown' || reported==='unknown' || action==='other';
  const invalid = c.conflict || unknown;
  const seconds=count(observation.data?.duration ?? observation.data?.durationSeconds);
  const media=mediaFacts(source,observation.data);
  const multiple=(Array.isArray(observation.data?.candidates) && observation.data.candidates.length>1) ||
    (Array.isArray(observation.data?.choices) && observation.data.choices.length>1);
  const inline=source==='video_inline';
  const cost=inline ? inlineVideoEstimate(c,invalid || reported!==model || action!=='videoUltra' ||
    model!=='gemini-omni-1.2-flash') : estimate(model,c,at,invalid);
  const facts={
    attempt_id:attempt, started_at:new Date(at).toISOString(), source, action, model,
    reported_model:reported, mode:modeOf(action,model), reference_id:costUUID(tag.reference),
    api_version:protocol(tag,model), thinking_setting:thinking,
    ordinal:count(tag.ordinal), budget, requested_seconds:count(tag.requestedSeconds),
    returned_seconds:source==='video_end' || inline ? seconds : null, requested_size:size(tag.requestedSize),
    purpose:tag.purpose && reasons.has(tag.purpose) ? tag.purpose : 'direct',
    outcome:observation.outcome, output_basis:c.basis, conflict:c.conflict, unexpected:unexpected || multiple,
    characters:source==='speech'?count(tag.characters):null, cjk_characters:source==='speech'?count(tag.cjkCharacters):null,
    ...media,
    input_tokens:c.input, output_tokens:c.output, cached_tokens:c.cached, cache_miss_tokens:c.miss,
    thought_tokens:c.thought, tool_tokens:c.tools, total_tokens:c.total,
    image_tokens:c.image, audio_tokens:c.audio, supplier_version:inline?'omni-20261231':'standard-20261227',
    ...(inline ? {video_tokens:c.video??null, text_tokens:c.text??null} : {}),
    ...cost,
    cache_saved_nano:cost.supplier_nano!=null && c.cached!=null && cost.cached_rate!=null && cost.input_rate!=null
      ? (cost.input_rate-cost.cached_rate)*c.cached : null,
  };
  return {facts,counts:c};
}

export function costFacts(tag:CostTag, observation:Observation, at:number, attempt:string) {
  return measureCost(tag,observation,at,attempt).facts;
}

export function makeCostReceipt(tag:CostTag, observation:Observation, at:number, attempt:string) {
  const {facts,counts}=measureCost(tag,observation,at,attempt);
  const valid=observation.outcome==='output' && !facts.conflict && facts.reported_model!=='unknown' &&
    !facts.unexpected && facts.purpose!=='prefetch' && facts.purpose!=='fallback';
  return {...facts,tariff_version:'current-054-v1',
    ...compare(facts.action,facts.source,facts.model,counts,valid)};
}

export type CostReceipt = ReturnType<typeof makeCostReceipt>;

// Do not infer successful delivery from HTTP 200. These checks report the
// presence of an upstream output only; actual wallet settlement is joined later.
export function outputState(data:any, source:CostSource):Outcome {
  if (data?.error) return 'failed';
  const present = (v:unknown) => typeof v==='string' && v.trim().length>0;
  if (source==='fal') return present(data?.images?.[0]?.url)?'output':'empty';
  if (source==='speech' && (data?.steps || data?.output_audio)) {
    const audio = (p:any) => (p?.type==='audio' || (typeof p?.mime_type==='string' && p.mime_type.startsWith('audio')) || p?.type===undefined) && present(p?.data);
    return present(data?.output_audio?.data) ||
      (Array.isArray(data.steps) && data.steps.some((s:any)=>Array.isArray(s?.content) && s.content.some(audio))) ? 'output':'empty';
  }
  if (source==='compatible' && data?.choices) {
    const choice=data.choices[0];
    if (!present(choice?.message?.content)) return 'empty';
    return choice.finish_reason==='length' ? 'truncated' :
      choice.finish_reason && choice.finish_reason!=='stop' ? 'invalid' : 'output';
  }
  if (source==='compatible' && Array.isArray(data?.content)) {
    return !data.content.some((p:any)=>p?.type==='text' && present(p.text)) ? 'empty' :
      data.stop_reason==='max_tokens' ? 'truncated':'output';
  }
  const candidate=data?.candidates?.[0];
  const parts = candidate?.content?.parts;
  if (!Array.isArray(parts)) return 'empty';
  if (source==='image' || source==='speech') {
    const kind=source==='image'?'image/':'audio/';
    return parts.some(p=>!p?.thought && present(p?.inlineData?.data) &&
      (p.inlineData.mimeType==null || (typeof p.inlineData.mimeType==='string' && p.inlineData.mimeType.startsWith(kind))))?'output':'empty';
  }
  if (!parts.some(p=>!p?.thought && present(p?.text))) return 'empty';
  return candidate.finishReason==='MAX_TOKENS' ? 'truncated' :
    candidate.finishReason && candidate.finishReason!=='STOP' ? 'invalid':'output';
}
