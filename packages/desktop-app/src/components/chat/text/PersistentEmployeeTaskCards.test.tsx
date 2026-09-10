import { render, screen, within } from '@testing-library/react';
import type { ToolExecutionRecord } from '@aglit-ai/types';
import { PersistentEmployeeTaskCards, selectPersistentEmployeeTasks } from './PersistentEmployeeTaskCards';

const receipt = (id: string, action: string, taskId: string, status: string, updatedAt: string, extra = {}) => ({
  id, toolName: 'p1_task', arguments: { action, employee_id: 'employee-miki', name: `Task ${taskId}` },
  result: { _meta: { employeeTask: { updatedAt, handoff: {
    employee_id: 'employee-miki', employee_name: 'Miki', task_id: taskId, task_name: `Task ${taskId}`,
    admission_status: status, estimated_duration_minutes: null,
    start_criteria: 'Waiting for capacity on the employee laptop', ...extra,
  } } } },
  isError: false, presentation: {}, timestamp: new Date(updatedAt), filePath: '',
}) as ToolExecutionRecord;

it('keeps every created task visible after unrelated tools and updates only its matching receipt', () => {
  const first = receipt('create-one', 'create', 'one', 'created', '2026-09-09T00:00:00Z');
  const second = receipt('create-two', 'create', 'two', 'created', '2026-09-09T00:01:00Z');
  const queued = receipt('run-one', 'run', 'one', 'queued', '2026-09-09T00:02:00Z');
  const { rerender, container } = render(<PersistentEmployeeTaskCards tools={[first, second]} sessionTools={[first, second]} />);
  expect(screen.getAllByText('Miki')).toHaveLength(2);
  const unrelated = { ...queued, id: 'browser', toolName: 'p1_browser', arguments: {}, result: {} };
  rerender(<PersistentEmployeeTaskCards tools={[first, second, unrelated]} sessionTools={[first, second, queued, unrelated]} />);
  expect(container.querySelectorAll('[data-employee-task-handoff]')).toHaveLength(2);
  expect(screen.getByText('Task one')).toBeVisible();
  expect(screen.getByText('Task two')).toBeVisible();
  expect(screen.queryByText('Queued')).not.toBeInTheDocument();
  expect(screen.queryByText('Running')).not.toBeInTheDocument();
  expect(screen.queryByText('Pending employee estimate')).not.toBeInTheDocument();
  expect(screen.queryByText('Waiting for capacity on the employee laptop')).not.toBeInTheDocument();
});

it('rejects stale and different-employee updates while retaining the same task card', () => {
  const created = receipt('create', 'create', 'one', 'created', '2026-09-09T00:00:00Z');
  const queued = receipt('queue', 'run', 'one', 'queued', '2026-09-09T00:02:00Z');
  const stale = receipt('stale', 'run', 'one', 'running', '2026-09-09T00:01:00Z');
  const other = receipt('other', 'run', 'one', 'running', '2026-09-09T00:03:00Z', { employee_id: 'employee-other' });
  const { container } = render(<PersistentEmployeeTaskCards tools={[created]} sessionTools={[queued, stale, other]} />);
  const card = within(container.querySelector('[data-employee-task-handoff]') as HTMLElement);
  expect(selectPersistentEmployeeTasks([created], [queued, stale, other])[0].meta?.employeeTask.handoff.admission_status).toBe('queued');
  expect(card.queryByText('Queued')).not.toBeInTheDocument();
  expect(card.queryByText('Running')).not.toBeInTheDocument();
});

it('keeps identity visible while timing remains available for natural manager speech', () => {
  const created = receipt('create', 'create', 'one', 'waiting', '2026-09-09T00:00:00Z', {
    start_criteria: 'After Repair typed chat configuration access finishes',
    estimated_duration_minutes: 45, estimate_source: 'employee',
  });
  render(<PersistentEmployeeTaskCards tools={[created]} sessionTools={[created]} />);
  expect(screen.queryByText('Start criteria')).not.toBeInTheDocument();
  expect(selectPersistentEmployeeTasks([created], [created])[0].meta?.employeeTask.handoff.estimated_duration_minutes).toBe(45);
  expect(screen.queryByText('45 min · employee estimate')).not.toBeInTheDocument();
  expect(screen.getByText('Miki')).toBeVisible();
});
