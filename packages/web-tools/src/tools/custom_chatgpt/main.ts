#!/usr/bin/env -S npx ts-node
import type { ChatgptToolInput, ChatgptToolOutput } from './shared/action-tool-types';
import { resolveToolInput } from './shared/args';
import { runTool, sleep, unwrapToolResult } from './shared/runtime';
import { promisify } from 'util';
import { execFile } from 'child_process';
import { promises as fs } from 'fs';
import * as path from 'path';
import * as os from 'os';

const execFileAsync = promisify(execFile);

type ChatgptAction = ChatgptToolInput['action'] | 'google_login_assist';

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

const waitForFileReady = async (
  filePath: string,
  timeoutMs = 30000,
  options?: { minMtimeMs?: number; minBytes?: number }
): Promise<boolean> => {
  // Some download paths return a filePath before the file has finished writing.
  // Require the file to exist, be non-trivially sized, and have a stable size for long enough
  // to avoid false-positives during slow/chunked writes.
  const deadline = Date.now() + Math.max(0, timeoutMs);
  const minBytes =
    typeof options?.minBytes === 'number' && Number.isFinite(options.minBytes)
      ? Math.max(1, Math.floor(options.minBytes))
      : 1024;
  const minMtimeMs =
    typeof options?.minMtimeMs === 'number' && Number.isFinite(options.minMtimeMs)
      ? options.minMtimeMs
      : 0;
  let lastSize = -1;
  let lastMtime = -1;
  let stableCount = 0;
  let firstNonTrivialAt = 0;
  while (Date.now() < deadline) {
    try {
      // Chrome may write to a sidecar and only rename at completion.
      if (
        await fs.stat(`${filePath}.crdownload`).then(
          () => true,
          () => false
        )
      ) {
        await sleep(400);
        continue;
      }
      const stat = await fs.stat(filePath);
      const size = stat.isFile() ? stat.size : -1;
      const mtime = stat.isFile() ? stat.mtimeMs : -1;
      if (size >= minBytes && stat.mtimeMs >= minMtimeMs) {
        if (!firstNonTrivialAt) firstNonTrivialAt = Date.now();
        if (size === lastSize && mtime === lastMtime) {
          stableCount += 1;
        } else {
          stableCount = 0;
          lastSize = size;
          lastMtime = mtime;
        }
        // Require stability across multiple polls and for a minimum wall time.
        // (A short pause during a long write can otherwise look "stable".)
        if (
          stableCount >= 8 &&
          Date.now() - firstNonTrivialAt >= 7000 &&
          Date.now() - mtime >= 2000
        )
          return true;
      }
    } catch {
      // ignore
    }
    await sleep(400);
  }
  try {
    if (
      await fs.stat(`${filePath}.crdownload`).then(
        () => true,
        () => false
      )
    ) {
      return false;
    }
    const stat = await fs.stat(filePath);
    return (
      stat.isFile() &&
      stat.size >= minBytes &&
      stat.mtimeMs >= minMtimeMs &&
      Date.now() - stat.mtimeMs >= 1500
    );
  } catch {
    return false;
  }
};

const parseString = (value: unknown): string | undefined => {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed ? trimmed : undefined;
};

const sanitizeFilePathString = (value: string): string =>
  String(value || '')
    .replace(/[\u0000-\u001f\u007f\u200b-\u200d\u2060\ufeff]/g, '')
    .trim();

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
  continueUrl?: string;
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
    'google_login_assist',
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
    continueUrl: parseString((raw as any).continueUrl),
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
    // Ensure we never hang indefinitely on a navigation.
    timeoutMs: 90000,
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
    args: {
      action: 'execute_javascript',
      windowId,
      // Keep per-script timeouts bounded; callers can always retry.
      timeout: 20000,
      code,
    },
    reason,
    // Hard cap the tool call as well (covers transport / extension / playwright stalls).
    timeoutMs: 60000,
  });
  const result = unwrapToolResult(response);
  // p1_browser returns JS output in `returnValue` (and sometimes mirrors it in `structuredResponse.result`).
  // The tool result object itself does not include a top-level `result`, so always prefer `returnValue`.
  if (result && typeof result === 'object') {
    const anyResult = result as any;
    if (anyResult.returnValue !== undefined) {
      return anyResult.returnValue;
    }
    const structured = anyResult.structuredResponse;
    if (structured && typeof structured === 'object' && (structured as any).result !== undefined) {
      return (structured as any).result;
    }
  }
  return result;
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

type ComposerState = {
  hasInput: boolean;
  inputText: string;
  inputLength: number;
  sendButtonFound: boolean;
  sendButtonDisabled: boolean;
  pendingUpload: boolean;
  attachmentCount: number;
  userTurnCount: number;
  lastUserText: string;
};

const getComposerState = async (windowId: string): Promise<ComposerState> => {
  const script = `(() => {
  const findSendButton = () => {
    const selectors = [
      'button[data-testid="send-button"]',
      'button[aria-label*="Send prompt" i]',
      'button[aria-label*="Send" i]',
      'button[aria-label*="Generate" i]',
      'button[aria-label*="Create" i]',
      'button[type="submit"]'
    ];
    for (const sel of selectors) {
      const el = document.querySelector(sel);
      if (el instanceof HTMLButtonElement) return el;
    }
    return null;
  };

  const findInput = (button) => {
    const container =
      (button && (button.closest('form') || button.closest('[role="form"]') || button.closest('main') || button.parentElement)) ||
      document.body;
    return (
      (container && (container.querySelector('#prompt-textarea') || container.querySelector('textarea') || container.querySelector('div[contenteditable="true"][role="textbox"], [contenteditable="true"]'))) ||
      document.getElementById('prompt-textarea') ||
      document.querySelector('textarea, div[contenteditable="true"][role="textbox"], [contenteditable="true"]')
    );
  };

  const button = findSendButton();
  const input = findInput(button);
  const inputText =
    input instanceof HTMLTextAreaElement
      ? input.value || ''
      : ((input && input.textContent) || '');
  const inputLength = (inputText || '').trim().length;

  const pendingUploadSelectors = [
    '[aria-busy="true"]',
    '[role="progressbar"]',
    '[data-testid*="upload-progress" i]',
    '[data-testid*="uploading" i]',
    '[aria-label*="uploading" i]',
    '[aria-label*="preparing" i]'
  ];
  let pendingUpload = false;
  for (const sel of pendingUploadSelectors) {
    const el = document.querySelector(sel);
    if (el) {
      pendingUpload = true;
      break;
    }
  }

  const attachmentCount = document.querySelectorAll(
    'button[aria-label*="Remove file" i], button[aria-label*="Remove image" i], [data-testid*="composer-attachment" i], [data-testid*="file-chip" i]'
  ).length;

  const userTurns = Array.from(document.querySelectorAll('[data-message-author-role="user"]'));
  const lastUserText = (userTurns.length ? userTurns[userTurns.length - 1]?.textContent : '') || '';

  return {
    hasInput: !!input,
    inputText,
    inputLength,
    sendButtonFound: !!button,
    sendButtonDisabled: !!button?.disabled,
    pendingUpload,
    attachmentCount,
    userTurnCount: userTurns.length,
    lastUserText: (lastUserText || '').trim().slice(0, 4000),
  };
})()`;

  const result = await runBrowserScript(windowId, script, 'Read ChatGPT composer state');
  const record = result && typeof result === 'object' ? (result as Record<string, unknown>) : {};
  return {
    hasInput: !!record.hasInput,
    inputText: typeof record.inputText === 'string' ? record.inputText : '',
    inputLength: typeof record.inputLength === 'number' ? record.inputLength : 0,
    sendButtonFound: !!record.sendButtonFound,
    sendButtonDisabled: !!record.sendButtonDisabled,
    pendingUpload: !!record.pendingUpload,
    attachmentCount: typeof record.attachmentCount === 'number' ? record.attachmentCount : 0,
    userTurnCount: typeof record.userTurnCount === 'number' ? record.userTurnCount : 0,
    lastUserText: typeof record.lastUserText === 'string' ? record.lastUserText : '',
  };
};

