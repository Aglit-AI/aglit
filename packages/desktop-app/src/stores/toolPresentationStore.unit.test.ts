import { describe, expect, it, jest } from '@jest/globals';

jest.mock('@aglit-ai/types', () => ({
  getToolSchema: () => undefined,
  createToolPresentation: ({
    toolName,
    resolvedToolId,
    displayName,
    actionLabel,
    appIcon,
    appId,
  }: any) => ({
    resolvedToolId: resolvedToolId ?? toolName ?? 'tool',
    displayName: displayName ?? resolvedToolId ?? toolName ?? 'tool',
    actionLabel: actionLabel ?? null,
    appIcon: appIcon ?? null,
    appId: appId ?? null,
  }),
}));

jest.mock('../components/chat/shared/toolPresentationModel', () => ({
  doesExecutionMatchPendingApproval: () => false,
  ensureToolExecutionPresentation: (execution: any) => execution.presentation,
  isTaskToolName: (name?: string | null) =>
    Boolean(name && name.toLowerCase().startsWith('p1_task')),
  isTodoToolName: (name?: string | null) =>
    Boolean(name && name.toLowerCase().startsWith('p1_todo')),
  resolveToolAppIcon: jest.fn(() => null),
}));

jest.mock('../components/chat/shared/ToolPillGlyph', () => ({
  resolveCoreToolPillGlyph: (
    _toolName: string,
    className?: string,
    action?: string,
    platform?: string
  ) => `GEAR_GLYPH:${className ?? ''}:${action ?? ''}:${platform ?? ''}`,
}));

jest.mock('../components/chat/utils/toolReason', () => ({
  resolvePendingApprovalRequest: () => null,
  resolvePendingToolReason: () => null,
  resolveToolReason: () => null,
}));

import {
  buildExecutionFromPendingApprovalModel,
  resolveToolPresentationModel,
} from './toolPresentationStore';
import { resolveToolAppIcon } from '../components/chat/shared/toolPresentationModel';

const mockedResolveToolAppIcon = jest.mocked(resolveToolAppIcon);

