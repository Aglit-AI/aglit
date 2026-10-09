const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const test = require('node:test');
const ts = require('typescript');
const source = fs.readFileSync(path.join(__dirname, 'employee-task-session-requester.ts'), 'utf8');
const result = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS } });
const exportsObject = {};
vm.runInNewContext(result.outputText, { exports: exportsObject });
const requester = exportsObject.employeeTaskSessionRequester;
test('remote authenticated requester takes precedence over historical requester', () => {
  assert.equal(
    requester({
      remoteAuth: { userEmail: ' Allen@Example.test ' },
      requestedByEmail: 'other@example.test',
    }),
    'allen@example.test'
  );
});
test('persisted requester survives coordination when remote auth is absent', () => {
  assert.equal(requester({ requestedByEmail: ' Owner@Example.test ' }), 'owner@example.test');
});
test('missing or invalid provenance stays unavailable; claimed tool inputs do not grant identity', () => {
  for (const config of [
    null,
    {},
    { requestedByEmail: 123 },
    { remoteAuth: { userEmail: '' }, requestedByEmail: 'other@example.test' },
    { arguments: { requestedByEmail: 'claimed@example.test' } },
  ])
    assert.equal(requester(config), undefined);
});
