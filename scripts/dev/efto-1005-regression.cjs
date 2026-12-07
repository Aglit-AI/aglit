#!/usr/bin/env node
'use strict';
// Run the actual Tasks header scope construction without starting a build or app.
const fs = require('node:fs');
const vm = require('node:vm');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const ts = require('typescript');
const path = require('node:path');
const root = path.resolve(__dirname, '../..');
const file = 'packages/runtime-ui/src/pages/TasksPage.tsx';
const selectionFile = 'packages/runtime-ui/src/pages/taskEmployeeSelection.ts';
const revision = process.argv[2];
const read = name => revision
  ? execFileSync('git', ['show', `${revision}:${name}`], { cwd: root, encoding: 'utf8' })
  : fs.readFileSync(path.join(root, name), 'utf8');
const source = read(file);
const start = source.indexOf('  const fallbackHeaderDeviceId =');
const end = source.indexOf('  const taskIssuePrefix =', start);
assert.ok(start >= 0 && end > start, 'Tasks header scope block exists');
const selection = { exports: {} };
vm.runInNewContext(ts.transpileModule(read(selectionFile), {
  compilerOptions: { module: ts.ModuleKind.CommonJS }
}).outputText, selection);
const code = ts.transpileModule(source.slice(start, end) + '\n globalThis.result = { devices: headerSelectorDevices, selected: headerSelectorSelectedDeviceId };', {
  compilerOptions: { target: ts.ScriptTarget.ES2020 }
}).outputText;
const base = {
  React: { useMemo: fn => fn() }, window: {}, taskDeviceId: null,
  employeeDirectory: { owner: null, employees: [] }, remoteHeaderDevices: [],
  taskEmployeeName: null, selectedTaskEmployee: null, routeTaskDeviceId: null,
  resolveTaskHeaderSelectedDeviceId: selection.exports.resolveTaskHeaderSelectedDeviceId,
};
const run = overrides => { const context = { ...base, ...overrides }; vm.runInNewContext(code, context); return context.result; };
const pending = run({});
console.log(`Discovery pending: devices=${JSON.stringify(pending.devices)}, selected=${JSON.stringify(pending.selected)}`);
assert.equal(pending.devices.length, 0, 'No notification computer before discovery');
assert.equal(pending.selected, '', 'No synthetic selected computer');
assert.equal(run({ taskDeviceId: '   ' }).devices.length, 0, 'Whitespace is not a computer');
console.log('PASS: unknown and blank computers produce no request scopes');
const real = run({ taskDeviceId: ' real-computer ' });
assert.equal(real.devices[0].deviceId, 'real-computer');
assert.equal(real.selected, 'real-computer');
console.log('PASS: known route computer remains available');
const discovered = run({ remoteHeaderDevices: [{ deviceId: 'discovered-computer', deviceName: 'Computer' }] });
assert.equal(discovered.devices[0].deviceId, 'discovered-computer');
assert.equal(discovered.selected, 'discovered-computer');
console.log('PASS: discovery replaces the empty state with a real computer');
const owner = run({ employeeDirectory: { owner: { deviceId: 'owner-computer' }, employees: [{ deviceId: 'owner-computer', name: 'Owner' }] } });
assert.equal(owner.devices[0].deviceId, 'owner-computer');
console.log('PASS: owner directory behavior is preserved');
console.log('EFTO-1005: 5 regression cases passed');
