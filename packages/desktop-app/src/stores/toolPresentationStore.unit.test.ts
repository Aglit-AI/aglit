import { describe, expect, it, jest } from '@jest/globals';

import {
  buildExecutionFromPendingApprovalModel,
  resolveToolPresentationModel,
} from './toolPresentationStore';

jest.mock('../components/chat/utils/toolReason', () => ({
  resolvePendingApprovalRequest: () => 'Approve canonical action',
  resolvePendingToolReason: () => 'Pending canonical reason',
  resolveToolReason: () => 'Canonical reason',
}));

const execution = (overrides: Record<string, unknown> = {}) =>
  ({
    id: 'execution-1',
    toolName: 'p1_terminal',
    toolId: 'p1_terminal',
    presentation: {
      resolvedToolId: 'p1_terminal',
      displayName: 'Backend Terminal',
      actionLabel: 'Run Command',
      appIcon: 'terminal-icon',
      appId: null,
    },
    arguments: { action: 'query' },
    result: null,
    metadata: {},
    ...overrides,
  }) as any;

describe('resolveToolPresentationModel', () => {
  it('preserves the permission question on completed executions separately from the reason', () => {
    const model = resolveToolPresentationModel({
      execution: execution({
        arguments: {
          action: 'list',
          x_aglit_ai_approval_request: 'May I inspect the open apps?',
        },
        result: { success: true },
      }),
    });
    expect(model.approvalRequest).toBe('May I inspect the open apps?');
    expect(model.reason).toBe('Canonical reason');
  });
  it('renders canonical backend metadata without inferring from tool name or arguments', () => {
    const model = resolveToolPresentationModel({ execution: execution() });

    expect(model.rawToolName).toBe('p1_terminal');
    expect(model.displayName).toBe('Backend Terminal');
    expect(model.operationLabel).toBe('Run Command');
    expect(model.label).toBe('Run Command');
    expect(model.icon).toBe('terminal-icon');
    expect(model.glyph).toBeNull();
  });

  it('does not replace deliberately generic backend metadata', () => {
    const model = resolveToolPresentationModel({
      execution: execution({
        toolName: 'p1_browser_click',
        arguments: { action: 'click' },
        presentation: {
          resolvedToolId: 'custom.audit.surface',
          displayName: 'Tool',
          actionLabel: 'Approve',
          appIcon: null,
          appId: null,
        },
      }),
    });

    expect(model.rawToolName).toBe('custom.audit.surface');
    expect(model.displayName).toBe('Tool');
    expect(model.operationLabel).toBe('Approve');
  });

  it('uses pending approval presentation directly', () => {
    const pendingApproval = {
      id: 'approval-1',
      status: 'pending',
      agentId: 'root-agent',
      sessionId: null,
      createdAt: '2026-09-20T00:00:00.000Z',
      tool: {
        name: 'p1_file',
        presentation: {
          resolvedToolId: 'p1_file',
          displayName: 'Canonical File',
          actionLabel: 'Inspect Artifact',
          appIcon: 'file-icon',
          appId: null,
        },
        arguments: { action: 'delete' },
        metadata: { sessionId: 'session-from-tool' },
      },
    } as any;

    const built = buildExecutionFromPendingApprovalModel(pendingApproval);
    const model = resolveToolPresentationModel({ pendingApproval });

    expect(built?.presentation).toBe(pendingApproval.tool.presentation);
    expect(built?.metadata?.sessionId).toBe('session-from-tool');
    expect(model.displayName).toBe('Canonical File');
    expect(model.operationLabel).toBe('Inspect Artifact');
    expect(model.icon).toBe('file-icon');
    expect(model.approvalRequest).toBe('Approve canonical action');
    expect(model.reason).toBe('Pending canonical reason');
  });

  it('adapts a persisted execution that predates required presentation metadata', () => {
    const model = resolveToolPresentationModel({
      execution: execution({
        id: undefined,
        presentation: undefined,
        toolId: undefined,
        toolName: 'legacy_tool',
      }),
    });

    expect(model.rawToolName).toBe('legacy_tool');
    expect(model.displayName).toBe('legacy_tool');
    expect(model.actionTitle).toBe('legacy_tool');
  });

  it('repairs a legacy action label that duplicated the tool reason', () => {
    const model = resolveToolPresentationModel({
      execution: execution({
        toolName: 'p1_file',
        toolId: 'p1_file',
        arguments: { action: 'view' },
        presentation: {
          resolvedToolId: 'p1_file',
          displayName: 'File',
          actionLabel: 'Canonical reason',
          appIcon: null,
          appId: null,
        },
      }),
    });

    expect(model.operationLabel).toBe('Read File');
    expect(model.actionTitle).toBe('Read File');
  });

  it('fills a missing action label from the authoritative action schema', () => {
    const model = resolveToolPresentationModel({
      execution: execution({
        toolName: 'p1_file',
        toolId: 'p1_file',
        arguments: { action: 'view' },
        presentation: {
          resolvedToolId: 'p1_file',
          displayName: 'File',
          actionLabel: null,
          appIcon: null,
          appId: null,
        },
      }),
    });

    expect(model.operationLabel).toBe('Read File');
    expect(model.reason).toBe('Canonical reason');
  });

  it('recovers the desktop list action separately from its reason', () => {
    const model = resolveToolPresentationModel({
      execution: execution({
        toolName: 'p1_desktop',
        arguments: { action: 'list' },
        presentation: {
          resolvedToolId: 'p1_desktop',
          displayName: 'Desktop',
          actionLabel: 'Canonical reason',
          appIcon: 'chrome-icon',
        },
      }),
    });
    expect(model.operationLabel).toBe('List Apps');
    expect(model.reason).toBe('Canonical reason');
    expect(model.icon).toBe('chrome-icon');
  });

  it('uses the employee run action metadata when a persisted label repeated the reason', () => {
    const model = resolveToolPresentationModel({
      execution: execution({
        toolName: 'p1_employee',
        toolId: 'p1_employee',
        arguments: { action: 'get_run' },
        presentation: {
          resolvedToolId: 'p1_employee',
          displayName: 'Employee',
          actionLabel: 'Canonical reason',
          appIcon: null,
          appId: null,
        },
      }),
    });

    expect(model.displayName).toBe('Employee');
    expect(model.operationLabel).toBe('Check Run');
    expect(model.actionTitle).toBe('Check Run');
  });

  it('repairs legacy contextual browser metadata with the canonical tool identity', () => {
    const model = resolveToolPresentationModel({
      execution: execution({
        toolName: 'p1_browser',
        toolId: 'p1_browser',
        arguments: { action: 'view' },
        presentation: {
          resolvedToolId: 'p1_browser',
          displayName: 'Example',
          actionLabel: 'View in Example',
          appIcon: 'browser-icon',
          appId: null,
        },
      }),
    });

    expect(model.displayName).toBe('Browser');
    expect(model.operationLabel).toBe('View');
    expect(model.actionTitle).toBe('View');
    expect(model.icon).toBe('browser-icon');
  });

  it('adapts a persisted pending approval that predates required presentation metadata', () => {
    const built = buildExecutionFromPendingApprovalModel({
      id: 'approval-without-presentation',
      status: 'pending',
      tool: { name: 'p1_file', arguments: {} },
    } as any);

    expect(built?.presentation).toEqual({
      resolvedToolId: 'p1_file',
      displayName: 'p1_file',
      actionLabel: null,
      appIcon: null,
      appId: null,
    });
  });
});
