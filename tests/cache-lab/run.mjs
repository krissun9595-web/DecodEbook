// A bounded operator-run experiment. No application keys, account or user content.
// Run the offline suite before an explicitly authorized Staging cost experiment.
import {setTimeout as wait} from 'node:timers/promises';
import {writeFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {preview} from './preview.mjs';

export function budget(probe,large=false,pairedOnly=false) {
  const fixed=probe.fixed?.tokens, max=probe.last?.tokens;
  if(!probe.ok || ![fixed,max,probe.first?.tokens].every(x=>Number.isSafeInteger(x)&&x>0) ||
     fixed>probe.first.tokens || max<probe.first.tokens || max>(large?201000:11500)) throw new Error('invalid or oversized input');
  // During the December pricing window, assume ALL reads cost full price and each
  // creation has one extra full write. No inference retries. Full 900s storage per copy.
  const generations=large ? 10 : pairedOnly ? 11 : 13, caches=large || pairedOnly ? 1 : 2;
  const ceiling=(generations*(max*.75+64*3.75)+caches*(fixed*(.75+.50*.25)))/1e6;
  if (ceiling>(large?1.80:.20)) throw new Error('trial budget exceeded');
  return {generations,caches,ceiling};
}

// Single-flight is deliberately local to one runner. This is not a distributed lock.
export function oneInstance(create) {
  const pending=new Map();
  return key=>{
    if(!pending.has(key)){
      const candidate=Promise.resolve().then(()=>create(key));
      pending.set(key,candidate);
      candidate.catch(()=>{if(pending.get(key)===candidate)pending.delete(key)});
    }
    return pending.get(key);
  };
}

const absent=r=>!r.ok && (r.status===404 || r.status===403);
const validTime=t=>Number.isSafeInteger(t) && t>0;

export async function run(rpc,save,{large=false,pairedOnly=false,clock=Date.now,delay=wait}={}) {
  if (clock()>=Date.UTC(2027,0,1)) throw new Error('Recheck rate card before a new experiment');
  let cap,calls=0,copies=0;
  const pending=new Map();
  const record=async (step,result)=>{
    const {name,...safe}=result;
    await save({step,at:clock(),...safe});
  };
  const invoke=async (step,body,allowFailure=false)=>{
    if (body.op==='create' && ++copies>cap.caches) throw new Error('create budget exhausted');
    if (['stream','generate'].includes(body.op) && ++calls>cap.generations) throw new Error('generation budget exhausted');
    const start=clock();
    const r=await rpc(body);
    if(body.op==='create' && r.ok && r.name) pending.set(r.name,!!body.secondary);
    if(body.op==='delete' && r.ok) pending.delete(body.cache);
    await record(step,{...r,elapsed:clock()-start});
    if(!r.ok && !allowFailure) throw new Error('stopped at '+step);
    return r;
  };
  const tick=async target=>{
    while(clock()<target) await delay(Math.min(60000,target-clock()));
  };
  const generation=async (index,cache,step,op='stream')=>{
    const r=await invoke(step,{op,index,cache});
    if(!Number.isSafeInteger(r.input) || r.input<=0 || r.input>cap.max+100 || !Number.isSafeInteger(r.output) ||
       r.output<0 || r.output>64 || (r.cached!=null && (r.cached<0 || r.cached>r.input))) throw new Error('unexpected counters at '+step);
    return r;
  };
  const release=async (cache,secondary,step)=>{
    const r=await invoke(step,{op:'delete',cache,secondary},true);
    if(absent(r)) pending.delete(cache);
    return r;
  };
  const probe=await invoke('size',{op:'probe'});
  cap={...budget(probe,large,pairedOnly),max:probe.last.tokens};
  await record('limit',{...cap,large,pairedOnly});
  try {
    // The first ordinary read precedes any explicit write for this unique fixture.
    await generation(0,null,'ordinary-1');
    const acquire=oneInstance(()=>invoke('create',{op:'create'}));
    const [main,also]=await Promise.all([acquire('same'),acquire('same')]);
    // The TTL can start before createTime. The first observed creation took 2318 ms
    // and the resulting createTime-to-expireTime interval was 897942 ms.
    // Use the returned deadline. Check that the full test still fits and that the
    // allocation is not longer than requested (allow for timestamp rounding).
    if(!main.name || main.name!==also.name || copies!==1 || !validTime(main.created) || !validTime(main.expires) ||
        !validTime(main.observed) || !Number.isSafeInteger(main.tokens) || main.tokens<=0 ||
        main.expires-main.observed<840000 || main.expires<=main.created || main.expires-main.created>901000) throw new Error('invalid cache receipt');
    const ref=main.name, until=clock()+main.expires-main.observed;
    const get=(step,opts={})=>invoke(step,{op:'get',cache:ref,...opts},true);
    const checkLive=async step=>{
      const status=await get(step);
      if(!status.ok || status.name!==ref || status.expires!==main.expires || (status.tokens!=null && status.tokens!==main.tokens))
        throw new Error('instance not valid at '+step);
    };
    await checkLive('get-start');
    await invoke('count-cached-first',{op:'count',index:0,cache:ref},true);
    await generation(0,ref,'explicit-1');
    const paired=async (n,offset)=>{
      await tick(until-900000+offset*1000);
      if(clock()>=until-20000)throw new Error('missed paired window');
      await invoke('count-ordinary-'+n,{op:'count',index:n-1});
      await invoke('count-cached-'+n,{op:'count',index:n-1,cache:ref},true);
      const kind=(pairedOnly || large) && n===5 ? 'generate' : 'stream';
      const a=()=>generation(n-1,null,'ordinary-'+n,kind);
      const b=()=>generation(n-1,ref,'explicit-'+n,kind);
      if(n%2===0) {await b();await a()} else {await a();await b()}
    };
    await paired(2,20);
    if(!large && !pairedOnly) {
      const spare=await invoke('unused-create',{op:'create',secondary:true});
      if(!spare.name || spare.name===ref) throw new Error('invalid second instance');
      await release(spare.name,true,'unused-delete');
      await invoke('unused-after',{op:'get',cache:spare.name,secondary:true},true);
    }
    await paired(3,75);
    if(!large && !pairedOnly) {
      await tick(until-780000);
      await generation(2,null,'ordinary-product','generate');
      await generation(2,ref,'explicit-product','generate');
    }
    await paired(4,300);
    await tick(until-360000);
    await checkLive('get-middle');
    await paired(5,840);
    await tick(until-12000);
    await checkLive('get-before-expiry');
    await tick(until+6000);
    const after=await get('get-after-expiry');
    if(absent(after))pending.delete(ref);
    if(!large) await generation(5,null,'ordinary-after-expiry');
    await record('complete',{calls,copies,expiredAccessDenied:absent(after),pending:pending.size});
  } finally {
    for (const [cache,secondary] of pending) {
      try { await release(cache,secondary,secondary?'cleanup-spare':'cleanup-main'); }
      catch {await record('cleanup-unknown',{secondary});}
    }
  }
}

if(process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  const [, ,flag,out]=process.argv;
  if(!['--paid-core-small','--paid-core-paired','--paid-core-large'].includes(flag) || !out || !out.endsWith('.jsonl')) {
    throw new Error('An approved test size and a new .jsonl report path are required');
  }
  const large=flag==='--paid-core-large';
  await writeFile(out,'',{flag:'wx',mode:0o600});
  const save=async data=>{
    const line=JSON.stringify(data);
    await writeFile(out,line+'\n',{flag:'a'});
    console.log(line);
  };
  await preview(rpc=>run(rpc,save,{large,pairedOnly:flag==='--paid-core-paired'}),{paid:true,large});
}
