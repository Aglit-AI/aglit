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

const uploadFile = async (windowId: string, filePath: string) => {
  const resolvedPath = await maybeDownscaleImageForUpload(filePath);
  const response = await runTool({
    toolName: 'p1_browser',
    args: {
      action: 'select_file',
      windowId,
      selector: 'input[type="file"]',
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
): Promise<{ candidate?: ImageCandidate; assistantText?: string }> => {
  const script = `(() => {
  const main = document.querySelector('main') || document.body;
  const turns = Array.from(main.querySelectorAll('[data-message-author-role=\"assistant\"]'));
  const pickTurn = turns.length ? turns[turns.length - 1] : null;
  if (!pickTurn) return { ok: false, reason: 'no_assistant_turn' };

  const text = (pickTurn.textContent || '').trim();
  const assistantText = text ? text.slice(0, 4000) : null;

  const imgs = Array.from(pickTurn.querySelectorAll('img'));
  if (!imgs.length) return { ok: false, reason: 'no_img_in_last_turn', assistantText };

  const scored = imgs
    .map(img => {
      const src = img.currentSrc || img.src || '';
      const w = img.naturalWidth || img.width || 0;
      const h = img.naturalHeight || img.height || 0;
      const area = (w || 0) * (h || 0);
      return { img, src, w, h, area };
    })
    .filter(entry => {
      if (!entry.src) return false;
      if (entry.src.startsWith('data:')) return false;
      if (entry.w && entry.h && entry.w < 96 && entry.h < 96) return false;
      if (/favicon|logo|avatar|spinner|loading/i.test(entry.src)) return false;
      return true;
    })
    .sort((a, b) => b.area - a.area);

  const best = scored[0];
  if (!best) return { ok: false, reason: 'no_candidate', assistantText };

  const a = best.img.closest('a');
  const href = a && a instanceof HTMLAnchorElement ? a.href : null;

  return {
    ok: true,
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
  return { candidate, assistantText };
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
    timeoutMs: 60000,
  });
  const startMeta = unwrapToolResult(start) || {};
  const streamId =
    (typeof (startMeta as any).streamId === 'string' && (startMeta as any).streamId.trim().length
      ? (startMeta as any).streamId.trim()
      : typeof (startMeta as any).downloadStreamId === 'string' &&
          (startMeta as any).downloadStreamId.trim().length
        ? (startMeta as any).downloadStreamId.trim()
        : null) ?? null;
  if (!streamId) {
    throw new Error('ChatGPT image download did not return a streamId.');
  }

  const deadline = Date.now() + Math.max(1000, params.timeoutMs);
  while (Date.now() < deadline) {
    const progress = await runTool({
      toolName: 'p1_browser',
      args: { action: 'check_download_progress', streamId },
      reason: 'Wait for ChatGPT image download',
      timeoutMs: 60000,
    });
    const meta = unwrapToolResult(progress) || {};
    const status = typeof (meta as any).status === 'string' ? (meta as any).status : null;
    if (status === 'completed') {
      const filePath = typeof (meta as any).filePath === 'string' ? (meta as any).filePath : null;
      if (filePath && filePath.trim().length > 0) {
        return filePath.trim();
      }
      throw new Error('ChatGPT image download completed but filePath missing.');
    }
    if (status === 'failed' || status === 'error') {
      const errorText =
        typeof (meta as any).error === 'string'
          ? (meta as any).error
          : typeof (meta as any).message === 'string'
            ? (meta as any).message
            : 'unknown_error';
      throw new Error(`ChatGPT image download failed (${errorText}).`);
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
  const url = ${JSON.stringify(params.imageUrl)};
  const toDataUrlFromFetch = async (u) => {
    const res = await fetch(u);
    if (!res.ok) throw new Error('fetch_failed_' + res.status);
    const blob = await res.blob();
    return await new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = () => reject(new Error('file_reader_failed'));
      reader.readAsDataURL(blob);
    });
  };

  const toDataUrlFromCanvas = () => {
    const imgs = Array.from(document.querySelectorAll('img'));
    const pick = imgs.find(img => {
      const s = img.currentSrc || img.src || '';
      return s === url;
    }) || imgs[0];
    if (!pick) throw new Error('no_img_element');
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

  return (async () => {
    try {
      return await toDataUrlFromFetch(url);
    } catch (e1) {
      try {
        return toDataUrlFromCanvas();
      } catch (e2) {
        return { ok: false, error: String(e1), error2: String(e2), url };
      }
    }
  })();
})()`,
    },
    reason: 'Convert ChatGPT image to data URL',
    timeoutMs: 60000,
  });

  const meta = unwrapToolResult(response) || {};
  const download = (meta as any)?.structuredResponse?.download as
    | { filePath?: string; fileName?: string; streamId?: string }
    | undefined;
  const filePath = typeof download?.filePath === 'string' ? download.filePath.trim() : '';
  if (!filePath) {
    throw new Error('Failed to auto-save ChatGPT image data URL (missing download.filePath).');
  }
  return filePath;
};

