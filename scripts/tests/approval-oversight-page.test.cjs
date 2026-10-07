const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const root = path.resolve(__dirname, '../..');
const source = fs.readFileSync(
  path.join(root, 'packages/desktop-app/src/components/approvalOversightModel.ts'),
  'utf8'
);
const compiled = ts.transpileModule(source, {
  reportDiagnostics: true,
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
});
assert.equal(
  compiled.diagnostics.filter(d => d.category === ts.DiagnosticCategory.Error).length,
  0
);
const moduleResult = { exports: {} };
vm.runInThisContext('(function(module,exports){' + compiled.outputText + '\n})')(
  moduleResult,
  moduleResult.exports
);
const { approvalPage, snapshotEligiblePage, decideApprovalSnapshot, oversightKey } =
  moduleResult.exports;
const row = (id, extra = {}) => ({
  kind: 'approval',
  id,
  agentId: 'agent',
  sessionId: 'session',
  deviceId: 'device',
  workspaceId: 'workspace',
  canApprove: true,
  canBatchApprove: true,
  reason: 'Original reason',
  ...extra,
});

test('approval paging excludes original clarification questions and hidden pages', () => {
  const items = [
    row('a'),
    { ...row('question'), kind: 'clarification', question: 'Original question?' },
    row('b'),
    row('c'),
  ];
  const page = approvalPage(items, 0, 2);
  assert.deepEqual(
    page.rows.map(r => r.id),
    ['a', 'b']
  );
  assert.equal(page.totalPages, 2);
  assert.deepEqual(
    approvalPage(items, 7, 2).rows.map(r => r.id),
    ['c']
  );
  assert.deepEqual(
    snapshotEligiblePage(page.rows).map(r => r.id),
    ['a', 'b']
  );
});

test('page snapshot excludes denied rows and never acquires arriving or mutated requests', async () => {
  const items = [row('a'), row('denied', { canApprove: false }), row('b')];
  const snapshot = snapshotEligiblePage(items);
  const calls = [];
  const results = await decideApprovalSnapshot(snapshot, async current => {
    calls.push(current.id);
    if (current.id === 'a') {
      items.push(row('arrival'));
      snapshot[1].id = 'mutated';
    }
    return { id: current.id, status: 'approved' };
  });
  assert.deepEqual(calls, ['a', 'b']);
  assert.equal(results.length, 2);
});

test('partial stale, denied and failed native outcomes do not become blanket success', async () => {
  const calls = [];
  const results = await decideApprovalSnapshot(
    [row('ok'), row('stale'), row('deny', { canApprove: false }), row('fail')],
    async current => {
      calls.push(current.id);
      if (current.id === 'fail') throw new Error('native approval denied');
      return { id: current.id, status: current.id === 'stale' ? 'already_resolved' : 'approved' };
    }
  );
  assert.deepEqual(calls, ['ok', 'stale', 'fail']);
  assert.deepEqual(
    results.map(r => r.status),
    ['approved', 'already_resolved', 'denied', 'failed']
  );
});

test('identical execution IDs in different authorized scopes remain distinct', () => {
  const a = row('same');
  const b = row('same', { workspaceId: 'other', deviceId: 'other-device' });
  assert.notEqual(oversightKey(a), oversightKey(b));
  assert.equal(snapshotEligiblePage([a, a, b]).length, 2);
});

test('a mismatched native response cannot be reported as approved', async () => {
  const result = await decideApprovalSnapshot([row('request')], async () => ({
    id: 'other',
    status: 'approved',
  }));
  assert.equal(result[0].status, 'failed');
});
