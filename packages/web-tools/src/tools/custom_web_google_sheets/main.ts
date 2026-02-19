#!/usr/bin/env -S npx ts-node
import type {
  GoogleSheetsGeminiToolInput,
  GoogleSheetsGeminiToolOutput,
} from './shared/action-tool-types';
import { resolveToolInput } from './shared/args';
import { runTool, sleep, unwrapToolResult, finalizeWebToolOutput } from './shared/runtime';

type GoogleSheetsGeminiAction = GoogleSheetsGeminiToolInput['action'];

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

const DEFAULT_SHEET_URL =
  'https://docs.google.com/spreadsheets/d/1jJUUnX8oL9asL7wt1S1lD-gOzL0krgRqkpRXGhEFA5I/edit?gid=0#gid=0';
const DEFAULT_WAIT_MS = 1200;
const DEFAULT_RESPONSE_TIMEOUT_MS = 45000;
const RESPONSE_POLL_MS = 1500;

const parseString = (value: unknown): string | undefined => {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed ? trimmed : undefined;
};

const parseStringOrNumber = (value: unknown): string | undefined => {
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return parseString(value);
};

const parseNumber = (value: unknown): number | undefined => {
  if (typeof value !== 'number' || !Number.isFinite(value)) return undefined;
  return value;
};

const parseBoolean = (value: unknown): boolean | undefined => {
  if (typeof value !== 'boolean') return undefined;
  return value;
};

const normalizeSheetUrl = (raw?: string): string => {
  const candidate = raw || DEFAULT_SHEET_URL;
  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    throw new Error(`Invalid sheetUrl "${candidate}".`);
  }
  if (parsed.hostname !== 'docs.google.com' || !parsed.pathname.includes('/spreadsheets/')) {
    throw new Error('sheetUrl must be a Google Sheets URL under docs.google.com/spreadsheets.');
  }
  return parsed.toString();
};

const isPromptAction = (action: GoogleSheetsGeminiAction): boolean => {
  return (
    action === 'ask_gemini' ||
    action === 'format_sheet' ||
    action === 'analyze_sheet' ||
    action === 'modify_sheet'
  );
};

const resolvePrompt = (action: GoogleSheetsGeminiAction, prompt?: string): string => {
  if (prompt) return prompt;
  if (action === 'analyze_sheet') {
    return 'Analyze this spreadsheet and summarize key trends, outliers, and recommended next actions.';
  }
  throw new Error(`prompt is required for ${action} action.`);
};

type NormalizedInput = GoogleSheetsGeminiToolInput & {
  action: GoogleSheetsGeminiAction;
  sheetUrl: string;
  sheetWindowId?: string;
  geminiWindowId?: string;
  waitMs: number;
  waitForResponse: boolean;
  responseTimeoutMs: number;
  openSheetFirst: boolean;
  useBrowserActions: boolean;
  returnView: boolean;
};

