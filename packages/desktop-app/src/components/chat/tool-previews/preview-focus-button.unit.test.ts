import { describe, expect, it, jest } from '@jest/globals';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server.node';

import { validateGeneratedToolInput } from '../../../../api/src/services/tool/tool-input-schema-validation';

import { p1_browserTools, p1_desktopTools } from '../../../generated/tool-client';
import {
  focusLiveStreamPreviewTarget,
  focusToolPreviewTarget,
  ToolPreviewFocusProvider,
} from './preview-focus';

jest.mock('../../../generated/tool-client', () => ({
  p1_browserTools: { browser: jest.fn() },
  p1_desktopTools: { desktop: jest.fn() },
}));

describe('tool preview focus', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    (p1_browserTools.browser as jest.Mock).mockImplementation(async (args: Record<string, unknown>) => {
      const validation = validateGeneratedToolInput('p1_browser', args);
      if (!validation.ok) throw new Error(JSON.stringify(validation));
      return { success: true };
    });
    (p1_desktopTools.desktop as jest.Mock).mockResolvedValue({ success: true });
  });

  it('does not render a dedicated focus control', () => {
    const markup = renderToStaticMarkup(
      createElement(
        ToolPreviewFocusProvider,
        {
          target: { kind: 'browser-tab', tabId: 41, windowId: 1973 },
        },
        createElement('div', null, 'Preview')
      )
    );

    expect(markup).toBe('<div>Preview</div>');
    expect(markup).not.toContain('Focus preview target');
  });

  it('switches only the exact backend browser tab with explicit user context', async () => {
    await focusToolPreviewTarget({
      target: { kind: 'browser-tab', tabId: 41, windowId: 1973 },
      agentId: 'agent-1',
      sessionId: 'session-1',
    });

    expect(p1_browserTools.browser).toHaveBeenCalledWith(
      { action: 'switch_tab', tabId: 41, focus_window: true },
      'UI: Focus exact browser tab from tool preview',
      {
        agentId: 'agent-1',
        sessionId: 'session-1',
        source: 'user',
        userInitiated: true,
        hiddenFromConversation: true,
        userHidden: true,
      }
    );
    expect(p1_desktopTools.desktop).not.toHaveBeenCalled();
  });

  it('focuses only the exact backend app and window with explicit user context', async () => {
    await focusToolPreviewTarget({
      target: { kind: 'desktop-target', appId: 'com.apple.Preview', windowId: 1736 },
    });

    expect(p1_desktopTools.desktop).toHaveBeenCalledWith(
      { action: 'focus', appId: 'com.apple.Preview', windowId: 1736 },
      'UI: Focus exact app or window from tool preview',
      {
        agentId: undefined,
        sessionId: undefined,
        source: 'user',
        userInitiated: true,
        hiddenFromConversation: true,
        userHidden: true,
      }
    );
  });

  it('switches a live browser thumbnail using the stream tab and workspace', async () => {
    await expect(
      focusLiveStreamPreviewTarget({
        stream: {
          streamId: '41',
          appId: 'com.google.Chrome',
          type: 'browser',
          tabId: '41',
          windowId: '1973',
          sessionId: 'session-1',
          agentId: 'agent-1',
        } as any,
        workspaceId: 'workspace-1',
      })
    ).resolves.toBe(true);

    expect(p1_browserTools.browser).toHaveBeenCalledWith(
      { action: 'switch_tab', tabId: 41, focus_window: true },
      'UI: Focus exact browser tab from live stream thumbnail',
      {
        agentId: 'agent-1',
        sessionId: 'session-1',
        workspaceId: 'workspace-1',
        source: 'user',
        userInitiated: true,
        hiddenFromConversation: true,
        userHidden: true,
      }
    );
    expect(p1_desktopTools.desktop).not.toHaveBeenCalled();
  });

  it('focuses a legacy Chrome app stream through its explicit extension tab ID', async () => {
    await expect(
      focusLiveStreamPreviewTarget({
        stream: {
          streamId: '694815873',
          appId: 'com.google.Chrome',
          type: 'app',
          tabId: '694815873',
          windowId: '694815649',
          windowName: 'Mike | Aglit product owner and engineering manager',
          sessionId: 'session-1',
          agentId: 'agent-1',
        } as any,
        deviceId: 'mike',
      })
    ).resolves.toBe(true);

    expect(p1_browserTools.browser).toHaveBeenCalledWith(
      {
        action: 'switch_tab',
        tabId: 694815873,
        focus_window: true,
      },
      'UI: Focus exact browser tab from live stream thumbnail',
      expect.objectContaining({ deviceId: 'mike', sessionId: 'session-1' })
    );
    expect(p1_desktopTools.desktop).not.toHaveBeenCalled();
  });

  it('also raises a native browser window id after switching the tab', async () => {
    await expect(
      focusLiveStreamPreviewTarget({
        stream: {
          streamId: '41',
          appId: 'com.google.Chrome',
          type: 'browser',
          tabId: '41',
          windowId: 'window:1736',
          windowName: 'Inbox',
          sessionId: 'session-1',
          agentId: 'agent-1',
        } as any,
        workspaceId: 'workspace-1',
      })
    ).resolves.toBe(true);

    expect(p1_desktopTools.desktop).toHaveBeenCalledWith(
      {
        action: 'focus',
        windowId: 1736,
        appId: 'com.google.Chrome',
      },
      'UI: Bring browser window to the front from live stream thumbnail',
      {
        agentId: 'agent-1',
        sessionId: 'session-1',
        workspaceId: 'workspace-1',
        source: 'user',
        userInitiated: true,
        hiddenFromConversation: true,
        userHidden: true,
      }
    );
  });

  it('rejects a failed browser activation wrapped as a successful legacy tool response', async () => {
    (p1_browserTools.browser as jest.Mock).mockResolvedValue({
      success: true,
      data: { success: false },
    });
    await expect(
      focusLiveStreamPreviewTarget({
        stream: {
          streamId: '41',
          appId: 'com.google.Chrome',
          type: 'browser',
          tabId: '41',
          windowId: 'window:1736',
          sessionId: 'session-1',
          agentId: 'agent-1',
        } as any,
      })
    ).rejects.toThrow('could not be focused');
    expect(p1_desktopTools.desktop).not.toHaveBeenCalled();
  });

  it('focuses a live app thumbnail using the numeric window id', async () => {
    await expect(
      focusLiveStreamPreviewTarget({
        stream: {
          streamId: 'finder-1',
          appId: 'com.apple.finder',
          type: 'app',
          windowId: 'window:1736',
          sessionId: 'session-1',
          agentId: 'agent-1',
        } as any,
        workspaceId: 'workspace-1',
      })
    ).resolves.toBe(true);

    expect(p1_desktopTools.desktop).toHaveBeenCalledWith(
      { action: 'focus', windowId: 1736, appId: 'com.apple.finder' },
      'UI: Focus exact app or window from live stream thumbnail',
      {
        agentId: 'agent-1',
        sessionId: 'session-1',
        workspaceId: 'workspace-1',
        source: 'user',
        userInitiated: true,
        hiddenFromConversation: true,
        userHidden: true,
      }
    );
  });

  it('focuses an exact app window without constraining it to the thumbnail’s stale title', async () => {
    await expect(
      focusLiveStreamPreviewTarget({
        stream: {
          streamId: 'notes-1',
          appId: 'com.apple.Notes',
          type: 'app',
          windowId: 2211,
          windowName: 'Meeting notes',
          sessionId: 'session-1',
          agentId: 'agent-1',
        } as any,
        workspaceId: 'workspace-1',
      })
    ).resolves.toBe(true);

    expect(p1_desktopTools.desktop).toHaveBeenCalledWith(
      {
        action: 'focus',
        windowId: 2211,
        appId: 'com.apple.Notes',
      },
      'UI: Focus exact app or window from live stream thumbnail',
      {
        agentId: 'agent-1',
        sessionId: 'session-1',
        workspaceId: 'workspace-1',
        source: 'user',
        userInitiated: true,
        hiddenFromConversation: true,
        userHidden: true,
      }
    );
  });
});

it('routes participant focus through the source device and workspace', async () => {
  await focusToolPreviewTarget({
    target: { kind: 'browser-tab', tabId: 123 },
    agentId: 'employee',
    sessionId: 'employee-session',
    workspaceId: 'workspace',
    deviceId: 'employee-device',
  });
  expect(p1_browserTools.browser).toHaveBeenLastCalledWith(
    expect.objectContaining({ action: 'switch_tab', tabId: 123 }),
    expect.any(String),
    expect.objectContaining({
      agentId: 'employee',
      sessionId: 'employee-session',
      workspaceId: 'workspace',
      deviceId: 'employee-device',
    })
  );
});