const setComposerPrompt = async (windowId: string, prompt: string) => {
  const script = `(() => {
  const findSendButton = () => {
    const selectors = [
      'button[data-testid="send-button"]',
      'button[aria-label*="Send prompt" i]',
      'button[aria-label*="Send" i]',
      'button[aria-label*="Generate" i]',
      'button[aria-label*="Create" i]',
      'button[type="submit"]'
    ];
    for (const sel of selectors) {
      const el = document.querySelector(sel);
      if (el instanceof HTMLButtonElement) return el;
    }
    return null;
  };

  const button = findSendButton();
  const container =
    (button && (button.closest('form') || button.closest('[role="form"]') || button.closest('main') || button.parentElement)) ||
    document.body;
  const input =
    (container && (container.querySelector('#prompt-textarea') || container.querySelector('textarea') || container.querySelector('div[contenteditable="true"][role="textbox"], [contenteditable="true"]'))) ||
    document.getElementById('prompt-textarea') ||
    document.querySelector('textarea, div[contenteditable="true"][role="textbox"], [contenteditable="true"]');
  if (!input) {
    return { ok: false, error: 'input_not_found' };
  }

  input.focus();
  if (input instanceof HTMLTextAreaElement) {
    const proto = Object.getPrototypeOf(input);
    const desc = Object.getOwnPropertyDescriptor(proto, 'value');
    if (desc && typeof desc.set === 'function') {
      desc.set.call(input, ${JSON.stringify(prompt)});
    } else {
      input.value = ${JSON.stringify(prompt)};
    }
  } else {
    input.textContent = ${JSON.stringify(prompt)};
  }

  input.dispatchEvent(new InputEvent('input', { bubbles: true, data: ${JSON.stringify(prompt)} }));
  input.dispatchEvent(new Event('change', { bubbles: true }));

  const observed =
    input instanceof HTMLTextAreaElement
      ? (input.value || '')
      : ((input.textContent || ''));
  return { ok: true, observedText: (observed || '').trim().slice(0, 1200) };
})()`;

  return runBrowserScript(windowId, script, 'Set ChatGPT composer prompt');
};

const clickComposerSend = async (windowId: string) => {
  const script = `(() => {
  const findSendButton = () => {
    const selectors = [
      'button[data-testid="send-button"]',
      'button[aria-label*="Send prompt" i]',
      'button[aria-label*="Send" i]',
      'button[aria-label*="Generate" i]',
      'button[aria-label*="Create" i]',
      'button[type="submit"]'
    ];
    for (const sel of selectors) {
      const el = document.querySelector(sel);
      if (el instanceof HTMLButtonElement) return el;
    }
    return null;
  };

  const button = findSendButton();
  const input =
    document.getElementById('prompt-textarea') ||
    document.querySelector('textarea, div[contenteditable="true"][role="textbox"], [contenteditable="true"]');
  if (button && !button.disabled) {
    button.click();
    return { sent: true, method: 'button' };
  }
  if (input) {
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true, keyCode: 13, which: 13 }));
    return { sent: true, method: 'enter' };
  }
  return { sent: false, error: 'send_unavailable' };
})()`;
  return runBrowserScript(windowId, script, 'Submit ChatGPT prompt');
};

const normalizeForMatch = (text: string): string =>
  text
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .replace(/[^\p{L}\p{N}\s]/gu, '')
    .trim();

const didPromptSubmit = (
  prompt: string,
  baseline: ComposerState,
  current: ComposerState
): boolean => {
  const expected = normalizeForMatch(prompt);
  const currentLast = normalizeForMatch(current.lastUserText || '');
  const baselineLast = normalizeForMatch(baseline.lastUserText || '');
  if (current.userTurnCount > baseline.userTurnCount) {
    if (!expected) return true;
    if (currentLast.includes(expected.slice(0, Math.min(80, expected.length)))) return true;
    if (currentLast && currentLast !== baselineLast) return true;
  }
  if (baseline.inputLength > 0 && current.inputLength === 0) {
    return true;
  }
  return false;
};

const sendPrompt = async (windowId: string, prompt: string) => {
  const attemptLimit = 4;
  let lastState: ComposerState | null = null;

  for (let attempt = 1; attempt <= attemptLimit; attempt += 1) {
    const baseline = await getComposerState(windowId);
    lastState = baseline;
    if (!baseline.hasInput) {
      await sleep(600);
      continue;
    }

    await setComposerPrompt(windowId, prompt);
    await sleep(200);

    const readyDeadline = Date.now() + 25_000;
    let readyState = await getComposerState(windowId);
    while (Date.now() < readyDeadline) {
      lastState = readyState;
      const hasPrompt = normalizeForMatch(readyState.inputText).includes(
        normalizeForMatch(prompt).slice(0, 32)
      );
      if (
        hasPrompt &&
        !readyState.pendingUpload &&
        ((!readyState.sendButtonFound && readyState.inputLength > 0) ||
          (readyState.sendButtonFound && !readyState.sendButtonDisabled))
      ) {
        break;
      }
      await sleep(700);
      readyState = await getComposerState(windowId);
    }

    const sendResult = await clickComposerSend(windowId);
    if (!(sendResult && typeof sendResult === 'object' && (sendResult as any).sent)) {
      await sleep(700);
      continue;
    }

    const verifyDeadline = Date.now() + 18_000;
    while (Date.now() < verifyDeadline) {
      const state = await getComposerState(windowId);
      lastState = state;
      if (didPromptSubmit(prompt, baseline, state)) {
        return {
          sent: true,
          method: (sendResult as any).method || 'unknown',
          attempts: attempt,
          verified: true,
          baselineUserTurnCount: baseline.userTurnCount,
          finalUserTurnCount: state.userTurnCount,
        };
      }
      await sleep(650);
    }
  }

  return {
    sent: false,
    error: 'Prompt submission not confirmed in ChatGPT composer',
    verified: false,
    lastState,
  };
};

