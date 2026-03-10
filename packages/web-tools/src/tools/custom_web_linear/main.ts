#!/usr/bin/env -S npx ts-node
import type { LinearToolInput, LinearToolOutput } from './shared/action-tool-types';
import { resolveToolInput } from './shared/args';
import { runTool, sleep, unwrapToolResult, finalizeWebToolOutput } from './shared/runtime';
import { resolveTargetUrl } from './actions/resolve-target-url';
import { runOpenAction } from './actions/open';
import { runOpenWorkspaceAction } from './actions/open-workspace';
import { runViewMyIssuesAction } from './actions/view-my-issues';
import { runSearchIssuesAction } from './actions/search-issues';
import { runOpenIssueAction } from './actions/open-issue';
import { runOpenProjectAction } from './actions/open-project';

type LinearAction = LinearToolInput['action'];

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

const BASE_URL = 'https://linear.app';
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

type NormalizedInput = LinearToolInput & {
  action: LinearAction;
  waitMs: number;
  returnView: boolean;
};

const normalizeInput = (raw: Record<string, unknown>): NormalizedInput => {
  const action = (parseString(raw.action) || 'open') as LinearAction;
  const allowed: LinearAction[] = [
    'open',
    'open_workspace',
    'view_my_issues',
    'search_issues',
    'open_issue',
    'open_project',
  ];
  if (!allowed.includes(action)) {
    throw new Error(`Unsupported action "${action}".`);
  }

  const waitMs = parseNumber(raw.waitMs);

  return {
    action,
    workspaceSlug: parseString(raw.workspaceSlug),
    query: parseString(raw.query),
    issueId: parseString(raw.issueId),
    projectId: parseString(raw.projectId),
    windowId: parseString(raw.windowId),
    browserType: parseString(raw.browserType) as LinearToolInput['browserType'],
    displayNumber: parseNumber(raw.displayNumber),
    waitMs: waitMs && waitMs >= 0 ? Math.min(waitMs, 10000) : DEFAULT_WAIT_MS,
    returnView: parseBoolean(raw.returnView) ?? false,
  };
};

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
  const targetUrl = resolveTargetUrl(input, BASE_URL);

  const nav = await navigateTo(targetUrl, input, 'Open Linear');

  if (input.waitMs) {
    await sleep(input.waitMs);
  }

  if (input.action === 'open') await runOpenAction();
  if (input.action === 'open_workspace') await runOpenWorkspaceAction();
  if (input.action === 'view_my_issues') await runViewMyIssuesAction();
  if (input.action === 'search_issues') await runSearchIssuesAction();
  if (input.action === 'open_issue') await runOpenIssueAction();
  if (input.action === 'open_project') await runOpenProjectAction();

  const view = input.returnView ? await captureView(nav.appId, 'Capture Linear view') : undefined;

  const output: LinearToolOutput = {
    success: true,
    action: input.action,
    workspaceSlug: input.workspaceSlug,
    query: input.query,
    issueId: input.issueId,
    projectId: input.projectId,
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
  console.error('[custom_web_linear] Failed:', error);
  const output: LinearToolOutput = {
    success: false,
    action: 'open',
    error: error instanceof Error ? error.message : String(error),
  };
  console.log(JSON.stringify(finalizeWebToolOutput(output), null, 2));
  process.exitCode = 1;
});
