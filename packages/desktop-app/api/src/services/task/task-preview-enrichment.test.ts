/// <reference types="jest" />

import type { Task } from '@aglit-ai/types';
import { enrichTasksWithRecentPreviews, sanitizeTaskPreviewText } from './task-preview-enrichment';

describe('sanitizeTaskPreviewText', () => {
  it('removes the internal background execution instruction from task previews', () => {
    expect(
      sanitizeTaskPreviewText(
        'BACKGROUND TASK EXECUTION: This is internal runtime context.\n\nDeploy the mobile app.'
      )
    ).toBe('Deploy the mobile app.');
  });

  it('removes every historical scheduler policy line from task previews', () => {
    expect(
      sanitizeTaskPreviewText(
        [
          'BACKGROUND TASK EXECUTION: internal runtime context',
          'PROOF RECOVERY: internal proof context',
          'CLARIFICATION POLICY: internal clarification context',
          '',
          'Deploy the mobile app.',
        ].join('\n')
      )
    ).toBe('Deploy the mobile app.');
  });

  it('preserves ordinary task text', () => {
    expect(sanitizeTaskPreviewText('Update the workspace')).toBe('Update the workspace');
  });
});

const createTask = (id: string, overrides: Record<string, unknown> = {}): Task =>
  ({
    id,
    name: id,
    status: 'active',
    trigger: [],
    sequence: {},
    createdAt: '2026-06-01T00:00:00.000Z',
    updatedAt: '2026-06-01T00:00:00.000Z',
    ...overrides,
  }) as unknown as Task;

describe('enrichTasksWithRecentPreviews', () => {
  it('copies the latest workspace-scoped recent chat preview onto matching tasks', async () => {
    const getRecentConversations = jest.fn(async () => ({
      conversations: [
        {
          id: 'session-old',
          agentId: 'agent-1',
          agentName: 'Agent',
          title: 'Old proof',
          startTime: new Date('2026-06-01T00:00:00.000Z'),
          lastActivity: new Date('2026-06-02T00:00:00.000Z'),
          messages: [],
          toolExecutions: [],
          sessionContext: {
            taskId: 'task-1',
            recentPreviewFramePath: '/session-assets/sessions/session-old/desktop/frame-old.png',
            recentPreviewFirstMessage: 'Build the thing',
            recentPreviewLatestMessage: 'Old proof',
            recentPreviewLatestKind: 'assistant_message',
          },
        },
        {
          id: 'session-new',
          agentId: 'agent-1',
          agentName: 'Agent',
          title: 'New proof',
          startTime: new Date('2026-06-01T00:00:00.000Z'),
          lastActivity: new Date('2026-06-03T00:00:00.000Z'),
          messages: [],
          toolExecutions: [],
          sessionContext: {
            taskId: 'task-1',
            recentPreviewFramePath: '/session-assets/sessions/session-new/desktop/frame-new.png',
            recentPreviewFirstMessage: 'Build the thing',
            recentPreviewLatestMessage: 'New proof',
            recentPreviewLatestKind: 'tool_result',
            recentPreviewLatestIsReasoning: false,
          },
        },
      ],
    }));

    const [task] = await enrichTasksWithRecentPreviews([createTask('task-1')], {
      chatHistoryService: { getRecentConversations },
      workspaceId: 'workspace-1',
      agentId: 'agent-1',
    });

    expect(getRecentConversations).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceId: 'workspace-1',
        agentId: 'agent-1',
        includeMessages: false,
        includeToolExecutions: false,
      })
    );
    expect((task as any).chatSessionId).toBe('session-new');
    expect((task as any).recentPreviewFramePath).toBe(
      '/session-assets/sessions/session-new/desktop/frame-new.png'
    );
    expect((task as any).recentPreviewLatestMessage).toBe('New proof');
    expect((task as any).recentPreviewLatestKind).toBe('tool_result');
  });

  it('matches by task chat session id when recent history has no task id', async () => {
    const getRecentConversations = jest.fn(async () => ({
      conversations: [
        {
          id: 'known-session',
          agentId: 'agent-1',
          agentName: 'Agent',
          title: 'Session proof',
          startTime: new Date('2026-06-01T00:00:00.000Z'),
          lastActivity: new Date('2026-06-03T00:00:00.000Z'),
          messages: [],
          toolExecutions: [],
          sessionContext: {
            recentPreviewFramePath: '/session-assets/sessions/known-session/browser/frame.png',
            recentPreviewLatestMessage: 'Session proof',
          },
        },
      ],
    }));

    const [task] = await enrichTasksWithRecentPreviews(
      [createTask('task-1', { chatSessionId: 'known-session' })],
      {
        chatHistoryService: { getRecentConversations },
        workspaceId: 'workspace-1',
      }
    );

    expect((task as any).recentPreviewFramePath).toBe(
      '/session-assets/sessions/known-session/browser/frame.png'
    );
  });

  it('does not query recent history for unscoped default task lists', async () => {
    const tasks = [createTask('task-1')];
    const getRecentConversations = jest.fn(async () => ({ conversations: [] }));

    const result = await enrichTasksWithRecentPreviews(tasks, {
      chatHistoryService: { getRecentConversations },
    });

    expect(result).toBe(tasks);
    expect(getRecentConversations).not.toHaveBeenCalled();
  });
});