const ensureFileInputVisible = async (windowId: string) => {
  const script = `(() => {
  const findFileInput = () =>
    document.querySelector(
      'input[type="file"], input[type="file"][accept], input[type="file"][multiple]'
    );

  const before = findFileInput();

  // ChatGPT has a few different UIs for attaching files/images. Try the most likely buttons.
  const buttonSelectors = [
    // Generic attach/upload
    'button[aria-label*="attach" i]',
    'button[aria-label*="upload" i]',
    'button[data-testid*="attach" i]',
    'button[title*="attach" i]',
    // Images mode tends to show a small image icon button in the prompt bar.
    'button[aria-label*="image" i]',
    'button[aria-label*="add image" i]',
    'button[aria-label*="add images" i]',
    'button[aria-label*="add an image" i]',
    // Fallback: any button near the prompt bar with an SVG icon.
    '#prompt-textarea ~ button',
    '[data-testid*="composer" i] button',
  ];

  let clickedSelector = null;
  for (const sel of buttonSelectors) {
    const el = document.querySelector(sel);
    if (el instanceof HTMLButtonElement) {
      el.click();
      clickedSelector = sel;
      break;
    }
  }

  const after = findFileInput();
  if (after && after instanceof HTMLInputElement) {
    after.setAttribute('data-aglit-chatgpt-upload', '1');
  }
  return {
    hadFileInput: !!before,
    clickedSelector,
    hasFileInput: !!after,
    selector: after ? 'input[data-aglit-chatgpt-upload="1"]' : null,
  };
})()`;
  return runBrowserScript(windowId, script, 'Ensure ChatGPT file input visible');
};

const MAX_SAFE_UPLOAD_BYTES = 350 * 1024;

const maybeDownscaleImageForUpload = async (inputPath: string): Promise<string> => {
  // Avoid blowing up p1_browser select_file: it base64-embeds file contents into a JS payload.
  // Chrome extension native messaging has a ~1MB message limit; base64 expands size by ~4/3,
  // and AppleScript fallbacks can hit OS argument-size limits (E2BIG).
  try {
    const stat = await fs.stat(inputPath);
    if (!stat.isFile()) return inputPath;
    if (stat.size <= MAX_SAFE_UPLOAD_BYTES) return inputPath;

    if (process.platform !== 'darwin') {
      return inputPath;
    }

    const base = path.basename(inputPath).replace(/\.[^.]+$/, '');
    const outPath = path.join(os.tmpdir(), `${base}-upload-1024-${Date.now()}.jpg`);

    // Downscale + recompress with sips (ships with macOS). Keep it simple and deterministic.
    // -Z sets the maximum pixel dimension.
    // formatOptions is JPEG quality 0-100.
    await execFileAsync('/usr/bin/sips', [
      '-Z',
      '1024',
      '-s',
      'format',
      'jpeg',
      '-s',
      'formatOptions',
      '80',
      inputPath,
      '--out',
      outPath,
    ]);

    const outStat = await fs.stat(outPath);
    if (outStat.isFile() && outStat.size > 0) {
      return outPath;
    }
  } catch {
    // Best-effort: fall back to the original file.
  }

  return inputPath;
};

const uploadFile = async (windowId: string, filePath: string, selector?: string | null) => {
  const resolvedPath = await maybeDownscaleImageForUpload(filePath);
  const response = await runTool({
    toolName: 'p1_browser',
    args: {
      action: 'select_file',
      windowId,
      selector:
        typeof selector === 'string' && selector.trim().length ? selector : 'input[type="file"]',
      filePath: resolvedPath,
    },
    reason: 'Upload image file to ChatGPT',
  });
  return unwrapToolResult(response) || {};
};

type MediaExtraction = {
  imageUrls: string[];
  assistantText?: string;
};

type ImageCandidate = {
  src: string;
  href?: string;
  width?: number;
  height?: number;
};

