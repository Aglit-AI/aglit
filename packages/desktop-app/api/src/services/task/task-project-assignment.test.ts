import type { Task } from '@aglit-ai/types';

import { planTaskProjectAssignment } from './task-project-assignment';

const now = '2026-10-01T10:00:00.000Z';
const project = { id: 'mobile-project', kind: 'project', workspaceId: 'team-a' } as Task;
const task = (id: string, fields: Partial<Task> = {}): Task =>
  ({
    id,
    name: id,
    description: 'Historical objective',
    status: 'completed',
    ticketId: 'TASK-631',
    ticketNumber: 631,
    resolutionNote: null,
    requestedByEmail: 'historical@example.com',
    allowedNotificationRecipientEmails: [],
    chatSessionId: 'native-session',
    trigger: [{ type: 'email' }],
    sequence: {
      tool: {
        config: { agentId: 'root-agent', toolId: 'p1_chat', arguments: { message: 'original' } },
      },
    },
    delegatedExecution: {
      role: 'employee',
      employeeAgentId: 'root-agent',
      managerAgentId: 'manager',
    },
    createdAt: '2026-07-01T00:00:00.000Z',
    updatedAt: '2026-07-02T00:00:00.000Z',
    ...fields,
  }) as unknown as Task;

it('adopts a legacy root and its legacy descendants without flattening or normalizing history', () => {
  const root = task('root');
  const child = task('child', { parentTaskId: root.id, status: 'paused' });
  const grandchild = task('grandchild', { parentTaskId: child.id, workspaceId: 'team-a' });
  const unrelated = task('unrelated');
  const updates = planTaskProjectAssignment(
    [root, child, grandchild, unrelated],
    root,
    project,
    'team-a',
    now
  );
  expect(updates).toEqual([
    { ...root, workspaceId: 'team-a', parentTaskId: project.id, updatedAt: now },
    { ...child, workspaceId: 'team-a', updatedAt: now },
  ]);
  expect(updates[1].parentTaskId).toBe(root.id);
  expect(root.workspaceId).toBeUndefined();
  expect(updates[0].sequence).toBe(root.sequence);
  expect(updates[0].delegatedExecution).toBe(root.delegatedExecution);
});

it('repairs a missing-scope child through an already assigned scoped root', () => {
  const root = task('root', { workspaceId: 'team-a', parentTaskId: project.id });
  const child = task('child', { parentTaskId: root.id });
  expect(planTaskProjectAssignment([root, child], root, project, 'team-a', now)).toEqual([
    { ...child, workspaceId: 'team-a', updatedAt: now },
  ]);
});

it.each([
  [task('root', { workspaceId: 'team-b' }), []],
  [task('root'), [task('child', { parentTaskId: 'root', workspaceId: 'team-b' })]],
  [task('root', { source: 'workspace:team-b' }), []],
])('rejects foreign tree scope before producing metadata writes', (root, descendants) => {
  expect(() =>
    planTaskProjectAssignment([root, ...descendants], root, project, 'team-a', now)
  ).toThrow('same workspace');
});

it.each(['', 'team-b'])('rejects a project outside authenticated scope: %s', scope => {
  const root = task('root');
  expect(() => planTaskProjectAssignment([root], root, project, scope, now)).toThrow(
    'authorized workspace'
  );
});

it('preserves existing external and ordinary task parent relationships', () => {
  const root = task('root', { parentTaskId: 'external-manager-task' });
  expect(() => planTaskProjectAssignment([root], root, project, 'team-a', now)).toThrow(
    'Preserve the existing task parent'
  );
  const parent = task('parent');
  const child = task('child', { parentTaskId: parent.id });
  expect(() => planTaskProjectAssignment([parent, child], child, project, 'team-a', now)).toThrow(
    'assign its root'
  );
});

it.each(['root', 'child'])(
  'rejects managed pointer references anywhere in the tree: %s',
  managedId => {
    const root = task('root');
    const child = task('child', { parentTaskId: root.id });
    const managed = { managedSource: { workspaceId: 'team-a' } };
    const records = [root, child].map(t => (t.id === managedId ? { ...t, ...managed } : t));
    expect(() => planTaskProjectAssignment(records, records[0], project, 'team-a', now)).toThrow(
      'Managed pointer'
    );
  }
);

it('does not move an unscoped legacy task out of a foreign workspace project', () => {
  const foreignProject = { ...project, id: 'foreign', workspaceId: 'team-b' };
  const root = task('root', { parentTaskId: foreignProject.id });
  expect(() =>
    planTaskProjectAssignment([root, foreignProject], root, project, 'team-a', now)
  ).toThrow('same workspace');
});
