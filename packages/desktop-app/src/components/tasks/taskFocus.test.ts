import type { P1ChatConversationSummary } from '@aglit-ai/types';

import { getTaskSummaryFocusCandidates, isTaskSummaryFocused } from './taskFocus';

type TaskSummaryOverrides = Partial<Omit<P1ChatConversationSummary, 'sessionContext'>> & {
  sessionContext?: Record<string, unknown>;
};

const makeSummary = (overrides: TaskSummaryOverrides = {}): P1ChatConversationSummary =>
  ({
    id: 'c4583f56-e94e-4ff0-9a8c-9879fb02270f',
    agentId: 'aglit-mike-agent',
    agentName: 'Mike',
    title: 'Clarify Iris and Brian generalist roles',
    lastActivity: '2026-09-11T01:18:18.943Z',
    messageCount: 2,
    toolExecutionCount: 0,
    hasErrors: false,
    hasPendingApproval: false,
    preview: '',
    status: 'paused',
    sessionContext: {
      taskId: 'c4583f56-e94e-4ff0-9a8c-9879fb02270f',
      ticketId: 'AGLI-2209',
      ticketNumber: 2209,
      chatSessionId: '3203b12f-6cf6-4965-bb81-793f202d2d67',
      task: {
        id: 'c4583f56-e94e-4ff0-9a8c-9879fb02270f',
        ticketId: 'AGLI-2209',
        ticketNumber: 2209,
      },
    },
    ...overrides,
  }) as P1ChatConversationSummary;

describe('task ticket focus identity', () => {
  it('matches a /tasks/AGLI-2209 URL to the persisted ticket, not another chat', () => {
    const summary = makeSummary();
    expect(isTaskSummaryFocused(summary, 'AGLI-2209')).toBe(true);
    expect(isTaskSummaryFocused(summary, 'c4583f56-e94e-4ff0-9a8c-9879fb02270f')).toBe(true);
    expect(isTaskSummaryFocused(summary, 'AGLI-26')).toBe(false);
    expect(getTaskSummaryFocusCandidates(summary).has('AGLI-2209')).toBe(true);
  });

  it('does not treat a foreign session ticket as the focused task', () => {
    const foreign = makeSummary({
      id: 'agli-26-session',
      title: 'Assistant',
      sessionContext: {
        taskId: 'agli-26-task',
        ticketId: 'AGLI-26',
        ticketNumber: 26,
        chatSessionId: 'agli-26-session',
        task: { id: 'agli-26-task', ticketId: 'AGLI-26' },
      },
    });
    expect(isTaskSummaryFocused(foreign, 'AGLI-2209')).toBe(false);
    expect(isTaskSummaryFocused(foreign, 'AGLI-26')).toBe(true);
  });
});
