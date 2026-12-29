// In-process adapter for the same SQLite statements as the Durable Object.
// No network, wallet, real accounts or provider calls.
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';

export function budgetFixture(RetrievalBudget,options={}) {
  const db = new DatabaseSync(':memory:');
  const settings = {};
  const limits = (docs, questions) => ({ document:docs, query:questions });
  const alarms = [], requests = [];
  const storage = {
    sql: {
      exec(statement,...args) {
        const rows = db.prepare(statement).all(...args);
        return { toArray:()=>rows };
      },
    },
    transactionSync(fn) {
      db.exec('BEGIN');
      try {
        const result = fn();
        db.exec('COMMIT');
        return result;
      } catch (e) {
        db.exec('ROLLBACK');
        throw e;
      }
    },
    async setAlarm(timestamp) { alarms.push(timestamp); },
  };
  const env = { ...options, RETRIEVAL_DAILY_LIMITS:settings };
  let instance;
  let offline = false;
  const binding = {
    idFromName(name) { assert.equal(name,'site-v1'); return name; },
    get(id) {
      assert.equal(id,'site-v1');
      return {
        async fetch(req) {
          requests.push(await req.clone().json());
          if (offline) throw Error('offline counter fixture');
          return instance.fetch(req);
        },
      };
    },
  };
  function configure(documents=5000, questions=200, totalDocs=20000, totalQuestions=800) {
    settings.account=limits(documents,questions);
    settings.site=limits(totalDocs,totalQuestions);
  }
  function reopen() { instance = new RetrievalBudget({storage},env); }
  function reset() {
    configure();
    if (options.RETRIEVAL_DAILY_LIMITS) Object.assign(settings,structuredClone(options.RETRIEVAL_DAILY_LIMITS));
    reopen();
    db.exec('DELETE FROM daily');
    for (const table of ['search_activity','search_notices'])
      if (db.prepare('SELECT 1 FROM sqlite_schema WHERE name=?').get(table)) db.exec('DELETE FROM '+table);
    requests.length=alarms.length=0;
    offline=false;
  }
  reset();
  return {
    binding, get instance() { return instance; }, settings, storage, alarms, requests, configure, reset, reopen, env,
    outage(value) { offline=value; },
    daily:()=>db.prepare('SELECT * FROM daily ORDER BY subject').all().map(row=>({...row})),
    close:()=>db.close(),
  };
}
