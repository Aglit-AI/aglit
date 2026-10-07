import type { Task } from '@aglit-ai/types';

import { planTaskProjectAssignment } from './task-project-assignment';

const now = '2026-10-01T10:00:00.000Z';
const project = { id: 'mobile-project', kind: 'project' } as Task;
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
  const grandchild = task('grandchild', { parentTaskId: child.id });
  const unrelated = task('unrelated');
  const updates = planTaskProjectAssignment(
    [root, child, grandchild, unrelated],
    root,
    project,
    'team-a',
    now
  );
  expect(updates).toEqual([
    { ...root, parentTaskId: project.id, updatedAt: now },
  ]);
  expect(child.parentTaskId).toBe(root.id);
  expect(root.workspaceId).toBeUndefined();
  expect(updates[0].sequence).toBe(root.sequence);
  expect(updates[0].delegatedExecution).toBe(root.delegatedExecution);
});

it('preserves an already assigned root and its descendants without metadata writes', () => {
  const root = task('root', { parentTaskId: project.id });
  const child = task('child', { parentTaskId: root.id });
  expect(planTaskProjectAssignment([root, child], root, project, 'team-a', now)).toEqual([]);
});

it('ignores and removes legacy selectors in an already authorized local tree', () => {
  const root = task('root', {  });
  const child = task('child', { parentTaskId: root.id,  });
  const updates = planTaskProjectAssignment([root, child], root, project, 'team-a', now);
  expect(updates).toHaveLength(2);
  expect(updates[0]).toMatchObject({ id: root.id, parentTaskId: project.id });
  expect(updates[1]).toMatchObject({ id: child.id, parentTaskId: root.id });
  updates.forEach(update => expect(update).not.toHaveProperty('workspaceId'));
});

it.each([''])('requires configured team authorization: %s', scope => {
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
    const managed = { managedSource: {  } };
    const records = [root, child].map(t => (t.id === managedId ? { ...t, ...managed } : t));
    expect(() => planTaskProjectAssignment(records, records[0], project, 'team-a', now)).toThrow(
      'Managed pointer'
    );
  }
);

it('moves an authorized root between local projects while preserving its history', () => {
  const previousProject = { ...project, id: 'previous' };
  const root = task('root', { parentTaskId: previousProject.id });
  expect(planTaskProjectAssignment([root, previousProject], root, project, 'team-a', now))
    .toEqual([{ ...root, parentTaskId: project.id, updatedAt: now }]);
});
