import { memo } from 'react';

import { p1_browserTools, p1_desktopTools } from '../../../generated/tool-client';
import type { ToolPreviewFocusTarget } from './preview-focus-target';

export { type ToolPreviewFocusTarget, resolveToolPreviewFocusTarget } from './preview-focus-target';

export const focusToolPreviewTarget = async ({
  target,
  agentId,
  sessionId,
}: {
  target: ToolPreviewFocusTarget;
  agentId?: string;
  sessionId?: string;
}): Promise<void> => {
  const context = {
    agentId,
    sessionId,
    source: 'user' as const,
    userInitiated: true,
  };

  if (target.kind === 'browser-tab') {
    await p1_browserTools.browser(
      {
        action: 'switch_tab',
        tabId: target.tabId,
        ...(target.windowId != null ? { windowId: String(target.windowId) } : {}),
      },
      'UI: Focus exact browser tab from tool preview',
      context
    );
    return;
  }

  if (target.display != null) {
    await p1_desktopTools.desktop(
      {
        action: 'view',
        ...(target.appId ? { appId: target.appId } : {}),
        display: target.display,
        fast: true,
        visionMode: 'skip',
      },
      'UI: Focus exact desktop display from tool preview',
      context
    );
    return;
  }

  if (target.windowId == null) {
    return;
  }

  await p1_desktopTools.desktop(
    {
      action: 'focus',
      ...(target.appId ? { appId: target.appId } : {}),
      windowId: target.windowId,
    },
    'UI: Focus exact app or window from tool preview',
    context
  );
};

export const ToolPreviewFocusProvider = memo(
  ({
    children,
  }: {
    target: ToolPreviewFocusTarget | null;
    agentId?: string;
    sessionId?: string;
    children?: React.ReactNode;
  }) => children
);
ToolPreviewFocusProvider.displayName = 'ToolPreviewFocusProvider';
