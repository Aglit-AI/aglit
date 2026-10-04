// Bounded source-level behavioral regression. Run with node --test; requires typescript.
// Dependency doubles model TaskService authorization without reading live user data.
const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Module = require('node:module');
const ts = require('typescript');
const root = path.resolve(__dirname, '../..');
const devices = 'packages/desktop-app/api/src/services/devices/';
function load(name, doubles = {}) {
  const filename = path.join(root, devices, name + '.ts');
  const compiled = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, esModuleInterop: true },
    fileName: filename,
  });
  const instance = new Module(filename, module);
  instance.filename = filename;
  instance.paths = Module._nodeModulePaths(path.dirname(filename));
  const originalRequire = instance.require.bind(instance);
  instance.require = id => {
    if (Object.hasOwn(doubles, id)) return doubles[id];
    const dependency = path.resolve(path.dirname(filename), id) + '.ts';
    if (id.startsWith('.') && fs.existsSync(dependency)) {
      return load(path.relative(path.join(root, devices), dependency).slice(0, -3), doubles);
    }
    return originalRequire(id);
  };
  instance._compile(compiled.outputText, filename);
  return instance.exports;
}
const matching = load('employee-task-reference-matching');
const receipt = (id, name, status = 'active', employeeId = 'agle') => ({
  delegation: {employeeId, employeeTaskId: id, workspaceId: 'workspace', originSessionId: 'manager-session'},
  handoff: {task_name: name}, lastKnownStatus: {status}, updatedAt: '2026-10-03T00:00:00Z',
});
test('equal exact objectives cannot silently prefer the newer release task', () => {
  const login = receipt('et-' + 'a'.repeat(40), 'Inspect corporate browser sign-in');
  const release = {...receipt('et-' + 'b'.repeat(40), 'Inspect corporate browser sign-in'), updatedAt: '2026-10-04T00:00:00Z'};
  const candidates = matching.rankEmployeeTaskReferences([login, release], login.handoff.task_name, 'agle');
  assert.equal(candidates[0].taskId, release.delegation.employeeTaskId);
  assert.equal(matching.hasUnambiguousEmployeeTaskMatch(candidates), false);
});
test('a unique exact objective still beats a merely similar older draft', () => {
  const login = receipt('et-' + 'a'.repeat(40), 'Inspect corporate browser sign-in');
  const other = receipt('et-' + 'b'.repeat(40), 'Inspect corporate browser');
  const candidates = matching.rankEmployeeTaskReferences([other, login], login.handoff.task_name, 'agle');
  assert.equal(candidates[0].taskId, login.delegation.employeeTaskId);
  assert.equal(matching.hasUnambiguousEmployeeTaskMatch(candidates), true);
});
test('session-only and run-only objective lookup fail closed before selecting a release', () => {
  const release = receipt('et-' + 'b'.repeat(40), 'Inspect corporate browser sign-in');
  for (const scope of [{sessionId:'login-session'}, {runId:'login-run'}]) {
    assert.throws(() => matching.rankEmployeeTaskReferences([release], release.handoff.task_name, 'agle', scope),
      /An exact delegated task identifier is required when a session or run is supplied/);
  }
});
test('a user-completed sign-in does not make unrelated or completed task owners eligible', () => {
  const login = receipt('et-' + 'a'.repeat(40), 'Inspect corporate browser sign-in', 'paused');
  const foreign = receipt('et-' + 'c'.repeat(40), login.handoff.task_name, 'active', 'other');
  const completed = receipt('et-' + 'd'.repeat(40), login.handoff.task_name, 'completed');
  const before = JSON.stringify([login, foreign, completed]);
  assert.deepEqual(matching.rankEmployeeTaskReferences([login, foreign, completed], login.handoff.task_name, 'agle')
    .map(candidate => candidate.taskId), [login.delegation.employeeTaskId]);
  assert.equal(JSON.stringify([login, foreign, completed]), before);
});
test('local login UUID and ticket without a manager receipt give a precise blocker', async () => {
  const userDataPath = fs.mkdtempSync(path.join(os.tmpdir(), 'login-owner-benchmark-'));
  const local = {id:'59cf906c-b735-4d88-8d67-c8df8372a036', ticketId:'AGLI-2643',
    workspaceId:'workspace', sequence:{tool:{config:{agentId:'manager'}}}};
  const source = load('employee-task-receipts', {
    tsyringe: {container:{resolve:()=>({getTaskForExecution:async()=>local})}},
    '../task/task-service': {TaskService:class {}},
  });
  try {
    for (const id of [local.id, local.ticketId]) {
      await assert.rejects(source.resolveEmployeeTaskReceiptId({userDataPath}, 'manager', id, 'agle', 'workspace'),
        /No manager outbound delegation receipt matches this exact task/);
    }
    assert.deepEqual(fs.readdirSync(userDataPath), []);
  } finally { fs.rmSync(userDataPath, {recursive:true, force:true}); }
});
for (const [label, taskWorkspace, taskAgent, callerWorkspace] of [
  ['foreign workspace', 'foreign-workspace', 'manager', 'workspace'],
  ['foreign agent', 'workspace', 'foreign-agent', 'workspace'],
  ['missing authenticated workspace', 'workspace', 'manager', undefined],
]) {
  test(`a resolved local task in a ${label} is indistinguishable from a missing task`, async () => {
    const userDataPath = fs.mkdtempSync(path.join(os.tmpdir(), 'login-owner-benchmark-'));
    const local = {id:'foreign-local-task', ticketId:'AGLI-999', workspaceId:taskWorkspace,
      sequence:{tool:{config:{agentId:taskAgent}}}};
    const source = load('employee-task-receipts', {
      tsyringe: {container:{resolve:()=>({getTaskForExecution:async()=>local})}},
      '../task/task-service': {TaskService:class {}},
    });
    const missing = load('employee-task-receipts', {
      tsyringe: {container:{resolve:()=>({getTaskForExecution:async()=>null})}},
      '../task/task-service': {TaskService:class {}},
    });
    try {
      let missingMessage;
      try { await missing.resolveEmployeeTaskReceiptId({userDataPath}, 'manager', local.id, 'agle', callerWorkspace); }
      catch (error) { missingMessage = error.message; }
      assert.match(missingMessage, /^Invalid employee task reference:/);
      await assert.rejects(source.resolveEmployeeTaskReceiptId({userDataPath}, 'manager', local.id, 'agle', callerWorkspace),
        error => error.message === missingMessage);
      assert.deepEqual(fs.readdirSync(userDataPath), []);
    } finally { fs.rmSync(userDataPath, {recursive:true, force:true}); }
  });
}
test('an inaccessible local task never discloses its owner or supplies a replacement', async () => {
  const userDataPath = fs.mkdtempSync(path.join(os.tmpdir(), 'login-owner-benchmark-'));
  const source = load('employee-task-receipts', {
    tsyringe: {container:{resolve:()=>({getTaskForExecution:async()=>null})}},
    '../task/task-service': {TaskService:class {}},
  });
  try {
    await assert.rejects(source.resolveEmployeeTaskReceiptId({userDataPath}, 'manager', 'local-task', 'agle'),
      /Invalid employee task reference/);
  } finally { fs.rmSync(userDataPath, {recursive:true, force:true}); }
});
test('a real exact receipt remains resolvable only for its assigned employee', async () => {
  const userDataPath = fs.mkdtempSync(path.join(os.tmpdir(), 'login-owner-benchmark-'));
  const id = 'et-' + 'e'.repeat(40);
  const directory = path.join(userDataPath, 'employee-task-delegation', 'outbound', 'manager');
  fs.mkdirSync(directory, {recursive:true});
  fs.writeFileSync(path.join(directory, id + '.json'), JSON.stringify({
    delegation:{employeeId:'agle', employeeTaskId:id, canonicalTicketId:'AGLI-100'},
  }));
  const source = load('employee-task-receipts', {
    tsyringe: {container:{resolve:()=>({getTaskForExecution:async()=>null})}},
    '../task/task-service': {TaskService:class {}},
  });
  try {
    assert.equal(await source.resolveEmployeeTaskReceiptId({userDataPath}, 'manager', 'AGLI-100', 'agle'), id);
    await assert.rejects(source.resolveEmployeeTaskReceiptId({userDataPath}, 'manager', 'AGLI-100', 'other'),
      /Invalid employee task reference/);
  } finally { fs.rmSync(userDataPath, {recursive:true, force:true}); }
});
