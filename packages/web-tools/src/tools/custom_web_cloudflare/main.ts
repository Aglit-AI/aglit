#!/usr/bin/env -S npx ts-node
import type { CloudflareToolInput, CloudflareToolOutput } from './shared/action-tool-types';
import { resolveToolInput } from './shared/args';
import { runTool, sleep, unwrapToolResult, finalizeWebToolOutput } from './shared/runtime';

type CloudflareAction = CloudflareToolInput['action'];

type NavigationResult = {
  windowId: string;
  appId?: string;
  url?: string;
  title?: string;
  capturePath?: string;
  screenshotPath?: string;
};

type ViewSummary = {
  indexPath?: string;
  indexUri?: string;
  windowId?: string;
};

const BASE_URL = 'https://dash.cloudflare.com';
const DEFAULT_WAIT_MS = 1500;
const NAVIGATION_TIMEOUT_MS = 8000;
const NAVIGATION_TOOL_TIMEOUT_MS = 10000;

const parseString = (value: unknown): string | undefined => {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed ? trimmed : undefined;
};

const parseNumber = (value: unknown): number | undefined => {
  if (typeof value !== 'number' || !Number.isFinite(value)) return undefined;
  return value;
};

const parseBoolean = (value: unknown): boolean | undefined => {
  if (typeof value !== 'boolean') return undefined;
  return value;
};

const isTimeoutError = (error: unknown): boolean => {
  const message = error instanceof Error ? error.message : String(error);
  const normalized = message.toLowerCase();
  return normalized.includes('timed out') || normalized.includes('timeout');
};

type NormalizedInput = CloudflareToolInput & {
  action: CloudflareAction;
  waitMs: number;
  returnView: boolean;
};

const ALLOWED_ACTIONS: CloudflareAction[] = [
  'open',
  'view_domains',
  'register_domain',
  'view_dns',
  'view_waf',
  'view_firewall_rules',
  'view_analytics',
  'view_security_analytics',
  'view_ssl',
  'view_workers',
  'view_pages',
  'view_r2',
  'view_zero_trust',
];

const normalizeInput = (raw: Record<string, unknown>): NormalizedInput => {
  const action = (parseString(raw.action) || 'open') as CloudflareAction;
  if (!ALLOWED_ACTIONS.includes(action)) {
    throw new Error(`Unsupported action "${action}".`);
  }

  const waitMs = parseNumber(raw.waitMs);

  return {
    action,
    accountId: parseString(raw.accountId),
    domain: parseString(raw.domain),
    windowId: parseString(raw.windowId),
    browserType: parseString(raw.browserType) as CloudflareToolInput['browserType'],
    displayNumber: parseNumber(raw.displayNumber),
    waitMs: waitMs && waitMs >= 0 ? Math.min(waitMs, 10000) : DEFAULT_WAIT_MS,
    returnView: parseBoolean(raw.returnView) ?? false,
  };
};

const navigateTo = async (
  url: string,
  input: NormalizedInput,
  reason: string,
  allowTimeout: boolean
): Promise<NavigationResult> => {
  let navResponse: unknown;
  try {
    navResponse = await runTool({
      toolName: 'p1_browser',
      args: {
        action: 'navigate',
        url,
        timeout_ms: NAVIGATION_TIMEOUT_MS,
        ...(input.windowId ? { windowId: input.windowId } : {}),
        ...(input.browserType ? { browserType: input.browserType } : {}),
        ...(input.displayNumber !== undefined ? { displayNumber: input.displayNumber } : {}),
      },
      reason,
      timeoutMs: NAVIGATION_TOOL_TIMEOUT_MS,
    });
  } catch (error) {
    if (allowTimeout && isTimeoutError(error)) {
      return {
        windowId: input.windowId || 'pending',
        url,
      };
    }
    throw error;
  }

  const navResult = unwrapToolResult(navResponse) || {};
  const windowId = navResult.windowId || input.windowId;
  if (!windowId) {
    throw new Error('Browser windowId missing after navigation.');
  }

  return {
    windowId,
    appId: navResult.appId,
    url: navResult.url || url,
    title: navResult.title,
    capturePath: navResult.capturePath,
    screenshotPath: navResult.screenshotPath,
  };
};

const captureView = async (appId: string | undefined, reason: string): Promise<ViewSummary> => {
  if (!appId) return {};
  const response = await runTool({
    toolName: 'p1_desktop',
    args: { action: 'view', appId },
    reason,
    timeoutMs: NAVIGATION_TOOL_TIMEOUT_MS,
  });
  const viewResult = unwrapToolResult(response) || {};
  const window = Array.isArray(viewResult.windows) ? viewResult.windows[0] : undefined;
  const vision = window?.vision || viewResult.vision || null;
  return {
    indexPath: vision?.indexPath,
    indexUri: vision?.indexUri,
    windowId: window?.windowId || viewResult.windowId,
  };
};

