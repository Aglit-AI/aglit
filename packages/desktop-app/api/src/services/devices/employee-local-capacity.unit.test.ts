import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';

// Run the actual bounded reader without booting providers or runtime services.
const source = ts.createSourceFile(
  'capacity.ts',
  fs.readFileSync(
    path.resolve('packages/desktop-app/api/src/services/devices/employee-capacity.ts'),
    'utf8'
  ),
  ts.ScriptTarget.Latest,
  true
);
const declarations = ['readLocalEmployeeCapacity', 'readEmployeeCapacity'].map(name => {
  const node = source.statements.find(
    node => ts.isFunctionDeclaration(node) && node.name?.text === name
  );
  assert.ok(node, `Missing committed reader: ${name}`);
  return node.getText(source);
});
const code = ts.transpileModule(declarations.join('\n'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;

function reader(metrics: unknown) {
  const lookups: string[] = [];
  const tasks: Record<string, any> = {
    own: { id: 'own', name: 'Owned task', workspaceId: 'workspace', agentId: 'manager' },
    peer: { id: 'peer', name: 'Peer task', workspaceId: 'workspace', agentId: 'peer' },
    foreign: { id: 'foreign', name: 'Foreign task', workspaceId: 'foreign', agentId: 'manager' },
  };
  const services: Record<string, any> = {
    runs: {
      listCapacityRuns: async (limit: number) => {
        assert.equal(limit, 500);
        return ['own', 'peer', 'foreign'].map(taskId => ({
          taskId,
          state: 'running',
          enqueuedAt: 0,
        }));
      },
    },
    tasks: {
      getTaskForExecution: async (id: string, workspaceId: string) => {
        lookups.push(`${workspaceId}:${id}`);
        return tasks[id];
      },
    },
    metrics: {
      getFreshMetrics: async () => {
        if (metrics instanceof Error) throw metrics;
        return metrics;
      },
    },
  };
  const module = { exports: {} as any };
  vm.runInNewContext(code, {
    exports: module.exports,
    module,
    container: { resolve: (key: string) => services[key] },
    DurableTaskRuntimeStore: 'runs',
    TaskService: 'tasks',
    ComputerMetricsService: 'metrics',
    getTaskDefinitionAgentId: (task: any) => task.agentId,
    getAutomaticProviderCapacity: () => ({
      activeCount: 1,
      maxConcurrent: Infinity,
      availableSlots: Infinity,
    }),
  });
  return { api: module.exports, lookups };
}

test('authenticated wrapper preserves exact scope and excludes other agents and tenants', async () => {
  const { api, lookups } = reader({
    capturedAt: '2026-10-02T23:00:00.000Z',
    system: {
      cpuPercent: 42,
      memoryPercent: 52,
      diskPercent: null,
      diskTotalBytes: null,
      diskUsedBytes: null,
    },
  });
  const result = await api.readEmployeeCapacity({ workspaceId: 'workspace', agentId: 'manager' });
  assert.deepEqual(lookups, ['workspace:own', 'workspace:peer', 'workspace:foreign']);
  assert.equal(result.active_count, 1);
  assert.equal(result.tasks.length, 1);
  assert.equal(result.tasks[0].task_id, 'own');
  assert.equal(result.device.cpu_percent, 42);
  assert.equal(result.device.metrics_captured_at, '2026-10-02T23:00:00.000Z');
  assert.equal(result.device.disk_free_bytes, null);
  assert.equal(result.device.available_provider_slots, null);
});

test('local reader propagates unavailable metrics for the roster to display unknown', async () => {
  const { api } = reader(new Error('metrics unavailable'));
  await assert.rejects(
    api.readLocalEmployeeCapacity('workspace', 'manager'),
    /metrics unavailable/
  );
});
