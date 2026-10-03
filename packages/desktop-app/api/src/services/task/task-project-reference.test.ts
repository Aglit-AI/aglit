import type { Task } from '@aglit-ai/types';
import { createTaskProjectResolver } from './task-project-reference';

const task = (id: string, fields: Partial<Task> = {}): Task =>
  ({
    id,
    name: id,
    workspaceId: 'workspace',
    status: 'paused',
    trigger: [],
    sequence: { tool: { id: 'chat', type: 'call-tool', config: {} } },
    createdAt: '2026-09-01T00:00:00Z',
    updatedAt: '2026-09-01T00:00:00Z',
    ...fields,
  }) as Task;

describe('authorized Project ancestry', () => {
  it('carries the authorized parent Project icon into header metadata', () => {
    const project=task('project',{kind:'project',icon:'rocket'});
    const child=task('child',{parentTaskId:'project'});
    const resolve=createTaskProjectResolver([project,child]);
    expect(resolve.resolve(child)).toMatchObject({status:'project',projectId:'project',projectIcon:'rocket'});
  });

  it('resolves normal task/session ancestry to a Project without rewriting original history', () => {
    const project = task('project', {
      kind: 'project',
      name: 'Development Infrastructure',
      projectColor: '#475569',
    });
    const parent = task('parent', {
      chatSessionId: 'parent-chat',
      parentTaskId: project.id,
      resolution: 'cancelled',
      status: 'completed',
    });
    const child = task('child', { parentTaskId: 'parent-chat' });
    const before = JSON.stringify([child, parent, project]);
    const resolver = createTaskProjectResolver([child, parent, project]);
    expect(resolver.project(child)).toMatchObject({
      parentTaskId: 'parent-chat',
      status: 'paused',
      projectReference: {
        status: 'project',
        parentKind: 'task',
        parentId: 'parent',
        projectId: 'project',
        projectName: 'Development Infrastructure',
        projectColor: '#475569',
      },
    });
    expect(JSON.stringify([child, parent, project])).toBe(before);
  });

  it('distinguishes an ordinary legacy parent without a Project from a missing parent', () => {
    const parent = task('parent');
    const child = task('child', { parentTaskId: parent.id });
    const missing = task('missing', { parentTaskId: 'deleted-or-denied' });
    const resolver = createTaskProjectResolver([parent, child, missing]);
    expect(resolver.resolve(child)).toEqual({
      status: 'none',
      parentId: 'parent',
      parentKind: 'task',
    });
    expect(resolver.resolve(missing)).toEqual({ status: 'unavailable' });
    expect(resolver.resolve(parent)).toEqual({ status: 'none' });
  });

  it('uses authorized project aliases and canonical identities before ambiguous aliases', () => {
    const project = task('project', {
      kind: 'project',
      ticketId: 'AGLI-42',
      chatSessionId: 'project-chat',
    });
    const child = task('child', { parentTaskId: 'AGLI-42' });
    const impostor = task('other', { chatSessionId: 'project' });
    const resolver = createTaskProjectResolver([project, child, impostor]);
    expect(resolver.resolve(child)).toMatchObject({
      status: 'project',
      parentKind: 'project',
      projectId: project.id,
    });
    expect(resolver.resolve(task('direct', { parentTaskId: 'project' }))).toMatchObject({
      status: 'project',
      projectId: project.id,
    });
  });

  it('never resolves another workspace or trusts a stored Project hint', () => {
    const foreign = task('foreign', {
      workspaceId: 'denied-workspace',
      kind: 'project',
      name: 'Secret',
    });
    const child = task('child', {
      parentTaskId: foreign.id,
      projectReference: {
        status: 'project',
        projectId: foreign.id,
        projectName: 'Forged',
      },
    });
    expect(createTaskProjectResolver([foreign, child]).project(child).projectReference).toEqual({
      status: 'unavailable',
    });
  });

  it('does not mistake a cross-device identifier for authorization', () => {
    const child = task('child', { parentTaskId: 'manager-project' });
    // The caller has no authorized manager catalogue: preserve unresolved state.
    expect(createTaskProjectResolver([child]).resolve(child)).toEqual({ status: 'unavailable' });
    const authorizedManagerProject = task('manager-project', { kind: 'project' });
    expect(
      createTaskProjectResolver([child, authorizedManagerProject]).resolve(child)
    ).toMatchObject({
      status: 'project',
      projectId: 'manager-project',
    });
  });

  it('rejects ambiguous aliases, cycles and broken ancestor chains', () => {
    const one = task('one', { chatSessionId: 'shared-chat' });
    const two = task('two', { chatSessionId: 'shared-chat' });
    const cyclic = task('cyclic', { parentTaskId: 'cyclic' });
    const broken = task('broken', { parentTaskId: 'missing' });
    const resolver = createTaskProjectResolver([one, two, cyclic, broken]);
    expect(resolver.resolve(task('child', { parentTaskId: 'shared-chat' }))).toEqual({
      status: 'unavailable',
    });
    expect(resolver.resolve(cyclic)).toEqual({ status: 'unavailable' });
    expect(resolver.resolve(task('nested', { parentTaskId: 'broken' }))).toEqual({
      status: 'unavailable',
      parentId: 'broken',
      parentKind: 'task',
    });
  });

  it('bounds malformed deep history', () => {
    const chain = Array.from({ length: 66 }, (_, index) =>
      task(String(index), { parentTaskId: String(index + 1) })
    );
    const project = task('66', { kind: 'project' });
    expect(createTaskProjectResolver([...chain, project]).resolve(chain[0]).status).toBe(
      'unavailable'
    );
  });
});
