// Offline database only. Applies the migration against the repository's original book schema.
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';

const read = path => readFileSync(new URL('../sql/' + path, import.meta.url), 'utf8');
const db = new PGlite();
const row = async (sql, params = []) => (await db.query(sql, params)).rows[0];
const scalar = async (...args) => Object.values(await row(...args))[0];
const digest = data => createHash('sha256').update(data).digest('hex');
const before = read('_audit/book_search_052_before.sql'), after = read('_audit/book_search_052_after.sql');
const [a, b] = [randomUUID(), randomUUID()];
const owner = async id => {
  await db.exec("reset role; set role authenticated;");
  await scalar("select set_config('qa.user_id',$1,false)", [id]);
};
const text = 'A test page. 一段文字。';
const vector = Buffer.alloc(3072);
vector.writeFloatLE(1, 0);
const params = [a, 'one', 'text-v1-768-s1', 'doc1:' + digest('revision'), digest(text),
  1, vector.toString('base64'), digest(vector)];
const save = (...args) => scalar('select public.save_my_book_search_cache($1,$2,$3,$4,$5,$6,$7,$8)', args);
const get = (...args) => scalar('select public.read_my_book_search_cache($1,$2,$3,$4,$5)', args.slice(0, 5));
try {
  await db.exec(`
    create role authenticated; create role anon; create role service_role;
    create schema auth;
    create table auth.users(id uuid primary key);
    create function auth.uid() returns uuid language sql stable as $$
      select nullif(current_setting('qa.user_id',true),'')::uuid $$;
    create function public.set_updated_at() returns trigger language plpgsql as $$
      begin new.updated_at=now(); return new; end $$;
    grant usage on schema auth to authenticated;
  `);
  await db.exec(read('007_cloud_library_sync.sql').split('-- 2. USER_NOTEBOOK')[0]);
  await db.query('insert into auth.users values ($1), ($2)', [a,b]);
  await db.query("insert into public.user_books (id,user_id,title,content,upload_date) values ('one',$1,'Same',$3,1),('one',$2,'Same',$3,1)", [a,b,text]);
  assert.deepEqual(await row(before), {books_rls:true,source_columns:true,owner_key:true,names_available:true,required_functions:true});
  await db.exec(read('052_book_search_cache.sql'));
  assert.equal((await row(before)).names_available,false);
  assert.deepEqual(await row(after), {migration:'052',private_cache:true,owner_rpc_only:true,change_invalidation:true,delete_cascade:true,cached_books:0,invalid_size:0});
  await db.exec('set role anon');
  await assert.rejects(get(...params),/permission denied/i);
  await owner(a);
  await assert.rejects(scalar('select count(*) from public.book_search_cache'),/permission denied/i);
  assert.equal(await get(...params), null);
  assert.equal(await save(...params), true);
  assert.equal(await save(...params), true);
  assert.deepEqual(await get(...params), {profile:params[2],revision:params[3],count:1,body:params[6],checksum:params[7]});
  for (const [idx,wrong] of [[0,b],[1,'missing'],[2,'unknown'],[3,'x'],[4,digest('old')],[5,0],[5,2],[6,'bad'],[7,digest('corrupt')]]) {
    const bad = params.with(idx,wrong);
    assert.equal(await save(...bad), false);
    if (idx < 5) await assert.rejects(get(...bad),/Source unavailable/);
  }
  assert.equal(await get(...params.with(3,'doc1:'+digest('different'))),null);
  await owner(b);
  await assert.rejects(get(...params),/Source unavailable/);
  assert.equal(await get(...params.with(0,b)),null);
  assert.equal(await save(...params),false);
  assert.equal(await save(...params.with(0,b)),true);
  await db.exec('reset role');
  assert.equal((await row(after)).cached_books,2);
  await db.query("update public.user_books set bookmarks='[1]' where user_id=$1",[a]);
  assert.equal((await row(after)).cached_books,2);
  await db.query("update public.user_books set content='Revised' where user_id=$1",[a]);
  assert.equal((await row(after)).cached_books,1);
  await owner(a);
  await assert.rejects(get(...params),/Source unavailable/);
  assert.equal(await save(...params),false);
  await owner(b);
  assert.ok(await get(...params.with(0,b)));
  await db.exec('reset role');
  await db.query('delete from public.user_books where user_id=$1',[b]);
  assert.equal((await row(after)).cached_books,0);
  // Same byte size as a 1,943-passage index at 768 dimensions.
  const big = Buffer.alloc(1943 * 3072, 3);
  const content = '书'.repeat(2000000);
  await db.query('update public.user_books set content=$1 where user_id=$2',[content,a]);
  const large = [...params.slice(0,4),digest(content),1943,big.toString('base64'),digest(big)];
  await owner(a);
  assert.equal(await save(...large),true);
  const restored = await get(...large);
  assert.ok(restored?.body === large[6]);
  await db.exec('reset role');
  await db.query('delete from auth.users where id=$1',[a]);
  assert.equal((await row(after)).cached_books,0);
  console.log('PASS 052 pre/post, account isolation, invalid writes, source changes, one-row replacement, large round trip and cascading deletion',big.length);
} finally { await db.close(); }
