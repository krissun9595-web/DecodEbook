// Use the actual upload extractors in the isolated browser. Never persist
// sample content or send it to an external model. Log aggregate sizes only.
import {readdirSync} from 'node:fs';
import {extname,join} from 'node:path';
import {build} from 'esbuild';
import assert from 'node:assert/strict';

export async function measureSamples(run,dir){
  const files=readdirSync(dir,{withFileTypes:true}).filter(f=>f.isFile()&&/\.(pdf|epub)$/i.test(f.name))
    .map(f=>f.name).sort();
  assert.ok(files.length);
  const bundle=await build({stdin:{contents:`export * from './worker/bookIndexPlan';
    export * from './worker/bookAnalysisBudget';`,resolveDir:process.cwd()},bundle:true,write:false,format:'esm',platform:'node'});
  const {prepareBookBudget,authorizeIndex}=await import('data:text/javascript;base64,'+Buffer.from(bundle.outputFiles[0].contents).toString('base64'));
  const rows=[];
  for(const [i,name] of files.entries()){
    const kind=extname(name).slice(1).toLowerCase();
    await run('sample '+(i+1)+' '+kind,async({visit,state,active,page})=>{
      let result,attempts=0;
      state.prepare=async(action,{kind:actual,content,extractor})=>{
        assert.equal(++attempts,1);
        assert.equal(action,'begin');assert.equal(actual,kind);
        let calls=0,analysisChars=0;
        const groups=[],tokens=[];
        const counter=async(_,body)=>{
          calls++;
          if(body.generateContentRequest){
            assert.equal(calls,1);
            analysisChars=body.generateContentRequest.contents[0].parts[0].text.length;
            return {totalTokens:27000};
          }
          assert.ok(body.contents.length>=1&&body.contents.length<=96);
          assert.ok(Buffer.byteLength(JSON.stringify(body))<=250000);
          groups.push(body.contents);
          // Deliberately variable, invented counts. Compare with the old
          // per-passage pricing calculation, never infer a real customer cost.
          const counts=body.contents.map((_,i)=>100+(tokens.length+i)%293);
          tokens.push(...counts);
          return {totalTokens:counts.reduce((a,b)=>a+b,0)};
        };
        const policy={available:5000,indexBudgetNanoUSD:8_000_000_000,maxCountRequests:64,outputLimit:4096};
        const {plan,batchRequest,index}=await prepareBookBudget(state.owner.id,content,extractor||kind,policy,counter,new AbortController().signal);
        assert.equal(calls,1+plan.batches.length);
        assert.equal(tokens.length,plan.count);
        assert.deepEqual(index,authorizeIndex(plan,tokens,policy.available-22,policy.indexBudgetNanoUSD));
        for(const [n,group] of groups.entries()){
          const expected=JSON.parse(batchRequest(n+1)).requests.map(r=>r.content);
          assert.ok(JSON.stringify(group)===JSON.stringify(expected),'Preflight used different passages');
        }
        result={file:i+1,kind,chars:content.length,points:[...content].length,
          covered:plan.coveredUnits,partial:plan.partial,passages:plan.count,batches:plan.batches.length,
          analysisChars,oldCalls:plan.count+1,calls,identicalMockCap:true};
        return {body:{state:'insufficient',tier:'pro'}};
      };
      await visit();
      await active('First library');
      await page.getByTitle('Upload New').click();
      await page.locator('#book-upload').setInputFiles(join(dir,name));
      await page.getByText(/out of credits|not enough credits/i).first().waitFor({timeout:180000});
      assert.ok(result?.chars>0);
      assert.equal(state.imports+state.writes.length,0);
      rows.push(result);
      console.log(JSON.stringify(result));
    });
  }
  assert.equal(rows.length,files.length);
  for (const group of ['all','epub','pdf']){
    const list=rows.filter(r=>group==='all'||r.kind===group);
    if(!list.length)continue;
    const sum=list.reduce((n,r)=>n+r.chars,0);
    console.log(JSON.stringify({group,count:list.length,sum,average:sum/list.length}));
  }
}
