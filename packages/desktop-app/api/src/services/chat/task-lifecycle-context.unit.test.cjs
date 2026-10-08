const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test, after } = require('node:test');
const { createRequire } = require('node:module');
const repo = path.resolve(__dirname, '../../../../../..');
const requireDependency = createRequire(path.join(repo, 'package.json'));
const ts = requireDependency('typescript');
const fixtureRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-lifecycle-fixture-'));
after(() => fs.rmSync(fixtureRoot, { recursive: true, force: true }));

// Only installed configuration/storage inputs are fixtures. Team/author/session validation,
// generated routing, async actor context, and lifecycle builder execute their actual source.
const state = {};
class FileStorageManager {}
class RemoteAccessService {}
class TaskService {}
const storage = {
  userDataPath: fixtureRoot,
  getFullFilePath: parts => path.join(fixtureRoot, ...parts),
};
const cache = new Map();
function load(filename) {
  filename = path.resolve(filename);
  if (cache.has(filename)) return cache.get(filename).exports;
  const source = fs.readFileSync(filename, 'utf8');
  const output = ts.transpileModule(source, {
    compilerOptions: {
      target: ts.ScriptTarget.ES2020,
      module: ts.ModuleKind.CommonJS,
      esModuleInterop: true,
      experimentalDecorators: true,
    },
    fileName: filename,
  }).outputText;
  const module = { exports: {} };
  cache.set(filename, module);
  const localRequire = id => {
    if (id === 'tsyringe')
      return {
        container: {
          resolve: token => {
            if (token === FileStorageManager) return storage;
            if (token === RemoteAccessService)
              return { getRegisteredDeviceId: async () => state.deviceId };
            if (token === TaskService) return { getTask: async () => null };
            throw new Error('Unexpected fixture service');
          },
        },
      };
    if (id.endsWith('/core/file-storage-manager')) return { FileStorageManager };
    if (id.endsWith('/remote/remote-access-service')) return { RemoteAccessService };
    if (id.endsWith('/task/task-service')) return { TaskService };
    if (id.endsWith('/chat/session-config-utils'))
      return { getLocalSessionDeviceId: () => state.deviceId };
    if (id.endsWith('/workspace/workspace-service'))
      return {
        listPackageReferences: async () => {
          state.referenceReads += 1;
          return state.switchAfterRead && state.referenceReads > state.switchAfterRead
            ? [{ id: 'changed-team', enabled: true }]
            : state.references;
        },
        getManagedWorkspaceDeviceAssignments: async (_storage, teamId) =>
          state.rosters[teamId] ?? [],
        getManagedWorkspaceAgent: async (_storage, teamId, agentId) =>
          state.rosters[teamId]?.some(entry => entry.agentId === agentId)
            ? { name: agentId }
            : null,
      };
    if (id === '@aglit-ai/types')
      return load(path.join(repo, 'packages/types/src/generated/runtime-api-types.ts'));
    if (id === '@aglit-ai/types/employee-task-delegation')
      return load(path.join(repo, 'packages/types/src/employee-task-delegation.ts'));
    if (id.startsWith('.')) {
      const resolved = path.resolve(path.dirname(filename), id);
      if (fs.existsSync(resolved + '.ts')) return load(resolved + '.ts');
    }
    return requireDependency(id);
  };
  new Function('require', 'module', 'exports', '__dirname', '__filename', output)(
    localRequire,
    module,
    module.exports,
    path.dirname(filename),
    filename
  );
  return module.exports;
}
const context = load(path.join(__dirname, 'task-lifecycle-context.ts'));
const { buildTaskLifecycleEvent, persistTaskLifecycleEvent } = load(
  path.join(__dirname, 'task-lifecycle-presentation.ts')
);
const origin = {
  kind: 'task',
  title: 'Creator',
  ticketId: 'AGLI-1',
  taskId: 'source',
  agentId: 'source-agent',
  deviceId: 'source-device',
  sessionId: 'source-chat',
};
const task = {
  id: 'target',
  ticketId: 'AGLI-2',
  status: 'active',
  chatSessionId: 'target-chat',
  updatedAt: '2026-10-07T00:00:00Z',
  sequence: { tool: { config: { agentId: 'owner' } } },
};
const delegation = () => ({
  version: 1,
  managerEmployeeId: 'sender',
  employeeId: 'receiver',
  sourceDeviceId: 'source-device',
  targetDeviceId: 'target-device',
  agentId: 'target-agent',
  originSessionId: 'source-chat',
  employeeTaskId: 'target',
  requestId: 'request',
  senderOrigin: { ...origin },
});
const execution = () => ({ id: 'execution', agentId: 'source-agent', sessionId: 'source-chat' });
const event = actor => buildTaskLifecycleEvent(task, undefined, actor);
function reset() {
  state.referenceReads = 0;
  state.switchAfterRead = undefined;
  state.deviceId = 'source-device';
  state.references = [{ id: 'team', enabled: true }];
  state.rosters = {
    team: [
      { employeeId: 'sender', agentId: 'source-agent', primaryLaptopDeviceId: 'source-device' },
      { employeeId: 'receiver', agentId: 'target-agent', primaryLaptopDeviceId: 'target-device' },
    ],
  };
  const dir = path.join(fixtureRoot, 'agents/source-agent/sessions/source-chat');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(dir, 'session-config.json'),
    JSON.stringify({ agentId: 'source-agent', title: 'Creator' })
  );
}
const resolveLocal = input =>
  context.resolveTaskLifecycleActor(input ?? execution(), async () => 'Agle');

