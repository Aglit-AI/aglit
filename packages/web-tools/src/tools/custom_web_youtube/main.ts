#!/usr/bin/env -S npx tsx
import type { YoutubeToolInput, YoutubeToolOutput } from './shared/action-tool-types.js';
import { resolveToolInput } from './shared/args.js';
import { runTool, sleep, unwrapToolResult, finalizeWebToolOutput } from './shared/runtime.js';
import { execFile } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { promisify } from 'util';
import { resolveTargetUrl } from './actions/resolve-target-url';
import { runOpenAction } from './actions/open';
import { runSearchAction } from './actions/search';
import { runPlayAction } from './actions/play';
import { runGetTranscriptionAction } from './actions/get-transcription';
import { runGoogleLoginAssistAction } from './actions/google-login-assist';

type YoutubeAction = YoutubeToolInput['action'] | 'google_login_assist' | 'list_watch_history';

type CaptionEntry = {
  timestamp: string;
  text: string;
};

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

const BASE_URL = 'https://www.youtube.com';
const DEFAULT_WAIT_MS = 1200;
const BROWSER_SCRIPT_TIMEOUT_MS = 60000;
const CAPTION_FETCH_TIMEOUT_MS = 15000;
const TRANSCRIPT_TIMEOUT_MS = 20000;
const MAX_TRANSCRIPTION_ENTRIES = 20;
const execFileAsync = promisify(execFile);
const TMP_DIR = os.tmpdir();
const tmpPath = (fileName: string) => path.join(TMP_DIR, fileName);
const findRepoRoot = () => {
  let current = process.cwd();
  while (true) {
    if (
      fs.existsSync(path.join(current, 'pnpm-workspace.yaml')) ||
      fs.existsSync(path.join(current, '.git'))
    ) {
      return current;
    }
    const parent = path.dirname(current);
    if (parent === current) {
      return process.cwd();
    }
    current = parent;
  }
};

type CaptionTrack = {
  baseUrl: string;
  languageCode?: string;
  kind?: string;
  name?: { simpleText?: string };
};

type CaptionMetadataResult = {
  captionTracks?: CaptionTrack[];
  apiKey?: string;
  videoId?: string;
  _debug?: Record<string, unknown>;
};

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

const sanitizeJsonString = (text: string): string => {
  return text.replace(/[\x00-\x1F\x7F\u2028\u2029]/g, ' ');
};

const sanitizeTranscriptText = (text: string): string => {
  return sanitizeJsonString(text).replace(/\s+/g, ' ').trim();
};

const safeStringify = (value: unknown) =>
  JSON.stringify(
    value,
    (_key, val) => (typeof val === 'string' ? sanitizeJsonString(val) : val),
    2
  );

type NormalizedInput = Omit<YoutubeToolInput, 'action'> & {
  action: YoutubeAction;
  waitMs: number;
  returnView: boolean;
  videoUrl?: string;
  videoId?: string;
  continueUrl?: string;
  limit: number;
  page: number;
};

const normalizeInput = (raw: Record<string, unknown>): NormalizedInput => {
  const action = (parseString(raw.action) || 'open') as YoutubeAction;
  const allowed: YoutubeAction[] = [
    'open',
    'search',
    'play',
    'get_transcription',
    'google_login_assist',
    'list_watch_history',
  ];
  if (!allowed.includes(action)) {
    throw new Error(`Unsupported action "${action}".`);
  }

  const waitMs = parseNumber(raw.waitMs);
  const limit = parseNumber((raw as any).limit);
  const page = parseNumber((raw as any).page);

  return {
    action,
    query: parseString(raw.query),
    videoUrl: parseString(raw.videoUrl),
    videoId: parseString(raw.videoId),
    continueUrl: parseString((raw as any).continueUrl),
    windowId: parseString(raw.windowId),
    browserType: parseString(raw.browserType) as YoutubeToolInput['browserType'],
    displayNumber: parseNumber(raw.displayNumber),
    waitMs: waitMs && waitMs >= 0 ? Math.min(waitMs, 10000) : DEFAULT_WAIT_MS,
    returnView: parseBoolean(raw.returnView) ?? false,
    limit: limit && limit > 0 ? Math.min(Math.floor(limit), 50) : 20,
    page: page && page > 0 ? Math.floor(page) : 1,
  };
};

