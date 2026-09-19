import type { ReactElement } from 'react';
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';

import { describe, expect, it, jest } from '@jest/globals';

import {
  CreateOrUpdateTaskRequest,
  ExecuteToolsRequest,
  InitializeTaskRequest,
  ViewTaskRequest,
} from './index';

jest.mock('@/i18n', () => ({
  useTypedTranslation: () => ({
    t: (key: string) => (key === 'toolRequest.labels.count' ? 'Count' : key),
  }),
}));

jest.mock('../../../../../utils/debugFlags', () => ({
  ENABLE_TOOL_APPROVAL_DEBUG_LOGS: false,
}));

jest.mock('@/components/shared/SecureMedia', () => ({
  resolveSessionAssetSrc: (candidates: Array<string | undefined>) =>
    candidates.find((candidate): candidate is string => typeof candidate === 'string') ?? null,
}));

const renderRequest = async (element: ReactElement) => {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);

  flushSync(() => {
    root.render(element);
  });

  return {
    host,
    cleanup: async () => {
      flushSync(() => {
        root.unmount();
      });
      host.remove();
    },
  };
};

describe('ExecuteToolsRequest', () => {
  it('shows only approval-required calls when wrapper approval is pending', async () => {
    const { host, cleanup } = await renderRequest(
      <ExecuteToolsRequest
        args={{
          calls: [
            { name: 'p1_file', requiresApproval: true, arguments: { action: 'view' } },
            { name: 'p1_system', requiresApproval: false, arguments: { action: 'wait' } },
          ],
        }}
        _meta={{ approvalStatus: 'pending' }}
      />
    );

    expect(host.textContent).toContain('Count1');
    expect(host.textContent).toContain('p1_file');
    expect(host.textContent).not.toContain('p1_system');

    await cleanup();
  });

  it('falls back to showing all calls when requiresApproval flags are absent', async () => {
    const { host, cleanup } = await renderRequest(
      <ExecuteToolsRequest
        args={{
          calls: [{ name: 'p1_file' }, { name: 'p1_system' }],
        }}
        _meta={{ approvalStatus: 'pending' }}
      />
    );

    expect(host.textContent).toContain('Count2');
    expect(host.textContent).toContain('p1_file');
    expect(host.textContent).toContain('p1_system');

    await cleanup();
  });
});

describe('InitializeTaskRequest', () => {
  it('renders the requested title without exposing the tool reason', async () => {
    const { host, cleanup } = await renderRequest(
      <InitializeTaskRequest
        args={{
          action: 'set_chat_title',
          title: 'Mobile notification repairs',
          x_aglit_ai_tool_reason: 'Keep this repair scoped',
        }}
      />
    );

    expect(host.textContent).toContain('Initialize Task');
    expect(host.textContent).toContain('Task Title:');
    expect(host.textContent).toContain('Mobile notification repairs');
    expect(host.textContent).not.toContain('Keep this repair scoped');

    await cleanup();
  });
});

describe('CreateOrUpdateTaskRequest', () => {
  it('labels continuation as a task search and shows its submitted terms', async () => {
    const { host, cleanup } = await renderRequest(
      <CreateOrUpdateTaskRequest
        args={{
          action: 'continue',
          objective: 'Fix task completion cards',
          categories: ['chat timeline', 'tasks'],
          task_id: 'TASK-123',
        }}
      />
    );

    expect(host.textContent).toContain('Search Existing Tasks');
    expect(host.textContent).toContain('Search terms');
    expect(host.textContent).toContain('Fix task completion cards');
    expect(host.textContent).toContain('chat timeline');
    expect(host.textContent).toContain('tasks');
    expect(host.textContent).toContain('Exact task filterTASK-123');
    expect(host.textContent).not.toContain('Check Existing Tasks');

    await cleanup();
  });
});

describe('ViewTaskRequest', () => {
  it('describes the read and shows the canonical task target compactly', async () => {
    const { host, cleanup } = await renderRequest(
      <ViewTaskRequest args={{ action: 'get', task_id: 'AGLE-42' }} />
    );

    expect(host.textContent).toContain('Get task details');
    expect(host.textContent).toContain('Task:');
    expect(host.textContent).toContain('AGLE-42');
    expect(host.textContent).not.toContain('Action');

    await cleanup();
  });
});
