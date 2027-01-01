// In-memory review candidate. No deployment command, credential values,
// approval state or write to the active Wrangler file. Deliberately starts
// with zero new work. The production profile below requires explicit choices.
import assert from 'node:assert/strict';

export function bookReleaseCandidate(config) {
  const {env,...base}=structuredClone(config);
  assert.equal(base.name,'decodebook0219');
  assert.equal(base.vars.BILLING_PLAN_CHANGES_ENABLED,'false');
  assert.ok(!base.durable_objects && !base.migrations && !base.secrets,
    'Reconcile the current production bindings before preparing a new candidate');
  assert.ok(!base.vars.ENVIRONMENT && !Object.keys(base.vars).some(
    name=>/^(?:BOOK_|RETRIEVAL_|ULTRA_VIDEO_|AI_COST_|AI_DELIVERY_|AI_RETRIEVAL_LINKS$|AI_TRANSLATION_)/.test(name)));
  const prices=Object.keys(base.vars).filter(name=>/^STRIPE_.+_PRICE_ID$/.test(name));
  assert.equal(prices.length,9);
  assert.ok(base.assets?.binding==='ASSETS' && base.assets.run_worker_first===true);
  assert.ok(prices.every(name=>base.vars[name] && base.vars[name]!==env.staging.vars[name]));
  return {
    ...base,
    // Use the same audited first-party copy and private index workflow. All
    // bindings and all public prices below belong to the top-level Worker.
    assets:{...base.assets,directory:'./.wrangler/book-053-dist'},
    build:{command:'npm run build:book-staging'},
    secrets:{required:['GEMINI_API_KEY','GEMINI_EMBEDDING_API_KEY','SUPABASE_URL','SUPABASE_ANON_KEY',
      'SUPABASE_SERVICE_ROLE_KEY','STRIPE_SECRET_KEY','STRIPE_WEBHOOK_SECRET','DEEPSEEK_API_KEY','BYTEPLUS_API_KEY']},
    durable_objects:{bindings:[{name:'RETRIEVAL_BUDGET',class_name:'RetrievalBudget'}]},
    migrations:[{tag:'retrieval-production-v1',new_sqlite_classes:['RetrievalBudget']}],
    vars:{...base.vars,ENVIRONMENT:'production',AI_DELIVERY_RELEASE:'v1',BOOK_PREPARATION_RELEASE:'053',BOOK_PREPARATION_PAUSED:'true',
      RETRIEVAL_DAILY_LIMITS:{account:{document:0,query:0},site:{document:0,query:0}}},
  };
}

// The approved limits are pinned here so a later Staging experiment cannot
// silently change Production. A pause drains book jobs without disabling chat.
// planChanges controls plan operations only, not new subscriptions or packs.
export function bookProductionCandidate(config, {pauseUploads, planChanges} = {}) {
  assert.equal(typeof pauseUploads,'boolean','Specify the new-book pause state');
  assert.equal(typeof planChanges,'boolean','Specify the plan-change state');
  const candidate=bookReleaseCandidate(config);
  candidate.build.command='npm run build:production';
  const {vars}=candidate;
  const priceNames=['PLUS','PRO','PACK_PLUS_S','PACK_PLUS_M','PACK_PLUS_L',
    'PACK_PRO_S','PACK_PRO_M','PACK_PRO_L','UPGRADE_PLUS_TO_PRO'];
  const livePrices=priceNames.map(name=>vars['STRIPE_'+name+'_PRICE_ID']);
  const sandboxPrices=new Set(Object.values(config.env.staging.vars));
  assert.ok(new Set(livePrices).size===9 && livePrices.every(id=>/^price_[A-Za-z0-9]+$/.test(id) && !sandboxPrices.has(id)));
  assert.equal(vars.BILLING_UPGRADE_TAX_MODE,'exclusive');
  const rateLimit=candidate.kv_namespaces?.find(k=>k.binding==='RATE_LIMIT');
  assert.ok(rateLimit?.id && !config.env.staging.kv_namespaces.some(k=>k.id===rateLimit.id));
  // The existing Worker also has a dashboard-only STRIPE_BYOK_PRICE_ID.
  // Preserve it without copying its value into the release configuration.
  candidate.keep_vars=true;
  candidate.secrets.required.push('RETRIEVAL_ALERT_KEY','RETRIEVAL_ALERT_FROM','RETRIEVAL_ALERT_TO');
  Object.assign(vars,{
    AI_COST_AUDIT_RELEASE:'056',
    ULTRA_VIDEO_RELEASE:'ambient-8s-720p-v1',
    AI_TRANSLATION_RELEASE:'medium-full-v1',
    BILLING_PLAN_CHANGES_ENABLED:String(planChanges),
    BOOK_PREPARATION_PAUSED:String(pauseUploads),
    RETRIEVAL_DAILY_LIMITS:{
      account:{document:5000,query:200},
      site:{document:20000,query:{mode:'monitor',recordAt:800,alertAbove:10000}},
    },
  });
  return candidate;
}
