#!/usr/bin/env -S npx ts-node
import type { GeminiToolInput, GeminiToolOutput } from './shared/action-tool-types.js';
import { resolveToolInput } from './shared/args.js';
import fs from 'node:fs';
import { runTool, sleep, unwrapToolResult } from './shared/runtime.js';

type GeminiAction =
  | GeminiToolInput['action']
  | 'send_chat'
  | 'generate_image'
  | 'attach_image'
  | 'check_status';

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

const BASE_URL = 'https://gemini.google.com/app';
const DEFAULT_WAIT_MS = 1200;
const NAVIGATION_TIMEOUT_MS = 8000;
const NAVIGATION_TOOL_TIMEOUT_MS = 10000;

const parseString = (value: unknown): string | undefined => {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed ? trimmed : undefined;
};

const parseStringOrNumber = (value: unknown): string | undefined => {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return String(value);
  }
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

const isTimeoutError = (error: unknown): boolean => {
  const message = error instanceof Error ? error.message : String(error);
  const normalized = message.toLowerCase();
  return (
    normalized.includes('timed out') ||
    normalized.includes('timeout') ||
    normalized.includes('time out') ||
    normalized.includes('etimedout')
  );
};

const runToolWithTimeout = async <T>(promise: Promise<T>, timeoutMs: number): Promise<T> => {
  let timeoutId: ReturnType<typeof setTimeout> | undefined;
  let didTimeout = false;
  const timeoutPromise = new Promise<never>((_, reject) => {
    timeoutId = setTimeout(() => {
      didTimeout = true;
      reject(new Error(`Timed out after ${timeoutMs}ms`));
    }, timeoutMs);
  });

  try {
    return await Promise.race([promise, timeoutPromise]);
  } finally {
    if (timeoutId) {
      clearTimeout(timeoutId);
    }
    if (didTimeout) {
      void promise.catch(() => undefined);
    }
  }
};

type NormalizedInput = GeminiToolInput & {
  action: GeminiAction;
  waitMs: number;
  returnView: boolean;
  openFirst: boolean;
  waitForResponse: boolean;
  responseTimeoutMs: number;
  imagePath?: string;
};