const navigateTo = async (
  url: string,
  input: NormalizedInput,
  reason: string
): Promise<NavigationResult> => {
  try {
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
  } catch (error) {
    throw new Error(`Navigation failed: ${error instanceof Error ? error.message : String(error)}`);
  }
};

const runBrowserScript = async (windowId: string, code: string, reason: string) => {
  try {
    console.error(`[runBrowserScript] Executing: ${reason}`);
    const response = await runTool({
      toolName: 'p1_browser',
      args: {
        action: 'execute_javascript',
        windowId,
        code,
        timeout: BROWSER_SCRIPT_TIMEOUT_MS,
      },
      reason,
    });
    console.error(`[runBrowserScript] Response received`);

    // Log the raw response for debugging
    fs.writeFileSync(
      tmpPath('youtube-raw-response.log'),
      JSON.stringify(response, null, 2).substring(0, 5000)
    );

    const result = unwrapToolResult(response);
    console.error(`[runBrowserScript] Unwrapped result:`, JSON.stringify(result).substring(0, 500));

    // Log the unwrapped result
    fs.writeFileSync(
      tmpPath('youtube-unwrapped-result.log'),
      JSON.stringify(result, null, 2).substring(0, 5000)
    );

    // execute_javascript puts the JS return value in returnValue (from _meta) or structuredResponse.result
    const returnVal =
      result?.returnValue ?? result?.structuredResponse?.result ?? result?.result ?? result;
    console.error(`[runBrowserScript] Return value type:`, typeof returnVal);

    return returnVal;
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    console.error(`[runBrowserScript] Error: ${msg}`);
    throw new Error(`Browser script execution failed: ${msg}`);
  }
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
      reason: 'List browser tabs for YouTube login assist',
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
  const result = await runBrowserScript(windowId, script, 'YouTube login assist: click sign in');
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
    'YouTube login assist: click continue with Google'
  );
  if (result && typeof result === 'object') {
    return {
      clicked: (result as any).clicked === true,
      label: parseString((result as any).label) || null,
    };
  }
  return { clicked: false };
};

