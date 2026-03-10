#!/usr/bin/env -S npx ts-node
import type { VercelToolInput, VercelToolOutput } from './shared/action-tool-types';
import { resolveToolInput } from './shared/args';
import { runTool, sleep, unwrapToolResult, finalizeWebToolOutput } from './shared/runtime';
import { resolveTargetUrl } from './actions/resolve-target-url';
import { runOpenAction } from './actions/open';
import { runNewProjectAction } from './actions/new-project';
import { runViewProjectsAction } from './actions/view-projects';
import { runViewProjectAction } from './actions/view-project';
import { runViewDeploymentsAction } from './actions/view-deployments';
import { runViewDomainsAction } from './actions/view-domains';
import { runDeployAction } from './actions/deploy';
import { runOpenLinkAction } from './actions/open-link';
import { runVerifyDeploymentAction } from './actions/verify-deployment';
import { runGoogleLoginAssistAction } from './actions/google-login-assist';

type VercelAction = VercelToolInput['action'] | 'google_login_assist' | 'verify_deployment';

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

type VerificationSummary = {
  currentUrl?: string;
  readyState?: string;
  title?: string;
  heading?: string;
  textSample?: string;
  bodyTextLength?: number;
  foundExpectedText?: boolean;
  looksErrorPage?: boolean;
  hasVisibleContent?: boolean;
  authWallDetected?: boolean;
};

const BASE_URL = 'https://vercel.com';
const LOGIN_URL = `${BASE_URL}/login`;
const DEFAULT_WAIT_MS = 1200;
const DEPLOY_TIMEOUT_MS = 120000;
let lastRequestedAction: VercelAction = 'open';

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

const stringifyRecord = (value: Record<string, unknown>): Record<string, string> =>
  Object.fromEntries(
    Object.entries(value).map(([key, entry]) => [
      key,
      typeof entry === 'string' ? entry : JSON.stringify(entry),
    ])
  );

type NormalizedInput = VercelToolInput & {
  action: VercelAction;
  waitMs: number;
  returnView: boolean;
  continueUrl?: string;
  expectedText?: string;
};

