import { describe, expect, it } from '@jest/globals';

import {
  extractReasonFromRecord,
  extractReasonString,
  formatToolReasonText,
  resolveParallelToolReasonSummariesFromArgs,
  resolveParallelToolReasonSummaries,
  resolvePendingApprovalRequest,
  resolvePendingToolReason,
  resolveToolReason,
} from './toolReason';

describe('toolReason utilities', () => {
  it('extracts reason strings from varied inputs', () => {
    // Strings, arrays, and objects should normalize to a single reason text.
    expect(extractReasonString('  hello  ')).toBe('hello');
    expect(extractReasonString('Parent reason | Child detail')).toBe('Parent reason');
    expect(extractReasonString(['first', 'second'])).toBe('first second');
    expect(extractReasonString({ text: '  note  ' })).toBe('note');
    expect(extractReasonString('')).toBeNull();
  });

  it('walks common reason keys in records', () => {
    // Known keys should produce a reason string.
    expect(extractReasonFromRecord({ x_aglit_ai_tool_reason: 'because' })).toBe('because');
    expect(extractReasonFromRecord({ x_aglit_ai_tool_reason: 'UI: demo' })).toBe('UI: demo');
  });

  it('prefers backend presentation metadata and preserves the audited argument fallback', () => {
    const execution = {
      arguments: { x_aglit_ai_tool_reason: 'from args' },
      metadata: { toolReason: 'from backend metadata' },
      result: { _meta: { toolReason: 'from backend result' } },
    } as any;
    expect(resolveToolReason(execution)).toBe('from backend result');
    expect(
      resolveToolReason({
        arguments: { x_aglit_ai_tool_reason: 'audited tool reason' },
      } as any)
    ).toBe('audited tool reason');
    expect(resolveToolReason({ arguments: { description: 'raw model detail' } } as any)).toBeNull();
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

  it('sanitizes approval requests that use tool IDs', () => {
    const pending = {
      approvalRequest: 'I need to p1_browser to do this. May I proceed?',
      tool: { displayName: 'Browser' },
    } as any;
    expect(resolvePendingApprovalRequest(pending)).toBe(
      'I need to use the browser to do this. May I proceed?'
    );
  });

  it('keeps human approval requests intact', () => {
    const pending = {
      approvalRequest: 'I need to open Chrome to do this. May I proceed?',
    } as any;
    expect(resolvePendingApprovalRequest(pending)).toBe(
      'I need to open Chrome to do this. May I proceed?'
    );
  });

  it('collects child tool reasons for execute_tools approvals', () => {
    const pending = {
      tool: {
        name: 'p1_system',
        arguments: {
          action: 'execute_tools',
          tools: [
            {
              toolName: 'p1_browser',
              x_aglit_ai_tool_reason: 'open the source page',
              x_aglit_ai_approval_request: 'Can I open the source page?',
            },
            {
              toolName: 'p1_terminal',
              parameters: {
                x_aglit_ai_tool_reason: 'run rg over the workspace',
              },
            },
          ],
        },
      },
    } as any;

    expect(resolveParallelToolReasonSummaries(pending)).toEqual([
      {
        toolName: 'p1_browser',
        reason: 'open the source page',
        approvalRequest: 'Can I open the source page?',
      },
      {
        toolName: 'p1_terminal',
        reason: 'run rg over the workspace',
        approvalRequest: null,
      },
    ]);
  });

  it('collects child tool reasons directly from execute_tools args', () => {
    expect(
      resolveParallelToolReasonSummariesFromArgs({
        action: 'execute_tools',
        tools: [
          {
            toolName: 'p1_browser',
            x_aglit_ai_tool_reason: 'open the source page',
          },
          {
            toolName: 'p1_terminal',
            parameters: {
              x_aglit_ai_tool_reason: 'inspect approval dialog code',
            },
          },
        ],
      })
    ).toEqual([
      {
        toolName: 'p1_browser',
        reason: 'open the source page',
        approvalRequest: null,
      },
      {
        toolName: 'p1_terminal',
        reason: 'inspect approval dialog code',
        approvalRequest: null,
      },
    ]);
  });
});
