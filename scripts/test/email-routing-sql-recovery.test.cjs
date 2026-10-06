'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const Module = require('node:module');
const { Worker } = require('node:worker_threads');
const { DatabaseSync } = require('node:sqlite');
const core = path.resolve(__dirname, '../../packages/desktop-app/api/src/services/core');
const createIndex = require(path.join(core, 'sqlite-email-routing-index.cjs'));
const now = Date.now();
const target = (id, thread = id) => ({
  sessionId: id, agentId: 'agent', subject: 'report', updatedAt: now,
  target: { threadId: thread, toEmail: 'owner@example.com', subject: 'Report',
    internetMessageId: '<' + id + '>', references: [] }
});
function setup(filename = ':memory:') {
  const db = new DatabaseSync(filename);
  db.exec(`CREATE TABLE IF NOT EXISTS storage_entries (
    namespace TEXT NOT NULL, key TEXT NOT NULL, value TEXT NOT NULL,
    updated_at INTEGER NOT NULL, deleted INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY(namespace,key));`);
  return { db, index: createIndex(db) };
}
function approve(db, sessionId, status = 'pending', requestedAt = new Date(now).toISOString()) {
  db.prepare(`INSERT OR REPLACE INTO storage_entries(namespace,key,value,updated_at,deleted) VALUES('tool-approvals',?,?,?,0)`)
    .run(sessionId, JSON.stringify({ sessionId, status, requestedAt }), now);
}
function loadTs(filename) {
  const ts = require(process.env.AGLIT_TEST_TYPESCRIPT_PATH || 'typescript');
  const result = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
    compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS },
    reportDiagnostics: true
  });
  assert.equal((result.diagnostics || []).filter(d => d.category === ts.DiagnosticCategory.Error).length, 0);
  const loaded = new Module(filename, module);
  loaded.filename = filename;
  loaded.paths = module.paths;
  loaded._compile(result.outputText, filename);
  return loaded.exports;
}

test('thread/reference/subject lookups use indexes with a large unrelated catalogue', () => {
  const { db, index } = setup();
  try {
    for (let batch = 0; batch < 80; batch++) index('import', {
      entries: Array.from({ length: 128 }, (_, i) => {
        const entry = target('unrelated-' + (batch * 128 + i));
        entry.subject = 'unrelated';
        return entry;
      }), cursor: String(batch)
    });
    index('upsert', target('selected', 'thread'));
    approve(db, 'selected');
    assert.equal(index('thread', { threadId: 'thread', now })[0].sessionId, 'selected');
    assert.equal(index('reply', { references: ['<selected>'], now })[0].sessionId, 'selected');
    assert.equal(index('reply', { subject: 'report', now })[0].sessionId, 'selected');
    const plans = index('plans', { threadId: 'thread', subject: 'report', references: ['<selected>'], now });
    const text = [...plans.thread, ...plans.reply].map(p => p.detail).join('\n');
    assert.match(text, /email_route_thread/);
    assert.match(text, /email_route_subject/);
    assert.match(text, /email_pending_session/);
    assert.match(text, /email_pending_manual_session/);
    assert.match(text, /SEARCH ref USING PRIMARY KEY/);
    assert.doesNotMatch(text, /SCAN (?:approval|email_relay_routes|email_relay_references)/);
    console.log('Indexed lookup plans:', text);
  } finally { db.close(); }
});

test('approval changes, expiration, route replacement/deletion and rollback change routing immediately', () => {
  const { db, index } = setup();
  try {
    index('upsert', target('session', 'thread'));
    approve(db, 'session');
    assert.equal(index('reply', { subject: 'report', now }).length, 1);
    approve(db, 'session', 'approved');
    assert.equal(index('reply', { subject: 'report', now }).length, 0);
    approve(db, 'session', 'pending', new Date(now - 73 * 3600000).toISOString());
    assert.equal(index('reply', { subject: 'report', now }).length, 0);
    approve(db, 'session', 'pending', new Date(now - 63 * 3600000).toISOString().replace('Z', '+10:00'));
    assert.equal(index('reply', { subject: 'report', now }).length, 0);
    db.prepare("UPDATE storage_entries SET value=json_set(value,'$.pausedType','manual') WHERE key=?")
      .run('session');
    assert.equal(index('reply', { subject: 'report', now }).length, 1, 'manual waits do not expire');
    approve(db, 'session', 'pending', 'invalid');
    assert.equal(index('reply', { subject: 'report', now }).length, 0);
    approve(db, 'session');
    const newer = target('session', 'new-thread'); newer.updatedAt++;
    newer.target.internetMessageId = '<new>';
    index('upsert', newer);
    index('upsert', target('session', 'stale-thread'));
    assert.equal(index('thread', { threadId: 'new-thread', now }).length, 1);
    assert.equal(index('reply', { references: ['<session>'], now }).length, 0);
    assert.equal(index('reply', { references: ['<new>'], now }).length, 1);
    assert.throws(() => index('import', { entries: [target('rollback'), {}], cursor: 'bad' }));
    assert.equal(index('thread', { threadId: 'rollback', now }).length, 0);
    index('delete', { sessionId: 'session' });
    assert.equal(index('reply', { references: ['<new>'], now }).length, 0);
  } finally { db.close(); }
});