const normalizeInput = (raw: Record<string, unknown>): NormalizedInput => {
  const action = (parseString(raw.action) || 'open_sheet') as GoogleSheetsGeminiAction;
  const allowed: GoogleSheetsGeminiAction[] = [
    'open',
    'open_sheet',
    'open_gemini',
    'switch_account',
    'ask_gemini',
    'format_sheet',
    'analyze_sheet',
    'modify_sheet',
  ];
  if (!allowed.includes(action)) {
    throw new Error(`Unsupported action "${action}".`);
  }

  const waitMs = parseNumber(raw.waitMs) ?? parseNumber(raw.wait_ms);
  const responseTimeoutMs =
    parseNumber(raw.responseTimeoutMs) ?? parseNumber(raw.response_timeout_ms);

  const fallbackWindowId = parseStringOrNumber(raw.windowId) ?? parseStringOrNumber(raw.window_id);
  const sheetWindowId =
    parseStringOrNumber(raw.sheetWindowId) ??
    parseStringOrNumber(raw.sheet_window_id) ??
    fallbackWindowId;
  const geminiWindowId =
    parseStringOrNumber(raw.geminiWindowId) ?? parseStringOrNumber(raw.gemini_window_id);

  const normalizedWaitMs = waitMs && waitMs >= 0 ? Math.min(waitMs, 10000) : DEFAULT_WAIT_MS;
  const normalizedResponseTimeoutMs =
    responseTimeoutMs && responseTimeoutMs >= 1000
      ? Math.min(responseTimeoutMs, 120000)
      : DEFAULT_RESPONSE_TIMEOUT_MS;

  return {
    action,
    prompt: parseString(raw.prompt),
    sheetUrl: normalizeSheetUrl(parseString(raw.sheetUrl) ?? parseString(raw.sheet_url)),
    openSheetFirst: parseBoolean(raw.openSheetFirst) ?? parseBoolean(raw.open_sheet_first) ?? true,
    waitForResponse:
      parseBoolean(raw.waitForResponse) ?? parseBoolean(raw.wait_for_response) ?? true,
    responseTimeoutMs: normalizedResponseTimeoutMs,
    useBrowserActions:
      parseBoolean(raw.useBrowserActions) ?? parseBoolean(raw.use_browser_actions) ?? true,
    sheetWindowId,
    geminiWindowId,
    windowId: fallbackWindowId,
    browserType: (parseString(raw.browserType) ??
      parseString(raw.browser_type)) as GoogleSheetsGeminiToolInput['browserType'],
    displayNumber: parseNumber(raw.displayNumber) ?? parseNumber(raw.display_number),
    waitMs: normalizedWaitMs,
    returnView: parseBoolean(raw.returnView) ?? parseBoolean(raw.return_view) ?? false,
  };
};

