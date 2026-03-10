#!/usr/bin/env -S npx ts-node
import { resolveToolInput } from './shared/args';
import { runTool, sleep, unwrapToolResult, finalizeWebToolOutput } from './shared/runtime';
import { resolveTargetUrl } from './actions/resolve-target-url';
import { runOpenAction } from './actions/open';
import { runOpenSitemapsAction } from './actions/open-sitemaps';
import { runInspectUrlAction } from './actions/inspect-url';
import { runSubmitSitemapAction } from './actions/submit-sitemap';

type SearchConsoleAction = 'open' | 'open_sitemaps' | 'submit_sitemap' | 'inspect_url';

type BrowserType = 'chrome' | 'safari' | 'firefox' | 'edge';

type SearchConsoleToolInput = {
  action: SearchConsoleAction;
  propertyUrl?: string;
  sitemapUrl?: string;
  inspectionUrl?: string;
  windowId?: string;
  browserType?: BrowserType;
  displayNumber?: number;
  waitMs?: number;
  returnView?: boolean;
  dryRun?: boolean;
};

type SearchConsoleToolOutput = {
  success: boolean;
  action: SearchConsoleAction;
  propertyUrl?: string;
  sitemapUrl?: string;
  inspectionUrl?: string;
  url?: string;
  title?: string;
  windowId?: string;
  appId?: string;
  capturePath?: string;
  screenshotPath?: string;
  statusText?: string;
  submissionAttempted?: boolean;
  submissionConfirmed?: boolean;
  loginRequired?: boolean;
  dryRun?: boolean;
  view?: {
    indexPath?: string;
    indexUri?: string;
    windowId?: string;
  };
  data?: Record<string, unknown>;
  error?: string;
};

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

type SubmitAttemptResult = {
  currentUrl?: string;
  pageTitle?: string;
  loginRequired: boolean;
  inputFound: boolean;
  inputVisible: boolean;
  inputDescriptor?: string;
  filledValue?: string;
  submitButtonFound: boolean;
  submitButtonLabel?: string;
  clickedSubmit: boolean;
  statusText?: string;
  note?: string;
};

type StatusProbeResult = {
  statusText?: string;
  recentSitemapEntry?: string;
};

const SEARCH_CONSOLE_HOME_URL = 'https://search.google.com/search-console';
const DEFAULT_WAIT_MS = 1200;
const DEFAULT_POST_SUBMIT_WAIT_MS = 1800;
const MAX_WAIT_MS = 10000;

const parseString = (value: unknown): string | undefined => {
  if (typeof value !== 'string') {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
};

const parseNumber = (value: unknown): number | undefined => {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return undefined;
  }
  return value;
};

const parseBoolean = (value: unknown): boolean | undefined => {
  if (typeof value !== 'boolean') {
    return undefined;
  }
  return value;
};

type NormalizedInput = SearchConsoleToolInput & {
  action: SearchConsoleAction;
  waitMs: number;
  returnView: boolean;
  dryRun: boolean;
};

const normalizeInput = (raw: Record<string, unknown>): NormalizedInput => {
  const action = (parseString(raw.action) || 'open') as SearchConsoleAction;
  const allowedActions: SearchConsoleAction[] = [
    'open',
    'open_sitemaps',
    'submit_sitemap',
    'inspect_url',
  ];
  if (!allowedActions.includes(action)) {
    throw new Error(`Unsupported action "${action}".`);
  }

  const waitMs = parseNumber(raw.waitMs);

  const normalized: NormalizedInput = {
    action,
    propertyUrl: parseString(raw.propertyUrl),
    sitemapUrl: parseString(raw.sitemapUrl),
    inspectionUrl: parseString(raw.inspectionUrl),
    windowId: parseString(raw.windowId),
    browserType: parseString(raw.browserType) as BrowserType | undefined,
    displayNumber: parseNumber(raw.displayNumber),
    waitMs: waitMs && waitMs >= 0 ? Math.min(waitMs, MAX_WAIT_MS) : DEFAULT_WAIT_MS,
    returnView: parseBoolean(raw.returnView) ?? false,
    dryRun: parseBoolean(raw.dryRun) ?? false,
  };

  if (
    (action === 'open_sitemaps' || action === 'submit_sitemap' || action === 'inspect_url') &&
    !normalized.propertyUrl
  ) {
    throw new Error(
      'propertyUrl is required for this action (e.g. "https://aglit.ai/" or "sc-domain:aglit.ai").'
    );
  }

  if (action === 'submit_sitemap' && !normalized.sitemapUrl) {
    throw new Error('sitemapUrl is required for submit_sitemap (e.g. "sitemap.xml").');
  }

  if (action === 'inspect_url' && !normalized.inspectionUrl) {
    throw new Error('inspectionUrl is required for inspect_url.');
  }

  return normalized;
};

