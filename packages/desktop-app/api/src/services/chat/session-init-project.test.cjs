'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const Module = require('node:module'), esbuild = require('esbuild');

function load(filename, imports) {
  const m = new Module(filename, module);
  m.filename = filename;
  m.paths = module.paths;
  m.require = name => imports[name] || require(name);
  m._compile(esbuild.transformSync(fs.readFileSync(filename, 'utf8'), { loader: 'ts', format: 'cjs' }).code, filename);
  return m.exports;
}

function fixture(t) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'session-init-project-')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const resolved = path.join(root, 'ready-project');
  fs.mkdirSync(resolved);
  const lookup = [];
  let synced;
  const writer = load(path.resolve(__dirname, '../../../../../runtime-api/src/node/conversations/session-config-utils.ts'), {
    '../approvals/native-mcp-durable-json': { replaceJsonFileDurably: (file, body) => fs.promises.writeFile(file, body) },
    '../approvals/native-mcp-approval-projection': { fenceToolUseWrite: (_file, write) => write() },
  });
  const { initializeAgentSession } = load(path.join(__dirname, 'session-init-service.ts'), {
    '@aglit-ai/types': { ALWAYS_ENABLED_TOOL_IDS: [], normalizeProviderInput: x => x },
    '../agent/agent-provider-settings': { resolveAgentProviderSettings: () => ({ chatProvider: 'codex' }) },
    './session-agent-snapshot': { persistSessionAgentSnapshot: async () => null },
    '@aglit-ai/runtime-api/node/conversations/session-config-utils': writer,
    '@aglit-ai/runtime-api/node/conversations/session-timeline-log': { ensureSessionTimeline() {} },
    '@aglit-ai/runtime-api/node/conversations/session-path-resolver': { getAgentSessionPath: (_storage, employee, session) => path.join(root, employee, session) },
    '../../utils/perf-log': { perfLog() {} },
    '../provider/codex-model-compat': { normalizeCodexCompatibleModel: (_provider, model) => model },
    '../provider/customer-model-catalog': { hasCustomerModelCatalog: () => true },
    './project-directory': { resolveProjectDirectory: input => fs.promises.realpath(input) },
    '../devices/task-reassignment-project': {
      findSyncedProjectForDirectory: async (_storage, employee, directory) => {
        lookup.push({ employee, directory });
        if (synced instanceof Error) throw synced;
        return synced;
      },
    },
  });
  const deps = {
    employeeManagementService: { getAgent: async () => ({ name: 'Receiver', startDirectory: root }) },
    systemSettingsService: { getSettings: async () => null },
    storageManager: {},
  };
  return { initialize: workingDirectory => initializeAgentSession({ employeeId: 'receiver', workingDirectory }, deps),
    setProject: value => { synced = value; }, lookup, writer, root, resolved,
    configPath: id => path.join(root, 'receiver', id, 'session-config.json') };
}

test('normal chat saves the enrolled repo and explicit local cwd before any provider starts', async t => {
  const f = fixture(t);
  const binding = { groupId: '0fb5a39d-5ad8-4e8a-9a31-4e7759234dce', teamId: 'team', directory: '' };
  f.setProject(binding);
  const result = await f.initialize(f.resolved);
  assert.equal(result.status, 200);
  assert.deepEqual(f.lookup, [{ employee: 'receiver', directory: f.resolved }]);
  const file = f.configPath(result.body.sessionId);
  const config = JSON.parse(fs.readFileSync(file));
  assert.deepEqual(config.syncedProject, binding);
  assert.equal(config.project, f.resolved);
  assert.equal(config.workingDirectory, f.resolved);
  assert.equal(config.workingDirectorySource, 'user');
  await f.writer.writeSessionConfigFile(file, { employeeId: 'receiver' });
  const rewritten = JSON.parse(fs.readFileSync(file));
  assert.deepEqual(rewritten.syncedProject, binding);
  assert.equal(rewritten.workingDirectory, f.resolved);
  assert.equal(rewritten.workingDirectorySource, 'user');
});

test('ordinary local folders and generic chats keep existing behavior, while ambiguous sync selection fails', async t => {
  const f = fixture(t);
  const plain = await f.initialize(f.resolved);
  const plainConfig = JSON.parse(fs.readFileSync(f.configPath(plain.body.sessionId)));
  assert.equal(plainConfig.workingDirectory, f.resolved);
  assert.equal(plainConfig.syncedProject, undefined);
  const generic = await f.initialize();
  assert.equal(generic.status, 200);
  assert.equal(f.lookup.length, 1);
  f.setProject(Error('Select one enabled synced project for this directory'));
  const rejected = await f.initialize(f.resolved);
  assert.equal(rejected.status, 400);
  assert.match(rejected.body.error, /Select one enabled synced project/);
  assert.equal(fs.readdirSync(path.join(f.root, 'receiver')).length, 2);
});
