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
  returnView: boolean;
};

const normalizeInput = (raw: Record<string, unknown>): NormalizedInput => {
  const action = (parseString(raw.action) || 'open') as ChatgptAction;
  const allowed: ChatgptAction[] = ['open', 'ask'];
  if (!allowed.includes(action)) {
    throw new Error(`Unsupported action "${action}".`);
  }

  const waitMs = parseNumber(raw.waitMs);

  return {
    action,
    prompt: parseString(raw.prompt),
    windowId: parseString(raw.windowId),
    browserType: parseString(raw.browserType) as ChatgptToolInput['browserType'],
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
  const input = document.querySelector('textarea, [contenteditable="true"]');
  if (!input) {
    return { sent: false };
  }
  if (input instanceof HTMLTextAreaElement) {
    input.focus();
    input.value = ${JSON.stringify(prompt)};
    input.dispatchEvent(new Event('input', { bubbles: true }));
  } else {
    input.focus();
    input.textContent = ${JSON.stringify(prompt)};
    input.dispatchEvent(new Event('input', { bubbles: true }));
  }
  const button = document.querySelector('button[aria-label*="Send"], button[data-testid="send-button"], button[type="submit"]');
  if (button instanceof HTMLButtonElement) {
    button.click();
    return { sent: true, method: 'button' };
  }
  input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true }));
  return { sent: true, method: 'enter' };
})()`;

  return runBrowserScript(windowId, script, 'Send ChatGPT prompt');
};

const run = async () => {
  const rawInput = resolveToolInput();
  const input = normalizeInput(rawInput);

  const nav = await navigateTo(BASE_URL, input, 'Open ChatGPT');

  if (input.waitMs) {
    await sleep(input.waitMs);
  }

  let data: ChatgptToolOutput['data'] | undefined;
  if (input.action === 'ask') {
    if (!input.prompt) {
      throw new Error('prompt is required for ask action.');
    }
    data = await sendPrompt(nav.windowId, input.prompt);
  }

  const view = input.returnView ? await captureView(nav.appId, 'Capture ChatGPT view') : undefined;

  const output: ChatgptToolOutput = {
    success: true,
    action: input.action,
    prompt: input.prompt,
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
};

run().catch(error => {
  console.error('[custom_chatgpt] Failed:', error);
  const output: ChatgptToolOutput = {
    success: false,
    action: 'open',
    error: error instanceof Error ? error.message : String(error),
  };
  console.log(JSON.stringify(output, null, 2));
  process.exitCode = 1;
});