const navigateTo = async (
  url: string,
  input: NormalizedInput,
  reason: string,
  windowId?: string
): Promise<NavigationResult> => {
  const navResponse = await runTool({
    toolName: 'p1_browser',
    args: {
      action: 'navigate',
      url,
      ...(windowId ? { windowId } : {}),
      ...(input.browserType ? { browserType: input.browserType } : {}),
      ...(input.displayNumber !== undefined ? { displayNumber: input.displayNumber } : {}),
    },
    reason,
  });

  const navResult = unwrapToolResult(navResponse) || {};
  const resolvedWindowId = navResult.windowId || windowId;
  if (!resolvedWindowId) {
    throw new Error('Browser windowId missing after navigation.');
  }

  return {
    windowId: resolvedWindowId,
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

const parsePossiblyJson = (value: unknown): unknown => {
  if (typeof value !== 'string') return value;
  const trimmed = value.trim();
  if (!trimmed) return value;
  if (
    !(
      (trimmed.startsWith('{') && trimmed.endsWith('}')) ||
      (trimmed.startsWith('[') && trimmed.endsWith(']'))
    )
  ) {
    return value;
  }
  try {
    return JSON.parse(trimmed);
  } catch {
    return value;
  }
};

const runSheetScript = async (
  windowId: string,
  code: string,
  reason: string,
  timeoutMs = 30000
): Promise<any> => {
  const response = await runTool({
    toolName: 'p1_browser',
    args: {
      action: 'execute_javascript',
      windowId,
      timeout: Math.min(timeoutMs, 60000),
      code,
    },
    reason,
    timeoutMs: Math.max(timeoutMs, 30000),
  });
  const result = unwrapToolResult(response) || {};
  const returnValue =
    (result as any).returnValue ??
    (result as any)?.structuredResponse?.result ??
    (result as any).result ??
    result;
  return parsePossiblyJson(returnValue);
};

const openInSheetGeminiPanel = async (
  windowId: string
): Promise<{ clicked: boolean; alreadyOpen?: boolean; label?: string }> => {
  const script = `(() => {
    const normalize = value => String(value || '').replace(/\\s+/g, ' ').trim().toLowerCase();
    const isVisible = element => {
      if (!(element instanceof HTMLElement)) return false;
      const style = window.getComputedStyle(element);
      if (style.display === 'none' || style.visibility === 'hidden') return false;
      const rect = element.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0;
    };

    const panel = document.querySelector('[role="complementary"]');
    const panelInput = panel?.querySelector(
      'textarea[aria-label*="Ask Gemini"], textarea[placeholder*="Ask Gemini"], textarea, [contenteditable="true"][aria-label*="Ask Gemini"], [contenteditable="true"]'
    );
    if (panelInput) {
      return { clicked: false, alreadyOpen: true, label: 'already-open' };
    }

    const selectorOrder = [
      'button[aria-label="Ask Gemini"]',
      '[role="button"][aria-label="Ask Gemini"]',
      'button[aria-label*="Ask Gemini"]',
      '[role="button"][aria-label*="Ask Gemini"]',
    ];

    let target = null;
    let selectorUsed = null;
    for (const selector of selectorOrder) {
      const found = Array.from(document.querySelectorAll(selector)).find(isVisible) || null;
      if (found) {
        target = found;
        selectorUsed = selector;
        break;
      }
    }

    if (!target || !selectorUsed) {
      const textCandidates = Array.from(
        document.querySelectorAll('button, [role="button"], [aria-label], [title]')
      ).filter(isVisible);
      const textMatch = textCandidates.find(element => {
        const label = normalize(
          element.getAttribute('aria-label') ||
            element.getAttribute('title') ||
            element.textContent ||
            ''
        );
        return label === 'ask gemini' || label.includes('summarize this data') || label === 'gemini';
      });
      if (!textMatch) return { clicked: false };
      const fallbackLabel =
        textMatch.getAttribute('aria-label') ||
        textMatch.getAttribute('title') ||
        (textMatch.textContent || '').trim() ||
        'Gemini';
      textMatch.click();
      return { clicked: true, label: fallbackLabel, selectorUsed: 'text-match-fallback' };
    }

    const label =
      target.getAttribute('aria-label') ||
      target.getAttribute('title') ||
      (target.textContent || '').trim() ||
      'Ask Gemini';
    target.click();
    return { clicked: true, label, selectorUsed };
  })();`;

  const result = (await runSheetScript(windowId, script, 'Open in-sheet Gemini panel')) as
    | { clicked?: boolean; alreadyOpen?: boolean; label?: string }
    | undefined;

  return {
    clicked: Boolean(result?.clicked),
    ...(result?.alreadyOpen ? { alreadyOpen: true } : {}),
    ...(result?.label ? { label: result.label } : {}),
  };
};

const clickAskSomethingElse = async (
  windowId: string
): Promise<{ clicked: boolean; label?: string }> => {
  const script = `(() => {
    const normalize = value => String(value || '').replace(/\\s+/g, ' ').trim().toLowerCase();
    const isVisible = element => {
      if (!(element instanceof HTMLElement)) return false;
      const style = window.getComputedStyle(element);
      if (style.display === 'none' || style.visibility === 'hidden') return false;
      const rect = element.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0;
    };

    const panel = document.querySelector('[role="complementary"]');
    if (!panel) return { clicked: false };

    const candidates = Array.from(panel.querySelectorAll('button, [role="button"]')).filter(isVisible);
    const target = candidates.find(element => {
      const label = normalize(
        element.getAttribute('aria-label') ||
          element.getAttribute('title') ||
          element.textContent ||
          ''
      );
      return label.includes('ask something else');
    });

    if (!target) return { clicked: false };

    const label =
      target.getAttribute('aria-label') ||
      target.getAttribute('title') ||
      (target.textContent || '').trim() ||
      'Ask something else';
    target.click();
    return { clicked: true, label };
  })();`;

  const result = (await runSheetScript(
    windowId,
    script,
    'Reset Gemini panel to ask something else'
  )) as { clicked?: boolean; label?: string } | undefined;

  return {
    clicked: Boolean(result?.clicked),
    ...(result?.label ? { label: result.label } : {}),
  };
};

const focusGeminiInput = async (
  windowId: string
): Promise<{ focused: boolean; kind?: string; placeholder?: string; selector?: string }> => {
  const script = `(() => {
    const isVisible = element => {
      if (!(element instanceof HTMLElement)) return false;
      const style = window.getComputedStyle(element);
      if (style.display === 'none' || style.visibility === 'hidden') return false;
      const rect = element.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0;
    };

    const selectors = [
      '[role="complementary"] textarea[aria-label*="Ask Gemini"]',
      '[role="complementary"] textarea[placeholder*="Ask Gemini"]',
      '[role="complementary"] textarea',
      '[role="complementary"] [contenteditable="true"][aria-label*="Ask Gemini"]',
      '[role="complementary"] [contenteditable="true"]',
    ];

    let target = null;
    let selectorUsed = null;
    for (const selector of selectors) {
      const found = Array.from(document.querySelectorAll(selector)).find(isVisible) || null;
      if (found) {
        target = found;
        selectorUsed = selector;
        break;
      }
    }

    if (!target || !selectorUsed) return { focused: false };

    target.focus();
    return {
      focused: true,
      selector: selectorUsed,
      kind: target.tagName.toLowerCase(),
      placeholder:
        target.getAttribute('placeholder') ||
        target.getAttribute('aria-label') ||
        target.getAttribute('title') ||
        undefined,
    };
  })();`;

  const result = (await runSheetScript(windowId, script, 'Focus in-sheet Gemini input')) as
    | { focused?: boolean; kind?: string; placeholder?: string; selector?: string }
    | undefined;

  return {
    focused: Boolean(result?.focused),
    ...(result?.selector ? { selector: result.selector } : {}),
    ...(result?.kind ? { kind: result.kind } : {}),
    ...(result?.placeholder ? { placeholder: result.placeholder } : {}),
  };
};

const sendPromptToSheetGemini = async (
  input: NormalizedInput,
  windowId: string,
  prompt: string
): Promise<{ sent: boolean; method: string; selector?: string }> => {
  const focus = await focusGeminiInput(windowId);
  if (!focus.focused) {
    throw new Error('Could not find Gemini input in the Google Sheets panel.');
  }

  if (input.useBrowserActions) {
    try {
      await runTool({
        toolName: 'p1_browser',
        args: {
          action: 'type_text',
          windowId,
          text: prompt,
          clear_before_type: true,
          submit_command: true,
        },
        reason: 'Type prompt and press Enter in Google Sheets Gemini panel',
        timeoutMs: 90000,
      });

      return {
        sent: true,
        method: 'browser_type_text_enter',
        ...(focus.selector ? { selector: focus.selector } : {}),
      };
    } catch {
      // Fall through to JS-based fallback when browser typing is unavailable.
    }
  }

  const script = `(() => {
    const value = ${JSON.stringify(prompt)};
    const isVisible = element => {
      if (!(element instanceof HTMLElement)) return false;
      const style = window.getComputedStyle(element);
      if (style.display === 'none' || style.visibility === 'hidden') return false;
      const rect = element.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0;
    };

    const selectors = [
      '[role="complementary"] textarea[aria-label*="Ask Gemini"]',
      '[role="complementary"] textarea[placeholder*="Ask Gemini"]',
      '[role="complementary"] textarea',
      '[role="complementary"] [contenteditable="true"][aria-label*="Ask Gemini"]',
      '[role="complementary"] [contenteditable="true"]',
    ];

    let target = null;
    let selectorUsed = null;
    for (const selector of selectors) {
      const found = Array.from(document.querySelectorAll(selector)).find(isVisible) || null;
      if (found) {
        target = found;
        selectorUsed = selector;
        break;
      }
    }

    if (!target || !selectorUsed) return { sent: false };

    const emitEnter = element => {
      element.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true }));
      element.dispatchEvent(new KeyboardEvent('keypress', { key: 'Enter', code: 'Enter', bubbles: true }));
      element.dispatchEvent(new KeyboardEvent('keyup', { key: 'Enter', code: 'Enter', bubbles: true }));
    };

    const clickSendButton = () => {
      const sendCandidate = Array.from(
        document.querySelectorAll('[role="complementary"] button, [role="complementary"] [role="button"]')
      ).find(element => {
        if (!(element instanceof HTMLElement)) return false;
        const label = String(
          element.getAttribute('aria-label') ||
            element.getAttribute('title') ||
            element.textContent ||
            ''
        )
          .replace(/\\s+/g, ' ')
          .trim()
          .toLowerCase();
        return label.includes('send') || label.includes('submit');
      });
      if (sendCandidate instanceof HTMLElement) {
        sendCandidate.click();
        return true;
      }
      return false;
    };

    if (target instanceof HTMLTextAreaElement || target instanceof HTMLInputElement) {
      target.focus();
      target.value = value;
      target.dispatchEvent(new Event('input', { bubbles: true }));
      target.dispatchEvent(new Event('change', { bubbles: true }));
      if (!clickSendButton()) emitEnter(target);
      return { sent: true, method: 'execute_javascript_input', selector: selectorUsed };
    }

    if (target instanceof HTMLElement) {
      target.focus();
      target.textContent = value;
      target.dispatchEvent(new InputEvent('input', { bubbles: true, data: value, inputType: 'insertText' }));
      if (!clickSendButton()) emitEnter(target);
      return { sent: true, method: 'execute_javascript_contenteditable', selector: selectorUsed };
    }

    return { sent: false };
  })();`;

  const result = (await runSheetScript(
    windowId,
    script,
    'Send prompt via in-sheet Gemini panel'
  )) as { sent?: boolean; method?: string; selector?: string } | undefined;

  if (!result?.sent) {
    throw new Error('Failed to send prompt in the Google Sheets Gemini panel.');
  }

  return {
    sent: true,
    method: result.method || 'execute_javascript',
    ...(result.selector ? { selector: result.selector } : {}),
  };
};

const readGeminiPanelText = async (windowId: string): Promise<string> => {
  const script = `(() => {
    const findPanel = () => {
      const direct = document.querySelector('[role="complementary"]');
      if (direct) return direct;
      const input =
        document.querySelector('textarea[aria-label*="Ask Gemini"]') ||
        document.querySelector('textarea[placeholder*="Ask Gemini"]') ||
        document.querySelector('[contenteditable="true"][aria-label*="Ask Gemini"]') ||
        document.querySelector('[contenteditable="true"]');
      if (!input) return null;
      return (
        input.closest('[role="complementary"]') ||
        input.closest('aside') ||
        input.closest('[role="region"]') ||
        input.parentElement
      );
    };

    const panel = findPanel();
    if (!panel) return '';
    const raw = String(panel.innerText || '').replace(/\u00a0/g, ' ');
    const text = raw.replace(/\n{3,}/g, '\n\n').trim();
    return text.length > 8000 ? text.slice(-8000) : text;
  })();`;

  const result = await runSheetScript(windowId, script, 'Read in-sheet Gemini panel text');
  return typeof result === 'string' ? result : '';
};

const extractGeminiResponse = (panelText: string, prompt: string): string | undefined => {
  const text = String(panelText || '').trim();
  if (!text) return undefined;
  const normalizedPrompt = String(prompt || '').trim();

  const rejectFragments = ['ask gemini', 'ask something else'];
  const meaningfulLines = text
    .split('\n')
    .map(line => line.trim())
    .filter(Boolean)
    .filter(line => !rejectFragments.some(fragment => line.toLowerCase() === fragment))
    .filter(line => line.toLowerCase() !== 'missing value');

  if (meaningfulLines.length === 0) return undefined;

  if (normalizedPrompt) {
    const joined = meaningfulLines.join('\n');
    if (joined.includes(normalizedPrompt)) {
      const idx = joined.lastIndexOf(normalizedPrompt);
      const after = joined.slice(idx + normalizedPrompt.length).trim();
      if (after) return after;
    }
  }

  const combined = meaningfulLines.join('\n').trim();
  return combined || undefined;
};

const waitForGeminiPanelResponse = async (
  windowId: string,
  timeoutMs: number,
  baselineText = '',
  promptText = ''
): Promise<string | undefined> => {
  const deadline = Date.now() + Math.max(1000, timeoutMs);
  let latest = await readGeminiPanelText(windowId);
  let baseline = baselineText || latest;
  let lastChangeAt = Date.now();

  while (Date.now() < deadline) {
    await sleep(RESPONSE_POLL_MS);
    latest = await readGeminiPanelText(windowId);

    if (latest !== baseline) {
      baseline = latest;
      lastChangeAt = Date.now();
      continue;
    }

    const stableMs = Date.now() - lastChangeAt;
    const changed = latest !== baseline;
    const grew = latest.length > baseline.length + 24;
    if (stableMs >= 2500 && (grew || changed)) {
      const extracted = extractGeminiResponse(latest, promptText);
      if (extracted) return extracted;
    }
  }

  return extractGeminiResponse(latest, promptText);
};

const buildGeminiPrompt = (
  action: GoogleSheetsGeminiAction,
  prompt: string,
  sheetUrl: string
): string => {
  void action;
  void sheetUrl;
  return prompt;
};

const run = async () => {
  const rawInput = resolveToolInput();
  const input = normalizeInput(rawInput);

  let sheetNav: NavigationResult | undefined;
  let activeNav: NavigationResult | undefined;
  let geminiResult: Record<string, unknown> | undefined;
  let geminiPrompt: string | undefined;

  if (input.action === 'open' || input.action === 'open_sheet') {
    activeNav = await navigateTo(
      input.sheetUrl,
      input,
      'Open target Google Sheet',
      input.sheetWindowId
    );
  } else if (input.action === 'open_gemini') {
    if (input.sheetWindowId) {
      const pageMeta = (await runSheetScript(
        input.sheetWindowId,
        `(() => ({ url: location.href, title: document.title }))();`,
        'Read active sheet window metadata'
      )) as { url?: string; title?: string } | undefined;
      sheetNav = {
        windowId: input.sheetWindowId,
        url: parseString(pageMeta?.url) || input.sheetUrl,
        title: parseString(pageMeta?.title),
      };
    } else {
      sheetNav = await navigateTo(
        input.sheetUrl,
        input,
        'Open target Google Sheet for in-sheet Gemini',
        input.sheetWindowId
      );
    }
    await sleep(400);
    const panel = await openInSheetGeminiPanel(sheetNav.windowId);
    const panelText = await readGeminiPanelText(sheetNav.windowId);
    const extracted = extractGeminiResponse(panelText, input.prompt || '');
    activeNav = sheetNav;
    geminiResult = {
      opened: panel.clicked,
      panelLabel: panel.label,
      panelText,
      ...(extracted ? { response: extracted } : {}),
      mode: 'sheet_gemini_panel_opened',
    };
  } else if (input.action === 'switch_account') {
    const chooserUrl = `https://accounts.google.com/AccountChooser?continue=${encodeURIComponent(input.sheetUrl)}`;
    activeNav = await navigateTo(chooserUrl, input, 'Switch Google account for sheet');
  } else if (isPromptAction(input.action)) {
    const prompt = resolvePrompt(input.action, input.prompt);

    if (input.openSheetFirst || !input.sheetWindowId) {
      sheetNav = await navigateTo(
        input.sheetUrl,
        input,
        'Open target Google Sheet before Gemini request',
        input.sheetWindowId
      );
    } else {
      sheetNav = await navigateTo(
        input.sheetUrl,
        input,
        'Reuse target Google Sheet tab for Gemini request',
        input.sheetWindowId
      );
    }

    await sleep(500);
    const panel = await openInSheetGeminiPanel(sheetNav.windowId);
    await sleep(300);
    const reset = await clickAskSomethingElse(sheetNav.windowId);
    await sleep(250);
    const beforeText = await readGeminiPanelText(sheetNav.windowId);

    geminiPrompt = buildGeminiPrompt(input.action, prompt, input.sheetUrl);
    const sent = await sendPromptToSheetGemini(input, sheetNav.windowId, geminiPrompt);
    const panelTextAfterSend = await readGeminiPanelText(sheetNav.windowId);

    const waitedResponse = input.waitForResponse
      ? await waitForGeminiPanelResponse(
          sheetNav.windowId,
          input.responseTimeoutMs,
          beforeText,
          geminiPrompt
        )
      : undefined;
    const response =
      waitedResponse ||
      (!input.waitForResponse && panelTextAfterSend && panelTextAfterSend !== beforeText
        ? panelTextAfterSend
        : undefined);

    geminiResult = {
      sent: sent.sent,
      method: sent.method,
      inputSelector: sent.selector,
      panelOpened: panel.clicked,
      panelAlreadyOpen: panel.alreadyOpen,
      panelLabel: panel.label,
      resetClicked: reset.clicked,
      resetLabel: reset.label,
      panelTextAfterSend,
      ...(response ? { response } : {}),
    };

    activeNav = sheetNav;
  }

  if (!activeNav) {
    throw new Error(`No navigation result for action "${input.action}".`);
  }

  if (input.waitMs && !isPromptAction(input.action)) {
    await sleep(input.waitMs);
  }

  const view = input.returnView
    ? await captureView(activeNav.appId, 'Capture Google Sheets view')
    : undefined;

  const output: GoogleSheetsGeminiToolOutput = {
    success: true,
    action: input.action,
    prompt: input.prompt,
    geminiPrompt,
    sheetUrl: input.sheetUrl,
    sheetWindowId: sheetNav?.windowId || input.sheetWindowId || activeNav.windowId,
    geminiWindowId: sheetNav?.windowId || input.geminiWindowId || activeNav.windowId,
    url: activeNav.url,
    title: activeNav.title,
    windowId: activeNav.windowId,
    appId: activeNav.appId,
    capturePath: activeNav.capturePath,
    screenshotPath: activeNav.screenshotPath,
    view,
    data:
      isPromptAction(input.action) && geminiResult
        ? ({
            sent: (geminiResult as any).sent,
            method: (geminiResult as any).method,
            response: (geminiResult as any).response,
            gemini: geminiResult,
          } as Record<string, unknown>)
        : ({
            mode:
              input.action === 'open' || input.action === 'open_sheet'
                ? 'sheet_opened'
                : input.action === 'open_gemini'
                  ? 'sheet_gemini_panel_opened'
                  : 'account_chooser_opened',
            ...(geminiResult ? { gemini: geminiResult } : {}),
          } as Record<string, unknown>),
  };

  console.log(JSON.stringify(finalizeWebToolOutput(output), null, 2));
  process.exit(0);
};

run().catch(error => {
  console.error('[custom_web_google_sheets] Failed:', error);
  const output: GoogleSheetsGeminiToolOutput = {
    success: false,
    action: 'open_sheet',
    error: error instanceof Error ? error.message : String(error),
  };
  console.log(JSON.stringify(finalizeWebToolOutput(output), null, 2));
  process.exitCode = 1;
});