const checkYoutubeLoginState = async (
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
  if (body.includes('sign in') && body.includes('youtube')) return { loggedOut: true, reason: 'signin_prompt' };
  return { loggedOut: false };
})()`;
  const result = await runBrowserScript(
    windowId,
    script,
    'YouTube login assist: check login state'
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
      reason: 'YouTube login assist: open Google Account Chooser',
      timeoutMs: 60000,
    }).catch(() => null);
    await sleep(700);
  }

  const pageInfo = await getPageInfo(windowId, 'YouTube login assist page info');
  const loginState = await checkYoutubeLoginState(windowId).catch(() => ({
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

const buildSearchUrl = (query: string): string => {
  const url = new URL(`${BASE_URL}/results`);
  url.searchParams.set('search_query', query);
  return url.toString();
};

const buildVideoUrl = (videoId: string): string => {
  return `${BASE_URL}/watch?v=${videoId}`;
};

const extractVideoId = (urlOrId: string): string => {
  // If it's already a video ID (no slashes or special chars), return as-is
  if (!urlOrId.includes('/') && !urlOrId.includes('?')) {
    return urlOrId;
  }

  // Try to extract from full URL
  try {
    const url = new URL(urlOrId);
    const videoId = url.searchParams.get('v');
    if (videoId) return videoId;

    // Try youtu.be short URLs
    if (url.hostname.includes('youtu.be')) {
      return url.pathname.substring(1);
    }
  } catch {
    // Not a valid URL, return as-is
  }

  return urlOrId;
};

const clickFirstVideo = async (windowId: string) => {
  const script = `(() => {
  const candidates = Array.from(document.querySelectorAll('ytd-video-renderer a#video-title, a#video-title'));
  const link = candidates.find(el => el instanceof HTMLAnchorElement) || null;
  if (!link) {
    return { clicked: false };
  }
  const title = (link.textContent || '').trim();
  link.click();
  return { clicked: true, title };
})()`;

  return runBrowserScript(windowId, script, 'Play first YouTube result');
};

const listWatchHistory = async (
  windowId: string,
  page: number,
  limit: number
): Promise<YoutubeToolOutput['data']> => {
  const safePage = Math.max(1, page);
  const safeLimit = Math.max(1, Math.min(limit, 50));
  const offset = (safePage - 1) * safeLimit;
  const needed = offset + safeLimit;
  const script = `(() => {
  const maxItems = ${needed};
  const pageOffset = ${offset};
  const pageSize = ${safeLimit};
  const items = [];
  const seen = new Set();
  const isDuration = (value) => /^\\d{1,2}:\\d{2}(?::\\d{2})?$/.test((value || '').trim());
  const normalizeText = (value) => String(value || '').replace(/\\s+/g, ' ').trim();
  const getTitle = (anchor) => {
    if (!anchor) return '';
    const attrTitle = normalizeText(anchor.getAttribute('title') || '');
    const ariaLabel = normalizeText(anchor.getAttribute('aria-label') || '');
    const text = normalizeText(anchor.textContent || '');
    const candidates = [attrTitle, ariaLabel, text].filter(Boolean);
    for (const c of candidates) {
      if (!isDuration(c)) return c;
    }
    return '';
  };

  const collect = () => {
    const anchors = Array.from(
      document.querySelectorAll(
        'ytd-video-renderer a#video-title, ytd-rich-item-renderer a#video-title, a#video-title, a[href*="/watch?v="]'
      )
    );
    for (const anchor of anchors) {
      const href = anchor.getAttribute('href') || '';
      if (!href.includes('/watch')) continue;
      const absUrl = href.startsWith('http') ? href : ('https://www.youtube.com' + href);
      if (seen.has(absUrl)) continue;
      const title = getTitle(anchor);
      if (!title) continue;
      seen.add(absUrl);
      items.push({ title, url: absUrl });
      if (items.length >= maxItems) break;
    }
  };

  let attempts = 0;
  while (items.length < maxItems && attempts < 12) {
    collect();
    if (items.length >= maxItems) break;
    window.scrollBy(0, Math.max(window.innerHeight * 1.5, 900));
    attempts += 1;
  }
  collect();
  return items.slice(pageOffset, pageOffset + pageSize);
})()`;

  const result = await runBrowserScript(windowId, script, 'List YouTube watch history');
  const records = Array.isArray(result)
    ? result
        .map(entry =>
          entry && typeof entry === 'object' ? (entry as Record<string, unknown>) : {}
        )
        .map(entry => ({
          title: parseString(entry.title),
          url: parseString(entry.url),
        }))
        .filter(entry => Boolean(entry.title) && Boolean(entry.url))
    : [];

  return {
    page: String(safePage),
    limit: String(safeLimit),
    count: String(records.length),
    watchHistory: safeStringify(records),
  };
};

const formatSeconds = (seconds: number): string => {
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = Math.floor(seconds % 60);
  return [h, m, s].map(v => String(v).padStart(2, '0')).join(':');
};

const decodeHtmlEntities = (text: string): string => {
  let decoded = text
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&nbsp;/g, ' ');
  decoded = decoded.replace(/&#([0-9]+);/g, (_match, code) =>
    String.fromCharCode(parseInt(code, 10))
  );
  decoded = decoded.replace(/&#x([0-9A-Fa-f]+);/g, (_match, code) =>
    String.fromCharCode(parseInt(code, 16))
  );
  return decoded;
};

const parseCaptionXml = (captionText: string): CaptionEntry[] => {
  const captions: CaptionEntry[] = [];
  const textRegex = new RegExp('<text[^>]*start="([^"]*)"[^>]*>([\\s\\S]*?)<\\/text>', 'gi');
  let match: RegExpExecArray | null;

  while ((match = textRegex.exec(captionText)) !== null) {
    const startSeconds = parseFloat(match[1]);
    if (!Number.isFinite(startSeconds)) continue;

    let text = match[2]?.trim();
    if (text) {
      text = decodeHtmlEntities(text).replace(/\\n/g, ' ').trim();
      if (text) {
        captions.push({ timestamp: formatSeconds(startSeconds), text });
      }
    }
  }
  return captions;
};

const parseCaptionJson = (captionText: string): CaptionEntry[] => {
  const parsed = JSON.parse(captionText);
  const events = Array.isArray(parsed?.events) ? parsed.events : [];
  const captions: CaptionEntry[] = [];

  for (const event of events) {
    const startMs = event?.tStartMs;
    if (typeof startMs !== 'number') {
      continue;
    }
    const segments = Array.isArray(event?.segs) ? event.segs : [];
    const text = segments
      .map((seg: { utf8?: string }) => seg?.utf8 ?? '')
      .join('')
      .trim();

    if (!text) {
      continue;
    }

    captions.push({
      timestamp: formatSeconds(startMs / 1000),
      text: decodeHtmlEntities(text),
    });
  }

  return captions;
};

const fetchWithTimeout = async (url: string, timeoutMs: number) => {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, { signal: controller.signal });
    return response;
  } finally {
    clearTimeout(timeoutId);
  }
};

const extractCaptionMetadata = async (windowId: string): Promise<CaptionMetadataResult> => {
  const script = `
