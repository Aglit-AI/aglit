import type { Task } from '@aglit-ai/types';
import { buildTaskLifecycleEvent } from './task-lifecycle-presentation';

const task = { id: 'target', ticketId: 'AGLI-2', status: 'active', workspaceId: 'workspace',
  chatSessionId: 'target-chat', updatedAt: '2026-10-07T00:00:00Z',
  sequence: { tool: { config: { agentId: 'owner' } } } } as Task;
const origin = { kind: 'task' as const, title: 'Creator', ticketId: 'AGLI-1',
  taskId: 'source', agentId: 'source-agent', deviceId: 'source-device',
  sessionId: 'source-chat', workspaceId: 'workspace' };

describe('task lifecycle presentation', () => {
  it('links the verified source and suppresses cross-workspace navigation', () => {
    expect(buildTaskLifecycleEvent(task, undefined, { kind: 'agent', label: 'Agle', origin }))
      .toMatchObject({ action: 'created', actorLabel: 'AGLI-1', navigation: { sessionId: 'source-chat' } });
    expect(buildTaskLifecycleEvent(task, undefined, { kind: 'agent', label: 'Agle',
      origin: { ...origin, workspaceId: 'other' } })).not.toHaveProperty('navigation');
  });
  it('records only real pause and completion transitions', () => {
    expect(buildTaskLifecycleEvent({ ...task, status: 'paused' }, 'active', { kind: 'user', label: 'Allen' }))
      .toMatchObject({ action: 'paused', actorLabel: 'User' });
    expect(buildTaskLifecycleEvent({ ...task, status: 'completed' }, 'active')).toMatchObject({ action: 'completed' });
    expect(buildTaskLifecycleEvent({ ...task, status: 'paused' }, 'paused')).toBeUndefined();
    expect(buildTaskLifecycleEvent(task, 'paused')).toBeUndefined();
  });
  it('does not attribute an unknown actor to the requester', () => {
    expect(buildTaskLifecycleEvent({ ...task, requestedByEmail: 'requester@example.com' }, undefined))
      .toMatchObject({ actorLabel: 'System' });
  });
});