import { describe, expect, it, jest } from '@jest/globals';

jest.mock('@aglit-ai/types', () => ({
  deriveToolIcon: (name: string) => `icon:${name}`,
  getToolSchema: (name: string) =>
    name === 'custom_web_suno' ? { appIcon: 'schema-suno-icon' } : undefined,
}));

import {
  doesExecutionMatchPendingApproval,
  isTaskToolName,
  isTodoToolName,
  resolveToolAppIcon,
  resolveToolDisplayName,
  resolveToolOperationLabel,
  resolveWebsiteDisplayContext,
} from './toolPresentationModel';

describe('toolPresentationModel', () => {
  const expectedSearchPathsIcon =
    process.platform === 'win32'
      ? '/icons/file-explorer-windows.svg'
      : '/icons/finder-app-macos.png';
  const expectedTerminalIcon =
    process.platform === 'win32'
      ? '/icons/command-prompt-windows.svg'
      : '/icons/iterm-app-macos.png';

  it('formats operation labels from execution args', () => {
    // Actions should convert to title-cased labels.
    const execution = {
      toolName: 'p1_system_example',
      arguments: { action: 'create_task' },
    } as any;

    expect(resolveToolOperationLabel(execution)).toBe('Create Task');
  });

  it('shows operation label for website-backed browser tools', () => {
    const execution = {
      toolName: 'p1_browser',
      arguments: { action: 'query_dom', url: 'https://www.yahoo.com' },
    } as any;

    expect(resolveToolOperationLabel(execution)).toBe('Query Dom');
  });

  it('detects todo tool identifiers used in chat UI', () => {
    expect(isTodoToolName('p1_todo')).toBe(true);
    expect(isTodoToolName('p1_task')).toBe(false);
    expect(isTaskToolName('p1_task')).toBe(true);
    expect(isTodoToolName('p1_system_wait')).toBe(false);
  });

  it('resolves tool icon from metadata, result meta, or fallback', () => {
    // Prefer metadata, then result meta, then derived fallback.
    const base = { toolName: 'p1_system_wait' } as any;
    expect(resolveToolAppIcon({ ...base, metadata: { appIcon: 'meta-icon' } })).toBe('meta-icon');
    expect(
      resolveToolAppIcon({
        ...base,
        metadata: {},
        result: { _meta: { appIcon: 'result-icon' } },
      } as any)
    ).toBe('result-icon');
    expect(resolveToolAppIcon(base)).toBe('icon:p1_system_wait');
  });

  it('falls back to a favicon when only website metadata is available', () => {
    const icon = resolveToolAppIcon({
      toolName: 'custom_web_yelp',
      metadata: { website: 'yelp.com' },
    } as any);

    expect(icon).toContain('google.com/s2/favicons');
    expect(icon).toContain(encodeURIComponent('https://yelp.com'));
  });

  it('uses website favicon for browser tools when a target url is available', () => {
    const icon = resolveToolAppIcon({
      toolName: 'p1_browser',
      metadata: { appIcon: 'chrome-icon-data' },
      arguments: { action: 'navigate', url: 'https://docs.google.com/spreadsheets' },
    } as any);

    expect(icon).toContain('google.com/s2/favicons');
    expect(icon).toContain(encodeURIComponent('https://docs.google.com'));
  });

  it('resolves tool icon from execution meta or resolved custom tool schema', () => {
    expect(
      resolveToolAppIcon({
        toolName: 'p1_custom',
        _meta: { appIcon: 'exec-meta-icon' },
      } as any)
    ).toBe('exec-meta-icon');

    expect(
      resolveToolAppIcon({
        toolName: 'p1_custom',
        metadata: { resolvedToolId: 'custom_web_suno' },
        arguments: { x_aglit_tool_name: 'custom_web_suno' },
      } as any)
    ).toBe('schema-suno-icon');
  });

  it('uses pending approval appIcon while execution is still pending', () => {
    expect(
      resolveToolAppIcon(
        {
          toolName: 'p1_custom',
          arguments: {},
        } as any,
        {
          id: 'pending-approval-1',
          status: 'pending',
          appIcon: 'pending-action-icon',
          tool: { name: 'p1_custom', arguments: {} },
        } as any
      )
    ).toBe('pending-action-icon');
  });

  it('resolves icon from pending custom tool id when execution metadata is not populated yet', () => {
    expect(
      resolveToolAppIcon(
        {
          toolName: 'p1_custom',
          arguments: {},
        } as any,
        {
          id: 'pending-approval-2',
          status: 'pending',
          tool: {
            name: 'p1_custom',
            resolvedId: 'custom_web_suno',
            arguments: { x_aglit_tool_name: 'custom_web_suno' },
          },
        } as any
      )
    ).toBe('schema-suno-icon');
  });

  it('resolves icon from running execution context resolvedToolId', () => {
    expect(
      resolveToolAppIcon({
        toolName: 'p1_custom',
        arguments: {},
        toolExecutionContext: {
          status: 'executing',
          resolvedToolId: 'custom_web_suno',
        },
      } as any)
    ).toBe('schema-suno-icon');
  });

  it('resolves icon from nested payload tool name while running', () => {
    expect(
      resolveToolAppIcon({
        toolName: 'p1_custom',
        arguments: {
          action: 'invoke',
          payload: {
            toolName: 'custom_web_suno',
          },
        },
      } as any)
    ).toBe('schema-suno-icon');
  });

  it('falls back to known provider icon when only display name is available', () => {
    const icon = resolveToolAppIcon({
      toolName: 'custom_web_chatgpt',
      displayName: 'ChatGPT',
      metadata: {},
    } as any);

    expect(icon).toContain('google.com/s2/favicons');
    expect(icon).toContain(encodeURIComponent('https://chatgpt.com'));
  });

  it('uses OS Photos app icon for photos actions', () => {
    const icon = resolveToolAppIcon({
      toolName: 'p1_photos',
      arguments: { action: 'get_recent_photos' },
      metadata: { appIcon: 'native-photos-icon' },
    } as any);

    expect(icon).toBe(
      process.platform === 'win32' ? '/icons/photos-app-windows.png' : '/icons/photos-app-macos.png'
    );
  });

  it('uses OS Photos app icon for prefixed photos tool ids', () => {
    const icon = resolveToolAppIcon({
      toolName: 'mcp__aglit-myra-personalization__p1_photos',
      arguments: { action: 'get_recent_photos' },
      metadata: { appIcon: 'native-prefixed-photos-icon' },
    } as any);

    expect(icon).toBe(
      process.platform === 'win32' ? '/icons/photos-app-windows.png' : '/icons/photos-app-macos.png'
    );
  });

  it('uses Finder icon for p1_file search_paths actions', () => {
    const icon = resolveToolAppIcon({
      toolName: 'p1_file',
      arguments: { action: 'search_paths', file_pattern: '*.ts' },
      metadata: {},
    } as any);

    expect(icon).toBe(expectedSearchPathsIcon);
  });

  it('uses TextEdit icon for p1_file patch actions', () => {
    const icon = resolveToolAppIcon({
      toolName: 'p1_file',
      arguments: { action: 'patch', file_path: '/tmp/demo.txt', patch: '*** Begin Patch' },
      metadata: {},
    } as any);

    expect(icon).toBe('/icons/textedit-app-macos.png');
  });

  it('uses platform terminal icon for p1_terminal', () => {
    const icon = resolveToolAppIcon({
      toolName: 'p1_terminal',
      arguments: { action: 'open' },
      metadata: {},
    } as any);

    expect(icon).toBe(expectedTerminalIcon);
  });

  it('does not inject a hardcoded photos svg fallback when no app icon is present', () => {
    const icon = resolveToolAppIcon({
      toolName: 'p1_photos',
      arguments: { action: 'get_recent_photos' },
      metadata: {},
    } as any);
    expect(icon?.includes('data:image/svg+xml')).toBe(false);
  });

  it('prefers the shared checklist glyph for todo actions instead of a derived icon', () => {
    const icon = resolveToolAppIcon({
      toolName: 'p1_todo',
      arguments: { action: 'add', items: ['Track the regression'] },
      metadata: {},
    } as any);

    expect(icon).toBeNull();
  });

  it('falls back to known Grok provider icon when only display name is available', () => {
    const icon = resolveToolAppIcon({
      toolName: 'custom_web_grok',
      displayName: 'Grok',
      metadata: {},
    } as any);

    expect(icon).toContain('google.com/s2/favicons');
    expect(icon).toContain(encodeURIComponent('https://grok.com'));
  });

  it('prefers display name sources in priority order', () => {
    // Metadata display name should win, otherwise execution or pending tool names.
    const execution = {
      toolName: 'p1_system_wait',
      metadata: { displayName: 'Meta Name' },
      displayName: 'Exec Name',
    } as any;
    expect(resolveToolDisplayName(execution)).toBe('Meta Name');

    const fallback = { toolName: 'p1_system_wait', displayName: 'Exec Name' } as any;
    expect(resolveToolDisplayName(fallback)).toBe('Exec Name');

    const pending = { tool: { displayName: 'Pending Name' } } as any;
    expect(resolveToolDisplayName({ toolName: 'p1_system_wait' } as any, pending)).toBe(
      'Pending Name'
    );
  });

  it('formats p1_custom tool names without web/app prefix noise', () => {
    const yahooExecution = {
      toolName: 'p1_custom',
      arguments: { action: 'invoke', x_aglit_tool_name: 'custom_web_yahoo' },
    } as any;
    expect(resolveToolDisplayName(yahooExecution)).toBe('Yahoo');

    const cnnExecution = {
      toolName: 'p1_custom',
      arguments: { action: 'invoke', x_aglit_tool_name: 'custom_web_cnn' },
    } as any;
    expect(resolveToolDisplayName(cnnExecution)).toBe('CNN');
  });

  it('prefers website name for browser tool display labels', () => {
    const displayName = resolveToolDisplayName({
      toolName: 'p1_browser',
      displayName: 'Browser',
      arguments: { action: 'click' },
      result: {
        _meta: {
          url: 'https://www.google.com/search?q=aglit',
        },
      },
    } as any);

    expect(displayName).toBe('Google');
  });

  it('falls back to browser display name when no website is available', () => {
    const displayName = resolveToolDisplayName({
      toolName: 'p1_browser',
      displayName: 'Browser',
      arguments: { action: 'query_dom' },
    } as any);

    expect(displayName).toBe('Browser');
  });

  it('ignores malformed browser metadata displayName and still falls back to Browser', () => {
    const displayName = resolveToolDisplayName({
      toolName: 'p1_browser',
      displayName: '2026 03 11t06',
      metadata: {
        displayName: '2026-03-11t06',
        timestamp: '2026-03-11T06:30:34.704Z',
      },
      arguments: { action: 'select_file' },
    } as any);

    expect(displayName).toBe('Browser');
  });

  it('derives browser display name from favicon domain when url is unavailable', () => {
    const displayName = resolveToolDisplayName(
      {
        toolName: 'p1_browser',
        arguments: { action: 'click' },
      } as any,
      {
        id: 'pending-browser-1',
        status: 'pending',
        appIcon: 'https://www.google.com/s2/favicons?sz=64&domain_url=https%3A%2F%2Fchatgpt.com',
        tool: { name: 'p1_browser', arguments: { action: 'click' } },
      } as any
    );

    expect(displayName).toBe('ChatGPT');
  });

  it('resolves browser website name from pending approval tool metadata url', () => {
    const displayName = resolveToolDisplayName(
      {
        toolName: 'p1_browser',
        arguments: { action: 'click' },
      } as any,
      {
        id: 'pending-browser-2',
        status: 'pending',
        tool: {
          name: 'p1_browser',
          arguments: { action: 'click' },
          metadata: {
            currentUrl: 'https://chatgpt.com/c/abc123',
          },
        },
      } as any
    );

    expect(displayName).toBe('ChatGPT');
  });

  it('resolves browser website name from stream label metadata when url is unavailable', () => {
    const displayName = resolveToolDisplayName({
      toolName: 'p1_browser',
      arguments: { action: 'click' },
      metadata: {
        streamLabel: 'Google Chrome: ChatGPT',
      },
    } as any);

    expect(displayName).toBe('ChatGPT');
  });

  it('resolves website context from stream window labels', () => {
    const context = resolveWebsiteDisplayContext('Storybook Spring Park Wallpaper - Grok');

    expect(context?.displayName).toBe('Grok');
    expect(context?.faviconUrl).toContain(encodeURIComponent('https://grok.com'));
  });

  it('resolves browser favicon from stream label metadata when url is unavailable', () => {
    const icon = resolveToolAppIcon({
      toolName: 'p1_browser',
      arguments: { action: 'click' },
      metadata: {
        streamLabel: 'Google Chrome: ChatGPT',
      },
    } as any);

    expect(icon).toContain('google.com/s2/favicons');
    expect(icon).toContain(encodeURIComponent('https://chatgpt.com'));
  });

  it('does not use website display metadata for browser-agnostic list_tabs', () => {
    const execution = {
      toolName: 'p1_browser',
      displayName: 'Browser',
      arguments: { action: 'list_tabs' },
      metadata: {
        streamLabel: 'Google Chrome: ChatGPT',
      },
    } as any;

    expect(resolveToolDisplayName(execution)).toBe('Browser');
    expect(resolveToolAppIcon(execution)).toBe('icon:p1_browser');
  });

  it('does not use website url metadata for browser-agnostic list_history', () => {
    const execution = {
      toolName: 'p1_browser',
      displayName: 'Browser',
      arguments: { action: 'list_history' },
      result: {
        _meta: {
          url: 'https://chatgpt.com/c/abc123',
        },
      },
    } as any;

    expect(resolveToolDisplayName(execution)).toBe('Browser');
    expect(resolveToolAppIcon(execution)).toBe('icon:p1_browser');
  });

  it('does not use website display metadata for browser-agnostic list_windows', () => {
    const execution = {
      toolName: 'p1_browser',
      displayName: 'Browser',
      arguments: { action: 'list_windows' },
      metadata: {
        streamLabel: 'Google Chrome: ChatGPT',
      },
    } as any;

    expect(resolveToolDisplayName(execution)).toBe('Browser');
    expect(resolveToolAppIcon(execution)).toBe('icon:p1_browser');
  });

  it('resolves browser website name from approval request text when url is unavailable', () => {
    const displayName = resolveToolDisplayName(
      {
        toolName: 'p1_browser',
        arguments: {
          action: 'click',
          x_aglit_ai_approval_request: 'Can I click Send in ChatGPT?',
        },
      } as any,
      {
        id: 'pending-browser-approval-request',
        status: 'pending',
        tool: {
          name: 'p1_browser',
          arguments: {
            action: 'click',
            x_aglit_ai_approval_request: 'Can I click Send in ChatGPT?',
          },
        },
      } as any
    );

    expect(displayName).toBe('ChatGPT');
  });

  it('does not map non-website system tools to provider names from approval text', () => {
    const displayName = resolveToolDisplayName({
      toolName: 'p1_system',
      displayName: 'System',
      arguments: {
        action: 'wait',
        x_aglit_ai_approval_request: 'Can I wait for Gemini to finish the image generation?',
      },
    } as any);

    expect(displayName).toBe('System');
  });

  it('resolves browser favicon from pending approval tool metadata url', () => {
    const icon = resolveToolAppIcon(
      {
        toolName: 'p1_browser',
        arguments: { action: 'click' },
      } as any,
      {
        id: 'pending-browser-3',
        status: 'pending',
        tool: {
          name: 'p1_browser',
          arguments: { action: 'click' },
          metadata: {
            url: 'https://chatgpt.com/c/abc123',
          },
        },
      } as any
    );

    expect(icon).toContain('google.com/s2/favicons');
    expect(icon).toContain(encodeURIComponent('https://chatgpt.com'));
  });

  it('ignores non-domain hosts like "users" and falls back to Browser', () => {
    const displayName = resolveToolDisplayName({
      toolName: 'p1_browser',
      displayName: 'Browser',
      result: {
        _meta: {
          url: 'https://users/me/push/devices',
        },
      },
    } as any);

    expect(displayName).toBe('Browser');
  });

  it('ignores numeric/date-like hosts and falls back to Browser', () => {
    const displayName = resolveToolDisplayName({
      toolName: 'p1_browser',
      displayName: 'Browser',
      result: {
        _meta: {
          url: 'https://2026.03.11/upload',
        },
      },
    } as any);

    expect(displayName).toBe('Browser');
  });

  it('ignores timestamp fields with decimals and still resolves chatgpt url', () => {
    const displayName = resolveToolDisplayName({
      toolName: 'p1_browser',
      displayName: 'Browser',
      metadata: {
        timestamp: '2026-03-11T06:30:34.704Z',
      },
      result: {
        _meta: {
          url: 'https://chatgpt.com/c/69b108bb-cb24-8320-8e65-a34690a9c753',
        },
      },
    } as any);

    expect(displayName).toBe('ChatGPT');
  });

  it('maps reddit browser actions to Reddit label and favicon', () => {
    const execution = {
      toolName: 'p1_browser',
      displayName: 'Browser',
      arguments: { action: 'type_text' },
      result: {
        _meta: {
          url: 'https://www.reddit.com/r/programming/',
        },
      },
    } as any;

    expect(resolveToolDisplayName(execution)).toBe('Reddit');
    const icon = resolveToolAppIcon(execution);
    expect(icon).toContain('google.com/s2/favicons');
    expect(icon).toContain(encodeURIComponent('https://www.reddit.com'));
  });

  it('resolves nested browser URLs from payload metadata for pill label/icon', () => {
    const execution = {
      toolName: 'p1_browser',
      displayName: 'Browser',
      arguments: {
        action: 'invoke',
        payload: {
          target: {
            href: 'https://finance.yahoo.com/quote/AAPL',
          },
        },
      },
    } as any;

    expect(resolveToolDisplayName(execution)).toBe('Yahoo');
    const icon = resolveToolAppIcon(execution);
    expect(icon).toContain('google.com/s2/favicons');
    expect(icon).toContain(encodeURIComponent('https://finance.yahoo.com'));
  });

  it('treats legacy browser tool identifiers as website-backed', () => {
    const execution = {
      toolName: 'p1_custom',
      arguments: { toolName: 'browser_open' },
      metadata: {
        resolvedToolId: 'browser_open',
      },
      result: {
        _meta: {
          url: 'https://news.ycombinator.com/',
        },
      },
    } as any;

    expect(resolveToolDisplayName(execution)).toBe('Ycombinator');
    const icon = resolveToolAppIcon(execution);
    expect(icon).toContain('google.com/s2/favicons');
    expect(icon).toContain(encodeURIComponent('https://news.ycombinator.com'));
  });

  it('matches pending approvals by id or tool name', () => {
    // Executions should match pending approvals through multiple identifiers.
    const execution = { id: 'exec-123', toolName: 'p1_system_wait' } as any;
    expect(
      doesExecutionMatchPendingApproval(execution, { id: 'exec-123', status: 'pending' } as any)
    ).toBe(true);
    expect(
      doesExecutionMatchPendingApproval(execution, {
        id: 'pending-1',
        status: 'pending',
        tool: { name: 'system_wait' },
      } as any)
    ).toBe(true);
  });

  it('does not match unrelated pending p1_custom tools by gateway name alone', () => {
    const execution = {
      id: 'exec-chatgpt',
      toolName: 'p1_custom',
      metadata: { resolvedToolId: 'custom_web_chatgpt' },
      arguments: { x_aglit_tool_name: 'custom_web_chatgpt' },
    } as any;

    const pending = {
      id: 'pending-grok',
      status: 'pending',
      tool: {
        name: 'p1_custom',
        resolvedId: 'custom_web_grok',
        arguments: { x_aglit_tool_name: 'custom_web_grok' },
      },
    } as any;

    expect(doesExecutionMatchPendingApproval(execution, pending)).toBe(false);
  });

  it('matches pending approvals when pending tool name is specific but resolvedId is absent', () => {
    const execution = {
      id: 'exec-browser-click',
      toolName: 'p1_browser',
      metadata: { resolvedToolId: 'browser_click' },
      arguments: { action: 'click' },
    } as any;

    const pending = {
      id: 'pending-browser-click',
      status: 'pending',
      tool: {
        name: 'browser_click',
        arguments: { action: 'click' },
      },
    } as any;

    expect(doesExecutionMatchPendingApproval(execution, pending)).toBe(true);
  });

  it('matches pending approvals when execution ids are prefixed aliases of the same tool', () => {
    const execution = {
      id: 'exec-photos-1',
      toolName: 'mcp__aglit-myra-personalization__p1_photos',
      arguments: { action: 'get_recent_photos' },
    } as any;

    const pending = {
      id: 'pending-photos-1',
      status: 'pending',
      tool: {
        name: 'p1_photos',
        arguments: { action: 'get_recent_photos' },
      },
    } as any;

    expect(doesExecutionMatchPendingApproval(execution, pending)).toBe(true);
  });
});
