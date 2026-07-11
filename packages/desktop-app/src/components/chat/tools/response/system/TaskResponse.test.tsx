import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import type { ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server.node';

import { CreateOrUpdateTaskResponse, ExecuteToolsResponse } from './index';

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

describe('Task response previews', () => {
  beforeEach(() => {
    mockBuildExecuteToolsChildren.mockReset();
    mockBuildExecuteToolsChildren.mockReturnValue([]);
  });

  it('shows the human task ID as an anchor link to the task page', () => {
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
          },
        }}
      />
    );

    expect(markup).toContain('AGLE-8');
    expect(markup).toContain('href="/tasks/807a5191-ac2e-401f-b813-274cc98c298b"');
    expect(markup).not.toContain('>807a5191-ac2e-401f-b813-274cc98c298b</span>');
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
});
