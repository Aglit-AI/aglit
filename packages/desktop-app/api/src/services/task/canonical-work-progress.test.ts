import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Task } from '@aglit-ai/types';
import type { FileStorageManager } from '../core/file-storage-manager';
import {
  attachCanonicalProgress,
  captureOriginalAcceptanceScope,
  projectAcceptanceTodos,
  projectAcceptedDeliverables,
  recordProjectProgress,
  unavailableProgress,
  type OriginalProgressScope,
} from './canonical-work-progress';

const asOf = '2026-10-03T02:00:00.000Z';
jest.mock('../tool/first-party-providers/system/tools/workspace-scope', () => ({
  getConfiguredTeamId: jest.fn(async () => 'workspace-a'),
}));
const original = '2026-10-03T01:00:00.000Z';
const task = (id = 'task-1', overrides: Partial<Task> = {}): Task =>
  ({
    id,
    name: id,
    status: 'active',
    trigger: [],
    sequence: {
      tool: {
        id: 'root',
        type: 'call-tool',
        config: { agentId: 'manager', toolId: 'p1_chat', arguments: {} },
      },
    },
    createdAt: '2026-10-02T00:00:00.000Z',
    updatedAt: original,
    ...overrides,
  }) as Task;
const scope = (owner: Task, ids = ['a', 'b']): OriginalProgressScope => ({
  taskId: owner.id,
  revision: 'original-v1',
  capturedAt: original,
  basis: owner.kind === 'project' ? 'accepted_canonical_deliverables' : 'original_acceptance_todos',
  itemIds: ids,
  sessionId: 'session-1',
  agentId: 'agent-1',
});
const completed = (id: string) => ({ id, type: 'todo', status: 'completed', updatedAt: original });
describe('canonical acceptance progress', () => {
  it('uses original acceptance identity with cancelled todos retained and no credit', () => {
    const owner = task();
    const progress = projectAcceptanceTodos(
      owner,
      scope(owner, ['a', 'b', 'c', 'd']),
      [
        completed('a'),
        completed('b'),
        { id: 'c', status: 'cancelled' },
        { id: 'd', status: 'pending' },
      ],
      asOf
    );
    expect(progress).toMatchObject({
      percentageComplete: 50,
      completed: 2,
      total: 4,
      basis: 'original_acceptance_todos',
      reason: null,
      asOf,
      sourceAsOf: original,
      scopeRevision: 'original-v1',
    });
    expect(progress.review.percentageComplete).toBeNull();
    expect(progress.deployment.percentageComplete).toBeNull();
  });
  it('keeps the denominator stable when later scope is added', () => {
    const owner = task();
    expect(
      projectAcceptanceTodos(
        owner,
        scope(owner),
        [completed('a'), { id: 'b', status: 'pending' }, completed('new')],
        asOf
      )
    ).toMatchObject({ percentageComplete: 50, completed: 1, total: 2 });
  });
  it('distinguishes known zero, unknown, and explicitly empty scopes', () => {
    const owner = task();
    expect(
      projectAcceptanceTodos(
        owner,
        scope(owner),
        [
          { id: 'a', status: 'pending' },
          { id: 'b', status: 'pending' },
        ],
        asOf
      ).percentageComplete
    ).toBe(0);
    expect(
      projectAcceptanceTodos(owner, scope(owner), [{ id: 'a' }, { id: 'b' }], asOf)
        .percentageComplete
    ).toBeNull();
    expect(unavailableProgress(owner, asOf, 'original_acceptance_scope_unavailable')).toMatchObject(
      {
        percentageComplete: null,
        completed: null,
        total: null,
      }
    );
    expect(projectAcceptanceTodos(owner, scope(owner, []), [], asOf)).toMatchObject({
      percentageComplete: null,
      completed: 0,
      total: 0,
      reason: 'empty_original_scope',
    });
  });
  it('does not infer completion from run labels or missing original todo records', () => {
    const owner = task('task-1', {
      status: 'completed',
      latestRunStatus: 'succeeded',
    } as Partial<Task>);
    expect(projectAcceptanceTodos(owner, scope(owner), [completed('a')], asOf)).toMatchObject({
      percentageComplete: null,
      completed: null,
      total: 2,
      reason: 'original_items_missing',
    });
  });
  it('rejects mismatched task scope, duplicate original records, and cancelled tasks', () => {
    const owner = task();
    expect(
      projectAcceptanceTodos(
        owner,
        { ...scope(owner), taskId: 'other-task' },
        [completed('a'), completed('b')],
        asOf
      ).percentageComplete
    ).toBeNull();
    expect(
      projectAcceptanceTodos(
        owner,
        scope(owner),
        [completed('a'), completed('a'), completed('b')],
        asOf
      ).reason
    ).toBe('ambiguous_original_items');
    expect(
      projectAcceptanceTodos(
        { ...owner, resolution: 'cancelled' },
        scope(owner),
        [completed('a'), completed('b')],
        asOf
      )
    ).toMatchObject({ percentageComplete: 0, completed: 0, total: 2 });
  });
});
describe('canonical project delivery', () => {
  const project = task('project', { kind: 'project' });
  const managerChild = task('a', {
    parentTaskId: project.id,
    delegatedExecution: { role: 'manager' } as Task['delegatedExecution'],
  });
  const accepted = {
    taskId: 'a',
    acceptedByAgentId: 'manager',
    acceptedAt: original,
    evidenceId: 'review-proof',
    decision: 'accepted' as const,
  };
  const pending = { ...accepted, taskId: 'b', decision: 'pending' as const };
  const childB = task('b', { parentTaskId: project.id });
  it('deduplicates employee mirrors and uses explicit manager acceptance, never average task percentages', () => {
    const progress = projectAcceptedDeliverables(
      project,
      scope(project),
      [
        managerChild,
        { ...managerChild, delegatedExecution: { role: 'employee' } as Task['delegatedExecution'] },
        task('b', { parentTaskId: project.id, status: 'completed', percentageComplete: 100 }),
      ],
      [accepted, pending],
      asOf
    );
    expect(progress).toMatchObject({
      percentageComplete: 50,
      completed: 1,
      total: 2,
      basis: 'accepted_canonical_deliverables',
    });
    expect(progress.deployment.percentageComplete).toBeNull();
  });
  it('gives no credit to cancelled, retired, foreign, or employee-only items without shrinking scope', () => {
    for (const child of [
      { ...managerChild, resolution: 'cancelled' as const },
      { ...managerChild, resolution: 'duplicate' as const },
      { ...managerChild, resolution: 'wont_do' as const },
    ]) {
      expect(
        projectAcceptedDeliverables(
          project,
          scope(project),
          [child, childB],
          [accepted, pending],
          asOf
        )
      ).toMatchObject({ percentageComplete: 0, completed: 0, total: 2 });
    }
  });
  it('ignores forged reviewer identity and does not equate review with deployment', () => {
    expect(
      projectAcceptedDeliverables(
        project,
        scope(project),
        [managerChild, childB],
        [{ ...accepted, acceptedByAgentId: 'employee' }, pending],
        asOf
      ).completed
    ).toBeNull();
    const progress = projectAcceptedDeliverables(
      project,
      scope(project, ['a']),
      [managerChild],
      [
        {
          ...accepted,
          deploymentState: 'deployed',
          deployedAt: asOf,
          deploymentRecordedAt: asOf,
          deploymentEvidenceId: 'deploy-proof',
        },
      ],
      asOf
    );
    expect(progress.review.percentageComplete).toBe(100);
    expect(progress.deployment.percentageComplete).toBe(100);
  });
  it('returns unavailable for missing or foreign canonical items and incomplete review evidence', () => {
    for (const child of [
      { ...managerChild, id: 'other-task' },
      { ...managerChild, parentTaskId: 'other' },
      { ...managerChild, delegatedExecution: { role: 'employee' } as Task['delegatedExecution'] },
    ])
      expect(
        projectAcceptedDeliverables(project, scope(project, ['a']), [child], [accepted], asOf)
          .percentageComplete
      ).toBeNull();
    expect(
      projectAcceptedDeliverables(project, scope(project, ['a']), [managerChild], [], asOf)
    ).toMatchObject({
      percentageComplete: null,
      total: 1,
      reason: 'canonical_delivery_evidence_unavailable',
    });
  });
});
describe('bounded canonical readback and persistence', () => {
  let directory: string;
  const records = new Map<string, unknown>();
  const storage = {
    get: jest.fn(async (_db: string, key: string) => records.get(key) ?? null),
    put: jest.fn(async (_db: string, key: string, value: unknown) => {
      records.set(key, value);
    }),
  } as unknown as FileStorageManager;
  beforeEach(async () => {
    directory = await fs.mkdtemp(path.join(os.tmpdir(), 'canonical-progress-'));
    records.clear();
    jest.clearAllMocks();
  });
  afterEach(async () => {
    await fs.rm(directory, { recursive: true, force: true });
  });
  it('captures once on mutation, then reads the frozen originals after later additions', async () => {
    const owner = task();
    await fs.writeFile(
      path.join(directory, 'todo-list.json'),
      JSON.stringify({
        items: [completed('a'), { id: 'b', status: 'cancelled' }, completed('later')],
        originalAcceptance: { itemIds: ['a', 'b'], capturedAt: original },
      })
    );
    await captureOriginalAcceptanceScope(storage, owner, 'session-1', 'agent-1', directory);
    await fs.writeFile(
      path.join(directory, 'todo-list.json'),
      JSON.stringify({
        items: [completed('a'), { id: 'b', status: 'cancelled' }, completed('later')],
        originalAcceptance: { itemIds: ['later'], capturedAt: asOf },
      })
    );
    await captureOriginalAcceptanceScope(storage, owner, 'retry-session', 'agent-1', directory);
    const read = await attachCanonicalProgress(storage, [owner], () => directory, jest.fn(), asOf);
    expect(read[0]).toMatchObject({
      percentageComplete: 50,
      progress: { completed: 1, total: 2, scopeRevision: original },
    });
    expect(storage.put).toHaveBeenCalledTimes(2);
    for (const value of records.values()) {
      if (value && typeof value === 'object')
        expect(value).toMatchObject({ taskId: owner.id, itemIds: ['a', 'b'] });
    }
  });
  it('reads legacy evidence through configured team keys without rewriting on GET', async () => {
    const owner = task();
    records.set(JSON.stringify(['workspace-a', owner.id]), {
      ...scope(owner, ['a']),
    });
    records.set(JSON.stringify(['other-team', owner.id]), {
      ...scope(owner, ['missing']),
    });
    await fs.writeFile(path.join(directory, 'todo-list.json'), JSON.stringify({ items: [completed('a')] }));
    const result = await attachCanonicalProgress(storage, [owner], () => directory, jest.fn(), asOf);
    expect(result[0].percentageComplete).toBe(100);
    expect(storage.put).not.toHaveBeenCalled();
    expect(storage.get).toHaveBeenCalledTimes(2);
  });
  it('does not backfill old mutable checklists or turn later tasks into owners of old evidence', async () => {
    const owner = task();
    await fs.writeFile(
      path.join(directory, 'todo-list.json'),
      JSON.stringify({ items: [completed('a')] })
    );
    await captureOriginalAcceptanceScope(storage, owner, 'session-1', 'agent-1', directory);
    expect(storage.put).not.toHaveBeenCalled();
    const read = await attachCanonicalProgress(storage, [owner], () => directory, jest.fn(), asOf);
    expect(read[0].percentageComplete).toBeNull();
    await fs.writeFile(
      path.join(directory, 'todo-list.json'),
      JSON.stringify({
        items: [completed('a')],
        originalAcceptance: { itemIds: ['a'], capturedAt: original },
      })
    );
    await captureOriginalAcceptanceScope(
      storage,
      task('new', { createdAt: asOf }),
      'session-1',
      'agent-1',
      directory
    );
    expect(storage.put).not.toHaveBeenCalled();
  });
  it('limits progress to returned tasks and rejects oversized pages', async () => {
    const getter = jest.fn();
    await attachCanonicalProgress(storage, [task()], () => directory, getter, asOf);
    expect(getter).not.toHaveBeenCalled();
    expect(storage.get).toHaveBeenCalledTimes(2);
    await expect(
      attachCanonicalProgress(
        storage,
        Array.from({ length: 101 }, (_, i) => task(String(i))),
        () => directory,
        getter,
        asOf
      )
    ).rejects.toThrow('limited to 100');
  });
  it('records original project scope, review, revocation and deployment independently', async () => {
    const project = task('project', { kind: 'project' });
    const child = task('a', { parentTaskId: project.id });
    const getter = jest.fn(async (id: string) => id === child.id ? child : null);
    const read = async () =>
      (await attachCanonicalProgress(storage, [project], () => directory, getter, asOf))[0]
        .progress!;
    await recordProjectProgress(
      storage,
      project,
      'manager',
      { operation: 'declare_scope', evidenceId: 'scope-proof', deliverableIds: ['a'] },
      getter,
      original
    );
    expect(await read()).toMatchObject({ percentageComplete: 0, completed: 0, total: 1 });
    await expect(
      recordProjectProgress(
        storage,
        project,
        'manager',
        { operation: 'declare_scope', evidenceId: 'scope-proof-2', deliverableIds: [] },
        getter,
        asOf
      )
    ).rejects.toThrow('immutable');
    await recordProjectProgress(
      storage,
      project,
      'manager',
      { operation: 'review', evidenceId: 'review-proof', deliverableId: 'a', decision: 'accepted' },
      getter,
      asOf
    );
    expect(await read()).toMatchObject({
      percentageComplete: 100,
      deployment: { percentageComplete: null },
    });
    await recordProjectProgress(
      storage,
      project,
      'manager',
      {
        operation: 'deployment',
        evidenceId: 'deployment-proof',
        deliverableId: 'a',
        deploymentState: 'deployed',
      },
      getter,
      asOf
    );
    expect((await read()).deployment.percentageComplete).toBe(100);
    await recordProjectProgress(
      storage,
      project,
      'manager',
      {
        operation: 'review',
        evidenceId: 'revocation-proof',
        deliverableId: 'a',
        decision: 'rejected',
      },
      getter,
      asOf
    );
    expect(await read()).toMatchObject({
      percentageComplete: 0,
      deployment: { percentageComplete: null },
    });
  });
  it('rejects owner, tenant, mirror and unknown-operation mutations before writes', async () => {
    const project = task('project', { kind: 'project' });
    const declare = {
      operation: 'declare_scope' as const,
      evidenceId: 'scope-proof',
      deliverableIds: ['a'],
    };
    await expect(
      recordProjectProgress(storage, project, 'employee', declare, jest.fn(), original)
    ).rejects.toThrow('authorization');
    for (const child of [
      task('a', { parentTaskId: 'other-project' }),
      task('a', {
        parentTaskId: project.id,
        delegatedExecution: { role: 'employee' } as Task['delegatedExecution'],
      }),
    ]) {
      await expect(
        recordProjectProgress(storage, project, 'manager', declare, async () => child, original)
      ).rejects.toThrow('not canonical');
    }
    expect(storage.put).not.toHaveBeenCalled();
  });
  it('serializes simultaneous claims so one session cannot supply two task baselines', async () => {
    await fs.writeFile(
      path.join(directory, 'todo-list.json'),
      JSON.stringify({
        items: [completed('a')],
        originalAcceptance: { itemIds: ['a'], capturedAt: original },
      })
    );
    await Promise.all([
      captureOriginalAcceptanceScope(storage, task('first'), 'session-1', 'agent-1', directory),
      captureOriginalAcceptanceScope(storage, task('second'), 'session-1', 'agent-1', directory),
    ]);
    const result = await attachCanonicalProgress(
      storage,
      [task('first'), task('second')],
      () => directory,
      jest.fn(),
      asOf
    );
    expect(result.map(item => item.percentageComplete)).toEqual([100, null]);
  });
});
