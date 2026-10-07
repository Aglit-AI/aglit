const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const source = ts.createSourceFile(
  'service.ts',
  fs.readFileSync(
    path.resolve(
      __dirname,
      '../../packages/desktop-app/api/src/services/agent/agent-management-service.ts'
    ),
    'utf8'
  ),
  ts.ScriptTarget.Latest,
  true,
  ts.ScriptKind.TS
);
const declaration = source.statements.find(
  node => ts.isClassDeclaration(node) && node.name?.text === 'AgentManagementService'
);
const methods = declaration.members.filter(
  node =>
    ts.isMethodDeclaration(node) &&
    ['approvePendingTool', 'rejectPendingTool'].includes(node.name.getText(source))
);
const compiled = ts.transpileModule(
  'class Harness {\n' +
    methods.map(node => node.getText(source)).join('\n') +
    '\n}\nmodule.exports=Harness;',
  { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }
);
const result = { exports: {} };
vm.runInThisContext('(function(module,exports){' + compiled.outputText + '\n})')(
  result,
  result.exports
);
function fixture(agentId = 'agent') {
  const instance = new result.exports();
  const entry = { id: 'request', agentId, sessionId: 'session', status: 'pending' };
  const calls = [];
  instance.getToolApprovalService = () => ({
    ensureStorageLoaded: async () => {
      calls.push('storage');
    },
    getPendingApproval: () => entry,
    consumePendingApproval: () => {
      calls.push('consume');
      return entry;
    },
  });
  return { instance, entry, calls };
}
test('late original-request guard denies approval before authoritative consumption', async () => {
  const f = fixture();
  await assert.rejects(
    f.instance.approvePendingTool('agent', 'request', undefined, undefined, undefined, async () => {
      f.calls.push('guard');
      throw new Error('User hold');
    }),
    /User hold/
  );
  assert.deepEqual(f.calls, ['storage', 'guard']);
  assert.equal(f.entry.status, 'pending');
});
test('late original-request guard denies rejection before authoritative consumption', async () => {
  const f = fixture();
  await assert.rejects(
    f.instance.rejectPendingTool('agent', 'request', 'Reason', {
      decisionGuard: async () => {
        f.calls.push('guard');
        throw new Error('Scope changed');
      },
    }),
    /Scope changed/
  );
  assert.deepEqual(f.calls, ['storage', 'guard']);
  assert.equal(f.entry.status, 'pending');
});
test('misrouted rejection cannot consume another agent request even without a custom guard', async () => {
  const f = fixture('other-agent');
  await assert.rejects(
    f.instance.rejectPendingTool('agent', 'request', 'Reason'),
    /agent mismatch/
  );
  assert.deepEqual(f.calls, ['storage']);
});
