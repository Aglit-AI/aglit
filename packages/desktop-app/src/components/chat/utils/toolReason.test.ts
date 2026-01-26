import { describe, expect, it } from '@jest/globals';

import {
  extractReasonFromRecord,
  extractReasonString,
  formatToolReasonText,
  resolvePendingToolReason,
  resolveToolReason,
} from './toolReason';

describe('toolReason utilities', () => {
  it('extracts reason strings from varied inputs', () => {
    // Strings, arrays, and objects should normalize to a single reason text.
    expect(extractReasonString('  hello  ')).toBe('hello');
    expect(extractReasonString(['first', 'second'])).toBe('first second');
    expect(extractReasonString({ text: '  note  ' })).toBe('note');
    expect(extractReasonString('')).toBeNull();
  });

  it('walks common reason keys in records', () => {
    // Known keys should produce a reason string.
    expect(extractReasonFromRecord({ x_aglit_ai_tool_reason: 'because' })).toBe('because');
    expect(extractReasonFromRecord({ x_aglit_ai_tool_reason: 'UI: demo' })).toBe('UI: demo');
  });

  it('resolves tool reason across execution sources', () => {
    // Execution data should surface the first available reason.
    const execution = {
      arguments: { x_aglit_ai_tool_reason: 'from args' },
      metadata: { x_aglit_ai_tool_reason: 'from metadata' },
      result: { _meta: { x_aglit_ai_tool_reason: 'from result' } },
    } as any;
    expect(resolveToolReason(execution)).toBe('from args');
  });

  it('formats reason text for display', () => {
    // Display formatting should capitalize the first letter.
    expect(formatToolReasonText('needs approval')).toBe('Needs approval');
    expect(formatToolReasonText('')).toBeNull();
  });

  it('falls back to pending approval messages', () => {
    // Pending approval reasons should use args before message text.
    const pending = {
      tool: { arguments: { description: 'from args' } },
      message: 'fallback message',
    } as any;
    expect(resolvePendingToolReason(pending)).toBe('from args');
  });
});
