#!/usr/bin/env -S npx ts-node
import type { VercelToolInput, VercelToolOutput } from './shared/action-tool-types';
import { resolveToolInput } from './shared/args';
import { runTool, sleep, unwrapToolResult, finalizeWebToolOutput } from './shared/runtime';

type VercelAction = VercelToolInput['action'];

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

type DeployResult = {
  terminalWindowId?: string;
  deployOutput?: string;
  deployUrl?: string;
  exitCode?: number;
};

const BASE_URL = 'https://vercel.com';
const DEFAULT_WAIT_MS = 1200;
const DEPLOY_TIMEOUT_MS = 120000;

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

type NormalizedInput = VercelToolInput & {
  action: VercelAction;
  waitMs: number;
  returnView: boolean;
};

const normalizeInput = (raw: Record<string, unknown>): NormalizedInput => {
  const action = (parseString(raw.action) || 'open') as VercelAction;
  const allowed: VercelAction[] = [
    'open',
    'new_project',
    'view_projects',
    'view_project',
    'view_deployments',
    'view_domains',
    'deploy',
    'open_link',
  ];
  if (!allowed.includes(action)) {
    throw new Error(`Unsupported action "${action}".`);
  }

  const waitMs = parseNumber(raw.waitMs);

  return {
    action,
    team: parseString(raw.team),
    projectName: parseString(raw.projectName),
    projectPath: parseString(raw.projectPath),
    prod: parseBoolean(raw.prod) ?? false,
    url: parseString(raw.url),
    windowId: parseString(raw.windowId),
    browserType: parseString(raw.browserType) as VercelToolInput['browserType'],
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

const requireTeam = (input: NormalizedInput): string => {
  if (!input.team) {
    throw new Error('team is required for this action.');
  }
  return input.team;
};

const deployToVercel = async (input: NormalizedInput): Promise<DeployResult> => {
  // Open a terminal, optionally at the project path
  const openResponse = await runTool({
    toolName: 'p1_terminal',
    args: {
      action: 'open',
      ...(input.projectPath ? { path: input.projectPath } : {}),
    },
    reason: 'Open terminal for Vercel deploy',
  });
  const openResult = unwrapToolResult(openResponse) || {};
  const terminalWindowId = openResult.windowId;
  if (!terminalWindowId) {
    throw new Error('Failed to open terminal for deploy.');
  }

  // Build the deploy command (npx ensures CLI is available without global install)
  const parts = ['npx', 'vercel'];
  if (input.prod) {
    parts.push('--prod');
  }
  if (input.team) {
    parts.push('--scope', input.team);
  }
  // --yes to skip confirmation prompts
  parts.push('--yes');
  const command = parts.join(' ');

  // Type the deploy command into the terminal
  const typeResponse = await runTool({
    toolName: 'p1_terminal',
    args: {
      action: 'type',
      windowId: terminalWindowId,
      text: command,
      submit_command: true,
    },
    reason: `Deploy to Vercel${input.prod ? ' (production)' : ' (preview)'}`,
    timeoutMs: DEPLOY_TIMEOUT_MS,
  });
  const typeResult = unwrapToolResult(typeResponse) || {};

  // Try to extract the deployment URL from the output
  const rawOutput = typeResult.output || '';
  const urlMatch = rawOutput.match(/https:\/\/[^\s]+\.vercel\.app[^\s]*/);

  return {
    terminalWindowId,
    deployOutput: rawOutput,
    deployUrl: urlMatch ? urlMatch[0] : undefined,
    exitCode: typeResult.exitCode,
  };
};

const run = async () => {
  const rawInput = resolveToolInput();
  const input = normalizeInput(rawInput);

  // --- Deploy action: uses terminal CLI ---
  if (input.action === 'deploy') {
    const deploy = await deployToVercel(input);

    const output: VercelToolOutput = {
      success: deploy.exitCode === 0 || deploy.exitCode === undefined,
      action: input.action,
      team: input.team,
      projectName: input.projectName,
      terminalWindowId: deploy.terminalWindowId,
      deployOutput: deploy.deployOutput,
      deployUrl: deploy.deployUrl,
      exitCode: deploy.exitCode,
      url: deploy.deployUrl,
    };

    console.log(JSON.stringify(finalizeWebToolOutput(output), null, 2));
    process.exit(output.success ? 0 : 1);
  }

  // --- Open link action: navigates to a provided URL ---
  if (input.action === 'open_link') {
    if (!input.url) {
      throw new Error('url is required for open_link action.');
    }
    const nav = await navigateTo(input.url, input, 'Open Vercel link');

    if (input.waitMs) {
      await sleep(input.waitMs);
    }

    const view = input.returnView ? await captureView(nav.appId, 'Capture Vercel view') : undefined;

    const output: VercelToolOutput = {
      success: true,
      action: input.action,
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
  }

  // --- Browser-based actions ---
  let targetUrl = `${BASE_URL}/dashboard`;

  if (input.action === 'open') {
    targetUrl = `${BASE_URL}/dashboard`;
  } else if (input.action === 'new_project') {
    targetUrl = `${BASE_URL}/new`;
  } else if (input.action === 'view_projects') {
    targetUrl = `${BASE_URL}/dashboard`;
  } else if (input.action === 'view_project') {
    const team = requireTeam(input);
    if (!input.projectName) {
      throw new Error('projectName is required for view_project action.');
    }
    targetUrl = `${BASE_URL}/${encodeURIComponent(team)}/${encodeURIComponent(input.projectName)}`;
  } else if (input.action === 'view_deployments') {
    const team = requireTeam(input);
    if (!input.projectName) {
      throw new Error('projectName is required for view_deployments action.');
    }
    targetUrl = `${BASE_URL}/${encodeURIComponent(team)}/${encodeURIComponent(input.projectName)}/deployments`;
  } else if (input.action === 'view_domains') {
    const team = requireTeam(input);
    targetUrl = `${BASE_URL}/${encodeURIComponent(team)}/~/domains`;
  }

  const nav = await navigateTo(targetUrl, input, 'Open Vercel');

  if (input.waitMs) {
    await sleep(input.waitMs);
  }

  const view = input.returnView ? await captureView(nav.appId, 'Capture Vercel view') : undefined;

  const output: VercelToolOutput = {
    success: true,
    action: input.action,
    team: input.team,
    projectName: input.projectName,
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
  console.error('[custom_web_vercel] Failed:', error);
  const output: VercelToolOutput = {
    success: false,
    action: 'open',
    error: error instanceof Error ? error.message : String(error),
  };
  console.log(JSON.stringify(finalizeWebToolOutput(output), null, 2));
  process.exitCode = 1;
});
