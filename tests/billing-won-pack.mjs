// node tests/billing-won-pack.mjs
// Synthetic data in a fresh local PostgreSQL instance. No secrets or network.
import {PGlite} from '@electric-sql/pglite';
import {randomUUID} from 'node:crypto';
import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';
import {fixture, migrations} from './billing-schema.mjs';

const read = file => readFileSync(new URL('../' + file, import.meta.url), 'utf8');
const audit = read('sql/_audit/billing_won_pack_review.sql');
const lookup = audit.replace('values (null::boolean, null::text, null::text, null::text)',
  'values ($1::boolean, $2::text, $3::text, $4::text)');
assert.notEqual(lookup, audit);
const db = new PGlite();
const rows = async (sql, values = []) => (await db.query(sql, values)).rows;
const value = async (...args) => Object.values((await rows(...args))[0])[0];
const key = [false, 'direct', 'dp_fake', 'pi_fake'];
const redacted = report => {
  assert.doesNotMatch(JSON.stringify(report), /(?:cus|pi|cs|dp|ch|re|du|evt)_fake|[a-f0-9]{8}-[a-f0-9]{4}-/);
  for (const row of report) {
    if (row.reason === 'verify_case_key') assert.equal(row.case_key, null);
    else assert.match(row.case_key, /^[a-f0-9]{24}$/);
  }
};
const findCase = async (expected, args=key) => {
  const report = await rows(lookup, args);
  redacted(report);
  assert.equal(report.length, 1);
  assert.equal(report[0].reason, expected);
  return report[0];
};
const check = async (...expected) => {
  await db.exec('begin read only');
  try {
    const report = await rows(audit);
    assert.deepEqual(report.map(row => row.reason).sort(), expected.sort());
    assert.ok(report.every(row => row.payment_mode === 'sandbox'));
    redacted(report);
    return report;
  } finally { await db.exec('rollback'); }
};
try {
  await db.exec(fixture);
  for (const file of migrations) {
    await db.exec(read(file).replace('CREATE SCHEMA public;', 'CREATE SCHEMA IF NOT EXISTS public;'));
    if (file === 'schema.sql') await db.exec('reset search_path; set row_security=on; set check_function_bodies=true;');
  }
  const user = randomUUID();
  await rows('insert into auth.users(id) values ($1)', [user]);
  await rows('insert into profiles(id,first_seen_at,free_carried_over) values ($1,now(),true)', [user]);
  await rows("insert into subscriptions(user_id,stripe_customer_id,tier,status,current_period_start) values ($1,'cus_fake','plus','active',now())", [user]);
  await rows('select add_bonus_credits($1,500)',[user]);
  const wallet = async () => {
    const b = await value('select get_user_credits($1)',[user]);
    const available = Number(await value('select get_available_with_holds($1)',[user]));
    return [b.tier,b.credits_used,b.bonus_credits,b.pack_credits,b.pack_purchased,available];
  };
  const start = ['plus',0,500,0,0,1500];
  assert.deepEqual(await wallet(), start);
  const initial = Number(await value('select count(*) from credit_ledger'));
  const proof = {intent:'pi_fake',charge:'ch_fake',customer:'cus_fake',currency:'usd',amount:1049,
    source:'credit_pack',source_id:'cs_fake',owner:user};
  const dispute = funds => value("select billing_track_reversal('direct',false,'dispute','dp_fake',$1::jsonb)",
    [JSON.stringify({...proof,disputed:1049,funds})]);
  const fulfill = () => value("select billing_fulfill_pack('direct',false,$1,'cs_fake','pi_fake','S',1000,1049,'cus_fake')", [user]);
  const hold = async (id, session='cs_fake') => {
    const token = await value("select billing_claim_event('direct',false,$1,'checkout.session.completed',$2,'pi_fake',null)", [id,session]);
    if (token !== 'done') assert.equal(await value("select billing_finish_event('direct',false,$1,$2::uuid,'review','pack_payment_check')", [id,token]),true);
    return token;
  };

  await check();
  await dispute('needs_response');
  assert.equal(await fulfill(),'review');
  await hold('evt_one');
  await check();
  await findCase('verify_dispute');
  await dispute('won');
  assert.equal(await hold('evt_one'),'done');
  await hold('evt_two');
  const missing='won_pack_without_fulfillment';
  const [row] = await check(missing);
  assert.deepEqual([row.held_sessions,row.purchase_rows,row.fulfilled_rows].map(Number),[1,0,0]);
  assert.deepEqual(await wallet(),start);
  await db.exec('begin read only');
  try {
    assert.deepEqual(await findCase(missing), row);
    for (const badKey of [[true,...key.slice(1)], [false,'another',...key.slice(2)],
      [false,'direct','dp_other','pi_fake'], [false,'direct','dp_fake','pi_other'],
      [null,...key.slice(1)], [false,null,null,null], [false,'direct','  ','pi_fake']]) {
      const failed = await findCase('verify_case_key',badKey);
      assert.ok(Object.entries(failed).every(([field,v]) => field==='reason' || v===null));
    }
  } finally { await db.exec('rollback'); }
  const old = await rows(read('sql/_audit/billing_release_check.sql'));
  assert.equal(old.length,23);
  assert.deepEqual(old.filter(r=>r.level!=='info' && Number(r.n)!==0),[]);

  // Exercise alternative outcomes on the same facts without leaking between branches.
  const branch = async test => {
    await db.exec('begin');
    try { await test(); } finally { await db.exec('rollback'); }
  };
  // Run the SELECT directly inside a branch to keep the fixture transaction open.
  const reasons = async () => (await rows(audit)).map(r=>r.reason);
  await branch(async () => {
    assert.equal(await fulfill(),'granted');
    for (let i=0;i<3;i++) assert.equal(await fulfill(),'duplicate');
    assert.deepEqual(await wallet(),['plus',0,500,1000,1000,2500]);
    assert.equal(Number(await value("select count(*) from credit_ledger where type='purchase' and delta=1000")),1);
    assert.equal(Number(await value('select count(*) from credit_pack_purchases where fulfilled_at is not null')),1);
    assert.deepEqual(await reasons(),['verify_late_delivery']);
    const recorded = await findCase('verify_late_delivery');
    assert.equal(recorded.case_key,row.case_key);
    assert.equal(Number(recorded.ledger_candidates),1);
    await rows("update credit_pack_purchases set amount_cents=999 where stripe_payment_intent='pi_fake'");
    assert.deepEqual(await reasons(),['verify_pack_purchase']);
  });
  // A grant before the dispute stays off the exception report. It can still be
  // verified explicitly even after the customer has spent pack credits.
  await branch(async () => {
    assert.equal(await fulfill(),'granted');
    await rows("update billing_events set first_seen_at=now()+interval '1 hour'");
    await rows("update payment_reversals set created_at=now()+interval '2 hours', resolved_at=now()+interval '3 hours'");
    assert.deepEqual(await reasons(),[]);
    await findCase('purchase_recorded');
    await rows("insert into usage_logs(user_id,usage_id,action,credits_cost) values($1,gen_random_uuid(),'chat',2500)",[user]);
    assert.equal((await wallet()).at(-1),0);
    await findCase('purchase_recorded');
    assert.equal(await fulfill(),'duplicate');
    assert.equal((await wallet()).at(-1),0);
  });
  // A purchase marker on its own, or two equally plausible ledger entries, needs review.
  await branch(async () => {
    assert.equal(await fulfill(),'granted');
    await rows("insert into credit_ledger(user_id,delta,type,reason) values($1,1000,'purchase','Credit pack')",[user]);
    assert.equal(Number((await findCase('verify_pack_ledger')).ledger_candidates),2);
    await rows("delete from credit_ledger where type='purchase'");
    assert.deepEqual(await reasons(),['verify_pack_ledger']);
    assert.equal(Number((await findCase('verify_pack_ledger')).ledger_candidates),0);
  });
  // Same user, amount and time, two distinct orders. A refund on the other one has no effect.
  await branch(async () => {
    const other={...proof,intent:'pi_fake2',charge:'ch_fake2',source_id:'cs_fake2'};
    await value("select billing_track_reversal('direct',false,'dispute','dp_fake2',$1::jsonb)",
      [JSON.stringify({...other,disputed:1049,funds:'won'})]);
    await rows("update payment_reversals set resolved_at=now() where kind='dispute'");
    const both=await rows(audit);
    assert.deepEqual(both.map(r=>r.reason),[missing,missing]);
    assert.equal(new Set(both.map(r=>r.case_key)).size,2);
    const second=[false,'direct','dp_fake2','pi_fake2'];
    assert.notEqual((await findCase(missing,second)).case_key,row.case_key);
    await findCase('verify_case_key',[false,'direct','dp_fake','pi_fake2']);
    assert.equal(await value("select billing_fulfill_pack('direct',false,$1,'cs_fake2','pi_fake2','S',1000,1049,'cus_fake')",[user]),'granted');
    await value("select billing_track_reversal('direct',false,'refund','pi_fake2',$1::jsonb)",
      [JSON.stringify({...other,settled:1049,funds:'succeeded',refund_ids:['re_fake2']})]);
    assert.equal(await value("select billing_reverse_pack('direct',false,'pi_fake2',1049,'cus_fake')"),'debited');
    assert.deepEqual(await wallet(),start);
    assert.equal((await findCase(missing)).case_key,row.case_key);
    await findCase('verify_pack_refund',second);
  });
  await branch(async () => {
    await rows("update subscriptions set stripe_customer_id='cus_changed'");
    await findCase('verify_pack_identity');
  });
  await branch(async () => {
    await rows("update payment_reversals set dispute_cents=100 where kind='dispute'");
    await findCase('verify_dispute');
  });
  await branch(async () => {
    await value("select billing_track_reversal('direct',false,'dispute','dp_fake2',$1::jsonb)",
      [JSON.stringify({...proof,disputed:1049,funds:'needs_response'})]);
    assert.deepEqual(await reasons(),['verify_dispute']);
    assert.equal(await fulfill(),'review');
    // An inconsistent payment identifier sharing the same charge still needs review.
    await rows("update payment_reversals set payment_intent='pi_conflict' where reference='dp_fake2'");
    await findCase('verify_dispute');
  });
  await branch(async () => {
    for (const [scope, mode] of [['direct',true], ['another',false]]) {
      await value("select billing_track_reversal($1,$2,'dispute','dp_fake',$3::jsonb)",
        [scope,mode,JSON.stringify({...proof,disputed:1049,funds:'won'})]);
      const match=await findCase(missing,[mode,scope,'dp_fake','pi_fake']);
      assert.equal(match.payment_mode,mode?'live':'sandbox');
    }
    assert.equal(new Set((await rows(audit)).map(r=>r.case_key)).size,3);
  });
  await branch(async () => {
    await hold('evt_other','cs_fake_other');
    assert.deepEqual(await reasons(),['verify_pack_identity']);
  });
  await branch(async () => {
    await rows("update payment_reversals set source='unknown',source_id=null where kind='dispute'");
    assert.deepEqual(await reasons(),['verify_pack_identity']);
    await rows("update billing_events set result_code='pack_order_mismatch'");
    assert.deepEqual(await reasons(),['verify_pack_identity']);
    await rows("update billing_events set livemode=true");
    assert.deepEqual(await reasons(),[]);
    await rows("update billing_events set livemode=false,account_scope='other'");
    assert.deepEqual(await reasons(),[]);
    // Even when no held Checkout is visible, a later purchase on the original
    // payment is evidence that this unknown-source dispute needs reconciliation.
    assert.equal(await fulfill(),'granted');
    assert.deepEqual(await reasons(),['verify_pack_identity']);
  });
  await branch(async () => {
    await rows("update payment_reversals set funds_status='lost' where kind='dispute'");
    await findCase('verify_dispute');
    assert.deepEqual(await reasons(),[]);
  });
  await check(missing);
  const refund = settled => value("select billing_track_reversal('direct',false,'refund','pi_fake',$1::jsonb)",
    [JSON.stringify({...proof,funds:settled===1049?'succeeded':'partial',settled,refund_ids:['re_fake']})]);
  await branch(async () => {
    await value("select billing_track_reversal('direct',false,'refund','pi_fake',$1::jsonb)",
      [JSON.stringify({...proof,funds:'pending',refund_ids:['re_fake']})]);
    await findCase('verify_pack_refund');
    assert.equal(await fulfill(),'review');
  });
  await branch(async () => {
    await rows(`insert into billing_events(account_scope,livemode,event_id,event_type,object_id,payment_intent,reversal,state)
      values('direct',false,'evt_fake','charge.refunded','ch_fake','pi_fake','full','retry')`);
    await findCase('verify_pack_refund');
  });
  await branch(async () => {
    await rows(`insert into payment_reversals(account_scope,livemode,kind,reference,funds_status,result_code)
      values('direct',false,'refund','pi_fake','unknown','refund_lookup')`);
    await findCase('verify_pack_refund');
  });
  await refund(100);
  assert.equal(await fulfill(),'review');
  await check('verify_pack_refund');
  await refund(1049);
  assert.equal(await fulfill(),'already_refunded');
  await check('verify_pack_refund');
  assert.equal(await value("select billing_reverse_pack('direct',false,'pi_fake',1049,'cus_fake')"),'blocked');
  await check();
  assert.equal((await findCase('refund_recorded_before_grant')).case_key,row.case_key);
  assert.equal(await value("select billing_reverse_pack('direct',false,'pi_fake',1049,'cus_fake')"),'duplicate');
  await rows("update payment_reversals set charge_id='ch_other' where kind='refund'");
  await check('verify_pack_refund');
  assert.equal(Number(await value('select count(*) from credit_pack_purchases')),0);
  assert.equal(Number(await value('select count(*) from credit_ledger')),initial);
  assert.deepEqual(await wallet(),start);
  console.log('PASS won pack review · read-only lookup, case separation, identity, ledger, refunds, 1500 held, 2500 after one simulated grant + three replays');
} finally {
  await db.close();
}
