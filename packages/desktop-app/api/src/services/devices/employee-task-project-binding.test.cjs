'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), os = require('node:os');
const { randomUUID } = require('node:crypto');
const vm = require('node:vm'), ts = require('typescript');

const compilerOptions = { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 };
const project = { groupId: '0fb5a39d-5ad8-4e8a-9a31-4e7759234dce', teamId: 'team', directory: 'packages/app' };

test('required project binding rejects forged context and fails closed on an older receiver', () => {
  const exports = {};
  const file = path.join(__dirname, 'employee-task-project-binding.ts');
  vm.runInNewContext(ts.transpileModule(fs.readFileSync(file, 'utf8'), { compilerOptions }).outputText, {
    exports, require: name => {
      assert.equal(name, './task-reassignment-project');
      return { parseReassignmentProject: value => value };
    },
  });
  const { parsePrivateEmployeeTaskProject, REQUIRED_SYNCED_PROJECT_ARGUMENT } = exports;
  assert.equal(parsePrivateEmployeeTaskProject(true, undefined, undefined), undefined);
  assert.equal(parsePrivateEmployeeTaskProject(true, true, project), project);
  assert.throws(() => parsePrivateEmployeeTaskProject(false, true, project));
  assert.throws(() => parsePrivateEmployeeTaskProject(true, true, undefined));
  assert.throws(() => parsePrivateEmployeeTaskProject(true, undefined, project));

  const yaml = require('yaml'), Ajv = require('ajv');
  const publicCreate = yaml.parse(fs.readFileSync(path.resolve(__dirname,
    '../../../../../types/schema/tool-schemas/employee/create.yaml'), 'utf8')).$defs.P1EmployeeCreateInput;
  const validate = new Ajv({ strict: false }).compile(publicCreate);
  const create = { action: 'create', employee_id: 'receiver', name: 'Verify the synced repo' };
  assert.equal(validate(create), true);
  assert.equal(validate({ ...create, [REQUIRED_SYNCED_PROJECT_ARGUMENT]: true }), false);
});

function taskServiceFixture(t, failWrite = false) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'delegated-task-project-')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const file = path.join(__dirname, '../task/task-service.ts');
  const source = ts.createSourceFile(file, fs.readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true);
  const original = source.statements.find(node => ts.isClassDeclaration(node) && node.name?.text === 'TaskService');
  const methods = ['createTask', 'ensureTaskChatSession'].map(name =>
    original.members.find(node => node.name?.getText(source) === name).getText(source));
  const exports = {}, identity = value => value, omitted = () => undefined, events = [];
  const compiled = ts.transpileModule(`class TaskService { ${methods.join('\n')} } exports.TaskService = TaskService;`, {
    compilerOptions,
  }).outputText;
  vm.runInNewContext(compiled, {
    exports, randomUUID, path, TASK_DATABASE: 'tasks', TASK_DEFINITION_SCHEMA_VERSION: 1,
    SESSION_CONFIG_FILENAME: 'session-config.json', taskHeaderIcon: omitted,
    normalizeCycleStartDate: omitted, toTrimmedString: value => typeof value === 'string' ? value : undefined,
    toOptionalTaskId: omitted, toTaskIdList: omitted, toOptionalTaskPriority: omitted,
    toOptionalTaskResolution: omitted, toOptionalResolutionNote: omitted, ensureTaskId: identity,
    normalizeTaskCategories: value => value ?? [], normalizeNotificationRecipientEmails: () => [],
    resolveAllowedNotificationRecipientEmails: () => [], toOptionalTaskSource: omitted,
    toIsSystemTask: omitted, toOptionalSystemTaskKey: omitted, taskComplexity: identity,
    normalizeTaskTriggers: identity, withDefaultTaskExecutionMetadata: identity,
    normalizeTask: identity, validateTaskDefinition: task => ({ accepted: true, task }),
    getTaskDefinitionEmployeeId: task => task.sequence.tool.config.employeeId,
    getAgentSessionPath: (_storage, employee, session) => path.join(root, employee, session),
    ensureSessionTimeline() {},
    writeSessionConfigFile: async (file, config) => {
      if (failWrite) throw Error('Simulated destination chat persistence failure');
      await fs.promises.mkdir(path.dirname(file), { recursive: true });
      await fs.promises.writeFile(file, JSON.stringify(config));
      events.push('chat');
    },
  }, { filename: file });
  const service = new exports.TaskService();
  Object.assign(service, {
    storageManager: { put: async () => { events.push('task'); } },
    getTaskKey: identity, assignTaskTicketFields: identity, provisionHourlyReportChat: identity,
    clearTaskListCache() {}, async recordTaskLifecycle() {},
  });
  return { root, service, events };
}

const payload = { name: 'Verify the synced repo', status: 'active', trigger: [],
  sequence: { tool: { config: { employeeId: 'receiver', toolId: 'p1_chat' } } } };

test('the delegated task is visible to the scheduler only after its destination chat has a verified cwd', async t => {
  const f = taskServiceFixture(t);
  const workingDirectory = path.join(f.root, 'synced-repo', 'packages', 'app');
  const task = await f.service.createTask(payload, undefined, undefined, { binding: project, workingDirectory });
  const config = JSON.parse(fs.readFileSync(path.join(f.root, 'receiver', task.chatSessionId, 'session-config.json')));
  assert.deepEqual(f.events, ['chat', 'task']);
  assert.equal(config.taskId, task.id);
  assert.deepEqual(config.syncedProject, project);
  assert.equal(config.project, workingDirectory);
  assert.equal(config.workingDirectory, workingDirectory);
  assert.equal(config.workingDirectorySource, 'user');
});

test('failed chat persistence cannot leave a runnable delegated task', async t => {
  const f = taskServiceFixture(t, true);
  await assert.rejects(f.service.createTask(payload, undefined, undefined, {
    binding: project, workingDirectory: f.root,
  }), /destination chat persistence failure/);
  assert.deepEqual(f.events, []);
});
