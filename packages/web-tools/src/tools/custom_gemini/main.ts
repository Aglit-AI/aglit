#!/usr/bin/env -S npx ts-node
import type { GeminiToolInput, GeminiToolOutput } from './shared/action-tool-types.js';
import { resolveToolInput } from './shared/args.js';
import fs from 'node:fs';
import { runTool, sleep, unwrapToolResult } from './shared/runtime.js';

type GeminiAction = GeminiToolInput['action'] | 'send_chat' | 'generate_image' | 'attach_image';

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
    'new_chat',
    'open_settings',
  ];
  if (!allowed.includes(action)) {
    throw new Error(`Unsupported action "${action}".`);
  }

  const waitMs = parseNumber(raw.waitMs);

  return {
    action,
    prompt: parseString(raw.prompt),
    query: parseString(raw.query),
    windowId: parseString(raw.windowId),
    browserType: parseString(raw.browserType) as GeminiToolInput['browserType'],
    displayNumber: parseNumber(raw.displayNumber),
    waitMs: waitMs && waitMs >= 0 ? Math.min(waitMs, 10000) : DEFAULT_WAIT_MS,
    returnView: parseBoolean(raw.returnView) ?? false,
    openFirst: parseBoolean(raw.openFirst) ?? false,
    waitForResponse: parseBoolean(raw.waitForResponse) ?? false,
    responseTimeoutMs: parseNumber(raw.responseTimeoutMs) ?? 30000,
    imagePath: parseString(raw.imagePath),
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
    const script = `(() => {
      // Check if still loading (look for loading indicators)
      const loading = document.querySelector('[aria-label*="loading"], .loading, [data-loading="true"], .animate-pulse');
      if (loading) {
        return { loading: true };
      }

      // Find the latest response - Gemini typically shows responses in message containers
      const responses = document.querySelectorAll('model-response, [data-message-author-role="assistant"], .response-content, .message-content');
      if (!responses.length) {
        return { loading: true };
      }

      const lastResponse = responses[responses.length - 1];
      const text = lastResponse?.textContent?.trim() || '';

      // Look for generated images in the response
      const images = Array.from(lastResponse?.querySelectorAll('img[src*="blob:"], img[src*="data:image"], img.generated-image') || [])
        .map(img => img.src)
        .filter(src => src && src.length > 0);

      return {
        response: text,
        images: images.length > 0 ? images : undefined,
        loading: false
      };
    })()`;

    const result = await runBrowserScript(windowId, script, 'Check for Gemini response');

    if (result && !result.loading && (result.response || result.images)) {
      return { response: result.response, images: result.images };
    }

    await sleep(pollInterval);
  }

  return { error: 'Response timeout' };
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

  const targetUrl = input.action === 'open_settings' ? `${BASE_URL}/settings` : BASE_URL;
  const nav = await navigateTo(targetUrl, input, 'Open Gemini');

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
