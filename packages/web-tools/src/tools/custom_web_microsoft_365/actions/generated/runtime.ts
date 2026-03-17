export type Microsoft365ActionContext = {
  toolId: string;
  action: string;
  input: Record<string, unknown>;
};

export type Microsoft365ActionResult = {
  success: boolean;
  action: string;
  url?: string;
  title?: string;
  tabId?: string;
  appId?: string;
  capturePath?: string;
  screenshotPath?: string;
  data?: Record<string, unknown>;
  debugHint?: string;
  needsUserAction?: boolean;
  reason?: string;
  ready?: boolean;
  browserFallbackHint?: string;
  nextStepHint?: string;
  error?: string;
};

type RuntimeFns = {
  runTool: (request: {
    toolName: string;
    args: Record<string, unknown>;
    reason: string;
    timeoutMs?: number;
    hiddenFromConversation?: boolean;
  }) => Promise<unknown>;
  unwrapToolResult: (response: unknown) => any;
  sleep: (ms: number) => Promise<void>;
};

type Target = {
  tabId?: string | number;
  appId?: string;
};

type NavigationOverrides = {
  browserType?: string;
  displayNumber?: number;
};

type NavigationResult = Target & {
  url?: string;
  title?: string;
  capturePath?: string;
  screenshotPath?: string;
};

export const MICROSOFT_LOGIN_URL = 'https://login.microsoftonline.com/';

export const toNonEmptyString = (value: unknown): string | undefined => {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
};

const toFiniteNumber = (value: unknown): number | undefined => {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return undefined;
    const parsed = Number(trimmed);
    if (Number.isFinite(parsed)) return parsed;
  }
  return undefined;
};

const toBoolean = (value: unknown): boolean | undefined => {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'string') {
    const normalized = value.trim().toLowerCase();
    if (normalized === 'true' || normalized === '1' || normalized === 'yes') return true;
    if (normalized === 'false' || normalized === '0' || normalized === 'no') return false;
  }
  return undefined;
};

const toTabId = (value: unknown): string | number | undefined => {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return Math.trunc(value);
  }
  const text = toNonEmptyString(value);
  if (!text) return undefined;
  return /^\d+$/.test(text) ? Number(text) : text;
};

export const readString = (input: Record<string, unknown>, keys: string[]): string | undefined => {
  for (const key of keys) {
    const value = toNonEmptyString(input[key]);
    if (value) return value;
  }
  return undefined;
};

export const readStringArray = (
  input: Record<string, unknown>,
  keys: string[],
  csvKeys: string[] = []
): string[] => {
  const values: string[] = [];
  for (const key of keys) {
    const raw = input[key];
    if (Array.isArray(raw)) {
      for (const entry of raw) {
        const text = toNonEmptyString(entry);
        if (text) values.push(text);
      }
      continue;
    }
    const single = toNonEmptyString(raw);
    if (single) values.push(single);
  }
  for (const key of csvKeys) {
    const csv = toNonEmptyString(input[key]);
    if (!csv) continue;
    for (const entry of csv.split(/[;,]/)) {
      const trimmed = entry.trim();
      if (trimmed) values.push(trimmed);
    }
  }
  return Array.from(new Set(values));
};

export const parseWaitMs = (
  input: Record<string, unknown>,
  fallbackMs = 1200,
  maxMs = 10_000
): number => {
  const parsed = toFiniteNumber(input.waitMs);
  if (parsed === undefined || parsed < 0) return fallbackMs;
  return Math.min(maxMs, Math.trunc(parsed));
};

export const resolveTargetFromInput = (input: Record<string, unknown>): Target => ({
  tabId: toTabId(input.tabId),
});

export const resolveNavigationOverrides = (
  input: Record<string, unknown>
): NavigationOverrides => ({
  browserType: toNonEmptyString(input.browserType),
  displayNumber: toFiniteNumber(input.displayNumber),
});

const toTargetArgs = (target: Target): Record<string, unknown> => ({
  ...(target.tabId !== undefined ? { tabId: target.tabId } : {}),
});

const parsePayload = (value: any): any =>
  value?.returnValue ?? value?.structuredResponse?.result ?? value?.result ?? value;

const extractTargetHints = (payload: unknown): Partial<Target> => {
  if (!payload || typeof payload !== 'object') return {};
  const queue: unknown[] = [payload];
  const visited = new Set<unknown>();
  while (queue.length > 0) {
    const current = queue.shift();
    if (!current || typeof current !== 'object' || visited.has(current)) continue;
    visited.add(current);
    if (Array.isArray(current)) {
      for (const entry of current) queue.push(entry);
      continue;
    }
    const record = current as Record<string, unknown>;
    const tabId = toTabId(record.tabId) ?? toTabId(record.targetTabId);
    const appId = toNonEmptyString(record.appId) || toNonEmptyString(record.browserType);
    if (tabId !== undefined || appId) {
      return {
        ...(tabId !== undefined ? { tabId } : {}),
        ...(appId ? { appId } : {}),
      };
    }
    for (const value of Object.values(record)) {
      if (value && typeof value === 'object') queue.push(value);
    }
  }
  return {};
};

const extractTarget = (payload: unknown, fallback: Target): Target => {
  const hints = extractTargetHints(payload);
  return {
    tabId: hints.tabId ?? fallback.tabId,
    appId: hints.appId || fallback.appId,
  };
};

