#!/usr/bin/env -S npx ts-node
import type { MeridianToolInput, MeridianToolOutput, MeridianAutomationTrace } from './shared/action-tool-types';
import { resolveToolInput } from './shared/args';
import { runTool, sleep, unwrapToolResult } from './shared/runtime';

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
  elements?: VisionElement[];
};

type VisionElement = {
  b?: [number, number, number, number];
  t?: string;
  l?: string;
  k?: string;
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
    elements: Array.isArray(vision?.e) ? vision.e : [],
  };
};

const normalizeVisionText = (value?: string): string => {
  if (!value) return '';
  return value.toLowerCase().replace(/\s+/g, ' ').trim();
};

const findVisionElement = (elements: VisionElement[], keywords: string[]): VisionElement | null => {
  if (!elements.length) return null;
  const normalizedKeywords = keywords.map(keyword => keyword.toLowerCase());

  let best: { element: VisionElement; score: number } | null = null;
  for (const element of elements) {
    const label = normalizeVisionText(element.l);
    const text = normalizeVisionText(element.t);
    const combined = `${label} ${text}`.trim();
    if (!combined) continue;
    if (!normalizedKeywords.some(keyword => combined.includes(keyword))) continue;

    const bounds = element.b;
    const area = bounds ? bounds[2] * bounds[3] : 0;
    const kindBoost = element.k && element.k.toLowerCase().includes('button') ? 5000 : 0;
    const score = area + kindBoost;

    if (!best || score > best.score) {
      best = { element, score };
    }
  }

  return best ? best.element : null;
};

const clickElement = async (
  appId: string,
  element: VisionElement,
  reason: string
): Promise<void> => {
  if (!element.b) {
    throw new Error('Vision element missing bounds.');
  }
  const [x, y, width, height] = element.b;
  const clickX = Math.round(x + width / 2);
  const clickY = Math.round(y + height / 2);
  await runTool({
    toolName: 'p1_desktop',
    args: { action: 'click', appId, x: clickX, y: clickY },
    reason,
  });
};

const typeText = async (appId: string, text: string, reason: string) => {
  await runTool({
    toolName: 'p1_desktop',
    args: { action: 'type', appId, text },
    reason,
  });
};

const performLogin = async (
  nav: NavigationResult,
  input: NormalizedInput
): Promise<{ trace: MeridianAutomationTrace; loggedIn: boolean }> => {
  const trace: MeridianAutomationTrace = {
    method: 'vision',
    usedVision: false,
    usedJsFocus: false,
    usedJsSubmit: false,
  };

  if (!input.email || !input.password) {
    trace.notes = 'Email and password required for login.';
    return { trace, loggedIn: false };
  }

  // Try to find and fill the login form via JS first
  const loginScript = `(() => {
    const emailInput = document.querySelector('input[type="email"], input[name="email"], input[placeholder*="email" i]');
    const passwordInput = document.querySelector('input[type="password"], input[name="password"]');
    const submitBtn = document.querySelector('button[type="submit"], input[type="submit"], button:contains("Sign in"), button:contains("Log in")');

    if (emailInput && passwordInput) {
      emailInput.focus();
      emailInput.value = ${JSON.stringify(input.email)};
      emailInput.dispatchEvent(new Event('input', { bubbles: true }));

      passwordInput.focus();
      passwordInput.value = ${JSON.stringify(input.password)};
      passwordInput.dispatchEvent(new Event('input', { bubbles: true }));

      if (submitBtn) {
        submitBtn.click();
        return { success: true, method: 'js' };
      }

      // Try form submit
      const form = emailInput.form || passwordInput.form;
      if (form) {
        form.submit();
        return { success: true, method: 'form' };
      }

      return { success: false, filled: true };
    }
    return { success: false, filled: false };
  })()`;

  const jsResult = await runBrowserScript(nav.windowId, loginScript, 'Fill login form via JS');
  if (jsResult?.success) {
    trace.usedJsSubmit = true;
    trace.method = 'js-submit';
    await sleep(input.waitMs);
    return { trace, loggedIn: true };
  }

  // Fall back to vision-based login
  if (nav.appId) {
    const view = await captureView(nav.appId, 'Find login form elements');

    // Find and click email input
    const emailElement = findVisionElement(view.elements || [], ['email', 'username', 'login']);
    if (emailElement) {
      await clickElement(nav.appId, emailElement, 'Click email input');
      await sleep(300);
      await typeText(nav.appId, input.email, 'Type email');
      trace.usedVision = true;
    }

    // Find and click password input
    const passwordElement = findVisionElement(view.elements || [], ['password']);
    if (passwordElement) {
      await clickElement(nav.appId, passwordElement, 'Click password input');
      await sleep(300);
      await typeText(nav.appId, input.password, 'Type password');
      trace.usedVision = true;
    }

    // Find and click submit button
    const submitElement = findVisionElement(view.elements || [], ['sign in', 'log in', 'submit', 'continue']);
    if (submitElement) {
      await clickElement(nav.appId, submitElement, 'Click login button');
      trace.usedVision = true;
      trace.method = 'vision';
      await sleep(input.waitMs);
      return { trace, loggedIn: true };
    }
  }

  trace.notes = 'Could not find login form elements.';
  return { trace, loggedIn: false };
};

