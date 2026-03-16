import { describe, expect, it } from '@jest/globals';

import { buildPendingApprovalFromToolStart, resolveToolApprovalSignal } from './useToolApproval';

describe('buildPendingApprovalFromToolStart', () => {
  it('hydrates browser pending arguments with metadata website hints', () => {
    const pending = buildPendingApprovalFromToolStart({
      executionId: 'exec-browser-1',
      toolData: {
        toolName: 'p1_browser',
        metadata: {
          currentUrl: 'https://chatgpt.com/c/abc123',
          streamLabel: 'Google Chrome: ChatGPT',
        },
        arguments: {
          action: 'query_dom',
        },
      },
      eventTimestamp: new Date('2026-03-11T12:00:00.000Z'),
      agentId: 'agent-1',
      sessionId: 'session-1',
    });

    expect(pending.tool?.arguments?.action).toBe('query_dom');
    expect(pending.tool?.arguments?.currentUrl).toBe('https://chatgpt.com/c/abc123');
    expect(pending.tool?.arguments?.streamLabel).toBe('Google Chrome: ChatGPT');
  });

  it('does not inject browser-only metadata hints for non-browser tools', () => {
    const pending = buildPendingApprovalFromToolStart({
      executionId: 'exec-system-1',
      toolData: {
        toolName: 'p1_system',
        metadata: {
          currentUrl: 'https://chatgpt.com/c/abc123',
        },
        arguments: {
          action: 'wait',
        },
      },
      eventTimestamp: new Date('2026-03-11T12:00:00.000Z'),
      agentId: 'agent-1',
      sessionId: 'session-1',
    });

    expect(pending.tool?.arguments?.action).toBe('wait');
    expect(pending.tool?.arguments?.currentUrl).toBeUndefined();
  });
});

describe('resolveToolApprovalSignal', () => {
  it('does not infer pending from requiresApproval alone when no pending status/request is present', () => {
    const signal = resolveToolApprovalSignal({
      id: 'child-1',
      toolName: 'custom_web_spotify',
      requiresApproval: true,
      metadata: {
        requiresApproval: true,
      },
      arguments: {
        action: 'search_playlists',
      },
    });

    expect(signal).not.toBeNull();
    expect(signal?.requiresApproval).toBe(true);
    expect(signal?.isPendingApproval).toBe(false);
  });

  it('marks pending when approvalStatus is explicitly pending', () => {
    const signal = resolveToolApprovalSignal({
      id: 'pending-1',
      toolName: 'p1_file',
      metadata: {
        approvalStatus: 'pending',
      },
      arguments: {
        action: 'view',
        file_path: '/tmp/AGENTS.md',
      },
    });

    expect(signal).not.toBeNull();
    expect(signal?.isPendingApproval).toBe(true);
  });
});
