'use strict';
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { DatabaseSync } = require('node:sqlite');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createCodexHistoryIndexReader } = require('./codex-history-index.cjs');
const { CodexHistory } = require('./codex-history.cjs');

function fixture(t) {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'codex-index-page-')));
  const db = new DatabaseSync(path.join(home, 'state_5.sqlite'));
  db.exec(`CREATE TABLE threads (id TEXT PRIMARY KEY, rollout_path TEXT, created_at INTEGER,
    updated_at INTEGER, source TEXT, title TEXT, archived INTEGER, name TEXT, preview TEXT);
    CREATE INDEX idx_threads_updated_at ON threads(updated_at DESC, id DESC);`);
  const insert = db.prepare('INSERT INTO threads VALUES (?, ?, 1, ?, ?, ?, ?, NULL, ?)');
  for (let i = 0; i < 127; i++) {
    const id = String(i).padStart(4, '0');
    insert.run(id, path.join(home, id), Math.floor(i / 4), 'appServer', `Chat ${id}`, 0, `Chat ${id}`);
  }
  const reader = createCodexHistoryIndexReader();
  t.after(async () => { await reader.close(); db.close(); fs.rmSync(home, { recursive: true, force: true }); });
  const request = (method, input) => reader.request(home, method, input);
  const history = new CodexHistory({ originalDeviceId: 'device', employeeId: 'employee',
    agentName: 'Assistant', accountNamespace: 'owner', originalCodexHome: home,
    assertCurrent() {}, request });
  return { db, insert, reader, history, request, home };
}

test('native index pages are bounded, stable across timestamp ties, and see independent writes', async t => {
  const { history, db, home } = fixture(t);
  const ids = []; let cursor;
  do {
    const page = await history.list({ limit: 17, ...(cursor ? { cursor } : {}) });
    assert.ok(page.summaries.length <= 17);
    ids.push(...page.summaries.map(row => row.id)); cursor = page.nextCursor;
  } while (cursor);
  assert.equal(ids.length, 127); assert.equal(new Set(ids).size, 127);
  assert.deepEqual(ids, db.prepare('SELECT id FROM threads ORDER BY updated_at DESC, id DESC').all().map(row => row.id));
  const external = new DatabaseSync(path.join(home, 'state_5.sqlite'));
  external.prepare('UPDATE threads SET name = ?, updated_at = 999 WHERE id = ?').run('Renamed elsewhere', '0000');
  external.close();
  assert.equal((await history.list({ limit: 1 })).summaries[0].title, 'Renamed elsewhere');
  const plan = db.prepare('EXPLAIN QUERY PLAN SELECT id FROM threads WHERE archived = 0 AND (updated_at, id) < (20, ?) ORDER BY updated_at DESC, id DESC LIMIT 18').all('0090');
  assert.ok(plan.some(row => row.detail.includes('idx_threads_updated_at')));
});

test('authorization filtering consumes native cursors before visible offsets; archived/internal threads stay out', async t => {
  const { history, insert, home } = fixture(t);
  insert.run('archived', path.join(home, 'archived'), 999, 'cli', 'Archived', 1, 'Archived');
  insert.run('internal', path.join(home, 'internal'), 999, '{"internal":"memory_consolidation"}', 'Internal', 0, 'Internal');
  const result = await history.listAdmitted({ count: 10, admit: row => Number(row.id) % 13 === 0, onPage() {} });
  assert.equal(result.exhausted, true);
  assert.deepEqual(result.summaries.map(row => row.id), ['0117', '0104', '0091', '0078', '0065', '0052', '0039', '0026', '0013', '0000']);
  assert.equal((await history.list({ archived: true })).summaries[0].id, 'archived');
  assert.equal((await history.list({ searchTerm: "' OR 1=1 --" })).summaries.length, 0);
});

test('native index reads reject unsupported methods, malformed cursors and substituted files', async t => {
  const { history, request, home } = fixture(t);
  await assert.rejects(request('thread/delete', { threadId: '0000' }), /Invalid native index page/);
  await assert.rejects(history.list({ cursor: 'invalid' }), /Invalid native index cursor/);
  const original = path.join(home, 'state_5.sqlite'); const replacement = path.join(home, 'replacement.sqlite');
  fs.renameSync(original, replacement); fs.symlinkSync(replacement, original);
  await assert.rejects(history.list(), /Original native index owner required/);
});

test('bundled native reader resolves its separate compiled worker', async t => {
  const { home } = fixture(t);
  const output = path.join(home, 'compiled');
  require('esbuild').buildSync({ entryPoints: {
    reader: path.join(__dirname, 'codex-history-index.cjs'),
    'codex-history-index-worker': path.join(__dirname, 'codex-history-index-worker.cjs'),
  }, outdir: output, bundle: true, minify: true, keepNames: true, platform: 'node', format: 'cjs' });
  const reader = require(path.join(output, 'reader.js')).createCodexHistoryIndexReader();
  try {
    const page = await reader.request(home, 'thread/list', { limit: 5, archived: false,
      sortKey: 'updated_at', sortDirection: 'desc' });
    assert.equal(page.data.length, 5); assert.ok(page.nextCursor);
  } finally { await reader.close(); }
});