(() => {
  const debug = { method: 'unknown' };
  let captionTracks = null;

  try {
    if (typeof ytInitialPlayerResponse !== 'undefined' && ytInitialPlayerResponse?.captions) {
      captionTracks = ytInitialPlayerResponse?.captions?.playerCaptionsTracklistRenderer?.captionTracks;
      debug.method = 'ytInitialPlayerResponse';
    }
  } catch (error) {
    debug.ytInitialPlayerResponseError = error?.message || String(error);
  }

  if (!captionTracks?.length) {
    debug.method = 'html-extraction';
    try {
      const pageHtml = document.documentElement.innerHTML;
      const playerResponseMatch = pageHtml.match(/ytInitialPlayerResponse\\s*=\\s*(\\{[\\s\\S]*?\\});/);
      if (playerResponseMatch?.[1]) {
        const parsed = JSON.parse(playerResponseMatch[1]);
        captionTracks = parsed?.captions?.playerCaptionsTracklistRenderer?.captionTracks;
        debug.parsedFromHtml = true;
      }
    } catch (error) {
      debug.htmlParseError = error?.message || String(error);
    }
  }

  let apiKey = null;
  try {
    if (window.ytcfg && typeof window.ytcfg.get === 'function') {
      apiKey = window.ytcfg.get('INNERTUBE_API_KEY');
    }
  } catch (error) {
    debug.apiKeyError = error?.message || String(error);
  }

  if (!apiKey) {
    try {
      const pageHtml = document.documentElement.innerHTML;
      const apiKeyMatch = pageHtml.match(/"INNERTUBE_API_KEY":"([a-zA-Z0-9_-]+)"/);
      apiKey = apiKeyMatch?.[1] || null;
    } catch (error) {
      debug.apiKeyParseError = error?.message || String(error);
    }
  }

  let videoId = null;
  try {
    videoId = ytInitialPlayerResponse?.videoDetails?.videoId || null;
  } catch {
    videoId = null;
  }
  if (!videoId) {
    const urlMatch = window.location.href.match(/[?&]v=([a-zA-Z0-9_-]{11})/);
    videoId = urlMatch?.[1] || null;
  }

  return {
    captionTracks,
    apiKey,
    videoId,
    _debug: debug
  };
})();
  `;

  const result = await runBrowserScript(windowId, script, 'Extract YouTube caption metadata');
  const scriptResult = (
    result && typeof result === 'object' ? result : null
  ) as CaptionMetadataResult | null;

  if (!scriptResult) {
    return { _debug: { error: 'No metadata returned from browser script.' } };
  }

  return scriptResult;
};

const fetchCaptionTracksFromApi = async (apiKey: string, videoId: string) => {
  const response = await fetchWithTimeout(
    `https://www.youtube.com/youtubei/v1/player?key=${apiKey}`,
    CAPTION_FETCH_TIMEOUT_MS
  );

  if (!response.ok) {
    throw new Error(`API failed: ${response.status}`);
  }

  const playerResponse: any = await response.json();
  return playerResponse?.captions?.playerCaptionsTracklistRenderer?.captionTracks ?? null;
};

const fetchTranscriptViaPython = async (videoId: string, language = 'en') => {
  const scriptPath = path.join(process.cwd(), 'get_transcript.py');
  const repoRoot = findRepoRoot();
  const defaultPythonPath = path.join(repoRoot, '.venv', 'bin', 'python3');
  const pythonPath =
    process.env.AGLIT_YOUTUBE_PYTHON ??
    (process.env.VIRTUAL_ENV
      ? path.join(process.env.VIRTUAL_ENV, 'bin', 'python3')
      : fs.existsSync(defaultPythonPath)
        ? defaultPythonPath
        : 'python3');
  try {
    const { stdout } = await execFileAsync(pythonPath, [scriptPath, videoId, language], {
      timeout: TRANSCRIPT_TIMEOUT_MS,
    });

    const parsed = JSON.parse(stdout.trim());
    if (!parsed?.success) {
      throw new Error(parsed?.error || 'YouTube transcript API failed.');
    }

    return parsed.captions as CaptionEntry[];
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (message.includes('No module named') && message.includes('youtube_transcript_api')) {
      throw new Error(
        'Missing youtube-transcript-api. Run: python3 -m pip install youtube-transcript-api'
      );
    }
    throw error;
  }
};

