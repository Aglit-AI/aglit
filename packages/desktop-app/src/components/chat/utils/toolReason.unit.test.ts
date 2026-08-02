import { describe, expect, it } from '@jest/globals';

import { resolveToolReason } from './toolReason';

describe('resolveToolReason title preview behavior', () => {
  it('keeps the backend reason for a set-chat-title execution', () => {
    const execution = {
      toolName: 'p1_system',
      arguments: { action: 'set_chat_title', title: 'Mobile notification repairs' },
      metadata: { toolReason: 'Keep this repair scoped' },
      presentation: {
        displayName: 'System',
        actionLabel: 'Initialize Task',
        appIcon: 'system-icon',
      },
    } as any;

    expect(resolveToolReason(execution)).toBe('Keep this repair scoped');
    expect(execution.arguments.title).toBe('Mobile notification repairs');
    expect(execution.presentation).toEqual({
      displayName: 'System',
      actionLabel: 'Initialize Task',
      appIcon: 'system-icon',
    });
  });

  it('continues to expose backend reasons for other tool executions', () => {
    expect(
      resolveToolReason({
        toolName: 'p1_system',
        arguments: { action: 'computer_metrics' },
        metadata: { toolReason: 'Check device load' },
      } as any)
    ).toBe('Check device load');
  });
});