const extractMedia = async (windowId: string): Promise<MediaExtraction> => {
  const script = `(() => {
  const main = document.querySelector('main') || document.body;
  const imageUrls = [];
  const seen = new Set();
  const pickBestSrc = (img) => {
    const candidates = [];
    const srcset = String(img.getAttribute('srcset') || img.srcset || '').trim();
    if (srcset) {
      const entries = srcset
        .split(',')
        .map(part => part.trim())
        .filter(Boolean)
        .map(part => {
          const pieces = part.split(/\\s+/).filter(Boolean);
          const url = pieces[0] || '';
          const descriptor = pieces[1] || '';
          let score = 0;
          if (/^\\d+w$/i.test(descriptor)) score = Number(descriptor.replace(/w$/i, ''));
          else if (/^\\d+(\\.\\d+)?x$/i.test(descriptor)) {
            score = Math.round(Number(descriptor.replace(/x$/i, '')) * 1000);
          }
          return { url, score: Number.isFinite(score) ? score : 0 };
        })
        .filter(entry => !!entry.url);
      candidates.push(...entries);
    }
    const current = img.currentSrc || img.src || '';
    if (current) candidates.push({ url: current, score: 1 });
    if (!candidates.length) return '';
    candidates.sort((a, b) => b.score - a.score);
    return candidates[0]?.url || '';
  };
  const assistantTurns = Array.from(
    main.querySelectorAll('[data-message-author-role="assistant"], [data-testid*="assistant" i]')
  );

  const imgs = (
    assistantTurns.length
      ? assistantTurns.flatMap(turn => Array.from(turn.querySelectorAll('img')))
      : Array.from(main.querySelectorAll('img'))
  );
  for (const img of imgs) {
    const src = pickBestSrc(img);
    if (!src) continue;
    // Skip placeholder / partially-loaded images.
    if (!img.complete) continue;
    if (!img.naturalWidth || !img.naturalHeight) continue;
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
  if (assistantTurns.length) {
    const last = assistantTurns[assistantTurns.length - 1];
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

const ensureImagesMode = async (windowId: string) => {
  const script = `(() => {
  try {
    if (location.pathname.includes('/images')) return { already: true, clicked: false, path: location.pathname };
  } catch {}

  const scope =
    document.querySelector('nav') ||
    document.querySelector('aside') ||
    document.querySelector('[data-testid*="sidebar" i]') ||
    document.body;

  const candidates = Array.from(scope.querySelectorAll('a, button, [role="button"], [role="link"]'));
  const pick = candidates.find(el => {
    const label = (el.getAttribute('aria-label') || '').trim();
    const text = (el.textContent || '').trim();
    return /\\bimages\\b/i.test(label) || /\\bimages\\b/i.test(text);
  });

  if (!pick) return { already: false, clicked: false, reason: 'not_found' };
  const href = pick instanceof HTMLAnchorElement ? pick.href : pick.getAttribute('href');
  pick.click();
  return { already: false, clicked: true, href: href || null };
})()`;

  return runBrowserScript(windowId, script, 'Ensure ChatGPT Images mode');
};

const extractLatestAssistantImageCandidate = async (
  windowId: string
): Promise<{
  candidate?: ImageCandidate;
  assistantText?: string;
  generationActive?: boolean;
  assistantPending?: boolean;
}> => {
  const script = `(() => {
  const main = document.querySelector('main') || document.body;
  const pickBestSrc = (img) => {
    const candidates = [];
    const srcset = String(img.getAttribute('srcset') || img.srcset || '').trim();
    if (srcset) {
      const entries = srcset
        .split(',')
        .map(part => part.trim())
        .filter(Boolean)
        .map(part => {
          const pieces = part.split(/\\s+/).filter(Boolean);
          const url = pieces[0] || '';
          const descriptor = pieces[1] || '';
          let score = 0;
          if (/^\\d+w$/i.test(descriptor)) score = Number(descriptor.replace(/w$/i, ''));
          else if (/^\\d+(\\.\\d+)?x$/i.test(descriptor)) {
            score = Math.round(Number(descriptor.replace(/x$/i, '')) * 1000);
          }
          return { url, score: Number.isFinite(score) ? score : 0 };
        })
        .filter(entry => !!entry.url);
      candidates.push(...entries);
    }
    const current = img.currentSrc || img.src || '';
    if (current) candidates.push({ url: current, score: 1 });
    if (!candidates.length) return '';
    candidates.sort((a, b) => b.score - a.score);
    return candidates[0]?.url || '';
  };
  const isVisible = (el) => {
    if (!(el instanceof HTMLElement)) return false;
    if (el.hidden) return false;
    const style = window.getComputedStyle(el);
    if (!style || style.display === 'none' || style.visibility === 'hidden') return false;
    return !!(el.offsetWidth || el.offsetHeight || el.getClientRects().length);
  };
  const turns = Array.from(main.querySelectorAll('[data-message-author-role=\"assistant\"]'));
  const detectGenerationActive = () => {
    const stopButtons = Array.from(
      document.querySelectorAll('button, [role="button"]')
    ).filter(el => {
      if (!(el instanceof HTMLElement)) return false;
      if (!isVisible(el)) return false;
      const label = (
        el.getAttribute('aria-label') ||
        el.getAttribute('title') ||
        el.textContent ||
        ''
      ).trim();
      if (!label) return false;
      if (!/\\bstop(\\s+generating)?\\b/i.test(label)) return false;
      const disabledAttr = el.getAttribute('aria-disabled');
      return disabledAttr !== 'true';
    });
    if (stopButtons.length) return true;
    const streaming = document.querySelector(
      '[data-testid*="streaming" i], [data-testid*="typing" i], [aria-label*="generating" i], [aria-label*="thinking" i]'
    );
    if (streaming) return true;
    const textSource =
      (turns.length ? turns[turns.length - 1]?.textContent : main.textContent) || '';
    const lowerText = String(textSource).toLowerCase();
    const looksInProgress =
      /\b(creating|analyzing|processing|rendering|generating)\s+image\b/i.test(lowerText) ||
      /\bimage\s+(is\s+)?(being\s+)?(created|generated)\b/i.test(lowerText);
    const looksComplete = /\bimage\s+(created|generated|ready)\b/i.test(lowerText);
    return looksInProgress && !looksComplete;
  };
  const detectAssistantPending = (turn) => {
    if (!turn) return true;
    const turnText = (turn.textContent || '').toLowerCase();
    const hasInProgressText =
      /\b(creating|analyzing|processing|rendering|generating)\s+image\b/i.test(turnText) ||
      /\bimage\s+(is\s+)?(being\s+)?(created|generated)\b/i.test(turnText) ||
      /\bworking on\b/i.test(turnText);
    const hasCompletedText = /\bimage\s+(created|generated|ready)\b/i.test(turnText);
    const pendingNodes = turn.querySelector(
      '[role="progressbar"], [aria-busy="true"], [data-testid*="streaming" i], [data-testid*="typing" i], [data-state="running" i]'
    );
    if (hasCompletedText && !pendingNodes) return false;
    if (hasInProgressText && !hasCompletedText) return true;
    if (pendingNodes) return true;
    const statusLike = Array.from(
      turn.querySelectorAll('[class*="loading" i], [class*="spinner" i], [data-testid*="tool" i]')
    ).some(el => {
      if (!(el instanceof HTMLElement)) return false;
      if (!isVisible(el)) return false;
      const text = (el.textContent || '').trim();
      if (!text) return false;
      return /\\b(analyzing|analysis|processing|generating|thinking|running|working|preparing)\\b/i.test(text);
    });
    return statusLike;
  };
  const generationActive = detectGenerationActive();
  const pickTurn = turns.length ? turns[turns.length - 1] : null;
  const assistantPending = pickTurn ? detectAssistantPending(pickTurn) : generationActive;

  const text = ((pickTurn || main).textContent || '').trim();
  const assistantText = text ? text.slice(0, 4000) : null;

  const scope = pickTurn || main;
  const imgs = Array.from(scope.querySelectorAll('img'));
  if (!imgs.length) {
    return {
      ok: false,
      reason: pickTurn ? 'no_img_in_last_turn' : 'no_img_in_scope',
      assistantText,
      generationActive,
      assistantPending
    };
  }

  const scored = imgs
    .map((img, idx) => {
      const src = pickBestSrc(img);
      const w = img.naturalWidth || img.width || 0;
      const h = img.naturalHeight || img.height || 0;
      const area = (w || 0) * (h || 0);
      return { img, src, w, h, area, idx };
    })
    .filter(entry => {
      if (!entry.src) return false;
      // Skip placeholder / partially-loaded images.
      if (!entry.img.complete) return false;
      if (!entry.img.naturalWidth || !entry.img.naturalHeight) return false;
      if (entry.src.startsWith('data:')) return false;
      if (entry.w && entry.h && entry.w < 96 && entry.h < 96) return false;
      if (/favicon|logo|avatar|spinner|loading/i.test(entry.src)) return false;
      return true;
    })
    // Prefer the most recent image in the assistant turn; break ties by resolution.
    .sort((a, b) => (b.idx - a.idx) || (b.area - a.area));

  const best = scored[0];
  if (!best) return { ok: false, reason: 'no_candidate', assistantText, generationActive, assistantPending };

  const a = best.img.closest('a');
  const href = a && a instanceof HTMLAnchorElement ? a.href : null;

  return {
    ok: true,
    generationActive,
    assistantPending,
    assistantText,
    candidate: {
      src: best.src,
      href: href || null,
      width: best.w || null,
      height: best.h || null
    }
  };
})()`;

  const result = await runBrowserScript(
    windowId,
    script,
    'Extract latest assistant image candidate'
  );
  if (!result || typeof result !== 'object') return {};
  const record = result as Record<string, unknown>;
  const candidateRaw = record.candidate as Record<string, unknown> | undefined;
  const candidate =
    candidateRaw && typeof candidateRaw.src === 'string' && candidateRaw.src.trim().length
      ? {
          src: candidateRaw.src.trim(),
          href:
            typeof candidateRaw.href === 'string'
              ? candidateRaw.href.trim() || undefined
              : undefined,
          width: typeof candidateRaw.width === 'number' ? candidateRaw.width : undefined,
          height: typeof candidateRaw.height === 'number' ? candidateRaw.height : undefined,
        }
      : undefined;
  const assistantText = typeof record.assistantText === 'string' ? record.assistantText : undefined;
  const generationActive =
    typeof record.generationActive === 'boolean' ? record.generationActive : undefined;
  const assistantPending =
    typeof record.assistantPending === 'boolean' ? record.assistantPending : undefined;
  return { candidate, assistantText, generationActive, assistantPending };
};

const downloadFileToSession = async (params: {
  windowId: string;
  url: string;
  fileName: string;
  timeoutMs: number;
}): Promise<string> => {
  const start = await runTool({
    toolName: 'p1_browser',
    args: {
      action: 'download_file',
      windowId: params.windowId,
      url: params.url,
      file_name: params.fileName,
    },
    reason: 'Download ChatGPT image',
    // Download start should return quickly; don't block this tool run for a long time here.
    timeoutMs: Math.min(30_000, Math.max(5_000, params.timeoutMs)),
  });
  const startMeta = unwrapToolResult(start) || {};
  const streamId =
    (typeof (startMeta as any).streamId === 'string' && (startMeta as any).streamId.trim().length
      ? (startMeta as any).streamId.trim()
      : typeof (startMeta as any).downloadStreamId === 'string' &&
          (startMeta as any).downloadStreamId.trim().length
        ? (startMeta as any).downloadStreamId.trim()
        : typeof (startMeta as any).windowId === 'string' &&
            (startMeta as any).windowId.trim().length
          ? (startMeta as any).windowId.trim()
          : null) ?? null;
  if (!streamId) {
    throw new Error('ChatGPT image download did not return a streamId.');
  }

  const deadline = Date.now() + Math.max(1000, params.timeoutMs);
  let lastBytes = -1;
  let lastChangeAt = Date.now();
  while (Date.now() < deadline) {
    let meta: any = {};
    try {
      const progress = await runTool({
        toolName: 'p1_browser',
        args: { action: 'check_download_progress', streamId },
        reason: 'Wait for ChatGPT image download',
        timeoutMs: 15_000,
      });
      meta = unwrapToolResult(progress) || {};
    } catch {
      meta = {};
    }
    const status = typeof (meta as any).status === 'string' ? (meta as any).status : null;
    const bytes =
      typeof (meta as any).bytesDownloaded === 'number'
        ? (meta as any).bytesDownloaded
        : typeof (meta as any).totalBytesDownloaded === 'number'
          ? (meta as any).totalBytesDownloaded
          : typeof (meta as any).receivedBytes === 'number'
            ? (meta as any).receivedBytes
            : null;
    if (typeof bytes === 'number' && bytes > lastBytes) {
      lastBytes = bytes;
      lastChangeAt = Date.now();
    }
    if (status === 'completed') {
      const filePath = typeof (meta as any).filePath === 'string' ? (meta as any).filePath : null;
      if (filePath && filePath.trim().length > 0) {
        return sanitizeFilePathString(filePath);
      }
      throw new Error('ChatGPT image download completed but filePath missing.');
    }
    if (status === 'error') {
      const errorText =
        typeof (meta as any).error === 'string'
          ? (meta as any).error
          : typeof (meta as any).message === 'string'
            ? (meta as any).message
            : 'unknown_error';
      throw new Error(`ChatGPT image download failed (${errorText}).`);
    }
    if (Date.now() - lastChangeAt > 20_000) {
      throw new Error(`ChatGPT image download stalled (status=${status || 'unknown'})`);
    }
    await sleep(1200);
  }

  throw new Error(`ChatGPT image download timed out after ${params.timeoutMs}ms.`);
};

const downloadImageViaDataUrl = async (params: {
  windowId: string;
  imageUrl: string;
  fileName: string;
  timeoutMs: number;
}): Promise<string> => {
  const response = await runTool({
    toolName: 'p1_browser',
    args: {
      action: 'execute_javascript',
      windowId: params.windowId,
      download_file_name: params.fileName,
      auto_download_data_url: true,
      timeout: Math.min(Math.max(params.timeoutMs, 1000), 60000),
      code: `(() => {
  const primaryUrl = ${JSON.stringify(params.imageUrl)};

  const isImageContentType = (ct) => typeof ct === 'string' && /^image\\//i.test(ct.trim());
  const isLikelyImage = (ct) => {
    const v = (ct || '').trim().toLowerCase();
    if (!v) return true; // some blob: responses omit content-type
    if (isImageContentType(v)) return true;
    if (v === 'application/octet-stream') return true;
    return false;
  };

  const blobToDataUrl = (blob) =>
    new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = () => reject(new Error('file_reader_failed'));
      reader.readAsDataURL(blob);
    });

  const toDataUrlFromFetch = async (u) => {
    const tryFetch = async (credentials) => {
      const res = await fetch(u, { credentials, cache: 'no-store' });
      if (!res.ok) throw new Error('fetch_failed_' + res.status);
      const ct = res.headers.get('content-type') || '';
      const blob = await res.blob();
      if (!blob || !blob.size) throw new Error('fetch_empty_blob');
      if (!isLikelyImage(ct)) throw new Error('fetch_not_image_' + ct);
      return await blobToDataUrl(blob);
    };

    // First try without credentials (best chance to pass CORS). If that fails, try credentialed.
    try {
      return await tryFetch('omit');
    } catch (e1) {
      return await tryFetch('include');
    }
  };

  // Best-effort fallback: attempt to convert via canvas. This will fail on cross-origin images
  // (tainted canvas), but works for same-origin/blob URLs.
  const toDataUrlFromCanvas = (u) => {
    const imgs = Array.from(document.querySelectorAll('img'));
    const pick = imgs.find(img => {
      const s = img.currentSrc || img.src || '';
      return s === u;
    });
    if (!pick) throw new Error('no_matching_img_element');
    const w = pick.naturalWidth || pick.width || 0;
    const h = pick.naturalHeight || pick.height || 0;
    if (!w || !h) throw new Error('no_dimensions');
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('no_canvas_context');
    ctx.drawImage(pick, 0, 0, w, h);
    return canvas.toDataURL('image/png');
  };

  // Try to find a better URL than <img src> when possible (some UIs wrap images with a same-origin link).
  const tryUrls = [];
  tryUrls.push(primaryUrl);
  try {
    const imgs = Array.from(document.querySelectorAll('img'));
    const match = imgs.find(img => (img.currentSrc || img.src || '') === primaryUrl);
    const a = match ? match.closest('a') : null;
    if (a && a instanceof HTMLAnchorElement && a.href && /^https?:\\/\\//i.test(a.href)) {
      tryUrls.unshift(a.href);
    }
  } catch {}

  return (async () => {
    const errors = [];
    for (const u of tryUrls) {
      if (!u) continue;
      try {
        return await toDataUrlFromFetch(u);
      } catch (e) {
        errors.push({ url: u, error: String(e) });
      }
    }

    // Canvas fallback (may still succeed for blob:/same-origin)
    try {
      return toDataUrlFromCanvas(primaryUrl);
    } catch (e2) {
      return { ok: false, errors, error2: String(e2), url: primaryUrl };
    }
  })();
})()`,
    },
    reason: 'Convert ChatGPT image to data URL',
    timeoutMs: 60000,
  });

  const meta = unwrapToolResult(response) || {};
  const returned = (meta as any)?.returnValue ?? (meta as any)?.structuredResponse?.result;
  if (returned && typeof returned === 'object' && (returned as any).ok === false) {
    const detail = JSON.stringify(returned);
    throw new Error(`Failed to convert ChatGPT image to data URL (${detail.slice(0, 500)})`);
  }
  const download = (meta as any)?.structuredResponse?.download as
    | { filePath?: string; fileName?: string; streamId?: string }
    | undefined;
  const filePath = typeof download?.filePath === 'string' ? download.filePath.trim() : '';
  const normalized = sanitizeFilePathString(filePath);
  if (!normalized) {
    throw new Error('Failed to auto-save ChatGPT image data URL (missing download.filePath).');
  }
  return normalized;
};

type WaitForGeneratedImageOptions = {
  settleMs?: number;
  idleMs?: number;
  requireGenerationIdle?: boolean;
  requireAssistantComplete?: boolean;
};

const waitForGeneratedImage = async (
  windowId: string,
  maxWaitMs: number,
  baselineUrls?: string[],
  options?: WaitForGeneratedImageOptions
): Promise<{ media: MediaExtraction; candidate?: ImageCandidate; assistantText?: string }> => {
  const deadline = Date.now() + Math.max(0, maxWaitMs);
  const settleMs = Math.min(Math.max(options?.settleMs ?? 8000, 2000), 45000);
  const idleMs = Math.min(Math.max(options?.idleMs ?? 3000, 0), 30000);
  const requireGenerationIdle = options?.requireGenerationIdle !== false;
  const requireAssistantComplete = options?.requireAssistantComplete !== false;
  const startedAt = Date.now();
  let lastLogAt = startedAt;
  let lastMedia: MediaExtraction = { imageUrls: [] };
  let lastAssistantText: string | undefined;
  let lastCandidate: ImageCandidate | undefined;
  let lastCandidateSignature: string | null = null;
  let candidateLastChangedAt = 0;
  let lastUrlsSignature: string | null = null;
  let urlsLastChangedAt = 0;
  let generationBecameIdleAt = 0;
  let lastGenerationActive = false;
  let assistantBecameIdleAt = 0;
  let lastAssistantPending = true;
  const baseline = new Set((baselineUrls || []).filter(Boolean));

  while (Date.now() < deadline) {
    const [media, candidateResult] = await Promise.all([
      extractMedia(windowId).catch(() => ({ imageUrls: [] }) as MediaExtraction),
      extractLatestAssistantImageCandidate(windowId).catch(() => ({}) as any),
    ]);
    // Filter out any pre-existing images (stale content from an older chat).
    const freshUrls = media.imageUrls.filter(u => !baseline.has(u));
    lastMedia = { imageUrls: freshUrls };
    lastAssistantText = candidateResult.assistantText || media.assistantText || lastAssistantText;
    const now = Date.now();
    const generationActive = !!candidateResult.generationActive;
    const assistantPending =
      candidateResult.assistantPending === undefined
        ? generationActive
        : !!candidateResult.assistantPending;
    if (generationActive) {
      generationBecameIdleAt = 0;
    } else if (!generationBecameIdleAt || lastGenerationActive) {
      generationBecameIdleAt = now;
    }
    lastGenerationActive = generationActive;
    if (assistantPending) {
      assistantBecameIdleAt = 0;
    } else if (!assistantBecameIdleAt || lastAssistantPending) {
      assistantBecameIdleAt = now;
    }
    lastAssistantPending = assistantPending;

    const nextCandidate = candidateResult.candidate;
    if (nextCandidate?.src && !baseline.has(nextCandidate.src)) {
      lastCandidate = nextCandidate;
      const signature = [
        nextCandidate.src,
        nextCandidate.href || '',
        String(nextCandidate.width || ''),
        String(nextCandidate.height || ''),
      ].join('|');
      if (signature !== lastCandidateSignature) {
        lastCandidateSignature = signature;
        candidateLastChangedAt = now;
      }
    }

    const generationIsIdle =
      !requireGenerationIdle ||
      (!generationActive && generationBecameIdleAt > 0 && now - generationBecameIdleAt >= idleMs);
    const assistantIsComplete =
      !requireAssistantComplete ||
      (!assistantPending && assistantBecameIdleAt > 0 && now - assistantBecameIdleAt >= idleMs);
    const readyForDownload = generationIsIdle && assistantIsComplete;
    const candidateIsStable =
      !!lastCandidateSignature &&
      candidateLastChangedAt > 0 &&
      now - candidateLastChangedAt >= settleMs;

    const urlsSignature = freshUrls.length ? [...freshUrls].sort().join('|') : '';
    if (urlsSignature && urlsSignature !== lastUrlsSignature) {
      lastUrlsSignature = urlsSignature;
      urlsLastChangedAt = now;
    }
    const urlsAreStable =
      !!urlsSignature && urlsLastChangedAt > 0 && now - urlsLastChangedAt >= settleMs;

    // Prefer a candidate from the assistant turn.
    if (lastCandidate?.src && candidateIsStable && readyForDownload) {
      return { media: lastMedia, candidate: lastCandidate, assistantText: lastAssistantText };
    }

    // Fall back to URL stability. Avoid returning immediately on the first sighting of a URL,
    // because the Images page can briefly surface thumbnails / placeholders.
    if (urlsAreStable && readyForDownload) {
      return { media: lastMedia, candidate: lastCandidate, assistantText: lastAssistantText };
    }

    // Helpful for debugging CI/dev hangs without being too spammy.
    if (now - lastLogAt > 12000) {
      lastLogAt = now;
      console.error(
        `[custom_chatgpt] waiting_for_image elapsedMs=${now - startedAt} baseline=${baseline.size} candidateStable=${candidateIsStable} generationActive=${generationActive} assistantPending=${assistantPending}`
      );
    }
    await sleep(2000);
  }

  return { media: lastMedia, candidate: lastCandidate, assistantText: lastAssistantText };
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
  // Fallback: search by visible text.
  const scope = document.querySelector('nav, aside, [data-testid*=\"sidebar\" i]') || document.body;
  const elements = Array.from(scope.querySelectorAll('a, button, [role=\"button\"], [role=\"link\"]'));
  const pick = elements.find(el => /\\bnew\\s+chat\\b/i.test((el.textContent || '').trim()));
  if (pick) {
    pick.click();
    return { clicked: true, selector: 'text:new chat' };
  }
  return { clicked: false };
})()`;

  return runBrowserScript(windowId, script, 'Open ChatGPT new chat');
};