const fetchCaptionTextInBrowser = async (
  windowId: string,
  captionUrl: string
): Promise<{ ok: boolean; status: number; text: string; contentType: string | null } | null> => {
  const script = `
(async () => {
  const response = await fetch(${JSON.stringify(captionUrl)});
  return {
    ok: response.ok,
    status: response.status,
    text: await response.text(),
    contentType: response.headers.get('content-type')
  };
})()
  `;
  const result = await runBrowserScript(windowId, script, 'Fetch YouTube caption text');
  if (!result || typeof result !== 'object') {
    return null;
  }
  const record = result as {
    ok?: boolean;
    status?: number;
    text?: string;
    contentType?: string | null;
  };
  if (typeof record.text !== 'string') {
    return null;
  }
  return {
    ok: Boolean(record.ok),
    status: typeof record.status === 'number' ? record.status : 0,
    text: record.text,
    contentType: record.contentType ?? null,
  };
};

const extractTranscription = async (
  windowId: string
): Promise<CaptionEntry[] | { _debug: any }> => {
  const debugInfo: Record<string, unknown> = { stage: 'starting_extraction' };

  try {
    const metadata = await extractCaptionMetadata(windowId);
    debugInfo.metadata = {
      hasCaptionTracks: Array.isArray(metadata.captionTracks),
      captionTrackCount: metadata.captionTracks?.length || 0,
      hasApiKey: Boolean(metadata.apiKey),
      hasVideoId: Boolean(metadata.videoId),
      metadataDebug: metadata._debug,
    };

    let captionTracks = metadata.captionTracks ?? null;

    if (!captionTracks?.length && metadata.apiKey && metadata.videoId) {
      debugInfo.stage = 'fetching_innertube';
      try {
        captionTracks = await fetchCaptionTracksFromApi(metadata.apiKey, metadata.videoId);
        debugInfo.innertubeSuccess = true;
        debugInfo.innertubeTrackCount = captionTracks?.length || 0;
      } catch (error) {
        debugInfo.innertubeError = error instanceof Error ? error.message : String(error);
      }
    }

    if (!captionTracks?.length) {
      debugInfo.stage = 'no_caption_tracks';
      return { _debug: debugInfo };
    }

    debugInfo.captionTracksFound = captionTracks.length;
    debugInfo.captionTrackSummary = captionTracks.map((track: CaptionTrack) => ({
      languageCode: track.languageCode ?? null,
      kind: track.kind ?? null,
      name: track.name?.simpleText ?? null,
    }));
    fs.writeFileSync(tmpPath('youtube-caption-tracks.log'), JSON.stringify(captionTracks, null, 2));

    const selectedTrack =
      captionTracks.find((track: CaptionTrack) =>
        track.languageCode ? track.languageCode.startsWith('en') && track.kind !== 'asr' : false
      ) ??
      captionTracks.find((track: CaptionTrack) =>
        track.languageCode ? track.languageCode.startsWith('en') : false
      ) ??
      captionTracks[0];

    debugInfo.selectedLanguage = selectedTrack?.languageCode ?? 'unknown';
    const captionUrl = selectedTrack?.baseUrl;
    if (!captionUrl) {
      debugInfo.stage = 'missing_caption_url';
      return { _debug: debugInfo };
    }
    debugInfo.captionUrl = captionUrl;

    debugInfo.stage = 'fetching_captions';
    const captionResponse = await fetchWithTimeout(captionUrl, CAPTION_FETCH_TIMEOUT_MS);
    if (!captionResponse.ok) {
      debugInfo.stage = 'caption_fetch_failed';
      debugInfo.captionFetchStatus = captionResponse.status;
      return { _debug: debugInfo };
    }
    debugInfo.captionContentType = captionResponse.headers.get('content-type');

    let captionText = await captionResponse.text();
    fs.writeFileSync(tmpPath('youtube-caption-response.log'), captionText.substring(0, 5000));
    if (!captionText.trim() && !captionUrl.includes('fmt=')) {
      debugInfo.captionRetry = 'fmt_json3';
      const retryUrl = `${captionUrl}&fmt=json3`;
      const retryResponse = await fetchWithTimeout(retryUrl, CAPTION_FETCH_TIMEOUT_MS);
      debugInfo.captionRetryStatus = retryResponse.status;
      if (retryResponse.ok) {
        const retryText = await retryResponse.text();
        if (retryText.trim()) {
          captionText = retryText;
          fs.writeFileSync(tmpPath('youtube-caption-response.log'), retryText.substring(0, 5000));
        }
      }
    }

    let captions = parseCaptionXml(captionText);
    if (!captions.length) {
      const trimmed = captionText.trim();
      if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
        try {
          captions = parseCaptionJson(trimmed);
          debugInfo.captionFormat = 'json';
        } catch (error) {
          debugInfo.captionJsonError = error instanceof Error ? error.message : String(error);
        }
      }
    }
    if (!captions.length) {
      debugInfo.captionFallback = 'browser_fetch';
      try {
        const browserResult = await fetchCaptionTextInBrowser(windowId, captionUrl);
        if (browserResult?.text) {
          debugInfo.captionFallbackStatus = browserResult.status;
          debugInfo.captionFallbackContentType = browserResult.contentType;
          fs.writeFileSync(
            tmpPath('youtube-caption-response.log'),
            browserResult.text.substring(0, 5000)
          );
          captions = parseCaptionXml(browserResult.text);
          if (!captions.length) {
            const trimmed = browserResult.text.trim();
            if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
              try {
                captions = parseCaptionJson(trimmed);
                debugInfo.captionFormat = 'json';
              } catch (error) {
                debugInfo.captionJsonError = error instanceof Error ? error.message : String(error);
              }
            }
          }
        }
      } catch (error) {
        debugInfo.captionFallbackError = error instanceof Error ? error.message : String(error);
      }
    }
    debugInfo.stage = 'captions_parsed';
    debugInfo.captionsParsed = captions.length;

    if (captions.length > 0) {
      return captions;
    }

    return { _debug: debugInfo };
  } catch (error) {
    debugInfo.stage = 'extraction_failed';
    debugInfo.extractionError = error instanceof Error ? error.message : String(error);
    return { _debug: debugInfo };
  } finally {
    fs.writeFileSync(tmpPath('youtube-extraction-debug.log'), JSON.stringify(debugInfo, null, 2));
  }
};

