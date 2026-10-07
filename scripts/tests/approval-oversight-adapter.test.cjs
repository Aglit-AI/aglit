const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const source = ts.createSourceFile(
  'runtime.ts',
  fs.readFileSync(
    path.resolve(__dirname, '../../packages/desktop-app/src/api/runtime-api.ts'),
    'utf8'
  ),
  ts.ScriptTarget.Latest,
  true
);
const declaration = source.statements.find(
  node =>
    ts.isClassDeclaration(node) &&
    node.members.some(
      member =>
        ts.isMethodDeclaration(member) && member.name.getText(source) === 'listApprovalOversight'
    )
);
const methods = declaration.members.filter(
  node =>
    ts.isMethodDeclaration(node) &&
    ['listApprovalOversight', 'decideApprovalOversight'].includes(node.name.getText(source))
);
const compiled = ts.transpileModule(
  'class Harness {' +
    methods.map(node => node.getText(source)).join('\n') +
    '}\nmodule.exports=Harness;',
  {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }
);
function fixture() {
  const calls = [];
  let selected = { deviceId: 'original-device' },
    binding = null;
  const module = { exports: {} };
  vm.runInNewContext('(function(module){' + compiled.outputText + '})(module)', {
    module,
    URL,
    RuntimeApiEndpoint: { LIST_APPROVAL_OVERSIGHT: 'list', DECIDE_APPROVAL_OVERSIGHT: 'decide' },
    readSessionRequestBinding: () => binding,
    useRemoteScopeStore: { getState: () => selected },
    makeRequest: async (...args) => {
      calls.push(args);
      return { id: 'request', status: 'approved' };
    },
  });
  const api = new module.exports();
  api.context = 'remote';
  api.getRoutePath = (endpoint, params) =>
    '/chats/' +
    params.sessionId +
    '/approval-oversight' +
    (endpoint === 'decide' ? '/decision' : '');
  return {
    api,
    calls,
    select: value => {
      selected = value;
    },
    bind: value => {
      binding = value;
    },
  };
}
const row = {
  id: 'request',
  sessionId: 'original-session',
  agentId: 'original-agent',
  deviceId: 'original-device',
  workspaceId: 'backend-team',
};
test('inventory routes the original device and agent without selecting a caller workspace', async () => {
  const f = fixture();
  await f.api.listApprovalOversight(row.sessionId, row.agentId, { deviceId: row.deviceId });
  const url = new URL(f.calls[0][2], 'https://example.test');
  assert.equal(url.searchParams.get('deviceId'), row.deviceId);
  assert.equal(url.searchParams.get('agentId'), row.agentId);
  assert.equal(url.searchParams.has('workspaceId'), false);
});
test('scope drift denies before a POST; an exact saved original binding preserves routing', async () => {
  const f = fixture();
  f.select({ deviceId: 'other-device' });
  assert.equal((await f.api.decideApprovalOversight(row, 'approve')).status, 'denied');
  assert.equal(f.calls.length, 0);
  f.bind({ deviceId: row.deviceId, agentId: row.agentId });
  await f.api.decideApprovalOversight(row, 'reject');
  assert.equal(f.calls.length, 1);
  assert.equal(f.calls[0][1], 'POST');
  assert.equal(JSON.stringify(f.calls[0][3]), JSON.stringify({ id: row.id, action: 'reject' }));
  assert.equal(
    new URL(f.calls[0][2], 'https://example.test').searchParams.get('deviceId'),
    row.deviceId
  );
  f.api.context = 'desktop';
  assert.equal((await f.api.decideApprovalOversight(row, 'approve')).status, 'denied');
  assert.equal(f.calls.length, 1);
});
