// Purely local comparison. Does not publish a configuration or fetch secrets.
import {readFileSync} from 'node:fs';
import ts from 'typescript';
import {build} from 'esbuild';
import assert from 'node:assert/strict';
import {bookProductionCandidate,bookReleaseCandidate} from '../../scripts/book-053-release-config.mjs';

const root=new URL('../../',import.meta.url);
const raw=readFileSync(new URL('wrangler.jsonc',root),'utf8');
const config=ts.parseConfigFileTextToJson('wrangler.jsonc',raw).config;
const snapshot=structuredClone(config);
const candidate=bookReleaseCandidate(config);
const stage=config.env.staging;
const options={pauseUploads:false,planChanges:true};
const production=bookProductionCandidate(config,options);
// The production entry point must retain the deployed 053 migration and
// assets. Catch drift in prices, quotas and secrets before the next release.
const deployed=JSON.parse(readFileSync(new URL('wrangler.production.json',root),'utf8'));
assert.deepEqual(deployed,production);
const scripts=JSON.parse(readFileSync(new URL('package.json',root),'utf8')).scripts;
assert.equal(scripts['deploy:production'],'wrangler deploy --config wrangler.production.json');
assert.equal(scripts['dev:worker:production'],'wrangler dev --config wrangler.production.json');
assert.equal(scripts['deploy:staging'],'wrangler deploy --env staging');
const paused=bookProductionCandidate(config,{...options,pauseUploads:true});
const noChanges=bookProductionCandidate(config,{...options,planChanges:false});
assert.deepEqual(paused,{...production,vars:{...production.vars,BOOK_PREPARATION_PAUSED:'true'}});
assert.deepEqual(noChanges,{...production,vars:{...production.vars,BILLING_PLAN_CHANGES_ENABLED:'false'}});
assert.deepEqual(production.vars.RETRIEVAL_DAILY_LIMITS,stage.vars.RETRIEVAL_DAILY_LIMITS);
assert.deepEqual([...production.secrets.required].sort(),[...stage.secrets.required,
  'RETRIEVAL_ALERT_FROM','RETRIEVAL_ALERT_KEY','RETRIEVAL_ALERT_TO'].sort());
assert.equal(production.keep_vars,true);
assert.equal(production.vars.BOOK_PREPARATION_PAUSED,'false');
assert.equal(production.vars.BILLING_PLAN_CHANGES_ENABLED,'true');
assert.equal(production.vars.AI_TRANSLATION_RELEASE,'medium-full-v1');
assert.equal(production.vars.AI_COST_AUDIT_RELEASE,'056');
assert.equal(production.vars.ULTRA_VIDEO_RELEASE,'ambient-8s-720p-v1');
assert.equal(production.build.command,'npm run build:production');
assert.ok(!stage.vars.ULTRA_VIDEO_RELEASE && !stage.vars.AI_COST_AUDIT_RELEASE);
assert.ok(!('AI_COST_AUDIT_USERS' in production.vars));
assert.ok(!production.env && !production.vars.AI_TRANSLATION_TRIAL && !production.vars.RETRIEVAL_ALERT_TEST);
assert.throws(()=>bookProductionCandidate(config));
assert.throws(()=>bookProductionCandidate({...config,kv_namespaces:stage.kv_namespaces},options));
for(const change of [{AI_TRANSLATION_RELEASE:'medium-full-v1'},
  {STRIPE_PLUS_PRICE_ID:stage.vars.STRIPE_PRO_PRICE_ID},{STRIPE_PLUS_PRICE_ID:config.vars.STRIPE_PRO_PRICE_ID}])
  assert.throws(()=>bookProductionCandidate({...config,vars:{...config.vars,...change}},options));
