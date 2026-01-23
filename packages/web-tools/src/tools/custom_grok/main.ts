#!/usr/bin/env -S npx ts-node
import type { GrokToolInput, GrokToolOutput } from './shared/action-tool-types';
import { resolveToolInput } from './shared/args';
import { runTool, sleep, unwrapToolResult } from './shared/runtime';

type GrokAction = GrokToolInput['action'];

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

const BASE_URL = 'https://grok.com';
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

type NormalizedInput = GrokToolInput & {
  action: GrokAction;
  waitMs: number;
  returnView: boolean;
  openFirst: boolean;
  browserProfileId?: string;
};

const normalizeInput = (raw: Record<string, unknown>): NormalizedInput => {
  const action = (parseString(raw.action) || 'open') as GrokAction;
  const allowed: GrokAction[] = [
    'open',
    'ask',
    'search_conversations',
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
    browserProfileId: parseString(raw.browserProfileId),
    browserType: parseString(raw.browserType) as GrokToolInput['browserType'],
    displayNumber: parseNumber(raw.displayNumber),
    waitMs: waitMs && waitMs >= 0 ? Math.min(waitMs, 10000) : DEFAULT_WAIT_MS,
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
      ...(input.browserProfileId ? { browserProfileId: input.browserProfileId } : {}),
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

const extractScriptResult = (result: unknown) => {
  if (!result || typeof result !== 'object') return result;
  const record = result as Record<string, unknown>;
  if (record.returnValue !== undefined) return record.returnValue;
  const structured = record.structuredResponse as Record<string, unknown> | undefined;
  if (structured && structured.result !== undefined) return structured.result;
  if (record.result !== undefined) return record.result;

  if (Array.isArray((record as { content?: unknown[] }).content)) {
    const textEntry = (record as { content: Array<{ type?: string; text?: string }> }).content.find(
      entry => entry.type === 'text' && typeof entry.text === 'string'
    );
    if (textEntry?.text) {
      try {
        const parsed = JSON.parse(textEntry.text);
        if (parsed && typeof parsed === 'object' && 'result' in parsed) {
          return (parsed as { result: unknown }).result;
        }
        return parsed;
      } catch {
        return textEntry.text;
      }
    }
  }

  return result;
};

const runBrowserScript = async (windowId: string, code: string, reason: string) => {
  const response = await runTool({
    toolName: 'p1_browser',
    args: { action: 'execute_javascript', windowId, code },
    reason,
  });
  const result = unwrapToolResult(response);
  return extractScriptResult(result);
};

const ensureActiveConversation = async (windowId: string) => {
  const script = `(() => {
  const links = Array.from(document.querySelectorAll('a[href^="/c/"]'));
  if (!links.length) return { opened: false, reason: 'no_links' };
  const pick = links.find(link => {
    const text = (link.textContent || '').toLowerCase();
    return text && !text.includes('ended');
  }) || links[0];
  pick.click();
  return { opened: true, href: pick.getAttribute('href') };
})()`;

  return runBrowserScript(windowId, script, 'Ensure Grok conversation');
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

const sendPromptViaDesktop = async (params: {
  windowId: string;
  appId?: string;
  prompt: string;
}) => {
  if (params.appId) {
    await runTool({
      toolName: 'p1_desktop',
      args: { action: 'focus', appId: params.appId },
      reason: 'Focus Grok window',
    });
  }

  await runBrowserScript(
    params.windowId,
    `(() => {
  const input = document.querySelector('textarea, div[contenteditable="true"][role="textbox"], [contenteditable="true"]');
  if (!input) return { focused: false };
  input.scrollIntoView({ block: 'center', inline: 'center' });
  input.focus();
  if (document.execCommand) {
    document.execCommand('selectAll', false, null);
    document.execCommand('delete', false, null);
  } else {
    input.textContent = '';
  }
  return { focused: true };
})()`,
    'Focus Grok input'
  );

  await runTool({
    toolName: 'p1_desktop',
    args: { action: 'type', text: params.prompt, submit_command: true },
    reason: 'Type Grok prompt',
  });

  return { sent: true, method: 'desktop' };
};

const sendPrompt = async (windowId: string, prompt: string, appId?: string) => {
  const script = `(() => {
  const input = document.querySelector('textarea, div[contenteditable="true"][role="textbox"], [contenteditable="true"]');
  if (!input) {
    return { sent: false };
  }
  const text = ${JSON.stringify(prompt)};

  if (input instanceof HTMLTextAreaElement) {
    input.focus();
    input.value = text;
    input.dispatchEvent(new InputEvent('input', { bubbles: true, data: text, inputType: 'insertText' }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
  } else {
    input.focus();
    const selection = window.getSelection();
    if (selection) {
      selection.removeAllRanges();
      const range = document.createRange();
      range.selectNodeContents(input);
      range.collapse(false);
      selection.addRange(range);
    }
    if (document.execCommand) {
      document.execCommand('selectAll', false, null);
      document.execCommand('insertText', false, text);
    } else {
      input.textContent = text;
    }
    input.dispatchEvent(
      new InputEvent('beforeinput', { bubbles: true, cancelable: true, data: text, inputType: 'insertText' })
    );
    input.dispatchEvent(new InputEvent('input', { bubbles: true, data: text, inputType: 'insertText' }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
  }

  const button = document.querySelector(
    'button[aria-label="Submit"], button[aria-label*="Send" i], button[data-testid="send-button"], button[type="submit"]'
  );
  const disabled = button instanceof HTMLButtonElement
    ? (button.disabled || button.getAttribute('aria-disabled') === 'true')
    : null;
  if (button instanceof HTMLButtonElement) {
    button.click();
    return { sent: true, method: 'button', disabled };
  }
  input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true }));
  return { sent: true, method: 'enter', disabled };
})()`;

  const attempt = async () => runBrowserScript(windowId, script, 'Send Grok prompt');
  let result = await attempt();

  if (result && typeof result === 'object' && 'disabled' in result) {
    const disabled = Boolean((result as { disabled?: boolean | null }).disabled);
    if (disabled) {
      await ensureActiveConversation(windowId);
      await sleep(DEFAULT_WAIT_MS);
      result = await attempt();
      const stillDisabled =
        result && typeof result === 'object' && 'disabled' in result
          ? Boolean((result as { disabled?: boolean | null }).disabled)
          : false;
      if (stillDisabled) {
        return sendPromptViaDesktop({ windowId, appId, prompt });
      }
    }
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

  return runBrowserScript(windowId, script, 'Search Grok conversations');
};

const openNewChat = async (windowId: string) => {
  const script = `(() => {
  const candidates = [
    'a[href=\"/\"]',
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

  return runBrowserScript(windowId, script, 'Open Grok new chat');
};

const run = async () => {
  const rawInput = resolveToolInput();
  const input = normalizeInput(rawInput);

  const targetUrl = input.action === 'open_settings' ? `${BASE_URL}/settings` : BASE_URL;
  const nav = await navigateTo(targetUrl, input, 'Open Grok');

  if (input.waitMs) {
    await sleep(input.waitMs);
  }

  let data: GrokToolOutput['data'] | undefined;
  if (input.action === 'new_chat') {
    data = await openNewChat(nav.windowId);
  } else if (input.action === 'ask') {
    if (!input.prompt) {
      throw new Error('prompt is required for ask action.');
    }
    await ensureActiveConversation(nav.windowId);
    await sleep(DEFAULT_WAIT_MS);
    data = await sendPrompt(nav.windowId, input.prompt, nav.appId);
  } else if (input.action === 'search_conversations') {
    if (!input.query) {
      throw new Error('query is required for search_conversations action.');
    }
    data = await searchConversations(nav.windowId, input.query, input.openFirst);
  }

  const view = input.returnView ? await captureView(nav.appId, 'Capture Grok view') : undefined;

  const output: GrokToolOutput = {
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
  console.error('[custom_grok] Failed:', error);
  const output: GrokToolOutput = {
    success: false,
    action: 'open',
    error: error instanceof Error ? error.message : String(error),
  };
  console.log(JSON.stringify(output, null, 2));
  process.exit(1);
});
