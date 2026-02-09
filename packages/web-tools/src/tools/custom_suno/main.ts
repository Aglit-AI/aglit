#!/usr/bin/env -S npx ts-node
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import type { SunoToolInput, SunoToolOutput } from './shared/action-tool-types';
import { resolveToolInput } from './shared/args';
import { runTool, sleep, unwrapToolResult } from './shared/runtime';

type SunoAction = SunoToolInput['action'];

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

const BASE_URL = 'https://suno.com';
const DEFAULT_WAIT_MS = 1200;
const NAVIGATION_TIMEOUT_MS = 8000;
// Keep tool calls bounded but generous: web UIs and extension bridges can be slow.
const NAVIGATION_TOOL_TIMEOUT_MS = 60000;

// select_file can be implemented via browser-extension native messaging, which may have small message limits.
// Keep uploaded audio small by re-encoding/shortening when necessary.
const MAX_SAFE_AUDIO_UPLOAD_BYTES = 600 * 1024;
const DEFAULT_UPLOAD_CLIP_SECONDS = 15;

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

const isTimeoutError = (error: unknown): boolean => {
  const message = error instanceof Error ? error.message : String(error);
  return message.toLowerCase().includes('timed out');
};

type NormalizedInput = SunoToolInput & {
  action: SunoAction;
  waitMs: number;
  returnView: boolean;
  downloadFileName?: string;
  audioPath?: string;
  maxWaitMs?: number;
};

