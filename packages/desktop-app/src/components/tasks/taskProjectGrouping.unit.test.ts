import type { P1ChatConversationSummary } from '@aglit-ai/types';

import { groupTasksByProject } from './taskProjectGrouping';

const task = (id: string, parentTaskId?: string): P1ChatConversationSummary =>
  ({
    id,
    agentId: 'agent',
    agentName: 'Agent',
    status: 'completed',
    title: id,
    lastActivity: '2026-10-01T00:00:00Z',
    messageCount: 0,
    toolExecutionCount: 0,
    hasErrors: false,
    hasPendingApproval: false,
    sessionContext: { task: { parentTaskId } },
  }) as P1ChatConversationSummary;

describe('groupTasksByProject', () => {
  const projects = [{ id: 'project', name: 'Project', projectColor: '#abcdef' }];
  const summaries = [task('first', 'project'), task('second'), task('third', 'missing')];

  it('preserves the original filtered ordering in the ungrouped layout', () => {
    const groups = groupTasksByProject(summaries, projects, false);
    expect(groups).toHaveLength(1);
    expect(groups[0].summaries).toEqual(summaries);
    expect(summaries.map(summary => summary.id)).toEqual(['first', 'second', 'third']);
  });

  it('keeps unassigned tasks separate from unavailable project references', () => {
    const groups = groupTasksByProject(summaries, projects, true);
    expect(groups.map(group => [group.name, group.summaries.map(summary => summary.id)])).toEqual([
      ['Project', ['first']],
      ['No Project', ['second']],
      ['Project loading', ['third']],
    ]);
    expect(groups[0].color).toBe('#abcdef');
  });

  it('omits empty project sections without inventing tasks', () => {
    expect(groupTasksByProject([], projects, true)).toEqual([]);
    expect(groupTasksByProject([], [], true)).toEqual([]);
    expect(groupTasksByProject([], [], false)[0].summaries).toEqual([]);
  });

  const resolvedTask = (id: string, parentTaskId: string, projectReference: object) =>
    ({
      ...task(id, parentTaskId),
      sessionContext: { task: { parentTaskId, projectReference } },
    }) as P1ChatConversationSummary;

  it('consolidates denied, missing, and cyclic references into one nonempty group', () => {
    const unknown = ['denied', 'missing', 'cyclic'].map(id =>
      resolvedTask(id, id, { status: 'unavailable' })
    );
    expect(
      groupTasksByProject(unknown, projects, true).map(group => [
        group.name,
        group.summaries.length,
      ])
    ).toEqual([['Project unavailable', 3]]);
  });

  it('uses authorized project ancestry for ordinary parents and scoped cross-device references', () => {
    const child = resolvedTask('child', 'ordinary-task-alias', {
      status: 'project',
      parentKind: 'task',
      parentId: 'canonical-task',
      projectId: 'canonical-project',
      projectName: 'Authorized project',
      projectColor: '#123456',
    });
    const noProject = resolvedTask('no-project', 'another-task', {
      status: 'none',
      parentKind: 'task',
    });
    const groups = groupTasksByProject([child, noProject], [], true);
    expect(groups.map(group => [group.id, group.name, group.summaries[0].id])).toEqual([
      ['canonical-project', 'Authorized project', 'child'],
      ['unassigned', 'No Project', 'no-project'],
    ]);
    expect(groups[0].color).toBe('#123456');
  });

  it('does not label an unresolved ordinary parent as an unavailable Project', () => {
    const groups = groupTasksByProject(
      [task('one', 'alias'), task('two', 'other-alias')],
      [],
      true
    );
    expect(groups.map(group => [group.name, group.summaries.length])).toEqual([
      ['Project loading', 2],
    ]);
  });
});
