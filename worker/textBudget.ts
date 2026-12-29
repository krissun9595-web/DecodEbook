import { creditsForAction, gateCost } from '../services/pricing';
import { costUUID } from './aiCost';

const flash = 'gemini-3.6-flash';
const pro = 'gemini-3.1-pro-preview';
const rules = new Map<string, { label:string; models:string[]; fixed?:boolean }>([
  ['translate', {label:'Translation', models:['deepseek-flash', flash, pro]}],
  ['quickDefinition', {label:'Definition', models:['gemini-2.5-flash-lite', flash], fixed:true}],
  ['translateFigureText', {label:'Figure translation', models:[flash], fixed:true}],
  ['analyzeBookStructure', {label:'Book analysis', models:[flash]}],
  ['podcastScript', {label:'Podcast script', models:[flash, pro]}],
  ['extractConcepts', {label:'Concept extraction', models:[flash]}],
  ['videoPrompt', {label:'Video prompt', models:[flash]}],
]);

// Match the expanded reader prompts, never a client-supplied mode, price,
// purpose or thinking level. Dictionary entries and standalone translations
// share the same action and model but are outside this policy.
function readerTranslation(text:unknown) {
  return typeof text === 'string' && (
    text.startsWith('Translate these source segments to ') ||
    text.startsWith('Translate this single complete passage to ') ||
    text.startsWith('Translate this short phrase to ')
  );
}

// Only called behind the delivery guard. This is a temporary hold for one
// call, including room for long inputs. Keep the old admission floor.
export function textPlan(action:string, model:string, usageId:string, session:string|undefined, body:any,
    env:{ENVIRONMENT?:string;AI_TRANSLATION_TRIAL?:string;AI_TRANSLATION_RELEASE?:string;AI_DELIVERY_RELEASE?:string} = {}) {
  const rule = rules.get(action);
  if (!rule?.models.includes(model) || !costUUID(usageId)) return null;
  const contents = Array.isArray(body?.contents) ? body.contents : [body?.contents];
  const parts = contents[0]?.parts;
  if (contents.length !== 1 || !Array.isArray(parts) || !parts.length ||
      body?.tools?.length || body?.cachedContent ||
      (body?.generationConfig?.candidateCount ?? 1) !== 1) return null;
  // A fixed-price definition may only be used for the reader's dictionary prompts.
  if (action === 'quickDefinition') {
    const prompt = parts[0]?.text;
    if (parts.length !== 1 || typeof prompt !== 'string' ||
        !(prompt.startsWith('Act as a reading assistant. Analyze and define this text in ') ||
          prompt.startsWith('Act as a reading assistant. For the text "') ||
          prompt.startsWith('Provide concise one-sentence definitions in '))) return null;
  }
  if (action === 'translateFigureText' &&
      !parts.some((p:any) => typeof p?.inlineData?.mimeType === 'string' && p.inlineData.mimeType.startsWith('image/')))
    return null;
  const id = costUUID(session?.split('#')[1]) || usageId;
  const minimum = gateCost(action);
  // Production has its own opt-in and must have the matching delivery guard.
  // The Staging measurement switches never enable a Production charge.
  const readerPolicy = (env.ENVIRONMENT === 'staging' && env.AI_TRANSLATION_TRIAL === 'medium-full-v1') ||
    (env.ENVIRONMENT === 'production' && env.AI_DELIVERY_RELEASE === 'v1' && env.AI_TRANSLATION_RELEASE === 'medium-full-v1');
  const mediumFull = readerPolicy &&
    action === 'translate' && model === pro && parts.length === 1 && readerTranslation(parts[0]?.text);
  const bytes = rule.fixed ? 0 : new TextEncoder().encode(JSON.stringify(body)).length;
  // This is an estimate, never a token measurement. The actual debit uses
  // verified counters only and never exceeds the granted reservation.
  // Reasoning shares the model's output envelope with the translation. Do
  // not clip long reasoning to the previous 2k short-prompt estimate.
  const estimate = creditsForAction(action, model, {
    inTok:bytes, outTok: mediumFull ? 65536 : Math.max(2048, Math.min(65536, bytes)),
  });
  return { usageId, action, model, session:rule.label+'#'+id, fixed:!!rule.fixed, mediumFull,
    minimum:Math.max(minimum,rule.fixed ? estimate : 0), requested:Math.max(minimum,estimate) };
}
