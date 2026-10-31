export type DesktopFocusSelector = {
  appId?: string;
  appName?: string;
  windowTitle?: string;
  windowId?: number;
};

const normalizeValue = (value: string | null | undefined): string | undefined => {
  if (typeof value !== 'string') {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
};

const pushUniqueSelector = (
  selectors: DesktopFocusSelector[],
  candidate: DesktopFocusSelector
): void => {
  if (
    candidate.appId == null &&
    candidate.appName == null &&
    candidate.windowTitle == null &&
    candidate.windowId == null
  ) {
    return;
  }
  const key = JSON.stringify(candidate);
  const existingKeys = new Set(selectors.map(selector => JSON.stringify(selector)));
  if (existingKeys.has(key)) {
    return;
  }
  selectors.push(candidate);
};

export const buildDesktopFocusSelectors = ({
  appId,
  appName,
  windowTitle,
  windowId,
}: {
  appId?: string | null;
  appName?: string | null;
  windowTitle?: string | null;
  windowId?: number | null;
}): DesktopFocusSelector[] => {
  const normalizedAppId = normalizeValue(appId);
  const normalizedAppName = normalizeValue(appName);
  const normalizedWindowTitle = normalizeValue(windowTitle);
  const normalizedWindowId = typeof windowId === 'number' ? windowId : undefined;

  const selectors: DesktopFocusSelector[] = [];

  pushUniqueSelector(selectors, {
    appId: normalizedAppId,
    appName: normalizedAppName,
    windowTitle: normalizedWindowTitle,
    windowId: normalizedWindowId,
  });
  pushUniqueSelector(selectors, {
    appId: normalizedAppId,
    windowId: normalizedWindowId,
    windowTitle: normalizedWindowTitle,
  });
  pushUniqueSelector(selectors, {
    appId: normalizedAppId,
    windowTitle: normalizedWindowTitle,
    appName: normalizedAppName,
  });
  pushUniqueSelector(selectors, {
    appId: normalizedAppId,
    windowTitle: normalizedWindowTitle,
  });
  pushUniqueSelector(selectors, {
    appId: normalizedAppId,
    appName: normalizedAppName,
  });
  pushUniqueSelector(selectors, {
    appId: normalizedAppId,
    windowId: normalizedWindowId,
  });
  pushUniqueSelector(selectors, { appId: normalizedAppId });
  pushUniqueSelector(selectors, {
    appName: normalizedAppName,
    windowTitle: normalizedWindowTitle,
  });
  pushUniqueSelector(selectors, { appName: normalizedAppName });
  pushUniqueSelector(selectors, { windowTitle: normalizedWindowTitle });

  return selectors;
};
