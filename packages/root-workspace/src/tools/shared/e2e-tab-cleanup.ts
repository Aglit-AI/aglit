type BrowserTabSnapshot = {
  tabId?: number;
  tabIndex?: number;
  url?: string;
  title?: string;
  active?: boolean;
};

type BrowserToolHarness = {
  executeTool: (...args: any[]) => Promise<unknown>;
};

export type BrowserTabCleanupTracker = {
  touchedWindowIds: Set<string>;
  touchedTabIdsByWindowId: Map<string, Set<number>>;
  touchedTabIds: Set<number>;
};

export const createBrowserTabCleanupTracker = (): BrowserTabCleanupTracker => ({
  touchedWindowIds: new Set<string>(),
  touchedTabIdsByWindowId: new Map<string, Set<number>>(),
  touchedTabIds: new Set<number>(),
});

const ensureNumericTabId = (value: unknown): number | undefined => {
  if (typeof value === 'number' && Number.isFinite(value)) {
    const normalized = Math.trunc(value);
    return normalized >= 0 ? normalized : undefined;
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed || !/^\d+$/.test(trimmed)) return undefined;
    const parsed = Number(trimmed);
    return Number.isFinite(parsed) ? parsed : undefined;
  }
  return undefined;
};

export const trackBrowserResult = (tracker: BrowserTabCleanupTracker, result: unknown): void => {
  if (!result || typeof result !== 'object') return;

  let windowId: string | undefined;
  let tabId: number | undefined;
  const queue: unknown[] = [result];
  const visited = new Set<unknown>();
  let scanned = 0;

  while (queue.length > 0 && scanned < 96) {
    const current = queue.shift();
    if (!current || typeof current !== 'object') continue;
    if (visited.has(current)) continue;
    visited.add(current);
    scanned += 1;

    if (Array.isArray(current)) {
      for (const entry of current) {
        queue.push(entry);
      }
      continue;
    }

    const candidate = current as Record<string, unknown>;
    if (!windowId) {
      const windowValue = candidate.windowId;
      if (typeof windowValue === 'string' && windowValue.trim().length > 0) {
        windowId = windowValue.trim();
      }
    }
    if (tabId === undefined) {
      tabId = ensureNumericTabId(candidate.tabId);
    }
    if (windowId && tabId !== undefined) {
      break;
    }

    for (const value of Object.values(candidate)) {
      if (value && typeof value === 'object') {
        queue.push(value);
      }
    }
  }

  if (tabId !== undefined) {
    tracker.touchedTabIds.add(tabId);
  }
  if (!windowId) return;

  tracker.touchedWindowIds.add(windowId);
  if (tabId === undefined) return;

  const existing = tracker.touchedTabIdsByWindowId.get(windowId) ?? new Set<number>();
  existing.add(tabId);
  tracker.touchedTabIdsByWindowId.set(windowId, existing);
};

const extractTabsFromListResult = (result: unknown): BrowserTabSnapshot[] => {
  if (!result || typeof result !== 'object') return [];
  const record = result as Record<string, any>;
  const rawResult = record.rawResult as Record<string, any> | undefined;
  const meta = rawResult?._meta as Record<string, any> | undefined;

  let tabsRaw: unknown[] = [];
  const candidateArrays: unknown[] = [
    meta?.tabs,
    meta?.result?.tabs,
    rawResult?.tabs,
    rawResult?.result?.tabs,
    rawResult?.structuredResponse?.tabs,
  ];
  for (const candidate of candidateArrays) {
    if (Array.isArray(candidate)) {
      tabsRaw = candidate;
      break;
    }
  }

  if (!tabsRaw.length && typeof record.response === 'string') {
    const responseText = String(record.response).trim();
    if (responseText) {
      try {
        const parsed = JSON.parse(responseText);
        if (Array.isArray((parsed as any)?.tabs)) {
          tabsRaw = (parsed as any).tabs;
        } else if (Array.isArray((parsed as any)?.result?.tabs)) {
          tabsRaw = (parsed as any).result.tabs;
        }
      } catch {
        // ignore parse failures
      }
    }
  }

  return tabsRaw
    .filter((tab: unknown) => tab && typeof tab === 'object')
    .map((tab: any) => ({
      tabId: ensureNumericTabId(tab.tabId),
      tabIndex:
        typeof tab.index === 'number' && Number.isFinite(tab.index)
          ? Math.trunc(tab.index)
          : undefined,
      url: typeof tab.url === 'string' ? tab.url : undefined,
      title: typeof tab.title === 'string' ? tab.title : undefined,
      active: tab.active === true,
    }));
};

