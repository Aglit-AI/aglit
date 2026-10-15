import { resolveToolInput } from './generated/args.js';
import { runTool, sleep, unwrapToolResult, finalizeWebToolOutput } from './generated/runtime.js';

export type WebsiteToolConfig = {
  toolId: string;
  siteName: string;
  website?: string;
  baseUrl?: string;
};

type WebsiteToolInput = {
  url?: string;
  baseUrl?: string;
  website?: string;
  path?: string;
  windowId?: string;
  tabId?: number | string;
  browserType?: string;
  displayNumber?: number;
  javascript?: string;
  waitMs?: number;
  skipInspect?: boolean;
};

const normalizeTabId = (value: unknown): number | string | undefined => {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return Math.trunc(value);
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return undefined;
    return /^\d+$/.test(trimmed) ? Number(trimmed) : trimmed;
  }
  return undefined;
};

const DEFAULT_INSPECT_SCRIPT = `(() => {
  const normalize = value => (value || '').toString().trim().replace(/\s+/g, ' ');
  const take = (list, limit) => list.slice(0, limit);

  const links = take(Array.from(document.querySelectorAll('a[href]')), 25).map(el => ({
    text: normalize(el.getAttribute('aria-label') || el.textContent),
    href: el.href,
  }));

  const buttons = take(
    Array.from(document.querySelectorAll('button,[role="button"],input[type="button"],input[type="submit"]')),
    25
  ).map(el => ({
    text: normalize(el.getAttribute('aria-label') || el.textContent || el.getAttribute('value')),
    tag: el.tagName.toLowerCase(),
  }));

  return {
    title: document.title,
    url: location.href,
    hostname: location.hostname,
    readyState: document.readyState,
    links,
    buttons,
  };
})()`;

const resolveWebsiteInput = (raw: Record<string, unknown>): WebsiteToolInput => ({
  url: typeof raw.url === 'string' ? raw.url : undefined,
  baseUrl: typeof raw.baseUrl === 'string' ? raw.baseUrl : undefined,
  website: typeof raw.website === 'string' ? raw.website : undefined,
  path: typeof raw.path === 'string' ? raw.path : undefined,
  windowId: typeof raw.windowId === 'string' ? raw.windowId : undefined,
  tabId: normalizeTabId(raw.tabId),
  browserType: typeof raw.browserType === 'string' ? raw.browserType : undefined,
  displayNumber:
    typeof raw.displayNumber === 'number' && Number.isFinite(raw.displayNumber)
      ? raw.displayNumber
      : undefined,
  javascript: typeof raw.javascript === 'string' ? raw.javascript : undefined,
  waitMs: typeof raw.waitMs === 'number' && Number.isFinite(raw.waitMs) ? raw.waitMs : undefined,
  skipInspect: typeof raw.skipInspect === 'boolean' ? raw.skipInspect : undefined,
});

const joinUrl = (baseUrl: string, path?: string): string => {
  if (!path) return baseUrl;
  const normalizedBase = baseUrl.endsWith('/') ? baseUrl.slice(0, -1) : baseUrl;
  const normalizedPath = path.startsWith('/') ? path : `/${path}`;
  return `${normalizedBase}${normalizedPath}`;
};

const resolveTargetUrl = (config: WebsiteToolConfig, input: WebsiteToolInput): string => {
  if (input.url) return input.url;
  const baseUrl =
    input.baseUrl || config.baseUrl || (config.website ? `https://${config.website}` : '');
  if (!baseUrl) {
    throw new Error('No baseUrl or website available to build the target URL.');
  }
  return joinUrl(baseUrl, input.path);
};

const resolveWebsiteLabel = (
  config: WebsiteToolConfig,
  input: WebsiteToolInput,
  url: string
): string => {
  if (input.website) return input.website;
  if (config.website) return config.website;
  try {
    return new URL(url).hostname;
  } catch {
    return url;
  }
};

export async function runWebsiteTool(config: WebsiteToolConfig): Promise<void> {
  const rawInput = resolveToolInput();
  const input = resolveWebsiteInput(rawInput);

  const targetUrl = resolveTargetUrl(config, input);
  const website = resolveWebsiteLabel(config, input, targetUrl);

  const navArgs: Record<string, unknown> = {
    action: 'navigate',
    url: targetUrl,
  };
  if (input.windowId) navArgs.windowId = input.windowId;
  if (input.tabId !== undefined) navArgs.tabId = input.tabId;
  if (input.browserType) navArgs.browserType = input.browserType;
  if (input.displayNumber !== undefined) navArgs.displayNumber = input.displayNumber;

  const navResponse = await runTool({
    toolName: 'p1_codex_browser',
    args: navArgs,
    reason: `Open ${config.siteName}`,
  });

  const navResult = unwrapToolResult(navResponse) || {};
  const resolvedTabId = normalizeTabId(navResult.tabId) ?? input.tabId;
  const windowId =
    (typeof navResult.windowId === 'string' ? navResult.windowId : undefined) || input.windowId;
  if (!windowId && resolvedTabId === undefined) {
    throw new Error('Browser target missing after navigation (tabId/windowId unavailable).');
  }

  if (input.waitMs) {
    await sleep(input.waitMs);
  }

  let pageInfo: Record<string, unknown> | null = null;
  if (!input.skipInspect) {
    const inspectResponse = await runTool({
      toolName: 'p1_codex_browser',
      args: {
        action: 'execute_javascript',
        ...(windowId ? { windowId } : {}),
        ...(resolvedTabId !== undefined ? { tabId: resolvedTabId } : {}),
        code: input.javascript || DEFAULT_INSPECT_SCRIPT,
      },
      reason: `Inspect ${config.siteName}`,
    });

    const inspectResult = unwrapToolResult(inspectResponse);
    const inspected = inspectResult?.returnValue ?? inspectResult?.result ?? inspectResult;
    pageInfo =
      inspected !== null && typeof inspected === 'object' && !Array.isArray(inspected)
        ? (inspected as Record<string, unknown>)
        : null;
  }

  const output = {
    success: true,
    site: config.siteName,
    website,
    url: navResult.url || targetUrl,
    title: navResult.title || pageInfo?.title || null,
    ...(windowId ? { windowId } : {}),
    tabId: resolvedTabId !== undefined ? String(resolvedTabId) : undefined,
    capturePath: navResult.capturePath || null,
    screenshotPath: navResult.screenshotPath || null,
    pageInfo,
  };

  console.log(JSON.stringify(finalizeWebToolOutput(output), null, 2));
}