const normalizeInput = (raw: Record<string, unknown>): NormalizedInput => {
  const action = (parseString(raw.action) || 'generate_song') as SunoAction;
  const allowed: SunoAction[] = [
    'open',
    'generate_song',
    'generate_from_audio',
    'extend_song',
    'remix_song',
    'edit_song',
    'list_songs',
    'play_song',
    'download_audio',
  ];
  if (!allowed.includes(action)) {
    throw new Error(`Unsupported action "${action}".`);
  }

  const waitMs = parseNumber(raw.waitMs);

  return {
    action,
    audioPath: parseString((raw as any).audioPath),
    prompt: parseString(raw.prompt),
    lyrics: parseString(raw.lyrics),
    style: parseString(raw.style),
    title: parseString(raw.title),
    instrumental: parseBoolean(raw.instrumental),
    songUrl: parseString(raw.songUrl),
    songId: parseString(raw.songId),
    windowId: parseString(raw.windowId),
    browserType: parseString(raw.browserType) as SunoToolInput['browserType'],
    displayNumber: parseNumber(raw.displayNumber),
    waitMs: waitMs && waitMs >= 0 ? Math.min(waitMs, 10000) : DEFAULT_WAIT_MS,
    returnView: parseBoolean(raw.returnView) ?? false,
    downloadFileName: parseString(raw.downloadFileName),
    maxWaitMs: (() => {
      const v = parseNumber((raw as any).maxWaitMs);
      if (v === undefined) return undefined;
      return Math.max(1000, Math.min(240000, Math.floor(v)));
    })(),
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
    navResponse = await runTool({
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
      timeoutMs: 90000,
    });
  } catch (error) {
    if (allowTimeout && isTimeoutError(error)) {
      return {
        windowId: input.windowId || 'pending',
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

  let resolvedUrl = navResult.url || url;
  let resolvedTitle = navResult.title;
  const pageInfo = await getPageInfo(windowId, 'Check Suno navigation');
  if (pageInfo.url) {
    resolvedUrl = pageInfo.url;
  }
  if (pageInfo.title) {
    resolvedTitle = pageInfo.title;
  }

  if (!resolvedUrl.startsWith(BASE_URL)) {
    const retryResponse = await runTool({
      toolName: 'p1_browser',
      args: {
        action: 'navigate',
        url,
        timeout_ms: NAVIGATION_TIMEOUT_MS,
        windowId,
        ...(input.browserType ? { browserType: input.browserType } : {}),
        ...(input.displayNumber !== undefined ? { displayNumber: input.displayNumber } : {}),
      },
      reason: 'Retry Suno navigation',
    });
    const retryResult = unwrapToolResult(retryResponse) || {};
    resolvedUrl = retryResult.url || resolvedUrl;
    resolvedTitle = retryResult.title || resolvedTitle;
    const retryInfo = await getPageInfo(windowId, 'Confirm Suno navigation');
    if (retryInfo.url) {
      resolvedUrl = retryInfo.url;
    }
    if (retryInfo.title) {
      resolvedTitle = retryInfo.title;
    }
  }

  return {
    windowId,
    appId: navResult.appId,
    url: resolvedUrl,
    title: resolvedTitle,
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
    // Hard cap the tool call as well (covers transport / extension stalls).
    timeoutMs: 60000,
  });
  const result = unwrapToolResult(response);
  // Prefer returnValue when present (extension mode), fall back to structured result.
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
  return (result as any)?.result ?? result;
};

const hasCommand = (command: string): boolean => {
  try {
    const probe = process.platform === 'win32' ? `where ${command}` : `command -v ${command}`;
    const res = spawnSync(
      process.platform === 'win32' ? 'cmd' : 'sh',
      [process.platform === 'win32' ? '/c' : '-lc', probe],
      { stdio: 'ignore' }
    );
    return res.status === 0;
  } catch {
    return false;
  }
};

const maybeCompressAudioForUpload = (
  inputPath: string
): { path: string; changed: boolean; note?: string } => {
  try {
    const resolved = path.resolve(inputPath);
    const stat = fs.statSync(resolved);
    if (!stat.isFile()) return { path: resolved, changed: false };
    if (stat.size <= MAX_SAFE_AUDIO_UPLOAD_BYTES) return { path: resolved, changed: false };

    if (!hasCommand('ffmpeg')) {
      return {
        path: resolved,
        changed: false,
        note:
          `audioPath is ${Math.round(stat.size / 1024)}KB (> ${Math.round(MAX_SAFE_AUDIO_UPLOAD_BYTES / 1024)}KB), ` +
          'but ffmpeg is not available to compress it. Upload may fail.',
      };
    }

    const outPath = path.join(os.tmpdir(), `aglit-suno-upload-${Date.now()}.mp3`);
    const args = [
      '-y',
      '-i',
      resolved,
      '-t',
      String(DEFAULT_UPLOAD_CLIP_SECONDS),
      '-vn',
      '-ac',
      '1',
      '-ar',
      '44100',
      '-b:a',
      '96k',
      outPath,
    ];
    const res = spawnSync('ffmpeg', args, { encoding: 'utf8' });
    if (res.status !== 0) {
      return {
        path: resolved,
        changed: false,
        note:
          `ffmpeg failed to compress audio for upload (exit ${res.status}). ` +
          `stderr: ${(res.stderr || '').slice(0, 200)}`,
      };
    }
    const outStat = fs.statSync(outPath);
    if (outStat.isFile() && outStat.size > 0) {
      return {
        path: outPath,
        changed: true,
        note:
          `Compressed upload audio from ${Math.round(stat.size / 1024)}KB -> ${Math.round(outStat.size / 1024)}KB ` +
          `(${DEFAULT_UPLOAD_CLIP_SECONDS}s mp3 @ 96kbps).`,
      };
    }
  } catch {
    // best-effort
  }
  return { path: inputPath, changed: false };
};

const runBrowserScriptFull = async (
  windowId: string,
  params: { code: string; downloadFileName?: string; timeoutMs?: number },
  reason: string
) => {
  const response = await runTool({
    toolName: 'p1_browser',
    args: {
      action: 'execute_javascript',
      windowId,
      code: params.code,
      auto_download_data_url: true,
      ...(params.downloadFileName ? { download_file_name: params.downloadFileName } : {}),
    },
    reason,
    timeoutMs: params.timeoutMs ?? 120000,
  });
  return unwrapToolResult(response) || {};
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

const buildSongUrl = (input: NormalizedInput): string | null => {
  if (input.songUrl) return input.songUrl;
  if (input.songId) {
    return `${BASE_URL}/song/${input.songId}`;
  }
  return null;
};

const parseSongIdFromUrl = (url: string | undefined): string | undefined => {
  if (!url) return undefined;
  const match = url.match(/\/song\/([a-zA-Z0-9_-]+)/);
  return match?.[1];
};

const clickSongAction = async (windowId: string, action: SunoAction) => {
  const patterns =
    action === 'extend_song'
      ? ['extend']
      : action === 'remix_song'
        ? ['remix']
        : ['edit', 'remix', 'extend'];

  const script = `(() => {
  const patterns = ${JSON.stringify(patterns)};
  const candidates = Array.from(document.querySelectorAll('button, a, [role="button"], [role="link"]'));

  const normalize = (s) => (s || '').trim().toLowerCase();
  const matches = (s) => {
    const t = normalize(s);
    return patterns.some(p => t.includes(p));
  };

  for (const el of candidates) {
    const text = normalize(el.textContent);
    const aria = normalize(el.getAttribute && el.getAttribute('aria-label'));
    if (!matches(text) && !matches(aria)) continue;
    const disabled = (el instanceof HTMLButtonElement && el.disabled) || el.getAttribute?.('aria-disabled') === 'true';
    if (disabled) continue;
    el.click();
    return { clicked: true, patterns, text: text.slice(0, 80) || null, aria: aria.slice(0, 80) || null };
  }

  return { clicked: false, patterns };
})()`;

  return runBrowserScript(windowId, script, 'Click Suno song action button');
};

const fillAndSubmitSongForm = async (windowId: string, input: NormalizedInput) => {
  const script = `(() => {
  const result = {
    promptSet: false,
    lyricsSet: false,
    styleSet: false,
    titleSet: false,
    instrumentalToggled: false,
    submitted: false
  };

  const setValue = (el, value) => {
    if (!el || typeof value !== 'string' || !value.trim()) return false;
    if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
      el.focus();
      el.value = value;
      el.dispatchEvent(new Event('input', { bubbles: true }));
      return true;
    }
    if (el.isContentEditable) {
      el.focus();
      el.textContent = value;
      el.dispatchEvent(new Event('input', { bubbles: true }));
      return true;
    }
    return false;
  };

  const promptTarget = document.querySelector('textarea, [contenteditable="true"], input[type="text"]');
  result.promptSet = setValue(promptTarget, ${JSON.stringify(input.prompt || '')});

  const lyricsTarget = document.querySelector('textarea[placeholder*="lyrics" i], textarea[aria-label*="lyrics" i], [contenteditable="true"][aria-label*="lyrics" i]');
  result.lyricsSet = setValue(lyricsTarget, ${JSON.stringify(input.lyrics || '')});

  const styleTarget = document.querySelector('input[placeholder*="style" i], input[aria-label*="style" i], textarea[placeholder*="style" i]');
  result.styleSet = setValue(styleTarget, ${JSON.stringify(input.style || '')});

  const titleTarget = document.querySelector('input[placeholder*="title" i], input[aria-label*="title" i]');
  result.titleSet = setValue(titleTarget, ${JSON.stringify(input.title || '')});

  if (${input.instrumental ? 'true' : 'false'}) {
    const toggle = Array.from(document.querySelectorAll('button, [role="button"]')).find(btn =>
      (btn.textContent || '').trim().toLowerCase() === 'instrumental'
    );
    if (toggle) {
      toggle.click();
      result.instrumentalToggled = true;
    }
  }

  const submitButton = Array.from(document.querySelectorAll('button')).find(btn => {
    const text = (btn.textContent || '').toLowerCase();
    return !btn.disabled && (text.includes('create') || text.includes('generate'));
  });
  if (submitButton) {
    submitButton.click();
    result.submitted = true;
  }

  return result;
})()`;

  return runBrowserScript(windowId, script, 'Fill Suno song form');
};

const ensureAudioInputVisible = async (
  windowId: string
): Promise<{ hasFileInput: boolean; selector?: string | null; clicked?: string | null }> => {
  const script = `(() => {
  const find = () => document.querySelector('input[type="file"]');
  const before = find();

  const matches = (el) => {
    const txt = ((el.textContent || '') + ' ' + (el.getAttribute?.('aria-label') || '') + ' ' + (el.getAttribute?.('title') || '')).toLowerCase();
    return txt.includes('audio') || txt.includes('upload') || txt.includes('input') || txt.includes('add');
  };

  const candidates = Array.from(document.querySelectorAll('button, [role="button"], label'));
  let clicked = null;
  for (const el of candidates) {
    if (!matches(el)) continue;
    try { el.click(); clicked = (el.getAttribute?.('aria-label') || el.getAttribute?.('title') || (el.textContent || '')).trim().slice(0, 80) || 'clicked'; break; } catch {}
  }

  const after = find();
  if (after && after instanceof HTMLInputElement) {
    after.setAttribute('data-aglit-suno-upload', '1');
  }

  return {
    hadFileInput: !!before,
    clicked,
    hasFileInput: !!after,
    selector: after ? 'input[data-aglit-suno-upload=\"1\"]' : null
  };
})()`;

  const result = await runBrowserScript(windowId, script, 'Ensure Suno audio file input visible');
  if (!result || typeof result !== 'object') return { hasFileInput: false };
  const record = result as any;
  return {
    hasFileInput: Boolean(record.hasFileInput),
    selector: typeof record.selector === 'string' ? record.selector : null,
    clicked: typeof record.clicked === 'string' ? record.clicked : null,
  };
};

const selectAudioInputFile = async (
  windowId: string,
  audioPath: string
): Promise<{ selected: boolean; selector?: string; lastError?: string }> => {
  const ensured = await ensureAudioInputVisible(windowId);
  const selectors = [
    ...(ensured.selector ? [ensured.selector] : []),
    'input[type="file"][accept*="audio" i]',
    'input[type="file"][accept*="video" i]',
    'input[type="file"]',
  ].filter(Boolean);

  let lastError = '';
  for (const selector of selectors) {
    try {
      const response = await runTool({
        toolName: 'p1_browser',
        args: { action: 'select_file', windowId, selector, filePath: audioPath },
        reason: `Select Suno audio input file (${selector})`,
        timeoutMs: 60000,
      });
      const result = unwrapToolResult(response) || {};
      if (result && (result.success === true || result.selected === true)) {
        return { selected: true, selector };
      }
      // Some implementations might not return success; treat "no error thrown" as good enough.
      return { selected: true, selector };
    } catch (error) {
      lastError = error instanceof Error ? error.message : String(error);
      continue;
    }
  }

  return { selected: false, lastError };
};

const waitForSongResult = async (
  windowId: string,
  maxWaitMs: number
): Promise<{ songUrl?: string; songId?: string; url?: string; title?: string }> => {
  const started = Date.now();
  const pollMs = 2000;

  const probeScript = `(() => {
  const abs = (href) => {
    if (!href) return '';
    try { return new URL(href, location.href).toString(); } catch { return href; }
  };
  const current = location.href || '';
  const songMatch = current.match(/\\/song\\/([a-zA-Z0-9_-]+)/);
  if (songMatch && songMatch[1]) {
    return { songUrl: current, songId: songMatch[1], url: current, title: document.title || '' };
  }
  const anchors = Array.from(document.querySelectorAll('a[href*=\"/song/\"]'));
  const visible = anchors.filter(a => {
    const r = a.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  });
  const pick = (visible[0] || anchors[0]);
  const href = pick ? abs(pick.getAttribute('href') || pick.href || '') : '';
  const m = href ? href.match(/\\/song\\/([a-zA-Z0-9_-]+)/) : null;
  return { songUrl: href || '', songId: (m && m[1]) ? m[1] : '', url: current, title: document.title || '' };
})()`;

  while (Date.now() - started < maxWaitMs) {
    try {
      const result = await runBrowserScript(windowId, probeScript, 'Wait for Suno song result');
      if (result && typeof result === 'object') {
        const record = result as Record<string, unknown>;
        const songUrl = parseString(record.songUrl);
        const songId = parseString(record.songId);
        const url = parseString(record.url);
        const title = parseString(record.title);
        if (songUrl && songId) {
          return { songUrl, songId, url, title };
        }
      }
    } catch {
      // ignore
    }
    await sleep(pollMs);
  }

  return {};
};

const listSongs = async (windowId: string) => {
  const script = `(() => {
  const entries = Array.from(document.querySelectorAll('a[href*="/song/"], a[href*="/tracks/"]'));
  const songs = [];
  const seen = new Set();

  for (const entry of entries) {
    const href = entry.getAttribute('href') || '';
    if (!href) continue;
    const url = href.startsWith('http') ? href : location.origin + href;
    if (seen.has(url)) continue;
    seen.add(url);

    let title = (entry.textContent || '').trim();
    if (!title) {
      const card = entry.closest('article, [data-testid], [class*="card" i]');
      const heading = card?.querySelector('h1, h2, h3, [class*="title" i]');
      title = (heading?.textContent || '').trim();
    }

    songs.push({ title: title || 'Untitled', url });
  }

  return { count: songs.length, songs: songs.slice(0, 25) };
})()`;

  return runBrowserScript(windowId, script, 'List Suno songs');
};

const playSong = async (windowId: string) => {
  const script = `(() => {
  const playButton = Array.from(document.querySelectorAll('button')).find(btn => {
    const label = (btn.getAttribute('aria-label') || '').toLowerCase();
    const text = (btn.textContent || '').toLowerCase();
    return !btn.disabled && (label.includes('play') || text.includes('play'));
  });
  if (playButton) {
    playButton.click();
    return { played: true };
  }
  return { played: false };
})()`;

  return runBrowserScript(windowId, script, 'Play Suno song');
};

const downloadAudio = async (
  windowId: string,
  downloadFileName?: string
): Promise<{ downloadedFilePath?: string; audioSrc?: string; message?: string }> => {
  const extractTextFromToolResponse = (value: unknown): string | null => {
    if (!value) return null;
    if (typeof value === 'string') return value;
    if (typeof value === 'object') {
      const record = value as any;
      if (typeof record.text === 'string' && record.text.trim()) return record.text;
      if (typeof record.content === 'string' && record.content.trim()) return record.content;
      const content = record.content;
      if (Array.isArray(content)) {
        const textParts = content
          .map(entry => (entry && typeof entry === 'object' ? (entry as any).text : null))
          .filter((text): text is string => typeof text === 'string' && text.trim().length > 0);
        if (textParts.length > 0) return textParts.join('\n');
      }
      // Some tool responses include stdout/stderr objects.
      if (typeof record.stdout === 'string' && record.stdout.trim()) return record.stdout;
      if (typeof record.stderr === 'string' && record.stderr.trim()) return record.stderr;
    }
    return null;
  };

  const extractDownloadStreamId = (value: unknown): string | null => {
    const text = extractTextFromToolResponse(value);
    if (!text) return null;
    const match = text.match(/Stream ID:\s*([^\s]+)/i);
    const id = match && match[1] ? match[1].trim() : '';
    if (!id) return null;
    // Ignore browser live-stream IDs; we need the download stream ID.
    if (id.startsWith('browser-tab:')) return null;
    return id;
  };

  const probeScript = `async () => {
  const sleep = (ms) => new Promise(r => setTimeout(r, ms));

  const findAudioSrc = () => {
    const audio = document.querySelector('audio');
    const src =
      (audio && (audio.currentSrc || audio.src)) ||
      (document.querySelector('audio source') && document.querySelector('audio source').src) ||
      '';
    return src || '';
  };

  const clickPlay = () => {
    const els = Array.from(document.querySelectorAll('button,[role="button"]'));
    const pick = els.find(el => {
      const s = ((el.getAttribute?.('aria-label')||'') + ' ' + (el.textContent||'')).toLowerCase();
      return s.includes('play') && !s.includes('playlist');
    });
    if (pick) { try { pick.click(); return true; } catch {} }
    return false;
  };

  const clicked = clickPlay();
  for (let i = 0; i < 30; i++) {
    const src = findAudioSrc();
    if (src) return { src, clicked, tries: i + 1 };
    await sleep(500);
  }
  return { src: '', clicked, tries: 30 };
}`;

  const probe = await runBrowserScript(windowId, `(${probeScript})()`, 'Find Suno audio src');
  const src = probe && typeof probe === 'object' ? parseString((probe as any).src) : undefined;
  if (!src) {
    return { message: 'Could not find an <audio> src on the page. Try opening the song page.' };
  }

  const inferName = () => {
    const fromArg = parseString(downloadFileName);
    if (fromArg) return fromArg;
    const clean = src.split('?', 1)[0] || src;
    const m = clean.match(/\.([a-z0-9]+)$/i);
    const ext = m?.[1]?.toLowerCase() || 'm4a';
    return `suno-audio.${ext}`;
  };

  // Prefer browser-native download (avoids giant data URLs for longer songs).
  const start = await runTool({
    toolName: 'p1_browser',
    args: { action: 'download_file', windowId, url: src, file_name: inferName() },
    reason: 'Download Suno audio',
    timeoutMs: 60000,
  });
  const startMeta = unwrapToolResult(start) || {};
  // p1_browser download_file sometimes only includes the download stream ID in the user-visible text,
  // while `_meta.streamId` is the browser live stream ID (browser-tab:...).
  const streamId =
    (typeof (startMeta as any).downloadStreamId === 'string' &&
    (startMeta as any).downloadStreamId.trim().length
      ? (startMeta as any).downloadStreamId.trim()
      : typeof (startMeta as any).streamId === 'string' && (startMeta as any).streamId.trim().length
        ? (startMeta as any).streamId.trim()
        : null) ??
    extractDownloadStreamId(startMeta) ??
    extractDownloadStreamId(start) ??
    null;

  if (streamId && !streamId.startsWith('browser-tab:')) {
    const deadline = Date.now() + 4 * 60 * 1000;
    while (Date.now() < deadline) {
      const progress = await runTool({
        toolName: 'p1_browser',
        args: { action: 'check_download_progress', streamId },
        reason: 'Wait for Suno audio download',
        timeoutMs: 60000,
      });
      const meta = unwrapToolResult(progress) || {};
      const toolError = (meta as any)?.isError === true;
      if (toolError) {
        const errorText =
          parseString((meta as any).error) ||
          parseString((meta as any).message) ||
          extractTextFromToolResponse(meta) ||
          'unknown_error';
        return { message: `Download failed: ${errorText}`, audioSrc: src };
      }
      const status = typeof (meta as any).status === 'string' ? (meta as any).status : null;
      if (status === 'completed') {
        const filePath = parseString((meta as any).filePath);
        if (filePath) {
          return { downloadedFilePath: filePath, audioSrc: src };
        }
        return { message: 'Download completed but filePath missing.', audioSrc: src };
      }
      if (status === 'failed' || status === 'error') {
        const errorText =
          parseString((meta as any).error) ||
          parseString((meta as any).message) ||
          `download_failed_${status}`;
        return { message: `Download failed: ${errorText}`, audioSrc: src };
      }
      await sleep(1200);
    }
    return { message: 'Timed out waiting for download to complete.', audioSrc: src };
  }

  // Fallback: data URL download when download_file doesn't support the URL.
  const fetchScript = `async () => {
  const src = ${JSON.stringify(src)};

  const blobToDataUrl = (blob) =>
    new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = () => reject(new Error('file_reader_failed'));
      reader.readAsDataURL(blob);
    });

  const tryFetch = async (credentials) => {
    const resp = await fetch(src, { credentials, cache: 'no-store' });
    if (!resp.ok) throw new Error('fetch_failed_' + resp.status);
    const blob = await resp.blob();
    if (!blob || !blob.size) throw new Error('fetch_empty_blob');
    return await blobToDataUrl(blob);
  };

  try {
    return await tryFetch('omit');
  } catch {
    return await tryFetch('include');
  }
}`;

  const result = await runBrowserScriptFull(
    windowId,
    { code: `(${fetchScript})()`, downloadFileName: inferName(), timeoutMs: 180000 },
    'Download Suno audio (data URL)'
  );
  const download = (result as any)?.structuredResponse?.download as any;
  const filePath =
    parseString(download?.filePath) ||
    parseString((result as any)?.download?.filePath) ||
    parseString((result as any)?.filePath);

  return {
    downloadedFilePath: filePath,
    audioSrc: src,
    message: filePath ? undefined : 'Download did not return filePath.',
  };
};

const run = async () => {
  const rawInput = resolveToolInput();
  const input = normalizeInput(rawInput);

  let targetUrl = BASE_URL;
  if (input.action === 'generate_song' || input.action === 'generate_from_audio') {
    if (input.action === 'generate_song' && !input.prompt && !input.lyrics) {
      throw new Error('prompt or lyrics is required for generate_song action.');
    }
    if (input.action === 'generate_from_audio' && !input.audioPath) {
      throw new Error('audioPath is required for generate_from_audio action.');
    }
    targetUrl = `${BASE_URL}/create`;
  } else if (
    input.action === 'extend_song' ||
    input.action === 'remix_song' ||
    input.action === 'edit_song'
  ) {
    const songUrl = buildSongUrl(input);
    if (!songUrl) {
      throw new Error('songUrl or songId is required for extend/remix/edit actions.');
    }
    targetUrl = songUrl;
  } else if (input.action === 'list_songs') {
    targetUrl = `${BASE_URL}/library`;
  } else if (input.action === 'play_song') {
    const songUrl = buildSongUrl(input);
    if (!songUrl) {
      throw new Error('songUrl or songId is required for play_song action.');
    }
    targetUrl = songUrl;
  } else if (input.action === 'download_audio') {
    const songUrl = buildSongUrl(input);
    if (!songUrl) {
      throw new Error('songUrl or songId is required for download_audio action.');
    }
    targetUrl = songUrl;
  }

  const nav = await navigateTo(targetUrl, input, 'Open Suno', false);

  if (input.waitMs) {
    await sleep(input.waitMs);
  }

  let data: SunoToolOutput['data'] | undefined;
  let resultSongUrl: string | undefined;
  let resultSongId: string | undefined;
  let downloadedFilePath: string | undefined;

  if (input.action === 'generate_song') {
    data = await fillAndSubmitSongForm(nav.windowId, input);
  } else if (input.action === 'generate_from_audio') {
    const originalAudioPath = input.audioPath || '';
    const prepared = maybeCompressAudioForUpload(originalAudioPath);
    const audioPath = prepared.path;

    const selected = await selectAudioInputFile(nav.windowId, audioPath);
    if (!selected.selected) {
      throw new Error(
        `Failed to select audio input file on Suno create page.\n` +
          `Tried generic selectors (input[type=file]).\n` +
          `Error: ${selected.lastError || 'unknown'}\n` +
          `Hint: If you're uploading a large file, compress to a short mp3 first; Suno may also reject .mov files.`
      );
    }

    await sleep(800);
    const formResult = await fillAndSubmitSongForm(nav.windowId, input);
    await sleep(1200);

    const waitMs = input.maxWaitMs ?? 180000;
    const song = await waitForSongResult(nav.windowId, waitMs);
    resultSongUrl = song.songUrl || undefined;
    resultSongId = song.songId || parseSongIdFromUrl(resultSongUrl);

    data = {
      selectedInput: JSON.stringify(selected),
      submitResult: JSON.stringify(formResult),
      uploadPrep: prepared.note
        ? prepared.note
        : prepared.changed
          ? 'audio_compressed'
          : 'audio_original',
      uploadAudioPath: audioPath,
      waitedMs: String(waitMs),
      resultUrl: resultSongUrl || '',
    } as any;
  } else if (
    input.action === 'extend_song' ||
    input.action === 'remix_song' ||
    input.action === 'edit_song'
  ) {
    if (!input.prompt && !input.lyrics) {
      throw new Error('prompt or lyrics is required for extend/remix/edit actions.');
    }
    const clickResult = await clickSongAction(nav.windowId, input.action);
    await sleep(800);
    const submitResult = await fillAndSubmitSongForm(nav.windowId, input);
    await sleep(1200);
    const pageInfo = await getPageInfo(nav.windowId, 'Read Suno result page');
    resultSongUrl = pageInfo.url;
    resultSongId = parseSongIdFromUrl(resultSongUrl);

    // Keep data as a simple key/value object (tool schema is loose, but action-tool-types are stricter).
    data = {
      clickResult: JSON.stringify(clickResult),
      submitResult: JSON.stringify(submitResult),
      resultUrl: resultSongUrl || '',
    };
  } else if (input.action === 'list_songs') {
    data = await listSongs(nav.windowId);
  } else if (input.action === 'play_song') {
    data = await playSong(nav.windowId);
  } else if (input.action === 'download_audio') {
    const downloaded = await downloadAudio(nav.windowId, input.downloadFileName);
    data = {
      ...(downloaded.audioSrc ? { audioSrc: downloaded.audioSrc } : {}),
      ...(downloaded.message ? { message: downloaded.message } : {}),
    } as any;
    downloadedFilePath = downloaded.downloadedFilePath;
  }

  const view = input.returnView ? await captureView(nav.appId, 'Capture Suno view') : undefined;

  const output: SunoToolOutput = {
    success: true,
    action: input.action,
    prompt: input.prompt,
    songUrl: input.songUrl,
    songId: input.songId,
    resultSongUrl,
    resultSongId,
    url: nav.url,
    title: nav.title,
    windowId: nav.windowId,
    appId: nav.appId,
    capturePath: nav.capturePath,
    screenshotPath: nav.screenshotPath,
    ...(input.action === 'download_audio' && downloadedFilePath ? { downloadedFilePath } : {}),
    view,
    data,
  };

  console.log(JSON.stringify(output, null, 2));
  process.exit(0);
};

run().catch(error => {
  console.error('[custom_suno] Failed:', error);
  const errorMessage = error instanceof Error ? error.message : String(error);
  const errorStack = error instanceof Error ? error.stack : undefined;
  const rawInput = (() => {
    try {
      return resolveToolInput();
    } catch {
      return {};
    }
  })();
  const actionGuess = parseString((rawInput as any).action) || 'generate_song';
  const output: SunoToolOutput = {
    success: false,
    action: actionGuess as any,
    error: errorMessage,
    errorDetails: {
      message: errorMessage,
      stack: errorStack,
      hint: errorMessage.includes('IPC config not found')
        ? 'The desktop app may not be running. Ensure Aglit AI is running before using this tool.'
        : errorMessage.includes('windowId missing')
          ? 'Browser navigation failed. The browser may not have opened correctly.'
          : errorMessage.includes('prompt or lyrics')
            ? 'You must provide either a prompt or lyrics to generate a song.'
            : 'An unexpected error occurred. Check the error message for details.',
    },
  };
  console.log(JSON.stringify(output, null, 2));
  process.exit(1);
});
