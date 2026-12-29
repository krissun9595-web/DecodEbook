// Fixed Staging preview, no deploy. One private POST with no retry on ambiguous completion.
// The generated probe and Wrangler log live only in a private temporary directory.
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import { setTimeout as wait } from 'node:timers/promises';
import assert from 'node:assert/strict';
const root=dirname(fileURLToPath(import.meta.url)), repo=resolve(root,'../..');
const name='decodebook0219-staging', host='127.0.0.1';

async function port() {
  const s=createServer();
  await new Promise((resolve,reject)=>{s.once('error',reject);s.listen(0,host,resolve);});
  const p=s.address().port;
  await new Promise(resolve=>s.close(resolve));
  return p;
}
export async function read(resp,report,id) {
  assert.equal(resp.status,200);
  if(!resp.headers.get('content-type')?.includes('application/x-ndjson'))throw Error('format');
  const list=[];
  let buffer='';
  for await (const data of resp.body.pipeThrough(new TextDecoderStream())) {
    const lines=(buffer+data).split('\n');
    buffer=lines.pop();
    for(const line of lines) {
      const x=JSON.parse(line);
      if (x.id!==id) throw Error('session');
      delete x.id;
      if(typeof report==='function')report(x);
      else if(report)console.log(JSON.stringify(x));
      list.push(x);
    }
  }
  if(buffer || !list.length)throw Error('incomplete');
  return list;
}
export async function runStagingPreview({bundle,id,headers,transportOnly=false}) {
  const dir=await mkdtemp(join(tmpdir(),'decodebook-rag-once-'));
  let child,done,submitted=false,status=null;
  const stop=()=>child?.kill('SIGTERM');
  try {
    const http=await port();
    let inspector=await port();
    while(http===inspector)inspector=await port();
    const config=join(dir,'wrangler.json');
    await writeFile(join(dir,'probe.mjs'),await bundle(),{mode:0o600});
    await writeFile(config,JSON.stringify({name,main:'probe.mjs',workers_dev:true,compatibility_date:'2024-11-01',
      ...(!transportOnly?{secrets:{required:['GEMINI_API_KEY','GEMINI_EMBEDDING_API_KEY']}}:{})}),{mode:0o600});
    const env={CI:'true',WRANGLER_SEND_METRICS:'false',WRANGLER_LOG_PATH:join(dir,'local.log')};
    for(const key of ['HOME','LANG','PATH','TMPDIR','CLOUDFLARE_API_TOKEN','CLOUDFLARE_ACCOUNT_ID','NODE_EXTRA_CA_CERTS'])
      if(process.env[key])env[key]=process.env[key];
    child=spawn(process.execPath,[join(repo,'node_modules/wrangler/wrangler-dist/cli.js'),'dev','--remote','--config',config,
      '--name',name,'--ip',host,'--port',String(http),'--inspector-ip',host,'--inspector-port',String(inspector),
      '--no-show-interactive-dev-session','--log-level','info'],{cwd:dir,env,stdio:['ignore','pipe','pipe']});
    for(const signal of ['SIGTERM','SIGINT'])process.on(signal,stop);
    done=new Promise(resolve=>{child.once('exit',resolve);child.once('error',resolve);});
    const hints=new Set();
    for (const stream of [child.stdout,child.stderr])stream.on('data',buf=>{
      for(const code of String(buf).match(/\b(?:EACCES|EPERM|ENOTFOUND|ECONNRESET|EADDRINUSE|ETIMEDOUT|EAI_AGAIN|ENETUNREACH|ECONNREFUSED|UNABLE_TO_VERIFY_LEAF_SIGNATURE|CERT_HAS_EXPIRED|DEPTH_ZERO_SELF_SIGNED_CERT|SELF_SIGNED_CERT_IN_CHAIN|UNABLE_TO_GET_ISSUER_CERT_LOCALLY|expired|ready|error|unauthorized|preview|certificate|forbidden|authentication|failed|10000|10001|9109)\b/gi)??[])hints.add(code);
    });
    const url='http://'+host+':'+http+'/synthetic';
    const until=Date.now()+42000;
    let ready=false;
    while(Date.now()<until && child.exitCode===null) {
      try{
        const res=await fetch(url,{headers,redirect:'error',signal:AbortSignal.timeout(4000)});
        if(res.ok) {
          const value=await res.json();
          if(value.id===id && value.ready){ready=true;break;}
        }
      }catch{}
      await wait(600);
    }
    if(!ready){
      console.log(JSON.stringify({ready:false,hints:[...hints]}));
      throw Error('preview');
    }
    // Exactly one POST. Ambiguous completion is never retried.
    submitted=true;
    const fixture=transportOnly?{
      headers:{...headers,'content-type':'application/json'},
      body:JSON.stringify({kind:'text',content:'The blue lighthouse sends a signal. '.repeat(45000).slice(0,1616628)}),
    }:{};
    const arrivalStart=Date.now();
    const resultResponse=await fetch(url,{method:'POST',headers,...fixture,redirect:'error',signal:AbortSignal.timeout(150000)});
    status=resultResponse.status;
    const result=await read(resultResponse,transportOnly?
      x=>console.log(JSON.stringify({...x,receivedMs:Date.now()-arrivalStart})):true,id);
    if(!result.at(-1)?.ok)process.exitCode=1;
  } catch(e) {
    const kind=['EACCES','EPERM','EADDRINUSE','ERR_ASSERTION'].includes(e.code)?e.code:
      ['format','session','incomplete'].includes(e.message)?e.message:'preview';
    console.log(JSON.stringify({submitted,failed:true,status,kind}));
    process.exitCode=1;
  } finally {
    for(const signal of ['SIGTERM','SIGINT'])process.off(signal,stop);
    if(child && child.exitCode===null){
      stop();
      await Promise.race([done,wait(2500,null,{ref:false})]);
      if(child.exitCode===null && !child.signalCode){child.kill('SIGKILL');await done;}
    }
    await rm(dir,{recursive:true,force:true});
  }
}
