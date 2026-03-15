import type { ToolExecutionRecord } from '@aglit-ai/types';

import { isToolExecutionHiddenFromPill } from './ToolExecutionPill';

describe('isToolExecutionHiddenFromPill', () => {
  it('hides p1_memory search executions', () => {
    const tool = {
      toolName: 'p1_memory',
      toolId: 'p1_memory',
      arguments: { action: 'search', query: 'release notes' },
    } as unknown as ToolExecutionRecord;

    expect(isToolExecutionHiddenFromPill(tool)).toBe(true);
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

  it('does not hide regular visible tool executions', () => {
    const tool = {
      toolName: 'p1_browser',
      toolId: 'p1_browser',
      arguments: { action: 'navigate', url: 'https://example.com' },
    } as unknown as ToolExecutionRecord;

    expect(isToolExecutionHiddenFromPill(tool)).toBe(false);
  });
});
