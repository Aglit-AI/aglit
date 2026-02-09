#!/usr/bin/env -S npx ts-node
import type { ChatgptToolInput, ChatgptToolOutput } from './shared/action-tool-types';
import { resolveToolInput } from './shared/args';
import { runTool, sleep, unwrapToolResult } from './shared/runtime';

type ChatgptAction = ChatgptToolInput['action'];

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

const BASE_URL = 'https://chatgpt.com';
const DEFAULT_WAIT_MS = 1200;
const DEFAULT_RESULT_WAIT_MS = 60000;
const MAX_RESULT_WAIT_MS = 300000;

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

type NormalizedInput = ChatgptToolInput & {
  action: ChatgptAction;
  waitMs: number;
  resultWaitMs: number;
  returnView: boolean;
  openFirst: boolean;
};

const normalizeInput = (raw: Record<string, unknown>): NormalizedInput => {
  const action = (parseString(raw.action) || 'open') as ChatgptAction;
  const allowed: ChatgptAction[] = [
    'open',
    'ask',
    'generate_image',
    'edit_image',
    'search_conversations',
    'new_chat',
    'open_settings',
  ];
  if (!allowed.includes(action)) {
    throw new Error(`Unsupported action "${action}".`);
  }

  const waitMs = parseNumber(raw.waitMs);
  const resultWaitMs = parseNumber(raw.resultWaitMs);

  return {
    action,
    prompt: parseString(raw.prompt),
    imageFilePath: parseString(raw.imageFilePath),
    query: parseString(raw.query),
    windowId: parseString(raw.windowId),
    browserType: parseString(raw.browserType) as ChatgptToolInput['browserType'],
    displayNumber: parseNumber(raw.displayNumber),
    waitMs: waitMs && waitMs >= 0 ? Math.min(waitMs, 10000) : DEFAULT_WAIT_MS,
    resultWaitMs:
      resultWaitMs && resultWaitMs >= 0
        ? Math.min(resultWaitMs, MAX_RESULT_WAIT_MS)
        : DEFAULT_RESULT_WAIT_MS,
    returnView: parseBoolean(raw.returnView) ?? false,
    openFirst: parseBoolean(raw.openFirst) ?? false,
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

const captureScreenshot = async (
  appId: string | undefined,
  reason: string
): Promise<string | undefined> => {
  if (!appId) return undefined;
  const response = await runTool({
    toolName: 'p1_desktop',
    args: { action: 'screenshot', appId, format: 'png' },
    reason,
  });
  const result = unwrapToolResult(response) || {};
  return typeof result.screenshotPath === 'string' && result.screenshotPath.trim().length
    ? result.screenshotPath
    : undefined;
};

const sendPrompt = async (windowId: string, prompt: string) => {
  const script = `(() => {
  const input = document.getElementById('prompt-textarea') || document.querySelector('textarea, div[contenteditable="true"][role="textbox"], [contenteditable="true"]');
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

  const button = document.querySelector('button[data-testid="send-button"], button[aria-label*="Send prompt"], button[aria-label*="Send"], button[data-testid*="send-button"], button[type="submit"]');

  if (button) {
    button.click();
    return { sent: true, method: 'button', selector: button.outerHTML.substring(0, 100) };
  }

  input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true, keyCode: 13, which: 13 }));
  return { sent: true, method: 'enter' };
})()`;

  return runBrowserScript(windowId, script, 'Send ChatGPT prompt');
};

const ensureFileInputVisible = async (windowId: string) => {
  const script = `(() => {
  const before = document.querySelector('input[type="file"]');
  const attachButton = document.querySelector(
    'button[aria-label*="attach" i], button[aria-label*="upload" i], button[data-testid*="attach" i], button[title*="attach" i]'
  );
  if (attachButton) attachButton.click();
  const after = document.querySelector('input[type="file"]');
  return { hadFileInput: !!before, clickedAttach: !!attachButton, hasFileInput: !!after };
})()`;
  return runBrowserScript(windowId, script, 'Ensure ChatGPT file input visible');
};

const uploadFile = async (windowId: string, filePath: string) => {
  const response = await runTool({
    toolName: 'p1_browser',
    args: { action: 'select_file', windowId, selector: 'input[type="file"]', filePath },
    reason: 'Upload image file to ChatGPT',
  });
  return unwrapToolResult(response) || {};
};

type MediaExtraction = {
  imageUrls: string[];
  assistantText?: string;
};

const extractMedia = async (windowId: string): Promise<MediaExtraction> => {
  const script = `(() => {
  const main = document.querySelector('main') || document.body;
  const imageUrls = [];
  const seen = new Set();

  const imgs = Array.from(main.querySelectorAll('img'));
  for (const img of imgs) {
    const src = img.currentSrc || img.src || '';
    if (!src) continue;
    if (src.startsWith('data:')) continue;
    // Filter obvious UI icons.
    const w = img.naturalWidth || img.width || 0;
    const h = img.naturalHeight || img.height || 0;
    if (w && h && w < 96 && h < 96) continue;
    if (/favicon|logo|avatar|spinner|loading/i.test(src)) continue;
    if (seen.has(src)) continue;
    seen.add(src);
    imageUrls.push(src);
  }

  let assistantText = null;
  const candidates = Array.from(
    main.querySelectorAll('[data-message-author-role="assistant"], [data-testid*="assistant" i]')
  );
  if (candidates.length) {
    const last = candidates[candidates.length - 1];
    const text = (last.textContent || '').trim();
    assistantText = text ? text.slice(0, 4000) : null;
  }

  return { imageUrls, assistantText };
})()`;

  const result = await runBrowserScript(windowId, script, 'Extract ChatGPT media');
  if (!result || typeof result !== 'object') return { imageUrls: [] };
  const record = result as Record<string, unknown>;
  const urls = Array.isArray(record.imageUrls)
    ? record.imageUrls.filter(v => typeof v === 'string' && v.trim().length).map(v => v.trim())
    : [];
  const assistantText = typeof record.assistantText === 'string' ? record.assistantText : undefined;
  return { imageUrls: urls, assistantText };
};

const waitForImages = async (windowId: string, maxWaitMs: number): Promise<MediaExtraction> => {
  const deadline = Date.now() + Math.max(0, maxWaitMs);
  let last: MediaExtraction = { imageUrls: [] };
  while (Date.now() < deadline) {
    last = await extractMedia(windowId);
    if (last.imageUrls.length) return last;
    await sleep(2000);
  }
  return last;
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
  if (openFirst && firstMatchEl) {
    firstMatchEl.click();
    opened = true;
  }

  return { query: ${JSON.stringify(query)}, count: matches.length, matches, opened };
})()`;

  return runBrowserScript(windowId, script, 'Search ChatGPT conversations');
};

const openNewChat = async (windowId: string) => {
  const script = `(() => {
  const candidates = [
    'a[href=\"/\"]',
    'a[aria-label*=\"New chat\" i]',
    'button[aria-label*=\"New chat\" i]',
    'button[data-testid*=\"new-chat\" i]'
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

  return runBrowserScript(windowId, script, 'Open ChatGPT new chat');
};

const run = async () => {
  const rawInput = resolveToolInput();
  const input = normalizeInput(rawInput);

  const targetUrl = input.action === 'open_settings' ? `${BASE_URL}/settings` : BASE_URL;
  const nav = await navigateTo(targetUrl, input, 'Open ChatGPT');

  if (input.waitMs) {
    await sleep(input.waitMs);
  }

  let data: ChatgptToolOutput['data'] | undefined;
  let imageUrls: string[] | undefined;
  let assistantText: string | undefined;
  let resultScreenshotPath: string | undefined;

  if (input.action === 'new_chat') {
    data = await openNewChat(nav.windowId);
  } else if (input.action === 'ask') {
    if (!input.prompt) {
      throw new Error('prompt is required for ask action.');
    }
    data = await sendPrompt(nav.windowId, input.prompt);
  } else if (input.action === 'generate_image' || input.action === 'edit_image') {
    if (!input.prompt) {
      throw new Error('prompt is required for generate_image/edit_image actions.');
    }

    // Start clean to make extraction more reliable.
    await openNewChat(nav.windowId);
    await sleep(500);

    if (input.action === 'edit_image') {
      if (!input.imageFilePath) {
        throw new Error('imageFilePath is required for edit_image action.');
      }
      data = await ensureFileInputVisible(nav.windowId);
      await sleep(250);
      const uploadResult = await uploadFile(nav.windowId, input.imageFilePath);
      data = { ...(data || {}), uploadResult: JSON.stringify(uploadResult) };
      await sleep(500);
    }

    const sendResult = await sendPrompt(nav.windowId, input.prompt);
    data = { ...(data || {}), sendResult: JSON.stringify(sendResult) };

    const extracted = await waitForImages(nav.windowId, input.resultWaitMs);
    imageUrls = extracted.imageUrls;
    assistantText = extracted.assistantText;
    resultScreenshotPath = await captureScreenshot(
      nav.appId,
      input.action === 'edit_image'
        ? 'Capture ChatGPT screenshot after image edit'
        : 'Capture ChatGPT screenshot after image generation'
    );
  } else if (input.action === 'search_conversations') {
    if (!input.query) {
      throw new Error('query is required for search_conversations action.');
    }
    data = await searchConversations(nav.windowId, input.query, input.openFirst);
  }

  const view = input.returnView ? await captureView(nav.appId, 'Capture ChatGPT view') : undefined;

  const output: ChatgptToolOutput = {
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
    resultScreenshotPath,
    imageUrls,
    assistantText,
    view,
    data,
  };

  console.log(JSON.stringify(output, null, 2));
  process.exit(0);
};

run().catch(error => {
  console.error('[custom_chatgpt] Failed:', error);
  const output: ChatgptToolOutput = {
    success: false,
    action: 'open',
    error: error instanceof Error ? error.message : String(error),
  };
  console.log(JSON.stringify(output, null, 2));
  process.exit(1);
});
