#!/usr/bin/env -S npx ts-node
import type { JiraToolInput, JiraToolOutput } from './shared/action-tool-types';
import { resolveToolInput } from './shared/args';
import { runTool, sleep, unwrapToolResult, finalizeWebToolOutput } from './shared/runtime';

type JiraAction = JiraToolInput['action'];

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

const FALLBACK_URL = 'https://www.atlassian.com/software/jira';
const DEFAULT_WAIT_MS = 1200;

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

type NormalizedInput = JiraToolInput & {
  action: JiraAction;
  waitMs: number;
  returnView: boolean;
};

const normalizeInput = (raw: Record<string, unknown>): NormalizedInput => {
  const action = (parseString(raw.action) || 'open') as JiraAction;
  const allowed: JiraAction[] = ['open', 'view_projects', 'search_issues', 'open_issue'];
  if (!allowed.includes(action)) {
    throw new Error(`Unsupported action "${action}".`);
  }

  const waitMs = parseNumber(raw.waitMs);

  return {
    action,
    siteUrl: parseString(raw.siteUrl),
    query: parseString(raw.query),
    issueKey: parseString(raw.issueKey),
    windowId: parseString(raw.windowId),
    browserType: parseString(raw.browserType) as JiraToolInput['browserType'],
    displayNumber: parseNumber(raw.displayNumber),
    waitMs: waitMs && waitMs >= 0 ? Math.min(waitMs, 10000) : DEFAULT_WAIT_MS,
    returnView: parseBoolean(raw.returnView) ?? false,
  };
};

const normalizeSiteUrl = (siteUrl: string): string => siteUrl.replace(/\/$/, '');

const navigateTo = async (
  url: string,
  input: NormalizedInput,
  reason: string
): Promise<NavigationResult> => {
  const navResponse = await runTool({
    toolName: 'p1_browser',
    args: {
      action: 'navigate',
      url,
      ...(input.windowId ? { windowId: input.windowId } : {}),
      ...(input.browserType ? { browserType: input.browserType } : {}),
      ...(input.displayNumber !== undefined ? { displayNumber: input.displayNumber } : {}),
    },
    reason,
  });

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

const run = async () => {
  const rawInput = resolveToolInput();
  const input = normalizeInput(rawInput);

  let targetUrl = FALLBACK_URL;
  if (input.action !== 'open') {
    if (!input.siteUrl) {
      throw new Error('siteUrl is required for Jira workspace actions.');
    }
    const siteUrl = normalizeSiteUrl(input.siteUrl);

    if (input.action === 'view_projects') {
      targetUrl = `${siteUrl}/jira/projects`;
    } else if (input.action === 'search_issues') {
      if (!input.query) {
        throw new Error('query is required for search_issues action.');
      }
      targetUrl = `${siteUrl}/jira/issues/?jql=${encodeURIComponent(input.query)}`;
    } else if (input.action === 'open_issue') {
      if (!input.issueKey) {
        throw new Error('issueKey is required for open_issue action.');
      }
      targetUrl = `${siteUrl}/browse/${encodeURIComponent(input.issueKey)}`;
    }
  }

  const nav = await navigateTo(targetUrl, input, 'Open Jira');

  if (input.waitMs) {
    await sleep(input.waitMs);
  }

  const view = input.returnView ? await captureView(nav.appId, 'Capture Jira view') : undefined;

  const output: JiraToolOutput = {
    success: true,
    action: input.action,
    siteUrl: input.siteUrl,
    query: input.query,
    issueKey: input.issueKey,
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
  console.error('[custom_web_jira] Failed:', error);
  const output: JiraToolOutput = {
    success: false,
    action: 'open',
    error: error instanceof Error ? error.message : String(error),
  };
  console.log(JSON.stringify(finalizeWebToolOutput(output), null, 2));
  process.exitCode = 1;
});
