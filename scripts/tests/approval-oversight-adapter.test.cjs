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
    ['listApprovalOversight', 'decideApprovalOversight', 'listApprovalOversightTargets'].includes(
      node.name.getText(source)
    )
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
    URLSearchParams,
    RuntimeApiEndpoint: {
      LIST_APPROVAL_OVERSIGHT: 'list',
      DECIDE_APPROVAL_OVERSIGHT: 'decide',
      LIST_CHATS: 'chats',
    },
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
    endpoint === 'chats'
      ? '/chats'
      : '/chats/' +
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
test('target discovery uses the generated authorized chat endpoint and a bounded original-device page', async () => {
  const f = fixture();
  await f.api.listApprovalOversightTargets('original-device', 50, 'original-agent');
  const url = new URL(f.calls[0][2], 'https://example.test/');
  assert.equal(url.pathname, '/chats');
  assert.equal(url.searchParams.get('deviceId'), 'original-device');
  assert.equal(url.searchParams.get('agentId'), 'original-agent');
  assert.equal(url.searchParams.get('offset'), '50');
  assert.equal(url.searchParams.get('limit'), '50');
  assert.equal(url.searchParams.get('includeHidden'), 'true');
  assert.equal(url.searchParams.has('remoteAuthUserEmail'), false);
  assert.equal(url.searchParams.has('workspaceId'), false);
  for (const offset of [-1, NaN, 1.5])
    await assert.rejects(() => f.api.listApprovalOversightTargets('original-device', offset));
  f.api.context = 'desktop';
  await assert.rejects(() => f.api.listApprovalOversightTargets('original-device', 0));
  assert.equal(f.calls.length, 1);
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
test('exported runtime shorthand forwards every mounted oversight operation to the singleton', async () => {
  const variable = source.statements.flatMap(node => ts.isVariableStatement(node)
    ? [...node.declarationList.declarations] : []).find(node => node.name.getText(source) === 'runtimeAPI');
  assert.ok(variable && ts.isObjectLiteralExpression(variable.initializer));
  const names = ['listApprovalOversightTargets', 'listApprovalOversight', 'decideApprovalOversight'];
  const methods = variable.initializer.properties.filter(node => ts.isMethodDeclaration(node)
    && names.includes(node.name.getText(source)));
  assert.equal(methods.length, 3);
  const compiled = ts.transpileModule('module.exports = {' + methods.map(node => node.getText(source)).join(',') + '}', {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  });
  const calls = [], module = { exports: {} };
  const singleton = Object.fromEntries(names.map(name => [name, async (...args) => {
    calls.push({ name, args }); return name;
  }]));
  vm.runInNewContext(compiled.outputText, { module, getRuntimeAPI: () => singleton });
  assert.equal(await module.exports.listApprovalOversightTargets('device', 50, 'agent'), names[0]);
  assert.equal(await module.exports.listApprovalOversight('session', 'agent', { deviceId: 'device' }), names[1]);
  assert.equal(await module.exports.decideApprovalOversight(row, 'reject'), names[2]);
  assert.deepEqual(calls.map(call => call.name), names);
  assert.deepEqual(calls[0].args, ['device', 50, 'agent']);
  assert.deepEqual(calls[1].args, ['session', 'agent', { deviceId: 'device' }]);
  assert.deepEqual(calls[2].args, [row, 'reject']);
});
