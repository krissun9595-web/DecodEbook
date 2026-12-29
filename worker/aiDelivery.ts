import { outputState, type Outcome } from './aiCost';
import { safeJsonParse } from '../utils/structuredAnswer';
import { INVALID_BATCH, parseAlignedBatch } from '../utils/translationBatch';

// A production rollout opts into delivery checks independently of Staging's
// receipt collector. Neither policy comes from a request or a price preview.
export function guardDelivery(env:{
  ENVIRONMENT?:string;AI_COST_RECEIPTS?:string;AI_DELIVERY_GUARD?:string;AI_DELIVERY_RELEASE?:string;
}) {
  if (env.ENVIRONMENT==='production') return env.AI_DELIVERY_RELEASE==='v1';
  return env.ENVIRONMENT==='staging' && env.AI_COST_RECEIPTS==='054' && env.AI_DELIVERY_GUARD==='054';
}

type Format = 'script'|'concepts'|'labels'|'book'|'definition'|'definitions'|'dictionary';
export type TextContract = {
  ids?: {id:string}[];
  format?: Format;
  requested?: string[];
  size?: number;
};

// Only inspect expanded prompts while processing the request. No source,
// reply, definition, or segment identifier goes to the cost table.
export function textContract(action:string, body:any):TextContract {
  if (action === 'podcastScript') return {format:'script'};
  if (action === 'extractConcepts') return {format:'concepts'};
  if (action === 'translateFigureText') return {format:'labels'};
  if (action === 'analyzeBookStructure') return {format:'book'};
  const contents = Array.isArray(body?.contents) ? body.contents : [body?.contents];
  if (contents.length !== 1) return {};
  const text = contents[0]?.parts?.[0]?.text;
  if (typeof text !== 'string') return {};
  const list = (marker:string) => {
    if (!text.includes(marker)) return [];
    try {
      const parsed = JSON.parse(text.slice(text.indexOf(marker) + marker.length));
      return Array.isArray(parsed) ? parsed : [];
    } catch { return []; }
  };
  if (action === 'quickDefinition') {
    if (text.startsWith('Provide concise one-sentence definitions in ')) {
      return {format:'definitions', requested:list('\n\nItems: ').map(i => i?.id)};
    }
    const schema = body?.generationConfig?.responseSchema;
    if (schema?.properties?.translated || schema?.required?.includes?.('translated'))
      return {format:'definition'};
  }
  if (action !== 'translate') return {};
  if (text.startsWith('Translate the following dictionary entries to '))
    return {format:'dictionary', size:list('\n\nEntries: ').length};
  if (!text.startsWith('Translate these source segments to ')) return {};
  const segments = list('\n\nInput segments:\n');
  return {ids:segments.map(s => ({id:typeof s?.text === 'string' ? s.id : ''}))};
}

const nonempty = (v:unknown): v is string => typeof v === 'string' && !!v.trim();
function validStructure(value:any, contract:TextContract):boolean {
  if (contract.ids) return contract.ids.length > 0 && !!parseAlignedBatch(value,contract.ids);
  switch (contract.format) {
    case 'script':
      return nonempty(value?.script) && value.script.split('\n').some((s:string) =>
        nonempty(s.replace(/^.{1,60}[:：]/,'').replace(/[*_\s]/g,'')));
    case 'definition':
      return nonempty(value?.original) && nonempty(value?.translated);
    case 'definitions': {
      const expected = new Set(contract.requested);
      return Array.isArray(value) && value.length > 0 && expected.size === value.length &&
        value.every(d => nonempty(d?.id) && expected.delete(d.id) && nonempty(d?.definition));
    }
    case 'dictionary':
      return Array.isArray(value) && value.length > 0 && value.length === contract.size &&
        value.every(d => nonempty(d?.word) && typeof d.context === 'string' && nonempty(d.definition));
    case 'concepts':
      return Array.isArray(value) && value.length > 0 &&
        value.every(c => nonempty(c?.term) && nonempty(c?.definition) && nonempty(c?.visualPrompt));
    case 'labels':
      return Array.isArray(value?.labels) && value.labels.some((label:any) =>
        nonempty(label?.translated) && Array.isArray(label?.box) && label.box.length === 4 &&
        label.box.every(Number.isFinite));
    case 'book':
      return nonempty(value?.title) && typeof value?.author === 'string' &&
        Array.isArray(value.chapters) && value.chapters.length > 0 &&
        value.chapters.every((c:any) => Number.isInteger(c?.id) && nonempty(c?.title));
    default: return false;
  }
}

export function textOutcome(data:any, source:'sdk'|'compatible', contract:TextContract, visible?:string):Outcome {
  const outcome = outputState(data,source);
  if (outcome !== 'output' || (!contract.format && !contract.ids)) return outcome;
  try {
    const text = visible ?? data.candidates[0].content.parts.filter((p:any)=>!p?.thought && nonempty(p?.text))
      .map((p:any)=>p.text).join('');
    const content = safeJsonParse<any>(text);
    return validStructure(content,contract) ? 'output' : 'invalid';
  } catch { return 'invalid'; }
}

export function deliveryFailure(outcome:Outcome,contract:TextContract,requireComplete=false):string|null {
  if (outcome==='output') return null;
  if (contract.ids) return INVALID_BATCH;
  // A regular text response can be useful even if it hit a token limit.
  // A truncated structured reply cannot safely complete the requested action.
  if (outcome==='truncated' && !contract.format && !requireComplete) return null;
  return 'No usable result was generated.';
}

// The streaming reader retains at most a short prefix of each data string.
// Reject unusable or wrong-modality responses without buffering a large file.
// A validated prefix is not a guarantee of successful download or playback.
export function mediaOutcome(data:any, source:'image'|'speech'):Outcome {
  const state = outputState(data,source);
  if (state !== 'output') return state;
  const valid = (raw:unknown) => {
    if (typeof raw !== 'string' || raw.length < 4) return false;
    try {
      const bytes = atob(raw.slice(0,4096));
      if (source === 'speech') return bytes.length >= 2;
      return bytes.startsWith('\x89PNG\r\n\x1a\n') ||
        bytes.startsWith('\xff\xd8\xff') || (bytes.startsWith('RIFF') && bytes.slice(8,12) === 'WEBP') ||
        bytes.startsWith('GIF87a') || bytes.startsWith('GIF89a');
    } catch { return false; }
  };
  if (source === 'speech' && (data?.steps || data?.output_audio)) {
    const chunks = (Array.isArray(data.steps) ? data.steps : [])
      .flatMap((s:any) => Array.isArray(s?.content) ? s.content : [])
      .filter((p:any) => p?.data && (p.type === 'audio' || p.type === undefined ||
        (typeof p.mime_type === 'string' && p.mime_type.startsWith('audio/'))));
    return (chunks.length ? chunks.every((p:any) => valid(p.data)) : valid(data?.output_audio?.data))
      ? 'output' : 'invalid';
  }
  const item = data.candidates[0].content.parts.find((p:any) => !p?.thought && p?.inlineData?.data &&
    (!p.inlineData.mimeType || (typeof p.inlineData.mimeType === 'string' &&
      p.inlineData.mimeType.startsWith(source === 'image' ? 'image/' : 'audio/'))));
  return valid(item?.inlineData?.data) ? 'output' : 'invalid';
}
