import type { Task } from '@aglit-ai/types';
import { projectSettingsTasks } from './projectSettingsTasks';
import { getTaskStatusBucket } from './taskStatus';

const task = (id: string, status: Task['status'], extra: Partial<Task> = {}): Task =>
  ({
    id,
    name: id,
    status,
    kind: 'task',
    parentTaskId: 'project',
    createdAt: '2026-10-04T00:00:00Z',
    updatedAt: '2026-10-04T00:00:00Z',
    ...extra,
  }) as Task;

describe('project settings board', () => {
  it('includes direct and resolved descendant tasks, excluding other projects and unavailable references', () => {
    const tasks = [
      task('direct', 'draft'),
      task('descendant', 'active', {
        parentTaskId: 'direct',
        projectReference: { status: 'project', projectId: 'project', projectName: 'Project' },
      } as Partial<Task>),
      task('other', 'active', { parentTaskId: 'other-project' }),
      task('unavailable', 'active', {
        projectReference: { status: 'unavailable' },
      } as Partial<Task>),
      task('project', 'active', { kind: 'project' }),
    ];
    expect(projectSettingsTasks(tasks, 'project', 'owner').map(item => item.id)).toEqual([
      'direct',
      'descendant',
    ]);
  });
  it('uses the board lifecycle rules for each status and preserves canonical task identity', () => {
    const summaries = projectSettingsTasks(
      [
        task('backlog', 'draft'),
        task('working', 'active', { latestRunStatus: 'running' }),
        task('blocked', 'paused'),
        task('done', 'completed'),
      ],
      'project',
      'owner'
    );
    expect(summaries.map(getTaskStatusBucket)).toEqual(['draft', 'active', 'paused', 'completed']);
    expect(summaries[0].sessionContext).toMatchObject({
      taskId: 'backlog',
      task: { id: 'backlog' },
    });
  });
});
