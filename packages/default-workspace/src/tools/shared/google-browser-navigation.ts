/** Current p1_browser.navigate contract used by Google OAuth recovery. */
export type GoogleBrowserNavigateRequest = {
  action: 'navigate';
  url: string;
  tabId?: string | number;
  browserType?: string;
  browserProfileId?: string;
  displayNumber?: number;
  openInBackground?: boolean;
};

export type GoogleBrowserNavigateResponse = {
  success: boolean;
  tabId?: string | number;
  targetTabId?: string | number;
  windowId?: string | number;
  url?: string;
  title?: string;
  appId?: string;
  capturePath?: string;
  screenshotPath?: string;
  error?: string;
};

const record = (value: unknown): Record<string, unknown> | undefined =>
  value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;

const identifier = (value: unknown): string | number | undefined =>
  typeof value === 'string' || (typeof value === 'number' && Number.isFinite(value))
    ? value
    : undefined;

export function parseGoogleBrowserNavigateResponse(value: unknown): GoogleBrowserNavigateResponse {
  const outer = record(value) ?? {};
  const payload =
    record(outer.returnValue) ??
    record(record(outer.structuredResponse)?.result) ??
    record(outer.result) ??
    outer;
  const target = record(payload.target) ?? {};
  const error =
    typeof payload.error === 'string'
      ? payload.error
      : typeof outer.error === 'string'
        ? outer.error
        : undefined;
  return {
    success: outer.success !== false && payload.success !== false && !error,
    tabId: identifier(payload.tabId) ?? identifier(target.tabId),
    targetTabId: identifier(payload.targetTabId),
    windowId: identifier(payload.windowId) ?? identifier(target.windowId),
    ...(typeof payload.url === 'string' ? { url: payload.url } : {}),
    ...(typeof payload.title === 'string' ? { title: payload.title } : {}),
    ...(typeof payload.appId === 'string' ? { appId: payload.appId } : {}),
    ...(typeof payload.capturePath === 'string' ? { capturePath: payload.capturePath } : {}),
    ...(typeof payload.screenshotPath === 'string'
      ? { screenshotPath: payload.screenshotPath }
      : {}),
    ...(error ? { error } : {}),
  };
}

/** Preserve the session-scoped proof returned by p1_browser.view. */
export function readGoogleBrowserProof(value: unknown): {
  screenshotPath?: string;
  sessionAssetUri?: string;
} {
  const outer = record(value) ?? {};
  const payload = record(outer.result) ?? outer;
  const structured = record(payload.structuredContent) ?? {};
  const view = structured.action === 'view' ? structured : {};
  const viewResult = record(view.result) ?? {};
  if (
    outer.isError === true ||
    payload.isError === true ||
    outer.success === false ||
    payload.success === false ||
    view.success === false
  )
    return {};
  const meta = record(payload._meta) ?? {};
  const text = (value: unknown) =>
    typeof value === 'string' && value.trim() ? value.trim() : undefined;
  const sessionAssetUri =
    text(viewResult.imageAssetUri) ??
    text(view.imageAssetUri) ??
    text(meta.imageAssetUri) ??
    text(payload.imageAssetUri) ??
    text(meta.sessionAssetUri) ??
    text(payload.sessionAssetUri);
  const screenshotPath =
    sessionAssetUri ??
    text(viewResult.localScreenshotPath) ??
    text(meta.screenshotPath) ??
    text(payload.screenshotPath);
  return {
    ...(screenshotPath ? { screenshotPath } : {}),
    ...(sessionAssetUri ? { sessionAssetUri } : {}),
  };
}