const getPageInfo = async (
  windowId: string,
  reason: string
): Promise<{ url?: string; title?: string }> => {
  try {
    const result = await runBrowserScript(
      windowId,
      '({ url: location.href, title: document.title })',
      reason
    );
    if (result && typeof result === 'object') {
      const record = result as Record<string, unknown>;
      return {
        url: parseString(record.url),
        title: parseString(record.title),
      };
    }
  } catch {
    // Ignore page info failures.
  }
  return {};
};

const listBrowserTabs = async (
  windowId: string
): Promise<Array<{ url?: string; title?: string; active?: boolean }>> => {
  try {
    const response = await runTool({
      toolName: 'p1_browser',
      args: { action: 'list_tabs', windowId },
      reason: 'List browser tabs for ChatGPT login assist',
      timeoutMs: 60000,
    });
    const result = unwrapToolResult(response) || {};
    const tabs = Array.isArray((result as any)?.tabs) ? (result as any).tabs : [];
    return tabs
      .filter((tab: any) => tab && typeof tab === 'object')
      .map((tab: any) => ({
        url: parseString(tab.url),
        title: parseString(tab.title),
        active: tab.active === true,
      }));
  } catch {
    return [];
  }
};

const clickLoginButton = async (
  windowId: string
): Promise<{ clicked: boolean; label?: string | null }> => {
  const script = `(() => {
  const lower = (s) => (s || '').toLowerCase();
  const txt = (el) => String(el?.textContent || '').trim();
  const candidates = Array.from(document.querySelectorAll('a,button,[role="button"],[role="link"]'));
  const pick = candidates.find((el) => {
    const t = lower(txt(el));
    const aria = lower(el.getAttribute?.('aria-label') || '');
    const title = lower(el.getAttribute?.('title') || '');
    const combined = [t, aria, title].join(' ');
    return (
      combined === 'log in' ||
      combined === 'login' ||
      combined === 'sign in' ||
      combined.includes(' log in') ||
      combined.includes(' login') ||
      combined.includes(' sign in')
    );
  });
  if (!pick) return { clicked: false };
  const label = (txt(pick) || pick.getAttribute?.('aria-label') || '').trim();
  try { pick.scrollIntoView({ block: 'center', inline: 'center' }); } catch {}
  try {
    pick.click();
    return { clicked: true, label: label || null };
  } catch {
    return { clicked: false, label: label || null };
  }
})()`;
  const result = await runBrowserScript(windowId, script, 'ChatGPT login assist: click sign in');
  if (result && typeof result === 'object') {
    return {
      clicked: (result as any).clicked === true,
      label: parseString((result as any).label) || null,
    };
  }
  return { clicked: false };
};