const buildSitemapsUrl = (propertyUrl: string): string => {
  const url = new URL(`${SEARCH_CONSOLE_HOME_URL}/sitemaps`);
  url.searchParams.set('resource_id', propertyUrl);
  return url.toString();
};

const buildInspectionUrl = (propertyUrl: string, inspectionUrl: string): string => {
  const url = new URL(SEARCH_CONSOLE_HOME_URL);
  url.searchParams.set('resource_id', propertyUrl);
  url.searchParams.set('inspection_url', inspectionUrl);
  return url.toString();
};

const normalizeSitemapFieldValue = (sitemapUrl: string, propertyUrl: string): string => {
  const trimmed = sitemapUrl.trim();
  if (!trimmed) {
    return trimmed;
  }

  if (/^https?:\/\//i.test(trimmed)) {
    try {
      const sitemap = new URL(trimmed);
      const property = /^https?:\/\//i.test(propertyUrl) ? new URL(propertyUrl) : null;
      if (property && sitemap.origin === property.origin) {
        return `${sitemap.pathname}${sitemap.search}`.replace(/^\/+/, '');
      }
      return `${sitemap.hostname}${sitemap.pathname}${sitemap.search}`.replace(/^\/+/, '');
    } catch {
      return trimmed.replace(/^\/+/, '');
    }
  }

  return trimmed.replace(/^\/+/, '');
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

const runBrowserScript = async (
  windowId: string,
  code: string,
  reason: string,
  timeoutMs: number = 15000
): Promise<unknown> => {
  const response = await runTool({
    toolName: 'p1_browser',
    args: {
      action: 'execute_javascript',
      windowId,
      code,
      timeout: timeoutMs,
    },
    reason,
    timeoutMs: Math.max(timeoutMs + 5000, 20000),
  });

  const result = unwrapToolResult(response);
  const envelope = (result || {}) as {
    returnValue?: unknown;
    structuredResponse?: { result?: unknown };
    result?: unknown;
  };
  return envelope.returnValue ?? envelope.structuredResponse?.result ?? envelope.result ?? result;
};

const submitSitemap = async (
  windowId: string,
  sitemapFieldValue: string,
  dryRun: boolean
): Promise<SubmitAttemptResult> => {
  const script = `(() => {
    const normalize = value => String(value || '').replace(/\\s+/g, ' ').trim();
    const desiredValue = ${JSON.stringify(sitemapFieldValue)};
    const dryRun = ${dryRun ? 'true' : 'false'};

    const bodyText = normalize(document.body?.innerText || '');
    const loginRequired =
      /accounts.google.com\\/signin/i.test(String(location.href || '')) ||
      /\\bsign in\\b/i.test(bodyText) ||
      /to continue to search console/i.test(bodyText);

    const allInputs = Array.from(document.querySelectorAll('input, textarea'));
    const visibleInputs = allInputs.filter(node => {
      const style = window.getComputedStyle(node);
      const rect = node.getBoundingClientRect();
      return !node.disabled && style.visibility !== 'hidden' && style.display !== 'none' && rect.width > 0 && rect.height > 0;
    });

    const candidateInput = visibleInputs.find(node => {
      const labels = [
        node.getAttribute('aria-label') || '',
        node.getAttribute('placeholder') || '',
        node.getAttribute('name') || '',
        node.getAttribute('id') || '',
        node.closest('[aria-label]')?.getAttribute('aria-label') || '',
        node.closest('label')?.textContent || ''
      ]
        .join(' ')
        .toLowerCase();
      return labels.includes('sitemap') || labels.includes('site map');
    }) || visibleInputs.find(node => (node.getAttribute('type') || 'text') === 'text');

    const setValue = (element, value) => {
      const prototype = Object.getPrototypeOf(element);
      const descriptor = Object.getOwnPropertyDescriptor(prototype, 'value');
      if (descriptor && typeof descriptor.set === 'function') {
        descriptor.set.call(element, value);
      } else {
        element.value = value;
      }
      element.dispatchEvent(new Event('input', { bubbles: true }));
      element.dispatchEvent(new Event('change', { bubbles: true }));
    };

    if (candidateInput) {
      candidateInput.focus();
      setValue(candidateInput, desiredValue);
    }

    const buttonCandidates = Array.from(document.querySelectorAll('button, [role="button"]'));
    const submitButton = buttonCandidates.find(node => {
      const text = normalize(node.textContent || node.getAttribute('aria-label') || '').toLowerCase();
      if (!text) {
        return false;
      }
      if (node.getAttribute('aria-disabled') === 'true' || node.disabled) {
        return false;
      }
      return text.includes('submit') || text.includes('add');
    });

    let clickedSubmit = false;
    if (candidateInput && submitButton && !dryRun) {
      submitButton.click();
      clickedSubmit = true;
    }

    const statusNodes = Array.from(
      document.querySelectorAll('[role="alert"], [aria-live="polite"], [aria-live="assertive"], .mat-mdc-snack-bar-label, .goog-toast')
    );

    const statusText = statusNodes
      .map(node => normalize(node.textContent || ''))
      .filter(Boolean)
      .join(' | ')
      .slice(0, 500);

    return {
      currentUrl: String(location.href || ''),
      pageTitle: String(document.title || ''),
      loginRequired,
      inputFound: Boolean(candidateInput),
      inputVisible: Boolean(candidateInput),
      inputDescriptor: candidateInput
        ? normalize(
            [
              candidateInput.getAttribute('aria-label') || '',
              candidateInput.getAttribute('placeholder') || '',
              candidateInput.getAttribute('name') || '',
              candidateInput.getAttribute('id') || ''
            ].join(' ')
          )
        : '',
      filledValue: candidateInput ? String(candidateInput.value || '') : '',
      submitButtonFound: Boolean(submitButton),
      submitButtonLabel: submitButton
        ? normalize(submitButton.textContent || submitButton.getAttribute('aria-label') || '')
        : '',
      clickedSubmit,
      statusText,
      note: dryRun ? 'dry_run' : ''
    };
  })();`;

  const result = (await runBrowserScript(
    windowId,
    script,
    'Fill Search Console sitemap input and submit',
    18000
  )) as SubmitAttemptResult;

  return {
    ...result,
    loginRequired: Boolean(result?.loginRequired),
    inputFound: Boolean(result?.inputFound),
    inputVisible: Boolean(result?.inputVisible),
    submitButtonFound: Boolean(result?.submitButtonFound),
    clickedSubmit: Boolean(result?.clickedSubmit),
  };
};

const probeSubmissionStatus = async (windowId: string): Promise<StatusProbeResult> => {
  const script = `(() => {
    const normalize = value => String(value || '').replace(/\\s+/g, ' ').trim();

    const statusNodes = Array.from(
      document.querySelectorAll('[role="alert"], [aria-live="polite"], [aria-live="assertive"], .mat-mdc-snack-bar-label, .goog-toast')
    );
    const statusText = statusNodes
      .map(node => normalize(node.textContent || ''))
      .filter(Boolean)
      .join(' | ')
      .slice(0, 500);

    const tableRows = Array.from(document.querySelectorAll('tr, [role="row"]'));
    const recentSitemapEntry = tableRows
      .map(row => normalize(row.textContent || ''))
      .find(text => /sitemap|submitted|last read|success|couldn't fetch|could not fetch/i.test(text));

    return {
      statusText,
      recentSitemapEntry: recentSitemapEntry || ''
    };
  })();`;

  const result = (await runBrowserScript(
    windowId,
    script,
    'Probe Search Console sitemap submission status',
    15000
  )) as StatusProbeResult;

  return result || {};
};

const capturePageHint = async (windowId: string): Promise<Record<string, unknown>> => {
  const script = `(() => {
    const normalize = value => String(value || '').replace(/\\s+/g, ' ').trim();
    const text = normalize(document.body?.innerText || '').slice(0, 1200);
    const links = Array.from(document.querySelectorAll('a[href]'))
      .slice(0, 8)
      .map(node => ({
        text: normalize(node.textContent || '').slice(0, 90),
        href: String(node.href || '').slice(0, 260)
      }))
      .filter(item => item.text || item.href);
    return {
      url: String(location.href || ''),
      title: String(document.title || ''),
      textHint: text,
      links
    };
  })();`;

  return ((await runBrowserScript(windowId, script, 'Capture Search Console page hint', 12000)) ||
    {}) as Record<string, unknown>;
};

const buildSubmissionConfirmation = (statusText?: string, recentEntry?: string): boolean => {
  const combined = `${statusText || ''} ${recentEntry || ''}`.toLowerCase();
  if (!combined.trim()) {
    return false;
  }
  return (
    combined.includes('submitted') ||
    combined.includes('success') ||
    combined.includes('pending') ||
    combined.includes('processing') ||
    combined.includes('received')
  );
};

let lastAction: SearchConsoleAction = 'open';

const run = async () => {
  const rawInput = resolveToolInput();
  const input = normalizeInput(rawInput);
  lastAction = input.action;

  const targetUrl = resolveTargetUrl(
    input,
    SEARCH_CONSOLE_HOME_URL,
    buildSitemapsUrl,
    buildInspectionUrl
  );
  const nav = await navigateTo(targetUrl, input, 'Open Google Search Console');

  if (input.waitMs) {
    await sleep(input.waitMs);
  }
  if (input.action === 'open') await runOpenAction();
  if (input.action === 'open_sitemaps') await runOpenSitemapsAction();
  if (input.action === 'inspect_url') await runInspectUrlAction();

  const data: Record<string, unknown> = {
    targetUrl,
  };

  let statusText: string | undefined;
  let submissionAttempted: boolean | undefined;
  let submissionConfirmed: boolean | undefined;
  let loginRequired: boolean | undefined;

  if (input.action === 'submit_sitemap') {
    const normalizedSitemapValue = normalizeSitemapFieldValue(
      input.sitemapUrl!,
      input.propertyUrl!
    );
    data.normalizedSitemapValue = normalizedSitemapValue;

    const submitAttempt = (await runSubmitSitemapAction(() =>
      submitSitemap(nav.windowId, normalizedSitemapValue, input.dryRun)
    )) as SubmitAttemptResult;
    data.submitAttempt = submitAttempt;

    loginRequired = submitAttempt.loginRequired;
    if (submitAttempt.loginRequired) {
      throw new Error('Google login required in this browser session before sitemap submission.');
    }

    if (!submitAttempt.inputFound) {
      throw new Error('Could not find the sitemap input on the Search Console sitemaps page.');
    }

    if (!submitAttempt.submitButtonFound) {
      throw new Error('Could not find the sitemap submit button on the Search Console page.');
    }

    submissionAttempted = !input.dryRun && submitAttempt.clickedSubmit;

    if (!input.dryRun && !submitAttempt.clickedSubmit) {
      throw new Error('Sitemap submit button was located but could not be clicked.');
    }

    statusText = submitAttempt.statusText;

    if (!input.dryRun && submitAttempt.clickedSubmit) {
      await sleep(DEFAULT_POST_SUBMIT_WAIT_MS);
      const statusProbe = await probeSubmissionStatus(nav.windowId);
      data.statusProbe = statusProbe;
      statusText = statusProbe.statusText || statusText;
      submissionConfirmed = buildSubmissionConfirmation(statusText, statusProbe.recentSitemapEntry);
    } else {
      submissionConfirmed = false;
    }
  }

  const pageHint = await capturePageHint(nav.windowId);
  data.pageHint = pageHint;

  const view = input.returnView
    ? await captureView(nav.appId, 'Capture Search Console desktop view')
    : undefined;

  const output: SearchConsoleToolOutput = {
    success: true,
    action: input.action,
    propertyUrl: input.propertyUrl,
    sitemapUrl: input.sitemapUrl,
    inspectionUrl: input.inspectionUrl,
    url: nav.url,
    title: nav.title,
    windowId: nav.windowId,
    appId: nav.appId,
    capturePath: nav.capturePath,
    screenshotPath: nav.screenshotPath,
    statusText,
    submissionAttempted,
    submissionConfirmed,
    loginRequired,
    dryRun: input.dryRun,
    view,
    data,
  };

  console.log(JSON.stringify(finalizeWebToolOutput(output), null, 2));
  process.exit(0);
};

run().catch(error => {
  const output: SearchConsoleToolOutput = {
    success: false,
    action: lastAction,
    error: error instanceof Error ? error.message : String(error),
  };
  console.log(JSON.stringify(finalizeWebToolOutput(output), null, 2));
  process.exit(1);
});
