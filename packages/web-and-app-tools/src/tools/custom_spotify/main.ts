#!/usr/bin/env -S npx ts-node
import type { SpotifyToolInput, SpotifyToolOutput } from './shared/action-tool-types';
import { resolveToolInput } from './shared/args';
import { runTool, sleep, unwrapToolResult } from './shared/runtime';

type SpotifyAction = SpotifyToolInput['action'];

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

const BASE_URL = 'https://open.spotify.com';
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

type NormalizedInput = SpotifyToolInput & {
  action: SpotifyAction;
  waitMs: number;
  returnView: boolean;
};

const normalizeInput = (raw: Record<string, unknown>): NormalizedInput => {
  const action = (parseString(raw.action) || 'open') as SpotifyAction;
  const allowed: SpotifyAction[] = ['open', 'search', 'play'];
  if (!allowed.includes(action)) {
    throw new Error(`Unsupported action "${action}".`);
  }

  const waitMs = parseNumber(raw.waitMs);

  return {
    action,
    query: parseString(raw.query),
    windowId: parseString(raw.windowId),
    browserType: parseString(raw.browserType) as SpotifyToolInput['browserType'],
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

const buildSearchUrl = (query: string): string => {
  return `${BASE_URL}/search/${encodeURIComponent(query)}`;
};

/**
 * Click the first play button found on the page via JavaScript.
 * Works cross-platform (Windows and Mac) via the web player.
 */
const clickFirstPlayButton = async (windowId: string): Promise<{ clicked: boolean; method?: string; label?: string }> => {
  const script = `(() => {
    // Strategy 1: Spotify's play button data-testid
    const playButtons = Array.from(document.querySelectorAll('[data-testid="play-button"], [data-testid="play-pause-button"]'));
    for (const btn of playButtons) {
      if (btn instanceof HTMLElement) {
        btn.click();
        return { clicked: true, method: 'data-testid', label: btn.getAttribute('aria-label') || '' };
      }
    }

    // Strategy 2: aria-label containing "Play"
    const ariaPlayButtons = Array.from(document.querySelectorAll('button[aria-label^="Play"], [role="button"][aria-label^="Play"]'));
    for (const btn of ariaPlayButtons) {
      if (btn instanceof HTMLElement) {
        btn.click();
        return { clicked: true, method: 'aria-label', label: btn.getAttribute('aria-label') || '' };
      }
    }

    // Strategy 3: SVG play icon inside button
    const svgPlayIcons = Array.from(document.querySelectorAll('svg[aria-label*="play" i], svg[data-testid="play-icon"]'));
    for (const svg of svgPlayIcons) {
      const button = svg.closest('button, [role="button"]');
      if (button instanceof HTMLElement) {
        button.click();
        return { clicked: true, method: 'svg-icon', label: button.getAttribute('aria-label') || '' };
      }
    }

    // Strategy 4: Look for any element with play in class name that's clickable
    const playClasses = Array.from(document.querySelectorAll('[class*="play" i]:not(svg):not(path)'));
    for (const el of playClasses) {
      if (el instanceof HTMLElement && (el.tagName === 'BUTTON' || el.getAttribute('role') === 'button')) {
        el.click();
        return { clicked: true, method: 'class-name', label: el.getAttribute('aria-label') || '' };
      }
    }

    return { clicked: false };
  })()`;

  return runBrowserScript(windowId, script, 'Click Spotify play button');
};

/**
 * Start playback via the web player's global play control.
 */
const startGlobalPlayback = async (windowId: string): Promise<{ success: boolean; method?: string }> => {
  const script = `(() => {
    // Try the global player bar play button at the bottom
    const playerBar = document.querySelector('[data-testid="now-playing-bar"], .now-playing-bar, [class*="player-controls"]');
    if (playerBar) {
      const playBtn = playerBar.querySelector('[data-testid="control-button-playpause"], button[aria-label*="Play" i]');
      if (playBtn instanceof HTMLElement) {
        playBtn.click();
        return { success: true, method: 'player-bar' };
      }
    }

    // Try keyboard shortcut simulation (space bar plays/pauses)
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', code: 'Space', bubbles: true }));
    return { success: true, method: 'keyboard-space' };
  })()`;

  return runBrowserScript(windowId, script, 'Start Spotify playback');
};

/**
 * Search for content and optionally auto-play the first result.
 */
const searchAndPlay = async (
  windowId: string,
  query: string,
  autoPlay: boolean
): Promise<{ searched: boolean; played?: boolean; results?: unknown[] }> => {
  // First, ensure search results are loaded
  await sleep(500);

  if (!autoPlay) {
    return { searched: true };
  }

  // Click the first playable item
  const playResult = await clickFirstPlayButton(windowId);
  return {
    searched: true,
    played: playResult.clicked,
    ...playResult,
  };
};

/**
 * Get current playback status from the web player.
 */
const getPlaybackStatus = async (windowId: string): Promise<Record<string, unknown>> => {
  const script = `(() => {
    const nowPlaying = document.querySelector('[data-testid="now-playing-widget"]');
    const trackName = document.querySelector('[data-testid="context-item-link"]')?.textContent ||
                      document.querySelector('[data-testid="nowplaying-track-link"]')?.textContent ||
                      document.querySelector('.track-info__name')?.textContent || '';
    const artistName = document.querySelector('[data-testid="context-item-info-artist"]')?.textContent ||
                       document.querySelector('.track-info__artists')?.textContent || '';

    const playPauseBtn = document.querySelector('[data-testid="control-button-playpause"]');
    const isPlaying = playPauseBtn?.getAttribute('aria-label')?.toLowerCase().includes('pause') || false;

    return {
      trackName: trackName.trim(),
      artistName: artistName.trim(),
      isPlaying,
      hasActiveSession: !!nowPlaying,
    };
  })()`;

  return runBrowserScript(windowId, script, 'Get Spotify playback status');
};

const run = async () => {
  const rawInput = resolveToolInput();
  const input = normalizeInput(rawInput);

  let targetUrl = BASE_URL;
  if (input.action === 'search' || (input.action === 'play' && input.query)) {
    if (input.action === 'search' && !input.query) {
      throw new Error('query is required for search action.');
    }
    if (input.query) {
      targetUrl = buildSearchUrl(input.query);
    }
  }

  // Navigate to Spotify Web Player
  const nav = await navigateTo(targetUrl, input, 'Open Spotify Web Player');

  if (input.waitMs) {
    await sleep(input.waitMs);
  }

  // Note: data field supports mixed types per OpenAPI spec (additionalProperties: true)
  let data: Record<string, unknown> | undefined;

  if (input.action === 'play') {
    if (input.query) {
      // Search and play
      const searchPlayResult = await searchAndPlay(nav.windowId, input.query, true);
      data = {
        ...searchPlayResult,
        method: 'web-player',
      };
    } else {
      // Just play whatever is loaded (or resume)
      const playResult = await startGlobalPlayback(nav.windowId);
      if (!playResult.success) {
        // Try clicking any visible play button
        const clickResult = await clickFirstPlayButton(nav.windowId);
        data = {
          played: clickResult.clicked,
          method: 'web-player',
          ...clickResult,
        };
      } else {
        data = {
          played: true,
          method: 'web-player',
          ...playResult,
        };
      }
    }

    // Get playback status after attempting to play
    await sleep(500);
    const status = await getPlaybackStatus(nav.windowId);
    data = { ...data, status };
  } else if (input.action === 'search') {
    // Search without auto-play
    const searchResult = await searchAndPlay(nav.windowId, input.query!, false);
    data = {
      ...searchResult,
      method: 'web-player',
    };
  }

  const view = input.returnView
    ? await captureView(nav.appId, 'Capture Spotify view')
    : undefined;

  // Use type assertion since OpenAPI spec allows additionalProperties but generated types use Record<string, string>
  const output = {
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
  } as SpotifyToolOutput;

  console.log(JSON.stringify(output, null, 2));
};

run().catch(error => {
  console.error('[custom_spotify] Failed:', error);
  const output: SpotifyToolOutput = {
    success: false,
    action: 'open',
    error: error instanceof Error ? error.message : String(error),
  };
  console.log(JSON.stringify(output, null, 2));
  process.exitCode = 1;
});
