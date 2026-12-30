// Offline DecodEbook billing checks. See docs/BILLING_PRODUCT_QA_2026-12-14.md.
// Only in-memory data is used. All Worker network calls are intercepted locally.
// Run npm run test:billing. For UI checks use --browser with QA_CHROME or QA_WEBKIT.
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { createHash, createHmac, randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';
import { assertNeutralCopy } from '../scripts/product-copy.mjs';
const { PGlite } = createRequire(import.meta.url)('@electric-sql/pglite');
const root = resolve(process.argv.slice(2).find(arg => !arg.startsWith('--')) || process.cwd());
if (process.argv.includes('--browser')) process.env.QA_PLAYWRIGHT ||= 'playwright-core';
const browserAssets = resolve(root,process.argv.find(arg => arg.startsWith('--assets='))?.slice(9) || 'dist');
const read = file => readFileSync(join(root, file), 'utf8');
const { build } = createRequire(join(root, 'package.json'))('esbuild');
const db = new PGlite();
const q = async (sql, values = []) => (await db.query(sql, values)).rows;
const one = async (...args) => (await q(...args))[0];
const scalar = async (...args) => Object.values(await one(...args))[0];
import {fixture, migrations} from './billing-schema.mjs';
await db.exec(fixture);
const legacyUser = randomUUID(), legacyHold = randomUUID();
let oldBalance;
const prepareLegacyWallet = async () => {
  await q("insert into auth.users(id,email) values ($1,'pre-migration@example.invalid')",[legacyUser]);
  await q("insert into profiles(id,first_seen_at,free_carried_over) values ($1,now()-interval '8 months',true)",[legacyUser]);
  await q(`insert into subscriptions(user_id,stripe_subscription_id,stripe_customer_id,tier,status,current_period_start,current_period_end,stripe_price_id)
    values($1,'sub_legacy','cus_legacy','plus','active',now()-interval '2 days',now()+interval '28 days','price_plus')`,[legacyUser]);
  await q("select fulfill_pack_purchase($1,'cs_legacy','pi_legacy','S',1000,1049)",[legacyUser]);
  await q("insert into usage_logs(user_id,action,credits_cost,usage_id) values ($1,'chat',1100,gen_random_uuid())",[legacyUser]);
  await q(`insert into plan_change_orders(user_id,stripe_subscription_id,kind,status,from_tier,to_tier,period_start,period_end)
    select user_id,stripe_subscription_id,'upgrade_pro','applied','plus','pro',current_period_start,current_period_end from subscriptions where user_id=$1`,[legacyUser]);
  await q("update subscriptions set tier='pro',stripe_price_id='price_pro' where user_id=$1",[legacyUser]);
  assert.ok((await scalar('select reserve_credits($1,$2,80)',[legacyUser,legacyHold])).ok);
  oldBalance=await scalar('select get_user_credits($1)',[legacyUser]);
  assert.equal(oldBalance.credits_used,1100);
  assert.equal(oldBalance.pack_credits,900);
  const before=await one(read('sql/_audit/billing_047b_before.sql'));
  assert.equal(before.has_049,true);
  assert.equal(before.unique_usage_id,true);
  assert.equal(Number(before.active_wallet_triggers),1);
  assert.equal(Number(before.existing_allocations),0);
  assert.equal(Number(before.active_holds),1);
  assert.equal(Number(before.review_legacy_upgrades),1);
};

for (const filename of migrations) {
  if (filename.includes('/046_')) {
    const checks=await q(read('sql/_audit/billing_046_schema_check.sql'));
    assert.equal(checks.filter(r=>r.result==='missing').length,0);
    assert.equal(checks.find(r=>r.object_name==='user_notifications owner policy').result,'present');
    const preflight = await q(read('sql/_audit/billing_045_data_check.sql'));
    assert.equal(preflight.length,30);
    assert.equal(Number(preflight[0].n),0);
  }
  if (filename.includes('/047b_')) await prepareLegacyWallet();
  let sql = read(filename);
  if (filename === 'schema.sql')
    sql = sql.replace('CREATE SCHEMA public;', 'CREATE SCHEMA IF NOT EXISTS public;');
  try {
    await db.exec(sql);
  }
  catch (e) {
    console.error(filename, e.message, e.detail, e.hint, e.position && sql.slice(Number(e.position) - 110, Number(e.position) + 150));
    process.exit(2);
  }
  if (filename === 'schema.sql')
    await db.exec('reset search_path; set row_security = on; set check_function_bodies = true; set timezone to \'UTC\';');
}
const releaseAudit=await q(read('sql/_audit/billing_release_check.sql'));
assert.equal(releaseAudit.length,23);
for(const r of releaseAudit.filter(r=>r.level==='block')) assert.equal(Number(r.n),0,r.metric);
const pgVersion = await scalar('show server_version');
console.log('PostgreSQL', pgVersion, 'snapshot and billing migrations loaded');

// One fixture per case. The wallet summary is [monthly available, bonus, purchased, total].
const out = console.log.bind(console);
const results = [];
const cases = new Set((process.argv.find(arg => arg.startsWith('--cases='))?.slice(8) || '').split(',').filter(Boolean));
const tests = async (id, label, f) => {
  if (cases.size && !cases.has(id)) return;
  try {
    const detail = await f();
    results.push({ id, label, pass: true, detail });
    out('PASS', id, label, detail ?? '');
  }
  catch (e) {
    const detail = e.message?.slice(0, 370);
    results.push({ id, label, pass: false, detail });
    out('FAIL', id, label, detail);
  }
};
const now = Math.floor(Date.now() / 1000);
const iso = t => new Date(t * 1000).toISOString();
const start = now - 86400 * 3, end = now + 86400 * 27;
const bundle = async (contents) => {
  const file = (await build({ absWorkingDir: root, stdin: { contents, resolveDir: root, loader: 'tsx' }, write: false, bundle: true, platform: 'browser', format: 'esm', logLevel: 'error', plugins: [{
        name: 'local-only', setup(api) {
          api.onResolve({ filter: /^(\.|\.\.\/services)\/supabase$/ }, () => ({ namespace: 'offline', path: 'supabase' }));
          api.onLoad({ filter: /.*/, namespace: 'offline' }, () => ({ contents: 'export const getSession=()=>null; export const fetchCreditHistory=async()=>[]; export const fetchCreditLedger=async (...args)=>globalThis.localLedger(...args);' }));
        }
      }] })).outputFiles[0].contents;
  return import('data:text/javascript;base64,' + Buffer.from(file).toString('base64'));
};
const client = await bundle('export * from "./services/stripe"; export * from "./services/credits"; export * from "./services/notifications"; export * from "./services/planCatalog"; export { withMonthlyHistory, creditHistoryRows } from "./components/CreditHistory"');
let uid, sub, requests, session, fail, errors, fakePrice, fullRefund, refundStatus, chargeState, invoiceOverride, scheduleOverride, cyclePrice, configuredSchedule;
let disputeStatus, refundList, invoiceLink, missingPortalCustomer;
const createUser = async (tier = 'plus', { pack = 0, bonus = 0, initial = start, ends = end, priorFreeUsed = 500, status = 'active' } = {}) => {
  uid = randomUUID();
  requests = [];
  fail = null;
  session = null;
  errors = [];
  fakePrice = {};
  fullRefund = null;
  refundStatus = 'succeeded';
  missingPortalCustomer = false;
  chargeState = null;
  disputeStatus = 'needs_response';
  refundList = null;
  invoiceLink = true;
  invoiceOverride = null;
  scheduleOverride = null;
  configuredSchedule = null;
  cyclePrice = null;
  sub = { id: 'sub_' + uid, customer: 'cus_' + uid, status, cancel_at_period_end: false, metadata: {}, schedule: null,
    items: { data: [{ id: 'si_local', price: { id: 'price_' + tier }, current_period_start: initial, current_period_end: ends }] } };
  await q("insert into auth.users(id,email,email_confirmed_at) values ($1,'qa@example.invalid',now())", [uid]);
  await q("insert into profiles(id,first_seen_at,free_carried_over) values ($1,now()-interval '125 days',false)", [uid]);
  if (priorFreeUsed)
    await usage(priorFreeUsed, now - 86400 * 110);
  if (tier !== 'free') await q("update profiles set free_carried_over=true where id=$1", [uid]);
  if (tier !== 'free')
    await q(`insert into subscriptions(user_id,stripe_subscription_id,stripe_customer_id,tier,status,current_period_start,current_period_end,stripe_price_id)
  values($1,$2,$3,$4,$5,$6,$7,$8)`, [uid, sub.id, sub.customer, tier, status, iso(initial), iso(ends), 'price_' + tier]);
  if (pack)
    await q("select fulfill_pack_purchase($1,$2,$3,'S',$4,999)", [uid, 'cs_fixture_' + uid, 'pi_fixture_' + uid, pack]);
  if (bonus)
    await q("select add_bonus_credits($1,$2)", [uid, bonus]);
};
const usage = (amount, at = now - 60) => q("insert into usage_logs(user_id,action,credits_cost,created_at,usage_id) values ($1,'chat',$2,$3,gen_random_uuid())", [uid, amount, iso(at)]);
const state = () => scalar('select get_user_credits($1)', [uid]);
const reserve = (amount, id = randomUUID()) => scalar('select reserve_credits($1,$2,$3)', [uid, id, amount]);
const dbTotal = () => scalar('select get_available_with_holds($1)', [uid]);
const subRow = () => one("select * from subscriptions where user_id=$1", [uid]);
const ledger = () => q("select id::text as id,delta,type,reason,to_json(created_at) created_at from credit_ledger where user_id=$1 order by credit_ledger.created_at desc, credit_ledger.id desc", [uid]);
const notes = async () => (await ledger()).filter(l => l.type === 'subscription').map(l => l.reason);
const order = () => one("select * from plan_change_orders where user_id=$1 order by created_at desc limit 1", [uid]);
const allowance = x => client.TIER_CREDITS[x.tier] - x.credits_used;
const walletSummary = x => [allowance(x), x.bonus_credits, x.pack_credits, client.getAvailableCredits(x)];
const finish = async () => {
  if (!process.env.QA_PLAYWRIGHT)
    out('UI cases skipped. Set QA_PLAYWRIGHT and QA_CHROME for local browser coverage.');
  for (const name of cases) assert.ok(results.some(r => r.id === name), 'Test not run: ' + name);
  const failures = results.filter(r => !r.pass);
  out('TOTAL', results.length, 'pass', results.length - failures.length, 'failed', failures.length, 'IDs', failures.map(r => r.id).join(','));
  await db.close();
  if (failures.length)
    process.exitCode = 1;
};

// Translate the subset of PostgREST used by the real Worker into SQL in the private in-memory DB.

// PostgreSQL keeps timestamp microseconds so the Worker's updated_at compare-and-set is meaningful.
const worker = (await bundle('export {default} from "./worker/index"')).default;
const env = {
  SUPABASE_ANON_KEY: 'mock-anon', SUPABASE_URL: 'https://db.invalid', SUPABASE_SERVICE_ROLE_KEY: 'mock-service',
  STRIPE_SECRET_KEY: 'mock-key', STRIPE_WEBHOOK_SECRET: randomUUID(),
  STRIPE_PLUS_PRICE_ID: 'price_plus', STRIPE_PRO_PRICE_ID: 'price_pro',
  STRIPE_UPGRADE_PLUS_TO_PRO_PRICE_ID: 'price_upgrade',
  BILLING_PLAN_CHANGES_ENABLED: 'true', BILLING_UPGRADE_TAX_MODE: 'exclusive',
};

for (const tier of ['plus', 'pro'])
  for (const size of ['S', 'M', 'L'])
    env[`STRIPE_PACK_${tier.toUpperCase()}_${size}_PRICE_ID`] = `price_${tier}_${size}`;
const localStore = new Map();
globalThis.localStorage = { getItem: k => localStore.get(k) ?? null, setItem: (k, v) => localStore.set(k, String(v)), removeItem: k => localStore.delete(k) };
globalThis.localLedger = async (user, limit, before) => {
  assert.equal(user, uid);
  const rows = await ledger();
  const start = before ? rows.findIndex(r => r.id === before.id) + 1 : 0;
  return rows.slice(start, start + limit);
};
const inbox = async () => { await client.syncAccountNotifs(uid); return client.listNotifs(uid).filter(v => v.type === 'billing').map(v => v.title); };
const json = (body, status = 200) => Response.json(body, { status });
const ident = s => { assert.match(s, /^[a-z][a-z_0-9]*$/); return '"' + s + '"'; };

async function rest(url, method, body) {
  const path = url.pathname;
  if (path === '/auth/v1/user')
    return json({ id: uid, email: 'qa@example.invalid' });
  if (path.startsWith('/rest/v1/rpc/')) {
    const func = ident(path.split('/').at(-1));
    const args = Object.keys(body).map((k, i) => ident(k) + ' => $' + (i + 1)).join(',');
    const v = await scalar('select public.' + func + '(' + args + ')', Object.values(body).map(v => v && typeof v === 'object' ? JSON.stringify(v) : v));
    return json(v ?? null);
  }
  const tab = path.split('/').at(-1);
  assert.ok(['subscriptions', 'plan_change_orders', 'credit_pack_purchases', 'subscription_checkouts', 'usage_logs'].includes(tab), tab);
  const table = ident(tab);
  const bind = [];
  const param = v => { bind.push(v); return '$' + bind.length; };
  const sp = url.searchParams;
  const columns = sp.get('select') ?? '*';
  const cols = columns === '*' ? '*' : columns.split(',').map(ident).join(',');
  const cond = [];
  for (const [key, filter] of sp) {
    if (['order', 'select', 'limit', 'on_conflict'].includes(key))
      continue;
    const k = ident(key);
    if (filter.startsWith('eq.'))
      cond.push(k + '=' + param(filter.slice(3)));
    else if (filter.startsWith('in.('))
      cond.push(k + ' in (' + filter.slice(4, -1).split(',').map(param).join(',') + ')');
    else if (filter === 'is.false')
      cond.push(k + ' is false');
    else
      throw Error('unhandled request filter ' + filter);
  }
  const where = cond.length ? ' where ' + cond.join(' and ') : '';
  let sql;
  if (method === 'GET') {
    if (sp.get('order'))
      assert.equal(sp.get('order'), 'created_at.desc');
    if (sp.get('limit'))
      assert.equal(sp.get('limit'), '1');
    sql = 'select ' + cols + ' from ' + table + where + (sp.get('order') ? ' order by created_at desc' : '') + (sp.get('limit') ? ' limit 1' : '');
  }
  else if (method === 'PATCH') {
    assert.ok(cond.length > 0);
    const set = Object.entries(body).map(([k, v]) => ident(k) + '=' + param(v));
    sql = 'update ' + table + ' set ' + set.join(',') + where + ' returning ' + cols;
  }
  else {
    assert.equal(method, 'POST');
    const keys = Object.keys(body).map(ident);
    sql = 'insert into ' + table + ' (' + keys.join(',') + ') values (' + Object.values(body).map(param).join(',') + ')';
    if (tab === 'usage_logs') {
      assert.equal(sp.get('on_conflict'),'usage_id');
      sql += ' on conflict (usage_id) do nothing';
    }
    if (sp.get('on_conflict') === 'user_id')
      sql += ' on conflict (user_id) do update set ' + keys.map(k => k + '=excluded.' + k).join(',');
    sql += ' returning ' + cols;
  }
  const rows = await q('with written as (' + sql + ') select to_jsonb(written) as obj from written', bind);
  return json(rows.map(r => r.obj));
}
const writes = path => requests.filter(r => r.host === 'api.stripe.com' && r.method !== 'GET' && (!path || r.path === path));
const currentItem = () => sub.items.data[0];
const setPrice = tier => { currentItem().price.id = 'price_' + tier; };
const movePeriod = (tier, at = now - 10) => {
  setPrice(tier);
  cyclePrice = null;
  currentItem().current_period_start = at;
  currentItem().current_period_end = at + 30 * 86400;
};
const identity = path => path.replace(sub?.id, 'sub_local');
const fault = (method, path, code = 503) => { fail = { method, path, code }; };
const ensureFaultUsed = () => assert.equal(fail, null, 'fixture did not reach the specified dependency');
const prices = { price_plus: 999, price_pro: 2999, price_upgrade: 2000, price_plus_S: 999, price_plus_M: 1999, price_plus_L: 2999, price_pro_S: 2999, price_pro_M: 5999, price_pro_L: 8999 };
const subscriptionInvoice = () => {
  const item = currentItem();
  const id = 'in_' + sub.id + '_' + item.current_period_start;
  const price = cyclePrice || item.price.id;
  return { id, customer: sub.customer, status:sub.status === 'active' ? 'paid' : 'open', amount_remaining:sub.status === 'active' ? 0 : 999,
    billing_reason:'subscription_cycle',parent:{subscription_details:{subscription: sub.id}},
    lines:{data:[{ pricing:{price_details:{price}}, amount:prices[price], quantity:1,
      period:{start:item.current_period_start,end:item.current_period_end},
      parent:{subscription_item_details:{subscription:sub.id, subscription_item:item.id, proration:false}} }]}, ...invoiceOverride };
};
const stripe = async (url, method, b) => {
  const path = identity(url.pathname), item = currentItem();
  if (method === 'POST' && path === '/v1/billing_portal/sessions') {
    if (missingPortalCustomer) return json({
      error:{code:'resource_missing',param:'customer',message:'No such customer'}},400);
    assert.equal(b.customer,sub.customer);
    assert.equal(b.return_url,'https://offline.invalid/?billing=return');
    return json({url:'https://checkout.invalid/portal'});
  }
  if (method === 'GET' && path === '/v1/prices/price_upgrade')
    return json({ id: 'price_upgrade', active: true, currency: 'usd', type: 'one_time', unit_amount: 2000, tax_behavior: 'exclusive', ...fakePrice });
  if (path === '/v1/subscriptions/sub_local') {
    if (method === 'POST') {
      if (b['items[0][price]']) {
        cyclePrice ||= item.price.id;
        item.price.id = b['items[0][price]'];
      }
      if (b['metadata[plan_change_order]'])
        sub.metadata.plan_change_order = b['metadata[plan_change_order]'];
      if ('cancel_at_period_end' in b)
        sub.cancel_at_period_end = b.cancel_at_period_end === 'true';
    }
    else if (method === 'DELETE') {
      sub.status = 'canceled';
    }
    else
      assert.equal(method, 'GET');
    const invoiceObject = subscriptionInvoice();
    return json({...sub,latest_invoice:url.searchParams.get('expand[]') === 'latest_invoice' ? invoiceObject : invoiceObject.id});
  }
  if (method === 'GET' && url.pathname === '/v1/invoices/' + subscriptionInvoice().id) return json(subscriptionInvoice());
  if (method === 'GET' && path === '/v1/invoice_payments') {
    assert.equal(url.searchParams.get('payment[type]'),'payment_intent');
    assert.equal(url.searchParams.get('status'),'paid');
    const pi = url.searchParams.get('payment[payment_intent]');
    const id = chargeState?.invoice || 'in_month';
    return json({has_more:false,data:invoiceLink ? [{id:'invpay_local',status:'paid',payment:{type:'payment_intent',payment_intent:pi},invoice:id}] : []});
  }
  if (method === 'GET' && path.startsWith('/v1/invoices/')) {
    const id = path.split('/').at(-1);
    const old = id === 'in_old_subscription';
    const invoice = subscriptionInvoice();
    if (old) {
      invoice.parent.subscription_details.subscription = 'sub_legacy_old';
      invoice.lines.data[0].parent.subscription_item_details.subscription = 'sub_legacy_old';
      invoice.lines.data[0].period = {start:start-2592000,end:start};
    }
    return json({...invoice,id});
  }
  if (method === 'GET' && path.startsWith('/v1/disputes/')) {
    return json({id:path.split('/').at(-1),status:disputeStatus,amount:100,currency:'usd',
      charge:chargeState?.id || 'ch_invoice',payment_intent:chargeState?.payment_intent || 'pi_invoice'});
  }
  if (path === '/v1/subscription_schedules/sched_local' && method === 'GET') {
    const data = await order();
    if (configuredSchedule && item.price.id==='price_pro') return json({...configuredSchedule,...scheduleOverride});
    const phase = {start_date:item.current_period_start,end_date:item.current_period_end};
    return json({id:'sched_local',status:'active',subscription:sub.id,customer:sub.customer,
      metadata:{plan_change_order:data?.id},end_behavior:'release',current_phase:phase,
      phases:[{...phase,items:[{price:item.price.id,quantity:1}]}],...scheduleOverride});
  }
  if (path === '/v1/subscription_schedules' && method === 'POST') {
    assert.equal(b.from_subscription, sub.id);
    sub.schedule = 'sched_local';
    configuredSchedule = { id:sub.schedule, status:'active',subscription:sub.id,customer:sub.customer,metadata:{},end_behavior:'release',
      phases:[{start_date:item.current_period_start,end_date:item.current_period_end,items:[{price:item.price.id,quantity:1}]}]};
    return json(configuredSchedule);
  }
  if (path === '/v1/subscription_schedules/sched_local' && method === 'POST') {
    configuredSchedule.metadata.plan_change_order=b['metadata[plan_change_order]'];
    configuredSchedule.phases=[{start_date:Number(b['phases[0][start_date]']),end_date:Number(b['phases[0][end_date]']),
      items:[{price:b['phases[0][items][0][price]'],quantity:1}]},
      {items:[{price:b['phases[1][items][0][price]'],quantity:1}],start_date:Number(b['phases[0][end_date]'])}];
    return json(configuredSchedule);
  }
  if (path === '/v1/subscription_schedules/sched_local/release' && method === 'POST') {
    sub.schedule = null;
    return json({ id: 'sched_local', status: 'released', released_subscription:sub.id });
  }
  if (path === '/v1/checkout/sessions' && method === 'POST') {
    const p = b['line_items[0][price]'], cents = prices[p], id = 'cs_fake_' + randomUUID();
    assert.ok(cents);
    const tax = b['automatic_tax[enabled]'] === 'true' ? Math.round(cents * .05) : 0;
    const metadata = Object.fromEntries(Object.entries(b).filter(([k]) => k.startsWith('metadata[')).map(([k, v]) => [k.slice(9, -1), v]));
    session = { id, url: 'https://checkout.invalid/' + id, mode: b.mode, status: 'open', payment_status: 'unpaid', currency: 'usd', customer: sub.customer,
      amount_subtotal: cents, amount_total: cents + tax, total_details: { amount_discount: 0, amount_tax: tax },
      metadata, subscription: b.mode === 'subscription' ? sub.id : null, payment_intent: null, client_reference_id: b.client_reference_id };
    if (b.mode === 'subscription') {
      item.price.id = p;
      sub.metadata = {user_id:b['subscription_data[metadata][user_id]'], checkout_attempt:b['subscription_data[metadata][checkout_attempt]']};
    }
    return json(session);
  }
  if (method === 'GET' && path === '/v1/checkout/sessions')
    return json({ data: session?.payment_intent === url.searchParams.get('payment_intent') ? [session] : [] });
  if (method === 'GET' && path === '/v1/checkout/sessions/' + session?.id)
    return json(session);
  if (method === 'POST' && path === '/v1/checkout/sessions/' + session?.id + '/expire') {
    session.status = 'expired';
    return json(session);
  }
  if (path === '/v1/payment_intents/' + session?.payment_intent && method === 'GET') {
    assert.equal(url.searchParams.get('expand[]'),'latest_charge');
    return json({id:session.payment_intent,status:'succeeded',amount_received:session.amount_total,currency:session.currency,
      customer:session.customer,latest_charge:chargeState || { id:'ch_local',payment_intent:session.payment_intent,
        refunded:false, amount_refunded:0, paid:true, disputed:false }});
  }
  const refundObject = () => ({id:'re_' + uid,payment_intent:fullRefund?.payment_intent,status:refundStatus,amount:session?.amount_total,
    currency:'usd',metadata:{plan_change_order:fullRefund?.['metadata[plan_change_order]']}});
  if (path === '/v1/refunds/re_' + uid && method === 'GET') return json(refundObject());
  if (path === '/v1/refunds' && method === 'GET') {
    if (url.searchParams.has('payment_intent')) return json({data:fullRefund ? [refundObject()] : []});
    const charge = chargeState;
    assert.equal(url.searchParams.get('charge'),charge.id);
    if (refundList) return json(refundList);
    return json({ has_more:false, data:[{id:'re_' + uid,status:refundStatus,charge:charge.id,payment_intent:charge.payment_intent,
      currency:charge.currency,amount:charge.amount_refunded}] });
  }
  if (path === '/v1/refunds' && method === 'POST') {
    fullRefund = b;
    return json(refundObject());
  }
  if (path === '/v1/charges/' + chargeState?.id && method === 'GET') return json(chargeState);
  if (path === '/v1/charges/ch_invoice' && method === 'GET')
    return json({ id:'ch_invoice',paid:true,currency:'usd',customer:sub.customer,payment_intent:'pi_invoice',invoice:'in_month',amount:3149,amount_refunded:0,refunded:false,disputed:true });
  throw Error('no local fixture for ' + method + ' ' + path);
};
globalThis.fetch = async (raw, init = {}) => {
  const url = new URL(raw), method = init.method || 'GET', path = url.pathname;
  const body = url.host === 'api.stripe.com' ? Object.fromEntries(new URLSearchParams(init.body)) : init.body ? JSON.parse(init.body) : {};
  requests.push({ host: url.host, method, path: identity(path), body });
  if (fail?.method === method && fail.path === identity(path)) {
    const code = fail.code;
    if (fail.afterCommit) await stripe(url, method, body);
    fail = null;
    return json({ error: { message: 'simulated service failure' } }, code);
  }
  try {
    if (url.host === 'api.stripe.com')
      return await stripe(url, method, body);
    if (url.host === 'fal.run') return json({images:[{url:'https://offline.invalid/local.png'}]});
    if (url.host === 'db.invalid')
      return await rest(url, method, body);
    throw Error('unexpected network request to ' + url.host);
  }
  catch (e) {
    if (e.constraint === 'qa_fault') {
      faultObserved = true;
      return json({ code: e.code }, 400);
    }
    if (e.code === '23505')
      return json({ code: e.code }, 409);
    errors.push([method, identity(path), e.message, e.detail]);
    return json({ error: e.message }, 500);
  }
};
const send = async (path, data, expected = 200, webhook = false) => {
  const headers = { 'Authorization': 'Bearer offline-fixture', 'Content-Type': 'application/json' }, body = data ? JSON.stringify(data) : undefined;
  if (webhook) {
    if (data.type === 'charge.refunded') chargeState = data.data.object;
    const t = Math.floor(Date.now() / 1000);
    headers['stripe-signature'] = 't=' + t + ',v1=' + createHmac('sha256', env.STRIPE_WEBHOOK_SECRET).update(t + '.' + body).digest('hex');
  }
  const response = await worker.fetch(new Request('https://offline.invalid/api/' + path, { method: body ? 'POST' : 'GET', body, headers }), env, { waitUntil() { } });
  const ret = await response.json();
  assert.deepEqual(errors, []);
  if (expected !== null)
    assert.equal(response.status, expected, path + ' ' + response.status + ' ' + JSON.stringify(ret));
  return expected === null ? { code: response.status, value: ret } : ret;
};
const event = (type, object, code = 200, eventId = 'evt_' + createHash('sha256').update(type + JSON.stringify(object)).digest('hex').slice(0, 24)) => send('stripe/webhook', { id: eventId, type, livemode: false, data: { object } }, code, true);
const subscriptionEvent = (code = 200, snapshot = sub) => event('customer.subscription.updated', snapshot, code);
const invoice = (success, code = 200, id = 'in_cycle') => event('invoice.payment_' + (success ? 'succeeded' : 'failed'), { id, customer: sub.customer, parent: { subscription_details: { subscription: sub.id } }, billing_reason: 'subscription_cycle', paid: success }, code);
const complete = (code = 200) => event('checkout.session.completed', session, code);
const markPaid = () => { session.payment_status = 'paid'; session.status = 'complete'; session.payment_intent ??= 'pi_' + session.id; };
const pack = (tier, size = 'S', code = 200) => send('stripe/pack-checkout', { priceId: 'price_' + tier + '_' + size }, code);
const checkout = (tier, code = 200) => send('stripe/checkout', { priceId: 'price_' + tier }, code);
const change = (target, code = 200) => send('billing/plan-change', { target }, code);
const undo = () => send('billing/plan-change/undo', {});
const reconcile = async () => send('billing/plan-change/reconcile', { orderId: (await order()).id });
const plan = () => send('billing/plan');
const withoutPlanChanges = async test => {
  const original = env.BILLING_PLAN_CHANGES_ENABLED;
  env.BILLING_PLAN_CHANGES_ENABLED = 'false';
  try { return await test(); } finally { env.BILLING_PLAN_CHANGES_ENABLED = original; }
};
const balance = () => send('user/tier');
const refund = (code = 200, refunded = true, amount = session?.amount_total) => event('charge.refunded', { id: 'ch_local', currency: 'usd', paid:true, refunded, amount_refunded: amount, amount: session?.amount_total, invoice: 'in_local', customer: sub.customer, payment_intent: session.payment_intent }, code);
const chargePack = async (tier = 'plus', size = 'S') => { await pack(tier, size); markPaid(); await complete(); };
const upgrade = async () => { await change('pro'); markPaid(); await complete(); };
const counts = async () => one('select count(*)::int as n,coalesce(sum(credits),0)::int as credits from credit_pack_purchases where user_id=$1', [uid]);
let faultObserved = false;
const verbose = process.argv.includes('--diagnose') || process.env.QA_VERBOSE;
if (!verbose)
  console.log = console.warn = console.error = () => { };

// Fixed top-up, payment outcomes and wallet conservation.

for (const [id, n, bonus, packSize] of [['U01', 0, 0, 'S'], ['U02', 300, 0, 'S'], ['U03', 1000, 0, 'S'], ['U04', 1100, 0, 'S'], ['U05', 1100, 100, 'S'], ['U06', 1250, 100, 'S'], ['U07', 5000, 0, 'L']]) {
  await tests(id, 'Plus→Pro used=' + n + ' bonus=' + bonus + ' pack=' + packSize, async () => {
    await createUser('plus', { bonus });
    await chargePack('plus', packSize);
    if (n > 0) {
      const rid = randomUUID();
      assert.ok((await reserve(n, rid)).ok);
      await q('select release_reservation($1)', [rid]);
      await usage(n);
    }
    const before = await balance(), expected = client.getAvailableCredits(before) + 4000;
    assert.equal(before.credits_used, Math.min(n, 1000));
    await upgrade();
    const after = await balance(), total = await dbTotal(), held = await reserve(expected);
    assert.equal(after.tier, 'pro');
    assert.equal((await order()).status, 'applied');
    assert.equal(total, client.getAvailableCredits(after));
    assert.equal(after.pack_credits, before.pack_credits);
    assert.equal(after.bonus_credits, before.bonus_credits);
    const msg = JSON.stringify({ before: walletSummary(before), after: walletSummary(after), expected, accepted: held.ok });
    assert.equal(total, expected, msg);
    assert.equal(held.ok, true);
    return msg;
  });
}

await tests('U08', 'First 4,000 post-upgrade credits should use monthly allowance only', async () => {
  await createUser();
  await chargePack();
  await usage(1000);
  await usage(100);
  await upgrade();
  const before = await balance();
  assert.equal(before.pack_credits, 900);
  await usage(4000, now - 1);
  const actual = await balance();
  assert.equal(actual.pack_credits, 900, 'remaining pack credits after 4,000 more usage');
  return walletSummary(actual);
});

await tests('U09', 'Plus top-up reuses one open checkout and sets price, tax, no prorating, same period and subscription', async () => {
  await createUser();
  await inbox();
  const first = await change('pro'), again = await change('pro');
  assert.equal(first.url, again.url);
  assert.equal(first.order.id, again.order.id);
  assert.equal(writes('/v1/checkout/sessions').length, 1);
  const payload = writes('/v1/checkout/sessions')[0].body;
  assert.equal(payload['line_items[0][price]'], 'price_upgrade');
  assert.equal(payload['automatic_tax[enabled]'], 'true');
  assert.equal(payload.allow_promotion_codes, undefined);
  assert.equal((await state()).tier, 'plus');
  assert.equal((await order()).amount_cents, 2000);
  markPaid();
  await complete();
  await complete();
  await reconcile();
  await subscriptionEvent();
  const o = await order(), s = await subRow();
  assert.equal(o.status, 'applied');
  assert.equal(o.amount_total_cents, 2100);
  assert.equal(s.tier, 'pro');
  assert.equal(+s.current_period_start, start * 1000);
  assert.equal(+s.current_period_end, end * 1000);
  assert.equal(s.stripe_subscription_id, sub.id);
  const applies = writes('/v1/subscriptions/sub_local');
  assert.equal(applies.length, 1);
  assert.equal(applies[0].body.proration_behavior, 'none');
  assert.equal(applies[0].body['automatic_tax[enabled]'], 'true');
  assert.deepEqual(await inbox(), ['Switched to Pro']);
  return '1 checkout, 1 switch, 1 receipt';
});

await tests('U10', 'Unpaid then async success', async () => {
  await createUser();
  await change('pro');
  session.status = 'complete';
  await complete();
  assert.equal((await state()).tier, 'plus');
  assert.equal((await order()).status, 'pending');
  markPaid();
  await event('checkout.session.async_payment_succeeded', session);
  assert.equal((await state()).tier, 'pro');
  assert.equal((await order()).status, 'applied');
});

for (const type of ['async_payment_failed', 'expired'])
  await tests(type === 'expired' ? 'U12' : 'U11', 'Upgrade ' + type, async () => {
    await createUser();
    await change('pro');
    session.status = type === 'expired' ? 'expired' : 'complete';
    await event('checkout.session.' + type, session);
    assert.equal((await state()).tier, 'plus');
    assert.equal((await order()).status, type === 'expired' ? 'canceled' : 'failed');
    assert.equal(writes('/v1/subscriptions/sub_local').length, 0);
  });

await tests('U13', 'Paid upgrade + transient Stripe write failure + return-page reconciliation', async () => {
  await createUser();
  await change('pro');
  markPaid();
  fault('POST', '/v1/subscriptions/sub_local');
  await complete(500);
  ensureFaultUsed();
  assert.equal((await order()).status, 'paid');
  assert.equal((await state()).tier, 'plus');
  const result = await reconcile();
  assert.equal(result.order.status, 'applied');
  assert.equal((await state()).tier, 'pro');
  await complete();
  assert.equal((await notes()).length, 1);
});

await tests('U14', 'Stripe switch + transient local tier failure + redelivery', async () => {
  await createUser();
  await change('pro');
  markPaid();
  fault('POST', '/rest/v1/rpc/billing_apply_upgrade');
  await complete(500);
  ensureFaultUsed();
  assert.equal((await state()).tier, 'plus');
  assert.equal((await order()).status, 'paid');
  await complete();
  assert.equal((await state()).tier, 'pro');
  assert.equal(writes('/v1/subscriptions/sub_local').length, 1);
  assert.equal((await order()).status, 'applied');
});

for (const reason of ['amount', 'period', 'failed-refund'])
  await tests(({ amount: 'U15', period: 'U16', 'failed-refund': 'U17' })[reason], 'Upgrade refund ' + reason, async () => {
    await createUser();
    await change('pro');
    markPaid();
    if (reason === 'period')
      movePeriod('plus');
    else
      session.amount_total -= 50;
    if (reason === 'failed-refund')
      fault('POST', '/v1/refunds');
    await complete();
    await complete();
    ensureFaultUsed();
    assert.equal((await state()).tier, 'plus');
    assert.equal((await order()).status, reason === 'failed-refund' ? 'refund_required' : 'refunded');
    assert.equal(writes('/v1/refunds').length, 1);
    assert.equal(writes('/v1/subscriptions/sub_local').length, 0);
  });

await tests('U18', 'Start prohibited near renewal or with wrong upgrade price', async () => {
  await createUser('plus', { ends: now + 3600 });
  await change('pro', 409);
  assert.equal(writes().length, 0);
  await createUser();
  fakePrice = { unit_amount: 1999 };
  await change('pro', 503);
  fakePrice = { tax_behavior: 'inclusive' };
  await change('pro', 503);
  assert.equal(writes().length, 0);
});

await tests('U19', 'Delayed successful payment while the local original subscription row is unavailable', async () => {
  await createUser();
  await change('pro');
  markPaid();
  await q("update subscriptions set stripe_subscription_id=null,status='canceled',tier='free' where user_id=$1", [uid]);
  const r = await complete(null);
  const o = await order(), acct = await balance();
  assert.ok(!(o.status === 'applied' && acct.tier !== 'pro'), JSON.stringify({ http: r.code, status: o.status, effective: acct.tier }));
});

await tests('U20', 'Cached usage split matches database after exhausting monthly credits', async () => {
  await createUser('plus', { bonus: 100, pack: 1000 });
  await usage(1000);
  client.setCachedTier(await balance());
  client.applyLocalCharge(60);
  await usage(60);
  const before = walletSummary(client.getCachedTier()), dbSplit = walletSummary(await balance());
  assert.deepEqual(before, dbSplit, '[monthly,bonus,pack,total] cache vs database');
});

// One-time packs and actual database rollback on a failing ledger insert.

for (const [id, tier, grants] of [['P01', 'plus', [1000, 2500, 4000]], ['P02', 'pro', [5000, 12500, 20000]]]) {
  await tests(id, tier + ' S M L paid, duplicates, inbox', async () => {
    await createUser(tier);
    await inbox();
    let sum = 0;
    for (const [i, type] of ['S', 'M', 'L'].entries()) {
      await pack(tier, type);
      const params = writes('/v1/checkout/sessions').at(-1).body;
      assert.equal(params['automatic_tax[enabled]'], 'true');
      assert.equal(params['invoice_creation[enabled]'], 'true');
      assert.equal(params.billing_address_collection, 'required');
      assert.equal(Number(session.metadata.credits), grants[i]);
      markPaid();
      await complete();
      await complete();
      sum += grants[i];
      const row = await balance();
      assert.equal(row.pack_credits, sum);
      assert.equal(row.pack_purchased, sum);
      assert.equal(row.tier, tier);
    }
    assert.deepEqual(await counts(), { n: 3, credits: sum });
    assert.equal((await inbox()).length, 3);
    return sum;
  });
}

await tests('P03', 'Free, wrong-tier and past-due pack purchases blocked by Worker', async () => {
  for (const [tier, requested, status] of [['free', 'plus'], ['free', 'pro'], ['plus', 'pro'], ['pro', 'plus'], ['pro', 'pro', 'past_due']]) {
    await createUser(tier, { status });
    await pack(requested, 'S', 403);
    assert.equal(writes().length, 0);
  }
});

await tests('P04', 'Delayed pack payment credits only after success, simultaneous replays', async () => {
  await createUser('pro');
  await pack('pro', 'L');
  session.status = 'complete';
  await complete();
  assert.equal((await balance()).pack_credits, 0);
  assert.equal((await counts()).n, 0);
  markPaid();
  await Promise.all([event('checkout.session.async_payment_succeeded', session), complete(), complete()]);
  assert.equal((await balance()).pack_credits, 20000);
  assert.equal((await counts()).n, 1);
  assert.equal((await ledger()).length, 1);
});

await tests('P05', 'Real DB constraint failure rolls back purchase and credits, then retry', async () => {
  await createUser();
  await pack('plus');
  markPaid();
  await q("alter table credit_ledger add constraint qa_fault check(type <> 'purchase') not valid");
  try {
    faultObserved = false;
    const first = await complete(null);
    assert.equal(first.code, 500);
    assert.ok(faultObserved);
    assert.equal((await counts()).n, 0);
    assert.equal((await state()).pack_credits, 0);
  }
  finally {
    await q("alter table credit_ledger drop constraint qa_fault");
  }
  await complete();
  await complete();
  assert.equal((await counts()).n, 1);
  assert.equal((await balance()).pack_credits, 1000);
  assert.equal((await ledger()).length, 1);
});

await tests('P06', 'Paid pack arriving after cancellation still usable; no new Free purchase', async () => {
  await createUser('pro');
  await pack('pro', 'S');
  markPaid();
  sub.status = 'canceled';
  await event('customer.subscription.deleted', sub);
  await complete();
  assert.equal((await state()).tier, 'free');
  await usage(200);
  assert.deepEqual(walletSummary(await balance()), [0, 0, 4800, 4800]);
  await pack('pro', 'S', 403);
});

await tests('P07', 'Full pack refund twice, base subscription unchanged', async () => {
  await createUser('pro');
  await chargePack('pro', 'L');
  await refund();
  await refund();
  assert.equal((await balance()).pack_credits, 0);
  assert.equal((await balance()).tier, 'pro');
  assert.equal((await ledger()).filter(x => x.type === 'refund').length, 1);
  assert.equal(writes('/v1/subscriptions/sub_local').length, 0);
});

await tests('P08', 'Full refund, transient debit failure followed by redelivery', async () => {
  await createUser('pro');
  await chargePack('pro', 'L');
  fault('POST', '/rest/v1/rpc/billing_reverse_pack');
  const res = await refund(null);
  ensureFaultUsed();
  assert.ok(res.code >= 500);
  assert.equal(await scalar('select refunded from credit_pack_purchases where user_id=$1', [uid]), false);
  await refund();
  const acct = await balance(), marked = await scalar('select refunded from credit_pack_purchases where user_id=$1', [uid]);
  assert.equal(acct.pack_credits, 0, JSON.stringify({ firstResponse: res.code, marked, remaining: acct.pack_credits }));
});

await tests('P09', 'Pack refund delivered before the paid checkout event', async () => {
  await createUser('pro');
  await pack('pro', 'L');
  markPaid();
  const res = await refund(null);
  await complete();
  const acct = await balance();
  assert.ok(res.code !== 200 || acct.pack_credits === 0, JSON.stringify({ refundResponse: res.code, remaining: acct.pack_credits }));
});

await tests('P10', 'Partial pack refund should not silently erase an entire pack', async () => {
  await createUser('pro');
  await chargePack('pro', 'L');
  await refund(200, false, 100);
  const acct = await balance();
  assert.ok(acct.pack_credits > 0, '$1 refund removed all ' + (20000 - acct.pack_credits) + ' credits');
});

await tests('P11', 'User first consumes monthly then bonus then paid pack; exact balance gate', async () => {
  await createUser('plus', { bonus: 100, pack: 1000 });
  await usage(950);
  await usage(100);
  assert.deepEqual(walletSummary(await state()), [0, 50, 1000, 1050]);
  await usage(60);
  assert.deepEqual(walletSummary(await state()), [0, 0, 990, 990]);
  const rid = randomUUID();
  assert.equal((await reserve(991)).ok, false);
  assert.equal((await reserve(990, rid)).ok, true);
  assert.equal((await reserve(990, rid)).idempotent, true);
  assert.equal(await dbTotal(), 0);
  assert.equal((await reserve(1)).ok, false);
  await q("select release_reservation($1)", [rid]);
  assert.equal(await dbTotal(), 990);
});

// Renewals and pending changes. Real timestamps straddle the boundary; no time travel.
const oldPeriod = { initial: now - 86400 * 30, ends: now - 10, bonus: 213, pack: 21136 };

for (const tier of ['plus', 'pro'])
  await tests(tier === 'plus' ? 'R01' : 'R02', tier + ' renewal restores monthly, retains wallet, charges new usage', async () => {
    await createUser(tier, oldPeriod);
    await usage(300, now - 120);
    assert.equal((await balance()).credits_used, 300);
    movePeriod(tier);
    await invoice(true);
    await subscriptionEvent();
    await invoice(true);
    const b = await balance();
    assert.equal(b.tier, tier);
    assert.equal(b.credits_used, 0);
    assert.equal(allowance(b), tier === 'plus' ? 1000 : 5000);
    assert.equal(b.bonus_credits, 213);
    assert.equal(b.pack_credits, 21136);
    await usage(77, now - 3);
    assert.equal((await balance()).credits_used, 77);
    assert.equal(writes().length, 0);
  });

await tests('R03', 'Pro→Plus scheduled, double-click, cancel conflict, undo, stale callback', async () => {
  await createUser('pro', { bonus: 213, pack: 21136 });
  await usage(300);
  assert.deepEqual(await inbox(), ['Credit pack added']);
  const before = await balance();
  const scheduled = await change('plus');
  assert.equal(scheduled.state.pending.target, 'plus');
  assert.equal(scheduled.state.tier, 'pro');
  await change('plus');
  await change('free', 409);
  const payload = writes('/v1/subscription_schedules/sched_local')[0].body;
  assert.equal(payload['phases[1][items][0][price]'], 'price_plus');
  assert.equal(payload['phases[0][end_date]'], String(end));
  assert.equal(payload.proration_behavior, 'none');
  assert.equal(writes('/v1/subscription_schedules').length, 1);
  const late = structuredClone(sub);
  await subscriptionEvent();
  await subscriptionEvent();
  assert.deepEqual(await inbox(), ['Change to Plus scheduled', 'Credit pack added']);
  assert.deepEqual(await balance(), before);
  await undo();
  await subscriptionEvent(200, late);
  await subscriptionEvent();
  assert.equal((await plan()).pending, null);
  assert.deepEqual(await inbox(), ['Scheduled change removed', 'Change to Plus scheduled', 'Credit pack added']);
  assert.deepEqual(await balance(), before);
  assert.equal((await order()).status, 'canceled');
  assert.ok(writes().every(r => r.path.startsWith('/v1/subscription_schedules')));
});

for (const tier of ['plus', 'pro'])
  await tests(tier === 'plus' ? 'R04' : 'R05', tier + '→Free schedule and resume, duplicate and late delivery', async () => {
    await createUser(tier, { bonus: 213, pack: 21136 });
    await usage(300);
    assert.deepEqual(await inbox(), ['Credit pack added']);
    const before = await balance();
    await change('free');
    const late = structuredClone(sub);
    await change('free');
    await subscriptionEvent();
    await subscriptionEvent();
    assert.equal((await plan()).pending.target, 'free');
    assert.deepEqual(await inbox(), ['Renewal canceled', 'Credit pack added']);
    assert.deepEqual(await balance(), { ...before, cancel_at_period_end: true });
    await undo();
    await subscriptionEvent();
    await subscriptionEvent(200, late);
    assert.deepEqual(await inbox(), ['Subscription resumed', 'Renewal canceled', 'Credit pack added']);
    assert.equal((await order()).status, 'canceled');
    assert.equal((await plan()).pending, null);
    assert.deepEqual(await balance(), before);
    assert.equal(writes().length, 2);
    assert.deepEqual(writes().map(w => w.body.cancel_at_period_end), ['true', 'false']);
  });

for (const invoiceFirst of [false, true])
  await tests(invoiceFirst ? 'R07' : 'R06', 'Pro→Plus effective at boundary, invoice ' + (invoiceFirst ? 'first' : 'last'), async () => {
    await createUser('pro', oldPeriod);
    await usage(4000, now - 120);
    assert.deepEqual(await inbox(), ['Credit pack added']);
    await q("insert into plan_change_orders(user_id,stripe_subscription_id,kind,status,from_tier,to_tier,period_start,period_end,schedule_id) values($1,$2,'downgrade_plus','scheduled','pro','plus',$3,$4,'sched_local')", [uid, sub.id, iso(oldPeriod.initial), iso(oldPeriod.ends)]);
    sub.schedule = 'sched_local';
    movePeriod('plus');
    if (invoiceFirst)
      await invoice(true);
    await subscriptionEvent();
    await invoice(true);
    await subscriptionEvent();
    const b = await balance();
    assert.equal(b.tier, 'plus');
    assert.deepEqual(walletSummary(b), [1000, 213, 21136, 22349]);
    assert.equal((await order()).status, 'applied');
    assert.equal((await plan()).pending, null);
    assert.deepEqual(await inbox(), ['Switched to Plus', 'Credit pack added']);
    await usage(20, now - 2);
    assert.equal((await state()).credits_used, 20);
  });

await tests('R08', 'End of paid subscription reverts to Free once, wallet survives and is spendable', async () => {
  await createUser('pro', oldPeriod);
  await usage(200, now - 120);
  assert.deepEqual(await inbox(), ['Credit pack added']);
  await q("update subscriptions set cancel_at_period_end=true where user_id=$1", [uid]);
  await q("insert into plan_change_orders(user_id,stripe_subscription_id,kind,status,from_tier,to_tier) values($1,$2,'cancel','scheduled','pro','free')", [uid, sub.id]);
  sub.status = 'canceled';
  await event('customer.subscription.deleted', sub);
  await event('customer.subscription.deleted', sub);
  assert.equal((await plan()).pending, null);
  assert.equal((await order()).status, 'applied');
  assert.deepEqual(await inbox(), ['Subscription ended', 'Credit pack added']);
  assert.equal((await state()).tier, 'free');
  assert.deepEqual(walletSummary(await balance()), [0, 213, 21136, 21349]);
  await usage(230, now - 2);
  assert.deepEqual(walletSummary(await balance()), [0, 0, 21119, 21119]);
  await pack('pro', 'S', 403);
});

await tests('R09', 'Unpaid renewal, no paid access, duplicate subscription blocked, then recovered', async () => {
  await createUser('pro', oldPeriod);
  await usage(150);
  movePeriod('pro');
  sub.status = 'past_due';
  await invoice(false);
  await subscriptionEvent();
  assert.equal((await balance()).tier, 'free');
  assert.equal((await plan()).subscription_status, 'past_due');
  await checkout('pro', 409);
  await change('plus', 409);
  await pack('pro', 'L', 403);
  assert.equal((await state()).pack_credits, 21136);
  sub.status = 'active';
  await invoice(true);
  assert.equal((await state()).tier, 'pro');
  assert.equal((await state()).credits_used, 0);
});

await tests('R10', 'Replayed failure after successful retry must not remove a paid plan', async () => {
  await createUser('pro', oldPeriod);
  movePeriod('pro');
  sub.status = 'past_due';
  await invoice(false);
  sub.status = 'active';
  await invoice(true);
  assert.equal((await balance()).tier, 'pro');
  await invoice(false);
  const b = await balance(), s = await subRow();
  assert.equal(b.tier, 'pro', JSON.stringify({ current: sub.status, db: s.status, tier: b.tier }));
});

await tests('R11', 'Old paid invoice delivered while current renewal still unpaid', async () => {
  await createUser('pro', oldPeriod);
  movePeriod('pro');
  sub.status = 'past_due';
  await invoice(false);
  assert.equal((await balance()).tier, 'free');
  await invoice(true, 200, 'in_old');
  const b = await balance(), s = await subRow();
  assert.equal(b.tier, 'free', JSON.stringify({ current: sub.status, db: s.status, monthly: allowance(b) }));
});

await tests('R12', 'Temporary subscription read failure on renewal: preserve usage and request a retry', async () => {
  await createUser('pro');
  await usage(300);
  fault('GET', '/v1/subscriptions/sub_local');
  const res = await invoice(true, null);
  ensureFaultUsed();
  const b = await balance();
  assert.ok(res.code >= 500 && b.credits_used === 300, JSON.stringify({ http: res.code, used: b.credits_used, end: b.period_end }));
});

await tests('R13', 'Temporary database write failure on failed renewal must not be acknowledged as saved', async () => {
  await createUser('pro');
  sub.status = 'past_due';
  fault('POST', '/rest/v1/rpc/billing_sync_subscription');
  const res = await invoice(false, null);
  ensureFaultUsed();
  const b = await balance();
  assert.ok(res.code >= 500 || b.tier === 'free', JSON.stringify({ http: res.code, db: b.tier, remote: sub.status }));
});

await tests('R14', 'Billing notes recover if the first history write failed', async () => {
  await createUser('pro');
  await inbox();
  fault('POST', '/rest/v1/rpc/billing_save_schedule');
  await change('free');
  ensureFaultUsed();
  await subscriptionEvent();
  await subscriptionEvent();
  assert.equal((await plan()).pending.target, 'free');
  assert.deepEqual(await inbox(), ['Renewal canceled']);
});

await tests('R15', 'Invoice paid first during Pro→Plus: paid Plus cannot temporarily receive Pro quota', async () => {
  await createUser('pro', { ...oldPeriod, bonus: 0, pack: 0 });
  await usage(4800, now - 120);
  movePeriod('plus');
  await invoice(true);
  const transient = await balance();
  const hold = await reserve(1500);
  await subscriptionEvent();
  const settled = await balance();
  assert.equal(settled.tier, 'plus');
  assert.equal(hold.ok,false);
  assert.ok(allowance(transient) <= 1000, JSON.stringify({ initial: transient.tier, available: allowance(transient), hold1500: hold.ok, corrected: allowance(settled) }));
});

// First subscription, single-use free credits, upcoming changes and ledger notifications.

for (const tier of ['plus', 'pro'])
  await tests(tier === 'plus' ? 'S01' : 'S02', 'Free→' + tier + '→Free→paid never repeats the Free grant', async () => {
    await createUser('free', { priorFreeUsed: 287 });
    assert.equal(client.getAvailableCredits(await state()), 213);
    await checkout(tier);
    assert.equal((await balance()).tier, 'free');
    const b = writes('/v1/checkout/sessions')[0].body;
    assert.equal(b['automatic_tax[enabled]'], 'true');
    assert.equal(b.billing_address_collection, 'required');
    session.status = 'complete';
    await complete();
    assert.equal((await state()).tier, 'free');
    markPaid();
    await complete();
    await complete();
    const s = await balance();
    assert.equal(s.tier, tier);
    assert.equal(s.credits_used, 0);
    assert.equal(s.bonus_credits, 213);
    await inbox();
    assert.deepEqual(client.creditMeter(uid,s), {used:0,bonus:213});
    assert.equal((await ledger()).filter(x => x.type === 'bonus').length, 1);
    sub.status = 'canceled';
    await event('customer.subscription.deleted', sub);
    assert.deepEqual(walletSummary(await balance()), [0, 213, 0, 213]);
    assert.deepEqual(client.creditMeter(uid,await balance()), {used:287,bonus:0});
    await usage(20);
    assert.deepEqual(walletSummary(await balance()), [0, 193, 0, 193]);
    assert.deepEqual(client.creditMeter(uid,await balance()), {used:307,bonus:0});
    sub.id = 'sub_' + randomUUID();
    sub.status = 'active';
    movePeriod(tier);
    await checkout(tier);
    markPaid();
    await complete();
    assert.equal((await balance()).bonus_credits, 193);
    assert.equal((await balance()).credits_used, 0);
    assert.equal((await ledger()).filter(x => x.type === 'bonus').length, 1);
  });

await tests('S03', 'Returning subscription callback generates only one Welcome receipt', async () => {
  await createUser('free', { priorFreeUsed: 0 });
  await inbox();
  await checkout('plus');
  markPaid();
  await complete();
  await inbox();
  await complete();
  const acct = await balance(), actual = await inbox();
  assert.equal(acct.bonus_credits, 500);
  assert.deepEqual(actual, ['Welcome to Plus']);
});

await tests('S04', 'First subscription database failure, retry does not duplicate carry-over', async () => {
  await createUser('free', { priorFreeUsed: 287 });
  await checkout('plus');
  markPaid();
  fault('POST', '/rest/v1/rpc/billing_activate_checkout');
  await complete(500);
  ensureFaultUsed();
  await complete();
  assert.deepEqual(walletSummary(await balance()), [1000, 213, 0, 1213]);
  assert.equal((await ledger()).filter(r => r.type === 'bonus').length, 1);
});

await tests('S05', 'Temporary failure carrying free credits forward must be retried', async () => {
  await createUser('free', { priorFreeUsed: 287 });
  await checkout('pro');
  markPaid();
  // Fail the actual bonus write inside the new atomic activation, then replay.
  faultObserved = false;
  await q("alter table credit_ledger add constraint qa_fault check(type <> 'bonus') not valid");
  try {
    const res = await complete(null);
    assert.ok(res.code >= 500);
    assert.ok(faultObserved);
    assert.equal((await state()).tier,'free');
    assert.equal((await state()).bonus_credits,0);
    assert.equal(await scalar('select free_carried_over from profiles where id=$1',[uid]),false);
  } finally { await q("alter table credit_ledger drop constraint qa_fault"); }
  await complete();
  assert.equal((await balance()).bonus_credits,213);
  assert.equal((await balance()).tier,'pro');
});

await tests('S06', 'Active, delinquent and unknown subscription prices blocked', async () => {
  await createUser('pro');
  await checkout('plus', 409);
  await createUser('plus', { status: 'past_due' });
  await checkout('pro', 409);
  await createUser('free');
  await checkout('unknown', 400);
  assert.equal(writes().length, 0);
  await checkout('plus');
  markPaid();
  setPrice('unknown');
  await complete();
  assert.equal((await state()).tier, 'free');
});

await tests('S07', 'Two launches before a first subscription completes should reuse one checkout', async () => {
  await createUser('free');
  const a = await checkout('plus'), b = await checkout('plus', null);
  assert.ok(b.code === 409 || a.url === b.value.url, 'distinct open checkout URLs = ' + writes('/v1/checkout/sessions').length);
});

await tests('S08', 'Temporary subscription lookup failure should not open another Checkout for current Pro', async () => {
  await createUser('pro');
  fault('GET', '/rest/v1/subscriptions');
  const r = await checkout('plus', null);
  ensureFaultUsed();
  assert.equal(writes().length, 0, 'Checkout opens during DB failure, HTTP ' + r.code);
});

await tests('S09', 'After downgrade has applied, user can schedule cancellation for end of Plus cycle', async () => {
  await createUser('pro', oldPeriod);
  await q("insert into plan_change_orders(user_id,stripe_subscription_id,kind,status,from_tier,to_tier,schedule_id) values($1,$2,'downgrade_plus','scheduled','pro','plus','sched_local')", [uid, sub.id]);
  sub.schedule = 'sched_local';
  movePeriod('plus');
  await subscriptionEvent();
  await invoice(true);
  const current = await plan();
  assert.equal(current.tier, 'plus');
  assert.equal(current.pending, null);
  const resp = await change('free', null);
  assert.equal(resp.code, 200, JSON.stringify({ pending: current.pending, error: resp.value?.error }));
});

await tests('S10', 'Pack and upgrade refund stay independent from the active base subscription', async () => {
  await createUser('plus', { pack: 1000 });
  await usage(300);
  await upgrade();
  await refund();
  await refund();
  const row = await balance();
  assert.equal(row.tier, 'plus');
  assert.deepEqual(walletSummary(row), [700, 0, 1000, 1700]);
  assert.equal((await order()).status, 'reversed');
  assert.equal(sub.status, 'active');
});

await tests('S11', 'Old upgrade refund after renewal keeps the paid Pro cycle', async () => {
  await createUser('plus', { pack: 1000 });
  await upgrade();
  movePeriod('pro');
  await invoice(true);
  await refund();
  assert.equal((await order()).status, 'reversed');
  assert.equal((await state()).tier, 'pro');
});

await tests('S12', 'Switching accounts isolates billing receipts', async () => {
  await createUser('pro');
  await inbox();
  await change('free');
  const prev = uid;
  assert.deepEqual(await inbox(), ['Renewal canceled']);
  await createUser('plus');
  assert.deepEqual(await inbox(), []);
  await chargePack();
  assert.deepEqual(await inbox(), ['Credit pack added']);
  assert.deepEqual(client.listNotifs(prev).filter(n => n.type === 'billing').map(n => n.title), ['Renewal canceled']);
});
const putFile = async (filename, size) => q("insert into storage.objects(bucket_id,name,metadata) values('book-media',$1,jsonb_build_object('size',$2::bigint))", [uid + '/' + filename, size]);

for (const [n, tier, quota] of [['C01', 'free', 209715200], ['C02', 'plus', 1073741824], ['C03', 'pro', 5368709120]])
  await tests(n, tier + ' storage exactly at quota and +1 byte', async () => {
    await createUser(tier);
    await putFile('exact', quota);
    await assert.rejects(putFile('over', 1), /STORAGE_QUOTA_EXCEEDED/);
  });

await tests('C04', 'Downgrade does not delete existing content and blocks new uploads over quota', async () => {
  await createUser('pro', oldPeriod);
  await putFile('book', 2147483648);
  movePeriod('plus');
  await subscriptionEvent();
  await assert.rejects(putFile('extra', 50), /STORAGE_QUOTA_EXCEEDED/);
  assert.equal(await scalar("select count(*)::int from storage.objects where name=$1", [uid + '/book']), 1);
});

// Check the second month of a scheduled change, and spending while a renewal is unpaid.

await tests('R16', 'Past-due pack spend must not also be debited against a recovered Pro month', async () => {
  await createUser('pro', { ...oldPeriod, pack: 1000, bonus: 0 });
  movePeriod('pro');
  sub.status = 'past_due';
  await invoice(false);
  await subscriptionEvent();
  assert.equal((await state()).tier, 'free');
  await usage(80, now - 5);
  assert.equal((await state()).pack_credits, 920);
  sub.status = 'active';
  await invoice(true);
  await subscriptionEvent();
  const b = await balance();
  assert.equal(client.getAvailableCredits(b), 5920, JSON.stringify({ monthly: allowance(b), pack: b.pack_credits, actual: client.getAvailableCredits(b) }));
});

await tests('S13', 'Plus phase of the downgrade schedule: allow another Plus→Pro upgrade', async () => {
  await createUser('pro', oldPeriod);
  await q("insert into plan_change_orders(user_id,stripe_subscription_id,kind,status,from_tier,to_tier,schedule_id) values($1,$2,'downgrade_plus','scheduled','pro','plus','sched_local')", [uid, sub.id]);
  sub.schedule = 'sched_local';
  movePeriod('plus');
  await subscriptionEvent();
  await invoice(true);
  const current = await plan();
  assert.equal(current.tier, 'plus');
  assert.equal(current.pending, null);
  const resp = await change('pro', null);
  assert.equal(resp.code, 200, JSON.stringify({ pending: current.pending, error: resp.value?.error }));
});

await tests('S14', 'After schedule release, cancellation of the new Plus plan is possible', async () => {
  await createUser('plus');
  sub.schedule = null;
  const result = await change('free');
  assert.equal(result.state.pending.target, 'free');
  await undo();
  assert.equal((await plan()).pending, null);
});

await tests('S15', 'Saved upgrade return notices must not duplicate the final inbox receipt', async () => {
  await createUser('plus');
  await inbox();
  await usage(300);
  await change('pro');
  markPaid();
  // Replay the two saved PlanMessage titles observed in the real Chromium return flow.
  const saveV1 = title => {
    const key='db_notif_plan_v1_'+uid;
    const rows=JSON.parse(localStorage.getItem(key)||'[]');
    rows.push({id:'plan:'+uid+':'+randomUUID(),type:'billing',ownerId:uid,ts:Date.now(),title,preview:'Legacy UI copy'});
    localStorage.setItem(key,JSON.stringify(rows));
  };
  saveV1('Checking payment');
  await reconcile();
  saveV1('Pro is active');
  assert.deepEqual((await inbox()).sort(), ['Switched to Pro']);
});

await tests('S16', 'No double-debit on renewal after earlier usage of a Plus pack', async () => {
  await createUser('plus', { ...oldPeriod, pack: 1000, bonus: 0 });
  await usage(1100, now - 60);
  movePeriod('plus');
  await invoice(true);
  await subscriptionEvent();
  assert.deepEqual(walletSummary(await balance()), [1000, 0, 900, 1900]);
});

await tests('S17', 'Free carry-over exhausted at entry, legitimate upgrade including concurrent delivery', async () => {
  await createUser('free');
  await inbox();
  await checkout('plus');
  markPaid();
  await complete();
  assert.equal((await balance()).bonus_credits, 0);
  await change('pro');
  markPaid();
  await Promise.all([complete(), reconcile()]);
  assert.equal((await order()).status, 'applied');
  assert.equal((await balance()).tier, 'pro');
  assert.equal((await notes()).filter(n => n.includes('Switched to Pro')).length, 1);
  assert.equal(writes('/v1/checkout/sessions').length, 2);
});

// Reproductions from the December billing audit. All data is disposable.
const resetDevice = () => localStore.clear();
const fourActions = async () => {
  await createUser('pro');
  resetDevice();
  await inbox();
  for (const op of [() => change('plus'), undo, () => change('free'), undo]) {
    await op();
    await inbox();
  }
};
for (const id of ['N1', 'N2', 'N3', 'N4']) {
  await tests(id, ({N1:'Four successful actions have four receipts', N2:'Empty device loads history without cloud state',
    N3:'Cloud and ledger merge without duplication', N4:'Explicit clearing survives sync and a second device'})[id], async () => {
    await fourActions();
    const first = (await inbox()).sort();
    assert.equal(first.length, 4);
    if (id === 'N1') return;
    if (id === 'N4') client.clearNotif(client.listNotifs(uid).find(x => x.type === 'billing').id);
    const snapshot = client.getLocalNotifState(uid);
    resetDevice();
    if (id === 'N2') assert.deepEqual((await inbox()).sort(), first);
    else {
      await inbox();
      client.mergeRemoteNotifState(snapshot, uid);
      client.mergeRemoteNotifState(snapshot, uid);
    }
    if (id === 'N4') assert.equal((await inbox()).length, 3);
    else assert.deepEqual((await inbox()).sort(), first);
  });
}
await tests('N5', 'Two receipts in one transaction at the same timestamp', async () => {
  await createUser('pro');
  resetDevice();
  await inbox();
  await q("insert into credit_ledger(user_id,type,reason,delta) values($1,'subscription','Welcome to Pro — your plan is active',0),($1,'bonus','Free credits carried over',213)",[uid]);
  const rows = await ledger();
  assert.equal(rows[0].created_at, rows[1].created_at);
  await inbox();
  await inbox();
  const items = client.listNotifs(uid).filter(x => x.id.startsWith('acct-'));
  assert.equal(new Set(items.map(x => x.id)).size, 2);
  assert.equal(new Set(items.map(x => x.title)).size, 2);
});
await tests('N6', 'Offline backlog over two pages is complete after refresh', async () => {
  await createUser('pro');
  resetDevice();
  await inbox();
  for (const amount of [31, 61]) {
    await q("insert into credit_ledger(user_id,type,reason,delta,created_at) select $1,'purchase','Credit pack',1000, now()-interval '1 hour'+(n*interval '1 second') from generate_series(1,$2::int) n",[uid, amount]);
    for (let repeat = 0; repeat < 2; repeat++) assert.equal((await inbox()).length, (await ledger()).length);
  }
});
const recurringRefund = (partial = false, old = false) => event('charge.refunded', {
  id:'ch_' + uid, currency:'usd', paid:true, customer:sub.customer, payment_intent:'pi_' + uid, invoice:old ? 'in_old_subscription' : 'in_recurring',
  amount:3149, amount_refunded:partial ? 100 : 3149, refunded:!partial
});
for (const [id, label] of [['F1','Partial monthly refund'], ['F2','Prior invoice refund'], ['F6','Full monthly refund']]) {
  await tests(id, label + ' does not cancel the current subscription', async () => {
    const tier = id === 'F2' ? 'plus' : 'pro';
    await createUser(tier);
    await inbox();
    await recurringRefund(id === 'F1', id === 'F2');
    assert.equal(writes().length, 0);
    assert.equal((await balance()).tier, tier);
    assert.equal(sub.status, 'active');
    assert.equal((await inbox()).some(s => /pack/i.test(s)), false);
  });
}
await tests('F3', 'Spent pack is reviewed without a larger ledger debit than the actual balance', async () => {
  await createUser('plus');
  await chargePack();
  await usage(1600);
  const before = await balance();
  assert.equal(before.pack_credits, 400);
  await refund();
  assert.equal((await balance()).pack_credits, 400);
  assert.equal((await ledger()).filter(l => l.type === 'refund').length, 0);
});
await tests('F4', 'Refund accepted but pending cannot be announced as successful', async () => {
  await createUser('plus');
  await change('pro');
  markPaid();
  session.amount_total -= 100;
  refundStatus = 'pending';
  await complete();
  await complete();
  assert.equal(writes('/v1/refunds').length, 1);
  assert.notEqual((await order()).status, 'refunded');
  assert.equal((await notes()).some(s => /has been refunded|was refunded/i.test(s)), false);
});
await tests('F5', 'Refused price restoration does not mark a paid upgrade reversed', async () => {
  await createUser('plus');
  await upgrade();
  fault('POST','/v1/subscriptions/sub_local',400);
  await refund();
  ensureFaultUsed();
  assert.equal((await balance()).tier, 'pro');
  assert.notEqual((await order()).status, 'reversed');
});
await tests('R-new1','Only invoice.paid arrives after a successful retry',async () => {
  await createUser('pro');
  await usage(300);
  sub.status = 'past_due';
  await invoice(false);
  sub.status = 'active';
  await event('invoice.paid',{id:'in_cycle',customer:sub.customer,status:'paid',parent:{subscription_details:{subscription:sub.id}},billing_reason:'subscription_cycle',paid:true});
  assert.equal((await plan()).subscription_status, 'active');
  assert.equal((await balance()).tier, 'pro');
});
await tests('R-new2','Stripe unpaid status is safely represented without paid allowance',async () => {
  await createUser('plus');
  sub.status = 'unpaid';
  await subscriptionEvent();
  assert.notEqual((await balance()).tier, 'plus');
  assert.equal(allowance(await balance()), 0);
});
await tests('R-new3','Failed credit lookup produces a retryable error without inventing Free',async () => {
  await createUser('pro');
  await usage(300);
  fault('POST','/rest/v1/rpc/get_user_credits');
  const response = await send('user/tier',undefined,null);
  ensureFaultUsed();
  assert.equal(response.code,503);
  assert.equal(response.value.tier,undefined);
  assert.equal((await balance()).tier,'pro');
});
await tests('R-new4','Outstanding Plus renewal does not finalize a scheduled change',async () => {
  await createUser('pro',{initial:now-86400*30,ends:now-10});
  await q("insert into plan_change_orders(user_id,stripe_subscription_id,kind,status,from_tier,to_tier,period_end,effective_at,schedule_id) values($1,$2,'downgrade_plus','scheduled','pro','plus',$3,$3,'sched_local')",[uid,sub.id,iso(now-10)]);
  sub.schedule = 'sched_local';
  movePeriod('plus');
  sub.status = 'past_due';
  await subscriptionEvent();
  assert.notEqual((await order()).status,'applied');
  assert.equal((await notes()).length,0);
  assert.equal(allowance(await balance()),0);
});
await tests('R-new5','Unknown recurring price cannot renew old Pro allowance',async () => {
  await createUser('pro',{initial:now-86400*30,ends:now-10});
  await usage(330,now-110);
  movePeriod('unknown');
  await subscriptionEvent();
  assert.equal(allowance(await balance()),0);
  assert.notEqual((await balance()).tier,'plus');
});
await tests('C-new1','Two usage rows in a statement share the remaining monthly 50',async () => {
  await createUser('pro',{pack:1000});
  await usage(4950);
  await q("insert into usage_logs(user_id,action,credits_cost,usage_id) values($1,'chat',50,gen_random_uuid()),($1,'chat',50,gen_random_uuid())",[uid]);
  assert.equal((await state()).pack_credits,950);
});
await tests('S-new1','Second first-purchase checkout cannot replace the confirmed subscription',async () => {
  await createUser('free',{priorFreeUsed:287});
  await checkout('plus');
  const first = session;
  const second = await checkout('pro',null);
  assert.equal(second.code,409);
  assert.equal(writes('/v1/checkout/sessions').length,1);
  session = first;
  markPaid();
  await complete();
  await complete();
  assert.equal((await balance()).tier,'plus');
  assert.equal((await balance()).bonus_credits,213);
});
const controls = [
  ['Stop renewal', () => change('free')],
  ['Schedule downgrade', () => change('plus')],
  ['Payment failed', () => { sub.status = 'past_due'; return invoice(false); }],
  ['Unpaid upgrade', async () => { await change('pro'); await event('checkout.session.async_payment_failed',session); }],
  ['Paid upgrade cannot be applied to later period', async () => { await change('pro'); markPaid(); movePeriod('plus'); await complete(); }],
  ['Dispute opened', () => event('charge.dispute.created',{id:'dp_month',amount:100,charge:'ch_invoice',status:'needs_response'})]
];
for (const [i, [name, step]] of controls.entries()) {
  await tests('A' + (i+1),name + ' — money and subscription are independent',async () => {
    await createUser(i === 3 || i === 4 ? 'plus' : 'pro');
    await step();
    assert.equal(writes('/v1/refunds').length,i === 4 ? 1 : 0);
    assert.equal(writes().some(r => r.method === 'DELETE'),false);
    if (i === 5) {
      assert.equal((await balance()).tier,'pro');
      assert.equal((await ledger()).filter(x => x.type === 'refund').length,0);
    }
  });
}

// Additional batch 1 invariants: failed writes, different event IDs and client recovery.
await tests('E01','No purchases when balance or plan verification fails',async () => {
  await createUser('free');
  fault('POST','/rest/v1/rpc/get_user_credits');
  await checkout('plus',503);
  ensureFaultUsed();
  assert.equal(writes().length,0);
  await createUser('pro');
  fault('POST','/rest/v1/rpc/get_user_credits');
  await pack('pro','L',503);
  ensureFaultUsed();
  fault('GET','/rest/v1/subscriptions');
  await send('billing/plan',undefined,503);
  ensureFaultUsed();
  assert.equal(writes().length,0);
});
await tests('E02','Webhook storage outage cannot acknowledge an uncommitted payment',async () => {
  await createUser('pro');
  await pack('pro','S');
  markPaid();
  fault('POST','/rest/v1/rpc/billing_claim_event');
  await complete(500);
  ensureFaultUsed();
  assert.equal((await state()).pack_credits,0);
  fault('POST','/rest/v1/rpc/billing_finish_event');
  await complete(500);
  ensureFaultUsed();
  await complete();
  await event('checkout.session.completed',session,200,'evt_distinct_' + uid);
  assert.equal((await state()).pack_credits,5000);
  assert.equal((await counts()).n,1);
  assert.equal(await scalar("select max(attempts) from billing_events where object_id=$1 and state='processed'",[session.id]),2);
});
await tests('E03','No credits when Stripe already shows a refund before any callback',async () => {
  await createUser('pro');
  await pack('pro','L');
  markPaid();
  chargeState = {id:'ch_full',payment_intent:session.payment_intent,paid:true,refunded:true,amount_refunded:session.amount_total};
  await complete();
  assert.equal((await state()).pack_credits,0);
  assert.equal((await counts()).n,0);
  assert.equal(await scalar("select state from billing_events where object_id=$1",[session.id]),'review');
});
await tests('E04','Retry after the original payment lookup failed',async () => {
  await createUser('plus');
  await pack('plus','M');
  markPaid();
  fault('GET','/v1/payment_intents/' + session.payment_intent);
  await complete(500);
  ensureFaultUsed();
  assert.equal((await counts()).n,0);
  await complete();
  assert.equal((await state()).pack_credits,2500);
});
await tests('E05','No automatic debit across a second pack, active hold or partial refund',async () => {
  for (const kind of ['other-pack','hold','partial']) {
    await createUser('plus');
    await chargePack();
    if (kind === 'other-pack') await chargePack();
    if (kind === 'hold') await reserve(50);
    const before = await state();
    await refund(200,kind !== 'partial',kind === 'partial' ? 100 : session.amount_total);
    assert.deepEqual(await state(),before);
    assert.equal((await ledger()).filter(l => l.type === 'refund').length,0);
    assert.equal(await scalar("select state from billing_events where payment_intent=$1 and event_type='charge.refunded'",[session.payment_intent]),'review');
  }
});
await tests('E06','No history loss on failed page 2, quiet recovery and text IDs above 2^53',async () => {
  await createUser('pro');
  resetDevice();
  await q("insert into credit_ledger(user_id,type,reason,delta,created_at) select $1,'purchase','Credit pack',1000,now() from generate_series(1,85)",[uid]);
  const real = globalThis.localLedger;
  try {
    globalThis.localLedger = (user,limit,before) => before ? null : real(user,limit);
    assert.deepEqual(await client.syncAccountNotifs(uid),[]);
    assert.equal(localStorage.getItem('db_notif_ledger_cursor_v1_' + uid),null);
    globalThis.localLedger = real;
    assert.deepEqual(await client.syncAccountNotifs(uid),[]);
    assert.equal((await inbox()).length,85);
    const time = new Date().toISOString();
    globalThis.localLedger = () => ['9007199254740992','9007199254740993'].map(id => ({id,delta:1000,type:'purchase',reason:'Credit pack',created_at:time}));
    assert.equal((await inbox()).length,87);
    assert.equal((await inbox()).length,87);
  } finally { globalThis.localLedger = real; }
});
await tests('E07','Next cancellation after Undo produces two new independent receipts',async () => {
  await fourActions();
  await change('free');
  await undo();
  assert.equal((await inbox()).length,6);
  assert.equal((await notes()).length,6);
  assert.equal(await scalar('select count(distinct billing_key)::int from credit_ledger where user_id=$1',[uid]),6);
});
await tests('E08','Anon and user roles have no billing mutation or event access',async () => {
  for (const role of ['anon','authenticated']) {
    assert.equal(await scalar("select has_table_privilege($1,'public.billing_events','select')",[role]),false);
    assert.equal(await scalar("select count(*)::int from pg_proc p where pronamespace='public'::regnamespace and proname like 'billing_%' and has_function_privilege($1,p.oid,'execute')",[role]),0);
  }
});

await tests('B08','A future unconfirmed invoice, overdue renewal and recovery are distinct',async () => {
  await createUser('pro',{bonus:500});
  await subscriptionEvent();
  movePeriod('pro',end);
  invoiceOverride={status:'open',amount_remaining:3149};
  await subscriptionEvent();
  const pending=await plan();
  assert.equal((await subRow()).billing_issue,'unconfirmed_invoice');
  assert.equal(pending.payment_attention,true);
  assert.equal(pending.payment_overdue,false);
  assert.equal(pending.has_subscription,true);
  assert.equal(pending.capabilities.fixed_upgrade,false);
  invoiceOverride=null;
  for(const status of ['past_due','unpaid']) {
    sub.status=status;
    await event('invoice.payment_failed',subscriptionInvoice(),200,'evt_'+status+'_'+uid);
    const unpaid=await plan();
    assert.equal(unpaid.subscription_status,'active');
    assert.equal(unpaid.tier,'pro');
    assert.equal(unpaid.payment_attention,true);
    assert.equal(unpaid.payment_overdue,true);
    assert.deepEqual(walletSummary(await balance()),[5000,500,0,5500]);
  }
  sub.status='active';
  await event('invoice.payment_succeeded',subscriptionInvoice());
  const recovered=await plan();
  assert.equal(recovered.payment_attention,false);
  assert.equal(recovered.payment_overdue,false);
  assert.equal(Date.parse(recovered.period_end),currentItem().current_period_end*1000);
  assert.deepEqual(await notes(),[]);
  assert.deepEqual(writes(),[]);
});
await tests('B09','Closed change gate retains the billing portal and blocks direct changes and undo',()=>withoutPlanChanges(async()=>{
  await createUser('plus');
  assert.equal((await plan()).capabilities.plan_changes,false);
  await change('free',503);
  await change('pro',503);
  await send('billing/plan-change/undo',{},503);
  assert.equal((await send('stripe/portal',{})).url,'https://checkout.invalid/portal');
  assert.deepEqual(writes().map(r=>r.path),['/v1/billing_portal/sessions']);
  assert.equal((await subRow()).cancel_at_period_end,false);
  assert.deepEqual(await notes(),[]);
}));
await tests('B10','Customer-only manual Plus, canceled accounts and expired proof are not overdue',async()=>{
  await createUser('plus');
  await q("update subscriptions set stripe_subscription_id=null, stripe_price_id=null, current_period_end=null where user_id=$1",[uid]);
  const gift=await plan();
  assert.equal(gift.has_billing_profile,true);
  assert.equal(gift.has_subscription,false);
  assert.equal(gift.payment_attention,false);
  assert.equal(gift.payment_overdue,false);
  await createUser('pro',oldPeriod);
  await q("update subscriptions set paid_through=current_period_end where user_id=$1",[uid]);
  const lapsed=await plan();
  assert.equal(lapsed.payment_overdue,false);
  assert.equal(lapsed.payment_attention,true);
  await q("update subscriptions set status='canceled',stripe_status='past_due' where user_id=$1",[uid]);
  const ended=await plan();
  assert.equal(ended.has_subscription,false);
  assert.equal(ended.payment_overdue,false);
  assert.equal(ended.payment_attention,false);
});
await tests('B01','Unpaid plan keeps the portal and allows stop/resume without charging',async () => {
  await createUser('pro',oldPeriod);
  movePeriod('pro');
  sub.status = 'past_due';
  await invoice(false);
  const planState = await plan();
  assert.equal(planState.has_billing_profile,true);
  assert.equal(planState.payment_attention,true);
  assert.equal(planState.payment_overdue,true);
  assert.equal(planState.can_start_subscription,false);
  await change('free');
  assert.equal((await plan()).pending?.target,'free');
  assert.equal(sub.cancel_at_period_end,true);
  await undo();
  assert.equal(sub.cancel_at_period_end,false);
  assert.equal((await plan()).pending,null);
  assert.equal((await balance()).tier,'free');
  assert.equal(writes('/v1/checkout/sessions').length,0);
});
await tests('B02','Price change with unpaid renewal is silent until paid and only unlocks 1000',async () => {
  await createUser('pro',oldPeriod);
  await q("insert into plan_change_orders(user_id,stripe_subscription_id,kind,status,from_tier,to_tier,period_end,schedule_id) values($1,$2,'downgrade_plus','scheduled','pro','plus',$3,'sched_local')",[uid,sub.id,iso(oldPeriod.ends)]);
  sub.schedule='sched_local';
  movePeriod('plus');
  sub.status='past_due';
  await subscriptionEvent();
  assert.equal((await order()).status,'scheduled');
  assert.equal((await notes()).length,0);
  assert.equal(sub.schedule,'sched_local');
  sub.status='active';
  await event('invoice.paid',subscriptionInvoice());
  await invoice(true);
  await subscriptionEvent();
  assert.equal(allowance(await balance()),1000);
  assert.equal((await order()).status,'applied');
  assert.equal(sub.schedule,null);
  assert.equal(writes('/v1/subscription_schedules/sched_local/release')[0].body.preserve_cancel_date,'true');
  assert.equal((await notes()).length,1);
});
await tests('B03','Recurring coverage requires a matching, non-prorated paid line',async () => {
  for (const issue of ['open','billing_reason','period','customer','proration','price']) {
    await createUser('pro',oldPeriod);
    movePeriod('pro');
    const inv = subscriptionInvoice();
    if (issue==='open') inv.status='open';
    if (issue==='customer') inv.customer='cus_unrelated';
    if (issue==='period') inv.lines.data[0].period.end-=1;
    if (issue==='price') inv.lines.data[0].pricing.price_details.price='price_plus';
    if (issue==='billing_reason') inv.billing_reason='manual';
    if (issue==='proration') inv.lines.data[0].parent.subscription_item_details.proration=true;
    invoiceOverride=inv;
    await subscriptionEvent();
    assert.equal(allowance(await balance()),0,issue);
    assert.equal((await subRow()).paid_invoice_id,null);
    assert.equal((await notes()).length,0);
  }
});
await tests('B04','A newer failure notification rechecks actual paid state, and an unknown price retains a covered period only',async () => {
  await createUser('pro');
  await usage(215);
  await invoice(true);
  await event('invoice.payment_failed',subscriptionInvoice(),200,'evt_late_' + uid);
  const before = await subRow();
  setPrice('unknown');
  await subscriptionEvent();
  const after = await subRow();
  assert.equal(after.tier,'pro');
  assert.equal(after.paid_invoice_id,before.paid_invoice_id);
  assert.equal(after.billing_issue,'unknown_price');
  assert.equal(allowance(await balance()),4785);
  await pack('pro','L',403);
});
await tests('B05','Foreign or edited schedules are not released, stop request remains traceable',async () => {
  await createUser('pro',oldPeriod);
  await q("insert into plan_change_orders(user_id,stripe_subscription_id,kind,status,from_tier,to_tier,period_end,schedule_id) values($1,$2,'downgrade_plus','scheduled','pro','plus',$3,'sched_local')",[uid,sub.id,iso(oldPeriod.ends)]);
  sub.schedule='sched_local';
  scheduleOverride={metadata:{plan_change_order:randomUUID()}};
  movePeriod('plus');
  await subscriptionEvent();
  await change('free',503);
  assert.equal((await plan()).stop_renewal_pending,true);
  assert.equal(sub.cancel_at_period_end,false);
  assert.equal(writes().length,0);
});
await tests('B06','Wallet changes do not invalidate billing version, stale projections cannot overwrite paid changes',async () => {
  await createUser('plus');
  const version=(await subRow()).billing_version;
  await chargePack();
  assert.equal((await subRow()).billing_version,version);
  await change('free');
  const stale=await scalar("select billing_sync_subscription($1,$2,$3,$4,$5::jsonb)",[uid,sub.id,sub.customer,version,JSON.stringify({status:'canceled'})]);
  assert.equal(stale,'refresh');
  assert.equal((await balance()).tier,'plus');
  assert.equal((await balance()).pack_credits,1000);
});
await tests('B07','Release failure retries after verified charge without a second receipt',async () => {
  await createUser('pro',oldPeriod);
  await q("insert into plan_change_orders(user_id,stripe_subscription_id,kind,status,from_tier,to_tier,period_end,schedule_id) values($1,$2,'downgrade_plus','scheduled','pro','plus',$3,'sched_local')",[uid,sub.id,iso(oldPeriod.ends)]);
  sub.schedule='sched_local';
  movePeriod('plus');
  fault('POST','/v1/subscription_schedules/sched_local/release');
  await subscriptionEvent(500);
  ensureFaultUsed();
  assert.equal((await order()).release_status,'retry');
  await subscriptionEvent();
  assert.equal((await order()).release_status,'released');
  assert.equal((await notes()).length,1);
});

await tests('T01','Two simultaneous first-purchase launches cannot create two sessions',async () => {
  await createUser('free',{priorFreeUsed:287});
  const responses = await Promise.all([checkout('plus',null),checkout('plus',null)]);
  assert.equal(writes('/v1/checkout/sessions').length,1);
  assert.equal(responses.some(r=>r.code===200),true);
  assert.ok(responses.every(r => [200,409].includes(r.code)));
  const again = await checkout('plus');
  assert.equal(again.url,session.url);
  const attempt = session.metadata.checkout_attempt;
  markPaid();
  await Promise.all([complete(),send('billing/checkout/reconcile',{attempt}),event('checkout.session.async_payment_succeeded',session)]);
  assert.equal((await balance()).bonus_credits,213);
  const history = await ledger();
  assert.equal(history.filter(r => r.type === 'subscription').length,1);
  assert.equal(history.filter(r => r.type === 'bonus').length,1);
  assert.equal(history[0].created_at,history[1].created_at);
});
await tests('T02','Expired attempt can be replaced, failed checkout never grants or refunds',async () => {
  await createUser('free',{priorFreeUsed:120});
  await checkout('plus');
  const first = session.id;
  session.status='expired';
  await checkout('pro');
  assert.notEqual(session.id,first);
  assert.equal(await scalar("select status from subscription_checkouts where stripe_session_id=$1",[first]),'expired');
  session.status='complete';
  await complete();
  await event('checkout.session.async_payment_failed',session);
  assert.equal((await balance()).tier,'free');
  assert.equal(writes('/v1/refunds').length,0);
  assert.equal(await scalar("select status from subscription_checkouts where stripe_session_id=$1",[session.id]),'failed');
});
await tests('T03','Paid legacy Plus replay cannot replace the confirmed Pro subscription',async () => {
  await createUser('free',{priorFreeUsed:287});
  await checkout('pro');
  markPaid();
  await complete();
  const confirmed=structuredClone(sub);
  sub.id='sub_earlier_' + uid;
  setPrice('plus');
  sub.metadata={user_id:uid};
  const old={...session,id:'cs_old_' + uid,subscription:sub.id,metadata:{user_id:uid},client_reference_id:null,amount_total:999,amount_subtotal:999};
  await event('checkout.session.completed',old);
  await event('checkout.session.completed',old);
  assert.equal(await scalar("select state from billing_events where object_id=$1",[old.id]),'review');
  assert.equal((await subRow()).stripe_subscription_id,confirmed.id);
  assert.equal((await balance()).tier,'pro');
  assert.equal((await balance()).bonus_credits,213);
  assert.equal((await notes()).length,1);
});
await tests('T04','A legitimate zero-dollar first invoice still requires payment evidence',async () => {
  await createUser('free',{priorFreeUsed:287});
  await checkout('plus');
  session.status='complete';
  session.payment_status='no_payment_required';
  session.amount_total=0;
  invoiceOverride={amount_paid:0,total:0};
  await complete();
  assert.equal((await balance()).tier,'plus');
  assert.equal((await balance()).bonus_credits,213);
});
await tests('T05','Checkout return can activate once without a webhook, scoped to the session owner',async () => {
  await createUser('free',{priorFreeUsed:287});
  await checkout('pro');
  markPaid();
  const attempt=session.metadata.checkout_attempt;
  await send('billing/checkout/reconcile',{attempt:randomUUID()},404);
  assert.equal((await balance()).tier,'free');
  assert.equal((await send('billing/checkout/reconcile',{attempt})).status,'applied');
  await complete();
  assert.equal((await notes()).length,1);
  assert.equal((await balance()).bonus_credits,213);
});
for (const finalState of ['succeeded','failed','canceled','requires_action']) {
  await tests('T' + ({succeeded:'06',failed:'07',canceled:'08',requires_action:'09'})[finalState],
    'Pending refund transitions to '+finalState+' once', async () => {
    await createUser('plus');
    await change('pro');
    markPaid();
    movePeriod('plus');
    refundStatus='pending';
    await complete();
    const before = await order();
    assert.equal(before.status,'refund_required');
    assert.equal(before.refund_status,'pending');
    assert.ok(before.refund_id);
    assert.equal(writes('/v1/refunds')[0].body.reason,undefined);
    refundStatus=finalState;
    const refundSnapshot={id:before.refund_id,payment_intent:session.payment_intent,metadata:{plan_change_order:before.id},status:'pending'};
    await event('refund.updated',refundSnapshot);
    await event('refund.updated',refundSnapshot);
    await reconcile();
    const row=await order();
    assert.equal(row.status,finalState==='succeeded'?'refunded':'refund_required');
    assert.equal(row.refund_status,finalState);
    assert.equal((await notes()).length,finalState==='succeeded'?1:0);
    assert.equal(writes('/v1/refunds').length,1);
    assert.equal((await balance()).tier,'plus');
  });
}
await tests('T10','Mismatched customer or already refunded payment never applies an upgrade',async () => {
  for (const variant of ['customer','early_refund']) {
    await createUser('plus');
    await change('pro');
    markPaid();
    if (variant==='customer') session.customer='cus_another';
    else chargeState={id:'ch_refunded',payment_intent:session.payment_intent,refunded:true,amount_refunded:session.amount_total,paid:true};
    await complete();
    assert.equal((await balance()).tier,'plus');
    assert.equal(writes('/v1/subscriptions/sub_local').length,0);
    assert.equal(writes('/v1/refunds').length,0);
    assert.equal(await scalar('select state from billing_events where object_id=$1',[session.id]),'review');
  }
});

// Migration boundary, history, source allocation, reservations and referral rewards.
await tests('W01','Cutover preserves a previously upgraded wallet, flags ambiguity and keeps active holds', async () => {
  const {credits_held, ...current}=await scalar('select get_user_credits($1)',[legacyUser]);
  assert.deepEqual(current,oldBalance);
  assert.equal(credits_held,80);
  assert.equal(await scalar('select basis_review from subscriptions where user_id=$1',[legacyUser]),true);
  assert.equal(await scalar('select get_available_with_holds($1)',[legacyUser]),4720);
  await q("insert into usage_logs(user_id,action,credits_cost,usage_id) values($1,'chat',80,$2)",[legacyUser,legacyHold]);
  await db.exec(read('sql/047b_activate_credit_allocations.sql'));
  assert.equal(await scalar('select get_available_with_holds($1)',[legacyUser]),4720);
  assert.equal(await scalar('select basis_used from subscriptions where user_id=$1',[legacyUser]),1100);
  assert.equal(await scalar('select count(*)::int from credit_usage_allocations where user_id=$1',[legacyUser]),1);
  const audit=await one(read('sql/_audit/billing_047b_after.sql'));
  for(const key of ['missing','mismatch','legacy_allocated','settled_holds']) assert.equal(Number(audit[key]),0,key);
  const protection=await one(read('sql/_audit/billing_046_after.sql'));
  for(const key of ['rls_enabled','events_private','rpc_private','action_unique','inbox_protected','service_ready']) assert.ok(protection[key],key);
});
const settle = (id,amount) => q(`insert into usage_logs(user_id,action,credits_cost,usage_id) values($1,'chat',$2,$3)
  on conflict(usage_id) do nothing`,[uid,amount,id]);
const allocation = id => one('select tier,allowance_used,bonus_used,pack_used,uncovered from credit_usage_allocations where usage_id=$1',[id]);
await tests('W02','A job crossing a renewal spends only the allowance it reserved in the old period',async () => {
  await createUser('pro',{pack:1000});
  const id=randomUUID();
  await usage(4800);
  assert.equal((await reserve(300,id)).ok,true);
  assert.equal((await balance()).credits_held,300);
  assert.equal(client.getAvailableCredits(await balance()),900);
  movePeriod('pro');
  await invoice(true);
  assert.equal((await balance()).credits_held,100);
  assert.equal(await dbTotal(),5900);
  await settle(id,300);
  await settle(id,300);
  assert.deepEqual(await allocation(id),{tier:'pro',allowance_used:200,bonus_used:0,pack_used:100,uncovered:0});
  assert.deepEqual(walletSummary(await balance()),[5000,0,900,5900]);
  assert.equal((await balance()).credits_held,0);
  assert.equal((await reserve(1,id)).error,'already_settled');
  const deltas = (await ledger()).filter(r=>r.type==='monthly').map(r=>r.delta).sort((a,b)=>a-b);
  assert.deepEqual(deltas,[-200,200,5000]);
  assert.equal(1200+deltas.reduce((sum,n)=>sum+n,0)-300,await dbTotal());
});
await tests('W03','Concurrent reservations have one owner, one price and an explicit release', async () => {
  await createUser('plus');
  const owner=uid, id=randomUUID();
  assert.equal((await reserve(850,id)).ok,true);
  assert.equal((await reserve(851,id)).error,'reservation_conflict');
  assert.equal((await reserve(151)).ok,false);
  await createUser('free',{priorFreeUsed:0});
  assert.equal((await reserve(1,id)).ok,false);
  assert.equal(await scalar('select billing_release_reservation($1,$2)',[uid,id]),false);
  assert.equal(await scalar('select get_available_with_holds($1)',[owner]),150);
  assert.equal(await scalar('select billing_release_reservation($1,$2)',[owner,id]),true);
  assert.equal(await scalar('select get_available_with_holds($1)',[owner]),1000);
});
await tests('W04','Monthly, bonus and purchased usage is recorded once and sums to the exact cost',async () => {
  await createUser('plus',{bonus:100,pack:1000});
  const id=randomUUID();
  await reserve(1250,id);
  await settle(id,1250);
  await settle(id,1250);
  assert.deepEqual(await allocation(id),{tier:'plus',allowance_used:1000,bonus_used:100,pack_used:150,uncovered:0});
  await upgrade();
  assert.deepEqual(walletSummary(await balance()),[4000,0,850,4850]);
  const later=randomUUID();
  await settle(later,4000);
  assert.equal((await allocation(later)).allowance_used,4000);
  assert.deepEqual(walletSummary(await balance()),[0,0,850,850]);
});
await tests('W05','Free credit transfer never fakes a referral and 20 real free credits award 100 only once',async () => {
  for(const carry of [true,false]) {
    await createUser('free',{priorFreeUsed:0});
    const inviter=uid;
    await q("update auth.users set email='inviter@example.invalid' where id=$1",[inviter]);
    await createUser('free',{priorFreeUsed:0});
    await q('insert into referral_signups(referrer_id,referred_user_id) values($1,$2)',[inviter,uid]);
    const rewards=()=>scalar('select coalesce(sum(delta),0)::int from credit_ledger where user_id=$1',[inviter]);
    await usage(19);
    assert.equal(await rewards(),0);
    if(carry) {
      await checkout('plus');
      markPaid();
      await complete();
      assert.equal((await balance()).bonus_credits,481);
      await usage(25);
      assert.equal(await rewards(),0);
    } else {
      await usage(1);
      await usage(20);
      assert.equal(await rewards(),100);
    }
  }
});
await tests('W06','Credit history uses the paid ledger and shows exactly one +4000 adjustment after overage',async () => {
  await createUser('free',{priorFreeUsed:500});
  await checkout('plus');
  markPaid();
  await complete();
  await chargePack('plus');
  await usage(1100);
  await upgrade();
  const history=await ledger(), user=await balance();
  const monthly=history.filter(r=>r.type==='monthly');
  assert.deepEqual(monthly.map(r=>r.delta).sort((a,b)=>a-b),[1000,4000]);
  const displayed=client.withMonthlyHistory(history,{tier:user.tier,periodStart:user.period_start,monthly:5000});
  assert.equal(displayed.filter(r=>r.type==='monthly').length,2);
  assert.equal(user.pack_credits,900);
  movePeriod('pro');
  await invoice(true);
  await invoice(true);
  const all=await ledger();
  assert.deepEqual(all.filter(r=>r.type==='monthly').map(r=>r.delta).sort((a,b)=>a-b),[-4000,1000,4000,5000]);
  assert.equal((await notes()).length,2);

  // A real renewal can share a timestamp with expiry. IDs stay precise across
  // the JS integer limit and a receipt posted later never shifts the actual grant.
  const at='2025-12-31T16:00:00.000000Z', confirmed='2025-12-31T17:10:00Z';
  const historySample=[
    {id:'9007199254740992',type:'monthly',delta:-5000,reason:'Unused Pro credits reset',created_at:at},
    {id:'9007199254740993',type:'monthly',delta:1000,reason:'Monthly credits · Plus',created_at:at},
    {id:'9007199254740994',type:'subscription',delta:0,reason:'Switched to Plus — plan updated',created_at:confirmed}
  ];
  const account={tier:'plus',periodStart:at,monthly:1000,used:0,bonus:500,pack:0};
  for(const sample of [historySample,[...historySample].reverse()]){
    const rows=client.creditHistoryRows(sample,account);
    assert.deepEqual(rows.map(r=>[r.delta,r.balance,r.created_at]),[[0,1500,confirmed],[1000,1500,at],[-5000,500,at]]);
    assert.ok(rows.every(r=>!r.periodStart));
  }
});

const mockImage = async (id=randomUUID(), key=true) => {
  const jobs=[];
  const response=await worker.fetch(new Request('https://offline.invalid/api/fal/image',{method:'POST',
    body:JSON.stringify({prompt:'local test',model:'fal-ai/nano-banana-2'}),
    headers:{'Content-Type':'application/json',Authorization:'Bearer offline-fixture',...(id ? {'X-Db-Usage-Id':id} : {})}
  }),{...env,FAL_API_KEY:key?'fixture':''},{waitUntil(promise) {jobs.push(promise);}});
  await Promise.all(jobs);
  assert.deepEqual(errors,[]);
  return response.status;
};
await tests('W07','A failed media reservation never starts generation and failed generation releases its own hold',async () => {
  await createUser('plus');
  fault('POST','/rest/v1/rpc/reserve_credits');
  assert.equal(await mockImage(),503);
  ensureFaultUsed();
  assert.equal(requests.some(r=>r.host==='fal.run'),false);
  assert.equal(await mockImage(randomUUID(),false),500);
  assert.equal(await dbTotal(),1000);
  assert.equal((await balance()).credits_held,0);
  await usage(1000);
  assert.equal(await mockImage(),429);
  assert.equal(requests.some(r=>r.host==='fal.run'),false);
});
await tests('W08','Successful legacy image calls settle once, including after an interrupted usage write',async () => {
  await createUser('plus');
  const id=randomUUID();
  fault('POST','/rest/v1/usage_logs');
  assert.equal(await mockImage(id),200);
  ensureFaultUsed();
  const done=await allocation(id);
  assert.ok(done.allowance_used>0);
  assert.equal((await balance()).credits_held,0);
  assert.equal(requests.filter(r=>r.path==='/rest/v1/rpc/billing_release_reservation').length,0);
  assert.equal(await mockImage(id),409);
  assert.equal(requests.filter(r=>r.host==='fal.run').length,1);
  assert.equal(await mockImage(null),200);
  assert.equal((await balance()).credits_used,2*done.allowance_used);
  assert.equal(await dbTotal(),1000-2*done.allowance_used);
});
await tests('W09','A failed allocation write leaves neither a partial charge nor a released hold',async () => {
  await createUser('plus',{bonus:20,pack:1000});
  const id=randomUUID();
  await usage(1000);
  await reserve(80,id);
  await q('alter table credit_usage_allocations add constraint qa_alloc_fail check (pack_used=0) not valid');
  try {await assert.rejects(settle(id,80),/qa_alloc_fail/);}
  finally {await q('alter table credit_usage_allocations drop constraint qa_alloc_fail');}
  assert.deepEqual(walletSummary(await balance()),[0,20,1000,940]);
  assert.equal((await balance()).credits_held,80);
  await settle(id,80);
  assert.deepEqual(walletSummary(await balance()),[0,0,940,940]);
  assert.equal((await balance()).credits_held,0);
});

// Money, claims and entitlement changes have independent outcomes.
const reversal=(ref,kind='refund')=>one("select * from payment_reversals where account_scope='direct' and not livemode and reference=$1 and kind=$2",[ref,kind]);
await tests('V01','A monthly partial refund is attributed to the exact invoice and cycle once',async () => {
  await createUser('pro');
  await recurringRefund(true);
  const original=chargeState;
  await event('charge.refunded',original,200,'evt_repeat_month_'+uid);
  await event('refund.updated',{id:'re_'+uid,charge:original.id,payment_intent:original.payment_intent});
  const r=await reversal(original.payment_intent);
  assert.equal(r.source,'subscription');
  assert.equal(r.invoice_id,'in_recurring');
  assert.equal(r.subscription_id,sub.id);
  assert.equal(+r.period_start,start*1000);
  assert.equal(+r.period_end,end*1000);
  assert.equal(r.succeeded_cents,100);
  assert.equal(r.funds_status,'partial');
  assert.equal(r.entitlement,'review');
  assert.equal(r.debited_credits,0);
  assert.equal(await scalar('select count(*)::int from payment_reversals where payment_intent=$1',[original.payment_intent]),1);
  assert.equal((await notes()).length,0);
  assert.equal(writes().length,0);
});
await tests('V02','Old invoice, transient lookup failure and missing link never change a later subscription',async () => {
  for(const variant of ['old','retry','unlinked']) {
    await createUser('plus',{pack:1000});
    await usage(300);
    const prior=await balance();
    if(variant==='retry') fault('GET','/v1/invoices/in_old_subscription');
    if(variant==='unlinked') invoiceLink=false;
    const charge={id:'ch_'+uid,currency:'usd',paid:true,customer:sub.customer,payment_intent:'pi_'+uid,
      invoice:'in_old_subscription',amount:3149,amount_refunded:3149,refunded:true};
    await event('charge.refunded',charge,variant==='retry'?500:200);
    if(variant==='retry'){
      ensureFaultUsed();
      assert.equal((await reversal(charge.payment_intent)).entitlement,'retry');
      await event('charge.refunded',charge);
    }
    const r=await reversal(charge.payment_intent);
    assert.equal(r.entitlement,'review');
    assert.equal(r.source,variant==='unlinked'?'unknown':'subscription');
    assert.equal(r.subscription_id,variant==='unlinked'?null:'sub_legacy_old');
    assert.equal(r.user_id,null);
    assert.equal(writes().length,0);
    assert.deepEqual(await balance(),prior);
  }
});
await tests('V03','Only an explicitly approved 400 of 1000 is removed, exactly once',async () => {
  await createUser('plus');
  await chargePack();
  await usage(1600);
  await q("select add_bonus_credits($1,200)",[uid]);
  const pi=session.payment_intent;
  await refund();
  const review=async n=>scalar("select billing_review_pack_refund('direct',false,$1,$2,$2,'qa-reviewer','offline-case')",[pi,n]);
  assert.equal((await reversal(pi)).entitlement,'review');
  assert.equal(await review(1000),'conflict');
  const rid=randomUUID();
  await reserve(20,rid);
  assert.equal(await review(400),'conflict');
  await q('select billing_release_reservation($1,$2)',[uid,rid]);
  assert.equal(await review(400),'debited');
  assert.equal(await review(400),'duplicate');
  await event('charge.refunded',chargeState,200,'evt_duplicate_approval_'+uid);
  assert.deepEqual(walletSummary(await balance()),[0,200,0,200]);
  const r=await reversal(pi);
  assert.equal(r.debited_credits,400);
  assert.equal(r.spent_credits,600);
  assert.equal(r.operator_ref,'qa-reviewer');
  assert.equal(r.succeeded_cents,1049);
  assert.deepEqual((await ledger()).filter(l=>l.type==='refund').map(l=>l.delta),[-400]);
  assert.equal(await scalar("select has_function_privilege('service_role','billing_review_pack_refund(text,boolean,text,integer,integer,text,text)','execute')"),false);
});
await tests('V04','Two successful partial refunds are counted once, a failed attempt and late duplicate cannot increase the debit',async () => {
  await createUser('pro');
  await chargePack('pro','L');
  const pi=session.payment_intent;
  const total=session.amount_total;
  const item=(id,amount,status='succeeded')=>({id,amount,status,charge:'ch_local',currency:'usd',payment_intent:pi});
  await refund(200,false,100);
  const old=chargeState;
  assert.equal((await reversal(pi)).succeeded_cents,100);
  assert.equal((await balance()).pack_credits,20000);
  refundList={has_more:false,data:[item('re_'+uid,100),item('re_two',total-100),item('re_fail',500,'failed')]};
  await refund();
  await event('charge.refunded',old,200,'evt_late_partial_'+uid);
  await event('refund.updated',{id:'re_'+uid,charge:old.id,payment_intent:pi});
  const row=await reversal(pi);
  assert.equal(row.succeeded_cents,total);
  assert.equal(row.debited_credits,20000);
  assert.equal(row.entitlement,'debited');
  assert.equal((await balance()).pack_credits,0);
  assert.deepEqual((await ledger()).filter(l=>l.type==='refund').map(l=>l.delta),[-20000]);
});
await tests('V05','A refund arriving before the pack grant stays blocked across different delivery ids',async () => {
  await createUser('pro');
  await pack('pro','L');
  markPaid();
  await refund();
  const row=await reversal(session.payment_intent);
  assert.equal(row.entitlement,'blocked');
  assert.equal(row.source,'credit_pack');
  assert.equal(row.debited_credits,0);
  chargeState=null; // Exercise the database barrier even when a remote read is stale.
  await complete();
  await event('checkout.session.async_payment_succeeded',session);
  assert.equal((await counts()).n,0);
  assert.equal((await balance()).pack_credits,0);
});
await tests('V06','Upgrade refund requires original paid Plus proof and a confirmed restoration',async () => {
  for (const variant of ['accepted','refused','wrong_base','next_cycle']) {
    await createUser('plus');
    await upgrade();
    const priorWrites=writes('/v1/subscriptions/sub_local').length;
    if (variant==='refused') fault('POST','/v1/subscriptions/sub_local',400);
    if (variant==='wrong_base') cyclePrice='price_pro';
    if (variant==='next_cycle') {
      movePeriod('pro');
      await invoice(true);
    }
    await refund();
    await event('charge.refunded',chargeState,200,'evt_repeat_restoration_'+uid);
    const row=await reversal(session.payment_intent);
    assert.equal(row.funds_status,'succeeded');
    assert.equal((await balance()).tier,variant==='accepted'?'plus':'pro');
    assert.equal(row.entitlement,variant==='accepted'?'restored':variant==='next_cycle'?'unchanged':'review');
    assert.equal((await order()).status,['accepted','next_cycle'].includes(variant)?'reversed':'applied');
    assert.equal(writes('/v1/subscriptions/sub_local').length-priorWrites,['accepted','refused'].includes(variant)?1:0);
    assert.equal((await notes()).filter(n=>/Switched to Plus/.test(n)).length,variant==='accepted'?1:0);
  }
});

await tests('V07','Disputes opened and closed won or lost are distinct from an independently settled refund',async () => {
  for(const outcome of ['won','lost']) {
    await createUser('pro');
    await chargePack('pro','S');
    const pi=session.payment_intent;
    const id='dp_'+uid;
    chargeState={id:'ch_invoice',currency:'usd',paid:true,disputed:true,customer:sub.customer,payment_intent:pi,
      amount:session.amount_total,amount_refunded:0,refunded:false};
    const snapshot={id,charge:chargeState.id,payment_intent:pi,status:'needs_response'};
    await event('charge.dispute.created',snapshot);
    let r=await reversal(id,'dispute');
    assert.equal(r.dispute_cents,100);
    assert.equal(r.entitlement,'review');
    assert.equal(r.source,'credit_pack');
    assert.equal((await balance()).pack_credits,5000);
    disputeStatus=outcome;
    await event('charge.dispute.closed',snapshot);
    await event('charge.dispute.updated',snapshot);
    r=await reversal(id,'dispute');
    assert.equal(r.funds_status,outcome);
    assert.equal(r.entitlement,outcome==='won'?'unchanged':'review');
    assert.equal(r.debited_credits,0);
    assert.equal((await balance()).tier,'pro');
    assert.equal((await balance()).pack_credits,5000);
    await refund();
    assert.equal((await balance()).pack_credits,outcome==='won'?0:5000);
    assert.equal((await ledger()).filter(l=>l.type==='refund').length,outcome==='won'?1:0);
    assert.equal(writes('/v1/refunds').length,0);
    assert.equal(writes('/v1/subscriptions/sub_local').length,0);
  }
});
await tests('V08','A failed pack refund does not remove credits, later success and retries debit once',async () => {
  await createUser('plus');
  await chargePack();
  const pi=session.payment_intent;
  refundStatus='failed';
  await refund();
  assert.equal((await reversal(pi)).funds_status,'failed');
  assert.equal((await balance()).pack_credits,1000);
  refundStatus='succeeded';
  const snapshot={id:'re_'+uid,charge:'ch_local',payment_intent:pi};
  await event('refund.updated',snapshot);
  await event('charge.refund.updated',snapshot);
  assert.equal((await balance()).pack_credits,0);
  assert.equal((await reversal(pi)).debited_credits,1000);
  assert.deepEqual((await ledger()).filter(l=>l.type==='refund').map(l=>l.delta),[-1000]);
});
await tests('V09','A failure to store the actual debit rolls back the original pack and its ledger together',async () => {
  await createUser('pro');
  await chargePack('pro','L');
  await q('alter table payment_reversals add constraint qa_fault check(debited_credits=0) not valid');
  try {
    faultObserved=false;
    await refund(500);
    assert.ok(faultObserved);
    assert.equal((await balance()).pack_credits,20000);
    assert.equal((await reversal(session.payment_intent)).debited_credits,0);
    assert.equal((await ledger()).filter(l=>l.type==='refund').length,0);
    assert.equal(await scalar('select refunded from credit_pack_purchases where user_id=$1',[uid]),false);
  } finally {await q('alter table payment_reversals drop constraint qa_fault');}
  await refund();
  assert.equal((await balance()).pack_credits,0);
  assert.equal((await reversal(session.payment_intent)).debited_credits,20000);
});
await tests('V10','System upgrade refund records pending and settled stages, without granting a second refund',async () => {
  await createUser('plus');
  await change('pro');
  markPaid();
  movePeriod('plus');
  refundStatus='pending';
  await complete();
  const pi=session.payment_intent;
  const first=await reversal(pi);
  assert.equal(first.entitlement,'waiting');
  assert.equal(first.source,'plan_upgrade');
  assert.equal(first.succeeded_cents,0);
  assert.equal(first.funds_status,'pending');
  refundStatus='succeeded';
  await reconcile();
  await reconcile();
  const r=await reversal(pi);
  assert.equal(r.entitlement,'unchanged');
  assert.equal(r.succeeded_cents,2100);
  assert.equal(r.funds_status,'succeeded');
  assert.equal(writes('/v1/refunds').length,1);
  assert.equal((await notes()).length,1);
});
await tests('V11','Billing lookup failure never detaches a customer or starts another checkout',async () => {
  await createUser('plus');
  const original=await subRow();
  missingPortalCustomer=true;
  await send('stripe/portal',{},409);
  fault('POST','/v1/checkout/sessions');
  await pack('plus','S',503);
  ensureFaultUsed();
  assert.equal(writes('/v1/checkout/sessions').length,1);
  assert.equal((await subRow()).stripe_customer_id,original.stripe_customer_id);
  assert.equal((await subRow()).stripe_subscription_id,original.stripe_subscription_id);
  assert.equal((await balance()).tier,'plus');
});
await tests('V12','A refund never initiates cancellation and an explicit failed stop can be retried separately',async () => {
  await createUser('pro');
  await recurringRefund();
  assert.equal(writes().length,0);
  fault('POST','/v1/subscriptions/sub_local');
  const failed=await change('free',null);
  ensureFaultUsed();
  assert.ok(failed.code>=500);
  assert.equal((await balance()).tier,'pro');
  assert.equal((await balance()).cancel_at_period_end,false);
  assert.equal((await notes()).length,0);
  await change('free');
  assert.equal((await balance()).cancel_at_period_end,true);
  assert.equal((await balance()).tier,'pro');
  assert.equal((await notes()).length,1);
  assert.equal(writes('/v1/refunds').length,0);
});
await tests('V13','Operator closes a partial case once, a newly confirmed higher amount reopens it for review',async () => {
  await createUser('pro');
  await recurringRefund(true);
  const pi=chargeState.payment_intent;
  const close=(cents)=>scalar("select billing_review_unchanged('direct',false,'refund',$1,'partial',$2,'reviewer','offline')",[pi,cents]);
  assert.equal(await close(120),false);
  assert.equal(await close(100),true);
  assert.equal(await close(100),false);
  assert.equal((await reversal(pi)).entitlement,'reviewed');
  await recurringRefund(false);
  const r=await reversal(pi);
  assert.equal(r.entitlement,'review');
  assert.equal(r.succeeded_cents,3149);
  assert.equal(r.resolved_at,null);
  assert.equal(writes().length,0);
});
await tests('V14','A retry after a temporary restoration error reaches Plus without reversing the next period',async () => {
  await createUser('plus');
  await upgrade();
  fault('POST','/v1/subscriptions/sub_local');
  await refund(500);
  ensureFaultUsed();
  assert.equal((await reversal(session.payment_intent)).entitlement,'retry');
  assert.equal((await balance()).tier,'pro');
  await refund();
  assert.equal((await balance()).tier,'plus');
  assert.equal((await reversal(session.payment_intent)).entitlement,'restored');
  assert.equal((await order()).status,'reversed');
});

await tests('V15','Refund creation, failure and out-of-order delivery preserve a paid pack',async()=>{
  await createUser('plus',{bonus:500});
  await chargePack();
  const pi=session.payment_intent;
  const before=await ledger();
  chargeState={id:'ch_'+uid,currency:'usd',paid:true,customer:sub.customer,payment_intent:pi,
    amount:session.amount_total,amount_refunded:0,refunded:false,disputed:false};
  const pending={id:'re_'+uid,charge:chargeState.id,payment_intent:pi,currency:'usd',amount:session.amount_total,status:'pending'};
  const failed={...pending,status:'failed'};
  refundList={has_more:false,data:[pending]};
  await event('refund.created',pending);
  assert.equal((await reversal(pi)).funds_status,'pending');
  assert.deepEqual(await ledger(),before);
  refundList.data=[failed];
  await event('refund.failed',failed);
  assert.equal((await reversal(pi)).funds_status,'failed');
  await event('refund.failed',failed);
  await event('refund.updated',pending);
  await event('refund.created',pending,200,'evt_delayed_'+uid);
  const r=await reversal(pi);
  assert.equal(r.funds_status,'failed');
  assert.equal(r.debited_credits,0);
  assert.equal(await scalar('select count(*)::int from payment_reversals where payment_intent=$1',[pi]),1);
  assert.deepEqual(walletSummary(await balance()),[1000,500,1000,2500]);
  assert.deepEqual(await ledger(),before);
  assert.equal(writes('/v1/refunds').length,0);
});

// Inbox recovery is independent of UI messages, device order and account switches.
await tests('I01','Two devices merge a cold snapshot before or after fetching receipts and keep clears',async () => {
  await fourActions();
  const rows=client.listNotifs(uid).filter(n=>n.type==='billing');
  client.markRead(rows[0].id);
  client.clearNotif(rows[1].id);
  const cloud=client.getLocalNotifState(uid);
  for (const first of ['ledger','cloud']) {
    resetDevice();
    if(first==='cloud') client.mergeRemoteNotifState(cloud,uid);
    const restored=await client.syncAccountNotifs(uid);
    assert.equal(restored.length,0);
    client.mergeRemoteNotifState(cloud,uid);
    const visible=client.listNotifs(uid).filter(n=>n.type==='billing');
    assert.equal(visible.length,3);
    assert.equal(visible.find(n=>n.id===rows[0].id)?.read,true);
    assert.equal(visible.some(n=>n.id===rows[1].id),false);
    assert.equal(new Set(visible.map(n=>n.id)).size,3);
  }
});
await tests('I02','Shared device and accidental cross-account snapshot never mix warnings or receipts',async () => {
  await fourActions();
  const owner=uid;
  await usage(4600);
  const original=await balance();
  assert.equal(client.syncDerivedNotifs(original,owner).length,1);
  const own=client.listNotifs(owner).filter(n=>n.ownerId===owner);
  assert.equal(own.length,5);
  client.markRead(own[0].id);
  const cloud=client.getLocalNotifState(owner);
  await createUser('pro');
  assert.deepEqual(await inbox(),[]);
  client.mergeRemoteNotifState({...cloud,usagePeriod:null},uid);
  assert.equal(client.listNotifs(uid).filter(n=>n.ownerId===owner || /^(acct-|usage90-)/.test(n.id)).length,0);
  assert.equal(client.syncDerivedNotifs(original,uid).length,1);
  assert.equal(client.getLocalNotifState(uid).read.includes(own[0].id),false);
  assert.equal(client.getLocalNotifState(uid).items.some(n=>n.ownerId===owner),false);
  assert.equal(client.listNotifs(owner).filter(n=>n.ownerId===owner).length,5);
  // Free warnings still apply to actual spending. A referral balance is not
  // evidence of a starter transfer. Exhaustion waits for a complete read.
  for (const used of [449,450,499,500]) {
    await createUser('free',{priorFreeUsed:used,bonus:500});
    resetDevice();
    const starter=await balance();
    const nowWarnings=client.syncDerivedNotifs(starter,uid);
    assert.equal(nowWarnings.length,Number(used>=450 && used<500));
    if(used===500){
      const working=globalThis.localLedger;
      try {
        globalThis.localLedger=async()=>null;
        assert.deepEqual(await client.syncAccountNotifs(uid,starter),[]);
        assert.equal(client.getLocalNotifState(uid).usagePeriod,null);
      } finally {globalThis.localLedger=working;}
    }
    const late=await client.syncAccountNotifs(uid,starter);
    assert.equal(late.length,Number(used===500));
    assert.deepEqual(client.creditMeter(uid,starter),{used,bonus:500});
    assert.deepEqual(await client.syncAccountNotifs(uid,starter),[]);
    assert.equal(client.listNotifs(uid).filter(n=>n.type==='usage').length,Number(used>=450));
  }
});
await tests('I-meter','Starter meter separates referral rewards, purchased packs and spending across plans',async()=>{
  resetDevice();
  await createUser('free',{priorFreeUsed:125,bonus:100});
  const verify=async(used,bonus)=>{
    const raw=await balance();
    await client.syncAccountNotifs(uid,raw);
    const before=structuredClone(raw);
    const display=client.creditMeter(uid,raw);
    assert.deepEqual(display,{used,bonus});
    assert.deepEqual(raw,before);
    assert.equal(client.TIER_CREDITS[raw.tier]-used+bonus+raw.pack_credits-(raw.credits_held||0),await dbTotal());
  };
  await verify(125,100);
  await checkout('plus');
  markPaid();
  await complete();
  await chargePack('plus');
  await usage(1050);
  await verify(1000,425);
  sub.status='canceled';
  await event('customer.subscription.deleted',sub);
  await verify(175,100);
  const carried=client.listNotifs(uid).find(n=>n.title==='Free credits carried over');
  client.clearNotif(carried.id);
  await verify(175,100);
  await usage(325);
  await verify(500,100);
  await q('select add_bonus_credits($1,100)',[uid]);
  await verify(500,200);
  await usage(205);
  await verify(500,0);
  assert.equal((await balance()).pack_credits,995);
  assert.equal((await ledger()).filter(r=>r.reason==='Free credits carried over').length,1);
});
await tests('I03','A v1 clear at a shared timestamp is applied only to the matching ledger entry',async () => {
  await createUser('pro');
  resetDevice();
  await q("insert into credit_ledger(user_id,type,reason,delta) values($1,'subscription','Welcome to Pro — your plan is active',0),($1,'bonus','Free credits carried over',213)",[uid]);
  const [a,b]=await ledger();
  assert.equal(a.created_at,b.created_at);
  const id='acct-'+a.created_at;
  const legacy={read:[],cleared:[id],items:[{id,type:'bonus',title:'Free credits carried over',preview:'Old message',ts:Date.parse(a.created_at)}]};
  for(const cloudFirst of [true,false]) {
    resetDevice();
    if (cloudFirst) client.mergeRemoteNotifState(legacy,uid);
    await inbox();
    if (!cloudFirst) client.mergeRemoteNotifState(legacy,uid);
    const entries=client.listNotifs(uid).filter(n=>n.id.startsWith('acct-'));
    assert.equal(entries.length,1);
    assert.equal(entries[0].title,'Welcome to Pro');
  }
});
await tests('I04','Same-minute schedule, undo, reschedule and a very late lower-id row are separate',async () => {
  await createUser('pro');
  resetDevice();
  await inbox();
  await change('plus');
  await undo();
  await change('plus');
  assert.equal((await client.syncAccountNotifs(uid)).length,3);
  const copies=['Next renewal','Change to Plus scheduled','Scheduled change removed','Stop renewal'].map((title,i)=>({
    id:'plan:'+uid+':'+i,type:'billing',ownerId:uid,title,preview:title,ts:Date.now()+990000}));
  localStorage.setItem('db_notif_plan_v1_'+uid,JSON.stringify(copies));
  assert.deepEqual((await inbox()).sort(),['Change to Plus scheduled','Change to Plus scheduled','Scheduled change removed'].sort());
  await q("insert into credit_ledger(user_id,type,reason,delta,created_at) values($1,'purchase','Credit pack',1000,now()-interval '90 days')",[uid]);
  assert.equal((await client.syncAccountNotifs(uid)).length,0);
  assert.equal((await inbox()).length,4);
});
await tests('I05','Empty and obsolete cloud writes cannot erase receipts, read or clear flags',async () => {
  await fourActions();
  const cloud=client.getLocalNotifState(uid);
  await q('insert into user_notifications(user_id,read_ids,cleared_ids,items,bonus_seen,usage_period) values($1,$2,$3,$4,55,$5)',[uid,[cloud.items[0].id],[cloud.items[1].id],JSON.stringify(cloud.items),iso(start)]);
  await q("update user_notifications set items='[]',read_ids='{}',cleared_ids='{}',bonus_seen=1,usage_period=null where user_id=$1",[uid]);
  const after=await one('select * from user_notifications where user_id=$1',[uid]);
  assert.equal(after.items.length,4);
  assert.deepEqual(after.read_ids,[cloud.items[0].id]);
  assert.deepEqual(after.cleared_ids,[cloud.items[1].id]);
  assert.equal(after.bonus_seen,55);
  assert.equal(after.usage_period,iso(start));
});

// Roles, account deletion dependencies, prior orders and storage downgrade behavior.
await tests('K01','Authenticated users read only their own ledger, can clear their own inbox and cannot grant credits',async ()=>{
  await createUser('plus',{bonus:5});
  const first=uid;
  await createUser('pro',{bonus:25});
  await q("select set_config('request.jwt.claim.sub',$1,false)",[uid]);
  await q("set role authenticated");
  try {
    const entries=await q('select user_id,delta from credit_ledger');
    assert.deepEqual(entries,[{user_id:uid,delta:25}]);
    assert.equal(await scalar("select count(*)::int from subscriptions where user_id=$1",[first]),0);
    await q("insert into user_notifications(user_id,read_ids) values($1,'{a}')",[uid]);
    await q("update user_notifications set cleared_ids='{a}' where user_id=$1",[uid]);
    assert.deepEqual(await scalar('select cleared_ids from user_notifications where user_id=$1',[uid]),['a']);
    await assert.rejects(q("insert into user_notifications(user_id,read_ids) values($1,'{b}')",[first]),/row-level security/);
    await assert.rejects(q("insert into usage_logs(user_id,credits_cost,action,usage_id) values($1,20,'chat',gen_random_uuid())",[uid]),/row-level security/);
    await q("insert into usage_logs(user_id,credits_cost,action,model,usage_id) values($1,0,'chat','__partial__',gen_random_uuid())",[uid]);
    await assert.rejects(q('select get_user_credits($1)',[first]),/permission denied/);
    await assert.rejects(q('select reserve_credits($1,gen_random_uuid(),1)',[first]),/permission denied/);
    await assert.rejects(q("select billing_note($1,'unsafe','No')",[first]),/permission denied/);
    for(const table of ['billing_events','credit_usage_allocations','subscription_checkouts','payment_reversals','plan_change_orders'])
      await assert.rejects(q('select * from '+table),/permission denied/);
  } finally {await q('reset role');}
  await q('set role service_role');
  try {
    assert.equal((await state()).tier,'pro');
    await assert.rejects(q("select billing_review_unchanged('direct',false,'refund','pi_none','partial',100,'x','y')"),/permission denied/);
  } finally {await q('reset role');}
});
await tests('K02','A downgrade preserves previously uploaded book files, only further over-quota writes are refused',async()=>{
  await createUser('pro');
  const store=(suffix,bytes)=>q("insert into storage.objects(bucket_id,name,metadata) values('book-media',$1,jsonb_build_object('size',$2::bigint))",[uid+'/'+suffix,bytes]);
  await store('book/illustration.png',2*1024**3);
  await change('plus');
  movePeriod('plus');
  await invoice(true);
  assert.equal((await balance()).tier,'plus');
  await assert.rejects(store('book/new.png',2),/STORAGE_QUOTA_EXCEEDED/);
  assert.equal(await scalar("select count(*)::int from storage.objects where name like $1",[uid+'/%']),1);
  await q("delete from storage.objects where name like $1",[uid+'/%']);
  await store('book/tiny.png',128);
  assert.equal(await scalar("select count(*)::int from storage.objects where name like $1",[uid+'/%']),1);
});
await tests('K03','Existing account-removal order clears allocations and holds while detaching reversal evidence',async () => {
  await createUser('free',{priorFreeUsed:287});
  await checkout('plus');
  markPaid();
  await complete();
  await chargePack('plus');
  await refund();
  const pi=session.payment_intent;
  await reserve(100);
  await q("insert into user_notifications(user_id) values($1)",[uid]);
  await q("select billing_note($1,'qa:delete','Before deletion')",[uid]);
  for (const table of ['usage_logs','user_settings','bonus_credits','credit_pack_purchases']) {
    await q('delete from '+table+' where user_id=$1',[uid]);
  }
  await q('delete from auth.users where id=$1',[uid]);
  for (const table of ['credit_usage_allocations','subscription_checkouts','credit_reservations','plan_change_orders','subscriptions','credit_ledger','user_notifications']) {
    assert.equal(await scalar('select count(*)::int from '+table+' where user_id=$1',[uid]),0);
  }
  assert.equal((await reversal(pi)).user_id,null);
  assert.equal((await reversal(pi)).debited_credits,1000);
});
await tests('K04','The 050 upgrade accepts only uniquely scoped existing refund evidence and is replay-safe',async () => {
  await createUser('plus');
  await change('pro');
  markPaid();
  movePeriod('plus');
  refundStatus='pending';
  await complete();
  const pi=session.payment_intent;
  await q("delete from payment_reversals where payment_intent=$1",[pi]);
  await db.exec(read('sql/050_payment_reversals.sql'));
  await db.exec(read('sql/050_payment_reversals.sql'));
  const record=await reversal(pi);
  assert.equal(record.funds_status,'pending');
  assert.equal(record.entitlement,'waiting');
  assert.equal(record.result_code,'imported_048');
  assert.equal((await order()).status,'refund_required');
  assert.equal(writes('/v1/refunds').length,1);
  assert.equal((await notes()).length,0);
});

await tests('H01','Reopening during a pending refund blocks only another top-up, never Stop renewal',async()=>{
  await createUser('plus');
  await change('pro');
  markPaid();
  session.amount_total-=50;
  refundStatus='pending';
  await complete();
  const pending=await plan();
  assert.equal(pending.upgrade.status,'refund_required');
  assert.equal(pending.upgrade.refund_status,'pending');
  assert.equal(pending.capabilities.fixed_upgrade,false);
  assert.ok(pending.capabilities.upgrade_blockers.includes('upgrade_refund_unresolved'));
  await change('pro',409);
  assert.equal(writes('/v1/checkout/sessions').length,1);
  assert.equal((await change('free')).state.pending.target,'free');
  assert.equal(writes('/v1/refunds').length,1);
});
await tests('H02','Retry after a remote refund cannot reapply Pro or create a second refund',async()=>{
  await createUser('plus');
  await change('pro');
  markPaid();
  fault('POST','/v1/subscriptions/sub_local');
  await complete(500);
  assert.equal((await order()).status,'paid');
  chargeState={id:'ch_local',payment_intent:session.payment_intent,refunded:true,amount_refunded:session.amount_total,paid:true};
  await reconcile();
  assert.equal(writes('/v1/subscriptions/sub_local').length,1);
  await refund();
  await reconcile();
  await complete();
  assert.equal((await order()).status,'refunded');
  assert.equal((await balance()).tier,'plus');
  assert.equal(writes('/v1/refunds').length,0);
  assert.equal((await notes()).length,1);
});
await tests('H03','A changed period end alone invalidates the original top-up',async()=>{
  await createUser('plus');
  await change('pro');
  markPaid();
  currentItem().current_period_end+=3600;
  await complete();
  assert.equal(writes('/v1/subscriptions/sub_local').length,0);
  assert.equal(writes('/v1/refunds').length,1);
  assert.equal((await balance()).tier,'plus');
});
await tests('H04','The standard Plus invoice must be paid before a USD 20 Checkout can be opened',async()=>{
  await createUser('plus');
  invoiceOverride={status:'open',amount_remaining:999};
  await change('pro',409);
  assert.equal(writes().length,0);
  await change('free');
  assert.equal((await plan()).pending.target,'free');
});
await tests('H05','Missing price mapping suspends sales but a confirmed owner can stop or resume renewal',async()=>{
  await createUser('plus');
  setPrice('unknown');
  await subscriptionEvent();
  const current=await plan();
  assert.equal(current.tier,'free');
  assert.ok(current.payment_attention);
  await change('pro',409);
  await change('free');
  assert.equal((await plan()).pending.target,'free');
  await undo();
  assert.equal((await plan()).pending,null);
  assert.equal((await notes()).length,2);
  assert.equal(writes('/v1/refunds').length,0);
});
await tests('H06','A webhook racing the refund read-back cannot send a second downgrade receipt',async()=>{
  await createUser('plus');
  await upgrade();
  setPrice('plus');
  await subscriptionEvent(500);
  assert.equal((await balance()).tier,'pro');
  assert.equal((await notes()).length,1);
  await refund();
  await subscriptionEvent();
  assert.equal((await balance()).tier,'plus');
  assert.equal((await order()).status,'reversed');
  assert.equal((await notes()).length,2);
  assert.match((await notes())[0],/refunded/);
});
await tests('H07','Cancellation and undo recover a lost response by checking the same subscription',async()=>{
  await createUser('pro');
  fault('POST','/v1/subscriptions/sub_local');
  fail.afterCommit=true;
  await change('free');
  assert.equal((await plan()).pending.target,'free');
  fault('POST','/v1/subscriptions/sub_local');
  fail.afterCommit=true;
  await undo();
  await subscriptionEvent();
  assert.equal((await plan()).pending,null);
  assert.equal((await notes()).length,2);
  assert.equal(writes('/v1/subscriptions/sub_local').length,2);
});
await tests('H08','A price notification repairs a missed local paid upgrade only after rechecking the charge',async()=>{
  await createUser('plus');
  await change('pro');
  markPaid();
  fault('POST','/rest/v1/rpc/billing_apply_upgrade');
  await complete(500);
  assert.equal((await order()).status,'paid');
  fault('GET','/v1/payment_intents/'+session.payment_intent);
  await subscriptionEvent(500);
  ensureFaultUsed();
  assert.equal((await balance()).tier,'plus');
  await subscriptionEvent();
  await complete();
  assert.equal((await order()).status,'applied');
  assert.equal((await balance()).tier,'pro');
  assert.equal((await notes()).length,1);
});
await tests('H09','An expired paid-through date does not reopen Checkout or allow buying packs',async()=>{
  await createUser('plus',{...oldPeriod,bonus:0,pack:0});
  await q("update subscriptions set paid_through=current_period_end,paid_invoice_id='in_expired' where user_id=$1",[uid]);
  const current=await plan();
  assert.equal(current.tier,'free');
  assert.equal(current.can_start_subscription,false);
  assert.equal(current.payment_attention,true);
  await pack('plus','S',403);
  await subscriptionEvent();
  assert.equal((await balance()).tier,'free');
  assert.equal(writes().length,0);
});

await tests('H10','Lost downgrade and undo responses recover without changing an unrelated phase',async()=>{
  await createUser('pro');
  fault('POST','/v1/subscription_schedules/sched_local');
  fail.afterCommit=true;
  await change('plus');
  assert.equal((await plan()).pending.target,'plus');
  assert.equal(writes('/v1/subscription_schedules/sched_local/release').length,0);
  fault('POST','/v1/subscription_schedules/sched_local/release');
  fail.afterCommit=true;
  await undo();
  await subscriptionEvent();
  assert.equal((await notes()).length,2);
  assert.equal((await plan()).pending,null);
});
await tests('H11','Edited schedules must not be released by the undo action',async()=>{
  await createUser('pro');
  await change('plus');
  scheduleOverride={metadata:{plan_change_order:randomUUID()}};
  await send('billing/plan-change/undo',{},409);
  assert.equal(writes('/v1/subscription_schedules/sched_local/release').length,0);
  assert.equal((await order()).status,'scheduled');
  assert.equal((await notes()).length,1);
});
await tests('H12','Failed configuration only releases our verified empty schedule, leaving Pro unchanged',async()=>{
  await createUser('pro');
  fault('POST','/v1/subscription_schedules/sched_local',400);
  await change('plus',502);
  assert.equal(writes('/v1/subscription_schedules/sched_local/release').length,1);
  assert.equal((await order()).status,'canceled');
  assert.equal((await balance()).tier,'pro');
  assert.equal((await notes()).length,0);
  await change('plus');
  assert.equal((await plan()).pending.target,'plus');
});

await tests('A01','Registration cutoff, shared devices and account-only announcement flags',async()=>{
  const older='2026-10-01T00:00:00Z', newer='2026-12-18T00:00:00Z';
  const a=randomUUID(), b=randomUUID(), c=randomUUID();
  const updates=(id,date)=>client.listNotifs(id,date).filter(n=>n.type==='update');
  localStore.clear();
  const ids=client.ANNOUNCEMENTS.map(n=>n.id);
  for(const key of ['read','cleared','toasted'])
    localStorage.setItem('db_notif_'+key+'_v1',JSON.stringify(ids));
  assert.equal(updates(a,older).length,4);
  assert.equal(client.unreadCount(a,older),4);
  assert.equal(updates(b,'2026-10-03T16:00:00.000Z').length,2);
  assert.equal(updates(b,'2026-10-03T16:00:00.001Z').length,1);
  assert.equal(updates(undefined,older).length,0);
  assert.equal(updates(c,undefined).length,0);
  assert.equal(updates(c,'bad-date').length,0);
  assert.equal(client.takeAnnouncementToast(a,older).ownerId,a);
  assert.equal(client.takeAnnouncementToast(a,older),null);
  client.markRead(ids[0],a);
  client.clearNotif(ids[1],a);
  const snapshot=client.getLocalNotifState(a,older);
  assert.deepEqual(snapshot.read,[ids[0]]);
  assert.deepEqual(snapshot.cleared,[ids[1]]);
  client.markAllRead(a,older);
  assert.equal(client.unreadCount(a,older),0);
  assert.equal(client.unreadCount(b,older),4);
  assert.equal(client.takeAnnouncementToast(b,older).id,ids[0]);
  assert.equal(client.takeAnnouncementToast(c,newer),null);
  client.mergeRemoteNotifState({...snapshot,read:ids},c,newer);
  assert.deepEqual(updates(c,newer),[]);
  assert.deepEqual(client.getLocalNotifState(c,newer).read,[]);
  assert.deepEqual(client.getLocalNotifState(c,newer).cleared,[]);
  const allRead=client.getLocalNotifState(a,older);
  localStore.clear();
  client.mergeRemoteNotifState(snapshot,a,older);
  assert.equal(client.unreadCount(a,older),2);
  assert.equal(client.takeAnnouncementToast(a,older).id,ids[2]);
  localStore.clear();
  client.mergeRemoteNotifState(allRead,a,older);
  assert.equal(client.takeAnnouncementToast(a,older),null);
  assert.equal(client.unreadCount(b,older),4);
  localStore.clear();
});

// Optional multi-step product checks. Only replace the test account's price IDs and
// session prefix in the read-only audit. No external network calls or real accounts.
if (process.argv.includes('--staging-cycle')) {
  const audit = read('sql/_audit/billing_staging_cycle.sql')
    .replaceAll('price_1TgRkHFqmNp5yslBaez0dGoc', 'price_plus')
    .replaceAll('price_1UfFu1FqmNp5yslBMcOzPCb4', 'price_pro')
    .replaceAll('cs_test_', 'cs_fake_');
  const snapshot = async () => {
    const rows = (await q(audit)).filter(r => r.sub_tail === sub.id.slice(-6));
    assert.equal(rows.length, 1, 'one checkout for this test subscription');
    return rows[0];
  };
  for (const repeat of [false,true]) {
    await tests(repeat ? 'L02' : 'L01', 'Free through paid Plus, Pro and next Plus, then ' +
      (repeat ? 'a second upgrade' : 'stop and end'), async () => {
      const carried = repeat ? 213 : 500;
      const purchased = repeat ? 1000 : 0;
      await createUser('free',{priorFreeUsed:500-carried});
      // Auth creation differs from first_seen_at, checkout, and public news dates.
      const registration = repeat ? '2026-06-01T16:30:00Z' : '2026-12-15T14:10:00Z';
      await q('update auth.users set created_at=$2 where id=$1',[uid,registration]);
      await checkout('plus');
      const open = (await q(audit)).find(r => r.checkout === 'open');
      assert.ok(open && !open.same_binding && !open.plan && !open.credits);
      assert.equal(open.upgrade_attempts,null);
      assert.equal(open.renewal,null);
      assert.equal(open.registered_beijing,null);
      assert.equal(open.activated_beijing,null);
      assert.equal(open.earlier_subscription_receipts,null);
      assert.equal(open.upgrade,null);
      assert.equal(session.amount_total,1049);
      markPaid();
      await complete();
      await complete();
      const first = await snapshot();
      assert.ok(first.same_binding && first.plan.paid_to_end && !first.plan.issue);
      assert.equal(first.registered_beijing,repeat ? '2026-06-02 00:30:00' : '2026-12-15 22:10:00');
      assert.equal(first.activated_beijing,await scalar(
        "select to_char(created_at at time zone 'Asia/Shanghai','YYYY-MM-DD HH24:MI:SS') from credit_ledger where user_id=$1 and type='subscription'",[uid]));
      assert.equal(Number(first.earlier_subscription_receipts),0);
      assert.deepEqual(await inbox(),['Welcome to Plus']);
      assert.deepEqual(await inbox(),['Welcome to Plus']);
      const personal = client.listNotifs(uid).filter(n=>n.id.startsWith('acct-'+uid+'-'));
      assert.deepEqual(personal.map(n=>n.title).sort(),['Free credits carried over','Welcome to Plus']);
      assert.ok(personal.find(n=>n.type==='bonus').preview.startsWith(String(carried)+' '));
      const other = client.listNotifs(randomUUID(),registration);
      assert.ok(other.every(n=>!n.id.startsWith('acct-')));
      assert.deepEqual(other.filter(n=>n.type==='update'),client.listNotifs(uid,registration).filter(n=>n.type==='update'));
      assert.equal(other.filter(n=>n.type==='update').length,repeat?4:0);
      assert.equal(first.checkout,'applied');
      assert.equal(Number(first.checkout_events),1);
      assert.equal(first.plan.tier,'plus');
      assert.equal(first.plan.invoice_plan,'plus');
      assert.equal(first.plan.downgrade,null);
      assert.equal(first.plan.upgrades_this_period,0);
      assert.equal(first.upgrade,null);
      const noOrders={orders:0,sessions:0,pending:0,paid_not_applied:0,canceled:0,failed:0,applied:0,reversals:0,receipts:0};
      assert.deepEqual(first.upgrade_attempts,noOrders);
      assert.deepEqual(first.credits,{available:1000+carried,allowance:1000,used:0,held:0,pack:0,bonus:carried,carryover_done:true});
      assert.deepEqual(first.receipts,{welcome:1,carryover_count:1,carried,plan_receipts:1});
      if (purchased) await chargePack('plus');
      await usage(17);
      const prior=await snapshot();
      await change('pro');
      const unpaid=await snapshot();
      assert.deepEqual(unpaid.upgrade_attempts,{...noOrders,orders:1,sessions:1,pending:1});
      assert.deepEqual(unpaid.credits,prior.credits);
      assert.deepEqual(unpaid.receipts,prior.receipts);
      assert.equal(unpaid.upgrade,null);
      if(repeat){
        session.status='expired';
        await event('checkout.session.expired',session);
        assert.deepEqual((await snapshot()).upgrade_attempts,{...noOrders,orders:1,sessions:1,canceled:1});
      }
      await upgrade();
      await complete();
      await subscriptionEvent();
      const pro = await snapshot();
      const attempts=repeat?2:1;
      assert.deepEqual(pro.upgrade_attempts,{...noOrders,orders:attempts,sessions:attempts,canceled:repeat?1:0,applied:1,receipts:1});
      assert.equal(session.amount_total,2100);
      assert.equal(pro.plan.end_beijing,first.plan.end_beijing);
      assert.ok(pro.plan.tier==='pro' && pro.plan.paid_to_end && pro.plan.invoice_plan==='plus');
      assert.equal(pro.plan.upgrades_this_period,1);
      assert.equal(pro.registered_beijing,first.registered_beijing);
      assert.equal(pro.activated_beijing,first.activated_beijing);
      assert.equal(pro.sub_tail,first.sub_tail);
      assert.deepEqual(pro.upgrade,{
        base_cents:2000,total_cents:2100,usd_exclusive:true,same_customer:true,sandbox_checkout:true,
        payment_linked:true,refund_flag:false,receipt:true,checkout_processed:true
      });
      assert.deepEqual(pro.credits,{...first.credits,allowance:5000,used:17,pack:purchased,available:4983+carried+purchased});
      assert.equal(pro.receipts.plan_receipts,2);
      await change('plus');
      await subscriptionEvent();
      const scheduled = await snapshot();
      assert.equal(scheduled.plan.scheduled,'downgrade_plus');
      assert.deepEqual(scheduled.plan.downgrade,{
        status:'scheduled',effective_beijing:first.plan.end_beijing,scheduled_receipt:true,
        release:null,switch_receipt:null,paid_event:null
      });
      assert.deepEqual(scheduled.upgrade,pro.upgrade);
      assert.deepEqual(scheduled.credits,pro.credits);
      assert.equal(scheduled.receipts.plan_receipts,3);
      movePeriod('plus',end);
      if (!repeat) {
        // A test clock may deliver the price change while the renewal is still a draft.
        invoiceOverride={status:'draft',amount_remaining:1049,amount_paid:0,total:1049};
        await subscriptionEvent();
        const historical=()=>scalar(`select count(*)::int from billing_events where object_id=$1
          and event_type='customer.subscription.updated' and state='review' and result_code='unconfirmed_invoice'`,[sub.id]);
        assert.equal(await historical(),1);
        const draft=await snapshot();
        assert.equal(draft.plan.end_beijing,scheduled.plan.end_beijing);
        assert.equal(draft.plan.scheduled,'downgrade_plus');
        assert.deepEqual(draft.plan.downgrade,scheduled.plan.downgrade);
        assert.deepEqual(draft.receipts,scheduled.receipts);
        assert.equal(writes('/v1/subscription_schedules/sched_local/release').length,0);
        invoiceOverride={status:'paid',amount_remaining:0,amount_paid:1049,total:1049};
        // The original endpoint only received invoice.payment_succeeded. This alone
        // recovers coverage. Keep the original review record for the audit trail.
        await event('invoice.payment_succeeded',subscriptionInvoice());
        const settled=await snapshot();
        assert.ok(settled.plan.paid_to_end && !settled.plan.issue && settled.plan.tier==='plus');
        assert.equal(settled.plan.downgrade.release,'released');
        assert.equal(settled.receipts.plan_receipts,4);
        assert.equal(await historical(),1);
      }
      await event('invoice.paid',subscriptionInvoice());
      if (!repeat) {
        await event('invoice.paid',subscriptionInvoice());
        await event('invoice.payment_succeeded',subscriptionInvoice());
      }
      await subscriptionEvent();
      const renewed = await snapshot();
      assert.deepEqual(renewed.upgrade_attempts,noOrders);
      assert.ok(renewed.plan.tier==='plus' && renewed.plan.paid_to_end && !renewed.plan.issue);
      assert.equal(renewed.plan.scheduled,null);
      assert.equal(renewed.plan.start_beijing,first.plan.end_beijing);
      assert.deepEqual(renewed.plan.downgrade,{
        status:'applied',effective_beijing:first.plan.end_beijing,scheduled_receipt:true,
        release:'released',switch_receipt:true,paid_event:true
      });
      assert.notEqual(renewed.plan.end_beijing,first.plan.end_beijing);
      assert.equal(renewed.plan.upgrades_this_period,0);
      assert.equal(renewed.upgrade,null);
      assert.equal(renewed.receipts.plan_receipts,4);
      assert.equal(writes('/v1/subscription_schedules/sched_local/release').length,1);
      const expectedNotices=['Change to Plus scheduled','Switched to Plus','Switched to Pro','Welcome to Plus'];
      if (purchased) expectedNotices.push('Credit pack added');
      assert.deepEqual((await inbox()).sort(),expectedNotices.sort());
      assert.deepEqual(renewed.credits,{...first.credits,pack:purchased,available:1000+carried+purchased});
      const source=await ledger();
      const unchanged=JSON.stringify(source);
      const historyRows=client.creditHistoryRows(source,{
        tier:'plus',monthly:1000,periodStart:iso(end),used:0,bonus:carried,pack:purchased
      });
      assert.equal(JSON.stringify(source),unchanged);
      assert.deepEqual(historyRows.slice(0,3).map(r=>[r.book,r.delta,r.balance]),[
        ['Switched to Plus',0,1000+carried+purchased],
        ['Monthly credits · Plus',1000,1000+carried+purchased],
        ['Unused Pro credits reset',-4983,carried+purchased]
      ]);
      assert.equal(historyRows[1].created_at,historyRows[0].created_at);
      assert.equal(Date.parse(historyRows[1].periodStart),end*1000);
      if (repeat) {
        // Use a timestamp inside the new simulated cycle, independent of the host clock.
        await usage(23,end+60);
        assert.equal((await snapshot()).credits.used,23);
        await upgrade();
        await subscriptionEvent();
        const again = await snapshot();
        assert.equal(again.plan.tier,'pro');
        assert.equal(again.plan.upgrades_this_period,1);
        assert.deepEqual(again.upgrade,pro.upgrade);
        assert.equal(again.plan.end_beijing,renewed.plan.end_beijing);
        assert.equal(again.credits.used,23);
        assert.equal(again.credits.available,5000-23+carried+purchased);
        assert.equal(again.receipts.plan_receipts,5);
        assert.equal(again.receipts.carryover_count,1);
      } else {
        await change('free');
        await subscriptionEvent();
        const stopping = await snapshot();
        assert.ok(stopping.plan.stop && stopping.plan.scheduled==='cancel');
        assert.deepEqual(stopping.plan.downgrade,renewed.plan.downgrade);
        assert.deepEqual(stopping.credits,renewed.credits);
        assert.equal(stopping.receipts.plan_receipts,5);
        sub.status='canceled';
        await event('customer.subscription.deleted',sub);
        await event('customer.subscription.deleted',sub);
        const ended=await snapshot();
        assert.equal(ended.plan.tier,'free');
        assert.equal(ended.plan.status,'canceled');
        assert.equal(ended.credits.available,carried);
        assert.equal(ended.receipts.plan_receipts,6);
        assert.equal(ended.receipts.carryover_count,1);
        assert.equal(ended.receipts.welcome,1);
        // After a transfer, 500 "used" retires the starter allowance. No usage
        // warning should appear before or after a cold device reads the ledger.
        const free = await balance();
        assert.equal(free.credits_used,500);
        const afterEnd = await ledger();
        const transfer = afterEnd.find(r=>r.reason==='Free credits carried over');
        const bogus = { id:'usage90-'+uid+'-'+free.period_start, ownerId:uid, type:'usage',
          title:'Free credits almost used up', ts:Date.parse(transfer.created_at)+3600000,
          preview:"You've used 100% of your free credits. Check your remaining credits in My Account." };
        const snapshotFromOldDevice = {read:[],cleared:[],items:[bogus],bonusSeen:500,usagePeriod:free.period_start};
        for(const cloudFirst of [false,true]){
          resetDevice();
          if(cloudFirst) client.mergeRemoteNotifState(snapshotFromOldDevice,uid);
          assert.deepEqual(client.syncDerivedNotifs(free,uid),[]);
          assert.deepEqual(await client.syncAccountNotifs(uid,free),[]);
          client.mergeRemoteNotifState(snapshotFromOldDevice,uid);
          assert.deepEqual(await client.syncAccountNotifs(uid,free),[]);
          const visible=client.listNotifs(uid);
          assert.equal(visible.filter(n=>n.type==='usage').length,0);
          assert.deepEqual(client.creditMeter(uid,free),{used:500-carried,bonus:0});
          assert.deepEqual(client.creditMeter(randomUUID(),free),{used:null,bonus:carried});
          assert.equal(visible.filter(n=>n.title==='Subscription ended').length,1);
          assert.equal(visible.filter(n=>n.title==='Renewal canceled').length,1);
          assert.equal(visible.filter(n=>n.type==='billing').length,6);
          client.clearNotif(visible.find(n=>n.title==='Free credits carried over').id);
          assert.deepEqual(client.creditMeter(uid,free),{used:500-carried,bonus:0});
          assert.equal(client.listNotifs(uid).filter(n=>n.type==='usage').length,0);
        }
        // Don't hide a real Free usage warning from before the transfer.
        const earlier={...bogus,ts:Date.parse(transfer.created_at)-10000};
        client.mergeRemoteNotifState({...snapshotFromOldDevice,items:[earlier]},uid);
        assert.equal(client.listNotifs(uid).filter(n=>n.type==='usage').length,1);
        assert.deepEqual(await ledger(),afterEnd);
        const closed=client.creditHistoryRows(await ledger(),{
          tier:'free',monthly:500,periodStart:'',used:500,bonus:carried,pack:0
        });
        assert.equal(closed[0].balance,carried);
        assert.equal(closed.filter(r=>r.periodStart===historyRows[1].periodStart).length,1);
        assert.equal(closed.find(r=>r.book==='Switched to Plus')?.balance,1000+carried);
      }
      assert.equal(writes('/v1/refunds').length,0);
      return repeat ? 'second upgrade retains 23 used, 213 bonus and 1000 pack' : 'six confirmations, Free retains 500 bonus';
    });
  }
  await tests('L03','One simulated signed update restores legacy Plus coverage, retries do not duplicate Pro credits',async()=>{
    await createUser('plus',{pack:21136,bonus:213});
    await upgrade();
    // Model the original paid upgrade created before 048. Test only, in a disposable DB.
    await q('update subscriptions set paid_invoice_id=null,paid_invoice_price_id=null,paid_through=null where user_id=$1',[uid]);
    const before = await ledger(), priorWrites = writes().length;
    assert.equal(await dbTotal(),26349);
    await subscriptionEvent();
    const first=await subRow();
    assert.ok(first.paid_through && first.current_period_end);
    assert.equal(first.paid_invoice_id,subscriptionInvoice().id);
    assert.equal(first.paid_through.getTime(),first.current_period_end.getTime());
    assert.equal(first.tier,'pro');
    assert.deepEqual(await ledger(),before);
    await subscriptionEvent();
    await event('invoice.paid',subscriptionInvoice());
    const current=await subRow();
    assert.equal(current.paid_invoice_id,subscriptionInvoice().id);
    assert.equal(current.paid_invoice_price_id,'price_plus');
    assert.equal(+current.paid_through,+current.current_period_end);
    assert.equal(current.tier,'pro');
    assert.equal(current.billing_issue,null);
    assert.equal(await dbTotal(),26349);
    assert.equal(writes().length,priorWrites);
    assert.deepEqual(await ledger(),before);
  });
  await tests('L04','Pro renewal after a top-up, clock-advanced failed attempt, recovery and late failure',async()=>{
    await createUser('free',{priorFreeUsed:0});
    await checkout('plus');
    markPaid();
    await complete();
    await usage(11);
    await chargePack('plus','M');
    await chargePack('plus','L');
    await upgrade();
    await chargePack('pro','S');
    await chargePack('pro','M');
    assert.deepEqual(walletSummary(await balance()),[4989,500,24000,29489]);
    const at=currentItem().current_period_end;
    const previous=await subRow(),receipts=await notes(),before=writes().length;
    assert.equal(previous.paid_invoice_price_id,'price_plus');
    assert.equal(receipts.length,2);
    movePeriod('pro',at);
    invoiceOverride={status:'paid',amount_remaining:0,amount_paid:3149,total:3149};
    const first=subscriptionInvoice();
    assert.equal(first.lines.data[0].amount,2999);
    await event('invoice.payment_succeeded',first);
    await subscriptionEvent();
    await event('invoice.paid',first);
    await event('invoice.payment_succeeded',first);
    const renewed=await subRow(),rows=await ledger();
    const paidCycle=await snapshot();
    assert.equal(paidCycle.renewal.observed_end_beijing,paidCycle.plan.end_beijing);
    assert.equal(paidCycle.renewal.paid_through_beijing,paidCycle.plan.end_beijing);
    assert.equal(paidCycle.renewal.observed_ahead,false);
    assert.equal(paidCycle.renewal.paid_event,true);
    assert.equal(paidCycle.renewal.monthly_grants,1);
    assert.equal(paidCycle.renewal.monthly_total,5000);
    assert.equal(renewed.paid_invoice_price_id,'price_pro');
    assert.equal(renewed.paid_invoice_id,first.id);
    assert.equal(+renewed.current_period_start,+previous.current_period_end);
    assert.deepEqual(walletSummary(await balance()),[5000,500,24000,29500]);
    assert.deepEqual(rows.filter(r=>r.type==='monthly'&&r.reason==='Unused Pro credits reset').map(r=>r.delta),[-4989]);
    assert.deepEqual(rows.filter(r=>r.type==='monthly'&&r.reason==='Monthly credits · Pro').map(r=>r.delta),[5000]);

    // Stripe has advanced again, PostgreSQL is still before the paid-through
    // date. Keep only the old paid entitlement and never issue a second grant.
    movePeriod('pro',currentItem().current_period_end);
    sub.status='past_due';
    invoiceOverride={status:'open',amount_remaining:3149,amount_paid:0,total:3149};
    const failed=subscriptionInvoice();
    await event('invoice.payment_failed',failed);
    await subscriptionEvent();
    assert.ok((await plan()).payment_attention);
    assert.equal((await plan()).can_start_subscription,false);
    const unpaid=await subRow();
    const pendingCycle=await snapshot();
    assert.equal(pendingCycle.renewal.stripe_status,'past_due');
    assert.equal(pendingCycle.renewal.observed_ahead,true);
    assert.equal(pendingCycle.renewal.paid_through_beijing,paidCycle.plan.end_beijing);
    assert.equal(pendingCycle.renewal.monthly_grants,1);
    assert.equal(unpaid.paid_invoice_id,first.id);
    assert.equal(+unpaid.paid_through,+renewed.paid_through);
    assert.deepEqual(await ledger(),rows);
    assert.equal(await dbTotal(),29500);
    sub.status='active';
    invoiceOverride={status:'paid',amount_remaining:0,amount_paid:3149,total:3149};
    const recovered=subscriptionInvoice();
    assert.equal(recovered.id,failed.id);
    await event('invoice.paid',recovered);
    await event('invoice.payment_succeeded',recovered);
    await subscriptionEvent();
    const settled=await ledger();
    await event('invoice.payment_failed',failed,200,'evt_late_'+uid);
    const paidAgain=await snapshot();
    assert.equal(paidAgain.plan.start_beijing,paidCycle.plan.end_beijing);
    assert.equal(paidAgain.renewal.paid_through_beijing,pendingCycle.renewal.observed_end_beijing);
    assert.equal(paidAgain.renewal.stripe_status,'active');
    assert.equal(paidAgain.renewal.observed_ahead,false);
    assert.equal(paidAgain.renewal.monthly_grants,1);
    assert.equal(paidAgain.renewal.monthly_total,5000);
    assert.equal((await subRow()).paid_invoice_id,failed.id);
    assert.equal((await plan()).payment_attention,false);
    assert.equal(+(await subRow()).current_period_start,+renewed.current_period_end);
    assert.deepEqual(walletSummary(await balance()),[5000,500,24000,29500]);
    assert.deepEqual(settled.filter(r=>r.type==='monthly'&&r.reason==='Monthly credits · Pro').map(r=>r.delta),[5000,5000]);
    assert.deepEqual(await ledger(),settled);
    assert.deepEqual(await notes(),receipts);
    assert.equal(writes().length,before);
  });
  await tests('L05','Expired paid proof with failed Pro renewal only allows permanent funds until the same invoice is paid',async()=>{
    await createUser('pro',{...oldPeriod,bonus:500,pack:24000});
    await q("update subscriptions set paid_invoice_id='in_prior',paid_invoice_price_id='price_pro',paid_through=current_period_end where user_id=$1",[uid]);
    movePeriod('pro',oldPeriod.ends);
    sub.status='past_due';
    const failed=subscriptionInvoice();
    await event('invoice.payment_failed',failed);
    await subscriptionEvent();
    assert.equal((await balance()).tier,'free');
    assert.equal(await dbTotal(),24500);
    assert.equal((await plan()).payment_attention,true);
    assert.equal((await plan()).can_start_subscription,false);
    assert.equal((await ledger()).filter(r=>r.type==='monthly'&&r.delta>0).length,0);
    sub.status='active';
    await event('invoice.payment_succeeded',subscriptionInvoice());
    await event('invoice.paid',subscriptionInvoice());
    const after=await ledger();
    await event('invoice.payment_failed',failed,200,'evt_after_recovery_'+uid);
    assert.equal((await subRow()).paid_invoice_id,failed.id);
    assert.equal((await plan()).payment_attention,false);
    assert.deepEqual(walletSummary(await balance()),[5000,500,24000,29500]);
    assert.deepEqual(after.filter(r=>r.type==='monthly'&&r.delta>0).map(r=>r.delta),[5000]);
    assert.deepEqual(await ledger(),after);
    assert.equal(writes().length,0);
  });
}

// Browser exercises dist/ and calls the same local Worker and PostgreSQL harness.

// D04 and M04 check paid navigation. S15 checks duplicate notices saved on return.
if (process.env.QA_PLAYWRIGHT) {
  const { chromium, webkit } = createRequire(import.meta.url)(process.env.QA_PLAYWRIGHT);
  const launchBrowser = () => process.env.QA_WEBKIT
    ? webkit.launch({ executablePath: process.env.QA_WEBKIT, headless: true })
    : chromium.launch({ executablePath: process.env.QA_CHROME, headless: true });
  let browser = await launchBrowser();
  const shots = process.argv.includes('--screenshots')
    ? (await import('node:fs')).mkdtempSync(join((await import('node:os')).tmpdir(), 'account-ui-')) : null;
  if (shots) out('Account screenshots',shots);
  async function capture(el,name) {
    if (!shots) return;
    await el.evaluate(e=>e.scrollIntoView({block:'center',behavior:'instant'}));
    await el.screenshot({path:join(shots,name+'.png'),animations:'disabled'});
  }
  // The dialog scales from 0.96 to 1 during entry. Measure the final layout
  // without rounding away real half-pixel gaps or disabling toast animations.
  const waitForDialogSize = locator => locator.evaluate(async element => {
    const dialog=element.closest('.scale-in');
    if(dialog) await Promise.allSettled(dialog.getAnimations()
      .filter(a=>a.animationName==='scaleIn'&&a.playState==='running').map(a=>a.finished));
  });
  // Use the control's hit box and the inside of the card border at every width.
  const panelBottomGap = control => control.evaluate(el=>{
    const panel=el.closest('.content-panel');
    const innerBottom=panel.getBoundingClientRect().bottom-parseFloat(getComputedStyle(panel).borderBottomWidth);
    return innerBottom-el.getBoundingClientRect().bottom;
  });
  async function checkPackPreview(packs, target, label) {
    await waitForDialogSize(packs);
    const status = packs.locator('.pack-preview-status');
    await status.waitFor();
    assert.equal(await status.innerText(),label);
    assert.equal(await panelBottomGap(status),16);
    assert.equal(await packs.locator('button, a').count(),0);
    const cards=await packs.locator('.manage-pack-card').allTextContents();
    const expected=target==='free'?[]:client.CREDIT_PACKS[target].map(p=>
      p.credits.toLocaleString('en-US')+' credits'+client.formatUsd(p.priceCents));
    assert.deepEqual(cards,expected);
    if(target==='free') {
      await packs.getByText('Credit packs are available on Plus and Pro.',{exact:true}).waitFor();
      assert.equal(await packs.getByRole('heading',{name:'Credit Packs',exact:true}).isVisible(),true);
    }
    const layout=await status.evaluate(async el=>{
      // The dialog scales from 96% to 100% on first open. Measure its settled bounds.
      const dialog=el.closest('.scale-in');
      if (dialog) await Promise.all(dialog.getAnimations().map(animation=>animation.finished));
      const bounds=e=>e.getBoundingClientRect();
      const control=bounds(el);
      const card=bounds(el.previousElementSibling.firstElementChild);
      const panel=el.closest('.account-offer-panel');
      const text=document.createRange();
      text.selectNodeContents(el);
      const subscription=panel.querySelector('.manage-subscription');
      const planCard=bounds(subscription.querySelector('.manage-plan-card'));
      const planAction=bounds(subscription.querySelector('.plan-action'));
      return [bounds(panel).height,card.height,control.height,control.top-card.bottom,
        planCard.height,planAction.height,planAction.top-planCard.bottom,bounds(el.parentElement).top-bounds(subscription).bottom,
        panel.scrollHeight<=panel.clientHeight+1 && panel.scrollWidth<=panel.clientWidth+1,control.width===bounds(el.parentElement).width,
        text.getClientRects().length,el.scrollWidth<=el.clientWidth+1 && el.scrollHeight<=el.clientHeight+1];
    });
    assert.deepEqual(layout,[315,68,33,9.5,68,33,9.5,12,true,true,1,true]);
    await status.evaluate(el=>el.click());
  }
  const inBrowser = async (width, tier, body, keepUser=false) => {
    if (!keepUser) await createUser(tier, { priorFreeUsed: tier === 'free' ? 100 : 500 });
    const page = await browser.newPage({ viewport: { width, height: width > 600 ? 900 : 844 }, isMobile: width < 600, hasTouch: width < 600, timezoneId: 'Asia/Shanghai', locale: 'en-US', serviceWorkers: 'block' });
    page.setDefaultTimeout(5000);
    const errs = [], seen = [];
    page.on('pageerror', e => errs.push(e.message));
    const user = { id: uid, email: 'fixture@example.invalid', created_at:'2026-12-18T00:00:00Z', app_metadata: {}, user_metadata: { name: 'Reader' }, identities: [], aud: 'authenticated' };
    const cfg = { deliveryChecks:true, supabaseUrl: 'https://fixture.supabase.test', supabaseAnonKey: 'fixture', stripePlusPriceId: 'price_plus', stripeProPriceId: 'price_pro' };
    for (const name of ['Plus', 'Pro'])
      for (const size of ['S', 'M', 'L'])
        cfg['stripePack' + name + size + 'PriceId'] = 'price_' + name.toLowerCase() + '_' + size;
    await page.addInitScript(user => {
      // Record every rendered toast, including those that vanished before an assertion.
      window.toastHistory=[];
      let last;
      new MutationObserver(()=>{
        const title=document.querySelector('button[aria-live="polite"] > span > span')?.textContent;
        if(title && title!==last) window.toastHistory.push(title);
        last=title;
      }).observe(document,{childList:true,subtree:true,characterData:true});
      localStorage.setItem('supabase_url', 'https://fixture.supabase.test');
      localStorage.setItem('supabase_anon_key', 'fixture');
      localStorage.setItem('sb-fixture-auth-token', JSON.stringify({ access_token: 'fixture.token.local', refresh_token: 'fixture', token_type: 'bearer', expires_at: Math.floor(Date.now() / 1000) + 3600, expires_in: 3600, user }));
      localStorage.setItem('db_has_account', '1');
    }, user);
    await page.route('**/*', async (route) => {
      const req = route.request(), url = new URL(req.url()), p = url.pathname;
      try {
        if (url.hostname === 'fixture.supabase.test') {
          if (p.startsWith('/storage/v1/')) return route.fulfill({status:404,json:{error:'No fixture avatar'}});
          if (p === '/auth/v1/user')
            return route.fulfill({ json: user });
          if (p === '/rest/v1/credit_ledger' || p === '/rest/v1/usage_logs') {
            const usage = p === '/rest/v1/usage_logs';
            assert.equal(req.method(), 'GET', 'account screens must not send client debits');
            assert.equal(url.searchParams.get('select'), usage
              ? 'id::text,action,credits_cost,created_at,book_title,model,session_id'
              : 'id::text,delta,type,reason,created_at');
            assert.equal(url.searchParams.get('user_id'),'eq.'+uid);
            assert.equal(url.searchParams.get('order'),'created_at.desc,id.desc');
            let rows=usage ? await q('select id::text as id, action, credits_cost, to_json(created_at) created_at, book_title, model, session_id from usage_logs where user_id=$1 order by usage_logs.created_at desc,usage_logs.id desc',[uid]) : await ledger();
            const cursor=url.searchParams.get('or');
            if(cursor){
              const m=/^\(created_at\.lt\.(.+),and\(created_at\.eq\.(.+),id\.lt\.(\d+)\)\)$/.exec(cursor);
              assert.ok(m);
              assert.equal(m[1],m[2]);
              const offset=rows.findIndex(r=>r.id===m[3] && r.created_at===m[1]);
              assert.ok(offset>=0);
              rows=rows.slice(offset+1);
            }
            seen.push({path:p,cursor,limit:Number(url.searchParams.get('limit'))});
            return route.fulfill({ json: rows.slice(0,Number(url.searchParams.get('limit'))) });
          }
          if(p==='/rest/v1/user_notifications') {
            if(req.method()==='POST'){
              const data=req.postDataJSON();
              assert.equal(data.user_id,uid);
              seen.push({path:p,method:'POST'});
              await q(`insert into user_notifications(user_id,read_ids,cleared_ids,items,bonus_seen,usage_period)
                values($1,$2,$3,$4,$5,$6) on conflict(user_id) do update set read_ids=excluded.read_ids,
                cleared_ids=excluded.cleared_ids,items=excluded.items,bonus_seen=excluded.bonus_seen,usage_period=excluded.usage_period`,
                [uid,data.read_ids,data.cleared_ids,JSON.stringify(data.items),data.bonus_seen,data.usage_period]);
              return route.fulfill({status:201,body:''});
            }
            assert.equal(url.searchParams.get('user_id'),'eq.'+uid);
            const rows=await q('select * from user_notifications where user_id=$1',[uid]);
            seen.push({path:p,method:'GET'});
            const object=req.headers().accept?.includes('object');
            if (object && !rows.length) return route.fulfill({status:406,json:{code:'PGRST116',details:'The result contains 0 rows'}});
            return route.fulfill({json:object ? rows[0] : rows});
          }
          return route.fulfill({ json: req.headers().accept?.includes('object') ? null : [] });
        }
        if (url.hostname === 'checkout.invalid')
          return route.fulfill({ contentType: 'text/html', body: 'Local simulated checkout' });
        if (url.hostname !== 'decodebook.test')
          return route.abort();
        if (p === '/api/config')
          return route.fulfill({ json: cfg });
        if (p.startsWith('/api/llm/') || req.headers()['x-db-usage-id']) throw new Error('unexpected generation during account flow');
        if (p === '/api/ref/code')
          return route.fulfill({ json: { code: 'abc123' } });
        if (/^\/api\/(billing\/|stripe\/|user\/tier)/.test(p)) {
          const payload = req.method() === 'POST' ? (req.postData() ? req.postDataJSON() : {}) : undefined;
          seen.push({ path: p, payload });
          const result = await send(p.slice(5), payload, null);
          return route.fulfill({ json: result.value, status: result.code });
        }
        if (p.startsWith('/api/'))
          return route.fulfill({ json: {} });
        const file = resolve(browserAssets, p === '/' ? 'index.html' : p.slice(1));
        if (!file.startsWith(browserAssets + '/'))
          return route.abort();
        const { existsSync, statSync } = await import('node:fs');
        return existsSync(file) && statSync(file).isFile() ? route.fulfill({ path: file }) : route.abort();
      }
      catch (e) {
        if (!page.isClosed())
          errs.push('fixture ' + p + ' ' + e.message);
        await route.abort().catch(() => { });
      }
    });
    const acct = page.getByRole('dialog', { name: 'My Account' }), panel = acct.locator('#manage-plan'), packs = panel.locator('#credit-packs');
    const radio = t => panel.locator('input[value="' + t + '"]'), choose = async (t) => {
      await radio(t).locator('..').click();
      assert.equal(await radio(t).isChecked(), true);
    };
    const action = panel.locator('.manage-subscription button.plan-action'), undoBtn = panel.getByRole('button', { name: 'Undo scheduled change' });
    const openAccount = async (query = '?auth=login', section = 'upgrade') => {
      await page.goto('https://decodebook.test/' + query, { waitUntil: 'domcontentloaded' });
      await page.getByRole('button', { name: /^my_account/i }).waitFor({ state: 'attached' });
      if (!query.includes('plan=return') && !query.includes('billing=return'))
        await page.evaluate(section => dispatchEvent(new CustomEvent('decodebook:open-account', { detail: { section } })), section);
      await panel.waitFor();
      await action.waitFor();
      await page.waitForFunction(t => !!document.querySelector('input[value="' + t + '"][aria-current="true"]'), tier);
      if (tier !== 'free')
        await acct.getByText('Billing & invoices', { exact: true }).waitFor();
      await page.waitForFunction(uid => localStorage.getItem('db_notif_ledger_cursor_v1_' + uid) !== null, uid);
    };
    const saved = () => page.evaluate(uid => ['db_notif_plan_v1_', 'db_notif_ledger_v1_'].flatMap(key => JSON.parse(localStorage.getItem(key + uid) || '[]')).filter(n => n.type === 'billing').map(n => n.title), uid);
    const awaitReceipt = title => page.waitForFunction(([uid, title]) => JSON.parse(localStorage.getItem('db_notif_ledger_v1_' + uid) || '[]').some(n => n.title === title), [uid, title]);
    try {
      const res = await body({ page, acct, panel, packs, radio, choose, action, undoBtn, openAccount, saved, awaitReceipt, seen });
      assert.deepEqual(errs, []);
      return res;
    }
    catch (e) {
      if (verbose)
        out('Diagnostic', errs, seen, (await page.locator('body').innerText().catch(() => '')).slice(0, 1600));
      throw e;
    }
    finally {
      await page.close();
    }
  };
  const assertHeading = async (panel,label,short=label,ends=end) => {
    const date=new Date(ends*1000).toLocaleDateString('en-US',{timeZone:'Asia/Shanghai',month:'short',day:'numeric',year:'numeric'});
    const el=panel.locator('time.manage-plan-date[aria-label="'+label+' '+date+'"]');
    await el.waitFor();
    await waitForDialogSize(el);
    const geometry=await el.evaluate(time=>{
      const b=el=>el.getBoundingClientRect();
      const row=time.parentElement, h=row.querySelector('h3'), box=row.nextElementSibling;
      return {text:time.innerText, compact:b(row).width<=282, font:getComputedStyle(time).fontSize,
        dimensions:[b(row).height,b(box).top-b(row).bottom,b(box).height],
        fit:b(h).right+7<=b(time).left && b(time).right<=b(row).right+0.5 &&
          Math.abs(b(h).top+b(h).height/2-b(time).top-b(time).height/2)<1 && b(time).height<=18};
    });
    assert.equal(geometry.text,(geometry.compact?short:label)+' '+date);
    assert.equal(geometry.font,geometry.compact?'9px':'10px');
    assert.deepEqual(geometry.dimensions,[18,12,315]);
    assert.ok(geometry.fit,JSON.stringify(geometry));
  };
  const planWrites = seen => seen.filter(entry=>entry.path.startsWith('/api/billing/plan-change'));
  const expectPortal = async (page,seen) => {
    await page.waitForURL('https://checkout.invalid/portal');
    assert.equal(seen.filter(r=>r.path==='/api/stripe/portal').length,1);
    assert.deepEqual(planWrites(seen),[]);
    assert.deepEqual(writes().map(r=>r.path),['/v1/billing_portal/sessions']);
    assert.equal((await subRow()).cancel_at_period_end,false);
    assert.deepEqual(await notes(),[]);
  };
  const pastDue = async () => {
    await createUser('pro',{bonus:500});
    await subscriptionEvent();
    movePeriod('pro',end);
    sub.status='past_due';
    await event('invoice.payment_failed',subscriptionInvoice());
  };
  try {
    await tests('PF01','Account spacing matches across widths and the billing link follows the billing profile',async()=>{
      for (const width of [320,440,639,640,1366]) await inBrowser(width,'free',async({page,acct,openAccount})=>{
        await openAccount('?auth=login','overview');
        const card=acct.locator('.content-panel').filter({has:page.getByLabel('Edit profile')});
        await waitForDialogSize(card);
        const billing=card.locator('.account-billing-link');
        assert.equal(await billing.count(),0);
        const measure=()=>card.evaluate(el=>{
          const rect=e=>e.getBoundingClientRect();
          const box=rect(el), profile=rect(el.firstElementChild);
          const avatar=rect(el.firstElementChild.querySelector('.rounded-full'));
          const buttons=el.querySelector('.grid'), linked=rect(buttons), label=rect(buttons.previousElementSibling);
          const signOut=rect(el.querySelector('.account-action')), reset=rect(el.querySelector('[aria-live="polite"] button'));
          return {
            panel:box.height, avatar:[avatar.width,avatar.height], headingGap:label.top-profile.bottom,
            linked:linked.height, signOutGap:signOut.top-linked.bottom, signOut:signOut.height,
            resetGap:reset.top-signOut.bottom, reset:reset.height,
            fits:el.scrollHeight<=el.clientHeight && el.scrollWidth<=el.clientWidth
          };
        });
        const before=await measure();
        assert.deepEqual(before,{
          panel:210, avatar:[44,44], headingGap:16.5, linked:32, signOutGap:9.5, signOut:33,
          resetGap:8, reset:16, fits:true
        });
        const reset=card.locator('[aria-live="polite"] button');
        assert.equal(await panelBottomGap(reset),16);
        // A former subscriber can still see invoices on Free, even at the narrowest width.
        await q("insert into subscriptions(user_id,stripe_customer_id,tier,status) values($1,$2,'free','canceled')",[uid,sub.customer]);
        await page.evaluate(()=>window.dispatchEvent(new Event('focus')));
        await billing.waitFor();
        assert.ok(await billing.evaluate(el=>{
          const email=el.previousElementSibling.getBoundingClientRect(), link=el.getBoundingClientRect();
          return email.right+8<=link.left && link.right<=el.parentElement.getBoundingClientRect().right &&
            el.scrollWidth<=el.clientWidth+1 && el.scrollHeight<=el.clientHeight+1;
        }));
        assert.deepEqual(await measure(),before);
        await capture(card,'account-profile-'+width);
        await page.route('**/auth/v1/recover*',route=>route.fulfill({json:{}}));
        const sendReset=card.getByRole('button',{name:/^Reset password$/i});
        if (width<600) await sendReset.tap();
        else await sendReset.click();
        await card.getByRole('button',{name:/Reset link sent to/i}).waitFor();
        assert.deepEqual(await measure(),before);
        assert.equal(await panelBottomGap(reset),16);
      });
    });
    await tests('PF02','Profile saves close only the editor and partial failures retry only the unsaved change',async()=>{
      for(const width of [440,1366]) await inBrowser(width,'free',async({page,acct,openAccount})=>{
        await openAccount('?auth=login','overview');
        const edit=acct.getByRole('button',{name:'Edit profile'});
        const editor=page.locator('dialog[aria-labelledby="profile-dialog-title"]');
        const save=editor.getByRole('button',{name:'Save',exact:true});
        const press=button=>width===440?button.tap():button.click();
        const uploads=[], removals=[];
        const pending=Promise.withResolvers();
        await page.route('**/storage/v1/object/**',async route=>{
          const req=route.request(),path=new URL(req.url()).pathname;
          if(req.method()==='POST') {
            uploads.push(path);
            await pending.promise;
            return route.fulfill({json:{Key:'profile-avatars/'+uid+'/avatar'}});
          }
          if(req.method()==='DELETE'){
            removals.push(path);
            return route.fulfill({json:[]});
          }
          return route.fallback();
        });
        await press(edit);
        const photo=await page.evaluate(()=>{
          const c=document.createElement('canvas');
          c.width=80; c.height=50;
          c.getContext('2d').fillRect(0,0,80,50);
          return c.toDataURL().split(',')[1];
        });
        const choosePhoto=()=>editor.locator('input[type=file]').setInputFiles({name:'portrait.png',mimeType:'image/png',buffer:Buffer.from(photo,'base64')});
        await choosePhoto();
        await editor.locator('canvas').waitFor();
        const uploading=page.waitForRequest(req=>req.method()==='POST' && req.url().includes('/profile-avatars/'));
        try {
          await press(save);
          await uploading;
          assert.ok(await save.isDisabled());
          await page.keyboard.press('Escape');
          assert.ok(await editor.isVisible());
        } finally { pending.resolve(); }
        await editor.waitFor({state:'hidden'});
        await edit.waitFor();
        await acct.locator('img[src^="blob:"]:visible').waitFor();
        assert.deepEqual(uploads,['/storage/v1/object/profile-avatars/'+uid+'/avatar']);
        await press(edit);
        // Succeed on the photo and reject the name once. The retry must skip the photo.
        const session=await page.evaluate(()=>JSON.parse(localStorage.getItem('sb-fixture-auth-token')));
        let nameAttempts=0;
        await page.route('**/auth/v1/user*',route=>{
          const req=route.request();
          if(req.method()==='PUT'){
            if(++nameAttempts===1) return route.fulfill({status:400,json:{message:'Try again'}});
            session.user.user_metadata.full_name=req.postDataJSON().data.full_name;
          }
          return route.fulfill({json:session.user});
        });
        await page.route('**/auth/v1/token*',route=>route.fulfill({json:session}));
        await choosePhoto();
        await editor.locator('canvas').waitFor();
        const name=editor.getByLabel('Name',{exact:true});
        await name.fill('New reader');
        await press(save);
        await editor.getByRole('alert').filter({hasText:/Photo saved.*Name not saved/}).waitFor();
        assert.equal(await name.inputValue(),'New reader');
        assert.equal(uploads.length,2);
        await name.press('Enter');
        await editor.waitFor({state:'hidden'});
        await acct.getByText('New reader',{exact:true}).waitFor();
        assert.equal(nameAttempts,2);
        assert.equal(uploads.length,2);
        await press(edit);
        await editor.getByRole('button',{name:'Remove photo'}).click();
        await press(save);
        await editor.waitFor({state:'hidden'});
        await edit.waitFor();
        assert.equal(await acct.locator('img[src^="blob:"]:visible').count(),0);
        assert.equal(removals.filter(p=>p.endsWith('/profile-avatars')).length,1);

        // A rejected upload leaves the chosen photo in the editor for a retry.
        await press(edit);
        await choosePhoto();
        const preview=editor.locator('canvas');
        await preview.waitFor();
        await page.route('**/storage/v1/object/profile-avatars/*/avatar',
          route=>route.fulfill({status:403,json:{message:'Upload refused'}}),{times:1});
        await press(save);
        await editor.getByRole('alert').filter({hasText:/Photo not saved/}).waitFor();
        assert.ok(await preview.isVisible());
        await press(save);
        await editor.waitFor({state:'hidden'});
        await acct.locator('img[src^="blob:"]:visible').waitFor();
        assert.equal(uploads.length,3);
      });
    });
    await tests('IN01','Inbox timestamps stay at the right of the first line for receipts and warnings',()=>
      inBrowser(440,'free',async({page})=>{
        const warnings=['pro','free'].map((tier,i)=>client.syncDerivedNotifs({
          tier,credits_used:client.TIER_CREDITS[tier]-1,period_start:iso(start-i*86400)
        },uid)[0]);
        const receipt={id:'acct-'+uid+'-1',type:'billing',title:'Switched to Pro',
          preview:'Switched to Pro — plan updated',ts:Date.now()-86400000};
        await page.addInitScript(({uid,warnings,receipt})=>{
          localStorage.setItem('db_notif_ledger_v1_'+uid,JSON.stringify([receipt]));
          localStorage.setItem('db_notif_warnings_v2_'+uid,JSON.stringify(warnings));
          localStorage.setItem('db_notif_read_v1',JSON.stringify([warnings[1].id,receipt.id]));
        },{uid,warnings,receipt});
        await page.goto('https://decodebook.test/?auth=login',{waitUntil:'domcontentloaded'});
        await page.locator('aside button').filter({hasText:'MY_INBOX'}).evaluate(el=>el.click());
        const panel=page.getByRole('dialog',{name:'My Inbox'});
        const warning=panel.getByText(warnings[0].title,{exact:true});
        await warning.waitFor();
        await waitForDialogSize(warning);
        await page.evaluate(()=>document.fonts.ready);
        assert.equal(await panel.getByLabel('Unread').count(),1);
        const check=async(width)=>{
          for(const {title} of [...warnings,receipt]){
            const row=panel.locator('li').filter({hasText:title});
            const {lines,...layout}=await row.getByText(title,{exact:true}).evaluate(el=>{
              const head=el.parentElement, time=head.querySelector('.font-mono');
              const range=document.createRange();
              range.selectNodeContents(el);
              const lines=[...range.getClientRects()], stamp=time.getBoundingClientRect();
              const clear=el.closest('li').querySelector('[aria-label="Clear notification"]').getBoundingClientRect();
              const centered=stamp.height===16 && Math.abs(clear.top+clear.height/2-stamp.top-stamp.height/2)<1;
              return {title:getComputedStyle(el).fontSize,time:getComputedStyle(time).fontSize,
                full:/^\d{4}\/\d{2}\/\d{2} \d{2}:\d{2}:\d{2}$/.test(time.textContent),
                inline:Math.abs(lines[0].top-stamp.top)<5 && lines[0].right<=stamp.left && stamp.right<=clear.left,
                aligned:matchMedia('(min-width: 640px)').matches || centered,
                fits:head.scrollWidth<=head.clientWidth+1 && head.scrollHeight<=head.clientHeight+1 &&
                  Math.abs(stamp.right-head.getBoundingClientRect().right)<1 && stamp.height<=16,
                lines:lines.length};
            });
            assert.ok(lines<=(width>=440?1:2),width+'px '+title);
            assert.deepEqual(layout,{title:'12px',time:'9px',full:true,inline:true,aligned:true,fits:true},width+'px '+title);
          }
        };
        for(const width of [440,390,375,320,639,640,1366]){
          await page.setViewportSize({width,height:844});
          await check(width);
        }
        await page.setViewportSize({width:320,height:844});
        await warning.tap();
        await panel.locator('button[aria-expanded=true]').waitFor();
        assert.equal(await panel.getByLabel('Unread').count(),0);
        await check(320);
        await warning.tap();
        await panel.locator('button[aria-expanded=true]').waitFor({state:'hidden'});
        await check(320);
        await panel.locator('li').filter({hasText:warnings[0].title}).getByRole('button',{name:'Clear notification'}).tap();
        await warning.waitFor({state:'detached'});
        assert.ok(await panel.getByText(warnings[1].title,{exact:true}).isVisible());
      }));
    await tests('SB01','Sidebar centers the generation mode, unread dot and active plan in one column',async()=>{
      for (const [width,tier] of [[320,'free'],[390,'plus'],[1366,'pro']]) await inBrowser(width,tier,async({page,acct})=>{
        await page.addInitScript(() => {
          localStorage.setItem('library', JSON.stringify([{
            book: { id: 'sidebar', title: 'Sample', author: 'Reader', chapters: [] },
            fileContext: { name: 'sample.txt', type: 'text/plain', content: 'Local test book.', sourceKind: 'txt' },
          }]));
          localStorage.setItem('db_notif_items_v1', JSON.stringify([{
            id: 'sidebar-notice', type: 'update', title: 'Update', preview: 'Test notice', ts: Date.now(),
          }]));
        });
        const settings=page.locator('aside button').filter({hasText:'SYS_CONFIG'});
        const inbox=page.locator('aside button').filter({hasText:'MY_INBOX'});
        const dot=inbox.getByLabel('Unread');
        const account=page.locator('aside button').filter({hasText:'MY_ACCOUNT'});
        const plan=tier.toUpperCase();
        const openSidebar=async()=>{
          if (width < 768) await page.getByRole('button',{name:'Open menu',exact:true}).click();
          await account.getByText(plan,{exact:true}).waitFor();
        };
        const checkBadges=async (mode,unread=true)=>{
          assert.equal(await settings.textContent(),'SYS_CONFIG'+mode);
          assert.equal(await account.textContent(),'MY_ACCOUNT'+plan);
          await dot.waitFor({state:unread?'visible':'detached'});
          const markers=[settings.getByText(mode,{exact:true}),account.getByText(plan,{exact:true})];
          if (unread) markers.push(dot);
          for (const marker of markers) {
            const pos=await marker.evaluate(el=>{
              const button=el.closest('button'), row=button.getBoundingClientRect(), box=el.getBoundingClientRect();
              const label=button.querySelector('span').getBoundingClientRect();
              return {center:row.right-box.right+box.width/2, dy:box.top+box.height/2-row.top-row.height/2,
                gap:box.left-label.right, height:box.height, font:getComputedStyle(el).fontSize};
            });
            // The shared 28px column starts after the 16px inset from the right.
            assert.ok(Math.abs(pos.center-30)<0.1 && Math.abs(pos.dy)<0.1 && pos.gap>0,
              width+'px '+mode+' '+plan+' '+JSON.stringify(pos));
            assert.equal(pos.height,marker===dot?8:11);
            if (marker!==dot) assert.equal(pos.font,'7px');
          }
        };
        await page.goto('https://decodebook.test/?auth=login', {waitUntil:'domcontentloaded'});
        await openSidebar();
        await checkBadges('CORE');
        await capture(settings.locator('..'),'sidebar-core-'+width);
        await settings.click();
        await page.getByRole('switch',{name:'Ultra generation mode'}).click();
        await page.getByRole('button',{name:'Close',exact:true}).click();
        await checkBadges('ULTRA');
        await capture(settings.locator('..'),'sidebar-ultra-'+width);
        await page.reload({waitUntil:'domcontentloaded'});
        await openSidebar();
        await checkBadges('ULTRA');
        await inbox.click();
        const messages=page.getByRole('dialog',{name:'My Inbox'});
        await messages.getByRole('button',{name:'Mark all read'}).click();
        await messages.getByRole('button',{name:'Close',exact:true}).click();
        await checkBadges('ULTRA',false);
        await account.click();
        const avatar=acct.getByText('Current plan:',{exact:true}).locator('..');
        await avatar.waitFor();
        assert.equal((await avatar.textContent()).toUpperCase(),'CURRENT PLAN: '+plan);
      });
    });
    await tests('COPY01','Account help uses the public mode names and keeps AI vendors out of product copy',async()=>{
      for (const width of [320,390,1366]) await inBrowser(width,'pro',async({acct,openAccount})=>{
        await openAccount('?auth=login','overview');
        await acct.getByRole('button',{name:'About My_Account'}).click();
        const help=acct.getByRole('tooltip').filter({hasText:'Account_Info'});
        await help.waitFor();
        await waitForDialogSize(help);
        assert.ok(await help.evaluate(el=>{
          const bounds=el.getBoundingClientRect(),frame=el.closest('.scale-in').getBoundingClientRect();
          return bounds.left>=frame.left && bounds.right<=frame.right && el.scrollWidth<=el.clientWidth;
        }), 'Help text clipped at '+width+'px');
        const copy=await help.innerText();
        assert.match(copy,/linked sign-in accounts/);
        assert.match(copy,/Core or Ultra/);
        assertNeutralCopy(copy,'My Account help');
        await capture(help,'account-help-'+width);
      });
    });
    // Measure the first, unscrolled view, since DOM presence alone missed D1 on short screens.
    await tests('RN01','D1 alert is clickable in the first viewport, including 320px phones',async()=>{
      await pastDue();
      for (const [width,height] of [[1366,768],[1280,720],[1366,900],[375,667],[390,844],[320,568]]) {
        await inBrowser(width,'pro',async({page,panel,openAccount,packs})=>{
          await page.setViewportSize({width,height});
          await openAccount('?auth=login','overview');
          const alert=panel.getByRole('button',{name:/Payment overdue.*Billing & invoices/});
          await alert.waitFor();
          await waitForDialogSize(alert);
          const result=await alert.evaluate(el=>{
            const row=el.parentElement, card=row.nextElementSibling;
            const scroll=row.closest('.overflow-y-auto');
            const r=el.getBoundingClientRect(), viewport=scroll.getBoundingClientRect();
            const hit=document.elementFromPoint((r.left+r.right)/2,(r.top+r.bottom)/2);
            return {
              visible:r.top>=viewport.top && r.bottom<=viewport.bottom && el.contains(hit),
              fits:r.left>=row.querySelector('h3').getBoundingClientRect().right+7 &&
                r.right<=row.getBoundingClientRect().right+0.5 && el.scrollWidth<=el.clientWidth+1,
              scroll:scroll.scrollTop, card:card.offsetHeight, heading:row.offsetHeight,
            };
          });
          assert.deepEqual(result,{visible:true,fits:true,scroll:0,card:315,heading:18},width+'x'+height+' '+JSON.stringify(result));
          assert.equal(await panel.locator('time').count(),0);
          assert.equal(await packs.locator('button:enabled').count(),0);
          if(shots) await page.screenshot({path:join(shots,'d1-first-'+width+'x'+height+'.png'),animations:'disabled'});
        },true);
      }
    });
    for (const width of [1366,390]) {
      await tests('RN02-'+width,'Gate off: Free can still subscribe once',()=>withoutPlanChanges(()=>
        inBrowser(width,'free',async({page,openAccount,choose,action,seen})=>{
          await openAccount();
          await choose('plus');
          await action.click();
          await page.waitForURL('https://checkout.invalid/**');
          assert.deepEqual(planWrites(seen),[]);
          assert.equal(writes('/v1/checkout/sessions').length,1);
          assert.equal(session.mode,'subscription');
        })));
      await tests('RN03-'+width,'Gate off: healthy Plus retains packs, Free preview links to portal',()=>withoutPlanChanges(()=>
        inBrowser(width,'plus',async({page,panel,openAccount,action,packs,choose,seen,undoBtn,saved})=>{
          await openAccount();
          await assertHeading(panel,'Plus renews','Renews');
          assert.equal(await packs.locator('button:enabled').count(),3);
          assert.match(await action.innerText(),/manage renewal/i);
          await choose('pro');
          assert.ok(await action.isDisabled());
          await choose('free');
          assert.match(await action.innerText(),/manage renewal/i);
          assert.equal(await packs.locator('button:enabled').count(),0);
          if(shots) await capture(panel,'off-manage-renewal-'+width);
          await action.click();
          await expectPortal(page,seen);
          // The redirect itself must not imply cancellation.
          await openAccount('?billing=return');
          await assertHeading(panel,'Plus renews','Renews');
          assert.equal(new URL(page.url()).search,'');
          assert.deepEqual(await saved(),[]);
          sub.cancel_at_period_end=true;
          await subscriptionEvent();
          await page.evaluate(()=>window.dispatchEvent(new Event('focus')));
          await assertHeading(panel,'Plus ends');
          assert.equal(await undoBtn.count(),0);
          assert.equal(await panel.getByRole('button',{name:/Manage renewal/i}).count(),0);
          assert.deepEqual(planWrites(seen),[]);
          assert.equal((await notes()).length,1);
        })));
      await tests('RN04-'+width,'Gate off: overdue alert opens the portal without a cancellation',()=>withoutPlanChanges(async()=>{
        await pastDue();
        await inBrowser(width,'pro',async({page,panel,packs,seen,openAccount,saved,action})=>{
          await openAccount();
          const alert=panel.getByRole('button',{name:/Payment overdue.*Billing & invoices/});
          await alert.waitFor();
          assert.equal(await panel.getByRole('button',{name:'Stop renewal'}).count(),0);
          assert.match(await action.innerText(),/manage renewal/i);
          assert.match(await panel.locator('#billing-recovery').innerText(),/manage renewal in Billing & invoices.*outstanding invoices due/);
          assert.equal(await packs.locator('button:enabled').count(),0);
          assert.ok(!(await saved()).includes('Renewal canceled'));
          if(shots) await capture(panel,'off-overdue-'+width);
          await alert.click();
          await expectPortal(page,seen);
          assert.deepEqual(walletSummary(await balance()),[5000,500,0,5500]);
        },true);
      }));
      await tests('RN05-'+width,'Gate on: overdue account can stop renewal directly exactly once',async()=>{
        await pastDue();
        await inBrowser(width,'pro',async({page,openAccount,panel,seen,awaitReceipt})=>{
          await openAccount();
          await panel.getByRole('button',{name:'Stop renewal',exact:true}).click();
          await awaitReceipt('Renewal canceled');
          assert.match(await panel.locator('#billing-recovery').innerText(),/Renewal is off.*Outstanding invoices/);
          assert.equal((await subRow()).cancel_at_period_end,true);
          assert.equal(planWrites(seen).length,1);
          assert.deepEqual(planWrites(seen)[0].payload,{target:'free'});
          assert.equal(writes('/v1/subscriptions/sub_local').length,1);
          assert.equal(writes('/v1/billing_portal/sessions').length,0);
          assert.equal(writes('/v1/checkout/sessions').length,0);
          assert.equal(await panel.locator('time').count(),0);
        },true);
      });
    }
    await tests('RN06','Foreground tab refreshes pending, past-due and paid states without focus or extra notices',async()=>{
      await createUser('pro',{bonus:500});
      await subscriptionEvent();
      await inBrowser(1366,'pro',async({page,acct,openAccount,panel,packs,seen,saved})=>{
        await page.clock.install();
        await openAccount();
        await assertHeading(panel,'Pro renews','Renews');
        const reads=()=>seen.filter(r=>r.path==='/api/billing/plan').length;
        const before=await saved();
        const initialReads=reads();
        movePeriod('pro',end);
        invoiceOverride={status:'open',amount_remaining:3149};
        await subscriptionEvent();
        await page.clock.fastForward(30_100);
        await panel.getByRole('button',{name:/Check billing.*Billing & invoices/}).waitFor();
        assert.equal(await panel.getByText('Payment overdue').count(),0);
        assert.equal(await panel.locator('time').count(),0);
        assert.equal(await packs.locator('button:enabled').count(),0);
        if(shots) await capture(panel,'billing-verifying');
        invoiceOverride=null;
        sub.status='past_due';
        const failed=subscriptionInvoice();
        await event('invoice.payment_failed',failed);
        await event('invoice.payment_failed',failed);
        await page.clock.fastForward(10_100);
        await panel.getByText('Payment overdue').waitFor();
        assert.equal(await panel.locator('time').count(),0);
        assert.equal(await panel.locator('.plan-billing-alert').count(),1);
        assert.equal(await dbTotal(),5500);
        assert.deepEqual(await saved(),before);
        sub.status='active';
        await event('invoice.payment_succeeded',subscriptionInvoice());
        await event('invoice.payment_failed',failed,200,'evt_late_recheck_'+uid);
        await page.clock.fastForward(10_100);
        await assertHeading(panel,'Pro renews','Renews',currentItem().current_period_end);
        assert.equal(await panel.locator('.plan-billing-alert').count(),0);
        assert.equal(await packs.locator('button:enabled').count(),3);
        assert.equal(reads()-initialReads,3);
        assert.equal(await dbTotal(),5500);
        assert.deepEqual(await notes(),[]);
        assert.deepEqual(await saved(),before);
        assert.deepEqual((await page.evaluate(()=>window.toastHistory)).filter(t=>/payment|renewal|billing/i.test(t)),[]);
        assert.deepEqual(writes(),[]);
        await acct.getByRole('button',{name:'Close',exact:true}).click();
        const closed=reads();
        await page.clock.fastForward(60_100);
        assert.equal(reads(),closed);
      },true);
    });
    await tests('RN07','Unknown capabilities disable stale actions until a successful automatic retry',()=>
      inBrowser(390,'plus',async({page,panel,openAccount,choose,action,packs,seen})=>{
        await page.clock.install();
        await openAccount();
        await assertHeading(panel,'Plus renews','Renews');
        await choose('free');
        assert.equal(await action.isEnabled(),true);
        const unverified=await plan();
        delete unverified.capabilities.plan_changes;
        await page.route('**/api/billing/plan',r=>r.fulfill({json:unverified}),{times:1});
        await page.evaluate(()=>window.dispatchEvent(new Event('online')));
        await panel.getByRole('button',{name:'Retry plan'}).waitFor();
        assert.match(await action.innerText(),/manage renewal/i);
        assert.equal(await panel.locator('time').count(),0);
        assert.equal(await packs.locator('button:enabled').count(),0);
        await page.clock.fastForward(5100);
        await assertHeading(panel,'Plus renews','Renews');
        assert.equal(await panel.locator('#billing-recovery').count(),0);
        assert.equal(await packs.locator('button:enabled').count(),3);
        assert.deepEqual(planWrites(seen),[]);
      }));
    await tests('RN08','Gate off: lookup and portal outages preserve support, manual retry and the original plan',()=>withoutPlanChanges(()=>
      inBrowser(390,'plus',async({page,acct,panel,packs,seen,openAccount,choose,action,saved})=>{
        let unavailable=true;
        await page.route('**/api/billing/plan',r=>unavailable ? r.fulfill({status:503,json:{}}) : r.fallback());
        await openAccount();
        await choose('free');
        assert.equal(await panel.getByRole('button',{name:'Stop renewal'}).count(),0);
        assert.match(await action.innerText(),/manage renewal/i);
        assert.equal(await packs.locator('button:enabled').count(),0);
        missingPortalCustomer=true;
        await action.click();
        await page.waitForFunction(()=>window.toastHistory.includes('Billing unavailable'));
        assert.match(await acct.locator('#billing-recovery').innerText(),/support@decodebook.app/);
        assert.equal((await subRow()).cancel_at_period_end,false);
        assert.deepEqual(await saved(),[]);
        unavailable=false;
        missingPortalCustomer=false;
        await panel.getByRole('button',{name:'Retry plan'}).click();
        await assertHeading(panel,'Plus renews','Renews');
        assert.equal(await packs.locator('button:enabled').count(),3);
        assert.deepEqual(planWrites(seen),[]);
        assert.deepEqual(writes().map(r=>r.path),['/v1/billing_portal/sessions']);
      })));
    await tests('RN09','Hidden tabs stop reading the plan and refresh immediately when visible',async()=>{
      await createUser('pro',{bonus:500});
      await subscriptionEvent();
      await inBrowser(390,'pro',async({page,panel,openAccount,seen})=>{
        await page.clock.install();
        await openAccount();
        await assertHeading(panel,'Pro renews','Renews');
        const reads=()=>seen.filter(e=>e.path==='/api/billing/plan').length;
        const hide=hidden=>page.evaluate(value=>{
          Object.defineProperty(document,'hidden',{configurable:true,value});
          document.dispatchEvent(new Event('visibilitychange'));
        },hidden);
        await hide(true);
        const n=reads();
        movePeriod('pro',end);
        sub.status='past_due';
        await event('invoice.payment_failed',subscriptionInvoice());
        await page.clock.fastForward(60_100);
        assert.equal(reads(),n);
        await hide(false);
        await panel.getByText('Payment overdue').waitFor();
        assert.equal(reads(),n+1);
      },true);
    });
    await tests('RN10','A customer-only manual grant has no renewal date or stop control',()=>withoutPlanChanges(async()=>{
      await createUser('plus');
      await q("update subscriptions set stripe_subscription_id=null, stripe_price_id=null, current_period_end=null where user_id=$1",[uid]);
      await inBrowser(390,'plus',async({openAccount,panel,action,choose,seen})=>{
        await openAccount();
        assert.equal(await panel.locator('time').count(),0);
        await choose('free');
        assert.ok(await action.isDisabled());
        assert.equal(await panel.getByRole('button',{name:/Manage renewal|Stop renewal/}).count(),0);
        assert.deepEqual(planWrites(seen),[]);
      },true);
    }));
    await tests('RN11','Portal return straddling a webhook refreshes stale balance and timeline together',async()=>{
      await createUser('plus');
      const stale={...await balance(),credits_used:321,period_end:iso(end-86400)};
      await inBrowser(390,'plus',async({page,acct,panel,packs,openAccount,seen})=>{
        await page.clock.install();
        let old=true;
        await page.route('**/api/user/tier',r=>old ? r.fulfill({json:stale}) : r.fallback());
        await openAccount('?billing=return');
        await acct.getByText(/321\s*\/\s*1,?000 used/i).first().waitFor();
        assert.equal(await packs.locator('button:enabled').count(),0);
        assert.equal(await panel.locator('time').count(),0);
        old=false;
        await page.clock.fastForward(5100);
        await assertHeading(panel,'Plus renews','Renews');
        await acct.getByText(/0\s*\/\s*1,?000 used/i).first().waitFor();
        assert.equal(await packs.locator('button:enabled').count(),3);
        assert.deepEqual(planWrites(seen),[]);
      },true);
    });
    await tests('RN12','A change gate switched off mid-click immediately replaces Stop with portal access',async()=>{
      await pastDue();
      await inBrowser(1366,'pro',async({page,openAccount,panel,action,seen,saved})=>{
        await openAccount();
        const stop=panel.getByRole('button',{name:'Stop renewal',exact:true});
        await stop.waitFor();
        await withoutPlanChanges(async()=>{
          await stop.click();
          await stop.waitFor({state:'detached'});
          assert.match(await action.innerText(),/manage renewal/i);
          assert.equal(planWrites(seen).length,1);
          assert.equal((await subRow()).cancel_at_period_end,false);
          assert.deepEqual(writes(),[]);
          assert.ok(!(await saved()).includes('Renewal canceled'));
          await action.click();
          await page.waitForURL('https://checkout.invalid/portal');
          assert.equal(planWrites(seen).length,1);
        });
      },true);
    });
    await tests('RN13','A stalled plan read times out and cannot overwrite the recovered state',()=>
      inBrowser(1366,'plus',async({page,openAccount,panel,packs,seen})=>{
        await page.clock.install();
        await openAccount();
        await assertHeading(panel,'Plus renews','Renews');
        const stale={...await plan(),payment_overdue:true,payment_attention:true};
        let release;
        const delay=new Promise(resolve=>{release=resolve;});
        await page.route('**/api/billing/plan',async route=>{
          await delay;
          await route.fulfill({json:stale}).catch(()=>{});
        },{times:1});
        try {
          const started=page.waitForRequest('**/api/billing/plan');
          await page.evaluate(()=>window.dispatchEvent(new Event('focus')));
          await started;
          await page.clock.fastForward(10_100);
          await panel.getByRole('button',{name:'Retry plan'}).waitFor();
          assert.equal(await panel.locator('time').count(),0);
          assert.equal(await packs.locator('button:enabled').count(),0);
          await page.clock.fastForward(5_100);
          await assertHeading(panel,'Plus renews','Renews');
        } finally { release(); }
        await page.clock.fastForward(500);
        assert.equal(await panel.locator('.plan-billing-alert').count(),0);
        assert.deepEqual(planWrites(seen),[]);
      }));
    await tests('RN14','A stalled portal returns control and support without retrying the POST',()=>withoutPlanChanges(()=>
      inBrowser(390,'plus',async({page,openAccount,action,seen,panel})=>{
        await page.clock.install();
        await openAccount();
        await assertHeading(panel,'Plus renews','Renews');
        let release, attempts=0;
        const delay=new Promise(resolve=>{release=resolve;});
        await page.route('**/api/stripe/portal',async route=>{
          attempts++;
          await delay;
          await route.abort().catch(()=>{});
        });
        try {
          const started=page.waitForRequest('**/api/stripe/portal');
          await action.click();
          await started;
          assert.ok(await action.isDisabled());
          await page.clock.fastForward(15_100);
          await page.getByText(/Try Billing & invoices again or contact support/).waitFor();
          assert.ok(await action.isEnabled());
          assert.equal(attempts,1);
          assert.deepEqual(planWrites(seen),[]);
          assert.equal((await subRow()).cancel_at_period_end,false);
        } finally { release(); }
      })));
    await tests('RN15','Failed order lookup leaves the portal available and recovers without a plan write',()=>
      inBrowser(390,'plus',async({page,openAccount,panel,action,seen,packs})=>{
        await page.clock.install();
        fault('GET','/rest/v1/plan_change_orders');
        await openAccount();
        await panel.getByRole('button',{name:'Retry plan'}).waitFor();
        ensureFaultUsed();
        assert.match(await action.innerText(),/manage renewal/i);
        assert.equal(await panel.locator('time').count(),0);
        assert.equal(await packs.locator('button:enabled').count(),0);
        await page.clock.fastForward(5100);
        await assertHeading(panel,'Plus renews','Renews');
        assert.equal(await packs.locator('button:enabled').count(),3);
        assert.deepEqual(planWrites(seen),[]);
      }));
    await tests('RN16','On a cached portal return an external cancellation is shown only after confirmation',()=>withoutPlanChanges(()=>
      inBrowser(390,'plus',async({page,openAccount,panel,choose,action,seen,undoBtn})=>{
        await openAccount();
        await assertHeading(panel,'Plus renews','Renews');
        await choose('free');
        sub.cancel_at_period_end=true;
        await subscriptionEvent();
        await page.evaluate(()=>window.dispatchEvent(new PageTransitionEvent('pageshow',{persisted:true})));
        await assertHeading(panel,'Plus ends');
        assert.ok(await action.isDisabled());
        assert.equal(await undoBtn.count(),0);
        assert.equal(await panel.locator('input[value="plus"]:checked').count(),1);
        assert.deepEqual(planWrites(seen),[]);
        assert.equal((await notes()).length,1);
      })));
    await tests('RN17','A missing billing profile shows a support link without sending the user to a dead portal',()=>
      inBrowser(390,'plus',async({page,openAccount,acct,panel,action,seen,packs,choose})=>{
        await openAccount();
        await assertHeading(panel,'Plus renews','Renews');
        await q('update subscriptions set stripe_customer_id=null where user_id=$1',[uid]);
        await page.evaluate(()=>window.dispatchEvent(new Event('focus')));
        await panel.locator('#billing-recovery a[href="mailto:support@decodebook.app"]').waitFor();
        assert.equal(await acct.locator('.account-billing-link').count(),0);
        assert.equal(await panel.locator('time').count(),0);
        assert.equal(await packs.locator('button:enabled').count(),0);
        await choose('free');
        assert.ok(await action.isDisabled());
        assert.equal(await panel.getByRole('button',{name:/Manage renewal|Stop renewal/}).count(),0);
        assert.deepEqual(planWrites(seen),[]);
        assert.deepEqual(writes(),[]);
      }));
    await tests('RN18','An older Worker without subscription evidence still offers the portal without a blind Stop',async()=>{
      await pastDue();
      const old=await plan();
      delete old.payment_overdue;
      delete old.has_subscription;
      await inBrowser(1366,'pro',async({page,openAccount,panel,action,seen})=>{
        await page.route('**/api/billing/plan',r=>r.fulfill({json:old}));
        await openAccount();
        await panel.getByText('Check billing').waitFor();
        assert.equal(await panel.getByRole('button',{name:'Stop renewal'}).count(),0);
        assert.match(await action.innerText(),/manage renewal/i);
        await action.click();
        await expectPortal(page,seen);
      },true);
    });
    await tests('RN19','Malformed plan capabilities cannot enable a purchase or direct cancellation',()=>
      inBrowser(390,'plus',async({page,openAccount,panel,action,choose,seen,packs})=>{
        const invalid=await plan();
        invalid.capabilities.upgrade_blockers={};
        await page.route('**/api/billing/plan',r=>r.fulfill({json:invalid}));
        await openAccount();
        await panel.getByRole('button',{name:'Retry plan'}).waitFor();
        assert.equal(await packs.locator('button:enabled').count(),0);
        await choose('free');
        assert.match(await action.innerText(),/manage renewal/i);
        await action.click();
        await expectPortal(page,seen);
      }));
    // The timer and first-viewport cases use many independent contexts. Keep
    // their browser lifetime separate from the original cross-device suite.
    await browser.close();
    browser = await launchBrowser();
    await tests('M16','Narrow mobile billing heading fits without growing either panel',async()=>{
      for (const tier of ['plus','pro']) await inBrowser(320,tier,async({panel,openAccount,choose,action,undoBtn})=>{
        const name=tier==='pro'?'Pro':'Plus';
        await openAccount();
        await assertHeading(panel,name+' renews','Renews');
        await capture(panel,'plan-date-'+tier+'-320');
        const target=tier==='pro'?'plus':'free';
        await choose(target);
        await action.evaluate(el=>el.click());
        await undoBtn.waitFor();
        if(target==='plus') await assertHeading(panel,'Plus starts','Plus on');
        else await assertHeading(panel,'Plus ends');
        await capture(panel,'plan-scheduled-'+tier+'-320');
      });
    });
    for (const width of [1366, 390]) {
      const id = width === 1366 ? 'D' : 'M';
      await tests(id+'18','Unpaid renewal hides the date and blocks another sale until recovery '+width,async()=>{
        for(const expired of [false,true]) {
          await createUser('pro',{...(expired?oldPeriod:{}),bonus:500,pack:24000});
          if(expired) {
            await q("update subscriptions set paid_invoice_id='in_prior',paid_invoice_price_id='price_pro',paid_through=current_period_end where user_id=$1",[uid]);
          } else {
            await subscriptionEvent();
          }
          movePeriod('pro',currentItem().current_period_end);
          sub.status='past_due';
          const failed=subscriptionInvoice();
          await event('invoice.payment_failed',failed);
          await inBrowser(width,expired?'free':'pro',async({page,panel,packs,acct,openAccount,choose,action})=>{
            await openAccount();
            const problem=panel.getByText(/Check Billing & invoices for your payment status/);
            await problem.waitFor();
            assert.equal(await panel.locator('time').count(),0);
            assert.equal(await acct.getByText('Billing & invoices',{exact:true}).isEnabled(),true);
            assert.equal(await packs.locator('button:enabled').count(),0);
            assert.equal(await dbTotal(),expired?24500:29500);
            await choose(expired?'pro':'plus');
            assert.ok(await action.isDisabled());
            await choose(expired?'free':'pro');
            sub.status='active';
            await event('invoice.payment_succeeded',subscriptionInvoice());
            await event('invoice.payment_failed',failed,200,'evt_late_recovery_'+uid);
            await page.evaluate(()=>window.dispatchEvent(new Event('focus')));
            await problem.waitFor({state:'detached'});
            await assertHeading(panel,'Pro renews','Renews',currentItem().current_period_end);
            await acct.getByText(/0\s*\/\s*5,?000 used/i).first().waitFor();
            assert.equal(await packs.locator('button:enabled').count(),3);
            assert.equal(await dbTotal(),29500);
            assert.equal(writes().length,0);
          },true);
        }
      });
      await tests(id+'14','New user has no pre-registration updates on a shared device '+width,()=>inBrowser(width,'free',async({page,panel,openAccount,acct})=>{
        const ids=client.ANNOUNCEMENTS.map(a=>a.id);
        await q('insert into user_notifications(user_id,read_ids,cleared_ids) values($1,$2,$3)',[uid,ids,[ids[0]]]);
        await page.addInitScript(ids=>{
          for(const key of ['read','cleared','toasted'])localStorage.setItem('db_notif_'+key+'_v1',JSON.stringify(ids));
        },ids);
        await openAccount();
        assert.equal(await panel.locator('time').count(),0);
        await acct.getByRole('button',{name:'Close',exact:true}).click();
        await page.locator('button').filter({hasText:'MY_INBOX'}).first().evaluate(b=>b.click());
        const dialog=page.getByRole('dialog',{name:'My Inbox'});
        await dialog.getByText('No notifications').waitFor();
        assert.equal(await dialog.getByText(/Update on/).count(),0);
        assert.equal(await page.evaluate(()=>window.toastHistory.some(t=>t.startsWith('Update on'))),false);
      }));
      await tests(id+'15','Stable renewal date on plan preview and browser Back '+width,()=>inBrowser(width,'plus',async({page,panel,openAccount,radio,action,choose,saved,seen})=>{
        await openAccount();
        await assertHeading(panel,'Plus renews','Renews');
        await capture(panel,'plan-date-plus-'+width);
        await choose('pro');
        const preview=page.getByText(/Upgrade today for/);
        await preview.waitFor();
        await assertHeading(panel,'Plus renews','Renews');
        await choose('plus');
        await preview.waitFor({state:'detached'});
        assert.equal(await page.getByText('Next renewal').count(),0);
        await choose('pro');
        await preview.waitFor();
        const count=seen.filter(e=>e.path==='/api/billing/plan').length;
        await page.evaluate(()=>window.dispatchEvent(new PageTransitionEvent('pageshow',{persisted:true})));
        await preview.waitFor({state:'detached'});
        await panel.locator('input[value="plus"]:checked').waitFor({state:'attached'});
        await assertHeading(panel,'Plus renews','Renews');
        assert.equal(await radio('pro').isChecked(),false);
        assert.ok(await action.isDisabled());
        assert.equal(await page.evaluate(()=>window.toastHistory.filter(s=>s.startsWith('Upgrade today for')).length),2);
        assert.equal(seen.filter(e=>e.path==='/api/billing/plan').length>count,true);
        assert.deepEqual(await saved(),[]);
        assert.equal(writes().length,0);
      }));
      await tests(id+'11','Paid Plus grant and balance after an advanced renewal '+width, async()=>{
        // Use a future month even on the first or last day of the current month.
        const today=new Date();
        const boundary=Date.UTC(today.getUTCFullYear(),today.getUTCMonth()+1,15,14,13,55)/1000;
        await createUser('free',{priorFreeUsed:0,initial:now-3600,ends:boundary});
        await checkout('plus');
        markPaid();
        await complete();
        await upgrade();
        await change('plus');
        movePeriod('plus',boundary);
        await event('invoice.paid',subscriptionInvoice());
        await subscriptionEvent();
        assert.equal(await dbTotal(),1500);
        const before=await ledger();
        await inBrowser(width,'plus',async({acct,openAccount})=>{
          const grid=acct.locator('[data-gap="ch-hd"]');
          const verify=async()=>{
            assert.equal(await acct.getByText(/^Plus starts /).count(),0);
            await acct.getByText('Unused Pro credits reset',{exact:true}).filter({visible:true}).waitFor();
            const rows=await grid.evaluate((el,mobile)=>{
              if (mobile) return [...el.nextElementSibling.children].map(card=>{
                const [label,delta,, ,book,balance]=[...card.querySelectorAll('span')].map(s=>s.textContent);
                return [label,book,delta,balance.replace(/^bal /,'')];
              });
              const cells=[...el.children].slice(6).map(s=>s.textContent);
              const result=[];
              for(let i=0;i<cells.length;i+=6) result.push([cells[i+1],cells[i+3],cells[i+4],cells[i+5]]);
              return result;
            },width<600);
            assert.deepEqual(rows.slice(0,3),[
              ['Plan','Switched to Plus','—','1,500'],
              ['Renewal','Monthly credits · Plus','+1000','1,500'],
              ['Expiry','Unused Pro credits reset','-5000','500']
            ]);
            assert.equal(rows.filter(r=>r[1]==='Switched to Plus').length,1);
          };
          await openAccount();
          await verify();
          await acct.getByRole('button',{name:'Previous month'}).click();
          await acct.getByRole('button',{name:'Next month'}).click();
          await verify();
          await openAccount();
          await verify();
        },true);
        assert.deepEqual(await ledger(),before);
        await change('free');
        await subscriptionEvent();
        sub.status='canceled';
        sub.cancel_at_period_end=false;
        await event('customer.subscription.deleted',sub);
        assert.equal(await dbTotal(),500);
        const retired=await balance();
        const falseWarning={id:'usage90-'+uid+'-'+retired.period_start,ownerId:uid,type:'usage',
          title:'Free credits almost used up',preview:"You've used 100% of your free credits. Check your remaining credits in My Account.",ts:Date.now()};
        if (width<600) await q(`insert into user_notifications(user_id,items) values($1,$2)
          on conflict(user_id) do update set items=excluded.items`,[uid,JSON.stringify([falseWarning])]);
        const closed=await ledger();
        await inBrowser(width,'free',async({page,acct,packs,openAccount})=>{
          for(let i=0;i<2;i++){
            let release;
            if (!i && width>600) {
              // Delay the initial ledger so the raw 500/500 cannot flash as real usage.
              const gate=new Promise(resolve=>{release=resolve;});
              await page.route(/\/rest\/v1\/(credit_ledger|user_notifications)\?/,async route=>{ await gate; return route.fallback(); });
              const cold=openAccount();
              try {
                await acct.getByText('500 remaining',{exact:true}).waitFor();
                assert.equal(await acct.getByText('500 / 500 used',{exact:true}).count(),0);
              } finally { release(); await cold; }
            } else {
              await openAccount();
            }
            const meter=acct.getByText('0 / 500 used',{exact:true});
            await meter.waitFor();
            await checkPackPreview(packs,'free','LOCKED');
            assert.equal(await acct.getByText('+500 bonus',{exact:true}).count(),0);
            assert.equal(await acct.getByText('500 carried over',{exact:true}).count(),0);
            assert.equal(await meter.evaluate(e=>e.parentElement.nextElementSibling.firstElementChild.style.width),'0%');
            const fits=await meter.evaluate(e=>
              e.parentElement.scrollWidth<=e.parentElement.clientWidth+1 && e.scrollHeight<=e.clientHeight+1);
            assert.ok(fits);
            if (!i) await capture(meter.locator('..').locator('..'),'returned-free-'+width);
            await acct.getByRole('button',{name:'Close',exact:true}).click();
            await page.locator('button').filter({hasText:'MY_INBOX'}).first().evaluate(b=>b.click());
            const dialog=page.getByRole('dialog',{name:'My Inbox'});
            await dialog.getByText('Subscription ended',{exact:true}).waitFor();
            assert.equal(await dialog.getByText('Renewal canceled',{exact:true}).count(),1);
            assert.equal(await dialog.getByText('Free credits almost used up',{exact:true}).count(),0);
            assert.equal(await page.evaluate(uid=>JSON.parse(localStorage.getItem('db_notif_usage_period_v1_'+uid)||'null'),uid),null);
          }
        },true);
        assert.deepEqual(await ledger(),closed);
        return 'expiry 500, renewal 1500, plan 1500, end 500 with no false usage alert after reload';
      });
      await tests(id+'06','First subscription return activates once and shows both receipt and carry-over '+width,()=>inBrowser(width,'free',async({page,openAccount,choose,action,awaitReceipt,seen,saved})=>{
        await openAccount();
        await choose('plus');
        await page.getByText('Dismiss',{exact:true}).first().click({timeout:600}).catch(()=>{});
        await action.click();
        await page.waitForURL('https://checkout.invalid/**');
        assert.equal(session.mode,'subscription');
        assert.equal(session.amount_total,1049);
        markPaid();
        const attempt=session.metadata.checkout_attempt;
        await page.goto('https://decodebook.test/?checkout=success&attempt='+attempt,{waitUntil:'domcontentloaded'});
        await awaitReceipt('Welcome to Plus');
        await awaitReceipt('Free credits carried over');
        await complete();
        assert.equal((await balance()).tier,'plus');
        assert.equal((await balance()).bonus_credits,400);
        assert.equal(seen.filter(r=>r.path==='/api/billing/checkout/reconcile').length,1);
        assert.equal(writes('/v1/checkout/sessions').length,1);
        assert.deepEqual(await saved(),['Welcome to Plus']);
      }));
      await tests(id+'07','Inbox clear survives a second browser with an empty cache '+width,async()=>{
        await fourActions();
        const openMessages=async(page,acct)=>{
          await acct.getByRole('button',{name:'Close',exact:true}).click();
          await page.locator('button').filter({hasText:'MY_INBOX'}).first().evaluate(b=>b.click());
          const dialog=page.getByRole('dialog',{name:'My Inbox'});
          await dialog.waitFor();
          return dialog;
        };
        await inBrowser(width,'pro',async({page,openAccount,acct})=>{
          await openAccount();
          const dialog=await openMessages(page,acct);
          const row=dialog.locator('li').filter({hasText:'Change to Plus scheduled'});
          await row.getByRole('button',{name:'Clear notification'}).click();
          await row.waitFor({state:'detached'});
          const until=Date.now()+4200;
          while(Date.now()<until) {
            if ((await scalar("select count(*)::int from user_notifications where user_id=$1 and cardinality(cleared_ids)=1",[uid]))===1) return;
            await page.waitForTimeout(120);
          }
          assert.fail('Clear flag was not saved to Supabase');
        },true);
        await inBrowser(width,'pro',async({page,openAccount,acct})=>{
          await openAccount();
          await page.waitForFunction(()=>JSON.parse(localStorage.getItem('db_notif_cleared_v1')||'[]').length>0);
          const dialog=await openMessages(page,acct);
          assert.equal(await dialog.getByText('Change to Plus scheduled',{exact:true}).count(),0);
          for(const title of ['Scheduled change removed','Renewal canceled','Subscription resumed']) {
            assert.equal(await dialog.getByText(title,{exact:true}).count(),1);
          }
        },true);
      });
      await tests(id+'08','Over two pages of same-time receipts and a failed cloud read recover '+width,()=>inBrowser(width,'plus',async({page,openAccount,saved,seen})=>{
        await q("insert into credit_ledger(user_id,type,reason,delta) select $1,'purchase','Credit pack',1000 from generate_series(1,83)",[uid]);
        let blocked=true;
        await page.route('**/rest/v1/user_notifications*',route=>blocked && route.request().method()==='GET'
          ? route.fulfill({status:400,json:{message:'Offline'}}) : route.fallback());
        await openAccount();
        assert.equal((await saved()).length,83);
        assert.ok(seen.filter(x=>x.cursor).length>=2);
        await page.waitForTimeout(650);
        assert.equal(seen.filter(x=>x.path==='/rest/v1/user_notifications' && x.method==='POST').length,0);
        blocked=false;
        const uploaded=page.waitForResponse(res=>res.url().includes('/rest/v1/user_notifications')&&res.request().method()==='POST');
        await page.evaluate(()=>window.dispatchEvent(new Event('online')));
        await uploaded;
        assert.equal(await scalar('select jsonb_array_length(items) from user_notifications where user_id=$1',[uid]),83);
        assert.equal((await saved()).length,83);
      }));
      await tests(id+'09','A pending refund survives reopening and cannot open another checkout '+width,()=>inBrowser(width,'plus',async({page,openAccount,choose,action,saved})=>{
        await change('pro');
        markPaid();
        session.amount_total-=50;
        refundStatus='pending';
        await complete();
        await openAccount();
        await choose('pro');
        await page.getByText(/Refund pending|is being refunded/).first().waitFor();
        assert.equal(await action.isEnabled(),false);
        await choose('free');
        assert.equal(await action.isEnabled(),true);
        assert.equal(writes('/v1/checkout/sessions').length,1);
        assert.deepEqual(await saved(),[]);
      }));
      await tests(id+'10','Plan-state outage offers portal and retry without a blind cancellation '+width,()=>inBrowser(width,'pro',async({page,acct,openAccount,packs,saved,action,seen})=>{
        await page.route('**/api/billing/plan',route=>route.fulfill({status:503,json:{error:'Billing unavailable'}}));
        await openAccount();
        assert.equal(await acct.locator('.manage-plan-date').count(),0);
        assert.equal(await packs.locator('button:enabled').count(),0);
        assert.equal(await acct.getByText('Billing & invoices',{exact:true}).isEnabled(),true);
        assert.equal(await acct.getByRole('button',{name:'Stop renewal',exact:true}).count(),0);
        assert.equal(await acct.getByRole('button',{name:'Retry plan'}).isEnabled(),true);
        assert.match(await acct.locator('#billing-recovery').innerText(),/support@decodebook.app/);
        assert.equal(await action.innerText().then(s=>s.toLowerCase()),'manage renewal');
        assert.deepEqual(await saved(),[]);
        await action.click();
        await page.waitForURL('https://checkout.invalid/portal');
        assert.equal(writes('/v1/billing_portal/sessions').length,1);
        assert.equal(seen.filter(r=>r.path.startsWith('/api/billing/plan-change')).length,0);
        assert.equal((await subRow()).cancel_at_period_end,false);
        assert.equal(writes('/v1/subscriptions/sub_local').length,0);
        assert.equal(writes('/v1/checkout/sessions').length,0);
        assert.equal(writes('/v1/refunds').length,0);
      }));
      await tests(id + '05','Balance outage blocks purchases and recovers ' + width, () => inBrowser(width, 'pro', async ({page,action,choose,packs,openAccount,saved}) => {
        let broken = true;
        await page.route('**/api/user/tier', async route => broken
          ? route.fulfill({status:503,json:{error:'Billing unavailable'}}) : route.fallback());
        await openAccount();
        assert.equal(await packs.locator('button:enabled').count(),0);
        await choose('free');
        assert.equal(await action.isEnabled(),true);
        assert.equal(writes().length,0);
        broken = false;
        await page.evaluate(()=>window.dispatchEvent(new Event('online')));
        await choose('pro');
        await packs.locator('button:enabled').first().waitFor();
        assert.equal(await packs.locator('button:enabled').count(),3);
        assert.deepEqual(await saved(),[]);
      }));
      await tests(id + '04', 'Upgrade checkout and automatic return ' + width, () => inBrowser(width, 'plus', async ({ page, panel, acct, action, choose, openAccount, seen, saved }) => {
        await usage(300);
        await openAccount();
        await choose('pro');
        await page.getByText(/Estimated monthly credits remaining: 4,700/).waitFor();
        await page.getByText("Dismiss", { exact: true }).first().click({ timeout: 700 }).catch(() => { });
        await action.click();
        await page.waitForURL('https://checkout.invalid/**');
        assert.equal(session.amount_total, 2100);
        markPaid();
        const id = (await order()).id;
        await page.goto('https://decodebook.test/?plan=return&order=' + id, { waitUntil: 'domcontentloaded' });
        await page.waitForFunction(() => !!document.querySelector('input[value="pro"][aria-current="true"]'));
        await acct.getByText(/300\s*\/\s*5,?000 used/i).first().waitFor();
        assert.equal((await balance()).tier, 'pro');
        assert.equal((await order()).status, 'applied');
        assert.equal((await notes()).length, 1);
        assert.equal(writes('/v1/checkout/sessions').length, 1);
        assert.equal(seen.filter(e => e.path === '/api/billing/plan-change/reconcile').length, 1);
        await page.waitForFunction(uid => JSON.parse(localStorage.getItem('db_notif_ledger_v1_' + uid) || '[]').some(n => n.title === 'Switched to Pro'), uid);
        assert.deepEqual(await saved(), ['Switched to Pro']);
        await assertHeading(panel,'Pro renews','Renews');
        assert.deepEqual(await page.evaluate(()=>window.toastHistory),['Switched to Pro']);
        await page.locator('button[aria-live="polite"]').filter({hasText:'Switched to Pro'}).click();
        await page.getByRole('dialog',{name:'My Inbox'}).getByText('Switched to Pro',{exact:true}).waitFor();
        return 'one final receipt after payment';
      }));
      await tests(id+'17','Slow Checkout reconciliation reports progress then one actionable receipt '+width,()=>inBrowser(width,'plus',async({page,action,choose,openAccount,awaitReceipt,saved})=>{
        await openAccount();
        await choose('pro');
        await action.click();
        await page.waitForURL('https://checkout.invalid/**');
        markPaid();
        let release;
        const delay=new Promise(resolve=>{release=resolve;});
        await page.route('**/api/billing/plan-change/reconcile',async route=>{await delay;await route.fallback()});
        try {
          await page.goto('https://decodebook.test/?plan=return&order='+(await order()).id,{waitUntil:'domcontentloaded'});
          try {
            await page.getByText('Checking payment',{exact:true}).waitFor();
          } catch (e) {
            if (verbose) out('Progress diagnostic',await page.evaluate(()=>({
              history:window.toastHistory,account:!!document.querySelector('#manage-plan'),
              open:document.querySelector('button[aria-live="polite"]')?.innerText,
            })));
            throw e;
          }
          assert.deepEqual(await saved(),[]);
        } finally { release(); }
        await awaitReceipt('Switched to Pro');
        await page.locator('button[aria-live="polite"]').filter({hasText:'Switched to Pro'}).waitFor();
        assert.deepEqual(await page.evaluate(()=>window.toastHistory),['Checking payment','Switched to Pro']);
        assert.deepEqual(await saved(),['Switched to Pro']);
      }));
      await tests(id+'13','Exit an unpaid upgrade, retry and replay delivery across two active devices '+width,async()=>{
        // Keep the first checkout open on desktop. Exercise the expired link on mobile.
        const expired=width===390;
        await createUser('plus',{pack:1000,bonus:500});
        await usage(300);
        const original=await subRow();
        const prior=await ledger();
        const title='Switched to Pro';
        const focus=page=>page.evaluate(()=>window.dispatchEvent(new Event('focus')));
        const openInbox=async({page,acct})=>{
          await acct.getByRole('button',{name:'Close',exact:true}).click();
          await page.locator('button').filter({hasText:'MY_INBOX'}).first().evaluate(b=>b.click());
          const inbox=page.getByRole('dialog',{name:'My Inbox'});
          await inbox.waitFor();
          const row=inbox.locator('li').filter({hasText:title});
          await row.waitFor();
          assert.equal(await row.count(),1);
          assert.equal(await inbox.getByText('Checkout closed',{exact:true}).count(),0);
          return row;
        };
        const waitCloud=async(page,column,identity)=>{
          const until=Date.now()+5000;
          while(Date.now()<until) {
            const row=await one('select read_ids,cleared_ids from user_notifications where user_id=$1',[uid]);
            if(row?.[column].includes(identity)) return;
            await page.waitForTimeout(80);
          }
          assert.fail('Cloud flag missing: '+column);
        };
        await inBrowser(expired?1366:390,'plus',async peer=>{
          await peer.openAccount();
          await inBrowser(width,'plus',async own=>{
            const {page,acct,action,choose,saved,seen,awaitReceipt}=own;
            const goToCheckout=async()=>{
              await choose('pro');
              await page.getByText(/Estimated monthly credits remaining: 4,700/).waitFor();
              await action.click();
              await page.waitForURL('https://checkout.invalid/**');
              assert.equal(session.payment_status,'unpaid');
              assert.deepEqual([session.amount_subtotal,session.amount_total],[2000,2100]);
            };
            await own.openAccount();
            await goToCheckout();
            const first=(await order()).id, firstSession=session.id;
            const back=async key=>{
              const target=new URL(writes('/v1/checkout/sessions').at(-1).body[key]);
              assert.equal(target.searchParams.get('order'),(await order()).id);
              assert.equal(target.searchParams.get('plan'),key==='cancel_url'?'cancelled':'return');
              await page.goto('https://decodebook.test/'+target.search,{waitUntil:'domcontentloaded'});
            };
            await back('cancel_url');
            await page.getByText('Checkout closed',{exact:true}).waitFor();
            assert.deepEqual(await page.evaluate(()=>window.toastHistory),['Checkout closed']);
            await acct.getByText(/300\s*\/\s*1,?000 used/i).first().waitFor();
            assert.equal(await own.radio('plus').isChecked(),true);
            assert.equal(await page.evaluate(()=>location.search || sessionStorage.getItem('plan_return')),null);
            assert.deepEqual(walletSummary(await balance()),[700,500,1000,2200]);
            assert.deepEqual(await ledger(),prior);
            await awaitReceipt('Credit pack added');
            assert.deepEqual(await saved(),['Credit pack added']);
            assert.equal(seen.filter(e=>e.path==='/api/billing/plan-change/reconcile').length,0);
            assert.equal(writes('/v1/subscriptions/sub_local').length,0);
            if(expired){
              session.status='expired';
              await event('checkout.session.expired',session);
              await event('checkout.session.expired',session);
              assert.equal((await order()).status,'canceled');
            }
            await goToCheckout();
            assert.equal((await order()).id===first,!expired);
            assert.equal(session.id===firstSession,!expired);
            assert.equal(writes('/v1/checkout/sessions').length,expired?2:1);
            assert.deepEqual(await ledger(),prior);
            markPaid();
            if(expired) await complete();
            await back('success_url');
            await awaitReceipt(title);
            await page.locator('button[aria-live="polite"]').filter({hasText:title}).waitFor();
            assert.deepEqual(await page.evaluate(()=>window.toastHistory),[title]);
            await complete();
            await complete();
            await event('checkout.session.completed',session,200,'evt_replay_'+uid);
            await subscriptionEvent();
            await event('invoice.paid',subscriptionInvoice());
            await event('invoice.payment_succeeded',subscriptionInvoice());
            await focus(peer.page);
            await peer.awaitReceipt(title);
            const after=await subRow();
            assert.equal(after.tier,'pro');
            assert.equal(+after.current_period_start,+original.current_period_start);
            assert.equal(+after.current_period_end,+original.current_period_end);
            assert.equal(after.stripe_subscription_id,original.stripe_subscription_id);
            assert.deepEqual(walletSummary(await balance()),[4700,500,1000,6200]);
            assert.equal(await dbTotal(),6200);
            assert.equal((await notes()).length,1);
            assert.equal((await order()).status,'applied');
            assert.equal(writes('/v1/subscriptions/sub_local').length,1);
            assert.equal(writes('/v1/refunds').length,0);
            for(const view of [own,peer]){
              await view.acct.getByText(/300\s*\/\s*5,?000 used/i).first().waitFor();
              assert.equal(await view.radio('pro').isChecked(),true);
              assert.deepEqual((await view.saved()).sort(),['Credit pack added',title]);
            }
            const receipt=(await ledger()).find(r=>r.type==='subscription');
            const identity='acct-'+uid+'-'+receipt.id;
            const local=await openInbox(own),other=await openInbox(peer);
            assert.equal(await other.getByLabel('Unread').count(),1);
            await local.getByText(title,{exact:true}).click();
            await waitCloud(page,'read_ids',identity);
            await focus(peer.page);
            await other.getByLabel('Unread').waitFor({state:'detached'});
            assert.equal(await other.count(),1);
            await other.getByRole('button',{name:'Clear notification'}).click();
            await waitCloud(peer.page,'cleared_ids',identity);
            await focus(page);
            await local.waitFor({state:'detached'});
            await complete();
            for(const [view,row] of [[own,local],[peer,other]]){
              const restored=view.page.waitForResponse(r=>r.url().includes('/rest/v1/user_notifications') && r.request().method()==='GET');
              await focus(view.page);
              await restored;
              assert.equal(await row.count(),0);
            }
            const flags=await one('select read_ids,cleared_ids from user_notifications where user_id=$1',[uid]);
            assert.ok(flags.read_ids.includes(identity) && flags.cleared_ids.includes(identity));
            assert.equal((await notes()).length,1);
            assert.equal(await dbTotal(),6200);
          },true);
        },true);
        return (expired?'expired':'open')+' retry, 2200 to 6200, one receipt, read and clear synchronized';
      });
      await tests(id + '01', 'Free keeps a 315px panel with locked packs or read-only paid previews ' + width, () => inBrowser(width, 'free', async ({ page, radio, action, choose, packs, panel, openAccount, saved, seen }) => {
        await openAccount();
        const checkFree = async () => {
          await checkPackPreview(packs,'free','LOCKED');
          assert.equal(await radio('free').isChecked(),true);
          assert.equal((await action.innerText()).toLowerCase(),'current');
          assert.equal(await action.isDisabled(),true);
        };
        await checkFree();
        await capture(panel,'free-default-'+width);
        if (width < 600) {
          for (const narrow of [320,360]) {
            await page.setViewportSize({width:narrow,height:844});
            await checkFree();
          }
          await page.setViewportSize({width,height:844});
        }
        for (const plan of ['plus', 'pro']) {
          await choose(plan);
          assert.equal((await action.innerText()).toLowerCase(), 'upgrade');
          await checkPackPreview(packs,plan,'UPGRADE TO UNLOCK');
          assert.equal(await radio(plan).isChecked(),true);
          assert.equal(await action.isEnabled(), true);
          await capture(panel,'free-to-'+plan+'-'+width);
          await choose('free');
          await checkFree();
        }
        assert.equal(seen.filter(r=>r.path.startsWith('/api/') && r.payload).length,0);
        assert.equal(writes().length, 0);
        assert.deepEqual(await saved(), []);
      }));
      await tests(id + '02', 'Plus only buys Plus packs and preview shows 4,000 ' + width, () => inBrowser(width, 'plus', async ({ page, panel, radio, action, choose, packs, openAccount, saved }) => {
        await chargePack('plus');
        await usage(1100);
        await openAccount();
        assert.equal(await radio('plus').isChecked(), true);
        assert.equal(await packs.locator('button:enabled').count(), 3);
        await choose('pro');
        await page.getByText(/Estimated monthly credits remaining: 4,000/).waitFor();
        await checkPackPreview(packs,'pro','UPGRADE TO UNLOCK');
        assert.equal(await action.isEnabled(), true);
        assert.ok((await packs.innerText()).replace(/[,\s]/g, '').includes('20000'));
        assert.deepEqual(await saved(), ['Credit pack added']);
        await choose('free');
        assert.equal((await action.innerText()).toLowerCase(), 'update');
        await checkPackPreview(packs,'free','LOCKED');
        await capture(panel,'plus-to-free-'+width);
        assert.equal(await radio('free').isChecked(),true);
        await choose('plus');
        assert.equal(await radio('plus').isChecked(), true);
        assert.equal(await packs.locator('button:enabled').count(), 3);
        assert.deepEqual(await saved(), ['Credit pack added']);
        return 'preview=4000';
      }));
      await tests(id + '03', 'Pro previews, update and undo in actual UI, four receipts after reload ' + width, () => inBrowser(width, 'pro', async ({ page, acct, radio, action, choose, packs, undoBtn, openAccount, saved, awaitReceipt, seen }) => {
        await openAccount();
        assert.equal(await radio('pro').isChecked(), true);
        assert.equal(await packs.locator('button:enabled').count(), 3);
        await choose('plus');
        const reminder=acct.getByText(/^Plus starts .*Unused Pro monthly credits expire/);
        await assertHeading(acct.locator('#manage-plan'),'Pro renews','Renews');
        await page.getByText(/Unused Pro monthly credits expire then.*No refund for this period/).waitFor();
        await checkPackPreview(packs,'plus','UNLOCKS WHEN PLUS STARTS');
        await capture(acct.locator('#manage-plan'),'pro-to-plus-'+width);
        assert.equal(await reminder.count(),0);
        await choose('free');
        await checkPackPreview(packs,'free','LOCKED');
        await choose('pro');
        assert.deepEqual(await saved(), []);
        assert.equal(writes().length, 0);
        const expected = ['Change to Plus scheduled', 'Scheduled change removed', 'Renewal canceled', 'Subscription resumed'];
        for (const [i, target] of [[0, 'plus'], [2, 'free']]) {
          await choose(target);
          await page.getByText("Dismiss", { exact: true }).first().click({ timeout: 700 }).catch(() => { });
          await action.click();
          await undoBtn.waitFor();
          await subscriptionEvent();
          await subscriptionEvent();
          await awaitReceipt(expected[i]);
          assert.equal((await saved()).length, i + 1);
          assert.equal((await balance()).tier, 'pro');
          const date = new Date(end*1000).toLocaleDateString('en-US',{timeZone:'Asia/Shanghai',month:'short',day:'numeric',year:'numeric'});
          const persistent=target==='plus' ? reminder : acct.getByText(/^Pro cancels /);
          await persistent.waitFor();
          await assertHeading(acct.locator('#manage-plan'),target==='plus'?'Plus starts':'Pro ends',target==='plus'?'Plus on':'Pro ends');
          if(target==='plus'){
            assert.equal(await reminder.innerText(),`Plus starts ${date}. Unused Pro monthly credits expire then. Bonus and purchased credits carry over.`);
            const lines = await reminder.evaluate(el=>Math.round(el.getBoundingClientRect().height / parseFloat(getComputedStyle(el).lineHeight)));
            assert.equal(lines, width>600 ? 1 : 2);
            await openAccount();
            await reminder.waitFor();
            await capture(reminder.locator('..'),'scheduled-plus-'+width);
            assert.deepEqual(await saved(),[expected[i]]);
          } else {
            assert.equal(await persistent.innerText(),`Pro cancels ${date} — reverts to Free. Your credits stay until then.`);
            assert.equal(await reminder.count(),0);
          }
          await undoBtn.evaluate(b => b.click());
          await undoBtn.waitFor({ state: 'detached' });
          await persistent.waitFor({state:'detached'});
          await subscriptionEvent();
          await awaitReceipt(expected[i + 1]);
          await assertHeading(acct.locator('#manage-plan'),'Pro renews','Renews');
          assert.equal((await saved()).length, i + 2);
        }
        assert.deepEqual((await saved()).sort(), expected.slice().sort());
        await openAccount();
        assert.deepEqual((await saved()).sort(), expected.slice().sort());
        await acct.getByRole('button', { name: 'Close', exact: true }).click();
        await page.locator('button').filter({ hasText: 'MY_INBOX' }).first().evaluate(e => e.click());
        const dialog = page.getByRole('dialog', { name: 'My Inbox' });
        await dialog.waitFor();
        for (const title of expected)
          assert.equal(await dialog.getByText(title, { exact: true }).count(), 1, title);
        assert.equal(seen.filter(e => e.path === '/api/billing/plan-change').length, 2);
        assert.equal(seen.filter(e => e.path === '/api/billing/plan-change/undo').length, 2);
        return '4 receipts, no preview, Pro restored';
      }));
      await tests(id+'12','All six active pack buttons after preview use the selected size and current price '+width,async()=>{
        for (const tier of ['plus','pro']) {
          await inBrowser(width,tier,async({page,openAccount,packs,choose,seen})=>{
            for (const [index,pack] of client.CREDIT_PACKS[tier].entries()) {
              await openAccount();
              if(width<600) await page.setViewportSize({width:[320,360,390][index],height:844});
              await choose(tier==='plus'?'pro':'plus');
              await checkPackPreview(packs,tier==='plus'?'pro':'plus',tier==='plus'?'UPGRADE TO UNLOCK':'UNLOCKS WHEN PLUS STARTS');
              await choose(tier);
              await page.getByText('Dismiss',{exact:true}).first().click({timeout:700}).catch(()=>{});
              const buy=packs.locator('button:enabled');
              assert.equal(await buy.count(),3);
              assert.equal(await packs.locator('.pack-preview-status').count(),0);
              assert.equal(await panelBottomGap(buy.nth(index)),16);
              const layout=await buy.nth(index).evaluate(el=>{
                const c=document.getElementById(el.getAttribute('aria-describedby'));
                const b=el.getBoundingClientRect(),r=c.getBoundingClientRect();
                return [r.height,b.height,b.top-r.bottom,b.left===r.left,b.width===r.width,c.scrollWidth<=c.clientWidth+1];
              });
              assert.deepEqual(layout,[68,33,9.5,true,true,true]);
              assert.equal(writes('/v1/checkout/sessions').length,index);
              await buy.nth(index).click();
              await page.waitForURL('https://checkout.invalid/**');
              assert.equal(writes('/v1/checkout/sessions').length,index+1);
              assert.equal(seen.filter(e=>e.path==='/api/stripe/pack-checkout').at(-1).payload.priceId,'price_'+tier+'_'+pack.type);
              assert.equal(session.metadata.pack_type,pack.type);
              assert.equal(session.metadata.pack_tier,tier);
              assert.equal(Number(session.metadata.credits),pack.credits);
              assert.equal(session.amount_subtotal,pack.priceCents);
              assert.equal(session.mode,'payment');
            }
            assert.equal(seen.filter(e=>e.path==='/api/billing/plan-change' || e.path==='/api/stripe/checkout').length,0);
            assert.equal((await balance()).pack_credits,0);
          });
        }
      });
    }
  }
  finally {
    await browser.close();
  }
}
await finish();
