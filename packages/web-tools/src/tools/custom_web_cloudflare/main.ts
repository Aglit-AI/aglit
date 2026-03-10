#!/usr/bin/env -S npx ts-node
import type { CloudflareToolInput, CloudflareToolOutput } from './shared/action-tool-types';
import { resolveToolInput } from './shared/args';
import { runTool, sleep, unwrapToolResult, finalizeWebToolOutput } from './shared/runtime';
import { resolveTargetUrl } from './actions/resolve-target-url';
import { runOpenAction } from './actions/open';
import { runViewDomainsAction } from './actions/view-domains';
import { runRegisterDomainAction } from './actions/register-domain';
import { runViewDnsAction } from './actions/view-dns';
import { runViewWafAction } from './actions/view-waf';
import { runViewFirewallRulesAction } from './actions/view-firewall-rules';
import { runViewAnalyticsAction } from './actions/view-analytics';
import { runViewSecurityAnalyticsAction } from './actions/view-security-analytics';
import { runViewSslAction } from './actions/view-ssl';
import { runViewWorkersAction } from './actions/view-workers';
import { runViewPagesAction } from './actions/view-pages';
import { runViewR2Action } from './actions/view-r2';
import { runViewZeroTrustAction } from './actions/view-zero-trust';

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

  const targetUrl = resolveTargetUrl(input, BASE_URL);
  const reason = ACTION_REASONS[input.action] || 'Open Cloudflare';
  const nav = await navigateTo(targetUrl, input, reason, input.action === 'open');

  if (input.waitMs) {
    await sleep(input.waitMs);
  }

  if (input.action === 'open') await runOpenAction();
  if (input.action === 'view_domains') await runViewDomainsAction();
  if (input.action === 'register_domain') await runRegisterDomainAction();
  if (input.action === 'view_dns') await runViewDnsAction();
  if (input.action === 'view_waf') await runViewWafAction();
  if (input.action === 'view_firewall_rules') await runViewFirewallRulesAction();
  if (input.action === 'view_analytics') await runViewAnalyticsAction();
  if (input.action === 'view_security_analytics') await runViewSecurityAnalyticsAction();
  if (input.action === 'view_ssl') await runViewSslAction();
  if (input.action === 'view_workers') await runViewWorkersAction();
  if (input.action === 'view_pages') await runViewPagesAction();
  if (input.action === 'view_r2') await runViewR2Action();
  if (input.action === 'view_zero_trust') await runViewZeroTrustAction();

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
