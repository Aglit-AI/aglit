import { render, screen } from '@testing-library/react';
import { TaskAssignmentPreview } from './TaskAssignmentPreview';
import { addTaskAssignmentEntries } from '../../../text/taskAssignmentTimeline';

const meta = { employeeTask: { handoff: { manager_name: 'Mike', employee_name: 'Agle', task_id: 'internal-task', task_name: 'Check metrics' }, manager: { ticketId: 'AGLI-21' }, employee: { chatPath: '/devices/agle/workspaces/workspace/chats/chat' } } };
it('shows an assignment activity with the public ticket and real employee chat link', () => {
  const { container } = render(<TaskAssignmentPreview args={{}} result={{}} _meta={meta} response />);
  expect(screen.getByText('Mike assigned Agle')).toBeVisible();
  expect(screen.getByText(/AGLI-21: Check metrics/)).toBeVisible();
  expect(screen.getByRole('link')).toHaveAttribute('href', '/devices/agle/workspaces/workspace/chats/chat');
  expect(container.textContent).not.toContain('internal-task');
});
it('does not claim assignment success on failure', () => {
  render(<TaskAssignmentPreview args={{}} result={{}} _meta={meta} response isError />);
  expect(screen.getByText("Mike couldn't assign Agle")).toBeVisible();
  expect(screen.queryByRole('link')).toBeNull();
});
it('inserts one assignment before the later speak even when the task creation is retried', () => {
  const tool = { id: 'create', toolName: 'p1_task', arguments: { action: 'create', employee_id: 'agle' }, timestamp: new Date('2026-09-09T12:00:00Z'), result: { _meta: meta } } as any;
  const speak = { type: 'message', timestamp: new Date('2026-09-09T12:01:00Z'), data: { role: 'assistant', content: 'It should start after the other two tasks.' } } as any;
  const entries = addTaskAssignmentEntries([speak], [{ ...tool, id: 'rejected-input', result: undefined, isError: true }, tool, tool, { ...tool, id: 'retry' }]);
  expect(entries.map(entry => entry.type)).toEqual(['task-assignment', 'message']);
  expect(entries[1]).toBe(speak);
});