const normalizeInput = (raw: Record<string, unknown>): NormalizedInput => {
  const action = (parseString(raw.action) || 'open') as VercelAction;
  const allowed: VercelAction[] = [
    'google_login_assist',
    'open',
    'new_project',
    'view_projects',
    'view_project',
    'view_deployments',
    'view_domains',
    'deploy',
    'open_link',
    'verify_deployment',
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
    continueUrl: parseString((raw as Record<string, unknown>).continueUrl),
    url: parseString(raw.url),
    expectedText: parseString((raw as Record<string, unknown>).expectedText),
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
      openInBackground: true,
      background: true,
      active: false,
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

const runBrowserScript = async (windowId: string, code: string, reason: string) => {
  const response = await runTool({
    toolName: 'p1_browser',
    args: { action: 'execute_javascript', windowId, code },
    reason,
  });
  const result = unwrapToolResult(response);
  if (result && typeof result === 'object') {
    const anyResult = result as Record<string, unknown>;
    if (anyResult.returnValue !== undefined) return anyResult.returnValue;
    const structuredResponse = anyResult.structuredResponse as Record<string, unknown> | undefined;
    if (structuredResponse?.result !== undefined) return structuredResponse.result;
  }
  return (result as Record<string, unknown> | undefined)?.result ?? result;
};

const getPageInfo = async (
  windowId: string,
  reason: string
): Promise<{ url?: string; title?: string }> => {
  try {
    const result = await runBrowserScript(
      windowId,
      '({ url: location.href, title: document.title })',
      reason
    );
    if (result && typeof result === 'object') {
      const record = result as Record<string, unknown>;
      return {
        url: parseString(record.url),
        title: parseString(record.title),
      };
    }
  } catch {
    // Ignore page info failures.
  }
  return {};
};

const normalizeUrlHost = (value: string | undefined): string | undefined => {
  if (!value) return undefined;
  try {
    return new URL(value).host.toLowerCase();
  } catch {
    return undefined;
  }
};

const isGoogleAccountsUrl = (value: string | undefined): boolean =>
  normalizeUrlHost(value)?.includes('accounts.google.com') === true;

const runGoogleLoginAssist = async (
  windowId: string,
  continueUrl: string
): Promise<Record<string, unknown>> => {
  const result = await runBrowserScript(
    windowId,
    `(() => {
      const currentUrl = location.href;
      const currentTitle = document.title || '';
      const bodyText = (document.body?.innerText || '').trim();
      const lowerBodyText = bodyText.toLowerCase();
      const lowerUrl = currentUrl.toLowerCase();
      const isGoogleAccounts = location.hostname.includes('accounts.google.com');
      if (isGoogleAccounts) {
        return {
          currentUrl,
          currentTitle,
          onGoogleAuthPage: true,
          needsUserAction: true,
          requestedContinueUrl: ${JSON.stringify(continueUrl)},
        };
      }

      const loginButtonCandidates = Array.from(
        document.querySelectorAll('a, button, [role="button"]')
      );
      const googleButton = loginButtonCandidates.find(element => {
        const text = (element.textContent || '').trim().toLowerCase();
        const aria = (element.getAttribute?.('aria-label') || '').trim().toLowerCase();
        const combined = [text, aria].filter(Boolean).join(' ');
        if (!combined.includes('google')) return false;
        return (
          combined.includes('continue') ||
          combined.includes('sign in') ||
          combined.includes('login') ||
          combined.includes('log in')
        );
      });

      if (googleButton instanceof HTMLElement) {
        googleButton.click();
        return {
          currentUrl,
          currentTitle,
          clickedGoogle: true,
          clickedGoogleLabel:
            (googleButton.textContent || googleButton.getAttribute('aria-label') || '').trim(),
          requestedContinueUrl: ${JSON.stringify(continueUrl)},
        };
      }

      const loginIndicators =
        lowerUrl.includes('/login') ||
        lowerBodyText.includes('continue with google') ||
        lowerBodyText.includes('log in') ||
        lowerBodyText.includes('sign in');
      const dashboardIndicators =
        lowerUrl.includes('/dashboard') ||
        lowerUrl.includes('/new') ||
        lowerUrl.includes('/deployments') ||
        lowerBodyText.includes('import git repository') ||
        lowerBodyText.includes('your projects') ||
        lowerBodyText.includes('overview') ||
        lowerBodyText.includes('usage');

      return {
        currentUrl,
        currentTitle,
        clickedGoogle: false,
        loggedIn: Boolean(dashboardIndicators && !loginIndicators),
        needsUserAction: Boolean(loginIndicators && !dashboardIndicators),
        requestedContinueUrl: ${JSON.stringify(continueUrl)},
      };
    })()`,
    'Assist Vercel Google login'
  );

  if (result && typeof result === 'object') {
    const record = result as Record<string, unknown>;
    if (record.clickedGoogle === true) {
      await sleep(1500);
      const pageInfo = await getPageInfo(windowId, 'Read Vercel login destination');
      return {
        ...record,
        currentUrl: pageInfo.url ?? record.currentUrl,
        currentTitle: pageInfo.title ?? record.currentTitle,
        onGoogleAuthPage: isGoogleAccountsUrl(pageInfo.url),
        needsUserAction: true,
      };
    }

    if (record.loggedIn === true) {
      const pageInfo = await getPageInfo(windowId, 'Read Vercel login state');
      return {
        ...record,
        currentUrl: pageInfo.url ?? record.currentUrl,
        currentTitle: pageInfo.title ?? record.currentTitle,
      };
    }

    const pageInfo = await getPageInfo(windowId, 'Read Vercel login assist page');
    return {
      ...record,
      currentUrl: pageInfo.url ?? record.currentUrl,
      currentTitle: pageInfo.title ?? record.currentTitle,
      onGoogleAuthPage: isGoogleAccountsUrl(pageInfo.url),
      needsUserAction:
        record.needsUserAction === true ||
        isGoogleAccountsUrl(pageInfo.url) ||
        record.loggedIn !== true,
    };
  }

  const pageInfo = await getPageInfo(windowId, 'Read Vercel login assist page');
  return {
    currentUrl: pageInfo.url,
    currentTitle: pageInfo.title,
    requestedContinueUrl: continueUrl,
    needsUserAction: true,
  };
};

const verifyDeployment = async (
  windowId: string,
  expectedText?: string
): Promise<VerificationSummary> =>
  (await runBrowserScript(
    windowId,
    `(() => {
      const title = document.title || '';
      const heading = Array.from(
        document.querySelectorAll('h1, h2, [role="heading"]')
      )
        .map(element => (element.textContent || '').trim())
        .find(Boolean) || '';
      const bodyText = (document.body?.innerText || '').replace(/\\s+/g, ' ').trim();
      const textSample = bodyText.slice(0, 400);
      const expected = ${JSON.stringify(expectedText || '')}.trim().toLowerCase();
      const haystack = [title, heading, bodyText].join(' ').toLowerCase();
      const currentUrl = location.href;
      const lowerUrl = currentUrl.toLowerCase();
      const authWallDetected =
        lowerUrl.includes('accounts.google.com') ||
        lowerUrl.includes('vercel.com/login') ||
        /choose an account to continue to vercel/i.test(textSample) ||
        /sign in with google/i.test(textSample) ||
        /continue with google/i.test(textSample);
      const looksErrorPage =
        /\\b(404|not found|application error|internal server error|deployment not found)\\b/i.test(
          [title, textSample].join(' ')
        );
      const hasVisibleContent = Boolean(heading) || bodyText.length >= 80;
      return {
        currentUrl,
        readyState: document.readyState,
        title,
        heading,
        textSample,
        bodyTextLength: bodyText.length,
        foundExpectedText: expected ? haystack.includes(expected) : hasVisibleContent,
        looksErrorPage,
        hasVisibleContent,
        authWallDetected,
      };
    })()`,
    'Verify deployed site content'
  )) as VerificationSummary;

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
  lastRequestedAction = input.action;

  // --- Deploy action: uses terminal CLI ---
  if (input.action === 'deploy') {
    const output = await runDeployAction(
      () => deployToVercel(input),
      input.action,
      input.team,
      input.projectName
    );

    console.log(JSON.stringify(finalizeWebToolOutput(output), null, 2));
    process.exit(output.success ? 0 : 1);
  }

  // --- Open link action: navigates to a provided URL ---
  if (input.action === 'open_link' || input.action === 'verify_deployment') {
    if (!input.url) {
      throw new Error(`url is required for ${input.action} action.`);
    }
    const nav = await navigateTo(
      input.url,
      input,
      input.action === 'verify_deployment'
        ? 'Open site for deployment verification'
        : 'Open Vercel link'
    );

    if (input.waitMs) {
      await sleep(input.waitMs);
    }

    const verification =
      input.action === 'verify_deployment'
        ? await runVerifyDeploymentAction(nav.windowId, input.expectedText, verifyDeployment)
        : undefined;
    if (input.action === 'open_link') await runOpenLinkAction();
    const needsUserAction =
      input.action === 'verify_deployment' ? verification?.authWallDetected === true : undefined;
    const verified =
      input.action === 'verify_deployment'
        ? Boolean(
            verification &&
            !verification.authWallDetected &&
            verification.hasVisibleContent &&
            !verification.looksErrorPage &&
            (input.expectedText ? verification.foundExpectedText : true)
          )
        : undefined;
    const view = input.returnView ? await captureView(nav.appId, 'Capture Vercel view') : undefined;

    const output: VercelToolOutput = {
      success: input.action === 'verify_deployment' ? Boolean(verified || needsUserAction) : true,
      action: input.action,
      url: nav.url,
      title: nav.title,
      windowId: nav.windowId,
      appId: nav.appId,
      capturePath: nav.capturePath,
      screenshotPath: nav.screenshotPath,
      expectedText: input.expectedText,
      verified,
      needsUserAction,
      ...(verification ? ({ data: verification } as any) : {}),
      view,
    };

    console.log(JSON.stringify(finalizeWebToolOutput(output), null, 2));
    process.exit(output.success === false ? 1 : 0);
  }

  if (input.action === 'google_login_assist') {
    const continueUrl = input.continueUrl || `${BASE_URL}/dashboard`;
    const nav = await navigateTo(LOGIN_URL, input, 'Open Vercel login');

    if (input.waitMs) {
      await sleep(input.waitMs);
    }

    const data = await runGoogleLoginAssistAction(nav.windowId, continueUrl, runGoogleLoginAssist);
    const loggedIn = data.loggedIn === true;
    const currentUrl = parseString(data.currentUrl);

    if (loggedIn && currentUrl !== continueUrl) {
      const continueNav = await navigateTo(
        continueUrl,
        { ...input, windowId: nav.windowId },
        'Open Vercel continue URL'
      );
      nav.url = continueNav.url;
      nav.title = continueNav.title;
      nav.capturePath = continueNav.capturePath;
      nav.screenshotPath = continueNav.screenshotPath;
    }

    const view = input.returnView
      ? await captureView(nav.appId, 'Capture Vercel login view')
      : undefined;
    const output: VercelToolOutput = {
      success: true,
      action: input.action,
      url: nav.url,
      title: nav.title,
      windowId: nav.windowId,
      appId: nav.appId,
      capturePath: nav.capturePath,
      screenshotPath: nav.screenshotPath,
      continueUrl,
      needsUserAction: data.needsUserAction === true,
      data: stringifyRecord(data),
      view,
    };

    console.log(JSON.stringify(finalizeWebToolOutput(output), null, 2));
    process.exit(0);
  }

  // --- Browser-based actions ---
  const targetUrl = resolveTargetUrl(input as any, BASE_URL);

  const nav = await navigateTo(targetUrl, input, 'Open Vercel');

  if (input.waitMs) {
    await sleep(input.waitMs);
  }
  if (input.action === 'open') await runOpenAction();
  if (input.action === 'new_project') await runNewProjectAction();
  if (input.action === 'view_projects') await runViewProjectsAction();
  if (input.action === 'view_project') await runViewProjectAction();
  if (input.action === 'view_deployments') await runViewDeploymentsAction();
  if (input.action === 'view_domains') await runViewDomainsAction();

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
    action: lastRequestedAction,
    error: error instanceof Error ? error.message : String(error),
  };
  console.log(JSON.stringify(finalizeWebToolOutput(output), null, 2));
  process.exitCode = 1;
});