const performDownload = async (
  nav: NavigationResult,
  input: NormalizedInput
): Promise<{ trace: MeridianAutomationTrace; downloadStarted: boolean }> => {
  const trace: MeridianAutomationTrace = {
    method: 'vision',
    usedVision: false,
    usedJsFocus: false,
    usedJsSubmit: false,
  };

  // Try to find and click download button via JS first
  const downloadScript = `(() => {
    const downloadBtn = document.querySelector(
      'a[download], ' +
      'button[data-action="download"], ' +
      'a[href*="download"], ' +
      'button:contains("Download"), ' +
      '[aria-label*="download" i], ' +
      '.download-button, ' +
      '#download-btn'
    );

    if (downloadBtn) {
      downloadBtn.click();
      return { success: true, method: 'js' };
    }

    // Look for any button or link with download text
    const allButtons = Array.from(document.querySelectorAll('button, a'));
    for (const btn of allButtons) {
      const text = btn.textContent?.toLowerCase() || '';
      const ariaLabel = btn.getAttribute('aria-label')?.toLowerCase() || '';
      if (text.includes('download') || ariaLabel.includes('download')) {
        btn.click();
        return { success: true, method: 'js-text-match' };
      }
    }

    return { success: false };
  })()`;

  const jsResult = await runBrowserScript(nav.windowId, downloadScript, 'Click download button via JS');
  if (jsResult?.success) {
    trace.usedJsSubmit = true;
    trace.method = 'js-submit';
    trace.notes = `Download initiated via ${jsResult.method}`;
    await sleep(input.waitMs);
    return { trace, downloadStarted: true };
  }

  // Fall back to vision-based download
  if (nav.appId) {
    const view = await captureView(nav.appId, 'Find download button');

    const downloadElement = findVisionElement(view.elements || [], ['download', 'export', 'save']);
    if (downloadElement) {
      await clickElement(nav.appId, downloadElement, 'Click download button');
      trace.usedVision = true;
      trace.method = 'vision';
      await sleep(input.waitMs);
      return { trace, downloadStarted: true };
    }
  }

  trace.notes = 'Could not find download button.';
  return { trace, downloadStarted: false };
};

const outputJson = (payload: MeridianToolOutput) => {
  console.log(JSON.stringify(payload, null, 2));
};

const main = async () => {
  const input = normalizeInput(resolveToolInput());
  const action = input.action as MeridianAction;
  const startedAt = Date.now();
  const isBudgetExceeded = () => Date.now() - startedAt > MAX_DURATION_MS;

  if (action === 'open') {
    const nav = await navigateTo(BASE_URL, input, 'Open Meridian AI');
    const view = input.returnView && !isBudgetExceeded()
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
    return;
  }

  if (action === 'login') {
    // Navigate to login page
    const loginUrl = `${BASE_URL}/login`;
    const nav = await navigateTo(loginUrl, input, 'Open Meridian AI login page');

    if (isBudgetExceeded()) {
      const output: MeridianToolOutput = {
        success: false,
        action,
        url: nav.url,
        windowId: nav.windowId,
        error: 'Time budget exceeded before login.',
      };
      outputJson(output);
      return;
    }

    await sleep(input.waitMs);
    const { trace, loggedIn } = await performLogin(nav, input);

    const view = input.returnView && !isBudgetExceeded()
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
      view: view.indexPath ? {
        indexPath: view.indexPath,
        indexUri: view.indexUri,
        windowId: view.windowId,
      } : undefined,
      error: loggedIn ? undefined : trace.notes,
    };
    outputJson(output);
    return;
  }

  if (action === 'download') {
    // First navigate to the app (assuming already logged in or public download)
    const nav = await navigateTo(BASE_URL, input, 'Open Meridian AI for download');

    if (isBudgetExceeded()) {
      const output: MeridianToolOutput = {
        success: false,
        action,
        url: nav.url,
        windowId: nav.windowId,
        error: 'Time budget exceeded before download.',
      };
      outputJson(output);
      return;
    }

    await sleep(input.waitMs);
    const { trace, downloadStarted } = await performDownload(nav, input);

    const view = input.returnView && !isBudgetExceeded()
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
      view: view.indexPath ? {
        indexPath: view.indexPath,
        indexUri: view.indexUri,
        windowId: view.windowId,
      } : undefined,
      error: downloadStarted ? undefined : trace.notes,
    };
    outputJson(output);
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
  process.exitCode = 1;
});