describe('resolveToolPresentationModel wait glyph', () => {
  it('preserves tool metadata sessionId when pending approval sessionId is missing', () => {
    const execution = buildExecutionFromPendingApprovalModel({
      id: 'pending-approval-session-preserve',
      status: 'pending',
      agentId: 'root-agent',
      sessionId: null,
      tool: {
        name: 'p1_file',
        presentation: {
          resolvedToolId: 'p1_file',
          displayName: 'File',
          actionLabel: 'View',
          appIcon: null,
          appId: null,
        },
        arguments: { action: 'view', file_path: '/tmp/image.jpg' },
        metadata: {
          sessionId: 'session-from-tool-metadata',
        },
      },
    } as any);

    expect(execution?.metadata?.sessionId).toBe('session-from-tool-metadata');
  });

  it('hydrates pending approval appIcon into presentation and metadata', () => {
    const execution = buildExecutionFromPendingApprovalModel({
      id: 'pending-approval-icon',
      status: 'pending',
      agentId: 'root-agent',
      appIcon: '/icons/photos-app-macos.png',
      tool: {
        name: 'p1_photos',
        presentation: {
          resolvedToolId: 'p1_photos',
          displayName: 'Photos',
          actionLabel: 'View Random Photos',
          appIcon: null,
          appId: null,
        },
        arguments: { action: 'get_random_photos' },
      },
    } as any);

    expect(execution?.presentation?.appIcon).toBe('/icons/photos-app-macos.png');
    expect((execution?.metadata as Record<string, unknown> | undefined)?.appIcon).toBe(
      '/icons/photos-app-macos.png'
    );
  });

  it('prefers an available app icon over the action glyph', () => {
    mockedResolveToolAppIcon.mockReturnValueOnce('file-icon');
    const presentation = resolveToolPresentationModel({
      execution: {
        toolName: 'p1_file',
        toolId: 'p1_file',
        arguments: { action: 'view', file_path: '/tmp/AGENTS.md' },
      } as any,
    });

    expect(presentation.icon).toBe('file-icon');
    expect(presentation.glyph).toBeNull();
  });

  it('uses hourglass glyph for p1_system wait action', () => {
    const presentation = resolveToolPresentationModel({
      execution: {
        toolName: 'p1_system',
        toolId: 'p1_system',
        arguments: { action: 'wait', seconds: 3 },
      } as any,
    });

    expect(presentation.glyph).toBe('⏳');
    expect(presentation.label).toBe('Wait 3 secs');
  });

  it('keeps non-wait p1_system actions on the default glyph', () => {
    const presentation = resolveToolPresentationModel({
      execution: {
        toolName: 'p1_system',
        toolId: 'p1_system',
        arguments: { action: 'view_tool_result' },
      } as any,
    });

    expect(presentation.glyph).toBe(
      'GEAR_GLYPH:h-3.5 w-3.5 shrink-0 text-current:view_tool_result:'
    );
  });

  it('passes view actions to the core glyph resolver', () => {
    const presentation = resolveToolPresentationModel({
      execution: {
        toolName: 'p1_file',
        toolId: 'p1_file',
        arguments: { action: 'view', file_path: '/tmp/AGENTS.md' },
      } as any,
    });

    expect(presentation.glyph).toBe('GEAR_GLYPH:h-3.5 w-3.5 shrink-0 text-current:view:');
  });

  it('replaces a generic terminal action label with the concrete action', () => {
    const presentation = resolveToolPresentationModel({
      execution: {
        toolName: 'p1_terminal',
        toolId: 'p1_terminal',
        presentation: {
          resolvedToolId: 'p1_terminal',
          displayName: 'Terminal',
          actionLabel: 'Terminal',
          appIcon: null,
          appId: null,
        },
        arguments: { action: 'query' },
      } as any,
    });

    expect(presentation.displayName).toBe('Terminal');
    expect(presentation.operationLabel).toBe('Query');
  });

  it('keeps browser identity separate from the target website', () => {
    const presentation = resolveToolPresentationModel({
      execution: {
        toolName: 'p1_browser',
        toolId: 'p1_browser',
        presentation: {
          resolvedToolId: 'p1_browser',
          displayName: 'Aglit',
          actionLabel: 'View',
          appIcon: 'google-favicon',
          appId: null,
        },
        arguments: { action: 'view' },
      } as any,
    });

    expect(presentation.displayName).toBe('Browser');
    expect(presentation.operationLabel).toBe('View');
  });

  it('canonicalizes flattened browser identity before rendering the target website', () => {
    const presentation = resolveToolPresentationModel({
      execution: {
        toolName: 'mcp__aglit__p1_browser_view',
        toolId: 'p1_browser_view',
        presentation: {
          resolvedToolId: 'p1_browser_view',
          displayName: 'Aglit',
          actionLabel: 'View',
          appIcon: 'google-favicon',
          appId: null,
        },
        arguments: {},
      } as any,
    });

    expect(presentation.displayName).toBe('Browser');
    expect(presentation.operationLabel).toBe('View');
  });

  it('derives historical browser actions from a flattened tool name', () => {
    const presentation = resolveToolPresentationModel({
      execution: {
        toolName: 'p1_browser_click',
        toolId: 'p1_browser',
        presentation: {
          resolvedToolId: 'p1_browser',
          displayName: 'Browser',
          actionLabel: null,
          appIcon: null,
          appId: null,
        },
        arguments: {},
      } as any,
    });

    expect(presentation.operationLabel).toBe('Click');
  });

  it('keeps todo view actions on the core tool glyph', () => {
    const presentation = resolveToolPresentationModel({
      execution: {
        toolName: 'p1_todo',
        toolId: 'p1_todo',
        arguments: { action: 'view' },
      } as any,
    });

    expect(presentation.glyph).toBe('GEAR_GLYPH:h-3.5 w-3.5 shrink-0 text-current:view:');
  });

  it('keeps desktop identity and nested macOS platform when presentation metadata is stale', () => {
    const presentation = resolveToolPresentationModel({
      execution: {
        toolName: 'p1_desktop',
        toolId: 'p1_desktop',
        presentation: {
          resolvedToolId: 'p1_browser',
          displayName: 'Browser',
          actionLabel: 'View',
          appIcon: 'browser-icon',
          appId: null,
        },
        arguments: { action: 'view' },
        result: { _meta: { result: { platform: 'darwin' } } },
      } as any,
    });

    expect(presentation.rawToolName).toBe('p1_desktop');
    expect(presentation.glyph).toBe(
      'GEAR_GLYPH:h-3.5 w-3.5 shrink-0 text-current:view:darwin'
    );
  });

  it.each([
    ['create', 'Task Create'],
    ['continue', 'Task Continue'],
  ])('renders the backend action label for p1_task %s', (action, actionLabel) => {
    const presentation = resolveToolPresentationModel({
      execution: {
        toolName: 'p1_task',
        toolId: 'p1_task',
        presentation: {
          resolvedToolId: 'p1_task',
          displayName: 'Task',
          actionLabel,
          appIcon: null,
          appId: null,
        },
        arguments: { action },
      } as any,
    });

    expect(presentation.displayName).toBe('Task');
    expect(presentation.operationLabel).toBe(actionLabel);
    expect(presentation.label).toBe(actionLabel);
  });
});