/** Actions that require both accountId and domain. */
const DOMAIN_ACTIONS: CloudflareAction[] = [
  'view_dns',
  'view_waf',
  'view_firewall_rules',
  'view_analytics',
  'view_security_analytics',
  'view_ssl',
];

/** Actions that use accountId but not domain (graceful fallback to dashboard home). */
const ACCOUNT_ACTIONS: CloudflareAction[] = [
  'view_domains',
  'view_workers',
  'view_pages',
  'view_r2',
  'view_zero_trust',
];

const buildTargetUrl = (input: NormalizedInput): string => {
  const { action, accountId, domain } = input;

  if (action === 'open') {
    return BASE_URL;
  }

  // Domain-specific actions require both accountId and domain
  if (DOMAIN_ACTIONS.includes(action)) {
    if (!domain) {
      throw new Error(`"domain" is required for action "${action}".`);
    }
    if (!accountId) {
      throw new Error(`"accountId" is required for action "${action}".`);
    }
  }

  // register_domain requires accountId and domain
  if (action === 'register_domain') {
    if (!domain) {
      throw new Error('"domain" is required for action "register_domain".');
    }
    if (!accountId) {
      throw new Error('"accountId" is required for action "register_domain".');
    }
    return `${BASE_URL}/${accountId}/domains/register/${domain}`;
  }

  // Account-level actions: fallback to dashboard home if no accountId
  if (ACCOUNT_ACTIONS.includes(action) && !accountId) {
    return BASE_URL;
  }

  const acct = accountId || '';

  switch (action) {
    case 'view_domains':
      return `${BASE_URL}/${acct}/domains`;
    case 'view_dns':
      return `${BASE_URL}/${acct}/${domain}/dns/records`;
    case 'view_waf':
      return `${BASE_URL}/${acct}/${domain}/security/waf`;
    case 'view_firewall_rules':
      return `${BASE_URL}/${acct}/${domain}/security/waf/firewall-rules`;
    case 'view_analytics':
      return `${BASE_URL}/${acct}/${domain}/analytics/traffic`;
    case 'view_security_analytics':
      return `${BASE_URL}/${acct}/${domain}/security/analytics`;
    case 'view_ssl':
      return `${BASE_URL}/${acct}/${domain}/ssl-tls`;
    case 'view_workers':
      return `${BASE_URL}/${acct}/workers`;
    case 'view_pages':
      return `${BASE_URL}/${acct}/pages`;
    case 'view_r2':
      return `${BASE_URL}/${acct}/r2`;
    case 'view_zero_trust':
      return `${BASE_URL}/${acct}/access`;
    default:
      return BASE_URL;
  }
};

const ACTION_REASONS: Record<string, string> = {
  open: 'Open Cloudflare',
  view_domains: 'View Cloudflare domains',
  register_domain: 'Register domain on Cloudflare',
  view_dns: 'View DNS records',
  view_waf: 'View WAF settings',
  view_firewall_rules: 'View firewall rules',
  view_analytics: 'View Cloudflare analytics',
  view_security_analytics: 'View security analytics',
  view_ssl: 'View SSL settings',
  view_workers: 'View Cloudflare Workers',
  view_pages: 'View Cloudflare Pages',
  view_r2: 'View R2 storage',
  view_zero_trust: 'View Zero Trust access',
};

const run = async () => {
  const rawInput = resolveToolInput();
  const input = normalizeInput(rawInput);

  const targetUrl = buildTargetUrl(input);
  const reason = ACTION_REASONS[input.action] || 'Open Cloudflare';
  const nav = await navigateTo(targetUrl, input, reason, input.action === 'open');

  if (input.waitMs) {
    await sleep(input.waitMs);
  }

  const view = input.returnView
    ? await captureView(nav.appId, 'Capture Cloudflare view')
    : undefined;

  const output: CloudflareToolOutput = {
    success: true,
    action: input.action,
    accountId: input.accountId,
    domain: input.domain,
    url: nav.url,
    title: nav.title,
    windowId: nav.windowId,
    appId: nav.appId,
    capturePath: nav.capturePath,
    screenshotPath: nav.screenshotPath,
    view,
  };

  console.log(JSON.stringify(finalizeWebToolOutput(output), null, 2));
  process.exit(0);
};

run().catch(error => {
  console.error('[custom_web_cloudflare] Failed:', error);
  const output: CloudflareToolOutput = {
    success: false,
    action: 'open',
    error: error instanceof Error ? error.message : String(error),
  };
  console.log(JSON.stringify(finalizeWebToolOutput(output), null, 2));
  process.exit(1);
});