assert.deepEqual(config,snapshot);
assert.ok(!candidate.env && !config.vars.BOOK_PREPARATION_RELEASE);
assert.equal(candidate.assets.directory,stage.assets.directory);
assert.deepEqual(candidate.build,{command:'npm run build:book-staging'});
assert.deepEqual(stage.build,{command:'npm run build:ultra-staging'});
assert.match(stage.vars.ULTRA_VIDEO_TRIAL_ACCOUNT,/^[a-f0-9]{64}$/);
assert.ok(!('ULTRA_VIDEO_TRIAL_ACCOUNT' in production.vars));
assert.throws(()=>bookReleaseCandidate({...config,vars:{...config.vars,ULTRA_VIDEO_TRIAL_ACCOUNT:stage.vars.ULTRA_VIDEO_TRIAL_ACCOUNT}}));
assert.deepEqual(candidate.kv_namespaces,config.kv_namespaces);
assert.notEqual(candidate.kv_namespaces[0].id,stage.kv_namespaces[0].id);
assert.deepEqual([...candidate.secrets.required].sort(),[...stage.secrets.required].sort());
assert.deepEqual(candidate.durable_objects.bindings,[{name:'RETRIEVAL_BUDGET',class_name:'RetrievalBudget'}]);
assert.ok(candidate.migrations.some(m=>m.new_sqlite_classes.includes('RetrievalBudget')));
assert.equal(candidate.vars.BOOK_PREPARATION_PAUSED,'true');
assert.equal(candidate.vars.AI_DELIVERY_RELEASE,'v1');
assert.equal(candidate.vars.BILLING_PLAN_CHANGES_ENABLED,'false');
assert.deepEqual(candidate.vars.RETRIEVAL_DAILY_LIMITS,{account:{document:0,query:0},site:{document:0,query:0}});
// Removing either or both sandbox observers must not disable the delivery
// guard, change the reader tariff, or affect the public configuration.
assert.equal(stage.vars.AI_DELIVERY_GUARD,'054');
assert.equal(stage.vars.AI_TRANSLATION_TRIAL,'medium-full-v1');
assert.equal(stage.vars.AI_COST_RECEIPTS,'off');
assert.equal(stage.vars.AI_RETRIEVAL_LINKS,'off');
const stageUnobserved={...stage.vars};
delete stageUnobserved.AI_COST_RECEIPTS;
delete stageUnobserved.AI_RETRIEVAL_LINKS;
for(const k of ['AI_RETRIEVAL_LINKS','AI_TRANSLATION_TRIAL','AI_COST_RECEIPTS','AI_DELIVERY_GUARD','BOOK_PREPARATION_TRIAL','BOOK_INDEX_SYNC'])
  assert.ok(!(k in candidate.vars));
for(const [k,v] of Object.entries(config.vars))assert.equal(candidate.vars[k],v);
for(const change of [{BILLING_PLAN_CHANGES_ENABLED:'true'},{BOOK_PREPARATION_TRIAL:'053'},
  {AI_RETRIEVAL_LINKS:'055'},{AI_TRANSLATION_TRIAL:stage.vars.AI_TRANSLATION_TRIAL},
  {STRIPE_PLUS_PRICE_ID:stage.vars.STRIPE_PLUS_PRICE_ID}])
  assert.throws(()=>bookReleaseCandidate({...config,vars:{...config.vars,...change}}));
const code=await build({entryPoints:['worker/index.ts'],bundle:true,platform:'node',write:false,format:'esm'});
const {default:worker}=await import('data:text/javascript;base64,'+Buffer.from(code.outputFiles[0].contents).toString('base64'));
const original=globalThis.fetch;
try{
  globalThis.fetch=async()=>{throw new Error('Unexpected external request');};
  let stagePublic;
  for(const [vars,prepared,delivery] of [[config.vars,false,false],[config.env.preview.vars,false,false],
    [stage.vars,true,true],[stageUnobserved,true,true],
    [{...stage.vars,AI_COST_RECEIPTS:'054',AI_RETRIEVAL_LINKS:'055'},true,true],
    [{...stageUnobserved,AI_RETRIEVAL_LINKS:'055'},true,true],
    [{...stageUnobserved,AI_COST_RECEIPTS:'054'},true,true],
    [candidate.vars,true,true],[production.vars,true,true],[paused.vars,true,true],
    [{...stage.vars,ENVIRONMENT:'production'},false,false],
    [{...candidate.vars,ENVIRONMENT:'staging'},false,false]]) {
    const response=await worker.fetch(new Request('https://fixture.invalid/api/config'),vars,{});
    const result=await response.json();
    assert.equal(result.bookPreparation,prepared);
    assert.equal(result.deliveryChecks,delivery);
    assert.equal(result.bookIndexSync,false);
    if(vars===stage.vars)stagePublic=result;
    if(vars.ENVIRONMENT==='staging' && prepared)assert.deepEqual(result,stagePublic);
    if(vars.ENVIRONMENT==='production' && prepared) {
      assert.equal(result.stripePlusPriceId,config.vars.STRIPE_PLUS_PRICE_ID);
      assert.equal(result.stripeProPriceId,config.vars.STRIPE_PRO_PRICE_ID);
      assert.doesNotMatch(JSON.stringify(result),/GEMINI|SUPABASE_SERVICE_ROLE|RETRIEVAL|AI_COST|AI_TRANSLATION|BOOK_PREPARATION/);
    }
    for(const op of ['begin','resume','status','commit','cancel','manifest','block','query']){
      const req=new Request('https://fixture.invalid/api/book-preparation/'+op,{method:'POST'});
      const unconfigured=await worker.fetch(req.clone(),vars,{});
      assert.equal(unconfigured.status,prepared?503:404);
      const res=await worker.fetch(req,{...vars,SUPABASE_URL:'https://db.invalid',SUPABASE_ANON_KEY:'fixture'},{});
      assert.equal(res.status,prepared?401:404);
    }
  }
}finally{globalThis.fetch=original;}
console.log('PASS 053 production deployment matches the approved profile, 12 local profiles, 96 missing-auth-config and 96 anonymous cases, 9 live prices, trial flags isolated');
