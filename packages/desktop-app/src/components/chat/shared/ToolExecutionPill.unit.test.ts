import type { ToolExecutionRecord } from '@aglit-ai/types';

jest.mock('./ToolPillDisplay', () => ({
  ToolPillDisplay: () => null,
}));

jest.mock('./toolPillStoreSelectors', () => ({
  useToolPillStoreModel: () => ({
    isPendingApproval: false,
    isExecuteToolsGroup: false,
    primaryTool: null,
  }),
}));

import {
  isToolExecutionHiddenFromPill,
  isToolExecutionPendingOrExecuting,
} from './ToolExecutionPill';
import { formatWaitPillLabel } from '../text/WaitPreviewBadge';

describe('ToolExecutionPill wait presentation', () => {
  it('keeps the audited tool reason alongside the countdown', () => {
    const tool = {
      toolName: 'p1_system',
      toolId: 'p1_system',
      arguments: { action: 'wait', seconds: 60 },
      startedAt: Date.now(),
      status: 'running',
      result: { _meta: { toolReason: 'Waiting for deployment' } },
    } as unknown as ToolExecutionRecord;

    expect(formatWaitPillLabel(tool, tool.startedAt as number)).toBe(
      'Waiting for deployment · Wait (60s)'
    );
  });
});

describe('isToolExecutionHiddenFromPill', () => {
  it('hides the composer delivery pill even without persisted hidden metadata', () => {
    expect(
      isToolExecutionHiddenFromPill({
        toolId: 'p1_chat',
        arguments: { action: 'queue_message', __userInitiated: true },
      } as unknown as ToolExecutionRecord)
    ).toBe(true);
  });
  it('hides p1_memory search executions', () => {
    const tool = {
      toolName: 'p1_memory',
      toolId: 'p1_memory',
      arguments: { action: 'search', query: 'release notes' },
    } as unknown as ToolExecutionRecord;

    expect(isToolExecutionHiddenFromPill(tool)).toBe(true);
  });

  it('shows p1_chat send_message executions', () => {
    const tool = {
      toolName: 'p1_chat',
      toolId: 'p1_chat',
      arguments: { action: 'send_message', agentId: 'research-agent', message: 'Research this' },
    } as unknown as ToolExecutionRecord;

    expect(isToolExecutionHiddenFromPill(tool)).toBe(false);
  });

  it('shows p1_chat send_message executions when action is only in metadata', () => {
    const tool = {
      toolName: 'p1_chat',
      toolId: 'p1_chat',
      arguments: {},
      metadata: { action: 'send_message' },
    } as unknown as ToolExecutionRecord;

    expect(isToolExecutionHiddenFromPill(tool)).toBe(false);
  });

  it('hides p1_system view_tool_result executions', () => {
    const tool = {
      toolName: 'p1_system',
      toolId: 'p1_system',
      arguments: { action: 'view_tool_result', toolExecutionId: 'abc' },
    } as unknown as ToolExecutionRecord;

    expect(isToolExecutionHiddenFromPill(tool)).toBe(true);
  });

  it('hides p1_system view_action_input_schema executions', () => {
    const tool = {
      toolName: 'p1_system',
      toolId: 'p1_system',
      arguments: { action: 'view_action_input_schema', tool_name: 'p1_file' },
    } as unknown as ToolExecutionRecord;

    expect(isToolExecutionHiddenFromPill(tool)).toBe(true);
  });

  it('hides normalized p1_system_view_action_input_schema tool id executions', () => {
    const tool = {
      toolName: 'p1_system_view_action_input_schema',
      toolId: 'p1_system_view_action_input_schema',
      arguments: {},
    } as unknown as ToolExecutionRecord;

    expect(isToolExecutionHiddenFromPill(tool)).toBe(true);
  });

  it('hides p1_system respond_to_user executions', () => {
    const tool = {
      toolName: 'p1_system',
      toolId: 'p1_system',
      arguments: { action: 'respond_to_user', message: 'Done.' },
    } as unknown as ToolExecutionRecord;

    expect(isToolExecutionHiddenFromPill(tool)).toBe(true);
  });

  it('hides normalized p1_system_respond_to_user tool id executions', () => {
    const tool = {
      toolName: 'p1_system_respond_to_user',
      toolId: 'p1_system_respond_to_user',
      arguments: {},
    } as unknown as ToolExecutionRecord;

    expect(isToolExecutionHiddenFromPill(tool)).toBe(true);
  });

  it('hides p1_system speak executions', () => {
    const tool = {
      toolName: 'p1_system',
      toolId: 'p1_system',
      arguments: { action: 'speak', text: 'Done.' },
    } as unknown as ToolExecutionRecord;

    expect(isToolExecutionHiddenFromPill(tool)).toBe(true);
  });

  it('hides terminal executions because their dedicated terminal card owns presentation', () => {
    const tool = {
      toolName: 'p1_terminal',
      toolId: 'p1_terminal',
      arguments: { action: 'type', text: 'pnpm test' },
    } as unknown as ToolExecutionRecord;

    expect(isToolExecutionHiddenFromPill(tool)).toBe(true);
  });

  it('hides normalized p1_system_speak tool id executions', () => {
    const tool = {
      toolName: 'p1_system_speak',
      toolId: 'p1_system_speak',
      arguments: {},
    } as unknown as ToolExecutionRecord;

    expect(isToolExecutionHiddenFromPill(tool)).toBe(true);
  });

  it('hides p1_avatar speak executions', () => {
    const tool = {
      toolName: 'p1_avatar',
      toolId: 'p1_avatar',
      arguments: { action: 'speak', text: 'Hello there' },
    } as unknown as ToolExecutionRecord;

    expect(isToolExecutionHiddenFromPill(tool)).toBe(true);
  });

  it('does not hide regular visible tool executions', () => {
    const tool = {
      toolName: 'p1_browser',
      toolId: 'p1_browser',
      arguments: { action: 'navigate', url: 'https://example.com' },
    } as unknown as ToolExecutionRecord;

    expect(isToolExecutionHiddenFromPill(tool)).toBe(false);
  });

  it('treats MCP pending metadata as an executing pill state', () => {
    const tool = {
      toolName: 'p1_browser',
      toolId: 'p1_browser',
      arguments: { action: 'view' },
      metadata: { isExecuting: true },
    } as unknown as ToolExecutionRecord;

    expect(isToolExecutionPendingOrExecuting(tool)).toBe(true);
  });

  it('treats metadata status executing as an executing pill state', () => {
    const tool = {
      toolName: 'p1_desktop',
      toolId: 'p1_desktop',
      arguments: { action: 'view' },
      metadata: { status: 'executing' },
    } as unknown as ToolExecutionRecord;

    expect(isToolExecutionPendingOrExecuting(tool)).toBe(true);
  });

  it('does not treat completed metadata as an executing pill state', () => {
    const tool = {
      toolName: 'p1_desktop',
      toolId: 'p1_desktop',
      arguments: { action: 'view' },
      metadata: { isExecuting: false, status: 'completed' },
      toolExecutionContext: { status: 'completed' },
    } as unknown as ToolExecutionRecord;

    expect(isToolExecutionPendingOrExecuting(tool)).toBe(false);
  });

  it('lets canonical completion override stale executing metadata', () => {
    const tool = {
      id: 'desktop-view-completed-stale',
      toolName: 'p1_desktop',
      toolId: 'p1_desktop',
      arguments: { action: 'view' },
      metadata: { isExecuting: true, status: 'executing' },
      toolExecutionContext: { status: 'completed' },
    } as unknown as ToolExecutionRecord;

    expect(isToolExecutionPendingOrExecuting(tool)).toBe(false);
  });

  it('lets a persisted completed status override stale executing metadata', () => {
    const tool = {
      id: 'browser-view-completed-stale',
      toolName: 'p1_browser',
      toolId: 'p1_browser',
      arguments: { action: 'view' },
      status: 'completed',
      metadata: { isExecuting: true },
    } as unknown as ToolExecutionRecord;

    expect(isToolExecutionPendingOrExecuting(tool)).toBe(false);
  });
});