const clickContinueWithGoogle = async (
  windowId: string
): Promise<{ clicked: boolean; label?: string | null }> => {
  const script = `(() => {
  const lower = (s) => (s || '').toLowerCase();
  const txt = (el) => String(el?.textContent || '').trim();
  const candidates = Array.from(document.querySelectorAll('a,button,[role="button"],[role="link"]'));
  const pick = candidates.find((el) => {
    const t = lower(txt(el));
    const aria = lower(el.getAttribute?.('aria-label') || '');
    const title = lower(el.getAttribute?.('title') || '');
    const combined = [t, aria, title].join(' ');
    return (
      combined.includes('google') &&
      (combined.includes('continue') || combined.includes('sign in') || combined.includes('login') || combined.includes('log in'))
    );
  });
  if (!pick) return { clicked: false };
  const label = (txt(pick) || pick.getAttribute?.('aria-label') || '').trim();
  try { pick.scrollIntoView({ block: 'center', inline: 'center' }); } catch {}
  try {
    pick.click();
    return { clicked: true, label: label || null };
  } catch {
    return { clicked: false, label: label || null };
  }
})()`;
  const result = await runBrowserScript(
    windowId,
    script,
    'ChatGPT login assist: click continue with Google'
  );
  if (result && typeof result === 'object') {
    return {
      clicked: (result as any).clicked === true,
      label: parseString((result as any).label) || null,
    };
  }
  return { clicked: false };
};

