// Local-only contract for the two copy-and-run Production audits. No connection URL is used.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { fixture, migrations } from './billing-schema.mjs';

const read = path => readFileSync(new URL('../' + path, import.meta.url), 'utf8');
const db = new PGlite();
const manual = randomUUID(), other = randomUUID(), quote = randomUUID(), legacy = randomUUID();
const row = async (sql,args=[]) => (await db.query(sql,args)).rows[0];
const scalar = async (...args) => Object.values(await row(...args))[0];
const available = () => scalar('select public.get_available_with_holds($1)',[manual]);
const release = read('sql/_audit/billing_production_release_check.sql');
const original = release.slice(release.indexOf('with target as ('),release.lastIndexOf('\nselect level,metric,n'));
const sqlFor = when => read('sql/_audit/billing_051_production_' + when + '.sql');
let cases = 0;

async function audit(when,assessment) {
  const sql = sqlFor(when);
  assert.ok(original.length > 4000 && sql.includes(original),'keep the 23 Production checks in sync');
  // Use the single-statement query interface as well as a read-only transaction.
  await db.exec('begin read only');
  try {
    const { rows } = await db.query(sql);
    assert.equal(rows.length,1);
    const a = rows[0];
    assert.equal(a.stage,when + '_051');
    assert.equal(a.assessment,assessment,JSON.stringify(a));
    for (const privateValue of [manual,other,quote,legacy,'cus_fixture','fixture title','fixture_event'])
      assert.ok(!JSON.stringify(a).includes(privateValue),'aggregate output only');
    cases++;
    return a;
  } finally {
    await db.exec('rollback');
  }
}

// Make an isolated change in the disposable fixture, check the public audit, then undo the change.
async function anomaly(when,mutate,expect,verify,undo) {
  await db.exec(mutate);
  try { verify(await audit(when,expect)); }
  finally { await db.exec(undo); }
}

