// In-memory rehearsal only. Uses synthetic readers and local migration sources.
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { fixture, migrations } from './billing-schema.mjs';

const read = path => readFileSync(new URL('../' + path, import.meta.url), 'utf8');
const sql = read('sql/_audit/production_first_usage_051_053.sql');
const db = new PGlite();
const owner = randomUUID(), reader = randomUUID(), quote = randomUUID();
const hash = x => createHash('sha256').update(x).digest('hex');
const source = 'private fixture source', title = 'private fixture title';
const secrets = [owner, reader, quote, source, title, hash(source), 'fixture_event'];
const scalar = async (q, args) => Object.values((await db.query(q, args)).rows[0])[0];
let checks = 0;
async function inspect() {
  await db.exec('begin read only');
  try {
    const { rows } = await db.query(sql);
    assert.equal(rows.length, 1);
    for (const s of secrets) assert.ok(!JSON.stringify(rows).includes(s));
    checks++;
    return rows[0];
  } finally { await db.exec('rollback'); }
}
try {
  await db.exec(fixture);
  for (const f of migrations) {
    if (f.includes('/047b_')) {
      await db.query('insert into auth.users(id) values ($1),($2)', [owner, reader]);
      await db.query('insert into profiles(id,first_seen_at,free_carried_over) values($1,now(),true),($2,now(),false)', [owner, reader]);
      await db.query("insert into subscriptions(user_id,stripe_customer_id,tier,status,current_period_start) values ($1,'synthetic','plus','active',now()-interval '1 day')", [owner]);
      await db.query("insert into usage_logs(action,user_id,usage_id,credits_cost) values ('fixture',$1,gen_random_uuid(),116)", [owner]);
    }
    await db.exec(read(f).replace('CREATE SCHEMA public;', 'CREATE SCHEMA IF NOT EXISTS public;'));
    if (f === 'schema.sql') await db.exec('reset search_path; set row_security=on; set check_function_bodies=true;');
  }
  await db.exec(read('sql/_rollout/053_book_preparation_production.sql'));
  const empty = await inspect();
  assert.deepEqual(empty, {
    scope: 'first_usage_051_053', book: {result:'waiting'}, chat: {result:'waiting'},
    other_book_states: {review:0, repaired:0, restored:0, analysis_only:0}, chat_review: 0,
    live_events: {seen:0, retry:0, review:0, processed:0, processing:0}
  });
  await scalar("select billing_chat_quote($1,$2,repeat('a',64),'gemini-3.6-flash','fixture',1539,2048,6)", [reader, quote]);
  assert.ok((await scalar("select billing_chat_start($1,$2,repeat('a',64),6)", [reader, quote])).dispatch);
  // A running answer produces the same summary as no answer yet. Waiting
  // cannot rule out active usage, even when all review counters are zero.
  assert.deepEqual(await inspect(), empty);
  const reply = { outcome:'measured', input:1016, output:30, supplier:875, extra:0, credits:1, book:title };
  for (let i=0;i<2;i++) assert.equal((await scalar('select billing_chat_finish($1,$2,$3)', [reader, quote, reply])).charged, 1);
  const chat = await inspect();
  assert.equal(chat.chat.result, 'matched');
  assert.equal(chat.chat.charged, 1);
  assert.equal(chat.chat.cache_reported, false);
  assert.equal(chat.chat.thought_reported, false);
  assert.equal(chat.book.result, 'waiting');
  const plan = { source:hash(source), edition:hash('a'), coverage:hash('b'), revision:hash('c'), fingerprint:hash('d'),
    profile:'text-v2-768-s1', extractor:'test', kind:'text', sizes:[2,1], analysisCap:8, indexCap:2, indexTokens:20000 };
  const j = await scalar('select book_prepare_begin($1,$2,$3)', [owner, plan, source]);
  assert.ok(j.dispatch);
  secrets.push(j.job, j.bookId, j.lease);
  await scalar('select book_prepare_structure($1,$2,$3,$4)', [owner, j.job, j.lease, {
    structure:{id:j.bookId,title,chapters:[{title:'Chapter'}]}, receipt:{credits:2,input:1484,output:386}
  }]);
  for (const [i,count] of plan.sizes.entries()) {
    const part = await scalar('select book_prepare_claim($1,$2,$3)', [owner, j.job, i+1]);
    const payload = Buffer.alloc(3072*count, 1);
    await scalar('select book_prepare_store($1,$2,$3,$4)', [owner, j.job, part.lease, {
      ordinal:i+1, count, tokens:700*count, revision:plan.revision, body:payload.toString('base64'), checksum:hash(payload)
    }]);
  }
  assert.deepEqual(await inspect(), chat);
  for (let i=0;i<2;i++) assert.equal((await scalar('select book_prepare_commit($1,$2,$3)', [owner, j.job, {}])).charged, 3);
  const ok = await inspect();
  assert.equal(ok.book.result, 'matched');
  assert.deepEqual([ok.book.blocks,ok.book.analysis,ok.book.index,ok.book.logged,ok.book.allocated,ok.book.hold_remains], [2,2,1,3,3,false]);
  assert.deepEqual(ok.chat, chat.chat);
  assert.equal(await scalar('select count(*) from usage_logs where wallet_version=2'), 2);
  await db.exec('insert into credit_reservations(usage_id,user_id,credits) select usage_id,user_id,max_credits from billing_chat_requests');
  const held = await inspect();
  assert.equal(held.chat.result, 'review');
  assert.equal(held.chat.hold_remains, true);
  assert.equal(held.book.result, 'matched');
  await db.exec('delete from credit_reservations');
  await db.query('update credit_usage_allocations set user_id=$1 where user_id=$2', [owner, reader]);
  const wrongOwner = await inspect();
  assert.equal(wrongOwner.chat.result, 'review');
  assert.equal(wrongOwner.chat.allocated, null);
  await db.query('update credit_usage_allocations set user_id=$1 where usage_id in (select usage_id from billing_chat_requests)', [reader]);
  await db.exec("update book_preparations set state='analysis_only'");
  const incomplete = await inspect();
  assert.equal(incomplete.other_book_states.analysis_only, 1);
  assert.equal(incomplete.book.result, 'waiting');
  await db.exec("update book_preparations set state='settled',repaired_at=now()");
  const repaired = await inspect();
  assert.equal(repaired.other_book_states.repaired, 1);
  assert.equal(repaired.book.result, 'waiting');
  await db.exec('update book_preparations set repaired_at=null');
  assert.deepEqual(await inspect(), ok);
  await db.exec("update usage_logs set credits_cost=2 where action='chat'");
  assert.equal((await inspect()).chat.result, 'review');
  await db.exec("update usage_logs set credits_cost=1 where action='chat'; delete from book_preparation_blocks where ordinal=1");
  assert.equal((await inspect()).book.result, 'review');
  await db.exec("insert into billing_events(account_scope,livemode,event_id,event_type,object_id,state) values ('direct',true,'fixture_event','fixture','synthetic','retry')");
  assert.equal((await inspect()).live_events.retry, 1);
  await db.exec('update billing_events set livemode=false');
  const blocked = await inspect();
  assert.equal(blocked.scope, 'check_environment');
  assert.equal(blocked.chat, null);
  assert.equal(blocked.book, null);
  await db.exec('delete from billing_events; create table ai_retrieval_events(id uuid)');
  assert.equal((await inspect()).scope, 'check_environment');
  await db.exec('drop table ai_retrieval_events; create table ai_cost_receipts(id uuid)');
  assert.equal((await inspect()).scope, 'check_environment');
  console.log('PASS local read-only snapshots',checks,'including independent accounts, retries, missing metadata, mismatches and environment markers');
} finally { await db.close(); }
