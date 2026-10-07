'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');
const { mkdtempSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { spawnSync } = require('node:child_process');
const createIndex = require('./sqlite-task-discovery-index.cjs');

function setup(file = ':memory:') {
  const db = new DatabaseSync(file);
  db.exec(
    'CREATE TABLE IF NOT EXISTS storage_entries(namespace TEXT, key TEXT, value TEXT, deleted INTEGER DEFAULT 0, updated_at INTEGER, PRIMARY KEY(namespace,key))'
  );
  const write = (task, updated = 1) =>
    db
      .prepare('INSERT OR REPLACE INTO storage_entries VALUES(?,?,?,?,?)')
      .run('tasks', 'task:' + task.id, JSON.stringify(task), 0, updated);
  const task = (id, extra = {}) => ({
    id,
    name: id,
    ticketId: 'AGLI-' + id.replace(/\D/g, ''),
    status: 'active',
    sequence: { tool: { config: { agentId: 'agle' } } },
    ...extra,
  });
  return { db, write, task, read: createIndex(db) };
}
const scope = { teamConfigurationId: 'squad', agentId: 'agle' };

test('current work prioritizes a live latest lease and exact reads never mistake stale active tasks for running', () => {
  const { db, write, task } = setup();
  try {
    db.exec(
      'CREATE TABLE task_runtime_runs(id TEXT,task_id TEXT,session_id TEXT,state TEXT,enqueued_at INTEGER,owner_id TEXT,lease_expires_at INTEGER,wait_reason TEXT)'
    );
    const read = createIndex(db);
    write(task('live1', { description: 'Canonical detail', chatSessionId: 'original' }), 1);
    write(task('stale2'), 20);
    write(task('new3'), 30);
    write(task('done4', { status: 'completed' }), 40);
    const run = db.prepare('INSERT INTO task_runtime_runs VALUES(?,?,?,?,?,?,?,?)');
    run.run('live-run', 'live1', 'live-chat', 'running', 1, 'owner', Date.now() + 60000, null);
    run.run('expired-run', 'stale2', 'stale-chat', 'running', 1, 'owner', Date.now() - 1, null);
    const current = read({ ...scope, query: { current_only: true, limit: 2 } });
    assert.deepEqual(
      current.tasks.map(t => t.task_id),
      ['live1', 'new3']
    );
    assert.equal(current.tasks[0].run_is_active, true);
    assert.equal(current.tasks[0].chat_session_id, 'live-chat');
    const stale = read({ ...scope, query: { search: 'stale2', details: true } }).tasks[0];
    assert.equal(stale.run_state, 'unavailable');
    assert.equal(stale.run_is_active, false);
    assert.equal(stale.run_availability, 'unavailable');
    const detail = read({ ...scope, query: { search: 'AGLI-1', details: true } }).tasks[0];
    assert.equal(detail.task_details.description, 'Canonical detail');
    assert.equal(detail.task_details.id, 'live1');
    assert.equal(detail.task_details.sequence, undefined);
    run.run('paused-new', 'live1', 'paused-chat', 'paused', 2, null, null, 'reply');
    const paused = read({ ...scope, query: { search: 'live1' } }).tasks[0];
    assert.equal(paused.run_is_active, false);
    assert.equal(paused.run_state, 'paused');
    assert.equal(paused.run_reason, 'reply');
    assert.throws(() => read({ ...scope, query: { search: 'Live title', details: true } }));
  } finally {
    db.close();
  }
});

test('manager mirrors never become a second owner of the employee execution', () => {
  const { db, write, task, read } = setup();
  try {
    write(task('mirror1', { delegatedExecution: { role: 'manager', employeeAgentId: 'peer' } }));
    assert.deepEqual(read(scope).tasks, []);
    write(
      task('mirror1', {
        delegatedExecution: { role: 'employee' },
        sequence: { tool: { config: { agentId: 'peer' } } },
      }),
      2
    );
    assert.deepEqual(read(scope).tasks, []);
    assert.equal(
      read({ teamConfigurationId: 'squad', agentId: 'peer' }).tasks[0].task_id,
      'mirror1'
    );
  } finally {
    db.close();
  }
});

test('exact title does not resolve description or longer-title mentions', () => {
  const { db, write, task, read } = setup();
  try {
    write(task('exact1', { name: 'Investigate production latency' }));
    write(
      task('longer2', {
        name: 'Review Investigate production latency',
        description: 'Investigate production latency',
      }),
      2
    );
    assert.deepEqual(
      read({ ...scope, query: { search: 'investigate production latency' } }).tasks.map(
        t => t.task_id
      ),
      ['exact1']
    );
    assert.match(
      read
        .explain({ ...scope, query: { search: 'Investigate production latency' } })
        .map(row => row.detail)
        .join('\n'),
      /task_discovery_owner_title_v2/
    );
  } finally {
    db.close();
  }
});

test('exact ticket resolves canonical row instead of title or description mentions', () => {
  const { db, write, task, read } = setup();
  try {
    write(task('target12', { ticketId: 'AGLI-12' }), 1);
    write(task('mention13', { name: 'AGLI-12', description: 'Fix AGLI-12' }), 2);
    assert.deepEqual(
      read({ ...scope, query: { search: 'agli-12' } }).tasks.map(t => t.task_id),
      ['target12']
    );
    assert.deepEqual(read({ ...scope, query: { search: 'AGLI-999' } }).tasks, []);
  } finally {
    db.close();
  }
});

test('authorized owner is scoped before cursor pagination, including tied timestamps', () => {
  const { db, write, task, read } = setup();
  try {
    for (let n = 0; n < 8; n++) write(task('owned' + n), 10);
    write(task('foreign9', { sequence: { tool: { config: { agentId: 'outsider' } } } }), 50);
    write(task('peer10', { sequence: { tool: { config: { agentId: 'miki' } } } }), 50);
    const ids = [];
    let cursor;
    do {
      const page = read({ ...scope, query: { limit: 3, ...(cursor ? { cursor } : {}) } });
      ids.push(...page.tasks.map(t => t.task_id));
      cursor = page.next_cursor;
    } while (cursor);
    assert.equal(ids.length, 8);
    assert.equal(new Set(ids).size, 8);
    assert.ok(ids.every(id => id.startsWith('owned')));
    const first = read({ ...scope, query: { limit: 1 } });
    assert.throws(
      () =>
        read({
          teamConfigurationId: 'other',
          agentId: 'agle',
          query: { cursor: first.next_cursor },
        }),
      /cursor/
    );
    assert.throws(
      () => read({ ...scope, query: { status: 'paused', cursor: first.next_cursor } }),
      /cursor/
    );
  } finally {
    db.close();
  }
});

test('transaction rollback, updates, tombstones and hard deletion preserve canonical projection', () => {
  const { db, write, task, read } = setup();
  try {
    write(task('original1'), 1);
    db.exec('BEGIN');
    write(task('original1', { status: 'paused', name: 'Changed' }), 2);
    db.exec('ROLLBACK');
    assert.equal(read(scope).tasks[0].status, 'active');
    write(task('original1', { status: 'paused' }), 3);
    assert.equal(read({ ...scope, query: { status: 'paused' } }).tasks.length, 1);
    db.prepare('UPDATE storage_entries SET deleted=1 WHERE key=?').run('task:original1');
    assert.deepEqual(read(scope).tasks, []);
    write(task('original1'), 4);
    db.prepare('DELETE FROM storage_entries WHERE key=?').run('task:original1');
    assert.deepEqual(read(scope).tasks, []);
  } finally {
    db.close();
  }
});

test('projection survives a writer process that never loads the new module', () => {
  const dir = mkdtempSync(join(tmpdir(), 'agli-task-discovery-'));
  const file = join(dir, 'storage.sqlite');
  const { db, task, read } = setup(file);
  try {
    const code =
      "const {DatabaseSync}=require('node:sqlite');const db=new DatabaseSync(process.argv[1]);db.prepare('INSERT INTO storage_entries VALUES(?,?,?,?,?)').run('tasks','task:remote1',process.argv[2],0,1);db.close();";
    const result = spawnSync(
      process.execPath,
      ['-e', code, file, JSON.stringify(task('remote1'))],
      { encoding: 'utf8' }
    );
    assert.equal(result.status, 0, result.stderr);
    assert.equal(read(scope).tasks[0].task_id, 'remote1');
    createIndex(db);
    assert.equal(read(scope).tasks.length, 1);
  } finally {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('legacy backfill is one-time and malformed or mismatched records are excluded', () => {
  const db = new DatabaseSync(':memory:');
  try {
    db.exec(
      'CREATE TABLE storage_entries(namespace TEXT,key TEXT,value TEXT,deleted INTEGER,updated_at INTEGER,PRIMARY KEY(namespace,key))'
    );
    const put = db.prepare('INSERT INTO storage_entries VALUES(?,?,?,?,?)');
    put.run(
      'tasks',
      'task:legacy1',
      JSON.stringify({
        id: 'legacy1',
        sequence: { tool: { config: { agentId: 'agle' } } },
      }),
      0,
      1
    );
    put.run('tasks', 'counter:squad', '1', 0, 1);
    put.run('tasks', 'task:invalid', '{bad', 0, 1);
    put.run('tasks', 'task:mismatch', '{"id":"different"}', 0, 1);
    const read = createIndex(db);
    assert.equal(read(scope).tasks.length, 1);
    put.run('tasks', 'task:also-invalid', '{bad', 0, 2);
    assert.equal(read(scope).tasks.length, 1);
  } finally {
    db.close();
  }
});

test('projection upgrades rebuild atomically and newer versions preserve canonical rows', () => {
  const { db, write, task } = setup();
  try {
    write(task('original1'));
    db.exec('DELETE FROM task_discovery_schema_v2; DELETE FROM task_discovery_index_v2;');
    const read = createIndex(db);
    assert.equal(read(scope).tasks[0].task_id, 'original1');
    db.exec('UPDATE task_discovery_schema_v2 SET version=1; DELETE FROM task_discovery_index_v2;');
    assert.equal(createIndex(db)(scope).tasks[0].task_id, 'original1');
    assert.equal(db.prepare('SELECT version FROM task_discovery_schema_v2').get().version, 2);
    db.exec('UPDATE task_discovery_schema_v2 SET version=3');
    assert.throws(() => createIndex(db), /version/);
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM storage_entries').get().count, 1);
    assert.equal(read(scope).tasks[0].task_id, 'original1');
  } finally {
    db.close();
  }
});

test('new projection leaves overlapping readers and their triggers intact', () => {
  const { db, write, task } = setup();
  try {
    db.exec(`
      CREATE TABLE task_discovery_schema(id INTEGER PRIMARY KEY, version INTEGER NOT NULL);
      INSERT INTO task_discovery_schema VALUES(1, 1);
      CREATE TABLE task_discovery_index(id TEXT PRIMARY KEY);
      CREATE TRIGGER task_discovery_insert AFTER INSERT ON storage_entries
      WHEN NEW.namespace='tasks' AND NEW.key LIKE 'task:%'
      BEGIN INSERT OR REPLACE INTO task_discovery_index VALUES(substr(NEW.key, 6)); END;
    `);
    const read = createIndex(db);
    write(task('overlap1'));
    assert.equal(read(scope).tasks[0].task_id, 'overlap1');
    assert.equal(db.prepare('SELECT id FROM task_discovery_index').get().id, 'overlap1');
    assert.equal(db.prepare('SELECT version FROM task_discovery_schema').get().version, 1);
  } finally {
    db.close();
  }
});

test('project descendants require authorized owners and cycles terminate', () => {
  const { db, write, task, read } = setup();
  try {
    write(task('project1', { kind: 'project' }), 1);
    write(task('child2', { parentTaskId: 'project1' }), 2);
    write(task('nested3', { parentTaskId: 'child2' }), 3);
    write(
      task('foreign4', {
        sequence: { tool: { config: { agentId: 'outsider' } } },
        parentTaskId: 'project1',
      }),
      4
    );
    write(
      task('hidden5', { kind: 'project', sequence: { tool: { config: { agentId: 'outsider' } } } }),
      5
    );
    write(task('leaked6', { parentTaskId: 'hidden5' }), 6);
    assert.deepEqual(read({ ...scope, query: { project_id: 'hidden5' } }).tasks, []);
    assert.equal(
      read({ ...scope, authorizedAgentIds: ['agle', 'outsider'], query: { project_id: 'hidden5' } })
        .tasks.length,
      1
    );
    assert.deepEqual(
      read({ ...scope, query: { project_id: 'project1' } }).tasks.map(t => t.task_id),
      ['nested3', 'child2', 'project1']
    );
    assert.deepEqual(read({ ...scope, query: { project_id: 'foreign4' } }).tasks, []);
    write(task('project1', { kind: 'project', parentTaskId: 'nested3' }), 5);
    assert.equal(read({ ...scope, query: { project_id: 'project1' } }).tasks.length, 3);
  } finally {
    db.close();
  }
});

test('latest durable run yields its actual session and state, absent runs remain unknown', () => {
  const { db, write, task } = setup();
  try {
    db.exec(
      'CREATE TABLE task_runtime_runs(id TEXT,task_id TEXT,session_id TEXT,state TEXT,enqueued_at INTEGER)'
    );
    const read = createIndex(db);
    write(task('running1', { chatSessionId: 'original-chat' }));
    write(task('norun2'));
    const put = db.prepare('INSERT INTO task_runtime_runs VALUES(?,?,?,?,?)');
    put.run('run1', 'running1', 'old-chat', 'failed', 1);
    put.run('run2', 'running1', 'exact-chat', 'running', 2);
    put.run('foreign', 'foreign-task', 'foreign-chat', 'running', 3);
    const rows = read(scope).tasks;
    const running = rows.find(row => row.task_id === 'running1');
    assert.equal(running.run_id, 'run2');
    assert.equal(running.chat_session_id, 'exact-chat');
    assert.equal(running.run_state, 'unavailable');
    assert.equal(running.run_is_active, false);
    assert.equal(rows.find(row => row.task_id === 'norun2').run_id, null);
  } finally {
    db.close();
  }
});

test('missing scope and unknown or malformed fields fail before reading', () => {
  const { db, read } = setup();
  try {
    assert.throws(() => read({}), /configured team|owner/i);
    for (const query of [
      { surprise: true },
      { limit: 0 },
      { limit: 101 },
      { limit: 1.5 },
      { cursor: '{}' },
      { search: '' },
      { status: 'unknown' },
    ])
      assert.throws(() => read({ ...scope, query }));
  } finally {
    db.close();
  }
});

test('representative ticket, status and cursor reads use scoped indexes', () => {
  const { db, write, task, read } = setup();
  try {
    db.exec('BEGIN');
    for (let n = 1; n <= 10000; n++)
      write(task('load' + n, { status: n % 2 ? 'active' : 'paused' }), n);
    db.exec('COMMIT');
    for (const query of [{ search: 'AGLI-6000' }, { status: 'paused', limit: 10 }, { limit: 10 }]) {
      const plan = read
        .explain({ ...scope, query })
        .map(row => row.detail)
        .join('\n');
      assert.match(plan, /SEARCH task USING INDEX task_discovery_owner/);
      if (query.search) assert.match(plan, /task_discovery_owner_ticket_v2/);
      assert.doesNotMatch(plan, /SCAN task\b|USE TEMP B-TREE/);
      const start = performance.now();
      const page = read({ ...scope, query });
      console.log(
        JSON.stringify({
          rows: 10000,
          query,
          milliseconds: performance.now() - start,
          returned: page.tasks.length,
          plan,
        })
      );
    }
  } finally {
    db.close();
  }
});
