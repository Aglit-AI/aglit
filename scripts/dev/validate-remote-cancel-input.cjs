'use strict';

const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { createRequire } = require('node:module');
const { resolve } = require('node:path');
const { runInNewContext } = require('node:vm');
const ts = require('typescript');

const services = resolve(__dirname, '../../packages/desktop-app/api/src/services');
function load(relative, mocks = {}, sourceOverride) {
  const file = resolve(services, relative);
  const resolveDependency = createRequire(file);
  const loaded = { exports: {} };
  const { outputText } = ts.transpileModule(sourceOverride ?? readFileSync(file, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  runInNewContext(outputText, {
    module: loaded,
    exports: loaded.exports,
    require: key => Object.hasOwn(mocks, key) ? mocks[key] : resolveDependency(key),
  }, { filename: file });
  return loaded.exports;
}

async function main() {
  const { validateGeneratedToolInput } = load('tool/tool-input-schema-validation.ts');
  const employee = { employeeId: 'remote-employee', deviceId: 'remote-device', local: false };
  const args = Object.freeze({ action: 'cancel', employee_id: employee.employeeId,
    taskId: 'remote-task', reason: 'The throwaway task is no longer needed.' });
  assert.equal(validateGeneratedToolInput('p1_employee', args).ok, true);
  assert.equal(validateGeneratedToolInput('p1_task', {
    action: args.action, taskId: args.taskId, reason: args.reason,
  }).ok, false);
  let received = false;
  const { executeEmployeeTaskOperation } = load('devices/employee-task-dispatch.ts', {
    tsyringe: { container: { resolve: () => ({}) } },
    '../core/file-storage-manager': {},
    './private-employee-tools': {
      privateEmployeeRoster: async () => ({ employees: [employee], unavailable: [] }),
      executePrivateEmployeeTool: async (_storage, destination, tool, input) => {
        assert.equal(destination, employee);
        assert.equal(tool, 'p1_task');
        assert.equal(input.taskId, args.taskId);
        const validation = validateGeneratedToolInput(tool, input);
        assert.equal(validation.ok, true, JSON.stringify(validation));
        assert.equal(Object.hasOwn(input, 'reason'), false);
        received = true;
        return { content: [] };
      },
    },
    '@aglit-ai/runtime-api/node/conversations/session-config-utils': {},
    './employee-task-receipts': {},
    './employee-directory': {},
  }, process.env.DISPATCH_SOURCE ? readFileSync(process.env.DISPATCH_SOURCE, 'utf8') : undefined);
  await executeEmployeeTaskOperation(args, { employeeId: 'manager', sessionId: 'manager-chat' });
  assert.equal(received, true);
  assert.equal(args.reason, 'The throwaway task is no longer needed.');
  console.log('Manager cancel retains its reason at the source and passes the receiver schema.');
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
