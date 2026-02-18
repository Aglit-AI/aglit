#!/usr/bin/env -S npx ts-node
import { resolveToolInput } from './shared/args';
import { runTool, sleep, unwrapToolResult, finalizeWebToolOutput } from './shared/runtime';

type BrowserType = 'chrome' | 'safari' | 'firefox' | 'edge';
type GoogleAnalyticsAction = 'ask';

type GoogleAnalyticsToolInput = {
  action: GoogleAnalyticsAction;
  query: string;
  propertyId?: string;
  windowId?: string;
  browserType?: BrowserType;
  displayNumber?: number;
  waitMs?: number;
  returnView?: boolean;
};

type ViewSummary = {
  indexPath?: string;
  indexUri?: string;
  windowId?: string;
};

type AskResult = {
  advisorOpened: boolean;
  querySubmitted: boolean;
  advisorQuery?: string;
  responseFound?: boolean;
  responseText?: string;
  responseHtml?: string;
  openMethod?: string;
  inputMethod?: string;
  submitMethod?: string;
  responseMethod?: string;
  reason?: string;
};

type GoogleAnalyticsToolOutput = {
  success: boolean;
  action: GoogleAnalyticsAction;
  query?: string;
  propertyId?: string;
  url?: string;
  title?: string;
  windowId?: string;
  appId?: string;
  capturePath?: string;
  screenshotPath?: string;
  view?: ViewSummary;
  data?: AskResult;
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

type NormalizedInput = GoogleAnalyticsToolInput & {
  action: GoogleAnalyticsAction;
  query: string;
  waitMs: number;
  returnView: boolean;
};

const BASE_URL = 'https://analytics.google.com/analytics/web/';
const DEFAULT_WAIT_MS = 1500;
const MAX_WAIT_MS = 6000;
const NAVIGATION_TIMEOUT_MS = 95_000;
const BROWSER_NAV_TIMEOUT_MS = 60_000;
const SCRIPT_TIMEOUT_MS = 25_000;
const RESPONSE_POLL_INTERVAL_MS = 1500;
const RESPONSE_POLL_ATTEMPTS = 16;

const parseString = (value: unknown): string | undefined => {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
};

const parseNumber = (value: unknown): number | undefined => {
  if (typeof value !== 'number' || !Number.isFinite(value)) return undefined;
  return value;
};

const parseBoolean = (value: unknown): boolean | undefined => {
  if (typeof value !== 'boolean') return undefined;
  return value;
};

const normalizePropertyId = (value: unknown): string | undefined => {
  const parsed = parseString(value);
  if (!parsed) return undefined;
  return parsed.replace(/^p/i, '');
};

const normalizeInput = (raw: Record<string, unknown>): NormalizedInput => {
  const action = (parseString(raw.action) || 'ask') as GoogleAnalyticsAction;
  if (action !== 'ask') {
    throw new Error(`Unsupported action "${action}". Only "ask" is supported.`);
  }

  const query = parseString(raw.query);
  if (!query) {
    throw new Error('query is required for ask action.');
  }

  const waitMs = parseNumber(raw.waitMs);
  const normalizedWaitMs = waitMs && waitMs >= 0 ? Math.min(waitMs, MAX_WAIT_MS) : DEFAULT_WAIT_MS;

  return {
    action,
    query,
    propertyId: normalizePropertyId(raw.propertyId),
    windowId: parseString(raw.windowId),
    browserType: parseString(raw.browserType) as BrowserType | undefined,
    displayNumber: parseNumber(raw.displayNumber),
    waitMs: normalizedWaitMs,
    returnView: parseBoolean(raw.returnView) ?? false,
  };
};

const buildTargetUrl = (propertyId?: string): string => {
  if (!propertyId) return BASE_URL;
  return `${BASE_URL}#/p${encodeURIComponent(propertyId)}/reports/intelligenthome`;
};

const runBrowserScript = async (
  windowId: string,
  code: string,
  reason: string,
  timeoutMs: number = SCRIPT_TIMEOUT_MS
): Promise<any> => {
  const response = await runTool({
    toolName: 'p1_browser',
    args: { action: 'execute_javascript', windowId, code, timeout: timeoutMs },
    reason,
    timeoutMs: Math.max(timeoutMs + 5000, 30_000),
  });
  const result = unwrapToolResult(response);
  return (
    (result as any)?.returnValue ??
    (result as any)?.structuredResponse?.result ??
    (result as any)?.result ??
    result
  );
};

const navigateTo = async (
  url: string,
  input: NormalizedInput,
  reason: string
): Promise<NavigationResult> => {
  const args = {
    action: 'navigate',
    url,
    timeout_ms: BROWSER_NAV_TIMEOUT_MS,
    ...(input.windowId ? { windowId: input.windowId } : {}),
    ...(input.browserType ? { browserType: input.browserType } : {}),
    ...(input.displayNumber !== undefined ? { displayNumber: input.displayNumber } : {}),
  };

  let navResponse: unknown;
  try {
    navResponse = await runTool({
      toolName: 'p1_browser',
      args,
      reason,
      timeoutMs: NAVIGATION_TIMEOUT_MS,
    });
  } catch {
    navResponse = await runTool({
      toolName: 'p1_browser',
      args: { ...args, timeout_ms: 90_000 },
      reason,
      timeoutMs: NAVIGATION_TIMEOUT_MS,
    });
  }

  const navResult = unwrapToolResult(navResponse) || {};
  const windowId = parseString(navResult.windowId) || input.windowId;
  if (!windowId) {
    throw new Error('Browser windowId missing after navigation.');
  }

  return {
    windowId,
    appId: parseString(navResult.appId),
    url: parseString(navResult.url) || url,
    title: parseString(navResult.title),
    capturePath: parseString(navResult.capturePath),
    screenshotPath: parseString(navResult.screenshotPath),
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

/**
 * Use p1_browser click action to click an element at its center point.
 */
const browserClick = async (windowId: string, x: number, y: number, reason: string) => {
  const response = await runTool({
    toolName: 'p1_browser',
    args: { action: 'click', windowId, x, y, clickType: 'left' },
    reason,
    timeoutMs: 30_000,
  });
  return unwrapToolResult(response);
};

/**
 * Use p1_browser type_text action to type real keyboard input via CDP.
 * This is far more reliable than synthetic JS events for Angular Material forms.
 */
const browserTypeText = async (
  windowId: string,
  text: string,
  options: { submit: boolean; clear: boolean },
  reason: string
) => {
  const response = await runTool({
    toolName: 'p1_browser',
    args: {
      action: 'type_text',
      windowId,
      text,
      submit_command: options.submit,
      clear_before_type: options.clear,
    },
    reason,
    timeoutMs: 30_000,
  });
  return unwrapToolResult(response);
};

/**
 * Step 1: Open the advisor panel if needed and locate the input element's center point.
 * Returns coordinates so we can use CDP click + type_text instead of synthetic events.
 */
const findAdvisorInput = async (
  windowId: string
): Promise<{
  ok: boolean;
  openMethod: string;
  inputSelector?: string;
  inputCenter?: { x: number; y: number };
  sendCenter?: { x: number; y: number };
  reason?: string;
}> => {
  const code = `(async () => {
    const delay = ms => new Promise(r => setTimeout(r, ms));
    const visible = el => {
      if (!(el instanceof HTMLElement)) return false;
      const s = getComputedStyle(el);
      const r = el.getBoundingClientRect();
      return s.display !== 'none' && s.visibility !== 'hidden' && r.width > 0 && r.height > 0;
    };
    const center = el => {
      el.scrollIntoView({ block: 'center', inline: 'center' });
      const r = el.getBoundingClientRect();
      return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + Math.min(20, r.height / 2)) };
    };

    const findVisible = (selectors, root) => {
      root = root || document;
      for (const sel of selectors) {
        try {
          const el = root.querySelector(sel);
          if (el && visible(el)) return { el, selector: sel };
        } catch {}
      }
      return null;
    };

    const advisorBtnSels = [
      'button[aria-label*="advisor" i]',
      '[role="button"][aria-label*="advisor" i]',
      'button[aria-label*="Ask Analytics" i]',
      '[role="button"][aria-label*="Ask Analytics" i]',
      'button[title*="advisor" i]',
      '[role="button"][title*="advisor" i]',
      '[data-testid*="advisor" i]',
    ];

    const inputSels = [
      'material-input.chat-input textarea',
      'textarea.textarea.input-area',
      'textarea[placeholder*="Type message" i]',
      'textarea[aria-label*="Type message" i]',
      'textarea[placeholder*="message" i]',
      'input[placeholder*="Type message" i]',
      'input[placeholder*="message" i]',
      '[role="textbox"][aria-label*="Type message" i]',
      '[contenteditable="true"][aria-label*="Type message" i]',
      'textarea[placeholder*="Ask" i]',
      'textarea',
    ];

    const sendSels = [
      'material-button.send-button button',
      'material-button.send-button',
      'material-button[aria-label*="send" i]',
      'button[aria-label*="Send" i]',
      '[role="button"][aria-label*="Send" i]',
      'button[title*="Send" i]',
      'button[data-testid*="send" i]',
    ];

    let openMethod = 'already-open';
    let field = findVisible(inputSels);

    if (!field) {
      const btn = findVisible(advisorBtnSels);
      if (btn) {
        btn.el.click();
        openMethod = 'clicked:' + btn.selector;
        for (let i = 0; i < 12; i++) {
          await delay(250);
          field = findVisible(inputSels);
          if (field) break;
        }
      }
    }

    if (!field) {
      const allTextareas = document.querySelectorAll('textarea').length;
      const allInputs = document.querySelectorAll('input[type="text"], input:not([type])').length;
      const allButtons = document.querySelectorAll('button, [role="button"]').length;
      return {
        ok: false,
        reason: 'Advisor input not found. textareas=' + allTextareas + ' inputs=' + allInputs + ' buttons=' + allButtons + ' url=' + location.href,
      };
    }

    const inputCenter = center(field.el);

    // Also try to find the send button center
    const panelRoot = field.el.closest('analytics-chat-panel, [role="dialog"], aside, section') || document.body;
    let sendCenter = null;
    const send = findVisible(sendSels, panelRoot);
    if (send && send.el instanceof HTMLElement) {
      sendCenter = center(send.el);
    } else {
      // Try finding any button with send/submit text nearby
      const buttons = Array.from(panelRoot.querySelectorAll('button, [role="button"], material-button'));
      const sendBtn = buttons.find(btn => {
        if (!(btn instanceof HTMLElement) || !visible(btn)) return false;
        const text = [
          btn.getAttribute('aria-label') || '',
          btn.getAttribute('title') || '',
          btn.textContent || '',
        ].join(' ').toLowerCase();
        return /send|submit|ask/i.test(text);
      });
      if (sendBtn instanceof HTMLElement) {
        sendCenter = center(sendBtn);
      }
    }

    return {
      ok: true,
      openMethod,
      inputSelector: field.selector,
      inputCenter,
      sendCenter,
    };
  })()`;

  return await runBrowserScript(
    windowId,
    code,
    'Find Analytics Advisor input position',
    SCRIPT_TIMEOUT_MS
  );
};

/**
 * Open advisor, click the input, type the query via CDP, and submit.
 * Uses real keyboard input (CDP type_text) instead of synthetic DOM events,
 * which is critical for Angular Material forms.
 */
const openAndSubmitQuery = async (windowId: string, query: string): Promise<AskResult> => {
  const info = await findAdvisorInput(windowId);

  if (!info || !info.ok || !info.inputCenter) {
    return {
      advisorOpened: false,
      querySubmitted: false,
      reason: info?.reason || 'Failed to find Analytics Advisor input.',
    };
  }

  // Click the input field to focus it
  await browserClick(
    windowId,
    info.inputCenter.x,
    info.inputCenter.y,
    'Click Analytics Advisor input'
  );
  await sleep(200);

  // Type the query and press Enter to submit.
  // The browser automation service now tries real CDP Input.dispatchKeyEvent for Enter
  // in extension mode, falling back to synthetic JS events.
  await browserTypeText(
    windowId,
    query,
    { submit: true, clear: true },
    'Type query and submit in Analytics Advisor'
  );

  let submitMethod = 'type-text-enter';

  // Wait briefly, then check if the query was actually submitted by looking for
  // the send button. If it's still visible and enabled, the Enter didn't work —
  // click it as a fallback.
  await sleep(800);

  const sendInfo = await runBrowserScript(
    windowId,
    `(() => {
      const visible = el => {
        if (!(el instanceof HTMLElement)) return false;
        const s = getComputedStyle(el);
        const r = el.getBoundingClientRect();
        return s.display !== 'none' && s.visibility !== 'hidden' && r.width > 0 && r.height > 0;
      };
      const center = el => {
        el.scrollIntoView({ block: 'center', inline: 'center' });
        const r = el.getBoundingClientRect();
        return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + Math.min(20, r.height / 2)) };
      };

      // Check if the input still has text (meaning Enter didn't submit)
      const inputSels = [
        'material-input.chat-input textarea',
        'textarea.textarea.input-area',
        'textarea[placeholder*="Type message" i]',
        'textarea[placeholder*="message" i]',
      ];
      let inputStillHasText = false;
      for (const sel of inputSels) {
        try {
          const el = document.querySelector(sel);
          if (el && visible(el) && (el.value || el.textContent || '').trim().length > 0) {
            inputStillHasText = true;
            break;
          }
        } catch {}
      }

      if (!inputStillHasText) {
        // Input is empty — Enter worked, query was submitted
        return { submitted: true };
      }

      // Enter didn't work — find the send button to click
      const sendSels = [
        'material-button.send-button button',
        'material-button.send-button',
        'material-button[aria-label*="send" i]',
        'button[aria-label*="Send" i]',
        '[role="button"][aria-label*="Send" i]',
        'button[title*="Send" i]',
        'button[data-testid*="send" i]',
      ];

      const panel = document.querySelector('analytics-chat-panel, [role="dialog"], aside, section') || document.body;
      for (const sel of sendSels) {
        try {
          const el = panel.querySelector(sel);
          if (el && visible(el)) return { submitted: false, sendCenter: center(el), selector: sel };
        } catch {}
      }

      const buttons = Array.from(panel.querySelectorAll('button, [role="button"], material-button'));
      for (const btn of buttons) {
        if (!(btn instanceof HTMLElement) || !visible(btn)) continue;
        const text = [
          btn.getAttribute('aria-label') || '',
          btn.getAttribute('title') || '',
          btn.textContent || '',
        ].join(' ').toLowerCase();
        if (/send|submit|ask/i.test(text)) {
          return { submitted: false, sendCenter: center(btn), selector: 'nearby-send' };
        }
      }

      return { submitted: false, noSendButton: true };
    })()`,
    'Check if query was submitted or find send button',
    8000
  );

  if (sendInfo && !sendInfo.submitted && sendInfo.sendCenter) {
    // Enter didn't work — click the send button via CDP as fallback
    await browserClick(
      windowId,
      sendInfo.sendCenter.x,
      sendInfo.sendCenter.y,
      'Click send button (Enter fallback)'
    );
    submitMethod = 'cdp-click-send:' + (sendInfo.selector || 'send');
  } else if (sendInfo?.submitted) {
    submitMethod = 'enter-cdp';
  }

  return {
    advisorOpened: true,
    querySubmitted: true,
    advisorQuery: query,
    openMethod: info.openMethod,
    inputMethod: info.inputSelector || 'cdp-click',
    submitMethod,
  };
};

/**
 * Poll for the advisor response text. The advisor streams its reply, so we
 * poll until we see stable text with data in it.
 */
const pollAdvisorResponse = async (windowId: string, originalQuery: string): Promise<AskResult> => {
  const readCode = `(() => {
    const clean = s => String(s || '').replace(/\\s+/g, ' ').trim();

    // Look for the advisor's response container — GA uses analytics-chat-panel
    const containerSels = [
      'analytics-chat-panel',
      '[data-message-author-role="assistant"]',
      '[data-message-author-role="model"]',
      'article',
      '[role="article"]',
      'div[aria-live="polite"]',
      'section[aria-live]',
    ];

    let panelRoot = null;
    for (const sel of containerSels) {
      const el = document.querySelector(sel);
      if (el) { panelRoot = el; break; }
    }

    const scope = panelRoot || document.body;

    // Capture the full innerHTML of the advisor panel for the response
    const panelHtml = panelRoot ? panelRoot.innerHTML : '';

    // Also extract text for stability detection
    const nodes = Array.from(scope.querySelectorAll('p, li, div, span, pre, td'));
    const greetings = ["hi, i'm analytics", "what can i help", "type message", "send"];

    const texts = [];
    const seen = new Set();
    for (const node of nodes) {
      if (node.querySelector('p, li, div, pre, td')) continue;
      const t = clean(node.textContent);
      if (t.length < 5) continue;
      if (seen.has(t)) continue;
      seen.add(t);
      const lower = t.toLowerCase();
      if (greetings.some(g => lower.includes(g))) continue;
      texts.push(t);
    }

    const queryLower = clean(${JSON.stringify(originalQuery)}).toLowerCase();
    const filtered = texts.filter(t => {
      const lower = t.toLowerCase();
      return lower !== queryLower && !lower.startsWith(queryLower);
    });

    const best = filtered.sort((a, b) => b.length - a.length)[0] || '';

    return {
      text: best,
      html: panelHtml,
      candidateCount: filtered.length,
      totalScanned: nodes.length,
    };
  })()`;

  let bestResponse = '';
  let bestHtml = '';
  let stableCount = 0;

  for (let attempt = 0; attempt < RESPONSE_POLL_ATTEMPTS; attempt++) {
    await sleep(RESPONSE_POLL_INTERVAL_MS);

    try {
      const result = await runBrowserScript(
        windowId,
        readCode,
        'Read Analytics Advisor response',
        10_000
      );
      const text = (typeof result?.text === 'string' ? result.text : '').trim();
      const html = (typeof result?.html === 'string' ? result.html : '').trim();

      if (text.length > bestResponse.length) {
        bestResponse = text;
        bestHtml = html;
        stableCount = 0;
      } else if (text === bestResponse && bestResponse.length > 0) {
        stableCount++;
        if (html.length > bestHtml.length) bestHtml = html;
        if (stableCount >= 2 && /\d/.test(bestResponse)) break;
        if (stableCount >= 3) break;
      }
    } catch {
      // Script execution failed, keep trying
    }
  }

  return {
    advisorOpened: true,
    querySubmitted: true,
    advisorQuery: originalQuery,
    responseFound: bestResponse.length > 0,
    responseText: bestResponse || undefined,
    responseHtml: bestHtml || undefined,
    responseMethod: 'execute-javascript-poll',
    reason: bestResponse
      ? undefined
      : 'Advisor response not visible after polling. The query was submitted successfully.',
  };
};

const run = async () => {
  const input = normalizeInput(resolveToolInput());
  const targetUrl = buildTargetUrl(input.propertyId);

  // Navigate to Google Analytics
  const nav = await navigateTo(targetUrl, input, 'Open Google Analytics');

  // Wait for the page to fully load (GA is a heavy SPA)
  await sleep(input.waitMs);

  // Submit the query directly — don't rewrite it. The advisor is an AI that understands natural language.
  const submitResult = await openAndSubmitQuery(nav.windowId, input.query);

  if (!submitResult.querySubmitted) {
    // Failed to even submit — return early with the error
    const output: GoogleAnalyticsToolOutput = {
      success: false,
      action: 'ask',
      query: input.query,
      propertyId: input.propertyId,
      url: nav.url,
      title: nav.title,
      windowId: nav.windowId,
      appId: nav.appId,
      data: submitResult,
      error: submitResult.reason || 'Failed to submit query to Analytics Advisor.',
    };
    console.log(JSON.stringify(finalizeWebToolOutput(output), null, 2));
    process.exit(1);
  }

  // Poll for the response
  const responseResult = await pollAdvisorResponse(nav.windowId, input.query);

  // Merge submit + response results
  const askResult: AskResult = {
    ...submitResult,
    ...responseResult,
  };

  const view = input.returnView
    ? await captureView(nav.appId, 'Capture Google Analytics view')
    : undefined;

  const output: GoogleAnalyticsToolOutput = {
    success: true,
    action: 'ask',
    query: input.query,
    propertyId: input.propertyId,
    url: nav.url,
    title: nav.title,
    windowId: nav.windowId,
    appId: nav.appId,
    capturePath: nav.capturePath,
    screenshotPath: nav.screenshotPath,
    view,
    data: askResult,
  };

  console.log(JSON.stringify(finalizeWebToolOutput(output), null, 2));
  process.exit(0);
};

run().catch(error => {
  console.error('[custom_web_google_analytics] Failed:', error);
  const output: GoogleAnalyticsToolOutput = {
    success: false,
    action: 'ask',
    error: error instanceof Error ? error.message : String(error),
  };
  console.log(JSON.stringify(finalizeWebToolOutput(output), null, 2));
  process.exit(1);
});
