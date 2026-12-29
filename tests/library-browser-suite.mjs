// Optional --assets=... and repeated --book=... for local PDF/EPUB samples.
import {spawnSync} from 'node:child_process';
const assets=process.argv.slice(2).filter(s=>s.startsWith('--assets='));
const files=process.argv.slice(2).filter(s=>s.startsWith('--book='));
const preview=process.argv.find(s=>s.startsWith('--preview-assets='))?.slice('--preview-assets='.length);
const run=(name,args=[],inputs=assets)=>{
  const child=spawnSync(process.execPath,['tests/'+name+'.mjs',...inputs,...args],{stdio:'inherit'});
  if(child.status!==0) process.exitCode=1;
};
if(process.argv.includes('--book-server-only')){
  run('library-browser',['--book-server',...files]);
  process.exit(process.exitCode??0);
}
if(preview){
  const options=['--assets='+preview];
  run('library-browser',['--combined',...files],options);
  const samples=process.argv.find(s=>s.startsWith('--measure-samples='));
  if(samples)run('library-browser',[samples],options);
}
if(process.argv.includes('--preview-only')){
  if(!preview)throw new Error('Pass --preview-assets=...');
  process.exit(process.exitCode??0);
}
run('library-browser');
run('library-browser',['--book-server',...files]);
run('chat-input-book');
run('chat-input-book',['--cloud-index']);
for(const file of files) run('chat-input-book',['--cloud-index',file]);
