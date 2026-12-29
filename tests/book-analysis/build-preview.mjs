// Build an opt-in local QA entry without touching the normal dist or entry.
import {build} from 'vite';
import {landingCopy,previewPages} from './preview-copy.mjs';
import {mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import assert from 'node:assert/strict';

const outDir=mkdtempSync(join(tmpdir(),'decodebook-book-preview-'));
let injected=0;
const retrieval=new Set();
await build({
  logLevel:'error',
  build:{outDir},
  plugins:[{name:'offline-book-qa',enforce:'pre',
    resolveId(request,importer) {
      if(request==='../services/chatRetrieval' &&
          [resolve('components/useChatTurn.ts'),resolve('components/useBookIndexRestore.ts')].includes(importer)){
        retrieval.add(importer);
        return resolve('tests/book-analysis/preview-search.ts');
      }
    },
    transform(code,path){
      if(path===resolve('components/LandingPage.tsx'))return landingCopy(code);
      if(path!==resolve('index.tsx'))return;
      assert.ok(code.includes('<App />'));
      injected++;
      return "import {prepareBook} from './tests/book-analysis/preview-adapter';\n"+
        code.replace('<App />','<App prepareBook={prepareBook} />');
    },
  }],
});
assert.equal(injected,1);
assert.equal(retrieval.size,2);
previewPages(outDir);
console.log(outDir);
