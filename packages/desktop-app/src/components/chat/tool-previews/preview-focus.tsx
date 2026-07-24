import { createContext, memo, useCallback, useContext, useMemo, useState } from 'react';

import { Focus, LoaderCircle } from 'lucide-react';

import { p1_browserTools, p1_desktopTools } from '../../../generated/tool-client';
import { ToolPreviewHeaderActionProvider } from '../tools/components/ToolPreviewHeader';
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
      <ToolPreviewFocusContext.Provider value={value}>
        <ToolPreviewHeaderActionProvider value={target ? <ToolPreviewFocusButton /> : null}>
          {children}
        </ToolPreviewHeaderActionProvider>
      </ToolPreviewFocusContext.Provider>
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
      className="inline-flex h-5 shrink-0 items-center gap-1 rounded px-1.5 text-[10px] font-medium leading-none text-muted-foreground transition hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-wait disabled:opacity-60"
      aria-label="Focus preview target"
      title="Focus preview target"
      data-tool-preview-header-action="focus"
      disabled={previewFocus.isFocusing}
      onClick={event => {
        event.preventDefault();
        event.stopPropagation();
        void previewFocus.focus();
      }}
    >
      {previewFocus.isFocusing ? (
        <LoaderCircle className="h-3 w-3 animate-spin" />
      ) : (
        <Focus className="h-3 w-3" />
      )}
      <span>Focus</span>
    </button>
  );
});
ToolPreviewFocusButton.displayName = 'ToolPreviewFocusButton';
