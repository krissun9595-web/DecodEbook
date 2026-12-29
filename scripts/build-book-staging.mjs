// Build only. Do not write dist/, deploy a Worker or switch on a remote flag.
import {build} from 'vite';
import {resolve} from 'node:path';
import {lstatSync,existsSync,readFileSync} from 'node:fs';
import assert from 'node:assert/strict';
import {landingCopy,previewPages} from './book-preparation-copy.mjs';

const outDir=resolve('.wrangler/book-053-dist');
for(const dir of ['.wrangler',outDir])if (existsSync(dir))assert.ok(lstatSync(dir).isDirectory());
let injected=0;
const result=await build({
  build:{outDir},logLevel:'error',
  plugins:[{name:'book-053-copy',enforce:'pre',
    transform(code,id){
      if(id.startsWith(resolve('tests')+'/'))throw Error('Unexpected test dependency');
      if(id!==resolve('components/LandingPage.tsx'))return;
      injected++;
      return landingCopy(code);
    },
  }],
});
assert.equal(injected,1);
const files=[result].flat().flatMap(r=>r.output).filter(r=>r.type==='chunk');
const js=files.map(chunk=>chunk.code).join('\n');
assert.match(js,/Book Analysis saves a private search index/);
assert.match(js,/\/api\/book-preparation\//);
assert.doesNotMatch(js,/\/api\/qa[-/]|\/__qa|preview-adapter|preview-search/);
previewPages(outDir);
assert.match(readFileSync(resolve(outDir,'faq.html'),'utf8'),/one Book Analysis charge/);
console.log('PASS Staging assets built in .wrangler/book-053-dist with the regular app and private index copy');