const checkChatgptLoginState = async (
  windowId: string
): Promise<{ loggedOut: boolean; reason?: string }> => {
  const script = `(() => {
  const lower = (s) => (s || '').toLowerCase();
  const body = lower(document.body?.innerText || '');
  const candidates = Array.from(document.querySelectorAll('a,button,[role="button"],[role="link"]'));
  const hasLoginButton = candidates.some((el) => {
    const t = lower(el.textContent || '');
    const aria = lower(el.getAttribute?.('aria-label') || '');
    const combined = [t, aria].join(' ');
    return combined.includes('sign in') || combined.includes('log in') || combined.includes('login');
  });
  if (hasLoginButton) return { loggedOut: true, reason: 'login_button_visible' };
  if (body.includes('sign in') && body.includes('google')) return { loggedOut: true, reason: 'signin_prompt' };
  return { loggedOut: false };
})()`;
  const result = await runBrowserScript(
    windowId,
    script,
    'ChatGPT login assist: check login state'
  );
  if (result && typeof result === 'object') {
    return {
      loggedOut: (result as any).loggedOut === true,
      reason: parseString((result as any).reason),
    };
  }
  return { loggedOut: false };
};

const runGoogleLoginAssist = async (
  windowId: string,
  continueUrl: string
): Promise<Record<string, string>> => {
  const tabsBefore = await listBrowserTabs(windowId);
  const clickedLogin = await clickLoginButton(windowId);
  await sleep(700);
  const clickedGoogle = await clickContinueWithGoogle(windowId);
  await sleep(900);

  const tabsAfter = await listBrowserTabs(windowId);
  const beforeSet = new Set(tabsBefore.map(tab => tab.url).filter(Boolean) as string[]);
  const newTabUrls = tabsAfter
    .map(tab => tab.url)
    .filter((url): url is string => Boolean(url))
    .filter(url => !beforeSet.has(url));
  const oauthUrl = newTabUrls.find(url => /accounts\.google\.com|oauth|auth/i.test(url)) || '';

  if (!clickedGoogle.clicked && !oauthUrl) {
    await runTool({
      toolName: 'p1_browser',
      args: {
        action: 'navigate',
        windowId,
        url: `https://accounts.google.com/AccountChooser?continue=${encodeURIComponent(continueUrl)}`,
        openInBackground: true,
      },
      reason: 'ChatGPT login assist: open Google Account Chooser',
      timeoutMs: 60000,
    }).catch(() => null);
    await sleep(700);
  }

  const pageInfo = await getPageInfo(windowId, 'ChatGPT login assist page info');
  const loginState = await checkChatgptLoginState(windowId).catch(() => ({
    loggedOut: false,
    reason: undefined,
  }));

  return {
    clickedLogin: String(clickedLogin.clicked),
    clickedLoginLabel: clickedLogin.label || '',
    clickedGoogle: String(clickedGoogle.clicked),
    clickedGoogleLabel: clickedGoogle.label || '',
    oauthUrl,
    currentUrl: pageInfo.url || '',
    currentTitle: pageInfo.title || '',
    loggedOut: String(loginState.loggedOut),
    loginReason: loginState.reason || '',
    needsUserAction: String(Boolean(oauthUrl) || loginState.loggedOut),
  };
};

