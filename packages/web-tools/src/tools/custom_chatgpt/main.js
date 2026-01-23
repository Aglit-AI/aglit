#!/usr/bin/env -S npx ts-node
import { resolveToolInput } from './shared/args.js';
import { runTool, sleep, unwrapToolResult } from './shared/runtime.js';
const BASE_URL = 'https://chatgpt.com';
const DEFAULT_WAIT_MS = 1200;
const parseString = (value) => {
    if (typeof value !== 'string')
        return undefined;
    const trimmed = value.trim();
    return trimmed ? trimmed : undefined;
};
const parseNumber = (value) => {
    if (typeof value !== 'number' || !Number.isFinite(value))
        return undefined;
    return value;
};
const parseBoolean = (value) => {
    if (typeof value !== 'boolean')
        return undefined;
    return value;
};
const normalizeInput = (raw) => {
    const action = (parseString(raw.action) || 'open');
    const allowed = [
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
        browserType: parseString(raw.browserType),
        displayNumber: parseNumber(raw.displayNumber),
        waitMs: waitMs && waitMs >= 0 ? Math.min(waitMs, 10000) : DEFAULT_WAIT_MS,
        returnView: parseBoolean(raw.returnView) ?? false,
        openFirst: parseBoolean(raw.openFirst) ?? false,
    };
};
const navigateTo = async (url, input, reason) => {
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
const runBrowserScript = async (windowId, code, reason) => {
    const response = await runTool({
        toolName: 'p1_browser',
        args: { action: 'execute_javascript', windowId, code },
        reason,
    });
    const result = unwrapToolResult(response);
    return result?.result ?? result;
};
const captureView = async (appId, reason) => {
    if (!appId)
        return {};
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
const sendPrompt = async (windowId, prompt) => {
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
const searchConversations = async (windowId, query, openFirst) => {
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
const openNewChat = async (windowId) => {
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
    let data;
    if (input.action === 'new_chat') {
        data = await openNewChat(nav.windowId);
    }
    else if (input.action === 'ask') {
        if (!input.prompt) {
            throw new Error('prompt is required for ask action.');
        }
        data = await sendPrompt(nav.windowId, input.prompt);
    }
    else if (input.action === 'search_conversations') {
        if (!input.query) {
            throw new Error('query is required for search_conversations action.');
        }
        data = await searchConversations(nav.windowId, input.query, input.openFirst);
    }
    const view = input.returnView ? await captureView(nav.appId, 'Capture ChatGPT view') : undefined;
    const output = {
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
    console.error('[custom_chatgpt] Failed:', error);
    const output = {
        success: false,
        action: 'open',
        error: error instanceof Error ? error.message : String(error),
    };
    console.log(JSON.stringify(output, null, 2));
    process.exit(1);
});