test('legacy import is checkpointed, never reads tool audits, and survives restart without any files', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'email-sql-migrate-'));
  const { db, index } = setup();
  const { EmailRoutingStore } = loadTs(path.join(core, '../task/email-routing-store.ts'));
  const reads = [];
  const original = fsp.readFile;
  let fail = true;
  fsp.readFile = async (file, ...args) => {
    const name = String(file); reads.push(name);
    assert.ok(!name.includes('/tool-use/'), 'routing must not open tool-use evidence');
    if (fail && name.includes('/session-200/')) {
      fail = false;
      throw Object.assign(new Error('interrupted'), { code: 'EIO' });
    }
    return original(file, ...args);
  };
  try {
    const base = path.join(root, 'agents', 'agent', 'sessions');
    for (let i = 0; i < 260; i++) {
      const id = 'session-' + String(i).padStart(3, '0'), dir = path.join(base, id);
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, 'email-relay-target.json'), JSON.stringify(target(id).target));
    }
    // Valid JSON with an invalid route shape must not strand the migration.
    fs.writeFileSync(path.join(base, 'session-010', 'email-relay-target.json'), 'null');
    approve(db, 'session-250');
    const storage = { userDataPath: root, emailRouting: async (action, input) => index(action, input) };
    const normalize = s => (s || '').replace(/^Re: /, '').toLowerCase();
    await assert.rejects(new EmailRoutingStore(storage, normalize).find('reply', { subject: 'report', now }), /interrupted/);
    assert.equal(index('cursor').cursor, 'agent/session-127');
    reads.length = 0;
    const second = new EmailRoutingStore(storage, normalize);
    const routes = await second.find('reply', { subject: 'report', now });
    assert.equal(routes[0].sessionId, 'session-250');
    assert.ok(!reads.some(file => file.includes('/session-000/')), 'checkpoint skips committed legacy files');
    fs.rmSync(path.join(root, 'agents'), { recursive: true });
    reads.length = 0;
    const third = new EmailRoutingStore(storage, normalize);
    assert.equal((await third.find('thread', { threadId: 'session-250', now }))[0].sessionId, 'session-250');
    assert.deepEqual(reads, [], 'completed import does not revisit the filesystem');
  } finally {
    fsp.readFile = original; db.close(); fs.rmSync(root, { recursive: true, force: true });
  }
});

test('real storage worker sees other-process approval writes without a routing cache', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'email-sql-worker-'));
  const filename = path.join(root, 'storage-v2.sqlite');
  const worker = new Worker(path.join(core, 'sqlite-storage-worker.cjs'), { workerData: { databasePath: filename } });
  let nextId = 0;
  const pending = new Map();
  const ready = new Promise((resolve, reject) => {
    worker.on('error', reject);
    worker.on('message', response => {
      if (response.ready) resolve();
      else if (response.id) {
        const callback = pending.get(response.id); pending.delete(response.id);
        response.error ? callback.reject(new Error(response.error)) : callback.resolve(response.result);
      }
    });
  });
  const call = (operation, action, payload = {}, fields = {}) => new Promise((resolve, reject) => {
    const id = ++nextId; pending.set(id, { resolve, reject });
    worker.postMessage({ id, operation, namespace: 'tool-approvals', action, payload,
      legacyPath: path.join(root, 'tool-approvals.json'), ...fields });
  });
  let db;
  try {
    await ready;
    await call('email-routing', 'upsert', target('cross-process', 'thread'));
    db = new DatabaseSync(filename);
    approve(db, 'cross-process');
    assert.equal((await call('email-routing', 'reply', { references: ['<cross-process>'], now })).length, 1);
    approve(db, 'cross-process', 'approved');
    assert.equal((await call('email-routing', 'reply', { references: ['<cross-process>'], now })).length, 0);
    // A queued approval put must complete before the query sharing its namespace.
    const written = call('put', undefined, {}, {
      key: 'cross-process', value: JSON.stringify({ sessionId: 'cross-process', status: 'pending', requestedAt: new Date(now).toISOString() }), updatedAt: now
    });
    const queried = call('email-routing', 'reply', { references: ['<cross-process>'], now });
    await written;
    assert.equal((await queried).length, 1);
  } finally {
    if (db) db.close(); await worker.terminate(); fs.rmSync(root, { recursive: true, force: true });
  }
});

test('recovery retains the promoted release after process rows are retired and state is reloaded', () => {
  const { selectRuntimeRecoverySeed } = loadTs(path.join(core, '../deploy/runtime-recovery-seed.ts'));
  const promoted = { id: 'new', appPath: '/immutable/new.app', promotedAt: 100, startedAt: 90 };
  const old = { id: 'old', appPath: '/Applications/Old.app', promotedAt: 10, startedAt: 5 };
  const unpromoted = { id: 'candidate', appPath: '/candidate.app', startedAt: 200 };
  const state = { activeGenerationId: null, generations: { old, unpromoted }, lastPromotedGeneration: promoted };
  assert.equal(selectRuntimeRecoverySeed(state).appPath, promoted.appPath);
  state.generations = {};
  const reloaded = JSON.parse(JSON.stringify(state));
  assert.equal(selectRuntimeRecoverySeed(reloaded).appPath, promoted.appPath);
  // A missing immutable path remains selected; launch validation must fail rather than choose old bytes.
  promoted.appPath = '/missing/new.app';
  assert.equal(selectRuntimeRecoverySeed(state).appPath, '/missing/new.app');
});
