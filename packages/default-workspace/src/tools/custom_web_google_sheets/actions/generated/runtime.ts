import { parseGoogleBrowserNavigateResponse, type GoogleBrowserNavigateRequest } from '../../../shared/google-browser-navigation';
export type GoogleWorkspaceActionContext = {
  toolId: string;
  action: string;
  input: Record<string, unknown>;
};

export type GoogleWorkspaceActionResult = {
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

export const toNonEmptyString = (value: unknown): string | undefined => {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
};

export const toFiniteNumber = (value: unknown): number | undefined => {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return undefined;
    const parsed = Number(trimmed);
    if (Number.isFinite(parsed)) return parsed;
  }
  return undefined;
};

export const toBoolean = (value: unknown): boolean | undefined => {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'string') {
    const normalized = value.trim().toLowerCase();
    if (normalized === 'true' || normalized === '1' || normalized === 'yes') return true;
    if (normalized === 'false' || normalized === '0' || normalized === 'no') return false;
  }
  return undefined;
};

export const toTabId = (value: unknown): string | number | undefined => {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return Math.trunc(value);
  }
  const text = toNonEmptyString(value);
  if (!text) return undefined;
  if (/^\d+$/.test(text)) return Number(text);
  return text;
};

const urlHost = (value: unknown): string | undefined => {
  const text = toNonEmptyString(value);
  if (!text) return undefined;
  try {
    return new URL(text).hostname.toLowerCase();
  } catch {
    return undefined;
  }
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
  const out: string[] = [];

  for (const key of keys) {
    const value = input[key];
    if (Array.isArray(value)) {
      for (const entry of value) {
        const parsed = toNonEmptyString(entry);
        if (parsed) out.push(parsed);
      }
      continue;
    }
    const parsed = toNonEmptyString(value);
    if (parsed) out.push(parsed);
  }

  for (const key of csvKeys) {
    const parsed = toNonEmptyString(input[key]);
    if (!parsed) continue;
    for (const entry of parsed.split(/[;,]/)) {
      const value = entry.trim();
      if (value) out.push(value);
    }
  }

  return Array.from(new Set(out));
};

export const normalizeAccountIndex = (input: Record<string, unknown>): number => {
  const parsed = toFiniteNumber(input.accountIndex);
  if (parsed === undefined || !Number.isFinite(parsed)) return 0;
  return Math.max(0, Math.trunc(parsed));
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

const parsePayload = (value: any): any => {
  const raw = value?.returnValue ?? value?.structuredResponse?.result ?? value?.result ?? value;
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (
      (trimmed.startsWith('{') && trimmed.endsWith('}')) ||
      (trimmed.startsWith('[') && trimmed.endsWith(']'))
    ) {
      try {
        return JSON.parse(trimmed);
      } catch {
        return raw;
      }
    }
  }
  return raw;
};

const extractTargetHints = (payload: unknown): Partial<Target> => {
  if (!payload || typeof payload !== 'object') return {};

  const queue: unknown[] = [payload];
  const visited = new Set<unknown>();
  let scanned = 0;
  const maxScanned = 128;

  let foundTabId: string | number | undefined;
  let foundAppId: string | undefined;

  while (queue.length > 0 && scanned < maxScanned) {
    const current = queue.shift();
    if (!current || typeof current !== 'object') continue;
    if (visited.has(current)) continue;
    visited.add(current);
    scanned += 1;

    if (Array.isArray(current)) {
      for (const entry of current) queue.push(entry);
      continue;
    }

    const record = current as Record<string, unknown>;
    if (foundTabId === undefined) {
      foundTabId =
        toTabId(record.tabId) ?? toTabId(record.targetTabId) ?? toTabId(record.id) ?? undefined;
    }
    if (!foundAppId) {
      foundAppId = toNonEmptyString(record.appId) || toNonEmptyString(record.browserType);
    }

    if (foundTabId !== undefined && foundAppId) {
      break;
    }

    for (const value of Object.values(record)) {
      if (value && typeof value === 'object') {
        queue.push(value);
      }
    }
  }

  return {
    ...(foundTabId !== undefined ? { tabId: foundTabId } : {}),
    ...(foundAppId ? { appId: foundAppId } : {}),
  };
};

