import type { ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server.node';

import { beforeEach, describe, expect, it, jest } from '@jest/globals';

import { CreateOrUpdateTaskRequest, ListTasksRequest } from '../../request/system';
import {
  CreateOrUpdateTaskResponse,
  ExecuteToolsResponse,
  InspectTaskRunsResponse,
  ListTasksResponse,
  ViewTaskResponse,
} from './index';

jest.mock('./CustomToolResponse', () => ({ CustomToolResponse: () => null }));
jest.mock('@xterm/xterm', () => ({ Terminal: jest.fn() }));
// SSR exercises the real task link without loading browser navigation/runtime state.
jest.mock('@/components/employeeChatLinkNavigation', () => ({
  navigateEmployeeChatLink: jest.fn(),
}));

const mockBuildExecuteToolsChildren = jest.fn<() => unknown[]>(() => []);

jest.mock('../../../shared/executeToolsModel', () => ({
  buildExecuteToolsChildren: () => mockBuildExecuteToolsChildren(),
}));

jest.mock('@/components/shared/SecureMedia', () => ({
  resolveSessionAssetSrc: (paths: Array<string | null | undefined>) => paths.find(Boolean) ?? null,
}));

jest.mock('@/i18n', () => ({
  useTypedTranslation: () => ({
    t: (key: string, values?: Record<string, unknown>) => {
      if (key === 'toolResponse.taskCreated') return 'Task created';
      if (key === 'toolResponse.taskUpdated') return 'Task updated';
      if (key === 'toolResponse.taskFailed') return 'Task failed';
      if (key === 'toolResponse.labels.operation') return 'Operation';
      if (key === 'toolResponse.labels.taskId') return 'Task ID';
      if (key === 'toolResponse.labels.clonedFrom') return 'Cloned from';
      if (key === 'toolResponse.labels.nextRun') return 'Next run';
      return typeof values?.name === 'string' ? `${key}: ${values.name}` : key;
    },
  }),
}));

const renderResponse = (element: ReactElement) => renderToStaticMarkup(element);

it.each(['create', 'update'])('preserves full %s request text in the compact preview', action => {
  const description = `${'Task details. '.repeat(100)}Final requested detail.`;
  const markup = renderResponse(
    <CreateOrUpdateTaskRequest
      args={{
        action,
        taskId: action === 'update' ? 'existing-task' : undefined,
        name: 'Task title',
        description,
        status: 'active',
      }}
    />
  );
  expect(markup).toContain(description);
  expect(markup).toContain('Task title');
  expect(markup).toContain('active');
});

it('preserves list search and category filters in the compact request', () => {
  const markup = renderResponse(
    <ListTasksRequest
      args={{
        action: 'list',
        search: 'Requested task search',
        categories: ['Preview'],
        status: 'active',
      }}
    />
  );
  expect(markup).toContain('Requested task search');
  expect(markup).toContain('Preview');
  expect(markup).toContain('active');
});

describe('Task response previews', () => {
  beforeEach(() => {
    mockBuildExecuteToolsChildren.mockReset();
    mockBuildExecuteToolsChildren.mockReturnValue([]);
  });

  it('links the human task ID to the explicit existing task chat', () => {
    const markup = renderResponse(
      <CreateOrUpdateTaskResponse
        args={{ action: 'create', name: 'Fix task preview' }}
        result={{
          success: true,
          action: 'create',
          operation: 'created',
          taskId: '807a5191-ac2e-401f-b813-274cc98c298b',
          task: {
            id: '807a5191-ac2e-401f-b813-274cc98c298b',
            name: 'Fix task preview',
            status: 'active',
            ticketId: 'AGLE-8',
            chatTarget: { deviceId: 'device', sessionId: 'session', workspaceId: 'workspace' },
          },
        }}
      />
    );

    expect(markup).toContain('AGLE-8');
    expect(markup).toContain('href="/employees/device/chats/session?workspaceId=workspace"');
    expect(markup).not.toContain('>807a5191-ac2e-401f-b813-274cc98c298b</span>');
  });

  it('keeps the complete continuation and task description in one keyboard-accessible body', () => {
    const description = `${'Update details. '.repeat(100)}Final task detail.`;
    const container = document.createElement('div');
    container.innerHTML = renderResponse(
      <CreateOrUpdateTaskResponse
        args={{ action: 'continue', message: 'Follow-up instructions.' }}
        result={{
          success: true,
          action: 'continue',
          decision: 'continued',
          rationale: 'Continue the existing work.',
          task: { name: 'Existing work', description, status: 'active' },
        }}
      />
    );

    const body = container.querySelector('[role="region"]');
    expect(body?.getAttribute('aria-label')).toBe('Continued Existing Task');
    expect(body?.getAttribute('tabindex')).toBe('0');
    expect(body?.textContent).toContain('Follow-up instructions.');
    expect(body?.textContent).toContain('Continue the existing work.');
    expect(body?.textContent).toContain(description);
    expect(body?.textContent).not.toContain('Continued Existing Task');
  });

  it('renders execute-tools children as preview cards', () => {
    mockBuildExecuteToolsChildren.mockReturnValue([
      {
        id: 'child-1',
        toolName: 'p1_file',
        displayName: 'File',
        arguments: { action: 'view' },
        result: { content: [{ type: 'text', text: 'Viewed AGENTS.md' }] },
        isError: false,
      },
      {
        id: 'child-2',
        toolName: 'p1_browser',
        displayName: 'Browser',
        arguments: { action: 'view' },
        result: { content: [{ type: 'text', text: 'Captured workspace screenshot' }] },
        isError: false,
      },
    ]);

    const markup = renderResponse(
      <ExecuteToolsResponse
        args={{ action: 'execute_tools', calls: [] }}
        result={{ successCount: 2, failureCount: 0, results: [] }}
      />
    );

    expect(markup).toContain('Viewed AGENTS.md');
    expect(markup).toContain('Captured workspace screenshot');
    expect(markup).toContain('File');
    expect(markup).toContain('Browser');
  });

  it('renders task preview text when only title and subtitle are available', () => {
    const markup = renderResponse(
      <CreateOrUpdateTaskResponse
        args={{ action: 'create', name: 'Create RL Environment PRD' }}
        result={{
          success: true,
          action: 'create',
          operation: 'created',
          taskId: '807a5191-ac2e-401f-b813-274cc98c298b',
          task: {
            id: '807a5191-ac2e-401f-b813-274cc98c298b',
            name: 'Create RL Environment PRD',
            status: 'active',
            sequence: {
              tool: {
                config: {
                  metadata: {
                    uiPreview: {
                      title: 'PRD Draft Ready',
                      subtitle: 'Open the draft and review the outlined milestones.',
                    },
                  },
                },
              },
            },
          },
        }}
      />
    );

    expect(markup).toContain('PRD Draft Ready');
    expect(markup).toContain('Open the draft and review the outlined milestones.');
  });

  it('renders task run status, timing, and summary instead of a UUID-only task card', () => {
    const markup = renderResponse(
      <InspectTaskRunsResponse
        args={{ action: 'get_run', taskId: 'task-uuid', runId: 'run-uuid' }}
        result={{
          success: true,
          action: 'get_run',
          taskId: 'task-uuid',
          agentId: 'aglit-agle-agent',
          task: {
            name: 'Validate the task timeline',
            description: 'Confirm the latest task activity is visible and accurate.',
            status: 'active',
          },
          run: {
            id: 'run-uuid',
            taskId: 'task-uuid',
            status: 'succeeded',
            startedAt: '2026-08-30T20:00:00.000Z',
            finishedAt: '2026-08-30T20:01:00.000Z',
            summary: 'Validated the task timeline.',
          },
        }}
        isError={false}
      />
    );

    expect(markup).toContain('Validate the task timeline');
    expect(markup).toContain('Confirm the latest task activity is visible and accurate.');
    expect(markup).toContain('succeeded');
    expect(markup).toContain('Validated the task timeline.');
    expect(markup).toContain('2026-08-30T20:00:00.000Z');
    expect(markup).not.toContain('task-uuid');
    expect(markup).not.toContain('run-uuid');
    expect(markup).not.toContain('aglit-agle-agent');
  });

  it('renders get_run activity instead of an empty response', () => {
    const markup = renderResponse(
      <InspectTaskRunsResponse
        args={{ action: 'get_run', taskId: 'task-uuid', runId: 'run-uuid' }}
        result={{
          success: true,
          action: 'get_run',
          task: {
            name: 'Polish task previews',
            description: 'Make progress understandable without internal identifiers.',
            status: 'active',
          },
          activity: {
            status: 'available',
            observed_at: '2026-09-21T11:56:01.687Z',
            messages: [
              {
                role: 'assistant',
                text: 'The compact task preview is ready for review.',
                timestamp: '2026-09-21T11:55:00.000Z',
              },
            ],
          },
        }}
        isError={false}
      />
    );

    expect(markup).toContain('Polish task previews');
    expect(markup).toContain('Make progress understandable without internal identifiers.');
    expect(markup).toContain('The compact task preview is ready for review.');
    expect(markup).toContain('2026-09-21T11:56:01.687Z');
    expect(markup).not.toContain('No runs recorded for this task.');
    expect(markup).not.toContain('task-uuid');
    expect(markup).not.toContain('run-uuid');
  });

  it('explains a continuation check that found no unfinished match', () => {
    const markup = renderResponse(
      <CreateOrUpdateTaskResponse
        args={{ action: 'continue', objective: 'Fix the timeline' }}
        result={{
          success: true,
          action: 'continue',
          decision: 'create_new',
          rationale: 'No sufficiently similar unfinished task was found.',
          candidates: [],
        }}
      />
    );

    expect(markup).toContain('No Existing Task Matched');
    expect(markup).toContain('No sufficiently similar unfinished task was found.');
  });
});

it('shows the public task ID in task details without showing the linked session ID', () => {
  const markup = renderResponse(
    <ViewTaskResponse
      args={{ action: 'get' }}
      result={{
        success: true,
        task: {
          id: 'internal-task',
          ticketId: 'AGLE-42',
          name: 'Fix preview',
          chatSessionId: 'internal-session',
        },
      }}
    />
  );
  expect(markup).toContain('Task details');
  expect(markup).toContain('>AGLE-42</span>');
  expect(markup).not.toContain('internal-session');
});

it('renders a completed MCP task list from structured content with existing-chat links', () => {
  const markup = renderResponse(
    <ListTasksResponse
      args={{ action: 'list' }}
      result={{
        structuredContent: {
          success: true,
          tasks: Array.from({ length: 4 }, (_, index) => ({
            id: `task-${index}`,
            name: `Returned task ${index}`,
            ticketId: `AGLI-${index}`,
            chatTarget: { deviceId: 'device', sessionId: `session-${index}` },
          })),
        },
      }}
    />
  );
  expect(markup).toContain('Returned task 3');
  expect(markup).toContain('href="/employees/device/chats/session-3"');
  expect(markup).not.toContain('Loading tasks');
  expect(markup).not.toContain('href="/tasks/');
});

it('does not invent a public ticket ID or display an internal UUID when metadata is absent', () => {
  const markup = renderResponse(
    <ViewTaskResponse
      args={{ action: 'get' }}
      result={{
        success: true,
        task: {
          id: 'internal-task',
          ticketNumber: 42,
          name: 'Fix preview',
        },
      }}
    />
  );
  expect(markup).not.toContain('internal-task');
  expect(markup).not.toContain('AGLE-42');
});
