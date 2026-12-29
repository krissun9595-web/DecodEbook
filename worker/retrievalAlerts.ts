// Operator-only delivery. All text and destinations come from the server.
// No mail key, address, question, account or upstream response is logged.
export interface AlertEnv {
  ENVIRONMENT?:string;
  RETRIEVAL_ALERT_KEY?:string;
  RETRIEVAL_ALERT_FROM?:string;
  RETRIEVAL_ALERT_TO?:string;
  RETRIEVAL_ALERT_TEST?:string;
}

export type Scope = 'staging'|'production';
export type Notice = {id:string;day:number;threshold:number;created:number;attempts:number};
export const DAY_MS=86_400_000;
export const utcDate=(day:number)=>new Date(day*DAY_MS).toISOString().slice(0,10);
export const alertScope=(env:AlertEnv):Scope|undefined=>
  env.ENVIRONMENT==='staging'||env.ENVIRONMENT==='production'?env.ENVIRONMENT:undefined;

// A new, operator-chosen key opts into one staging-only verification. The
// request has no control over the recipient, test key or message.
export function mailTest(env:AlertEnv) {
  const test=env.RETRIEVAL_ALERT_TEST;
  return env.ENVIRONMENT==='staging' && typeof test==='string' && /^check-[0-9]{1,6}$/.test(test)
    ? test : undefined;
}

const mailbox=(s:unknown):s is string=>typeof s==='string' && s.length<=254 &&
  /^[a-zA-Z0-9._+%-]+@(?:[a-zA-Z0-9-]+\.)+[a-zA-Z]{2,63}$/.test(s);
const secret=(s:unknown):s is string=>typeof s==='string' && /^re_[A-Za-z0-9_-]{10,256}$/.test(s);

export type Delivery = 'accepted'|'unconfigured'|'invalid_config'|'rejected'|'retry';
export async function deliverNotice(env:AlertEnv,notice:Notice):Promise<Delivery> {
  const scope=alertScope(env), key=env.RETRIEVAL_ALERT_KEY;
  const from=env.RETRIEVAL_ALERT_FROM, to=env.RETRIEVAL_ALERT_TO;
  const test=notice.id.startsWith('check-');
  if (!scope || !key || !from || !to) return 'unconfigured';
  if (!secret(key) || !mailbox(from) || !mailbox(to) ||
      (test && mailTest(env)!==notice.id)) return 'invalid_config';
  const subject=test ? 'Book search alert delivery test' : 'Daily book searches exceeded '+notice.threshold.toLocaleString('en-US');
  const text=[
    'DecodEbook · '+scope,
    test ? 'This is a delivery test. No search threshold was crossed.' :
      'The service admitted search '+(notice.threshold+1).toLocaleString('en-US')+' for '+utcDate(notice.day)+' UTC.',
    'Event time (UTC) '+new Date(notice.created).toISOString(),
    'Daily alert threshold '+notice.threshold.toLocaleString('en-US')+' searches.',
    'Book searches continue. This alert does not change account limits or credits.',
    'Counts are search attempts. Check completed answers and usage separately.',
  ].join('\n');
  try {
    // A retry uses the exact same event, including its original timestamp.
    const reply=await fetch('https://api.resend.com/emails',{
      method:'POST',redirect:'manual',signal:AbortSignal.timeout(8000),
      headers:{'Authorization':'Bearer '+key,'Content-Type':'application/json',
        'Idempotency-Key':'decodebook-search/'+scope+'/'+notice.id},
      body:JSON.stringify({from:'DecodEbook Alerts <'+from+'>',to:[to],
        subject:'[DecodEbook]['+scope+'] '+subject,text}),
    });
    if (reply.ok) {
      const receipt=await reply.json() as {id?:unknown};
      return typeof receipt?.id==='string' && receipt.id.length>0?'accepted':'retry';
    }
    await reply.body?.cancel();
    return [408,409,425,429].includes(reply.status) || reply.status>=500 ? 'retry':'rejected';
  } catch { return 'retry'; }
}