test('authenticated local source uses canonical generated employee chat route', async () => {
  reset();
  const actor = await resolveLocal();
  assert.deepEqual(event(actor).navigation, {
    kind: 'chat',
    path: '/employees/source-device/chats/source-chat',
    sessionId: 'source-chat',
    agentId: 'source-agent',
    deviceId: 'source-device',
  });
});
test('delegated source passes actual current team author validation', async () => {
  reset();
  const actor = await context.resolveTaskLifecycleActor(
    { id: 'execution', employeeTaskDelegation: delegation() },
    async () => {
      throw new Error('Must not substitute receiver');
    }
  );
  assert.equal(event(actor).actorLabel, 'AGLI-1');
  assert.equal(event(actor).navigation.path, '/employees/source-device/chats/source-chat');
});
test('JSON actor copy and forged origin cannot navigate', async () => {
  reset();
  const actor = await resolveLocal();
  assert.equal(event(JSON.parse(JSON.stringify(actor))).navigation, undefined);
  assert.equal(event({ kind: 'agent', label: 'Forged', origin }).navigation, undefined);
});
test('missing configured team and ambiguous team configuration fail closed', async () => {
  reset();
  state.references = [];
  assert.equal(event(await resolveLocal()).navigation, undefined);
  reset();
  state.references.push({ id: 'other', enabled: true });
  state.rosters.other = [...state.rosters.team];
  assert.equal(event(await resolveLocal()).navigation, undefined);
});
test('team configuration changes during resolution cannot navigate', async () => {
  reset();
  state.switchAfterRead = 1;
  state.rosters['changed-team'] = [...state.rosters.team];
  assert.equal(event(await resolveLocal()).navigation, undefined);
});
test('foreign or duplicated local roster source cannot navigate', async () => {
  reset();
  state.rosters.team = state.rosters.team.slice(1);
  assert.equal(event(await resolveLocal()).navigation, undefined);
  reset();
  state.rosters.team.push({ ...state.rosters.team[0] });
  assert.equal(event(await resolveLocal()).navigation, undefined);
});
test('missing and conflicting exact owned session cannot navigate', async () => {
  reset();
  assert.equal(
    event(await resolveLocal({ ...execution(), sessionId: 'absent' })).navigation,
    undefined
  );
  fs.writeFileSync(
    path.join(fixtureRoot, 'agents/source-agent/sessions/source-chat/session-config.json'),
    JSON.stringify({ agentId: 'foreign-agent', title: 'Foreign' })
  );
  assert.equal(event(await resolveLocal()).navigation, undefined);
});
test('forged metadata cannot replace runtime-owned source', async () => {
  reset();
  const actor = await resolveLocal({
    ...execution(),
    metadata: {
      origin: { ...origin, deviceId: 'foreign' },
      teamId: 'foreign',
      employeeTaskDelegation: delegation(),
    },
  });
  assert.equal(event(actor).navigation.deviceId, 'source-device');
});
test('delegated missing/foreign/conflicting source context fails closed', async () => {
  for (const change of [
    scope => {
      delete scope.senderOrigin;
    },
    scope => {
      scope.sourceDeviceId = 'foreign';
    },
    scope => {
      scope.senderOrigin.agentId = 'foreign';
    },
    scope => {
      scope.senderOrigin.deviceId = 'foreign';
    },
    scope => {
      scope.senderOrigin.sessionId = 'foreign';
    },
    scope => {
      scope.targetDeviceId = 'foreign';
    },
  ]) {
    reset();
    const scope = delegation();
    change(scope);
    assert.equal(
      event(
        await context.resolveTaskLifecycleActor(
          { id: 'execution', employeeTaskDelegation: scope },
          async () => 'Receiver'
        )
      ).navigation,
      undefined
    );
  }
});
test('SDK operator excluded; authenticated human and lifecycle transitions preserved', async () => {
  reset();
  assert.equal(
    await resolveLocal({ ...execution(), metadata: { localSdkOperator: true } }),
    undefined
  );
  const human = await resolveLocal({
    id: 'execution',
    metadata: { userInitiated: true, remoteAuth: { userEmail: 'user@example.com' } },
  });
  assert.equal(event(human).actorLabel, 'User');
  assert.equal(
    buildTaskLifecycleEvent({ ...task, status: 'paused' }, 'active', human).action,
    'paused'
  );
  assert.equal(
    buildTaskLifecycleEvent({ ...task, status: 'completed' }, 'active').action,
    'completed'
  );
  assert.equal(buildTaskLifecycleEvent({ ...task, status: 'paused' }, 'paused'), undefined);
  assert.equal(buildTaskLifecycleEvent(task, 'paused'), undefined);
  assert.equal(event(undefined).actorLabel, 'System');
});
test('verified snapshot cannot be mutated and stays isolated across async actor runs', async () => {
  reset();
  const actor = await resolveLocal();
  assert.equal(Object.isFrozen(actor.origin), true);
  const labels = await Promise.all([
    context.withTaskLifecycleActor(actor, async () => {
      await Promise.resolve();
      return context.getTaskLifecycleActor().label;
    }),
    context.withTaskLifecycleActor({ kind: 'user', label: 'User' }, async () => {
      await Promise.resolve();
      return context.getTaskLifecycleActor().label;
    }),
  ]);
  assert.deepEqual(labels, ['Agle', 'User']);
  assert.equal(context.getTaskLifecycleActor(), undefined);
});
test('actual persistence writes the authorized lifecycle event after transition', async () => {
  reset();
  const actor = await resolveLocal();
  const dir = path.join(fixtureRoot, 'persisted');
  fs.mkdirSync(dir);
  await context.withTaskLifecycleActor(actor, () =>
    persistTaskLifecycleEvent(task, undefined, () => dir)
  );
  const timeline = load(path.join(__dirname, 'session-timeline-log.ts'));
  const entries = timeline.readAllSessionTimelineEntries(dir);
  assert.equal(entries.length, 1);
  assert.equal(entries[0].metadata.taskLifecycle.navigation.deviceId, 'source-device');
});
