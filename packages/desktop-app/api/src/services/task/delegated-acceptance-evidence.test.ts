import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Task } from '@aglit-ai/types';
import type { TaskService } from './task-service';
import type { FileStorageManager } from '../core/file-storage-manager';
import type { EmployeeTaskReference } from '../devices/employee-task-dispatch';
import { attachCanonicalProgress, captureOriginalAcceptanceScope } from './canonical-work-progress';
import { compactTaskForList } from './task-list-output';
import {
  recordAcceptanceEvidence,
  validateAcceptanceEvidence,
  receivedEvidenceKey,
} from './delegated-acceptance-evidence';
import {
  syncCanonicalManagerTaskResult,
  delegatedTaskExecution,
} from '../devices/canonical-employee-task';

jest.mock('../tool/first-party-providers/system/tools/workspace-scope', () => ({
  getConfiguredTeamId: jest.fn(async () => 'team-a'),
}));
const original = '2026-10-03T01:00:00.000Z';
const observed = '2026-10-03T02:00:00.000Z';
const delegation = {
  managerEmployeeId: 'manager',
  sourceDeviceId: 'manager-device',
  employeeId: 'employee',
  targetDeviceId: 'employee-device',
  agentId: 'employee-agent',
  employeeTaskId: 'task-1',
  originSessionId: 'manager-session',
} as EmployeeTaskReference['delegation'];
const manager = (): Task =>
  ({
    id: 'task-1',
    name: 'task',
    status: 'active',
    trigger: [],
    ticketId: 'AGLI-1',
    ticketNumber: 1,
    sequence: {
      tool: {
        id: 'root',
        type: 'call-tool',
        config: {
          agentId: 'manager-agent',
          toolId: 'p1_chat',
          arguments: {},
        },
      },
    },
    createdAt: '2026-10-02T00:00:00.000Z',
    updatedAt: original,
    delegatedExecution: {
      ...delegatedTaskExecution(delegation, 'manager-agent', 'manager'),
      runId: 'run-1',
      sessionId: 'session-1',
    },
  }) as Task;
