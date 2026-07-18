import { createContext, memo, useCallback, useContext, useMemo, useState } from 'react';

import { Focus, LoaderCircle } from 'lucide-react';

import { p1_browserTools, p1_desktopTools } from '../../../generated/tool-client';
import type { ToolPreviewFocusTarget } from './preview-focus-target';

export { type ToolPreviewFocusTarget, resolveToolPreviewFocusTarget } from './preview-focus-target';

interface ToolPreviewFocusContextValue {
  focus: () => Promise<void>;
  isFocusing: boolean;
}

const ToolPreviewFocusContext = createContext<ToolPreviewFocusContextValue | null>(null);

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

  await p1_desktopTools.desktop(
    {
      action: 'focus',
      ...(target.appId ? { appId: target.appId } : {}),
      ...(target.windowId != null ? { windowId: target.windowId } : {}),
    },
    'UI: Focus exact app or window from tool preview',
    context
  );
};

export const ToolPreviewFocusProvider = memo(
  ({
    target,
    agentId,
    sessionId,
    children,
  }: {
    target: ToolPreviewFocusTarget | null;
    agentId?: string;
    sessionId?: string;
    children?: React.ReactNode;
  }) => {
    const [isFocusing, setIsFocusing] = useState(false);
    const focus = useCallback(async () => {
      if (!target || isFocusing) return;
      setIsFocusing(true);
      try {
        await focusToolPreviewTarget({ target, agentId, sessionId });
      } finally {
        setIsFocusing(false);
      }
    }, [agentId, isFocusing, sessionId, target]);
    const value = useMemo<ToolPreviewFocusContextValue | null>(
      () => (target ? { focus, isFocusing } : null),
      [focus, isFocusing, target]
    );

    return (
      <ToolPreviewFocusContext.Provider value={value}>{children}</ToolPreviewFocusContext.Provider>
    );
  }
);
ToolPreviewFocusProvider.displayName = 'ToolPreviewFocusProvider';

export const useToolPreviewFocus = (): ToolPreviewFocusContextValue | null =>
  useContext(ToolPreviewFocusContext);

export const ToolPreviewFocusButton = memo(() => {
  const previewFocus = useToolPreviewFocus();
  if (!previewFocus) return null;

  return (
    <button
      type="button"
      className="absolute right-0 top-0 z-10 inline-flex h-6 w-6 items-center justify-center rounded-md border border-border/70 bg-background/90 text-muted-foreground shadow-sm backdrop-blur transition hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-wait disabled:opacity-60"
      aria-label="Focus preview target"
      title="Focus preview target"
      disabled={previewFocus.isFocusing}
      onClick={event => {
        event.preventDefault();
        event.stopPropagation();
        void previewFocus.focus();
      }}
    >
      {previewFocus.isFocusing ? (
        <LoaderCircle className="h-3.5 w-3.5 animate-spin" />
      ) : (
        <Focus className="h-3.5 w-3.5" />
      )}
    </button>
  );
});
ToolPreviewFocusButton.displayName = 'ToolPreviewFocusButton';