const normalizeInput = (raw: Record<string, unknown>): NormalizedInput => {
  const action = (parseString(raw.action) || 'open') as GeminiAction;
  const allowed: GeminiAction[] = [
    'open',
    'ask',
    'search_conversations',
    'send_chat',
    'generate_image',
    'attach_image',
    'check_status',
    'new_chat',
    'open_settings',
  ];
  if (!allowed.includes(action)) {
    throw new Error(`Unsupported action "${action}".`);
  }

  const waitMs = parseNumber(raw.waitMs) ?? parseNumber(raw.wait_ms) ?? parseNumber(raw.waitMS);
  const waitForResponse =
    parseBoolean(raw.waitForResponse) ??
    parseBoolean(raw.wait_for_response) ??
    parseBoolean(raw.wait_for_response);
  const responseTimeoutMs =
    parseNumber(raw.responseTimeoutMs) ?? parseNumber(raw.response_timeout_ms);

  return {
    action,
    prompt: parseString(raw.prompt),
    query: parseString(raw.query),
    windowId: parseStringOrNumber(raw.windowId) ?? parseStringOrNumber(raw.window_id),
    browserType: (parseString(raw.browserType) ??
      parseString(raw.browser_type)) as GeminiToolInput['browserType'],
    displayNumber: parseNumber(raw.displayNumber) ?? parseNumber(raw.display_number),
    waitMs: waitMs && waitMs >= 0 ? Math.min(waitMs, 10000) : DEFAULT_WAIT_MS,
    returnView: parseBoolean(raw.returnView) ?? parseBoolean(raw.return_view) ?? false,
    openFirst: parseBoolean(raw.openFirst) ?? parseBoolean(raw.open_first) ?? false,
    waitForResponse: waitForResponse ?? false,
    responseTimeoutMs: responseTimeoutMs ?? 30000,
    imagePath: parseString(raw.imagePath) ?? parseString(raw.image_path),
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
    const navPromise = runTool({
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
    navResponse = await runToolWithTimeout(navPromise, NAVIGATION_TOOL_TIMEOUT_MS);
  } catch (error) {
    if (allowTimeout && isTimeoutError(error)) {
      let recoveredWindowId = input.windowId;
      if (!recoveredWindowId) {
        try {
          const listPromise = runTool({
            toolName: 'p1_browser',
            args: { action: 'list' },
            reason: 'List browser sessions after timeout',
            timeoutMs: 3000,
          });
          const listResponse = await runToolWithTimeout(listPromise, 3000);
          const listResult = unwrapToolResult(listResponse) || {};
          const browsers = Array.isArray((listResult as any).browsers)
            ? (listResult as any).browsers
            : [];
          const targetSessionId = process.env.AGLIT_SESSION_ID?.trim();
          const match = targetSessionId
            ? browsers.find(
                (browser: any) =>
                  browser?.sessionId === targetSessionId && typeof browser?.windowId === 'string'
              )
            : browsers.find((browser: any) => typeof browser?.windowId === 'string');
          recoveredWindowId =
            typeof match?.windowId === 'string' ? match.windowId.trim() : undefined;
        } catch {
          recoveredWindowId = undefined;
        }
      }
      return {
        windowId: recoveredWindowId || input.windowId || 'pending',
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

const runBrowserScript = async (windowId: string, code: string, reason: string) => {
  const response = await runTool({
    toolName: 'p1_browser',
    args: { action: 'execute_javascript', windowId, code },
    reason,
    timeoutMs: NAVIGATION_TOOL_TIMEOUT_MS,
  });
  const result = unwrapToolResult(response);
  return result?.result ?? result;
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

const sendPrompt = async (windowId: string, prompt: string) => {
  const script = `(() => {
  const input = document.querySelector('div[contenteditable="true"][aria-label*="prompt"], div[contenteditable="true"].ql-editor, rich-textarea textarea, textarea, [contenteditable="true"]');
  if (!input) {
    return { sent: false, error: 'Input not found' };
  }

  input.focus();
  if (input instanceof HTMLTextAreaElement) {
    input.value = ${JSON.stringify(prompt)};
  } else {
    input.innerText = ${JSON.stringify(prompt)};
  }
  input.dispatchEvent(new Event('input', { bubbles: true }));
  input.dispatchEvent(new Event('change', { bubbles: true }));

  // Try to find the send button
  const button = document.querySelector('button[aria-label*="Send message"], button.send-button, button[aria-label*="Send"], button[data-testid*="send-button"], button[type="submit"]');

  if (button) {
    button.click();
    return { sent: true, method: 'button' };
  }

  input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true, keyCode: 13, which: 13 }));
  return { sent: true, method: 'enter' };
})()`;

  return runBrowserScript(windowId, script, 'Send Gemini prompt');
};

const waitForResponse = async (
  windowId: string,
  timeoutMs: number = 30000
): Promise<{ response?: string; images?: string[]; error?: string }> => {
  const startTime = Date.now();
  const pollInterval = 1000;

  while (Date.now() - startTime < timeoutMs) {
    const result = await checkResponseStatus(windowId);

    if (result && !result.loading && (result.response || result.images)) {
      return { response: result.response, images: result.images };
    }

    await sleep(pollInterval);
  }

  return { error: 'Response timeout' };
};

const checkResponseStatus = async (
  windowId: string
): Promise<{ loading: boolean; response?: string; images?: string[]; error?: string }> => {
  const script = `(() => {
    const loadingIndicator = document.querySelector('[aria-label*="loading"], .loading, [data-loading="true"], .animate-pulse');
    const responses = document.querySelectorAll('model-response, [data-message-author-role="assistant"], .response-content, .message-content');
    if (!responses.length) {
      return { loading: true };
    }

    const lastResponse = responses[responses.length - 1];
    const text = lastResponse?.textContent?.trim() || '';
    const images = Array.from(lastResponse?.querySelectorAll('img[src*="blob:"], img[src*="data:image"], img.generated-image') || [])
      .map(img => img.src)
      .filter(src => src && src.length > 0);

    return {
      loading: Boolean(loadingIndicator),
      response: text || undefined,
      images: images.length > 0 ? images : undefined
    };
  })()`;

  const result = await runBrowserScript(windowId, script, 'Check Gemini response status');
  if (!result) {
    return { loading: true, error: 'No response data' };
  }
  return result;
};

const searchConversations = async (windowId: string, query: string, openFirst: boolean) => {
  const script = `(() => {
  const normalized = ${JSON.stringify(query.toLowerCase())};
  const scope = document.querySelector('nav, aside, [aria-label*="chat history" i], [data-testid*="sidebar" i]') || document.body;
  const elements = Array.from(scope.querySelectorAll('a, button, [role="button"], [role="link"]'));
  const matches = [];
  const seen = new Set();
  let firstMatchEl = null;

  for (const el of elements) {
    const text = (el.textContent || '').trim();
    if (!text) continue;
    const lower = text.toLowerCase();
    if (!lower.includes(normalized)) continue;
    const href = el instanceof HTMLAnchorElement ? el.href : el.getAttribute('href');
    const key = text + '::' + (href || '');
    if (seen.has(key)) continue;
    seen.add(key);
    matches.push({ title: text, href: href || null });
    if (!firstMatchEl) {
      firstMatchEl = el;
    }
  }

  let opened = false;
  if (${openFirst ? 'true' : 'false'} && firstMatchEl) {
    firstMatchEl.click();
    opened = true;
  }

  return { query: ${JSON.stringify(query)}, count: matches.length, matches, opened };
})()`;

  return runBrowserScript(windowId, script, 'Search Gemini conversations');
};

const attachImage = async (windowId: string, imagePath: string) => {
  if (!fs.existsSync(imagePath)) {
    return { attached: false, error: `Image file not found at ${imagePath}` };
  }

  const openFilePickerScript = `(() => {
  const input = document.querySelector('input[type=\"file\"]');
  if (input) {
    return { found: true, clicked: false };
  }
  const button = document.querySelector('button[aria-label*=\"upload\" i], button[aria-label*=\"attach\" i], button[aria-label*=\"image\" i], button[title*=\"upload\" i], button[title*=\"attach\" i]');
  if (button) {
    button.click();
    return { found: false, clicked: true };
  }
  return { found: false, clicked: false };
})()`;

  const pickerState = await runBrowserScript(windowId, openFilePickerScript, 'Open Gemini upload');
  await sleep(500);

  const selectResponse = await runTool({
    toolName: 'p1_browser',
    args: {
      action: 'select_file',
      windowId,
      filePath: imagePath,
      selector: 'input[type=\"file\"]',
    },
    reason: 'Attach image in Gemini',
  });

  const selectResult = unwrapToolResult(selectResponse);
  const attached = Boolean(selectResult?.success ?? true);

  return {
    attached,
    method: pickerState?.clicked ? 'button' : 'direct',
    pickerState,
    selectResult,
  };
};

const openNewChat = async (windowId: string) => {
  const script = `(() => {
  const candidates = [
    'a[href=\"/app\"]',
    'button[aria-label*=\"New chat\" i]',
    'button[aria-label*=\"New\" i]'
  ];
  for (const selector of candidates) {
    const el = document.querySelector(selector);
    if (el) {
      el.click();
      return { clicked: true, selector };
    }
  }
  return { clicked: false };
})()`;

  return runBrowserScript(windowId, script, 'Open Gemini new chat');
};

const run = async () => {
  const rawInput = resolveToolInput();
  const input = normalizeInput(rawInput);

  if (input.action === 'check_status') {
    if (!input.windowId) {
      throw new Error('windowId is required for check_status action.');
    }

    const data = await checkResponseStatus(input.windowId);

    const output: GeminiToolOutput = {
      success: true,
      action: input.action,
      windowId: input.windowId,
      data,
    };

    console.log(JSON.stringify(output, null, 2));
    process.exit(0);
  }

  const targetUrl = input.action === 'open_settings' ? `${BASE_URL}/settings` : BASE_URL;
  const shouldNavigate =
    !input.windowId || input.action === 'open' || input.action === 'open_settings';
  const nav = shouldNavigate
    ? await navigateTo(targetUrl, input, 'Open Gemini', input.action === 'open')
    : { windowId: input.windowId, url: targetUrl };

  if (input.waitMs) {
    await sleep(input.waitMs);
  }

  let data: GeminiToolOutput['data'] | undefined;

  if (input.action === 'attach_image') {
    if (!input.imagePath) {
      throw new Error('imagePath is required for attach_image action.');
    }
    if (!input.prompt) {
      throw new Error('prompt is required for attach_image action.');
    }
    const attachResult = await attachImage(nav.windowId, input.imagePath);
    const sendResult = await sendPrompt(nav.windowId, input.prompt);
    data = {
      ...attachResult,
      promptSent: Boolean(sendResult?.sent),
      sendResult,
    };

    if (input.waitForResponse && sendResult?.sent) {
      await sleep(2000);
      const responseResult = await waitForResponse(nav.windowId, input.responseTimeoutMs);
      data = { ...data, ...responseResult };
    }
  } else if (input.action === 'new_chat') {
    data = await openNewChat(nav.windowId);
  } else if (input.action === 'ask' || input.action === 'send_chat') {
    if (!input.prompt) {
      throw new Error('prompt is required for ask/send_chat action.');
    }
    const sendResult = await sendPrompt(nav.windowId, input.prompt);
    data = { ...sendResult };

    // If waitForResponse is enabled, wait for and capture the response
    if (input.waitForResponse && sendResult?.sent) {
      await sleep(2000); // Initial wait for response to start
      const responseResult = await waitForResponse(nav.windowId, input.responseTimeoutMs);
      data = { ...data, ...responseResult };
    }
  } else if (input.action === 'generate_image') {
    if (!input.prompt) {
      throw new Error('prompt is required for generate_image action.');
    }
    // Gemini uses the same chat interface for image generation
    const imagePrompt = input.prompt.toLowerCase().includes('generate')
      ? input.prompt
      : `Generate an image: ${input.prompt}`;

    const sendResult = await sendPrompt(nav.windowId, imagePrompt);
    data = { ...sendResult };

    // Wait for image generation (images can take longer)
    await sleep(3000);
    const responseResult = await waitForResponse(nav.windowId, input.responseTimeoutMs || 60000);
    data = { ...data, ...responseResult };
  } else if (input.action === 'search_conversations') {
    if (!input.query) {
      throw new Error('query is required for search_conversations action.');
    }
    data = await searchConversations(nav.windowId, input.query, input.openFirst);
  }

  const view = input.returnView ? await captureView(nav.appId, 'Capture Gemini view') : undefined;

  const output: GeminiToolOutput = {
    success: true,
    action: input.action,
    prompt: input.prompt,
    query: input.query,
    url: nav.url,
    title: nav.title,
    windowId: nav.windowId,
    appId: nav.appId,
    capturePath: nav.capturePath,
    screenshotPath: nav.screenshotPath,
    view,
    data,
  };

  console.log(JSON.stringify(output, null, 2));
  process.exit(0);
};

run().catch(error => {
  console.error('[custom_gemini] Failed:', error);
  const output: GeminiToolOutput = {
    success: false,
    action: 'open',
    error: error instanceof Error ? error.message : String(error),
  };
  console.log(JSON.stringify(output, null, 2));
  process.exit(1);
});
