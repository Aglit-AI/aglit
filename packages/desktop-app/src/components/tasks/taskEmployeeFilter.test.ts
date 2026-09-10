import type { components } from '@aglit-ai/types/generated/desktop-api-types';
import { matchesTaskEmployee } from './taskEmployeeFilter';

type Task = components['schemas']['Task'];
const task = (id: string, employeeId?: string, role = 'manager'): Task =>
  ({
    id,
    name: id,
    status: 'active',
    trigger: [],
    sequence: {},
    createdAt: '2026-09-09T00:00:00Z',
    updatedAt: '2026-09-09T00:00:00Z',
    agentId: 'shared-agent',
    ...(employeeId ? { delegatedExecution: { role, employeeId, taskId: id } } : {}),
  }) as unknown as Task;

describe('canonical employee task filtering', () => {
  const managerTask = task('manager-task');
  const mikeTask = task('mike-task', 'mike');
  const brianTask = task('brian-task', 'brian');
  const workerReplica = task('mike-task', 'mike', 'employee');

  it('shows the complete canonical collection for the manager', () => {
    expect(
      [managerTask, mikeTask, brianTask].filter(row => matchesTaskEmployee(row, null))
    ).toEqual([managerTask, mikeTask, brianTask]);
  });
  it('isolates employees even when they share an agent profile', () => {
    expect(
      [managerTask, mikeTask, brianTask, workerReplica].filter(row =>
        matchesTaskEmployee(row, 'mike')
      )
    ).toEqual([mikeTask]);
  });
  it('does not infer assignment from task ID, agent ID, names, or missing metadata', () => {
    expect(matchesTaskEmployee(task('mike'), 'mike')).toBe(false);
    expect(matchesTaskEmployee(undefined, 'mike')).toBe(false);
    expect(matchesTaskEmployee(mikeTask, 'unknown')).toBe(false);
  });
});
