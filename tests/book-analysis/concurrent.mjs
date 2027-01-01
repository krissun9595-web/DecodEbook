// A separate socket-only cluster created from local PostgreSQL binaries.
// No connections to existing clusters, no environment database credentials.
import {mkdtempSync, mkdirSync, chownSync, chmodSync, realpathSync, rmSync, statSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {spawnSync} from 'node:child_process';
import assert from 'node:assert/strict';

const bin=realpathSync(process.argv[2]);
assert.equal(bin,resolve(process.argv[2]));
const candidate=process.argv[3]==='--production-package';
const retrieval=process.argv[3]==='--retrieval-links';
const audit=process.argv[3]==='--cost-audit';
assert.equal(process.argv.length,candidate||retrieval||audit?4:3);
const root=process.getuid()===0;
const asUser=root?{uid:65534,gid:65534}:{};
for(const name of ['postgres','pg_ctl','initdb']){
  const file=statSync(join(bin,name));
  assert.ok(file.isFile()&&(!root||file.uid===0)&&!(file.mode&0o022));
}
const dir=mkdtempSync('/tmp/dbk-testpg.');
const data=join(dir,'data');
const env={PATH:'/usr/bin:/bin',LANG:'C',LC_ALL:'C',TZ:'UTC'};
const pg=(action,args)=>{
  const result=spawnSync(join(bin,action),args,{cwd:dir,env,...asUser,encoding:'utf8',timeout:30000});
  if(result.status!==0)throw new Error(action+' failed: '+(result.error?.message||result.stderr?.slice(-400)||result.stdout?.slice(-240)));
};
let ready=false;
try {
  mkdirSync(data,{mode:0o700});
  if(root){chownSync(data,65534,65534);chmodSync(dir,0o711);}
  pg('initdb',['-D',data,'--username=offline_qa','--encoding=UTF8','--no-locale','--auth-local=trust','--auth-host=reject']);
  pg('pg_ctl',['-D',data,'-w','-t','15','-l',join(data,'test.log'),'-o',
    "-p 55472 -k "+data+" -h '' -c qa.book_sandbox=offline -c jit=off -c unix_socket_permissions=0700",'start']);
  ready=true;
  const suite=audit?'tests/production-cost-load.mjs':retrieval?'tests/chat-retrieval/cost-concurrent.mjs':
    candidate?'tests/book-analysis/production.mjs':'tests/book-analysis/verify.mjs';
  const child=spawnSync(process.execPath,[suite,data],{env,timeout:audit?900000:110000,stdio:'inherit'});
  if(child.error)throw child.error;
  assert.equal(child.status,0);
}finally{
  if(ready)pg('pg_ctl',['-D',data,'-m','fast','-w','stop']);
  // Only the unique directory allocated by this process.
  rmSync(dir,{recursive:true,force:true});
}
