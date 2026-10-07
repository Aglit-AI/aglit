import '@testing-library/jest-dom';
import { fireEvent, render, screen } from '@testing-library/react';

import { addTaskAssignmentEntries } from '../../../text/taskAssignmentTimeline';
import { TaskAssignmentPreview, isTaskAssignment } from './TaskAssignmentPreview';

jest.mock('../../../../employeeChatLinkNavigation', () => ({
  navigateEmployeeChatLink: jest.fn(),
}));
jest.mock('../../../utils/toolPreview', () => ({
  resolveToolPreviewMetadata: (tool: any) => tool.metadata ?? tool.result?._meta ?? {},
}));

jest.mock('../../../../../utils/remoteScopedNavigation', () => ({
  navigateToRemoteScopedChatSession: jest.fn(),
}));

const meta = {
  navigation: {
    kind: 'chat',
    path: '/devices/device/workspaces/workspace/chats/chat',
    sessionId: 'chat',
    agentId: 'agle-agent',
    deviceId: 'device',
    workspaceId: 'workspace',
  },
  employeeTask: {
    handoff: {
      manager_name: 'Mike',
      employee_name: 'Agle',
      task_id: 'internal-task',
      task_name: 'Check metrics',
    },
    manager: { ticketId: 'AGLI-21' },
    employee: {
      chatPath: '/devices/device/workspaces/workspace/chats/chat',
      sessionId: 'chat',
      agentId: 'agle-agent',
      deviceId: 'device',
      workspaceId: 'workspace',
    },
  },
};
it('shows an assignment activity with the public ticket and real employee chat link', () => {
  const { container } = render(
    <TaskAssignmentPreview args={{}} result={{}} _meta={meta} response />
  );
  expect(screen.getByText('Mike assigned Agle')).toBeVisible();
  expect(screen.getByText(/AGLI-21: Check metrics/)).toBeVisible();
  expect(screen.getByRole('link')).toHaveAttribute(
    'href',
    '/employees/device/chats/chat?workspaceId=workspace'
  );
  expect(container.textContent).not.toContain('internal-task');
});
it('does not claim assignment success on failure', () => {
  render(<TaskAssignmentPreview args={{}} result={{}} _meta={meta} response isError />);
  expect(screen.getByText("Mike couldn't assign Agle")).toBeVisible();
  expect(screen.queryByRole('link')).toBeNull();
});
it('keeps task identity when an update has no descriptive arguments', () => {
  const { container } = render(
    <TaskAssignmentPreview args={{ action: 'update' }} result={{}} _meta={meta} response />
  );
  expect(screen.getByText('Mike updated AGLI-21: Check metrics')).toBeVisible();
  fireEvent.click(screen.getByRole('link', { name: /Mike updated AGLI-21/ }));
  expect(require('../../../../../utils/remoteScopedNavigation').navigateToRemoteScopedChatSession)
    .toHaveBeenCalledWith('chat', {
      agentId: 'agle-agent',
      deviceId: 'device',
      workspaceId: 'workspace',
      mode: 'text',
    });
  expect(container.textContent).not.toContain('details unavailable');
});
it('shows the task identity and new state for status-only updates', () => {
  render(
    <TaskAssignmentPreview
      args={{ action: 'update', status: 'paused' }}
      result={{}}
      _meta={meta}
      response
    />
  );
  expect(screen.getByText('Mike updated AGLI-21: Check metrics: paused')).toBeVisible();
});
it('opens a canonical employee chat path from an update card', () => {
  render(
    <TaskAssignmentPreview
      args={{ action: 'update' }}
      result={{}}
      _meta={{
        ...meta,
        navigation: {
          ...meta.navigation,
          path: '/employees/device/chats/chat',
        },
      }}
      response
    />
  );
  expect(screen.getByRole('link', { name: /Mike updated/ })).toHaveAttribute(
    'href',
    '/employees/device/chats/chat'
  );
});
it('inserts one assignment before the later speak even when the task creation is retried', () => {
  const tool = {
    id: 'create',
    toolName: 'p1_task',
    arguments: { action: 'create', employee_id: 'agle' },
    timestamp: new Date('2026-09-09T12:00:00Z'),
    result: { _meta: meta },
  } as any;
  const speak = {
    type: 'message',
    timestamp: new Date('2026-09-09T12:01:00Z'),
    data: { role: 'assistant', content: 'It should start after the other two tasks.' },
  } as any;
  const entries = addTaskAssignmentEntries(
    [speak],
    [
      { ...tool, id: 'rejected-input', result: undefined, isError: true },
      tool,
      tool,
      { ...tool, id: 'retry' },
    ]
  );
  expect(entries.map(entry => entry.type)).toEqual(['task-assignment', 'message']);
  expect(entries[1]).toBe(speak);
});
it('shows the successful recovery run when initial assignment failed', () => {
  const base = { toolName: 'p1_task', timestamp: new Date('2026-09-09T12:00:00Z') };
  const failed = {
    ...base,
    id: 'create',
    arguments: { action: 'create', employee_id: 'agle' },
    isError: true,
  } as any;
  const run = {
    ...base,
    id: 'run',
    arguments: { action: 'run', employee_id: 'agle' },
    result: { _meta: meta },
  } as any;
  expect(addTaskAssignmentEntries([], [failed, run]).map(entry => entry.data)).toEqual([run]);
  expect(isTaskAssignment({ ...run, isError: true })).toBe(false);
  expect(isTaskAssignment({ ...run, result: undefined })).toBe(false);
  expect(isTaskAssignment({ ...run, arguments: { action: 'get', employee_id: 'agle' } })).toBe(
    false
  );
});
it('upgrades a creation receipt to admission with its employee chat without duplicating assignment', () => {
  const base = { toolName: 'p1_task', timestamp: new Date('2026-09-09T12:00:00Z') };
  const create = {
    ...base,
    id: 'create',
    arguments: { action: 'create', employee_id: 'agle' },
    result: { _meta: { employeeTask: { ...meta.employeeTask, employee: {} } } },
  } as any;
  const run = {
    ...base,
    id: 'run',
    arguments: { action: 'run', employee_id: 'agle' },
    result: { _meta: meta },
  } as any;
  expect(
    addTaskAssignmentEntries([], [create, run, { ...run, id: 'retry' }]).map(entry => entry.data)
  ).toEqual([run]);
});
