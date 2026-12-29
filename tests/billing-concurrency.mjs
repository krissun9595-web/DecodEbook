// Two independent real PostgreSQL backends. A disposable, socket-only test cluster is required.
// No database URL, network hostname or production credentials are accepted by this script.
import {createRequire} from 'node:module';
import {readFileSync, realpathSync} from 'node:fs';
import {randomUUID} from 'node:crypto';
import assert from 'node:assert/strict';
import {fixture, migrations} from './billing-schema.mjs';
const {Client} = createRequire(import.meta.url)('pg');
const socket = process.argv[2];
assert.match(socket, /^\/tmp\/dbk-testpg\.[a-zA-Z0-9]+\/data$/);
assert.equal(realpathSync(socket), socket);
const connect = async database => {
  const c = new Client({host:socket, port:55472, user:'offline_qa', database, ssl:false, connectionTimeoutMillis:4000});
  await c.connect();
  await c.query("set statement_timeout='20s'; set lock_timeout='5s'; set timezone='UTC';");
  return c;
};
const scalar = async (c,sql,args=[]) => Object.values((await c.query(sql,args)).rows[0])[0];
const admin = await connect('postgres');
const dbName = 'dbk_qa_' + randomUUID().replaceAll('-','');
let first, second, created = false;
try {
  assert.equal(await scalar(admin,'show listen_addresses'), '');
  assert.equal(await scalar(admin,'show data_directory'), socket);
  assert.equal(await scalar(admin,'select inet_server_addr() is null'), true);
  const version = Number(await scalar(admin,'show server_version_num'));
  console.log('Local PostgreSQL',version);
  for (const stmt of ['create role postgres;', ...fixture.match(/create role [^;]+;/g)])
    if (!await scalar(admin,'select exists(select 1 from pg_roles where rolname=$1)',[stmt.split(' ')[2].replace(';','')])) await admin.query(stmt);
  await admin.query('create database ' + dbName);
  created = true;
  first = await connect(dbName);
  second = await connect(dbName);
  assert.notEqual(await scalar(first,'select pg_backend_pid()'),await scalar(second,'select pg_backend_pid()'));
  await first.query(fixture.replaceAll(/create role [^;]+;/g,''));
  // Compare the definitions and grants before/after the rehearsal, including
  // existing functions replaced by 047b. Rollback must not leave a new trigger.
  const catalog = async () => (await first.query(`
    select 'relation' as kind,relname as name,concat_ws('|',relkind,relrowsecurity,relacl) as definition
      from pg_class where relnamespace='public'::regnamespace
    union all select 'column',attrelid::regclass::text||'.'||attname,format_type(atttypid,atttypmod)
      from pg_attribute join pg_class on attrelid=oid where relnamespace='public'::regnamespace and attnum>0 and not attisdropped
    union all select 'routine',oid::regprocedure::text,concat_ws('|',prosrc,proconfig,proacl)
      from pg_proc where pronamespace='public'::regnamespace
    union all select 'trigger',tgname,pg_get_triggerdef(oid) from pg_trigger where not tgisinternal
    order by 1,2,3`)).rows;
  const manual=randomUUID(),existingHold=randomUUID();
  const audit051=async when=>{
    await first.query('begin read only');
    try {
      const sql=readFileSync('sql/_audit/billing_051_'+when+'.sql','utf8');
      const result=await first.query(sql);
      assert.equal(result.rows.length,1);
      return result.rows[0];
    } finally { await first.query('rollback'); }
  };
  let before051,originalWallet;
  for (const filename of migrations) {
    let sql = readFileSync(filename, 'utf8');
    if (filename === 'schema.sql') {
      sql = sql.replace('CREATE SCHEMA public;', 'CREATE SCHEMA IF NOT EXISTS public;');
      if (version < 170000) sql = sql.replace('SET transaction_timeout = 0;', '');
    }
    if (filename.includes('/047b_')) {
      // A manually granted Plus account with legacy usage and no paid proof.
      await first.query('insert into auth.users(id) values($1)',[manual]);
      await first.query("insert into profiles(id,first_seen_at,free_carried_over) values($1,now()-interval '1 year',true)",[manual]);
      await first.query("insert into subscriptions(user_id,tier,status,current_period_start,stripe_customer_id) values($1,'plus','active',now()-interval '7 months','cus_local_manual')",[manual]);
      await first.query("insert into usage_logs(user_id,usage_id,action,credits_cost) values ($1,gen_random_uuid(),'translate',116)",[manual]);
    }
    if (filename.includes('/051_')) {
      // Keep aggregate bonuses separate from this reader's monthly balance.
      const another=randomUUID();
      await first.query('insert into auth.users(id) values($1)',[another]);
      await first.query('insert into bonus_credits(user_id,balance) values($1,9940)',[another]);
      assert.equal((await scalar(first,'select reserve_credits($1,$2,92)',[manual,existingHold])).ok,true);
      originalWallet=await scalar(first,'select get_user_credits($1)',[manual]);
      assert.deepEqual([originalWallet.tier,originalWallet.credits_used,originalWallet.credits_held],['plus',116,92]);
      before051=await audit051('before');
      assert.ok(before051.prerequisites && before051.usage_id_unique && before051.names_available);
      assert.equal(Number(before051.active_holds),1);
      assert.equal(Number(before051.bonus_balance),9940);
      const productionBefore=await audit051('production_before');
      assert.equal(productionBefore.assessment,'in_flight');
      assert.ok(productionBefore.known_plus_preserved && productionBefore.names_available);
    }
    const isNew = /^sql\/0(4[6-9]|5[01])/.test(filename);
    if (isNew) {
      const pieces = sql.split(/^commit;\s*$/m);
      assert.equal(pieces.length,2);
      const before = await catalog();
      await first.query(pieces[0]+'rollback;');
      assert.deepEqual(await catalog(),before,filename+' rollback');
    }
    await first.query(sql);
    if (filename === 'schema.sql') await first.query("reset search_path; set row_security = on; set check_function_bodies = true; set timezone='UTC'");
    if (isNew) {
      await first.query(sql);
      console.log('PASS rollback, application and replay',filename);
    }
  }
  const after051=await audit051('after');
  assert.ok(after051.private_tables && after051.worker_only);
  for (const k of ['active_wallet_triggers','active_holds','allocation_issues','metered_rows','bonus_balance','pack_balance'])
    assert.equal(after051[k],before051[k],k);
  assert.equal(Number(after051.chat_issues),0);
  const productionAfter=await audit051('production_after');
  assert.equal(productionAfter.assessment,'in_flight');
  assert.ok(productionAfter.private_tables && productionAfter.worker_only);
  assert.deepEqual(await scalar(first,'select get_user_credits($1)',[manual]),originalWallet);
  await first.query("insert into usage_logs(user_id,action,credits_cost,usage_id) values ($1,'translate',89,$2)",[manual,existingHold]);
  assert.equal(await scalar(first,'select get_available_with_holds($1)',[manual]),795);
  assert.equal(Number((await audit051('after')).active_holds),0);
  const drained=await audit051('production_after');
  assert.equal(drained.assessment,'ready_for_review');
  assert.deepEqual(drained.manual_plus,{basis_used:116,expected_basis:116,allowance:1000,new_allowance_used:89});
  console.log('PASS 051 read-only audits, legacy Plus basis 116, aggregate bonus 9940, prior reservation settled once');
  const uid = randomUUID();
  await first.query("insert into auth.users(id,email,email_confirmed_at) values ($1,'test@example.invalid',now())",[uid]);
  await first.query("insert into profiles(id,first_seen_at,free_carried_over) values ($1,now()-interval '1 year',true)",[uid]);
  await first.query("insert into subscriptions(user_id,stripe_subscription_id,stripe_customer_id,tier,status,current_period_start,current_period_end,stripe_price_id) values($1,'sub_test','cus_test','pro','active',now()-interval '1 day',now()+interval '29 days','price_pro')",[uid]);
  const race = async (sql,args,otherSql=sql,otherArgs=args) => {
    await first.query('begin');
    try {
      const a = await scalar(first,sql,args);
      const waiting = scalar(second,otherSql,otherArgs);
      // Confirm that the other backend is actually waiting for a lock before commit.
      let blocked = false;
      for (let i=0; i<60 && !blocked; i++) {
        blocked = await scalar(admin,"select exists(select 1 from pg_stat_activity where datname=$1 and wait_event_type='Lock')",[dbName]);
        if (!blocked) await new Promise(r=>setTimeout(r,5));
      }
      await first.query('commit');
      const b = await waiting;
      assert.ok(blocked,'Expected overlapping database transactions');
      return [a,b];
    } catch (err) { await first.query('rollback'); throw err; }
  };
  const tokens = await race("select billing_claim_event('direct',false,'evt_test','charge.refunded','ch_test','pi_test','full')",[]);
  assert.equal(tokens[1],'busy');
  await first.query("update billing_events set lease_until=now()-interval '1 second' where event_id='evt_test'");
  const takeover = await scalar(first,"select billing_claim_event('direct',false,'evt_test','charge.refunded','ch_test','pi_test','full')");
  assert.notEqual(takeover,tokens[0]);
  for (const [token,ok] of [[tokens[0],false],[takeover,true]]) {
    assert.equal(await scalar(first,"select billing_finish_event('direct',false,'evt_test',$1,'processed','ok')",[token]),ok);
  }
  console.log('PASS concurrent event claims, expired lease and late completion');
  assert.deepEqual(await race("select billing_note($1,'one-order:done','One receipt')",[uid]),[true,false]);
  assert.equal(await scalar(first,'select count(*)::int from credit_ledger where user_id=$1',[uid]),1);
  assert.equal(await scalar(first,"select billing_fulfill_pack('direct',false,$1,'cs_rev','pi_test','S',1000,1049)",[uid]),'already_refunded');
  assert.deepEqual(await race("select billing_fulfill_pack('direct',false,$1,'cs_one','pi_one','S',1000,1049)",[uid]),['granted','duplicate']);
  assert.deepEqual(await race("select billing_reverse_pack('pi_one',1049,'cus_test')",[]),['debited','duplicate']);
  assert.equal(await scalar(first,"select count(*)::int from credit_ledger where user_id=$1 and type='refund'",[uid]),1);
  assert.equal(await scalar(first,'select pack_credits_balance from subscriptions where user_id=$1',[uid]),0);
  console.log('PASS concurrent receipt, purchase and refund, out-of-order full refund');
  await first.query("insert into user_notifications(user_id,cleared_ids,read_ids) values($1,'{a}','{b}')",[uid]);
  await second.query("update user_notifications set cleared_ids='{c}',read_ids='{}' where user_id=$1",[uid]);
  assert.deepEqual(await scalar(first,"select cleared_ids from user_notifications where user_id=$1",[uid]),['a','c']);
  assert.deepEqual(await scalar(first,"select read_ids from user_notifications where user_id=$1",[uid]),['b']);
  console.log('PASS second device cannot undo read or clear');
  if (migrations.some(f=>f.includes('047b'))) {
    await first.query("select billing_fulfill_pack('direct',false,$1,'cs_two','pi_two','S',1000,1049)",[uid]);
    await first.query("insert into usage_logs(user_id,action,credits_cost,usage_id) values($1,'chat',4950,gen_random_uuid())",[uid]);
    await race("insert into usage_logs(user_id,action,credits_cost,usage_id) values($1,'chat',50,gen_random_uuid()) returning credits_cost",[uid]);
    assert.equal(await scalar(first,'select pack_credits_balance from subscriptions where user_id=$1',[uid]),950);
    console.log('PASS 4950 + 50 + 50 under concurrent connections');
    const holds = await race('select reserve_credits($1,gen_random_uuid(),600)',[uid]);
    assert.deepEqual(holds.map(h=>h.ok),[true,false]);
    assert.equal(await scalar(first,'select get_available_with_holds($1)',[uid]),350);
    console.log('PASS two concurrent holds never overcommit the 950 available credits');
  }
  const fresh = async () => {
    const id = randomUUID();
    await first.query('insert into auth.users(id,email,email_confirmed_at) values ($1,$2,now())',[id,id+'@example.invalid']);
    await first.query('insert into profiles(id,first_seen_at) values ($1,now())',[id]);
    return id;
  };
  const attempts = await race("select billing_claim_checkout($1,'price_plus',null)",[await fresh()]);
  assert.deepEqual(attempts.map(a=>a.action),['create','busy']);
  assert.equal(attempts[0].id,attempts[1].id);
  console.log('PASS two simultaneous first purchases share one attempt');
  const buyer = await fresh();
  await first.query("insert into subscriptions(user_id,stripe_subscription_id,stripe_customer_id,tier,status,current_period_start,current_period_end,stripe_price_id) values($1,'sub_verified','cus_verified','plus','active',now(),now()+interval '30 days','price_plus')",[buyer]);
  assert.deepEqual(await race("select billing_fulfill_pack('direct',false,$1,'cs_verified','pi_verified','S',1000,1049,'cus_verified')",[buyer]),['granted','duplicate']);
  const money = {intent:'pi_verified',charge:'ch_verified',customer:'cus_verified',amount:1049,settled:1049,currency:'usd',refund_ids:['re_verified'],funds:'succeeded'};
  const result = await scalar(first,"select billing_track_reversal('direct',false,'refund','pi_verified',$1)",[money]);
  assert.equal(result.source,'credit_pack');
  assert.deepEqual(await race("select billing_reverse_pack('direct',false,'pi_verified',1049,'cus_verified')",[]),['debited','duplicate']);
  assert.equal(await scalar(first,"select count(*)::int from credit_ledger where user_id=$1 and type='refund'",[buyer]),1);
  assert.equal(await scalar(first,"select debited_credits from payment_reversals where reference='pi_verified'"),1000);
  assert.equal(await scalar(first,"select pack_credits_balance from subscriptions where user_id=$1",[buyer]),0);
  console.log('PASS concurrent verified grant and full reversal after 050');

  // F2. Same user and price as the earlier refunded pack, different payment.
  // A won event never grants credits. Simulate two callers after separate approval.
  const checkPack = readFileSync(new URL('../sql/_audit/billing_won_pack_review.sql',import.meta.url),'utf8');
  const proof = {intent:'pi_won',charge:'ch_won',customer:'cus_verified',amount:1049,disputed:1049,
    currency:'usd',source:'credit_pack',source_id:'cs_won',owner:buyer};
  const track = "select billing_track_reversal('direct',false,'dispute','du_won',$1)";
  const grant = "select billing_fulfill_pack('direct',false,$1,'cs_won','pi_won','S',1000,1049,'cus_verified')";
  await first.query("select add_bonus_credits($1,500)",[buyer]);
  await first.query(track,[{...proof,funds:'needs_response'}]);
  assert.equal(await scalar(first,grant,[buyer]),'review');
  await first.query(track,[{...proof,funds:'won'}]);
  assert.equal(await scalar(first,'select get_available_with_holds($1)',[buyer]),1500);
  const open = (await first.query(checkPack)).rows;
  assert.deepEqual(open.map(r=>r.reason),['won_pack_without_fulfillment']);
  assert.deepEqual(await race(grant,[buyer]),['granted','duplicate']);
  const post = (await second.query(checkPack)).rows;
  assert.deepEqual(post.map(r=>r.reason),['verify_late_delivery']);
  assert.equal(post[0].case_key,open[0].case_key);
  assert.deepEqual([post[0].purchase_rows,post[0].fulfilled_rows,post[0].ledger_candidates].map(Number),[1,1,1]);
  assert.equal(await scalar(first,'select get_available_with_holds($1)',[buyer]),2500);
  console.log('PASS F2 two concurrent simulated approvals share one grant, prior refund stays separate');

  // A real lock wait is required in each race. Do not replace with sequential PGlite calls.
  const reader=async () => {
    const user=randomUUID();
    await first.query('insert into auth.users(id) values($1)',[user]);
    await first.query("insert into profiles(id,first_seen_at,free_carried_over) values($1,now(),true)",[user]);
    await first.query('insert into bonus_credits(user_id,balance) values ($1,100)',[user]);
    return user;
  };
  const offer=async user => {
    const id=randomUUID();
    const quote=await scalar(first,"select billing_chat_quote($1,$2,repeat('a',64),'gemini-3.6-flash','test',193963,2048,92)",[user,id]);
    assert.equal(quote.available,100);
    return [user,id];
  };
  const start="select billing_chat_start($1,$2,repeat('a',64),92)";
  const finish="select billing_chat_finish($1,$2,$3)";
  const measured={outcome:'measured',input:193963,output:724,credits:89,supplier:296378,extra:0};
  const debit="insert into usage_logs(user_id,action,credits_cost,usage_id) values ($1,'translate',60,gen_random_uuid()) returning id";
  const available=user=>scalar(first,'select get_available_with_holds($1)',[user]);
  const user=await reader(), one=await offer(user), two=await offer(user);
  const [a,b]=await race(start,one,start,two);
  assert.equal(a.dispatch,true);
  assert.deepEqual([b.state,b.available,b.dispatch],['insufficient',8,undefined]);
  assert.equal(await available(user),8);
  const done=await race(finish,[...one,measured]);
  assert.deepEqual(done.map(r=>r.charged),[89,89]);
  assert.equal(await available(user),11);
  assert.equal(await scalar(first,'select count(*)::int from usage_logs where user_id=$1',[user]),1);
  const dup=await offer(await reader());
  assert.equal((await race(start,dup)).filter(r=>r.dispatch).length,1);
  const mixed=await reader(), mixedQuote=await offer(mixed);
  await race(start,mixedQuote,debit,[mixed]);
  assert.equal(await available(mixed),0);
  assert.equal(await scalar(first,'select requested-charged from billing_usage_adjustments where user_id=$1',[mixed]),52);
  assert.equal((await scalar(first,finish,[...mixedQuote,measured])).charged,89);
  assert.equal(await available(mixed),3);
  const legacy=await reader(), waiting=await offer(legacy);
  assert.equal((await race(debit,[legacy],start,waiting))[1].state,'insufficient');
  assert.equal(await available(legacy),40);
  const stop="select billing_chat_status($1,$2,true)";
  const cancelled=await offer(await reader());
  assert.deepEqual((await race(stop,cancelled,start,cancelled)).map(r=>r.state),['released','released']);
  const live=await offer(await reader());
  assert.equal((await race(start,live,stop,live))[1].held,true);
  assert.equal(await scalar(first,'select count(*)::int from credit_usage_allocations where uncovered>0'),0);
  console.log('PASS 051 two connections, duplicate send and settlement, mixed tasks and cancellation in both orders');
} finally {
  if (first) await first.end();
  if (second) await second.end();
  if (created) await admin.query('drop database ' + dbName);
  await admin.end();
}
