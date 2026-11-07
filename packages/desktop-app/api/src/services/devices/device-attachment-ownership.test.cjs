'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const Module = require('node:module');
const ts = require('typescript');
const sourcePath = require.resolve('./device-attachment-ownership.ts');
const compiled = ts.transpileModule(fs.readFileSync(sourcePath, 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;
const loaded = new Module(sourcePath, module);
loaded.filename = sourcePath; loaded.paths = module.paths; loaded._compile(compiled, sourcePath);
const { canReplaceDeviceAttachment } = loaded.exports;
const scope = { employeeId: 'current-employee', primaryLaptopDeviceId: 'original-host' };
const assignments = [{ ...scope, additionalDeviceIds: [] }];
const old = { employeeId: 'retired-employee', primaryLaptopDeviceId: 'original-host' };
test('explicit reattachment can replace a retired employee on the same original host', () => {
  assert.equal(canReplaceDeviceAttachment(old, scope, assignments), true);
  assert.equal(canReplaceDeviceAttachment(scope, scope, assignments), true);
});
test('another current employee retains its peripheral ownership', () => {
  assert.equal(canReplaceDeviceAttachment(old, scope, [...assignments,
    { ...old, additionalDeviceIds: ['phone'] }]), false);
});
test('host changes and ambiguous or missing current assignments never permit transfer', () => {
  assert.equal(canReplaceDeviceAttachment({ ...old, primaryLaptopDeviceId: 'other-host' }, scope, assignments), false);
  assert.equal(canReplaceDeviceAttachment(old, { ...scope, primaryLaptopDeviceId: 'other-host' }, assignments), false);
  assert.equal(canReplaceDeviceAttachment(old, scope, []), false);
  assert.equal(canReplaceDeviceAttachment(old, scope, [...assignments, ...assignments]), false);
});
