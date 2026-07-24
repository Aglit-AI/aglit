import { describe, expect, it, jest } from '@jest/globals';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server.node';

import { p1_browserTools, p1_desktopTools } from '../../../generated/tool-client';
import {
  focusToolPreviewTarget,
  ToolPreviewFocusButton,
  ToolPreviewFocusProvider,
} from './preview-focus';

jest.mock('../../../generated/tool-client', () => ({
  p1_browserTools: { browser: jest.fn() },
  p1_desktopTools: { desktop: jest.fn() },
}));

describe('ToolPreviewFocusButton', () => {
  it('renders a consistent in-flow control for an exact backend target', () => {
    const markup = renderToStaticMarkup(
      createElement(
        ToolPreviewFocusProvider,
        {
          target: { kind: 'browser-tab', tabId: 41, windowId: 1973 },
        },
        createElement(ToolPreviewFocusButton)
      )
    );

    expect(markup).toContain('aria-label="Focus preview target"');
    expect(markup).toContain('data-tool-preview-header-action="focus"');
    expect(markup).not.toMatch(/\babsolute\b|\btop-\d|\bright-\d/);
  });

  it('switches only the exact backend browser tab with explicit user context', async () => {
    await focusToolPreviewTarget({
      target: { kind: 'browser-tab', tabId: 41, windowId: 1973 },
      agentId: 'agent-1',
      sessionId: 'session-1',
    });

    expect(p1_browserTools.browser).toHaveBeenCalledWith(
      { action: 'switch_tab', tabId: 41, windowId: '1973' },
      'UI: Focus exact browser tab from tool preview',
      {
        agentId: 'agent-1',
        sessionId: 'session-1',
        source: 'user',
        userInitiated: true,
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
      }
    );
  });
});
