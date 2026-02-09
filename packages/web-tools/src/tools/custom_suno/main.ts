#!/usr/bin/env -S npx ts-node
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
const NAVIGATION_TOOL_TIMEOUT_MS = 10000;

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
};

const normalizeInput = (raw: Record<string, unknown>): NormalizedInput => {
  const action = (parseString(raw.action) || 'generate_song') as SunoAction;
  const allowed: SunoAction[] = [
    'open',
    'generate_song',
    'extend_song',
    'remix_song',
    'edit_song',
    'list_songs',
    'play_song',
  ];
  if (!allowed.includes(action)) {
    throw new Error(`Unsupported action "${action}".`);
  }

  const waitMs = parseNumber(raw.waitMs);

  return {
    action,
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
      timeoutMs: NAVIGATION_TOOL_TIMEOUT_MS,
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
    args: { action: 'execute_javascript', windowId, code },
    reason,
    timeoutMs: NAVIGATION_TOOL_TIMEOUT_MS,
  });
  const result = unwrapToolResult(response);
  return result?.result ?? result;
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

const run = async () => {
  const rawInput = resolveToolInput();
  const input = normalizeInput(rawInput);

  let targetUrl = BASE_URL;
  if (input.action === 'generate_song') {
    if (!input.prompt && !input.lyrics) {
      throw new Error('prompt or lyrics is required for generate_song action.');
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
  }

  const nav = await navigateTo(targetUrl, input, 'Open Suno', false);

  if (input.waitMs) {
    await sleep(input.waitMs);
  }

  let data: SunoToolOutput['data'] | undefined;
  let resultSongUrl: string | undefined;
  let resultSongId: string | undefined;

  if (input.action === 'generate_song') {
    data = await fillAndSubmitSongForm(nav.windowId, input);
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
    view,
    data,
  };

  console.log(JSON.stringify(output, null, 2));
};

run().catch(error => {
  console.error('[custom_suno] Failed:', error);
  const errorMessage = error instanceof Error ? error.message : String(error);
  const errorStack = error instanceof Error ? error.stack : undefined;
  const output: SunoToolOutput = {
    success: false,
    action: 'generate_song',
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
});
