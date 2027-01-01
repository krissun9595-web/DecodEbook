// Operator-side only. No network, account identifiers, writes, or wallet access.
// Supply a normalized bill line and the corresponding distinct task receipts.
// scope_confirmed means an operator checked the complete consumption window,
// time zone, model, SKU (online, no video input), deployment and any shared keys.
// ref is a local integer assigned once per task, never a provider identifier.
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const model='dreamina-seedance-2-0-mini-260615';
const fields=(o,names)=>!!o && typeof o==='object' && !Array.isArray(o) &&
  Object.keys(o).every(k=>names.includes(k));
const positive=n=>Number.isSafeInteger(n) && n>0;
function timestamp(s){
  return typeof s==='string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/.test(s) &&
    Number.isFinite(Date.parse(s)) && new Date(s).toISOString()===s.replace('Z','.000Z');
}

export function reconcileCoreVideo(input){
  const unresolved=(reason,status='review')=>({status,reason,settled_amount:null,verified_invoice_usd:null});
  if(!fields(input,['scope_confirmed','bill','tasks']))return unresolved('unexpected_input');
  const {bill,tasks}=input;
  if(!bill || bill.settled!==true)return unresolved('bill_pending','pending');
  if(input.scope_confirmed!==true)return unresolved('scope_unconfirmed','pending');
  if(!fields(bill,['settled','from_utc','until_utc','model','resolution','online','input_video',
    'usage_tokens','pre_tax_amount','currency']) || bill.model!==model || bill.input_video!==false ||
    bill.online!==true || !['480p','720p'].includes(bill.resolution))return unresolved('billing_scope');
  if(!timestamp(bill.from_utc) || !timestamp(bill.until_utc) || bill.from_utc>=bill.until_utc)
    return unresolved('invalid_period');
  if(typeof bill.currency!=='string' || !/^[A-Z]{3}$/.test(bill.currency) ||
     typeof bill.pre_tax_amount!=='string' || !/^(0|[1-9]\d{0,12})(\.\d{1,18})?$/.test(bill.pre_tax_amount) ||
     !positive(bill.usage_tokens))return unresolved('incomplete_amount_or_units');
  if(!Array.isArray(tasks) || !tasks.length)return unresolved('missing_receipts','pending');
  const refs=new Set();
  let tokens=0;
  for(const t of tasks) {
    if(!fields(t,['ref','consumed_utc','status','model','resolution','duration','completion_tokens','total_tokens']) ||
       t.model!==model || t.status!=='succeeded' || t.resolution!==bill.resolution || t.duration!==5 ||
       !positive(t.ref) || !positive(t.completion_tokens) ||
       (t.total_tokens!=null && t.total_tokens!==t.completion_tokens))return unresolved('receipt_mismatch');
    if(!timestamp(t.consumed_utc) || t.consumed_utc<bill.from_utc || t.consumed_utc>=bill.until_utc)
      return unresolved('period_mismatch');
    if(refs.has(t.ref))return unresolved('duplicate_task');
    refs.add(t.ref);
    tokens+=t.completion_tokens;
  }
  if(tokens!==bill.usage_tokens)return unresolved('token_mismatch');
  // Preserve the bill's currency and full decimal precision. Do not apportion
  // aggregate discounts or convert currency. Never infer payment from list rate.
  const single=refs.size===1;
  return {status:single?'single_match':'group_match',from_utc:bill.from_utc,until_utc:bill.until_utc,
    model,resolution:bill.resolution,clips:refs.size,completion_tokens:tokens,
    currency:bill.currency,settled_amount:bill.pre_tax_amount,
    verified_invoice_usd:single && bill.currency==='USD'?bill.pre_tax_amount:null};
}

if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href){
  try {
    const r=reconcileCoreVideo(JSON.parse(readFileSync(0,'utf8')));
    console.log(JSON.stringify(r));
    if(r.status==='review' || r.status==='pending')process.exitCode=1;
  } catch {
    console.error('Invalid normalized billing input.');
    process.exitCode=2;
  }
}