const evidence = () => ({
  teamId: 'team-a',
  taskId: 'task-1',
  agentId: 'employee-agent',
  deviceId: 'employee-device',
  managerAgentId: 'manager-agent',
  sessionId: 'session-1',
  runId: 'run-1',
  observedAt: observed,
  scope: {
    taskId: 'task-1',
    revision: original,
    capturedAt: original,
    basis: 'original_acceptance_todos',
    itemIds: ['a', 'b'],
    sessionId: 'session-1',
    agentId: 'employee-agent',
  },
  items: ['a', 'b'].map(id => ({ id, status: 'completed', updatedAt: original })),
});
describe('authenticated original acceptance handoff', () => {
  const records = new Map<string, unknown>();
  const storage = {
    get: jest.fn(async (_db: string, key: string) => records.get(key) ?? null),
    put: jest.fn(async (_db: string, key: string, value: unknown) => {
      records.set(key, value);
    }),
  } as unknown as FileStorageManager;
  beforeEach(() => {
    records.clear();
    jest.clearAllMocks();
  });
  it('exports frozen employee scope, synchronizes it, and derives canonical manager progress locally', async () => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'delegated-acceptance-'));
    try {
      const owner = manager();
      const employee = {
        ...owner,
        sequence: {
          tool: {
            id: 'root',
            type: 'call-tool',
            config: {
              agentId: 'employee-agent',
              toolId: 'p1_chat',
              arguments: {},
            },
          },
        },
        delegatedExecution: { ...owner.delegatedExecution!, role: 'employee' },
      } as Task;
      await fs.writeFile(
        path.join(directory, 'todo-list.json'),
        JSON.stringify({
          originalAcceptance: { capturedAt: original, itemIds: ['a', 'b'] },
          items: [...evidence().items, { id: 'later', status: 'pending' }],
        })
      );
      await captureOriginalAcceptanceScope(
        storage,
        employee,
        'session-1',
        'employee-agent',
        directory
      );
      const detail = (
        await attachCanonicalProgress(storage, [employee], () => directory, jest.fn(), observed, {
          id: 'run-1',
          chatSessionId: 'session-1',
        })
      )[0];
      expect(detail.acceptanceEvidence).toEqual(evidence());
      // Simulate separate runtimes: the manager has no employee session/ledger.
      records.clear();
      const tasks = {
        getTaskForLifecycle: jest.fn(async () => owner),
        getTaskForExecution: jest.fn(async () => owner),
        linkDelegatedTaskExecution: jest.fn(async () => owner),
        updateTask: jest.fn(async () => owner),
        recordDelegatedAcceptanceEvidence: jest.fn(async (task, value, run, session) =>
          recordAcceptanceEvidence(storage, task, value, run, session)
        ),
      } as unknown as TaskService;
      const reference = {
        delegation: { ...delegation },
        latestResult: {
          success: true,
          action: 'get',
          task: detail,
          runId: 'run-1',
          sessionId: 'session-1',
        },
      } as unknown as EmployeeTaskReference;
      await syncCanonicalManagerTaskResult(tasks, reference, 'manager-agent');
      const resolve = jest.fn(() => {
        throw new Error('remote/local employee session must not be read');
      });
      const get = jest.fn();
      const result = (await attachCanonicalProgress(storage, [owner], resolve, get, observed))[0];
      expect(result).toMatchObject({
        status: 'active',
        percentageComplete: 100,
        progress: {
          completed: 2,
          total: 2,
          scopeRevision: original,
          review: { percentageComplete: null },
          deployment: { percentageComplete: null },
        },
      });
      expect(resolve).not.toHaveBeenCalled();
      expect(get).not.toHaveBeenCalled();
      expect(result.acceptanceEvidence).toBeUndefined();
      const listEmployee = (
        await attachCanonicalProgress(storage, [employee], () => directory, get, observed)
      )[0];
      expect(listEmployee.acceptanceEvidence).toBeUndefined();
    } finally {
      await fs.rm(directory, { recursive: true, force: true });
    }
  });
  it.each(['teamId', 'taskId', 'agentId', 'deviceId', 'managerAgentId', 'sessionId', 'runId'])(
    'denies mismatched %s before writes',
    async field => {
      await expect(
        recordAcceptanceEvidence(
          storage,
          manager(),
          { ...evidence(), [field]: 'other' },
          'run-1',
          'session-1'
        )
      ).rejects.toThrow();
      expect(storage.put).not.toHaveBeenCalled();
    }
  );
  it.each([
    (value: any) => {
      value.workspaceId = 'retired-workspace';
    },
    (value: any) => {
      value.scope.workspaceId = 'retired-workspace';
    },
    (value: any) => {
      value.items[0].unknown = true;
    },
    (value: any) => {
      value.scope.itemIds = ['a', 'a'];
    },
    (value: any) => {
      value.items[1].id = 'a';
    },
    (value: any) => {
      value.items.pop();
    },
    (value: any) => {
      value.items[0].status = 'succeeded';
    },
    (value: any) => {
      value.items[0].status = ['completed'];
    },
    (value: any) => {
      value.scope.itemIds = Array(1001).fill('a');
    },
    (value: any) => {
      value.scope.sessionId = 'other';
    },
    (value: any) => {
      value.items[0].updatedAt = '2027-01-01T00:00:00.000Z';
    },
    (value: any) => {
      value.scope.revision = 'guessed';
    },
  ])('rejects malformed, substituted or oversized evidence without side effects', async mutate => {
    const value = evidence();
    mutate(value);
    await expect(
      recordAcceptanceEvidence(storage, manager(), value, 'run-1', 'session-1')
    ).rejects.toThrow();
    expect(storage.put).not.toHaveBeenCalled();
  });
  it('allows exact retry, but denies scope changes, conflicting replay and stale original states', async () => {
    await recordAcceptanceEvidence(storage, manager(), evidence(), 'run-1', 'session-1');
    await recordAcceptanceEvidence(storage, manager(), evidence(), 'run-1', 'session-1');
    expect(storage.put).toHaveBeenCalledTimes(1);
    for (const value of [
      { ...evidence(), scope: { ...evidence().scope, itemIds: ['b', 'a'] } },
      { ...evidence(), observedAt: original },
      {
        ...evidence(),
        items: [{ ...evidence().items[0], status: 'pending' }, evidence().items[1]],
      },
      {
        ...evidence(),
        observedAt: '2026-10-03T03:00:00.000Z',
        items: [
          { ...evidence().items[0], updatedAt: '2026-10-02T00:00:00.000Z' },
          evidence().items[1],
        ],
      },
    ])
      await expect(
        recordAcceptanceEvidence(storage, manager(), value, 'run-1', 'session-1')
      ).rejects.toThrow();
    expect(storage.put).toHaveBeenCalledTimes(1);
    expect(records.get(receivedEvidenceKey('task-1'))).toEqual(evidence());
  });
  it('advances original states without changing denominator; cancelled items receive no credit', async () => {
    const value = evidence();
    value.items[0].status = 'pending';
    await recordAcceptanceEvidence(storage, manager(), value, 'run-1', 'session-1');
    const next = evidence();
    next.observedAt = '2026-10-03T03:00:00.000Z';
    next.items[0] = { ...next.items[0], status: 'cancelled', updatedAt: next.observedAt };
    await recordAcceptanceEvidence(storage, manager(), next, 'run-1', 'session-1');
    const result = (await attachCanonicalProgress(storage, [manager()], jest.fn(), jest.fn()))[0];
    expect(result.progress).toMatchObject({ percentageComplete: 50, completed: 1, total: 2 });
    expect(
      validateAcceptanceEvidence(evidence(), manager(), 'team-a', 'run-1', 'session-1')
    ).toEqual(evidence());
  });
  it('rejects current run mismatch and signed sync substitution before task mutation', async () => {
    const owner = manager();
    const tasks = {
      getTaskForLifecycle: jest.fn(async () => owner),
      recordDelegatedAcceptanceEvidence: jest.fn(async (task, value, run, session) =>
        recordAcceptanceEvidence(storage, task, value, run, session)
      ),
      linkDelegatedTaskExecution: jest.fn(),
      updateTask: jest.fn(),
      createTask: jest.fn(),
    } as unknown as TaskService;
    const reference = {
      delegation,
      latestResult: {
        success: true,
        action: 'get',
        task: {
          ...owner,
          acceptanceEvidence: evidence(),
          sequence: { tool: { config: { agentId: 'employee-agent' } } },
          delegatedExecution: { ...owner.delegatedExecution!, role: 'employee' },
        },
        runId: 'other-run',
        sessionId: 'session-1',
      },
    } as unknown as EmployeeTaskReference;
    await expect(
      syncCanonicalManagerTaskResult(tasks, reference, 'manager-agent')
    ).rejects.toThrow();
    expect(storage.put).not.toHaveBeenCalled();
    expect(tasks.linkDelegatedTaskExecution).not.toHaveBeenCalled();
    expect(tasks.updateTask).not.toHaveBeenCalled();
    expect(tasks.createTask).not.toHaveBeenCalled();
  });
  it('refreshes the current resumed run through sync and manager get/list, denying old-run replay', async () => {
    const owner = manager();
    await recordAcceptanceEvidence(storage, owner, evidence(), 'run-1', 'session-1');
    owner.delegatedExecution!.runId = 'run-2';
    const next = { ...evidence(), runId: 'run-2', observedAt: '2026-10-03T03:00:00.000Z' };
    const tasks = {
      getTaskForLifecycle: jest.fn(async () => owner),
      getTaskForExecution: jest.fn(async () => owner),
      linkDelegatedTaskExecution: jest.fn(async () => owner),
      updateTask: jest.fn(async () => owner),
      recordDelegatedAcceptanceEvidence: jest.fn(async (task, value, run, session) =>
        recordAcceptanceEvidence(storage, task, value, run, session)
      ),
    } as unknown as TaskService;
    const reference = {
      delegation,
      latestResult: {
        success: true, action: 'get', runId: 'run-2', sessionId: 'session-1',
        task: {
          ...owner, acceptanceEvidence: next,
          sequence: { tool: { config: { agentId: 'employee-agent' } } },
          delegatedExecution: { ...owner.delegatedExecution!, role: 'employee' },
        },
      },
    } as unknown as EmployeeTaskReference;
    await syncCanonicalManagerTaskResult(tasks, reference, 'manager-agent');
    const resolve = jest.fn(() => { throw new Error('No remote session read'); });
    const read = jest.fn();
    const detail = (await attachCanonicalProgress(storage, [owner], resolve, read))[0];
    const list = (await attachCanonicalProgress(storage, [owner], resolve, read)).map(compactTaskForList);
    for (const result of [detail, list[0]]) {
      expect(result.percentageComplete).toBe(100);
      expect(result.progress).toMatchObject({ completed: 2, total: 2, scopeRevision: original });
    }
    expect(resolve).not.toHaveBeenCalled();
    expect(read).not.toHaveBeenCalled();
    jest.clearAllMocks();
    reference.latestResult!.runId = 'run-1';
    (reference.latestResult!.task as Task).acceptanceEvidence = evidence() as any;
    await expect(syncCanonicalManagerTaskResult(tasks, reference, 'manager-agent')).rejects.toThrow();
    expect(storage.put).not.toHaveBeenCalled();
    expect(tasks.linkDelegatedTaskExecution).not.toHaveBeenCalled();
    expect(tasks.updateTask).not.toHaveBeenCalled();
    expect(records.get(receivedEvidenceKey(owner.id))).toEqual(next);
    const changedScope = { ...next, scope: { ...next.scope, itemIds: ['b', 'a'] } };
    await expect(recordAcceptanceEvidence(storage, owner, changedScope, 'run-2', 'session-1')).rejects.toThrow();
  });
  it('rejects conflicting concurrent receipts without replacing the frozen snapshot', async () => {
    const changed = evidence();
    changed.scope.itemIds.reverse();
    const outcomes = await Promise.allSettled([
      recordAcceptanceEvidence(storage, manager(), evidence(), 'run-1', 'session-1'),
      recordAcceptanceEvidence(storage, manager(), changed, 'run-1', 'session-1'),
    ]);
    expect(outcomes.map(value => value.status)).toEqual(['fulfilled', 'rejected']);
    expect(storage.put).toHaveBeenCalledTimes(1);
  });
  it('keeps historical missing scope unavailable and ignores persisted response fields', async () => {
    const result = (
      await attachCanonicalProgress(
        storage,
        [{ ...manager(), acceptanceEvidence: evidence() } as Task],
        jest.fn(),
        jest.fn()
      )
    )[0];
    expect(result.percentageComplete).toBeNull();
    expect(result.progress?.reason).toBe('original_acceptance_scope_unavailable');
    expect(result.acceptanceEvidence).toBeUndefined();
  });
  it('denies a changed canonical owner and future observation without writing', async () => {
    const foreignOwner = { ...manager(), sequence: { tool: { config: { agentId: 'other-agent' } } } } as Task;
    await expect(recordAcceptanceEvidence(storage, foreignOwner, evidence(), 'run-1', 'session-1')).rejects.toThrow();
    const future = { ...evidence(), observedAt: '2099-01-01T00:00:00.000Z' };
    await expect(recordAcceptanceEvidence(storage, manager(), future, 'run-1', 'session-1')).rejects.toThrow();
    expect(storage.put).not.toHaveBeenCalled();
  });
});
