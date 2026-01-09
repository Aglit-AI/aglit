#!/usr/bin/env -S npx ts-node
import { execSync } from 'child_process';
import type { SpotifyToolInput, SpotifyToolOutput } from './shared/action-tool-types';
import { resolveToolInput } from './shared/args';
import { runTool, sleep, unwrapToolResult } from './shared/runtime';

type SpotifyAction = SpotifyToolInput['action'];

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
    waitMs: waitMs && waitMs >= 0 ? Math.min(waitMs, 10000) : 1000,
    returnView: parseBoolean(raw.returnView) ?? false,
  };
};

/**
 * Run AppleScript and return result
 */
const runAppleScript = (script: string): string => {
  try {
    const result = execSync(`osascript -e '${script.replace(/'/g, "'\"'\"'")}'`, {
      encoding: 'utf-8',
      timeout: 10000,
    });
    return result.trim();
  } catch (error: any) {
    throw new Error(`AppleScript failed: ${error.message}`);
  }
};

/**
 * Check if Spotify app is installed
 */
const isSpotifyInstalled = (): boolean => {
  try {
    const result = execSync('mdfind "kMDItemCFBundleIdentifier == com.spotify.client"', {
      encoding: 'utf-8',
      timeout: 5000,
    });
    return result.trim().length > 0;
  } catch {
    return false;
  }
};

/**
 * Check if Spotify is running
 */
const isSpotifyRunning = (): boolean => {
  try {
    const result = runAppleScript('tell application "System Events" to (name of processes) contains "Spotify"');
    return result === 'true';
  } catch {
    return false;
  }
};

/**
 * Open Spotify app
 */
const openSpotify = (): void => {
  runAppleScript('tell application "Spotify" to activate');
};

/**
 * Play/resume playback
 */
const playSpotify = (): void => {
  runAppleScript('tell application "Spotify" to play');
};

/**
 * Pause playback
 */
const pauseSpotify = (): void => {
  runAppleScript('tell application "Spotify" to pause');
};

/**
 * Get current track info
 */
const getCurrentTrack = (): { name: string; artist: string; album: string; isPlaying: boolean } => {
  try {
    const name = runAppleScript('tell application "Spotify" to name of current track');
    const artist = runAppleScript('tell application "Spotify" to artist of current track');
    const album = runAppleScript('tell application "Spotify" to album of current track');
    const state = runAppleScript('tell application "Spotify" to player state as string');
    return {
      name,
      artist,
      album,
      isPlaying: state === 'playing',
    };
  } catch {
    return { name: '', artist: '', album: '', isPlaying: false };
  }
};

/**
 * Search and play using Spotify URI scheme
 * This opens Spotify's search and plays the first result
 */
const searchAndPlay = async (query: string): Promise<{ searched: boolean; played: boolean; method: string }> => {
  const spotifyUri = `spotify:search:${encodeURIComponent(query)}`;

  try {
    // Prefer AppleScript "play track" to play the first search result directly.
    const playScript = `
      tell application "Spotify"
        play track "${spotifyUri}"
      end tell
    `;
    runAppleScript(playScript);
    await sleep(1200);

    const state = runAppleScript('tell application "Spotify" to player state as string');
    if (state === 'playing') {
      return { searched: true, played: true, method: 'applescript-play' };
    }
  } catch (error: any) {
    console.error('AppleScript play track failed:', error.message);
  }

  try {
    // Fallback to UI-driven search + first-result play.
    execSync(`open "${spotifyUri}"`, { timeout: 5000 });
    await sleep(2000);

    const playScript = `
      tell application "Spotify" to activate
      delay 0.3
      tell application "System Events"
        tell process "Spotify"
          key code 53
          delay 0.3
          key code 125
          delay 0.2
          key code 36
        end tell
      end tell
    `;
    runAppleScript(playScript);

    await sleep(1000);
    const state = runAppleScript('tell application "Spotify" to player state as string');
    return { searched: true, played: state === 'playing', method: 'ui-fallback' };
  } catch (error: any) {
    console.error('Search and play failed:', error.message);
    return { searched: true, played: false, method: 'ui-fallback' };
  }
};

/**
 * Just search without auto-playing
 */
const searchOnly = (query: string): void => {
  const spotifyUri = `spotify:search:${encodeURIComponent(query)}`;
  execSync(`open "${spotifyUri}"`, { timeout: 5000 });
};

const captureView = async (reason: string): Promise<{ indexPath?: string; indexUri?: string; windowId?: string }> => {
  try {
    const response = await runTool({
      toolName: 'p1_desktop',
      args: { action: 'view', appId: 'com.spotify.client' },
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
  } catch {
    return {};
  }
};

const run = async () => {
  const rawInput = resolveToolInput();
  const input = normalizeInput(rawInput);

  // Check if Spotify is installed
  if (!isSpotifyInstalled()) {
    throw new Error('Spotify app is not installed. Please install Spotify from https://spotify.com/download');
  }

  let data: Record<string, unknown> = {};
  const wasRunning = isSpotifyRunning();

  // Always ensure Spotify is open
  openSpotify();

  if (!wasRunning) {
    // Give Spotify time to fully launch
    await sleep(2000);
  } else {
    await sleep(500);
  }

  if (input.action === 'play') {
    if (input.query) {
      // Search and play the query
      const result = await searchAndPlay(input.query);
      data = {
        ...result,
        method: 'native-app',
        playMethod: result.method,
        query: input.query,
      };
    } else {
      // Just play/resume current track
      playSpotify();
      data = {
        played: true,
        method: 'native-app',
        resumed: true,
      };
    }

    // Get current track info
    await sleep(500);
    const track = getCurrentTrack();
    data.currentTrack = track;

  } else if (input.action === 'search') {
    if (!input.query) {
      throw new Error('query is required for search action.');
    }
    searchOnly(input.query);
    data = {
      searched: true,
      method: 'native-app',
      query: input.query,
    };

  } else if (input.action === 'open') {
    data = {
      opened: true,
      method: 'native-app',
      wasAlreadyRunning: wasRunning,
    };
  }

  if (input.waitMs) {
    await sleep(input.waitMs);
  }

  const view = input.returnView
    ? await captureView('Capture Spotify view')
    : undefined;

  const playFailed =
    input.action === 'play' && Boolean(input.query) && (data as any)?.played === false;
  const output: SpotifyToolOutput = {
    success: !playFailed,
    action: input.action,
    query: input.query,
    appId: 'com.spotify.client',
    view,
    data: data as Record<string, string>,
    ...(playFailed ? { error: 'Spotify play failed to start playback.' } : {}),
  };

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
