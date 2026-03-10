#!/usr/bin/env -S npx ts-node
import type {
  MeridianToolInput,
  MeridianToolOutput,
  MeridianAutomationTrace,
} from './shared/action-tool-types';
import { resolveToolInput } from './shared/args';
import { runTool, sleep, unwrapToolResult, finalizeWebToolOutput } from './shared/runtime';
import { resolveTargetUrl } from './actions/resolve-target-url';
import { runOpenAction } from './actions/open';
import { runLoginAction } from './actions/login';
import { runDownloadAction } from './actions/download';

type MeridianAction = MeridianToolInput['action'];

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

const DEFAULT_WAIT_MS = 1500;
const MAX_DURATION_MS = 30000;
const BASE_URL = 'https://meridian.ai';

const parseString = (value: unknown): string | undefined => {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed ? trimmed : undefined;
};

const parseNumber = (value: unknown): number | undefined => {
  if (typeof value !== 'number' || !Number.isFinite(value)) return undefined;
  return value;
};

type NormalizedInput = MeridianToolInput & {
  action: MeridianAction;
  waitMs: number;
  returnView: boolean;
};

const normalizeInput = (raw: Record<string, unknown>): NormalizedInput => {
  const action = (parseString(raw.action) || 'open') as MeridianAction;
  const allowed: MeridianAction[] = ['open', 'login', 'download'];
  if (!allowed.includes(action)) {
    throw new Error(`Unsupported action "${action}".`);
  }

  const waitMs = parseNumber(raw.waitMs);

  return {
    action,
    email: parseString(raw.email),
    password: parseString(raw.password),
    windowId: parseString(raw.windowId),
    browserType: parseString(raw.browserType) as MeridianToolInput['browserType'],
    displayNumber: parseNumber(raw.displayNumber),
    waitMs: waitMs && waitMs >= 0 ? Math.min(waitMs, 10000) : DEFAULT_WAIT_MS,
    returnView: typeof raw.returnView === 'boolean' ? raw.returnView : false,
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

const runBrowserScript = async (windowId: string, code: string, reason: string) => {
  const response = await runTool({
    toolName: 'p1_browser',
    args: { action: 'execute_javascript', windowId, code },
    reason,
  });
  const result = unwrapToolResult(response);
  return result?.result ?? result;
};

const captureView = async (appId: string | undefined, reason: string): Promise<ViewSummary> => {
  if (!appId) {
    return {};
  }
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

const performLogin = async (
  nav: NavigationResult,
  input: NormalizedInput
): Promise<{ trace: MeridianAutomationTrace; loggedIn: boolean }> => {
  const trace: MeridianAutomationTrace = {
    method: 'js',
    usedVision: false,
    usedJsFocus: false,
    usedJsSubmit: false,
  };

  if (!input.email || !input.password) {
    trace.notes = 'Email and password required for login.';
    return { trace, loggedIn: false };
  }

  // Use JavaScript-only approach for login (less invasive than native click/type)
  const loginScript = `(() => {
    // Multiple selector strategies for finding email input
    const emailSelectors = [
      'input[type="email"]',
      'input[name="email"]',
      'input[name="username"]',
      'input[placeholder*="email" i]',
      'input[placeholder*="username" i]',
      'input[autocomplete="email"]',
      'input[autocomplete="username"]',
      '#email',
      '#username',
      '[data-testid*="email" i]',
      '[data-testid*="username" i]'
    ];

    // Multiple selector strategies for finding password input
    const passwordSelectors = [
      'input[type="password"]',
      'input[name="password"]',
      'input[placeholder*="password" i]',
      'input[autocomplete="current-password"]',
      '#password',
      '[data-testid*="password" i]'
    ];

    // Multiple selector strategies for finding submit button
    const submitSelectors = [
      'button[type="submit"]',
      'input[type="submit"]',
      'button:has-text("Sign in")',
      'button:has-text("Log in")',
      'button:has-text("Login")',
      '[data-testid*="submit" i]',
      '[data-testid*="login" i]',
      '[data-testid*="signin" i]',
      'form button:not([type="button"])'
    ];

    const findElement = (selectors) => {
      for (const selector of selectors) {
        try {
          const el = document.querySelector(selector);
          if (el) return el;
        } catch (e) {
          // :has-text not supported, try text content match
        }
      }
      return null;
    };

    const findSubmitButton = () => {
      // First try standard selectors
      const btn = findElement(submitSelectors);
      if (btn) return btn;

      // Fallback: find button with login-related text
      const allButtons = Array.from(document.querySelectorAll('button, input[type="submit"]'));
      for (const button of allButtons) {
        const text = (button.textContent || '').toLowerCase();
        if (text.includes('sign in') || text.includes('log in') || text.includes('login') || text.includes('submit')) {
          return button;
        }
      }
      return null;
    };

    const emailInput = findElement(emailSelectors);
    const passwordInput = findElement(passwordSelectors);

    if (!emailInput || !passwordInput) {
      return { success: false, error: 'Could not find email or password input' };
    }

    // Fill email
    emailInput.focus();
    emailInput.value = ${JSON.stringify(input.email)};
    emailInput.dispatchEvent(new Event('input', { bubbles: true }));
    emailInput.dispatchEvent(new Event('change', { bubbles: true }));

    // Fill password
    passwordInput.focus();
    passwordInput.value = ${JSON.stringify(input.password)};
    passwordInput.dispatchEvent(new Event('input', { bubbles: true }));
    passwordInput.dispatchEvent(new Event('change', { bubbles: true }));

    // Try to submit
    const submitBtn = findSubmitButton();
    if (submitBtn) {
      submitBtn.click();
      return { success: true, method: 'button-click' };
    }

    // Try form submit
    const form = emailInput.form || passwordInput.form;
    if (form) {
      form.submit();
      return { success: true, method: 'form-submit' };
    }

    // Try Enter key on password field
    passwordInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    return { success: true, method: 'enter-key' };
  })()`;

  const jsResult = await runBrowserScript(nav.windowId, loginScript, 'Fill login form via JS');

  if (jsResult?.success) {
    trace.usedJsSubmit = true;
    trace.method = `js-${jsResult.method || 'submit'}`;
    await sleep(input.waitMs);
    return { trace, loggedIn: true };
  }

  trace.notes = jsResult?.error || 'Could not find or fill login form elements.';
  return { trace, loggedIn: false };
};

const performDownload = async (
  nav: NavigationResult,
  input: NormalizedInput
): Promise<{ trace: MeridianAutomationTrace; downloadStarted: boolean }> => {
  const trace: MeridianAutomationTrace = {
    method: 'js',
    usedVision: false,
    usedJsFocus: false,
    usedJsSubmit: false,
  };

  // Use JavaScript-only approach for download (less invasive than native clicks)
  const downloadScript = `(() => {
    // Multiple selector strategies for finding download button
    const downloadSelectors = [
      'a[download]',
      'button[data-action="download"]',
      'a[href*="download"]',
      '[aria-label*="download" i]',
      '.download-button',
      '#download-btn',
      '[data-testid*="download" i]',
      'button[data-download]',
      'a[data-download]'
    ];

    // Try standard selectors first
    for (const selector of downloadSelectors) {
      try {
        const btn = document.querySelector(selector);
        if (btn && btn instanceof HTMLElement) {
          btn.click();
          return { success: true, method: 'selector', selector };
        }
      } catch (e) {
        // Continue to next selector
      }
    }

    // Look for any button or link with download text
    const allButtons = Array.from(document.querySelectorAll('button, a, [role="button"]'));
    for (const btn of allButtons) {
      const text = (btn.textContent || '').toLowerCase();
      const ariaLabel = (btn.getAttribute('aria-label') || '').toLowerCase();
      const title = (btn.getAttribute('title') || '').toLowerCase();

      if (text.includes('download') || ariaLabel.includes('download') || title.includes('download') ||
          text.includes('export') || ariaLabel.includes('export') || title.includes('export')) {
        if (btn instanceof HTMLElement) {
          btn.click();
          return { success: true, method: 'text-match' };
        }
      }
    }

    return { success: false, error: 'Could not find download button' };
  })()`;

  const jsResult = await runBrowserScript(
    nav.windowId,
    downloadScript,
    'Click download button via JS'
  );

  if (jsResult?.success) {
    trace.usedJsSubmit = true;
    trace.method = `js-${jsResult.method || 'click'}`;
    trace.notes = `Download initiated via ${jsResult.method}`;
    await sleep(input.waitMs);
    return { trace, downloadStarted: true };
  }

  trace.notes = jsResult?.error || 'Could not find download button.';
  return { trace, downloadStarted: false };
};

const outputJson = (payload: MeridianToolOutput) => {
  console.log(JSON.stringify(finalizeWebToolOutput(payload), null, 2));
};

const main = async () => {
  const input = normalizeInput(resolveToolInput());
  const action = input.action as MeridianAction;
  const startedAt = Date.now();
  const isBudgetExceeded = () => Date.now() - startedAt > MAX_DURATION_MS;

  if (action === 'open') {
    await runOpenAction();
    const nav = await navigateTo(resolveTargetUrl(action, BASE_URL), input, 'Open Meridian AI');
    const view =
      input.returnView && !isBudgetExceeded()
        ? await captureView(nav.appId, 'Capture Meridian AI view')
        : {};

    const output: MeridianToolOutput = {
      success: true,
      action,
      url: nav.url,
      title: nav.title,
      windowId: nav.windowId,
      appId: nav.appId,
      capturePath: nav.capturePath,
      screenshotPath: nav.screenshotPath,
      view: {
        indexPath: view.indexPath,
        indexUri: view.indexUri,
        windowId: view.windowId,
      },
    };
    outputJson(output);
    process.exit(0);
    return;
  }

  if (action === 'login') {
    // Navigate to login page
    const nav = await navigateTo(
      resolveTargetUrl(action, BASE_URL),
      input,
      'Open Meridian AI login page'
    );

    if (isBudgetExceeded()) {
      const output: MeridianToolOutput = {
        success: false,
        action,
        url: nav.url,
        windowId: nav.windowId,
        error: 'Time budget exceeded before login.',
      };
      outputJson(output);
      process.exit(0);
      return;
    }

    await sleep(input.waitMs);
    const { trace, loggedIn } = await runLoginAction(() => performLogin(nav, input));

    const view =
      input.returnView && !isBudgetExceeded()
        ? await captureView(nav.appId, 'Capture post-login view')
        : {};

    const output: MeridianToolOutput = {
      success: loggedIn,
      action,
      url: nav.url,
      title: nav.title,
      windowId: nav.windowId,
      appId: nav.appId,
      capturePath: nav.capturePath,
      screenshotPath: nav.screenshotPath,
      loggedIn,
      automation: trace,
      view: view.indexPath
        ? {
            indexPath: view.indexPath,
            indexUri: view.indexUri,
            windowId: view.windowId,
          }
        : undefined,
      error: loggedIn ? undefined : trace.notes,
    };
    outputJson(output);
    process.exit(0);
    return;
  }

  if (action === 'download') {
    // First navigate to the app (assuming already logged in or public download)
    const nav = await navigateTo(
      resolveTargetUrl(action, BASE_URL),
      input,
      'Open Meridian AI for download'
    );

    if (isBudgetExceeded()) {
      const output: MeridianToolOutput = {
        success: false,
        action,
        url: nav.url,
        windowId: nav.windowId,
        error: 'Time budget exceeded before download.',
      };
      outputJson(output);
      process.exit(0);
      return;
    }

    await sleep(input.waitMs);
    const { trace, downloadStarted } = await runDownloadAction(() => performDownload(nav, input));

    const view =
      input.returnView && !isBudgetExceeded()
        ? await captureView(nav.appId, 'Capture post-download view')
        : {};

    const output: MeridianToolOutput = {
      success: downloadStarted,
      action,
      url: nav.url,
      title: nav.title,
      windowId: nav.windowId,
      appId: nav.appId,
      capturePath: nav.capturePath,
      screenshotPath: nav.screenshotPath,
      downloadStarted,
      automation: trace,
      view: view.indexPath
        ? {
            indexPath: view.indexPath,
            indexUri: view.indexUri,
            windowId: view.windowId,
          }
        : undefined,
      error: downloadStarted ? undefined : trace.notes,
    };
    outputJson(output);
    process.exit(0);
    return;
  }

  throw new Error(`Unknown action: ${action}`);
};

main().catch(error => {
  const output: MeridianToolOutput = {
    success: false,
    action: (resolveToolInput().action as string) || 'unknown',
    error: error instanceof Error ? error.message : String(error),
  };
  outputJson(output);
  process.exit(1);
});