try {
  const migration = migrations.find(f=>f.includes('/051_'));
  assert.equal(migration,'sql/051_chat_credit_protection.sql');
  await db.exec(fixture);
  for (const f of migrations) {
    if (f === migration) break;
    if (f.includes('/047b_')) {
      await db.query('insert into auth.users(id) values ($1),($2)',[manual,other]);
      await db.query("insert into profiles(id,first_seen_at,free_carried_over) values ($1,now()-interval '8 months',true),($2,now()-interval '8 months',false)",[manual,other]);
      await db.query("insert into subscriptions(user_id,stripe_customer_id,tier,status,current_period_start) values ($1,'cus_fixture','plus','active',now()-interval '7 months')",[manual]);
      await db.query("insert into usage_logs(action,user_id,usage_id,credits_cost) select 'fixture',$1,gen_random_uuid(),case when i<=116 then 1 else 0 end from generate_series(1,328) i",[manual]);
      await db.query('insert into bonus_credits(user_id,balance) values ($1,9940)',[other]);
    }
    await db.exec(read(f).replace('CREATE SCHEMA public;','CREATE SCHEMA IF NOT EXISTS public;'));
    if (f==='schema.sql') await db.exec('reset search_path; set row_security=on; set check_function_bodies=true;');
  }
  const initial = await audit('before','ready_for_review');
  assert.deepEqual(initial.blocks,{});
  assert.deepEqual(initial.reviews,{});
  assert.deepEqual(initial.manual_plus,{basis_used:116,expected_basis:116,allowance:1000,new_allowance_used:0});
  assert.equal(Number(initial.legacy_rows),328);
  assert.equal(Number(initial.bonus_balance),9940);
  assert.equal(await available(),884);
  await anomaly('before','create table billing_chat_requests(id integer)','stop',
    a=>assert.equal(a.names_available,false),'drop table billing_chat_requests');
  await anomaly('before','create function billing_chat_finish(integer) returns integer language sql as $$ select $1 $$','stop',
    a=>assert.equal(Number(a.chat_rpcs),1),'drop function billing_chat_finish(integer)');
  await anomaly('before','alter table usage_logs alter column wallet_version set default 1','stop',
    a=>assert.equal(a.version_2_default,false),'alter table usage_logs alter column wallet_version set default 2');
  await anomaly('before','alter table usage_logs disable trigger trg_deplete_wallet','stop',
    a=>assert.equal(Number(a.active_wallet_triggers),0),'alter table usage_logs enable trigger trg_deplete_wallet');
  await anomaly('before','update subscriptions set basis_used=117','review',
    a=>assert.equal(a.known_plus_preserved,false),'update subscriptions set basis_used=116');
  await anomaly('before',"insert into billing_events(account_scope,livemode,event_id,event_type,object_id,state) values ('direct',false,'fixture_event','synthetic','fixture','processed')",'stop',
    a=>assert.equal(a.blocks['05 test_in_production'],1),'delete from billing_events');
  await anomaly('before',"insert into billing_events(account_scope,livemode,event_id,event_type,object_id,state) values ('direct',true,'fixture_event','synthetic','fixture','retry')",'review',
    a=>assert.equal(a.reviews['12 expired_or_retrying_events'],1),'delete from billing_events');

  assert.ok((await scalar('select public.reserve_credits($1,$2,17)',[manual,legacy])).ok);
  const pre = await audit('before','in_flight');
  assert.equal(Number(pre.active_holds),1);
  await db.exec(read(migration));
  const post = await audit('after','in_flight');
  for (const k of ['legacy_rows','metered_rows','bonus_balance','pack_balance','manual_plus','active_holds'])
    assert.deepEqual(post[k],pre[k],k);
  assert.equal(Number(post.chat_rpcs),4);
  assert.ok(post.private_tables && post.worker_only && post.chat_indexes);
  assert.equal((await audit('before','stop')).names_available,false);
  assert.equal(await available(),867);

  await anomaly('after','grant select on billing_chat_requests to service_role','stop',
    a=>assert.equal(a.private_tables,false),'revoke select on billing_chat_requests from service_role');
  await anomaly('after','grant select(state) on billing_chat_requests to anon','stop',
    a=>assert.equal(a.private_tables,false),'revoke select(state) on billing_chat_requests from anon');
  await anomaly('after','alter table billing_usage_adjustments disable row level security','stop',
    a=>assert.equal(a.private_tables,false),'alter table billing_usage_adjustments enable row level security');
  await anomaly('after','revoke execute on function billing_chat_finish(uuid,uuid,jsonb) from service_role','stop',
    a=>assert.deepEqual(a.routine_drift,['billing_chat_finish']),'grant execute on function billing_chat_finish(uuid,uuid,jsonb) to service_role');
  await anomaly('after','grant execute on function billing_chat_status(uuid,uuid,boolean) to authenticated','stop',
    a=>assert.equal(a.worker_only,false),'revoke execute on function billing_chat_status(uuid,uuid,boolean) from authenticated');

  const q = await scalar("select public.billing_chat_quote($1,$2,repeat('a',64),'gemini-3.6-flash','fixture',1539,2048,6)",[manual,quote]);
  assert.equal(q.available,867);
  assert.equal(Number((await audit('after','in_flight')).quoted),1);
  const start = await scalar("select public.billing_chat_start($1,$2,repeat('a',64),6)",[manual,quote]);
  assert.equal(start.dispatch,true);
  assert.equal(Number((await audit('after','in_flight')).running),1);
  assert.equal(await available(),861);
  await anomaly('after',"update credit_reservations set expires_at=now()-interval '1 minute' where credits=6",'stop',
    a=>assert.equal(Number(a.expired_running),1),
    'update credit_reservations h set expires_at=r.hold_until from billing_chat_requests r where h.usage_id=r.usage_id');
  const result = JSON.stringify({outcome:'measured',input:1539,output:143,supplier:1691,extra:0,credits:2,book:'fixture title'});
  for(let i=0;i<2;i++)
    assert.equal((await scalar('select public.billing_chat_finish($1,$2,$3::jsonb)',[manual,quote,result])).charged,2);
  assert.equal(await available(),865);
  for(let i=0;i<2;i++)
    await db.query("insert into usage_logs(action,user_id,usage_id,credits_cost) values ('fixture',$1,$2,17) on conflict (usage_id) do nothing",[manual,legacy]);
  const done = await audit('after','ready_for_review');
  assert.equal(await available(),865);
  assert.equal(Number(done.settled),1);
  assert.equal(Number(done.metered_rows),2);
  assert.equal(Number(done.active_holds),0);
  assert.equal(done.manual_plus.basis_used,116);
  assert.equal(done.manual_plus.new_allowance_used,19);
  assert.equal(Number(done.bonus_balance),9940);
  const legacyCheck = await row(read('sql/_audit/billing_047b_production_after.sql'));
  assert.equal(legacyCheck.unbound_plus_wallet.monthly_used,135);
  for (const k of ['missing','uncovered','mismatch','legacy_allocated','legacy_basis_mismatch','settled_holds'])
    assert.equal(Number(legacyCheck[k]),0,k);
  await anomaly('after',"update usage_logs set credits_cost=3 where action='chat'",'stop',
    a=>{ assert.equal(Number(a.chat_issues),1);assert.equal(Number(a.allocation_issues),1); },
    "update usage_logs set credits_cost=2 where action='chat'");
  await anomaly('after',"update usage_logs set input_tokens=1 where action='chat'",'stop',
    a=>assert.equal(Number(a.chat_issues),1),"update usage_logs set input_tokens=1539 where action='chat'");
  await audit('after','ready_for_review');
  console.log('PASS Production audits on offline fixtures',JSON.stringify({cases,legacyRows:328,oldBasis:116,
    aggregateBonus:9940,initialAvailable:884,legacyHold:17,chatCharged:2,finalAvailable:865,settled:1,holds:0}));
} finally {
  await db.close();
}
