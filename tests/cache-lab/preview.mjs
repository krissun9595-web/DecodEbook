// Developer-only harness. No deploy, no persistent route, no local provider key.
import { randomBytes } from 'node:crypto';
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as wait } from 'node:timers/promises';
import { build } from 'esbuild';

const dir=dirname(fileURLToPath(import.meta.url));
const repo=resolve(dir,'../..');
const name='decodebook0219-staging';
const host='127.0.0.1';
async function port() {
  const server=createServer();
  return new Promise((resolve,reject)=>{
    server.on('error',reject);
    server.listen(0,host,()=>{
      const n=server.address().port;
      server.close(()=>resolve(n));
    });
  });
}

export async function preview(run,{paid=false,large=false}={}) {
  // Paid checks must use a purpose-created key. Never silently fall back to the
  // shared Staging Worker secret. The value is written only to a mode-0600,
  // auto-deleted local Wrangler dev-vars file and is never passed on argv/logs.
  const testKey=process.env.DECODEBOOK_P2_TEST_GEMINI_API_KEY;
  if(paid && (typeof testKey!=='string' || !testKey.trim() || /[\r\n]/.test(testKey)))
    throw new Error('Set the dedicated local test key before a paid preview');
  const tmp=await mkdtemp(join(tmpdir(),'db-p2-preview-'));
  const token=randomBytes(32).toString('hex');
  const id=randomBytes(8).toString('hex');
  let worker,stopped,interrupted=false,hints=new Set();
  const stop=()=>{interrupted=true;worker?.kill('SIGTERM')};
  try {
    const p=await port();
    let inspector=await port();
    while(p===inspector) inspector=await port();
    const config=join(tmp,'wrangler.json');
    await writeFile(config,JSON.stringify({name,main:'probe.mjs',compatibility_date:'2024-11-01',
      workers_dev:true,secrets:{required:['GEMINI_API_KEY',...(paid?['P2_TEST_KEY_OVERRIDE']:[])]}}),{mode:0o600});
    if(paid)await writeFile(join(tmp,'.dev.vars'),
      'GEMINI_API_KEY='+JSON.stringify(testKey.trim())+'\nP2_TEST_KEY_OVERRIDE="yes"\n',{mode:0o600});
    await build({entryPoints:[join(dir,'worker.mjs')],format:'esm',platform:'browser',target:'es2022',
      bundle:true,minify:false,logLevel:'silent',outfile:join(tmp,'probe.mjs'),define:{
        __LAB_TOKEN__:JSON.stringify(token),__LAB_ID__:JSON.stringify(id),
        __LAB_EXPIRES__:String(Date.now()+35*60000),__LAB_PAID__:String(paid),__LAB_LARGE__:String(large),
      }});
    const env={CI:'true',WRANGLER_SEND_METRICS:'false',WRANGLER_LOG_PATH:join(tmp,'local.log')};
    for (const key of ['PATH','HOME','TMPDIR','CLOUDFLARE_API_TOKEN','CLOUDFLARE_ACCOUNT_ID','NODE_EXTRA_CA_CERTS','LANG']) {
      if(process.env[key]) env[key]=process.env[key];
    }
    worker=spawn(process.execPath,[join(repo,'node_modules/wrangler/wrangler-dist/cli.js'),'dev','--remote',
      '--config',config,'--name',name,'--ip',host,'--port',String(p),'--inspector-ip',host,
      '--inspector-port',String(inspector),'--no-show-interactive-dev-session','--log-level','info'],
      {cwd:tmp,env,stdio:['ignore','pipe','pipe']});
    stopped=new Promise(done=>{
      worker.once('exit',done);
      worker.once('error',err=>{hints.add(err.code);done()});
    });
    // Never echo Wrangler logs, headers, preview tokens or raw upstream messages.
    for(const stream of [worker.stdout,worker.stderr]) stream.on('data',chunk=>{
      const text=String(chunk).replace(/\x1b\[[0-9;]*m/g,'');
      for(const item of text.match(/\b(?:EPERM|EACCES|ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ECONNRESET|EADDRINUSE|ETIMEDOUT|ERR_[A-Z_]+|error|ready|expired|authentication|not authenticated|unauthorized|preview|[45]\d\d|code: \d+)\b/gi)||[]) hints.add(item);
    });
    for (const signal of ['SIGINT','SIGTERM']) process.on(signal,stop);
    const rpc=async(body,timeout=45000)=>{
      if(interrupted) throw new Error('preview interrupted');
      const res=await fetch('http://'+host+':'+p+'/probe',{
        method:'POST',redirect:'error',headers:{'content-type':'application/json','x-lab-session':token},
        body:JSON.stringify(body),signal:AbortSignal.timeout(timeout),
      });
      if(res.status!==200 || !res.headers.get('content-type')?.includes('application/json')) throw new Error('preview HTTP '+res.status);
      const result=await res.json();
      if (result.session!==id) throw new Error('invalid preview session');
      delete result.session;
      return result;
    };
    let ready=false;
    for(let i=0;i<75 && !interrupted && worker.exitCode===null;i++) {
      try {
        const data=await rpc({op:'ready'},3500);
        if (!data.staging || !data.key || (paid && !data.testKeyOverride))
          throw new Error('missing isolated test binding: '+JSON.stringify({staging:data.staging,key:data.key,testKeyOverride:data.testKeyOverride}));
        ready=true;
        break;
      } catch(e) {
        if(/^missing isolated test binding/.test(e.message)) throw e;
        if (e.message.startsWith('preview HTTP ')) hints.add(e.message);
      }
      await wait(500);
    }
    if(!ready) throw new Error('preview unavailable '+[...hints].slice(0,12).join(','));
    return await run(rpc);
  } finally {
    for(const signal of ['SIGINT','SIGTERM']) process.off(signal,stop);
    if(worker && worker.exitCode===null) {
      worker.kill('SIGTERM');
      await Promise.race([stopped,wait(2000,null,{ref:false})]);
      if (worker.exitCode===null && !worker.signalCode) {
        worker.kill('SIGKILL');
        await stopped;
      }
    }
    await rm(tmp,{recursive:true,force:true});
  }
}

if(process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  // This entry point never permits cache creation or generation.
  await preview(async rpc=>{
    console.log('Staging preview bound');
    const data=await rpc({op:'probe'});
    console.log(JSON.stringify(data));
    if(!data.ok)process.exitCode=1;
  });
}