const run = async () => {
  const rawInput = resolveToolInput();
  const input = normalizeInput(rawInput);

  const targetUrl =
    input.action === 'open_settings'
      ? `${BASE_URL}/settings`
      : input.action === 'generate_image' || input.action === 'edit_image'
        ? `${BASE_URL}/images`
        : BASE_URL;
  const nav = await navigateTo(targetUrl, input, 'Open ChatGPT');

  if (input.waitMs) {
    await sleep(input.waitMs);
  }

  let data: ChatgptToolOutput['data'] | undefined;
  let imageUrls: string[] | undefined;
  let assistantText: string | undefined;
  let resultScreenshotPath: string | undefined;
  let downloadedImagePath: string | undefined;
  let downloadedImageSource: string | undefined;

  if (input.action === 'new_chat') {
    data = await openNewChat(nav.windowId);
  } else if (input.action === 'ask') {
    if (!input.prompt) {
      throw new Error('prompt is required for ask action.');
    }
    data = await sendPrompt(nav.windowId, input.prompt);
    if (!data || typeof data !== 'object' || (data as any).sent !== true) {
      throw new Error(
        `Failed to submit prompt in ChatGPT ask flow: ${JSON.stringify(data || {}).slice(0, 500)}`
      );
    }
  } else if (input.action === 'generate_image' || input.action === 'edit_image') {
    if (!input.prompt) {
      throw new Error('prompt is required for generate_image/edit_image actions.');
    }

    let phase = 'init';

    // Guard against hangs inside browser automation calls (we've seen rare cases where the
    // underlying browser step never returns despite per-call timeouts).
    const hardTimeoutMs = Math.min(Math.max(30_000, input.resultWaitMs + 60_000), 420_000);
    const hardDeadline = Date.now() + hardTimeoutMs;
    const hardTimer = setTimeout(() => {
      const msg = `Hard timeout after ${hardTimeoutMs}ms during ${input.action} (phase=${phase})`;
      console.error(`[custom_chatgpt] ${msg}`);
      const output: ChatgptToolOutput = { success: false, action: input.action, error: msg };
      console.log(JSON.stringify(output, null, 2));
      process.exit(1);
    }, hardTimeoutMs);

    // ChatGPT image generation is significantly more reliable in Images mode than in a random
    // chat thread (and the UI/DOM differs). Ensure we are in Images mode before proceeding.
    phase = 'ensure_images_mode';
    await ensureImagesMode(nav.windowId);
    await sleep(750);

    phase = 'ensure_image_generator_ui';
    const imageUi = await ensureFileInputVisible(nav.windowId);
    data = { ...(data || {}), imageUi };
    const uploadSelector =
      imageUi && typeof imageUi === 'object' && typeof (imageUi as any).selector === 'string'
        ? ((imageUi as any).selector as string)
        : null;
    await sleep(250);

    if (input.action === 'edit_image') {
      if (!input.imageFilePath) {
        throw new Error('imageFilePath is required for edit_image action.');
      }
      phase = 'upload_file';
      const uploadResult = await uploadFile(nav.windowId, input.imageFilePath, uploadSelector);
      data = { ...(data || {}), uploadResult: JSON.stringify(uploadResult) };
      await sleep(500);
    }

    const overallDeadline = Date.now() + Math.max(0, input.resultWaitMs);

    // Capture baseline BEFORE sending prompt so we don't accidentally include fast results.
    phase = 'baseline_extract_media';
    const baselineMedia = await extractMedia(nav.windowId);

    phase = 'send_prompt';
    const sendResult = await sendPrompt(nav.windowId, input.prompt);
    data = { ...(data || {}), sendResult: JSON.stringify(sendResult) };
    if (!sendResult || typeof sendResult !== 'object' || (sendResult as any).sent !== true) {
      throw new Error(
        `Failed to submit prompt in ChatGPT ${input.action} flow: ${JSON.stringify(sendResult || {}).slice(0, 500)}`
      );
    }

    const remainingForGeneration = Math.max(0, overallDeadline - Date.now());
    phase = 'wait_for_generated_image';
    let waitedBaseline = baselineMedia.imageUrls;
    // For edit flows, ChatGPT often emits an initial assistant turn like "Analyzing image" that
    // includes the original image (the upload) before producing the edited result. Treat that
    // first candidate as baseline so we wait for the *new* image.
    if (input.action === 'edit_image' && remainingForGeneration > 10_000) {
      phase = 'wait_for_edit_baseline';
      const warm = await waitForGeneratedImage(
        nav.windowId,
        Math.min(45_000, remainingForGeneration),
        waitedBaseline,
        {
          settleMs: 3000,
          idleMs: 0,
          requireGenerationIdle: false,
          requireAssistantComplete: false,
        }
      );
      const extraBaseline: string[] = [];
      if (warm.candidate?.src) extraBaseline.push(warm.candidate.src);
      if (Array.isArray(warm.media?.imageUrls) && warm.media.imageUrls.length) {
        extraBaseline.push(...warm.media.imageUrls);
      }
      waitedBaseline = Array.from(new Set([...waitedBaseline, ...extraBaseline].filter(Boolean)));
    }

    phase = 'wait_for_generated_image';
    const waited = await waitForGeneratedImage(
      nav.windowId,
      remainingForGeneration,
      waitedBaseline,
      input.action === 'edit_image'
        ? { settleMs: 9000, idleMs: 2000, requireGenerationIdle: true }
        : { settleMs: 8000, idleMs: 3000, requireGenerationIdle: true }
    );
    imageUrls = waited.media.imageUrls;
    assistantText = waited.assistantText || waited.media.assistantText;
    const candidate =
      waited.candidate ||
      (imageUrls?.length ? { src: imageUrls[imageUrls.length - 1] } : undefined);

    console.error(
      `[custom_chatgpt] candidate src=${candidate?.src ? candidate.src.slice(0, 120) : 'none'} href=${(candidate as any)?.href ? String((candidate as any).href).slice(0, 120) : 'none'} images=${imageUrls?.length ?? 0}`
    );
    if (candidate?.src) {
      const fileNameHint =
        input.action === 'edit_image' ? 'chatgpt-edit.png' : 'chatgpt-generate.png';
      // Don't tie download time to `resultWaitMs` (image generation can consume most of it).
      // Instead, allocate a bounded chunk of the remaining hard timeout for downloading.
      const remainingHardMs = Math.max(1000, hardDeadline - Date.now() - 2000);
      const downloadBudgetMs = Math.min(90_000, remainingHardMs);
      let urlToDownload = candidate.href || candidate.src;

      // Re-check once shortly after generation to reduce the chance we grab an intermediate render.
      await sleep(2000);
      try {
        const recheck = await extractLatestAssistantImageCandidate(nav.windowId);
        if (recheck?.candidate?.src && recheck.candidate.src !== candidate.src) {
          candidate.src = recheck.candidate.src;
          if (recheck.candidate.href) {
            (candidate as any).href = recheck.candidate.href;
          }
          urlToDownload = (candidate as any).href || candidate.src;
        }
      } catch {
        // ignore
      }

      // For ChatGPT images, the direct `download_file` path can get stuck in "pending" (auth/cookie/CORS).
      // Prefer in-page conversion + auto-download first, then fall back to streaming download.
      try {
        phase = 'download_data_url';
        const downloadStartedAt = Date.now();
        downloadedImagePath = await downloadImageViaDataUrl({
          windowId: nav.windowId,
          imageUrl: candidate.src,
          fileName: fileNameHint,
          timeoutMs: Math.min(downloadBudgetMs, 60000),
        });
        downloadedImageSource = 'data_url';

        if (downloadedImagePath) {
          const ready = await waitForFileReady(downloadedImagePath, 90000, {
            minMtimeMs: downloadStartedAt,
          });
          if (!ready) {
            throw new Error(
              `ChatGPT image download did not finish writing: ${downloadedImagePath}`
            );
          }
        }
      } catch (error) {
        console.warn(
          '[custom_chatgpt] data_url download failed; falling back to download_file:',
          error
        );
        phase = 'download_file';
        if (urlToDownload && typeof urlToDownload === 'string' && urlToDownload.trim().length) {
          const downloadStartedAt = Date.now();
          downloadedImagePath = await downloadFileToSession({
            windowId: nav.windowId,
            url: urlToDownload,
            fileName: fileNameHint,
            timeoutMs: Math.min(downloadBudgetMs, 45_000),
          });
          downloadedImageSource = 'download_file';

          if (downloadedImagePath) {
            const ready = await waitForFileReady(downloadedImagePath, 90000, {
              minMtimeMs: downloadStartedAt,
            });
            if (!ready) {
              throw new Error(
                `ChatGPT image download did not finish writing: ${downloadedImagePath}`
              );
            }
          }
        }
      }
    }

    phase = 'capture_screenshot';
    resultScreenshotPath = await captureScreenshot(
      nav.appId,
      input.action === 'edit_image'
        ? 'Capture ChatGPT screenshot after image edit'
        : 'Capture ChatGPT screenshot after image generation'
    );

    clearTimeout(hardTimer);
  } else if (input.action === 'search_conversations') {
    if (!input.query) {
      throw new Error('query is required for search_conversations action.');
    }
    data = await searchConversations(nav.windowId, input.query, input.openFirst);
  } else if (input.action === 'google_login_assist') {
    data = await runGoogleLoginAssist(nav.windowId, input.continueUrl || BASE_URL);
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
    downloadedImagePath,
    downloadedImageSource,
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