const extractTarget = (payload: any, fallback: Target): Target => {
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
  const request = {
    action: 'navigate',
    ...(target.tabId !== undefined ? { tabId: target.tabId } : {}),
    ...(overrides.browserType ? { browserType: overrides.browserType } : {}),
    ...(overrides.displayNumber !== undefined ? { displayNumber: overrides.displayNumber } : {}),
    url,
    openInBackground: true,
  } satisfies GoogleBrowserNavigateRequest;
  const result = parseGoogleBrowserNavigateResponse(await browserCall(
    runtime,
    request.action,
    request,
    `${reasonPrefix}: navigate`
  ));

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
  const script = `(() => ({ url: String(location.href || ''), title: String(document.title || '') }))()`;
  const result = await browserCall(
    runtime,
    'execute_javascript',
    {
      ...toTargetArgs(target),
      code: script,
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

const listTabs = async (
  runtime: RuntimeFns,
  target: Target,
  reasonPrefix: string
): Promise<Array<Record<string, unknown>>> => {
  const result = await browserCall(
    runtime,
    'list_tabs',
    {
      ...toTargetArgs(target),
      includeAllWindows: true,
    },
    `${reasonPrefix}: list tabs`,
    15_000
  ).catch(() => ({}));
  const payload = parsePayload(result);
  return Array.isArray(payload?.tabs)
    ? payload.tabs.filter((entry: unknown): entry is Record<string, unknown> =>
        Boolean(entry && typeof entry === 'object')
      )
    : [];
};

const pickPreferredTab = (
  tabs: Array<Record<string, unknown>>,
  target: Target,
  preferredUrl?: string
): Target => {
  const preferredHost = urlHost(preferredUrl);
  const exact = tabs.find(entry => {
    const entryTabId = toTabId(entry.tabId ?? entry.targetTabId ?? entry.id);
    return (
      target.tabId !== undefined &&
      entryTabId !== undefined &&
      String(entryTabId) === String(target.tabId)
    );
  });
  const activePreferred = tabs.find(
    entry =>
      (entry.active === true || entry.isActive === true) &&
      preferredHost &&
      urlHost(entry.url) === preferredHost
  );
  const anyPreferred = tabs.find(entry => preferredHost && urlHost(entry.url) === preferredHost);
  const chosen = exact ?? activePreferred ?? anyPreferred;
  if (!chosen) return target;
  return extractTarget(chosen, target);
};

export const waitForPageReady = async (
  runtime: RuntimeFns,
  target: Target,
  reasonPrefix: string,
  preferredUrl?: string,
  timeoutMs = 20_000
): Promise<{ target: Target; page: { url?: string; title?: string } }> => {
  const startedAt = Date.now();
  let currentTarget = target;

  while (Date.now() - startedAt < timeoutMs) {
    const tabs = await listTabs(runtime, currentTarget, reasonPrefix);
    currentTarget = pickPreferredTab(tabs, currentTarget, preferredUrl);
    const tabRecord =
      currentTarget.tabId !== undefined
        ? tabs.find(entry => {
            const entryTabId = toTabId(entry.tabId ?? entry.targetTabId ?? entry.id);
            return entryTabId !== undefined && String(entryTabId) === String(currentTarget.tabId);
          })
        : undefined;
    const tabUrl = toNonEmptyString(tabRecord?.url);
    const tabTitle = toNonEmptyString(tabRecord?.title);
    if (tabUrl || tabTitle) {
      return { target: currentTarget, page: { url: tabUrl, title: tabTitle } };
    }

    const page = await readPageInfo(runtime, currentTarget, reasonPrefix).catch(
      (): { url?: string; title?: string } => ({})
    );
    if (page.url || page.title) {
      return { target: currentTarget, page };
    }

    await runtime.sleep(750);
  }

  return { target: currentTarget, page: {} };
};

export const executeScript = async (
  runtime: RuntimeFns,
  target: Target,
  code: string,
  reason: string,
  timeoutMs = 15_000
): Promise<any> => {
  const result = await browserCall(
    runtime,
    'execute_javascript',
    {
      ...toTargetArgs(target),
      code,
      timeout: timeoutMs,
    },
    reason,
    Math.max(20_000, timeoutMs + 5_000)
  );
  return parsePayload(result);
};

export const clickElementByText = async (
  runtime: RuntimeFns,
  target: Target,
  phrases: string[],
  reasonPrefix: string
): Promise<{ clicked: boolean; label?: string }> => {
  const script = `(() => {
    const needles = ${JSON.stringify(phrases.map(phrase => phrase.toLowerCase()))};
    const normalize = (value) => String(value || '').replace(/\\s+/g, ' ').trim();
    const isVisible = (el) => {
      try {
        const rect = el.getBoundingClientRect();
        const style = window.getComputedStyle(el);
        return rect.width > 0 && rect.height > 0 && style.display !== 'none' && style.visibility !== 'hidden';
      } catch {
        return true;
      }
    };
    const nodes = Array.from(document.querySelectorAll('button, a, [role="button"], [role="link"], div, span'));
    for (const node of nodes) {
      if (!(node instanceof HTMLElement) || !isVisible(node)) continue;
      const text = normalize(node.innerText || node.textContent || node.getAttribute('aria-label') || '').toLowerCase();
      if (!text) continue;
      if (!needles.some(needle => text.includes(needle))) continue;
      const rect = node.getBoundingClientRect();
      return {
        found: true,
        x: Math.round(rect.left + rect.width / 2),
        y: Math.round(rect.top + rect.height / 2),
        viewportWidth: Math.max(window.innerWidth || 0, document.documentElement?.clientWidth || 0),
        viewportHeight: Math.max(window.innerHeight || 0, document.documentElement?.clientHeight || 0),
        label: normalize(node.innerText || node.textContent || node.getAttribute('aria-label') || '')
      };
    }
    return { found: false };
  })()`;

  const located = await executeScript(
    runtime,
    target,
    script,
    `${reasonPrefix}: locate click target`,
    8000
  );
  if (!located?.found) {
    return { clicked: false };
  }

  await browserCall(
    runtime,
    'click',
    {
      ...toTargetArgs(target),
      x: located.x,
      y: located.y,
      screenshotWidth: located.viewportWidth,
      screenshotHeight: located.viewportHeight,
      clickType: 'left',
    },
    `${reasonPrefix}: click target`
  );

  return { clicked: true, label: toNonEmptyString(located.label) };
};

export const focusFirstSelector = async (
  runtime: RuntimeFns,
  target: Target,
  selectors: string[],
  reasonPrefix: string
): Promise<{ focused: boolean; selector?: string }> => {
  const script = `(() => {
    const selectors = ${JSON.stringify(selectors)};
    const isVisible = (el) => {
      try {
        const rect = el.getBoundingClientRect();
        const style = window.getComputedStyle(el);
        return rect.width > 0 && rect.height > 0 && style.display !== 'none' && style.visibility !== 'hidden';
      } catch {
        return true;
      }
    };
    for (const selector of selectors) {
      const node = document.querySelector(selector);
      if (!(node instanceof HTMLElement) || !isVisible(node)) continue;
      try { node.scrollIntoView({ block: 'center', inline: 'center' }); } catch {}
      try { node.focus(); } catch {}
      const rect = node.getBoundingClientRect();
      return {
        found: true,
        selector,
        x: Math.round(rect.left + rect.width / 2),
        y: Math.round(rect.top + Math.min(Math.max(rect.height / 2, 8), 28)),
        viewportWidth: Math.max(window.innerWidth || 0, document.documentElement?.clientWidth || 0),
        viewportHeight: Math.max(window.innerHeight || 0, document.documentElement?.clientHeight || 0),
      };
    }
    return { found: false };
  })()`;

  const located = await executeScript(
    runtime,
    target,
    script,
    `${reasonPrefix}: locate selector`,
    10_000
  ).catch(() => ({}));

  if (!located?.found) {
    return { focused: false };
  }

  await browserCall(
    runtime,
    'click',
    {
      ...toTargetArgs(target),
      x: located.x,
      y: located.y,
      screenshotWidth: located.viewportWidth,
      screenshotHeight: located.viewportHeight,
      clickType: 'left',
    },
    `${reasonPrefix}: focus selector`
  ).catch(() => null);

  return {
    focused: true,
    selector: toNonEmptyString(located.selector),
  };
};

export const typeText = async (
  runtime: RuntimeFns,
  target: Target,
  text: string,
  reason: string,
  submitCommand: boolean,
  clearBeforeType = false
): Promise<void> => {
  await browserCall(
    runtime,
    'type_text',
    {
      ...toTargetArgs(target),
      text,
      submit_command: submitCommand,
      clear_before_type: clearBeforeType,
    },
    reason,
    90_000
  );
};

export const typeIntoSelectors = async (
  runtime: RuntimeFns,
  target: Target,
  selectors: string[],
  text: string,
  reasonPrefix: string,
  submitCommand: boolean,
  clearBeforeType = false
): Promise<{ typed: boolean; selector?: string }> => {
  const focused = await focusFirstSelector(runtime, target, selectors, reasonPrefix);
  if (!focused.focused) {
    try {
      await typeText(
        runtime,
        target,
        text,
        `${reasonPrefix}: direct type text`,
        submitCommand,
        clearBeforeType
      );
      return { typed: true, selector: 'direct_input' };
    } catch {
      return { typed: false };
    }
  }
  await typeText(
    runtime,
    target,
    text,
    `${reasonPrefix}: type text`,
    submitCommand,
    clearBeforeType
  );
  return {
    typed: true,
    selector: focused.selector,
  };
};

export const attachFiles = async (
  runtime: RuntimeFns,
  target: Target,
  files: string[],
  selector: string,
  reasonPrefix: string
): Promise<string[]> => {
  const uploaded: string[] = [];
  for (const filePath of files) {
    try {
      await browserCall(
        runtime,
        'select_file',
        {
          ...toTargetArgs(target),
          selector,
          filePath,
        },
        `${reasonPrefix}: attach file`,
        45_000
      );
      uploaded.push(filePath);
      await runtime.sleep(300);
    } catch {
      // Best-effort per file.
    }
  }
  return uploaded;
};

export const extractTextFromSelectors = async (
  runtime: RuntimeFns,
  target: Target,
  selectors: string[],
  reasonPrefix: string,
  maxChars = 2000
): Promise<string> => {
  const script = `(() => {
    const selectors = ${JSON.stringify(selectors)};
    const normalize = (value) => String(value || '').replace(/\\s+/g, ' ').trim();
    for (const selector of selectors) {
      const nodes = Array.from(document.querySelectorAll(selector));
      const node = nodes[nodes.length - 1];
      if (!node) continue;
      const text = normalize(node.textContent || '');
      if (text) return { text };
    }
    const fallback = normalize(document.body?.innerText || '');
    return { text: fallback.slice(0, ${Math.max(200, Math.trunc(maxChars))}) };
  })()`;
  const payload = await executeScript(
    runtime,
    target,
    script,
    `${reasonPrefix}: extract text`,
    8000
  ).catch(() => ({}));
  return toNonEmptyString(payload?.text) || '';
};

export const buildSuccessResult = (
  context: GoogleWorkspaceActionContext,
  appId: string,
  target: Target,
  fields: Partial<GoogleWorkspaceActionResult> = {}
): GoogleWorkspaceActionResult => ({
  success: true,
  action: context.action,
  tabId: target.tabId !== undefined ? String(target.tabId) : '',
  appId: target.appId || appId,
  ...fields,
});

export const buildFailureResult = (
  context: GoogleWorkspaceActionContext,
  appId: string,
  target: Target,
  message: string,
  fields: Partial<GoogleWorkspaceActionResult> = {}
): GoogleWorkspaceActionResult => ({
  success: false,
  action: context.action,
  error: message,
  tabId: target.tabId !== undefined ? String(target.tabId) : '',
  appId: target.appId || appId,
  ...fields,
});

export const accountChooserUrl = (continueUrl: string): string =>
  `https://accounts.google.com/AccountChooser?continue=${encodeURIComponent(continueUrl)}`;

export const runSimpleNavigation = async (
  context: GoogleWorkspaceActionContext,
  runtime: RuntimeFns,
  target: Target,
  appId: string,
  url: string,
  reasonPrefix: string,
  overrides: NavigationOverrides,
  waitMs: number,
  data?: Record<string, unknown>
): Promise<{ target: Target; result: GoogleWorkspaceActionResult }> => {
  const navigation = await navigateInBackground(runtime, target, url, reasonPrefix, overrides);
  let nextTarget: Target = {
    tabId: navigation.tabId,
    appId: navigation.appId,
  };
  await maybeSleep(runtime, waitMs);
  const ready = await waitForPageReady(runtime, nextTarget, reasonPrefix, url, 20_000);
  nextTarget = {
    tabId: ready.target.tabId,
    appId: ready.target.appId || nextTarget.appId,
  };
  const page = ready.page;

  return {
    target: nextTarget,
    result: buildSuccessResult(context, appId, nextTarget, {
      url: page.url || navigation.url || url,
      title: page.title || navigation.title,
      capturePath: navigation.capturePath,
      screenshotPath: navigation.screenshotPath,
      ...(data ? { data } : {}),
    }),
  };
};