const run = async () => {
  const rawInput = resolveToolInput();
  const input = normalizeInput(rawInput);

  const targetUrl = resolveTargetUrl(input, BASE_URL, buildSearchUrl, buildVideoUrl);

  const nav = await navigateTo(targetUrl, input, 'Open YouTube');

  if (input.waitMs) {
    await sleep(input.waitMs);
  }
  if (input.action === 'open') await runOpenAction();
  if (input.action === 'search') await runSearchAction();

  let data: YoutubeToolOutput['data'] | undefined;
  if (input.action === 'play') {
    data = await runPlayAction(nav.windowId, clickFirstVideo);
  } else if (input.action === 'get_transcription') {
    data = await runGetTranscriptionAction(async () => {
      let transcription: CaptionEntry[] = [];
      let transcriptionTotal = 0;
      let transcriptionPath: string | undefined;
      const debugInfo: any = {
        stage: 'starting_transcript_api',
      };

      if (input.query) {
        await clickFirstVideo(nav.windowId);
        await sleep(1200);
      }

      const currentUrl = input.videoUrl
        ? input.videoUrl
        : await runBrowserScript(
            nav.windowId,
            '(() => window.location.href)()',
            'Read YouTube URL'
          );
      const resolvedVideoId =
        input.videoId ?? (currentUrl ? extractVideoId(String(currentUrl)) : undefined);

      if (!resolvedVideoId) {
        throw new Error('Unable to resolve videoId for transcript fetch.');
      }

      // Prefer extracting captions directly (no external python dependency).
      const extracted = await extractTranscription(nav.windowId);
      if (Array.isArray(extracted)) {
        transcription = extracted;
        debugInfo.stage = 'caption_extraction_completed';
      } else {
        debugInfo.stage = 'caption_extraction_failed';
        debugInfo.captionExtractionDebug = extracted?._debug;
      }

      // Optional fallback to Python (explicitly configured only).
      if (!transcription.length) {
        const hasExplicitPython = Boolean(process.env.AGLIT_YOUTUBE_PYTHON);
        if (!hasExplicitPython) {
          throw new Error(
            'No captions/transcript available via in-browser extraction. ' +
              'If you want the python fallback, set AGLIT_YOUTUBE_PYTHON to a python3 with youtube-transcript-api installed.'
          );
        }

        debugInfo.stage = 'python_fallback_starting';
        transcription = await fetchTranscriptViaPython(resolvedVideoId);
        debugInfo.stage = 'python_fallback_completed';
      }

      transcription = transcription.map(entry => ({
        ...entry,
        text: sanitizeTranscriptText(entry.text),
      }));

      transcriptionTotal = transcription.length;
      if (transcriptionTotal > MAX_TRANSCRIPTION_ENTRIES) {
        transcriptionPath = tmpPath('youtube-transcription.json');
        fs.writeFileSync(transcriptionPath, safeStringify(transcription));
        transcription = transcription.slice(0, MAX_TRANSCRIPTION_ENTRIES);
      }

      debugInfo.transcriptionCount = transcription.length;
      debugInfo.transcriptionTotal = transcriptionTotal;

      // Use the page title from navigation as video title (it usually contains the video title)
      const pageTitle = nav.title || 'Unknown Title';

      // Extract just the video title from page title if it includes " - YouTube"
      let videoTitle = pageTitle;
      if (pageTitle && pageTitle.includes(' - YouTube')) {
        videoTitle = pageTitle.split(' - YouTube')[0];
      }

      return {
        title: videoTitle,
        ...(transcription.length > 0 ? { transcription: safeStringify(transcription) } : {}),
        ...(transcriptionTotal ? { transcriptionTotal: String(transcriptionTotal) } : {}),
        ...(transcriptionTotal > MAX_TRANSCRIPTION_ENTRIES
          ? { transcriptionTruncated: 'true' }
          : {}),
        ...(transcriptionPath ? { transcriptionPath } : {}),
        _debug: safeStringify(debugInfo),
      };
    });
  } else if (input.action === 'google_login_assist') {
    data = await runGoogleLoginAssistAction(
      nav.windowId,
      input.continueUrl || BASE_URL,
      runGoogleLoginAssist
    );
  } else if (input.action === 'list_watch_history') {
    data = await listWatchHistory(nav.windowId, input.page, input.limit);
  }

  const view = input.returnView ? await captureView(nav.appId, 'Capture YouTube view') : undefined;

  // Log debug info to file for debugging
  if (input.action === 'get_transcription' && data) {
    fs.writeFileSync(
      tmpPath('youtube-extraction.log'),
      JSON.stringify(
        {
          transcriptionLength: (data as any)?.transcription?.length || 0,
          debugInfo: (data as any)?._debug,
          fullData: data,
        },
        null,
        2
      )
    );
  }

  const output: YoutubeToolOutput = {
    success: true,
    action: input.action,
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

  const outputText = safeStringify(finalizeWebToolOutput(output));
  fs.writeFileSync(tmpPath('youtube-tool-output.json'), outputText);
  console.log(outputText);
  process.exit(0);
};

run().catch(error => {
  // Don't log to console.error as it can corrupt output
  const errorMessage = error instanceof Error ? error.message : String(error);
  const errorStack = error instanceof Error && error.stack ? error.stack : '';
  const output: YoutubeToolOutput = {
    success: false,
    action: 'open',
    error: errorMessage,
    data: {
      _debug: {
        error: errorMessage,
        errorStack: errorStack.substring(0, 500),
        errorType: error?.constructor?.name,
      },
    } as any,
  };
  const outputText = safeStringify(finalizeWebToolOutput(output));
  fs.writeFileSync(tmpPath('youtube-tool-output.json'), outputText);
  console.log(outputText);
  process.exit(1);
});

// Also catch unhandled promise rejections
process.on('unhandledRejection', reason => {
  const output: YoutubeToolOutput = {
    success: false,
    action: 'open',
    error: `Unhandled rejection: ${reason instanceof Error ? reason.message : String(reason)}`,
  };
  const outputText = safeStringify(finalizeWebToolOutput(output));
  fs.writeFileSync(tmpPath('youtube-tool-output.json'), outputText);
  console.log(outputText);
  process.exit(1);
});
