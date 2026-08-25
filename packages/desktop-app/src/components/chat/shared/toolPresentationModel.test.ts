import { describe, expect, it, jest } from '@jest/globals';

jest.mock('@aglit-ai/types', () => ({
  deriveToolIcon: (name: string) => `icon:${name}`,
  getToolSchema: (name: string) =>
    name === 'custom_web_suno' ? { appIcon: 'schema-suno-icon', displayName: 'Suno' } : undefined,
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

import {
  doesExecutionMatchPendingApproval,
  isTaskToolName,
  isTodoToolName,
  resolveToolAppIcon,
  resolveToolDisplayName,
  resolveToolOperationLabel,
} from './toolPresentationModel';

const execution = (overrides: Record<string, unknown> = {}) => ({
  id: 'exec-1',
  toolName: 'p1_system_wait',
  displayName: 'System Wait',
  presentation: {
    resolvedToolId: 'p1_system_wait',
    displayName: 'System Wait',
    actionLabel: null,
    appIcon: null,
    appId: null,
  },
  arguments: {},
  result: null,
  isError: false,
  timestamp: new Date('2026-03-14T10:00:00.000Z'),
  filePath: '/tmp/tool.json',
  ...overrides,
});

describe('toolPresentationModel', () => {
  it('formats operation labels from execution args', () => {
    const record = execution({
      toolName: 'p1_system_example',
      presentation: {
        resolvedToolId: 'p1_system_example',
        displayName: 'System Example',
        actionLabel: null,
        appIcon: null,
        appId: null,
      },
      arguments: { action: 'create_task' },
    });

    expect(resolveToolOperationLabel(record as any)).toBe('Create Task');
  });

  it('prefers actionLabel from presentation', () => {
    const record = execution({
      toolName: 'p1_browser',
      presentation: {
        resolvedToolId: 'p1_browser',
        displayName: 'Google',
        actionLabel: 'Type in Google',
        appIcon: 'https://www.google.com/s2/favicons?sz=64&domain_url=https://google.com',
        appId: null,
      },
      arguments: { action: 'click' },
    });

    expect(resolveToolOperationLabel(record as any)).toBe('Type in Google');
  });

  it('detects todo and task tool identifiers', () => {
    expect(isTodoToolName('p1_todo')).toBe(true);
    expect(isTodoToolName('p1_task')).toBe(false);
    expect(isTaskToolName('p1_task')).toBe(true);
    expect(isTodoToolName('p1_system_wait')).toBe(false);
  });

  it('normalizes todo add_items action labels to Add Todos', () => {
    const record = execution({
      toolName: 'p1_todo',
      presentation: {
        resolvedToolId: 'p1_todo',
        displayName: 'Todo',
        actionLabel: 'Add Items',
        appIcon: null,
        appId: null,
      },
      arguments: { action: 'add_items' },
    });

    expect(resolveToolOperationLabel(record as any)).toBe('Add Todos');
  });

  it('prefers response metadata icon before presentation, then schema, then fallback', () => {
    const withResponseMetadata = execution({
      toolName: 'p1_system',
      presentation: {
        resolvedToolId: 'p1_system',
        displayName: 'System',
        actionLabel: 'View',
        appIcon: 'presentation-icon',
        appId: null,
      },
      metadata: {
        appIcon: 'response-metadata-icon',
      },
    });
    expect(resolveToolAppIcon(withResponseMetadata as any)).toBe('response-metadata-icon');

    const withSchema = execution({
      toolName: 'p1_custom',
      presentation: {
        resolvedToolId: 'custom_web_suno',
        displayName: 'Suno',
        actionLabel: null,
        appIcon: null,
        appId: null,
      },
    });
    expect(resolveToolAppIcon(withSchema as any)).toBe('schema-suno-icon');

    const fallback = execution();
    expect(resolveToolAppIcon(fallback as any)).toBe('icon:p1_system_wait');
  });

  it.each(['p1_browser', 'p1_terminal'])(
    'keeps the shared %s icon across action-specific metadata',
    toolName => {
      const record = execution({
        toolName,
        presentation: {
          resolvedToolId: toolName,
          displayName: toolName === 'p1_browser' ? 'Browser' : 'Terminal',
          actionLabel: 'View',
          appIcon: 'action-specific-icon',
          appId: null,
        },
        metadata: { appIcon: 'response-specific-icon' },
      });

      expect(resolveToolAppIcon(record as any)).toBe(`icon:${toolName}`);
    }
  );

  it.each([
    ['mcp__aglit__p1_browser_view', 'p1_browser_view', 'p1_browser'],
    ['p1_terminal_type', 'p1_terminal_type', 'p1_terminal'],
  ])(
    'uses the stable family icon for flattened %s identities',
    (toolName, resolvedToolId, family) => {
      const record = execution({
        toolName,
        presentation: {
          resolvedToolId,
          displayName: 'Aglit',
          actionLabel: 'View',
          appIcon: 'action-specific-icon',
          appId: null,
        },
        metadata: { appIcon: 'response-specific-icon' },
      });

      expect(resolveToolAppIcon(record as any)).toBe(`icon:${family}`);
    }
  );

  it('uses the Aglit icon for update_home_background actions', () => {
    const record = execution({
      toolName: 'p1_system',
      presentation: {
        resolvedToolId: 'p1_system',
        displayName: 'System',
        actionLabel: 'Update Home Background',
        appIcon: null,
        appId: null,
      },
      arguments: {
        action: 'update_home_background',
        items: [{ filePath: '/tmp/background.png', mediaType: 'image' }],
      },
    });

    expect(resolveToolAppIcon(record as any)).toBe('/logo.png');
  });

  it('uses pending approval presentation icon while pending', () => {
    const record = execution({
      toolName: 'p1_custom',
      presentation: {
        resolvedToolId: 'p1_custom',
        displayName: 'Custom',
        actionLabel: null,
        appIcon: null,
        appId: null,
      },
    });
    const pending = {
      id: 'pending-1',
      status: 'pending',
      tool: {
        name: 'p1_custom',
        arguments: {},
        presentation: {
          resolvedToolId: 'p1_custom',
          displayName: 'Custom',
          actionLabel: null,
          appIcon: 'pending-action-icon',
          appId: null,
        },
      },
    } as any;

    expect(resolveToolAppIcon(record as any, pending)).toBe('pending-action-icon');
  });

  it('returns null icon for todo tools so glyph can render', () => {
    const record = execution({
      toolName: 'p1_todo',
      presentation: {
        resolvedToolId: 'p1_todo',
        displayName: 'Todo',
        actionLabel: 'Add Todos',
        appIcon: null,
        appId: null,
      },
      arguments: { action: 'add' },
    });

    expect(resolveToolAppIcon(record as any)).toBeNull();
  });

  it('returns null icon for desktop tools so the platform glyph can render', () => {
    const record = execution({
      toolName: 'p1_desktop',
      presentation: {
        resolvedToolId: 'p1_desktop',
        displayName: 'Desktop',
        actionLabel: 'View',
        appIcon: 'action-app-icon',
        appId: null,
      },
      metadata: { appIcon: 'response-app-icon' },
    });

    expect(resolveToolAppIcon(record as any)).toBeNull();
  });

  it('prefers display name from presentation', () => {
    const record = execution({
      displayName: 'Exec Name',
      presentation: {
        resolvedToolId: 'p1_system_wait',
        displayName: 'Meta Name',
        actionLabel: null,
        appIcon: null,
        appId: null,
      },
    });

    expect(resolveToolDisplayName(record as any)).toBe('Meta Name');
  });

  it('formats custom tool names without web/app prefix noise', () => {
    const record = execution({
      toolName: 'p1_custom',
      presentation: {
        resolvedToolId: 'p1_custom',
        displayName: 'Custom',
        actionLabel: null,
        appIcon: null,
        appId: null,
      },
      arguments: { action: 'invoke', x_aglit_tool_name: 'custom_web_yahoo' },
    });

    expect(resolveToolDisplayName(record as any)).toBe('Custom');
  });

  it('matches pending approvals by id or specific tool identifiers', () => {
    const record = execution({ id: 'exec-123' });
    expect(
      doesExecutionMatchPendingApproval(record as any, { id: 'exec-123', status: 'pending' } as any)
    ).toBe(true);

    const specificExecution = execution({
      id: 'exec-browser-click',
      toolName: 'p1_browser',
      presentation: {
        resolvedToolId: 'browser_click',
        displayName: 'Google',
        actionLabel: 'Click in Google',
        appIcon: null,
        appId: null,
      },
      arguments: { action: 'click' },
    });

    const pending = {
      id: 'pending-browser-click',
      status: 'pending',
      tool: {
        name: 'browser_click',
        arguments: { action: 'click' },
        presentation: {
          resolvedToolId: 'browser_click',
          displayName: 'Google',
          actionLabel: 'Click in Google',
          appIcon: null,
          appId: null,
        },
      },
    } as any;

    expect(doesExecutionMatchPendingApproval(specificExecution as any, pending)).toBe(true);
  });

  it('does not match unrelated pending p1_custom tools by gateway name alone', () => {
    const record = execution({
      id: 'exec-chatgpt',
      toolName: 'p1_custom',
      presentation: {
        resolvedToolId: 'custom_web_chatgpt',
        displayName: 'ChatGPT',
        actionLabel: null,
        appIcon: null,
        appId: null,
      },
      arguments: { x_aglit_tool_name: 'custom_web_chatgpt' },
    });

    const pending = {
      id: 'pending-grok',
      status: 'pending',
      tool: {
        name: 'p1_custom',
        arguments: { x_aglit_tool_name: 'custom_web_grok' },
        presentation: {
          resolvedToolId: 'custom_web_grok',
          displayName: 'Grok',
          actionLabel: null,
          appIcon: null,
          appId: null,
        },
      },
    } as any;

    expect(doesExecutionMatchPendingApproval(record as any, pending)).toBe(false);
  });
});