export const browserCall = async (
  runtime: RuntimeFns,
  action: string,
  args: Record<string, unknown>,
  reason: string,
  timeoutMs = 30_000
): Promise<any> => {
  const response = await runtime.runTool({
    toolName: 'p1_browser',
    args: { action, ...args },
    reason,
    timeoutMs,
    hiddenFromConversation: true,
  });
  return runtime.unwrapToolResult(response) || {};
};

export const navigateInBackground = async (
  runtime: RuntimeFns,
  target: Target,
  url: string,
  reasonPrefix: string,
  overrides: NavigationOverrides
): Promise<NavigationResult> => {
  const result = await browserCall(
    runtime,
    'navigate',
    {
      ...toTargetArgs(target),
      ...(overrides.browserType ? { browserType: overrides.browserType } : {}),
      ...(overrides.displayNumber !== undefined ? { displayNumber: overrides.displayNumber } : {}),
      url,
      openInBackground: true,
      background: true,
      active: false,
      ...(target.tabId === undefined ? { openInNewTab: true } : {}),
    },
    `${reasonPrefix}: navigate`
  );
  const nextTarget = extractTarget(result, target);
  return {
    ...nextTarget,
    url: toNonEmptyString(result?.url),
    title: toNonEmptyString(result?.title),
    capturePath: toNonEmptyString(result?.capturePath),
    screenshotPath: toNonEmptyString(result?.screenshotPath),
  };
};

export const maybeSleep = async (runtime: RuntimeFns, waitMs: number): Promise<void> => {
  if (waitMs > 0) {
    await runtime.sleep(waitMs);
  }
};

export const readPageInfo = async (
  runtime: RuntimeFns,
  target: Target,
  reasonPrefix: string
): Promise<{ url?: string; title?: string }> => {
  const result = await browserCall(
    runtime,
    'execute_javascript',
    {
      ...toTargetArgs(target),
      code: `(() => ({ url: String(location.href || ''), title: String(document.title || '') }))()`,
      timeout: 8000,
    },
    `${reasonPrefix}: read page info`,
    20_000
  ).catch(() => ({}));
  const payload = parsePayload(result);
  return {
    url: toNonEmptyString(payload?.url),
    title: toNonEmptyString(payload?.title),
  };
};

export const buildSuccessResult = (
  context: Microsoft365ActionContext,
  target: Target,
  fields: Partial<Microsoft365ActionResult> = {}
): Microsoft365ActionResult => ({
  success: true,
  action: context.action,
  tabId: target.tabId !== undefined ? String(target.tabId) : '',
  appId: target.appId || 'microsoft_365',
  ...fields,
});

export const buildFailureResult = (
  context: Microsoft365ActionContext,
  target: Target,
  message: string,
  fields: Partial<Microsoft365ActionResult> = {}
): Microsoft365ActionResult => ({
  success: false,
  action: context.action,
  error: message,
  tabId: target.tabId !== undefined ? String(target.tabId) : '',
  appId: target.appId || 'microsoft_365',
  ...fields,
});

export const buildOauthRequiredResult = (
  context: Microsoft365ActionContext,
  target: Target,
  authUrl: string,
  guidance: string
): Microsoft365ActionResult =>
  buildFailureResult(context, target, 'oauth_required', {
    needsUserAction: true,
    reason: 'oauth_required',
    ready: false,
    url: authUrl,
    browserFallbackHint: guidance,
    nextStepHint: guidance,
    debugHint: guidance,
    data: {
      authUrl,
      oauthPopupGuidance: guidance,
    },
  });

export const buildAdminConsentRequiredResult = (
  context: Microsoft365ActionContext,
  target: Target,
  authUrl: string,
  guidance: string
): Microsoft365ActionResult =>
  buildFailureResult(context, target, 'admin_approval_required', {
    needsUserAction: true,
    reason: 'admin_action_required',
    ready: false,
    url: authUrl,
    browserFallbackHint: guidance,
    nextStepHint: guidance,
    debugHint: guidance,
    data: {
      authUrl,
      adminConsentGuidance: guidance,
    },
  });

export const runSimpleNavigation = async (
  context: Microsoft365ActionContext,
  runtime: RuntimeFns,
  target: Target,
  url: string,
  reasonPrefix: string,
  overrides: NavigationOverrides,
  waitMs: number,
  data?: Record<string, unknown>
): Promise<{ target: Target; result: Microsoft365ActionResult }> => {
  const navigation = await navigateInBackground(runtime, target, url, reasonPrefix, overrides);
  const nextTarget: Target = {
    tabId: navigation.tabId,
    appId: navigation.appId || 'microsoft_365',
  };
  await maybeSleep(runtime, waitMs);
  const page = await readPageInfo(runtime, nextTarget, reasonPrefix).catch(
    (): { url?: string; title?: string } => ({})
  );
  return {
    target: nextTarget,
    result: buildSuccessResult(context, nextTarget, {
      url: page.url || navigation.url || url,
      title: page.title || navigation.title,
      capturePath: navigation.capturePath,
      screenshotPath: navigation.screenshotPath,
      ...(data ? { data } : {}),
    }),
  };
};

export const readBoolean = (input: Record<string, unknown>, key: string): boolean | undefined =>
  toBoolean(input[key]);