const waitForGeneratedImage = async (
  windowId: string,
  maxWaitMs: number,
  baselineUrls?: string[]
): Promise<{ media: MediaExtraction; candidate?: ImageCandidate; assistantText?: string }> => {
  const deadline = Date.now() + Math.max(0, maxWaitMs);
  let lastMedia: MediaExtraction = { imageUrls: [] };
  let lastAssistantText: string | undefined;
  let lastCandidate: ImageCandidate | undefined;
  const baseline = new Set((baselineUrls || []).filter(Boolean));

  while (Date.now() < deadline) {
    const [media, candidateResult] = await Promise.all([
      extractMedia(windowId),
      extractLatestAssistantImageCandidate(windowId),
    ]);
    // Filter out any pre-existing images (stale content from an older chat).
    const freshUrls = media.imageUrls.filter(u => !baseline.has(u));
    lastMedia = { imageUrls: freshUrls };
    lastAssistantText = candidateResult.assistantText || media.assistantText || lastAssistantText;
    const nextCandidate = candidateResult.candidate;
    if (nextCandidate?.src && !baseline.has(nextCandidate.src)) {
      lastCandidate = nextCandidate;
    }

    // Prefer a candidate from the assistant turn. If we at least see images on the page, return too.
    if (lastCandidate?.src) {
      return { media: lastMedia, candidate: lastCandidate, assistantText: lastAssistantText };
    }
    if (lastMedia.imageUrls.length) {
      return { media: lastMedia, candidate: lastCandidate, assistantText: lastAssistantText };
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
  } else if (input.action === 'generate_image' || input.action === 'edit_image') {
    if (!input.prompt) {
      throw new Error('prompt is required for generate_image/edit_image actions.');
    }

    // Start clean to make extraction more reliable.
    await ensureImagesMode(nav.windowId);
    await sleep(400);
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

    const baselineMedia = await extractMedia(nav.windowId);
    const waited = await waitForGeneratedImage(
      nav.windowId,
      input.resultWaitMs,
      baselineMedia.imageUrls
    );
    imageUrls = waited.media.imageUrls;
    assistantText = waited.assistantText || waited.media.assistantText;
    const candidate =
      waited.candidate ||
      (imageUrls?.length ? { src: imageUrls[imageUrls.length - 1] } : undefined);
    if (candidate?.src) {
      const fileNameHint =
        input.action === 'edit_image' ? 'chatgpt-edit.png' : 'chatgpt-generate.png';
      try {
        downloadedImagePath = await downloadImageViaDataUrl({
          windowId: nav.windowId,
          imageUrl: candidate.src,
          fileName: fileNameHint,
          timeoutMs: Math.min(input.resultWaitMs, 60000),
        });
        downloadedImageSource = 'data_url';
      } catch {
        const urlToDownload = candidate.href || candidate.src;
        if (urlToDownload && /^https?:\/\//i.test(urlToDownload)) {
          downloadedImagePath = await downloadFileToSession({
            windowId: nav.windowId,
            url: urlToDownload,
            fileName: fileNameHint,
            timeoutMs: input.resultWaitMs,
          });
          downloadedImageSource = 'download_file';
        }
      }
    }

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
