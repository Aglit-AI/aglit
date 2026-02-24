import { resolveToolInput } from './args';
import { runTool, sleep, unwrapToolResult } from './runtime';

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
  browserType?: string;
  displayNumber?: number;
  javascript?: string;
  waitMs?: number;
  skipInspect?: boolean;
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
  if (input.browserType) navArgs.browserType = input.browserType;
  if (input.displayNumber !== undefined) navArgs.displayNumber = input.displayNumber;

  const navResponse = await runTool({
    toolName: 'p1_browser',
    args: navArgs,
    reason: `Open ${config.siteName}`,
  });

  const navResult = unwrapToolResult(navResponse) || {};
  const windowId = navResult.windowId || input.windowId;
  if (!windowId) {
    throw new Error('Browser windowId missing after navigation.');
  }

  if (input.waitMs) {
    await sleep(input.waitMs);
  }

  let pageInfo: { title?: string; [key: string]: unknown } | null = null;
  if (!input.skipInspect) {
    const inspectResponse = await runTool({
      toolName: 'p1_browser',
      args: {
        action: 'execute_javascript',
        windowId,
        code: input.javascript || DEFAULT_INSPECT_SCRIPT,
      },
      reason: `Inspect ${config.siteName}`,
    });

    const inspectResult = unwrapToolResult(inspectResponse);
    pageInfo = inspectResult?.result ?? inspectResult;
  }

  const output = {
    success: true,
    site: config.siteName,
    website,
    url: navResult.url || targetUrl,
    title: navResult.title || pageInfo?.title || null,
    windowId,
    capturePath: navResult.capturePath || null,
    screenshotPath: navResult.screenshotPath || null,
    pageInfo,
  };

  console.log(JSON.stringify(output, null, 2));
}