const isBlankTabUrl = (url: string | undefined): boolean => {
  if (typeof url !== 'string') return false;
  const normalized = url.trim().toLowerCase();
  return normalized === 'about:blank' || normalized.startsWith('about:blank#');
};

const listTabs = async (
  harness: BrowserToolHarness,
  employeeId: string,
  sessionId: string | undefined,
  windowId: string
): Promise<BrowserTabSnapshot[]> => {
  try {
    const result = await harness.executeTool(
      'p1_codex_browser',
      { action: 'list_tabs', windowId },
      employeeId,
      {
        timeout: 15_000,
        sessionId,
        reason: `List tabs for e2e cleanup (${windowId})`,
      }
    );
    return extractTabsFromListResult(result);
  } catch {
    return [];
  }
};

const closeTab = async (
  harness: BrowserToolHarness,
  employeeId: string,
  sessionId: string | undefined,
  windowId: string | undefined,
  tab: BrowserTabSnapshot
): Promise<void> => {
  const closeArgs =
    typeof tab.tabId === 'number'
      ? {
          action: 'close_tab',
          ...(windowId ? { windowId } : {}),
          tabId: tab.tabId,
        }
      : typeof tab.tabIndex === 'number'
        ? {
            action: 'close_tab',
            ...(windowId ? { windowId } : {}),
            tabIndex: tab.tabIndex,
          }
        : null;
  if (!closeArgs) return;

  try {
    await harness.executeTool('p1_codex_browser', closeArgs, employeeId, {
      timeout: 8_000,
      sessionId,
      reason: `Close e2e browser tab (${windowId || `tabId:${tab.tabId ?? 'unknown'}`})`,
    });
  } catch {
    // best-effort cleanup
  }
};

export const cleanupTrackedBrowserTabs = async (params: {
  harness: BrowserToolHarness;
  tracker: BrowserTabCleanupTracker;
  employeeId: string;
  sessionId?: string;
}): Promise<void> => {
  const { harness, tracker, employeeId, sessionId } = params;
  const closedTabIds = new Set<number>();

  for (const windowId of tracker.touchedWindowIds) {
    const tabs = await listTabs(harness, employeeId, sessionId, windowId);
    const observedTabIds = tracker.touchedTabIdsByWindowId.get(windowId);
    let tabsToClose: BrowserTabSnapshot[] = [];
    if (tabs.length > 0 && observedTabIds && observedTabIds.size) {
      tabsToClose = tabs.filter(
        tab => typeof tab.tabId === 'number' && observedTabIds.has(tab.tabId)
      );
    }
    if (tabs.length > 0 && !tabsToClose.length && tabs.length === 1) {
      tabsToClose = [tabs[0]];
    }
    if (!tabs.length && observedTabIds && observedTabIds.size) {
      tabsToClose = Array.from(observedTabIds).map(tabId => ({ tabId }));
    }

    if (tabs.length > 0) {
      const blankSideEffectTabs = tabs.filter(tab => {
        if (typeof tab.tabId !== 'number') return false;
        if (observedTabIds?.has(tab.tabId)) return false;
        if (tab.active === true) return false;
        return isBlankTabUrl(tab.url);
      });
      if (blankSideEffectTabs.length > 0) {
        tabsToClose = tabsToClose.concat(blankSideEffectTabs);
      }
    }

    const seenCloseKeys = new Set<string>();
    for (const tab of tabsToClose) {
      const closeKey =
        typeof tab.tabId === 'number' ? `tab:${tab.tabId}` : `idx:${tab.tabIndex ?? 'unknown'}`;
      if (seenCloseKeys.has(closeKey)) {
        continue;
      }
      seenCloseKeys.add(closeKey);
      await closeTab(harness, employeeId, sessionId, windowId, tab);
      if (typeof tab.tabId === 'number') {
        closedTabIds.add(tab.tabId);
      }
    }
  }

  for (const tabId of tracker.touchedTabIds) {
    if (closedTabIds.has(tabId)) continue;
    await closeTab(harness, employeeId, sessionId, undefined, { tabId });
  }
};
