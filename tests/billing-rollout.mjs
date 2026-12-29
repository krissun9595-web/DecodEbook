// Local rollout rehearsal. This test uses only synthetic records in a disposable
// in-memory PostgreSQL database. It reads no credentials and contacts no service.
import {PGlite} from '@electric-sql/pglite';
import {fixture, migrations} from './billing-schema.mjs';
import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';
import ts from 'typescript';

const read = name => readFileSync(new URL('../' + name, import.meta.url), 'utf8');
const db = new PGlite();
const rows = async sql => (await db.query(sql)).rows;
const audit = read('sql/_audit/billing_045_data_check.sql');
const liveBaseline = read('sql/_audit/billing_production_baseline.sql');
const config = ts.parseConfigFileTextToJson('wrangler.jsonc',read('wrangler.jsonc')).config;
for(const tier of ['PLUS','PRO']) {
  const name='STRIPE_'+tier+'_PRICE_ID';
  assert.ok(liveBaseline.includes("('"+tier.toLowerCase()+"','"+config.vars[name]+"')"));
  assert.ok(!liveBaseline.includes(config.env.staging.vars[name]));
}
const migrationFlags=['orders_045','events_046','allocations_047','sync_048','checkout_049','wallet_047b','reversals_050'];
async function baseline(installed) {
  await db.exec('begin read only');
  try {
    const [result]=await rows(liveBaseline);
    for(const flag of migrationFlags) assert.equal(result[flag],installed,flag);
    assert.equal(Number(result.active_wallet_triggers),1);
    return result;
  } finally {
    await db.exec('rollback');
  }
}
const legacyAudit = read('sql/_audit/billing_047b_legacy_check.sql');
const after046 = read('sql/_audit/billing_046_after.sql');
const target = audit.match(/'([0-9a-f-]{36})'::uuid as target_user/i)?.[1];
assert.ok(target && after046.includes(target), 'Audit target mismatch');
// Do not use the real ID for the local sample.
const uid = '00000000-0000-4000-8000-000000000046';
const local = sql => sql.replaceAll(target,uid);
const summary = async () => (await rows(local(audit))).map(r=>Number(r.n));
const expected = [1,0,0,0,0,0,0,1,0,0,0,0,0,0,0,0,14,0,0,0,0,0,0,1,0,21136,22000,213,0,0];
const expectedAccount = {
  tier:'pro',stop_at_period_end:false,monthly_allowance:5000,monthly_used:0,
  pack_balance:21136,pack_purchased:22000,bonus:213,active_holds:0,available:26349,subscription_receipts:14,
};
const verify = async () => {
  const [check] = await rows(local(after046));
  for(const key of ['rls_enabled','events_private','rpc_private','action_unique','inbox_protected','service_ready'])
    assert.equal(check[key],true,key);
  for(const key of ['review','needs_retry','expired_lease','live_events'])
    assert.equal(Number(check[key]),0,key);
  assert.deepEqual(check.staging_account,expectedAccount);
  assert.deepEqual(await summary(),expected);
  assert.equal((await rows(after046))[0].staging_account,null);
};
try {
  await db.exec(fixture);
  for(const file of migrations) {
    const sql=read(file);
    if (file==='schema.sql') {
      await db.exec(sql.replace('CREATE SCHEMA public;', 'CREATE SCHEMA IF NOT EXISTS public;'));
      await db.exec('reset search_path; set row_security = on; set check_function_bodies = true;');
      continue;
    }
    if(file.includes('/045_')) {
      const empty=await baseline(false);
      assert.equal(Number(empty.subscription_rows),0);
      await db.exec('begin');
      try {
        // Equivalent price names in different Stripe modes must not be interchangeable.
        await db.exec(`insert into auth.users(id,email) values('${uid}','legacy@example.invalid');
          insert into public.profiles(id,first_seen_at,free_carried_over) values('${uid}',now()-interval '45 days',true);
          insert into public.subscriptions(user_id,tier,status,stripe_subscription_id,stripe_customer_id,stripe_price_id,
            current_period_start,current_period_end) values('${uid}','pro','active','sub_old','cus_old',
            '${config.vars.STRIPE_PLUS_PRICE_ID}',now()-interval '1 day',now()+interval '27 days');
          insert into public.credit_pack_purchases(user_id,stripe_session_id,pack_type,credits,amount_cents)
            values('${uid}','cs_test_fixture','S',1000,999)`);
        const [mismatch]=await rows(liveBaseline);
        assert.equal(Number(mismatch.inspect_tier_price),1);
        assert.equal(Number(mismatch.inspect_test_packs),1);
        assert.equal(Number(mismatch.inspect_unknown_price),0);
        await db.query("update public.subscriptions set stripe_price_id=$1 where user_id=$2",
          [config.env.staging.vars.STRIPE_PRO_PRICE_ID,uid]);
        assert.equal(Number((await rows(liveBaseline))[0].inspect_unknown_price),1);
        await db.exec("update public.subscriptions set stripe_subscription_id=null");
        const [manual]=await rows(liveBaseline);
        assert.equal(Number(manual.inspect_manual_tiers),1);
        assert.equal(Number(manual.inspect_unknown_price),0);
      } finally {
        await db.exec('rollback');
      }
      assert.deepEqual(await baseline(false),empty);
      console.log('PASS pre-045 production baseline, old price, test-mode pack and manual tier detection on fixtures');
    }
    if(file.includes('/046_')) {
      const checks=await rows(read('sql/_audit/billing_046_schema_check.sql'));
      assert.equal(checks.filter(r=>r.result==='missing').length,0);
      assert.deepEqual(checks.filter(r=>r.result==='inspect').map(r=>r.object_name),['usage_logs user and timestamp']);
      assert.equal(checks.filter(r=>r.result==='available').length,4);
      // The totals match the 30 read-only Staging indicators. The illustrative
      // order, inbox entry, timestamps and purchases are not production records.
      await db.exec(`
        insert into auth.users(id,email) values('${uid}','fixture@example.invalid');
        insert into profiles(id,first_seen_at,free_carried_over) values('${uid}',now()-interval '45 days',true);
        insert into subscriptions(user_id,tier,status,stripe_subscription_id,stripe_customer_id,current_period_start,
          current_period_end,stripe_price_id,cancel_at_period_end,pack_credits_balance,pack_credits_purchased)
        values('${uid}','pro','active','sub_test','cus_test',now()-interval '3 days',now()+interval '27 days','price_pro',false,21136,22000);
        insert into bonus_credits(user_id,balance) values('${uid}',213);
        -- Match the observed total count only. The distribution and costs below are synthetic.
        insert into public.usage_logs(user_id,action,model,credits_cost,usage_id,created_at)
        select '${uid}','sample','mock',case when i%10=0 then 1 else 0 end,
               gen_random_uuid(),now()-interval '6 days'-i*interval '1 minute'
          from generate_series(1,4584) i;
        insert into credit_pack_purchases(user_id,stripe_session_id,stripe_payment_intent,pack_type,credits,amount_cents,fulfilled_at)
        values('${uid}','cs_a','pi_a','S',1000,1049,now()-interval '10 days'),
              ('${uid}','cs_b','pi_b','S',1000,1049,now()-interval '3 days'),
              ('${uid}','cs_c','pi_c','L',20000,9449,now()-interval '1 day');
        insert into plan_change_orders(user_id,stripe_subscription_id,kind,status,from_tier,to_tier,
           period_start,period_end,paid_at,applied_at,amount_cents,amount_total_cents,currency,payment_intent_id)
        select user_id,stripe_subscription_id,'upgrade_pro','applied','plus','pro',current_period_start,current_period_end,
           now()-interval '2 days',now()-interval '2 days',2000,2100,'usd','pi_up' from subscriptions where user_id='${uid}';
        insert into credit_ledger(user_id,type,delta,reason,created_at)
        select '${uid}','subscription',0,'Sample '||i,now()-i*interval '1 minute' from generate_series(1,14) i;
        insert into user_notifications(user_id,items) values('${uid}','[{"id":"acct-local"}]'::jsonb);
      `);
      assert.deepEqual(await summary(),expected);
      console.log('PASS 045 input matches all 30 read-only counters, same single index advisory');
      await db.exec(sql.split(/^commit;\s*$/m)[0]+'rollback;');
      assert.deepEqual(await summary(),expected);
      assert.equal((await rows("select to_regclass('public.billing_events') as events"))[0].events,null);
      console.log('PASS 046 rollback preserves 30 indicators');
      await db.exec(sql);
      await verify();
      console.log('PASS 046 permissions, counters and balance');
    }
    if(file.includes('/047b_')) {
      const [check] = await rows(read('sql/_audit/billing_047b_before.sql'));
      assert.ok(check.has_049 && check.unique_usage_id);
      assert.equal(Number(check.active_wallet_triggers),1);
      for(const key of ['existing_allocations','active_holds','negative_usage','missing_start','negative_bonus','review_legacy_upgrades','review_delinquent','inspect_period','expired_paid_proofs','inspect_wallet','open_billing_issues'])
        assert.equal(Number(check[key]),0,key);
      // One current-period legacy row on an upgraded Pro triggers review.
      // Roll the whole local example back before replaying the zero-usage fixture.
      await db.exec('begin;');
      try {
        await db.exec(`insert into public.usage_logs(user_id,action,model,credits_cost,cost_cents,usage_id)
          values('${uid}','sample','mock',1100,0,gen_random_uuid())`);
        await db.exec(sql.replace(/^begin;\s*$/m,'').replace(/^commit;\s*$/m,''));
        const [history] = await rows(legacyAudit);
        for (const key of ['paid_with_legacy_usage','review_legacy_upgrades','manual_review'])
          assert.equal(Number(history[key]),1,key);
        assert.equal(Number(history.legacy_basis_mismatch),0);
        await db.exec("update public.subscriptions set basis_used=1000 where user_id='"+uid+"'");
        assert.equal(Number((await rows(legacyAudit))[0].legacy_basis_mismatch),1);
      } finally {
        await db.exec('rollback;');
      }
      console.log('PASS 047b retrospective review detects a legacy upgrade and a wrong basis, then rolls back');
    }
    await db.exec(sql);
    if(file.includes('/047b_')) {
      const [check] = await rows(local(read('sql/_audit/billing_047b_after.sql')));
      assert.equal(Number(check.active_wallet_triggers),1);
      for(const key of ['review','active_holds','legacy_allocated','missing','uncovered','mismatch','settled_holds'])
        assert.equal(Number(check[key]),0,key);
      assert.deepEqual(check.staging_account,expectedAccount);
      assert.equal(Number(check.legacy_count),4584);
      assert.equal(Number(check.new_count),0);
      const [legacy] = await rows(legacyAudit);
      assert.equal(legacy.unique_usage_id,true);
      assert.ok(legacy.usage_triggers.includes('trg_deplete_wallet'));
      for(const [key,val] of Object.entries(legacy)) {
        if(key==='usage_triggers'||key==='unique_usage_id')continue;
        assert.equal(Number(val),key==='paid_rows'?1:0,key);
      }
      console.log('PASS 047b retrospective cross-check for the zero-usage fixture');
      // Simulate a first debit and a retried settlement without changing the preserved baseline.
      await db.exec('begin;');
      try {
        const id='00000000-0000-4000-8000-000000000047';
        const hold=await rows(`select public.reserve_credits('${uid}','${id}',17) as result`);
        assert.equal(hold[0].result.ok,true);
        const debit=`insert into public.usage_logs(user_id,action,model,credits_cost,usage_id)
          values('${uid}','sample','mock',17,'${id}') on conflict(usage_id) do nothing`;
        await db.exec(debit);
        await db.exec(debit);
        const [post]=await rows(local(read('sql/_audit/billing_047b_after.sql')));
        assert.deepEqual(post.staging_account,{...expectedAccount,monthly_used:17,available:26332});
        assert.deepEqual({...post,new_count:check.new_count,staging_account:expectedAccount},check);
        assert.equal(Number(post.new_count),1);
        assert.deepEqual((await rows(legacyAudit))[0],legacy);
      } finally {
        await db.exec('rollback;');
      }
      console.log('PASS 047b 4584 old rows, first 17-credit hold and replayed settlement debit once, rollback restores baseline');
    }
    if (/^sql\/0(4[6-9]|5[01])/.test(file)) {
      await verify();
      console.log('PASS',file,'Pro, 26,349 available, 14 subscription receipts, all 30 indicators unchanged');
    }
  }
  const final=await baseline(true);
  assert.equal(Number(final.subscription_rows),1);
  assert.equal(Number(final.pack_balance),21136);
  assert.equal(Number(final.pack_purchased),22000);
  assert.equal(Number(final.bonus_balance),213);
  assert.equal(Number(final.subscription_receipts),14);
  console.log('PASS post-050 production baseline in a read-only transaction, no live connection');
  const postRelease = read('sql/_audit/billing_staging_after_release.sql');
  assert.ok(postRelease.includes(target));
  const missing=(await rows(postRelease))[0];
  assert.equal(missing.found,false);
  assert.equal(missing.balance,null);
  const inspect = async () => (await rows(local(postRelease)))[0];
  const sample=await inspect();
  assert.ok(sample.found && sample.coverage.review_20);
  assert.equal(sample.balance.available,26349);
  assert.equal(sample.balance.held,0);
  assert.equal(sample.coverage.same_customer,false);
  assert.equal(sample.coverage.same_subscription,false);
  assert.equal(sample.upgrade.applied_this_cycle,1);
  assert.equal(sample.upgrade.total_cents,2100);
  assert.equal(sample.upgrade.sandbox_checkout,false);
  assert.equal(sample.upgrade.payment_linked,true);
  assert.equal(sample.inbox.change_since_047b,0);
  assert.equal(sample.inbox.uncached_not_cleared,14);
  await db.exec('begin;');
  try {
    // Trust-boundary fixture: give the database verified, synthetic input, as the Worker would.
    const [sync]=await rows(`select public.billing_sync_subscription(s.user_id,s.stripe_subscription_id,
      s.stripe_customer_id,s.billing_version,jsonb_build_object('status','active','tier','pro','price','price_pro',
      'start',s.current_period_start,'end',s.current_period_end,'invoice','in_fixture','invoice_price','price_plus',
      'invoice_tier','plus','upgrade_id',o.id,'cancel',false)) as outcome
      from public.subscriptions s join public.plan_change_orders o using(user_id,stripe_subscription_id)
      where s.user_id='${uid}'`);
    assert.equal(sync.outcome,'applied');
    await db.exec(`update public.user_notifications set items=(
      select jsonb_agg(jsonb_build_object('id','acct-'||user_id::text||'-'||id::text,'ownerId',user_id))
        from public.credit_ledger where type='subscription' and user_id='${uid}'
      ) where user_id='${uid}'`);
    const refreshed=await inspect();
    assert.equal(refreshed.coverage.review_20,false);
    assert.ok(refreshed.coverage.invoice_present && refreshed.coverage.paid_to_end);
    assert.equal(refreshed.inbox.cached_by_ledger_id,14);
    assert.equal(refreshed.inbox.uncached_not_cleared,0);
    assert.equal(refreshed.inbox.change_since_047b,0);
    assert.equal(refreshed.inbox.duplicate_cache_ids,0);
    assert.deepEqual(refreshed.balance,sample.balance);
    await verify();
  } finally {
    await db.exec('rollback;');
  }
  assert.deepEqual(await inspect(),sample);
  console.log('PASS 050 account audit, legacy Pro proof sync and 14 cloud receipt IDs without extra credits or receipts');
  const checkSql=read('sql/_audit/billing_release_check.sql');
  const liveSql=checkSql.replace('select false as expect_live','select true as expect_live');
  assert.notEqual(checkSql,liveSql);
  await db.exec('begin');
  try {
    const checkMode=async (sql,label,n)=>{
      const all=await rows(sql);
      assert.equal(all.length,23);
      assert.equal(Number(all.find(r=>r.metric===label)?.n),n,label);
    };
    const addEvent=live=>db.query(`insert into public.billing_events
      (account_scope,livemode,event_id,event_type,object_id,state)
      values('direct',$1,'evt_fixture','invoice.paid','in_fixture','processed')`,[live]);
    await addEvent(true);
    await checkMode(checkSql,'05 live_in_staging',1);
    await checkMode(liveSql,'05 test_in_production',0);
    await addEvent(false);
    await checkMode(liveSql,'05 test_in_production',1);
    await checkMode(checkSql,'05 live_in_staging',1);
  } finally {
    await db.exec('rollback');
  }
  console.log('PASS 050 release checks distinguish sandbox and live events on fixtures');
  const report=await rows(checkSql);
  assert.ok(report.filter(r=>r.level==='block').every(r=>Number(r.n)===0));
  console.log('PASS release checks, review flags:',report.filter(r=>r.level==='review' && Number(r.n)>0).map(r=>r.metric));
} finally {
  await db.close();
}
