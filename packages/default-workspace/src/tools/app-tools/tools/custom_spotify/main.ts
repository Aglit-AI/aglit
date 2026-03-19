#!/usr/bin/env -S npx ts-node
import { execSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import type { SpotifyToolInput, SpotifyToolOutput } from './shared/action-tool-types';
import { resolveToolInput } from './shared/args';
import { runTool, sleep, unwrapToolResult } from './shared/runtime';
import { runOpenAction } from './actions/open';
import { runSearchAction } from './actions/search';
import { runPlayAction } from './actions/play';
import { runSearchPlaylistsAction } from './actions/search-playlists';
import { runPlayDiscoveryWeeklyAction } from './actions/play-discovery-weekly';
import { runListDiscoveryWeeklyTracksAction } from './actions/list-discovery-weekly-tracks';
import { runListLikedSongsAction } from './actions/list-liked-songs';
import { runListMostPlayedSongsAction } from './actions/list-most-played-songs';
import { readCollectionStateFromLevelDbSources } from './shared/local-leveldb-reader';

type SpotifyAction = SpotifyToolInput['action'] | 'list_liked_songs' | 'list_most_played_songs';
const isDarwin = process.platform === 'darwin';
type LikedSongsSort = 'default' | 'recent' | 'random';
type SpotifyToolOutputWithHints = SpotifyToolOutput & {
  needsUserAction?: boolean;
  reason?: string;
  message?: string;
  nextSteps?: string[];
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

const escapeAppleScriptString = (value: string): string =>
  value.replace(/\\/g, '\\\\').replace(/"/g, '\\"');

const extractTrackId = (url: string | null | undefined): string | null => {
  if (!url) return null;
  const match = url.match(/\/track\/([a-zA-Z0-9]+)/);
  return match ? match[1] : null;
};

const extractPlaylistId = (url: string | null | undefined): string | null => {
  if (!url) return null;
  const match = url.match(/\/playlist\/([a-zA-Z0-9]+)/);
  return match ? match[1] : null;
};

const trackMatchesQuery = (track: { name: string; artist: string }, query: string): boolean => {
  const tokens = query
    .toLowerCase()
    .split(/\s+/)
    .map(token => token.trim())
    .filter(Boolean);
  if (tokens.length === 0) return true;
  const haystack = `${track.name} ${track.artist}`.toLowerCase();
  return tokens.every(token => haystack.includes(token));
};

const playViaSearchField = async (query: string): Promise<{ played: boolean; method: string }> => {
  const escapedQuery = escapeAppleScriptString(query);
  const script = `
    tell application "Spotify" to activate
    delay 0.3
    tell application "System Events"
      tell process "Spotify"
        keystroke "l" using command down
        delay 0.2
        keystroke "${escapedQuery}"
        delay 0.2
        key code 36
        delay 0.6
        key code 125
        delay 0.2
        key code 36
      end tell
    end tell
  `;
  runAppleScript(script);
  await sleep(1500);
  const state = runAppleScript('tell application "Spotify" to player state as string');
  return { played: state === 'playing', method: 'ui-search-field' };
};

type NormalizedInput = SpotifyToolInput & {
  action: SpotifyAction;
  waitMs: number;
  returnView: boolean;
  limit: number;
  page: number;
  sortBy: LikedSongsSort;
  randomSeed?: number;
};

const parseLikedSongsSort = (value: unknown): LikedSongsSort => {
  const parsed = parseString(value)?.toLowerCase();
  if (parsed === 'recent' || parsed === 'random' || parsed === 'default') {
    return parsed;
  }
  return 'default';
};

const normalizeInput = (raw: Record<string, unknown>): NormalizedInput => {
  const action = (parseString(raw.action) || 'open') as SpotifyAction;
  const allowed: SpotifyAction[] = [
    'open',
    'search',
    'play',
    'search_playlists',
    'play_discovery_weekly',
    'list_discovery_weekly_tracks',
    'list_liked_songs',
    'list_most_played_songs',
  ];
  if (!allowed.includes(action)) {
    throw new Error(`Unsupported action "${action}".`);
  }

  const waitMs = parseNumber(raw.waitMs);
  const limit = parseNumber(raw.limit);
  const page = parseNumber(raw.page);
  const randomSeed = parseNumber(raw.randomSeed);

  return {
    action,
    query: parseString(raw.query),
    limit: limit && limit > 0 ? Math.min(Math.floor(limit), 25) : 5,
    page: page && page > 0 ? Math.floor(page) : 1,
    sortBy: parseLikedSongsSort(raw.sortBy),
    randomSeed: randomSeed && Number.isFinite(randomSeed) ? Math.floor(randomSeed) : undefined,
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
  if (!isDarwin) {
    throw new Error('AppleScript is only supported on macOS.');
  }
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
  if (!isDarwin) {
    return false;
  }
  const appPaths = [
    '/Applications/Spotify.app',
    path.join(os.homedir(), 'Applications', 'Spotify.app'),
  ];
  for (const appPath of appPaths) {
    try {
      if (fs.existsSync(appPath) && fs.statSync(appPath).isDirectory()) {
        return true;
      }
    } catch {
      // ignore
    }
  }

  try {
    const result = execSync('osascript -e \'id of application "Spotify"\'', {
      encoding: 'utf-8',
      timeout: 5000,
    });
    if (result.trim() === 'com.spotify.client') {
      return true;
    }
  } catch {
    // ignore
  }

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
    const result = runAppleScript(
      'tell application "System Events" to (name of processes) contains "Spotify"'
    );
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
const searchAndPlay = async (
  query: string
): Promise<{ searched: boolean; played: boolean; method: string; noResults?: boolean }> => {
  const spotifyUri = `spotify:search:${encodeURIComponent(query)}`;
  const escapedQuery = escapeAppleScriptString(query);

  try {
    runAppleScript(`tell application "Spotify" to play track "${spotifyUri}"`);
    await sleep(1200);
    const state = runAppleScript('tell application "Spotify" to player state as string');
    if (state === 'playing') {
      return { searched: true, played: true, method: 'applescript-search-uri' };
    }
  } catch (error: any) {
    console.error('AppleScript search URI play failed:', error.message);
  }

  try {
    const playScript = `
      tell application "Spotify"
        activate
        set searchResults to search "${escapedQuery}" for track
        if (count of searchResults) is greater than 0 then
          set firstTrack to item 1 of searchResults
          play track firstTrack
          play
          return "played"
        else
          return "no_results"
        end if
      end tell
    `;
    const scriptResult = runAppleScript(playScript);
    if (scriptResult === 'no_results') {
      return { searched: true, played: false, method: 'applescript-search', noResults: true };
    }
    await sleep(2000);

    const state = runAppleScript('tell application "Spotify" to player state as string');
    if (state === 'playing') {
      return { searched: true, played: true, method: 'applescript-search' };
    }
    // Try forcing playback once more if the track was selected but paused.
    playSpotify();
    await sleep(1200);
    const retryState = runAppleScript('tell application "Spotify" to player state as string');
    if (retryState === 'playing') {
      return { searched: true, played: true, method: 'applescript-search-retry' };
    }
  } catch (error: any) {
    console.error('AppleScript search play failed:', error.message);
  }

  try {
    const navResponse = await runTool({
      toolName: 'p1_browser',
      args: {
        action: 'navigate',
        url: `https://open.spotify.com/search/${encodeURIComponent(query)}`,
      },
      reason: 'Open Spotify web search',
    });
    const navResult = unwrapToolResult(navResponse) || {};
    const windowId = navResult.windowId;

    if (windowId) {
      await sleep(2500);
      const execResponse = await runTool({
        toolName: 'p1_browser',
        args: {
          action: 'execute_javascript',
          windowId,
          code: `(() => {
  const query = ${JSON.stringify(query)};
  const tokens = query.toLowerCase().split(/\\s+/).filter(Boolean);
  const primary = document.querySelector('[data-testid="tracklist-row"] a[href*="/track/"]');
  const fallback = Array.from(document.querySelectorAll('a[href*="/track/"]'))
    .find(a => a instanceof HTMLAnchorElement) || null;
  const candidates = Array.from(document.querySelectorAll('a[href*="/track/"]'))
    .filter(a => a instanceof HTMLAnchorElement);
  const match = candidates.find(a => {
    const text = (a.textContent || '') + ' ' + (a.getAttribute('aria-label') || '');
    const haystack = text.toLowerCase();
    return tokens.length > 0 ? tokens.every(t => haystack.includes(t)) : false;
  }) || null;
  const link = match || primary || fallback;
  return link ? link.href : null;
})()`,
        },
        reason: 'Extract Spotify track URL',
      });
      const execResult = unwrapToolResult(execResponse) || {};
      const trackUrl = execResult?.result ?? execResult;
      const trackId = extractTrackId(typeof trackUrl === 'string' ? trackUrl : null);

      if (trackId) {
        runAppleScript(`tell application "Spotify" to play track "spotify:track:${trackId}"`);
        await sleep(1500);
        const state = runAppleScript('tell application "Spotify" to player state as string');
        return { searched: true, played: state === 'playing', method: 'browser-track-uri' };
      }
    }
  } catch (error: any) {
    console.error('Browser track lookup failed:', error.message);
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

const withHttpsAbsoluteUrl = (url: string): string => {
  if (url.startsWith('http://') || url.startsWith('https://')) return url;
  if (url.startsWith('/')) return `https://open.spotify.com${url}`;
  return `https://open.spotify.com/${url.replace(/^\/+/, '')}`;
};

const navigateSpotifyWeb = async (
  url: string
): Promise<{ windowId?: string; tabId?: string | number }> => {
  const response = await runTool({
    toolName: 'p1_browser',
    args: {
      action: 'navigate',
      url,
      openInBackground: true,
      background: true,
      active: false,
    },
    reason: 'Open Spotify web page for metadata extraction',
  });
  const result = unwrapToolResult(response) || {};
  return {
    windowId: typeof result.windowId === 'string' ? result.windowId : undefined,
    tabId:
      typeof result.tabId === 'string' || typeof result.tabId === 'number'
        ? result.tabId
        : undefined,
  };
};

const executeSpotifyPageScript = async (
  windowId: string,
  code: string,
  tabId?: string | number
): Promise<unknown> => {
  const response = await runTool({
    toolName: 'p1_browser',
    args: {
      action: 'execute_javascript',
      windowId,
      ...(typeof tabId === 'string' || typeof tabId === 'number' ? { tabId } : {}),
      code,
    },
    reason: 'Extract structured Spotify metadata from page',
  });
  const result = unwrapToolResult(response) || {};
  const meta = (result as Record<string, unknown>)._meta as Record<string, unknown> | undefined;
  const returnValue =
    meta && typeof meta === 'object'
      ? ((meta.returnValue as unknown) ??
        (meta.structuredResponse as Record<string, unknown> | undefined)?.result)
      : undefined;
  if (typeof returnValue !== 'undefined') {
    return returnValue;
  }
  if (Object.prototype.hasOwnProperty.call(result, 'result')) {
    return (result as Record<string, unknown>).result;
  }
  return result;
};

const searchPlaylistsViaWeb = async (
  query: string,
  limit: number
): Promise<Array<{ name?: string; url: string; subtitle?: string; imageUrl?: string }>> => {
  const browserTarget = await navigateSpotifyWeb(
    `https://open.spotify.com/search/${encodeURIComponent(query)}/playlists`
  );
  if (!browserTarget.windowId) return [];
  await sleep(2200);

  const extracted = await executeSpotifyPageScript(
    browserTarget.windowId,
    `(() => {
  const maxItems = ${Math.max(1, Math.min(limit, 25))};
  const anchors = Array.from(document.querySelectorAll('a[href*="/playlist/"]'));
  const unique = new Map();
  for (const anchor of anchors) {
    const hrefRaw = anchor.getAttribute('href') || '';
    if (!hrefRaw || !hrefRaw.includes('/playlist/')) continue;
    const href = hrefRaw.startsWith('http') ? hrefRaw : 'https://open.spotify.com' + hrefRaw;
    if (unique.has(href)) continue;
    const card =
      anchor.closest('[data-testid="card-click-handler"]') ||
      anchor.closest('[data-testid="tracklist-row"]') ||
      anchor.closest('article') ||
      anchor.parentElement;
    const title = (anchor.textContent || '').trim() || undefined;
    const subtitleNode =
      card?.querySelector('[data-testid="card-subtitle"]') ||
      card?.querySelector('span, div');
    const subtitle = subtitleNode ? (subtitleNode.textContent || '').trim() : '';
    const imageNode = card?.querySelector('img');
    unique.set(href, {
      name: title,
      url: href,
      subtitle: subtitle || undefined,
      imageUrl: imageNode?.src || undefined,
    });
    if (unique.size >= maxItems) break;
  }
  return Array.from(unique.values());
})()`,
    browserTarget.tabId
  );

  return Array.isArray(extracted)
    ? extracted
        .map(item => item as Record<string, unknown>)
        .map(item => ({
          name: typeof item.name === 'string' ? item.name : undefined,
          url: withHttpsAbsoluteUrl(String(item.url || '')),
          subtitle: typeof item.subtitle === 'string' ? item.subtitle : undefined,
          imageUrl: typeof item.imageUrl === 'string' ? item.imageUrl : undefined,
        }))
        .filter(item => Boolean(item.url) && item.url.includes('/playlist/'))
    : [];
};

type LocalSpotifyFileEntry = {
  filePath: string;
  userId?: string;
  mtimeMs: number;
  size: number;
};

const getSpotifyLocalBaseDir = (): string =>
  process.platform === 'darwin'
    ? path.join(os.homedir(), 'Library', 'Application Support', 'Spotify')
    : process.platform === 'win32'
      ? path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), 'Spotify')
      : path.join(os.homedir(), '.config', 'spotify');

const gatherSpotifyLocalFiles = (): {
  sortedFiles: LocalSpotifyFileEntry[];
  contextRestoreFiles: Array<{ filePath: string; userId?: string }>;
  playedStateFiles: Array<{ filePath: string; userId?: string }>;
  primaryLdbSources: Array<{ dirPath: string; userId?: string }>;
} => {
  const baseDir = getSpotifyLocalBaseDir();
  const persistentCacheDir = path.join(baseDir, 'PersistentCache');
  const usersDir = path.join(persistentCacheDir, 'Users');

  const candidateFiles: Array<{ filePath: string; userId?: string }> = [];
  const contextRestoreFiles: Array<{ filePath: string; userId?: string }> = [];
  const playedStateFiles: Array<{ filePath: string; userId?: string }> = [];
  const primaryLdbSources: Array<{ dirPath: string; userId?: string }> = [];

  const pushIfFile = (filePath: string, userId?: string): void => {
    if (!fs.existsSync(filePath)) return;
    try {
      if (fs.statSync(filePath).isFile()) {
        candidateFiles.push({ filePath, userId });
      }
    } catch {
      // ignore
    }
  };

  pushIfFile(path.join(persistentCacheDir, 'content_settings'));

  if (fs.existsSync(usersDir)) {
    for (const entry of fs.readdirSync(usersDir)) {
      const userPath = path.join(usersDir, entry);
      if (!fs.statSync(userPath).isDirectory()) continue;
      const userId = entry.endsWith('-user') ? entry.slice(0, -5) : undefined;

      const contextPath = path.join(userPath, 'context_player_state_restore');
      const playedPath = path.join(userPath, 'played-state-storage');
      pushIfFile(contextPath, userId);
      pushIfFile(path.join(userPath, 'restrictions_playback_observer.state'), userId);
      pushIfFile(playedPath, userId);
      if (fs.existsSync(contextPath)) contextRestoreFiles.push({ filePath: contextPath, userId });
      if (fs.existsSync(playedPath)) playedStateFiles.push({ filePath: playedPath, userId });

      const ldbDir = path.join(userPath, 'primary.ldb');
      if (!fs.existsSync(ldbDir)) continue;
      primaryLdbSources.push({ dirPath: ldbDir, userId });
      for (const ldbFile of fs.readdirSync(ldbDir)) {
        if (!ldbFile.endsWith('.ldb') && !ldbFile.endsWith('.log')) continue;
        pushIfFile(path.join(ldbDir, ldbFile), userId);
      }
    }
  }

  const sortedFiles = candidateFiles
    .map(({ filePath, userId }) => {
      const stat = fs.statSync(filePath);
      return { filePath, userId, mtimeMs: stat.mtimeMs, size: stat.size };
    })
    .filter(entry => entry.size > 0 && entry.size <= 16 * 1024 * 1024)
    .sort((a, b) => b.mtimeMs - a.mtimeMs)
    .slice(0, 160);

  return { sortedFiles, contextRestoreFiles, playedStateFiles, primaryLdbSources };
};

const extractTrackScoresFromCollectionWindows = (
  contents: string,
  userId?: string,
  windowRadius = 7000
): Map<string, number> => {
  const results = new Map<string, number>();
  const collectionPatterns: RegExp[] = [];
  if (userId) {
    const escapedId = userId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    collectionPatterns.push(new RegExp(`spotify:user:${escapedId}:collection`, 'g'));
  }
  collectionPatterns.push(/spotify:user:[0-9]+:collection/g);

  for (const pattern of collectionPatterns) {
    let marker: RegExpExecArray | null = null;
    while ((marker = pattern.exec(contents)) !== null) {
      const start = Math.max(0, marker.index - windowRadius);
      const end = Math.min(contents.length, marker.index + pattern.source.length + windowRadius);
      const windowText = contents.slice(start, end);
      const ids = windowText.match(/spotify:track:[A-Za-z0-9]{22}/g) || [];
      for (const uri of ids) {
        results.set(uri, (results.get(uri) || 0) + 12);
      }
    }
  }

  return results;
};

type LocalCollectionTrackEntry = {
  count: number;
  latestSeenMs: number;
  name?: string;
  artist?: string;
  album?: string;
};

const normalizeMetadataText = (value: string): string =>
  value
    .replace(/[\x00-\x1F\x7F]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

const cleanMetadataCandidate = (raw: string | undefined): string | undefined => {
  if (!raw) return undefined;
  let text = raw.trim();
  text = text.replace(/^[^A-Za-z0-9]+/, '');
  text = text.replace(/^[A-Za-z]\.{1,3}/, '');
  text = text.replace(/^([a-z])\s+(?=[A-Z])/, '');
  if (/^[A-Za-z]\s+[A-Z]/.test(text) && text.length > 24) {
    text = text.replace(/^[A-Za-z]\s+/, '');
  }
  text = text.replace(/^[A-Za-z]\s+\d{1,2}(?=[A-Za-z])/, '');
  text = text.replace(/^\d+(?=[A-Za-z])/, '');
  text = text.replace(/[.]{2,}[A-Za-z]{0,3}$/, '');
  if (/\s+[a-z]{1,2}$/.test(text) && text.length > 16) {
    text = text.replace(/\s+[a-z]{1,2}$/, '');
  }
  if (/\s+[a-z]\)?$/.test(text) && text.length > 12) {
    text = text.replace(/\s+[a-z]\)?$/, '');
  }
  text = text.replace(/\s+[A-Z]$/, '');
  text = text.replace(/([a-z])([A-Z])$/, '$1');
  text = text.replace(/[)\].,:;!?-]+$/, '').trim();
  text = text.replace(/\s+/g, ' ').trim();
  if (!text || text.length < 2 || text.length > 120) return undefined;
  if (!/[A-Za-z]/.test(text)) return undefined;
  if (!/[A-Za-z]{2,}/.test(text)) return undefined;
  if (/^[A-Za-z0-9]{18,}$/.test(text)) return undefined;
  const vowelCount = (text.match(/[AEIOUaeiou]/g) || []).length;
  if (vowelCount === 0 && text.length >= 5) return undefined;
  if (/^[A-Z]{2,}(?:\s+[A-Z]{1,3})*\/?$/.test(text)) return undefined;
  if (/spotify:|col#|album:|artist:/i.test(text)) return undefined;
  const letters = (text.match(/[A-Za-z]/g) || []).length;
  if (letters < Math.max(2, Math.floor(text.length * 0.35))) return undefined;
  return text;
};

const chooseBetterMetadataCandidate = (
  current: string | undefined,
  candidate: string | undefined
): string | undefined => {
  if (!candidate) return current;
  if (!current) return candidate;
  const currentLetters = (current.match(/[A-Za-z]/g) || []).length;
  const candidateLetters = (candidate.match(/[A-Za-z]/g) || []).length;
  if (candidateLetters > currentLetters + 2) return candidate;
  if (candidate.length > current.length + 6) return candidate;
  return current;
};

const cleanArtistCandidate = (raw: string | undefined): string | undefined => {
  if (!raw) return undefined;
  let text = normalizeMetadataText(raw);
  text = text.replace(/([a-z])([A-Z])(?=[A-Za-z])/g, '$1 $2');
  text = text.replace(/^[A-Z][.\s]+(?=[A-Z][a-z])/, '');
  text = text.replace(/\s+/g, ' ').trim();
  if (!text) return undefined;

  const names =
    text.match(/[A-Z][A-Za-z'’.-]+(?:\s+[A-Z][A-Za-z'’.-]+){0,4}/g)?.map(candidate => {
      let normalized = candidate.trim();
      normalized = normalized.replace(/^[A-Z]\s+/, '');
      normalized = normalized.replace(/\s+[A-Z]$/, '');
      normalized = normalized.replace(/([a-z])([A-Z])$/, '$1');
      normalized = normalized.replace(/\s+/g, ' ').trim();
      return normalized;
    }) || [];

  const filtered = Array.from(
    new Set(
      names.filter(name => {
        if (!name || name.length < 2) return false;
        if (!/[A-Za-z]/.test(name)) return false;
        if (/spotify|album|track|playlist|collection/i.test(name)) return false;
        return true;
      })
    )
  );

  if (filtered.length > 0) {
    return filtered.slice(0, 3).join(', ');
  }
  return cleanMetadataCandidate(text);
};

const parseTrackMetadataFromCollectionContext = (
  contents: string,
  matchIndex: number,
  matchLength: number
): { name?: string; artist?: string } => {
  const start = Math.max(0, matchIndex - 280);
  const end = Math.min(contents.length, matchIndex + matchLength + 560);
  const context = contents.slice(start, end);
  const relativeIndex = matchIndex - start;
  const afterKeyRaw = context.slice(relativeIndex + matchLength, relativeIndex + matchLength + 360);
  const afterKey = normalizeMetadataText(afterKeyRaw);

  let name: string | undefined;
  if (afterKey) {
    let boundary = afterKey.length;
    for (const marker of ['album:', 'artist:', 'spotify:album:', 'spotify:artist:']) {
      const idx = afterKey.indexOf(marker);
      if (idx >= 0) boundary = Math.min(boundary, idx);
    }
    const titleZone = afterKey.slice(0, Math.min(boundary, 180));
    const titleCandidates = titleZone.match(/[A-Za-z0-9][A-Za-z0-9 '&,!.()/:-]{1,120}/g) || [];
    for (let idx = titleCandidates.length - 1; idx >= 0; idx -= 1) {
      const candidate = cleanMetadataCandidate(titleCandidates[idx]);
      if (!candidate || candidate.length < 4) continue;
      name = candidate;
      break;
    }
    if (!name) {
      for (const candidateRaw of titleCandidates) {
        const candidate = cleanMetadataCandidate(candidateRaw);
        name = chooseBetterMetadataCandidate(name, candidate);
      }
    }
  }

  const artistCandidates: string[] = [];
  if (afterKey) {
    const artistRegex = /artist:[A-Za-z0-9]{22}\s*([A-Za-z][A-Za-z0-9 '&,.-]{1,80})/g;
    let artistMatch: RegExpExecArray | null = null;
    while ((artistMatch = artistRegex.exec(afterKey)) !== null) {
      const cleaned = cleanArtistCandidate(artistMatch[1]);
      if (cleaned) artistCandidates.push(cleaned);
    }
  }

  let artist: string | undefined;
  if (artistCandidates.length > 0) {
    const unique = Array.from(new Set(artistCandidates));
    artist = unique.join(', ');
  } else {
    const beforeKey = normalizeMetadataText(context.slice(0, relativeIndex));
    const nameLike = beforeKey.match(/[A-Z][A-Za-z'’.-]+(?:\s+[A-Z][A-Za-z'’.-]+){1,4}/g) || [];
    for (let idx = nameLike.length - 1; idx >= 0; idx -= 1) {
      const cleaned = cleanMetadataCandidate(nameLike[idx]);
      if (!cleaned) continue;
      if (/spotify|album|track|playlist|collection|complete|original/i.test(cleaned)) continue;
      artist = cleaned;
      break;
    }
  }

  return { name, artist };
};

const extractCollectionTrackIdsFromPrimaryLdbByRegex = (
  sortedFiles: LocalSpotifyFileEntry[]
): {
  tracks: Map<string, LocalCollectionTrackEntry>;
  keyspace: 'trk' | 'albtrk' | 'none';
  trkCount: number;
  albtrkCount: number;
} => {
  const trkCounts = new Map<string, LocalCollectionTrackEntry>();
  const albtrkCounts = new Map<string, LocalCollectionTrackEntry>();
  const trkRegex = /col#col\.trk#\$spotify:track:([A-Za-z0-9]{22})#/g;
  const albtrkRegex = /col#col\.albtrk#\$spotify:track:([A-Za-z0-9]{22})#/g;

  const updateEntry = (
    target: Map<string, LocalCollectionTrackEntry>,
    uri: string,
    fileMtimeMs: number,
    metadata: { name?: string; artist?: string }
  ): void => {
    const current = target.get(uri) || {
      count: 0,
      latestSeenMs: 0,
      name: undefined,
      artist: undefined,
    };
    current.count += 1;
    current.latestSeenMs = Math.max(current.latestSeenMs, fileMtimeMs);
    current.name = chooseBetterMetadataCandidate(current.name, metadata.name);
    current.artist = chooseBetterMetadataCandidate(current.artist, metadata.artist);
    target.set(uri, current);
  };

  for (const file of sortedFiles) {
    if (!file.filePath.includes(`${path.sep}primary.ldb${path.sep}`)) continue;
    let contents = '';
    try {
      contents = fs.readFileSync(file.filePath, 'latin1');
    } catch {
      continue;
    }
    let match: RegExpExecArray | null = null;
    while ((match = trkRegex.exec(contents)) !== null) {
      const uri = `spotify:track:${match[1]}`;
      const metadata = parseTrackMetadataFromCollectionContext(
        contents,
        match.index,
        match[0].length
      );
      updateEntry(trkCounts, uri, file.mtimeMs, metadata);
    }
    while ((match = albtrkRegex.exec(contents)) !== null) {
      const uri = `spotify:track:${match[1]}`;
      const metadata = parseTrackMetadataFromCollectionContext(
        contents,
        match.index,
        match[0].length
      );
      updateEntry(albtrkCounts, uri, file.mtimeMs, metadata);
    }
  }

  if (trkCounts.size >= 10) {
    return {
      tracks: trkCounts,
      keyspace: 'trk',
      trkCount: trkCounts.size,
      albtrkCount: albtrkCounts.size,
    };
  }
  if (albtrkCounts.size >= 10) {
    return {
      tracks: albtrkCounts,
      keyspace: 'albtrk',
      trkCount: trkCounts.size,
      albtrkCount: albtrkCounts.size,
    };
  }
  if (trkCounts.size > 0 || albtrkCounts.size > 0) {
    const merged = new Map<string, LocalCollectionTrackEntry>();
    for (const [uri, entry] of trkCounts.entries()) {
      merged.set(uri, { ...entry });
    }
    for (const [uri, entry] of albtrkCounts.entries()) {
      const existing = merged.get(uri);
      if (!existing) {
        merged.set(uri, { ...entry });
        continue;
      }
      existing.count += entry.count;
      existing.latestSeenMs = Math.max(existing.latestSeenMs, entry.latestSeenMs);
      existing.name = chooseBetterMetadataCandidate(existing.name, entry.name);
      existing.artist = chooseBetterMetadataCandidate(existing.artist, entry.artist);
      merged.set(uri, existing);
    }
    return {
      tracks: merged,
      keyspace: 'none',
      trkCount: trkCounts.size,
      albtrkCount: albtrkCounts.size,
    };
  }
  return {
    tracks: new Map<string, LocalCollectionTrackEntry>(),
    keyspace: 'none',
    trkCount: 0,
    albtrkCount: 0,
  };
};

const extractCollectionTrackIdsFromPrimaryLdb = (
  primaryLdbSources: Array<{ dirPath: string; userId?: string }>,
  fallbackFiles: LocalSpotifyFileEntry[]
): {
  tracks: Map<string, LocalCollectionTrackEntry>;
  keyspace: 'cit' | 'trk' | 'albtrk' | 'none';
  trkCount: number;
  albtrkCount: number;
  likedCitCount: number;
  parser: 'leveldb' | 'regex';
  supportsTrueRecency: boolean;
  levelDbFilesScanned?: number;
  levelDbLogFilesScanned?: number;
  levelDbParseErrors?: number;
} => {
  const snapshot = readCollectionStateFromLevelDbSources(primaryLdbSources);

  const toLiveEntries = (
    source: Map<
      string,
      { valueType: number; latestSeenMs: number; name?: string; artist?: string; album?: string }
    >
  ): Map<string, LocalCollectionTrackEntry> => {
    const tracks = new Map<string, LocalCollectionTrackEntry>();
    for (const [uri, state] of source.entries()) {
      if (state.valueType !== 1) continue;
      tracks.set(uri, {
        count: 1,
        latestSeenMs: state.latestSeenMs,
        name: state.name,
        artist: state.artist,
        album: state.album,
      });
    }
    return tracks;
  };

  const trkTracks = toLiveEntries(snapshot.trk);
  const albtrkTracks = toLiveEntries(snapshot.albtrk);
  const likedTracksByCit = toLiveEntries(snapshot.likedTracksByCit);
  for (const [uri, likedState] of likedTracksByCit.entries()) {
    const metadata = trkTracks.get(uri) || albtrkTracks.get(uri);
    if (!metadata) continue;
    likedState.name = chooseBetterMetadataCandidate(likedState.name, metadata.name);
    likedState.artist = chooseBetterMetadataCandidate(likedState.artist, metadata.artist);
    likedState.album = chooseBetterMetadataCandidate(likedState.album, metadata.album);
    likedTracksByCit.set(uri, likedState);
  }

  const minimumConfidentRows = 10;
  if (likedTracksByCit.size >= minimumConfidentRows) {
    return {
      tracks: likedTracksByCit,
      keyspace: 'cit',
      trkCount: trkTracks.size,
      albtrkCount: albtrkTracks.size,
      likedCitCount: likedTracksByCit.size,
      parser: 'leveldb',
      supportsTrueRecency: true,
      levelDbFilesScanned: snapshot.filesScanned,
      levelDbLogFilesScanned: snapshot.logFilesScanned,
      levelDbParseErrors: snapshot.parseErrors,
    };
  }
  if (trkTracks.size >= minimumConfidentRows || albtrkTracks.size >= minimumConfidentRows) {
    if (trkTracks.size >= albtrkTracks.size) {
      return {
        tracks: trkTracks,
        keyspace: 'trk',
        trkCount: trkTracks.size,
        albtrkCount: albtrkTracks.size,
        likedCitCount: likedTracksByCit.size,
        parser: 'leveldb',
        supportsTrueRecency: false,
        levelDbFilesScanned: snapshot.filesScanned,
        levelDbLogFilesScanned: snapshot.logFilesScanned,
        levelDbParseErrors: snapshot.parseErrors,
      };
    }
    return {
      tracks: albtrkTracks,
      keyspace: 'albtrk',
      trkCount: trkTracks.size,
      albtrkCount: albtrkTracks.size,
      likedCitCount: likedTracksByCit.size,
      parser: 'leveldb',
      supportsTrueRecency: false,
      levelDbFilesScanned: snapshot.filesScanned,
      levelDbLogFilesScanned: snapshot.logFilesScanned,
      levelDbParseErrors: snapshot.parseErrors,
    };
  }

  const regexFallback = extractCollectionTrackIdsFromPrimaryLdbByRegex(fallbackFiles);
  return {
    ...regexFallback,
    likedCitCount: likedTracksByCit.size,
    parser: 'regex',
    supportsTrueRecency: false,
    levelDbFilesScanned: snapshot.filesScanned,
    levelDbLogFilesScanned: snapshot.logFilesScanned,
    levelDbParseErrors: snapshot.parseErrors,
  };
};

const extractCollectionTrackIdsFromRecentCollectionWindows = (
  sortedFiles: LocalSpotifyFileEntry[]
): {
  tracks: Map<string, LocalCollectionTrackEntry>;
  markerHits: number;
  scannedRecentFiles: number;
} => {
  const recentPrimaryFiles = sortedFiles
    .filter(entry => entry.filePath.includes(`${path.sep}primary.ldb${path.sep}`))
    .slice(0, 80);

  if (recentPrimaryFiles.length === 0) {
    return {
      tracks: new Map<string, LocalCollectionTrackEntry>(),
      markerHits: 0,
      scannedRecentFiles: 0,
    };
  }

  const trackUriRegex = /spotify:track:([A-Za-z0-9]{22})/g;
  const base62IdRegex = /[A-Za-z0-9]{22}/g;
  const trackIds = new Set<string>();
  const globalTrackMetadata = new Map<string, { name?: string; artist?: string }>();
  const preparedFiles: Array<{
    filePath: string;
    userId?: string;
    mtimeMs: number;
    contents: string;
  }> = [];

  for (const file of recentPrimaryFiles) {
    let contents = '';
    try {
      contents = fs.readFileSync(file.filePath, 'latin1');
    } catch {
      continue;
    }
    preparedFiles.push({
      filePath: file.filePath,
      userId: file.userId,
      mtimeMs: file.mtimeMs,
      contents,
    });

    let match: RegExpExecArray | null = null;
    while ((match = trackUriRegex.exec(contents)) !== null) {
      const trackId = match[1];
      trackIds.add(trackId);
      const uri = `spotify:track:${trackId}`;
      const parsed = parseTrackMetadataFromCollectionContext(
        contents,
        match.index,
        match[0].length
      );
      const current = globalTrackMetadata.get(uri) || {};
      const merged = {
        name: chooseBetterMetadataCandidate(current.name, parsed.name),
        artist: chooseBetterMetadataCandidate(current.artist, cleanArtistCandidate(parsed.artist)),
      };
      if (merged.name || merged.artist) {
        globalTrackMetadata.set(uri, merged);
      }
    }
  }

  if (preparedFiles.length === 0 || trackIds.size === 0) {
    return {
      tracks: new Map<string, LocalCollectionTrackEntry>(),
      markerHits: 0,
      scannedRecentFiles: preparedFiles.length,
    };
  }

  const escapedUserIds = Array.from(
    new Set(
      preparedFiles
        .map(file => file.userId)
        .filter((value): value is string => typeof value === 'string' && value.length > 0)
    )
  ).map(userId => userId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));

  const markerPatterns: RegExp[] = escapedUserIds.map(
    id => new RegExp(`user:${id}:collection`, 'g')
  );
  markerPatterns.push(/user:[0-9]+:collection/g);

  const tracks = new Map<string, LocalCollectionTrackEntry>();
  let markerHits = 0;

  for (const file of preparedFiles) {
    for (const pattern of markerPatterns) {
      let marker: RegExpExecArray | null = null;
      while ((marker = pattern.exec(file.contents)) !== null) {
        markerHits += 1;
        const windowStart = Math.max(0, marker.index - 7000);
        const windowEnd = Math.min(
          file.contents.length,
          marker.index + pattern.source.length + 14000
        );
        const windowText = file.contents.slice(windowStart, windowEnd);
        const ids = windowText.match(base62IdRegex) || [];
        for (const id of ids) {
          if (!trackIds.has(id)) continue;
          const uri = `spotify:track:${id}`;
          const current = tracks.get(uri) || {
            count: 0,
            latestSeenMs: 0,
            name: undefined,
            artist: undefined,
          };
          current.count += 1;
          current.latestSeenMs = Math.max(current.latestSeenMs, file.mtimeMs);
          const metadata = globalTrackMetadata.get(uri);
          current.name = chooseBetterMetadataCandidate(current.name, metadata?.name);
          current.artist = chooseBetterMetadataCandidate(current.artist, metadata?.artist);
          tracks.set(uri, current);
        }
      }
    }
  }

  return {
    tracks,
    markerHits,
    scannedRecentFiles: preparedFiles.length,
  };
};

const getCurrentDateSeed = (): number => {
  const now = new Date();
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, '0');
  const day = String(now.getDate()).padStart(2, '0');
  return Number(`${year}${month}${day}`);
};

const fnv1aHash = (text: string): number => {
  let hash = 2166136261;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
};

const listLikedSongsFromLocalCache = async (
  page: number,
  limit: number,
  options: { sortBy?: LikedSongsSort; randomSeed?: number } = {}
): Promise<{
  songs: Array<{ name?: string; artist?: string; album?: string; url?: string }>;
  diagnostics?: {
    needsLogin: boolean;
    isEmptyLibrary: boolean;
    lowConfidence?: boolean;
    reason?: string;
    requestedSortBy?: LikedSongsSort;
    effectiveSortBy?: LikedSongsSort;
    sortFallbackReason?: string;
    randomSeed?: number;
    currentUrl?: string;
    pageTitle?: string;
    extractedRows: number;
    scannedFiles?: number;
    totalCandidates?: number;
    source?: string;
  };
}> => {
  const safeLimit = Math.max(1, Math.min(limit, 25));
  const safePage = Math.max(1, page);
  const offset = (safePage - 1) * safeLimit;
  const { sortedFiles, contextRestoreFiles, primaryLdbSources } = gatherSpotifyLocalFiles();

  const trackRegex = /spotify:track:[A-Za-z0-9]{22}/g;
  const scored = new Map<
    string,
    {
      count: number;
      score: number;
      latestSeenMs: number;
      sampleTitle?: string;
      sampleArtist?: string;
    }
  >();
  const directMetadata = new Map<string, { name?: string; artist?: string; album?: string }>();
  let primaryCollectionHitCount = 0;
  let contextCollectionBoostCount = 0;

  const directCollection = extractCollectionTrackIdsFromPrimaryLdb(primaryLdbSources, sortedFiles);
  const recentWindowCollection = extractCollectionTrackIdsFromRecentCollectionWindows(sortedFiles);
  const directCollectionTracks = directCollection.tracks;
  const recentCollectionTracks = recentWindowCollection.tracks;

  const directLatestSeenMs = Math.max(
    0,
    ...Array.from(directCollectionTracks.values()).map(entry => entry.latestSeenMs || 0)
  );
  const recentLatestSeenMs = Math.max(
    0,
    ...Array.from(recentCollectionTracks.values()).map(entry => entry.latestSeenMs || 0)
  );

  const overlappingCollectionTracks = Array.from(recentCollectionTracks.keys()).filter(uri =>
    directCollectionTracks.has(uri)
  ).length;
  const overlapRatioVsRecent =
    recentCollectionTracks.size > 0 ? overlappingCollectionTracks / recentCollectionTracks.size : 0;
  const overlapRatioVsDirect =
    directCollectionTracks.size > 0 ? overlappingCollectionTracks / directCollectionTracks.size : 0;

  const hasStrongRecentCollectionSignal =
    recentCollectionTracks.size >= Math.max(25, safeLimit * 3) &&
    recentWindowCollection.markerHits >= 3;
  const allowRecentWindowOverride = directCollection.parser !== 'leveldb';
  const hasConflictingCollectionSignals =
    allowRecentWindowOverride &&
    hasStrongRecentCollectionSignal &&
    overlapRatioVsRecent < 0.45 &&
    overlapRatioVsDirect < 0.45;
  const useRecentWindowCollection =
    allowRecentWindowOverride &&
    hasStrongRecentCollectionSignal &&
    (directCollection.keyspace !== 'trk' ||
      recentLatestSeenMs > directLatestSeenMs + 30 * 60 * 1000 ||
      recentCollectionTracks.size > directCollectionTracks.size + 12) &&
    !hasConflictingCollectionSignals;

  const effectiveCollectionTracks = useRecentWindowCollection
    ? recentCollectionTracks
    : directCollectionTracks;
  const effectiveCollectionKeyspace: 'cit' | 'trk' | 'albtrk' | 'none' | 'recent_window' =
    useRecentWindowCollection ? 'recent_window' : directCollection.keyspace;

  for (const [uri, entry] of effectiveCollectionTracks.entries()) {
    scored.set(uri, {
      count: entry.count,
      score: entry.count * 25,
      latestSeenMs: entry.latestSeenMs,
      sampleTitle: entry.name,
      sampleArtist: entry.artist,
    });
    primaryCollectionHitCount += entry.count;
    if (entry.name || entry.artist) {
      directMetadata.set(uri, { name: entry.name, artist: entry.artist, album: entry.album });
    }
  }

  const titleFromContext = (context: string): string | undefined => {
    const matches = context.match(/[A-Za-z][A-Za-z0-9 '&,!.()/-]{3,80}/g) || [];
    const blocked = new Set([
      'indexrepairerstate',
      'rstate',
      'state',
      'user',
      'users',
      'primary',
      'manifest',
      'spotify',
      'track',
      'playlist',
      'collection',
      'liked',
      'add-to-collection',
    ]);
    for (const raw of matches) {
      const text = raw.trim();
      if (!text) continue;
      if (/spotify:|https?:|collection|LIKED|add-to-collection|track|playlist/i.test(text)) {
        continue;
      }
      if (blocked.has(text.toLowerCase())) continue;
      if (text.length < 5) continue;
      if (!/[A-Za-z]/.test(text)) continue;
      if (!text.includes(' ')) continue;
      if (/[{}[\]<>\\|]/.test(text)) continue;
      if (/^[0-9a-f-]{20,}$/i.test(text)) continue;
      if ((text.match(/[A-Za-z]/g) || []).length < Math.max(4, Math.floor(text.length * 0.45))) {
        continue;
      }
      if (/^[A-Z0-9_ -]+$/.test(text) && text.length > 24) continue;
      return text;
    }
    return undefined;
  };

  if (
    effectiveCollectionKeyspace !== 'trk' &&
    effectiveCollectionKeyspace !== 'cit' &&
    effectiveCollectionKeyspace !== 'recent_window'
  ) {
    for (const file of sortedFiles) {
      let contents = '';
      try {
        contents = fs.readFileSync(file.filePath, 'latin1');
      } catch {
        continue;
      }
      let match: RegExpExecArray | null = null;
      while ((match = trackRegex.exec(contents)) !== null) {
        const uri = match[0];
        const start = Math.max(0, match.index - 320);
        const end = Math.min(contents.length, match.index + uri.length + 320);
        const context = contents.slice(start, end);
        const explicitCollectionKey = file.userId ? `spotify:user:${file.userId}:collection` : '';
        const explicitCollectionSignal = explicitCollectionKey
          ? context.includes(explicitCollectionKey)
          : false;
        const collectionSignal = /spotify:user:[0-9]+:collection|add-to-collection/i.test(context);
        if (!explicitCollectionSignal && !collectionSignal) {
          continue;
        }
        if (file.filePath.includes(`${path.sep}primary.ldb${path.sep}`)) {
          primaryCollectionHitCount += 1;
        }
        let score = 1;
        if (file.filePath.includes('content_settings')) score += 3;
        if (file.filePath.includes(`${path.sep}primary.ldb${path.sep}`)) score += 1;
        if (explicitCollectionSignal) score += 8;
        if (collectionSignal) score += 2;
        if (/radio/i.test(context)) score += 1;

        const current = scored.get(uri) || {
          count: 0,
          score: 0,
          latestSeenMs: 0,
          sampleTitle: undefined,
          sampleArtist: undefined,
        };
        const sampleTitle = current.sampleTitle || titleFromContext(context);
        scored.set(uri, {
          count: current.count + 1,
          score: current.score + score,
          latestSeenMs: Math.max(current.latestSeenMs, file.mtimeMs),
          sampleTitle,
          sampleArtist: current.sampleArtist,
        });
      }
    }

    for (const contextFile of contextRestoreFiles) {
      let contents = '';
      try {
        contents = fs.readFileSync(contextFile.filePath, 'latin1');
      } catch {
        continue;
      }
      const boosts = extractTrackScoresFromCollectionWindows(contents, contextFile.userId);
      for (const [uri, boost] of boosts.entries()) {
        contextCollectionBoostCount += 1;
        const current = scored.get(uri) || {
          count: 0,
          score: 0,
          latestSeenMs: 0,
          sampleTitle: undefined,
          sampleArtist: undefined,
        };
        scored.set(uri, {
          count: current.count + 1,
          score: current.score + boost,
          latestSeenMs: current.latestSeenMs,
          sampleTitle: current.sampleTitle,
          sampleArtist: current.sampleArtist,
        });
      }
    }
  }

  const requestedSortBy = options.sortBy || 'default';
  const resolvedRandomSeed =
    typeof options.randomSeed === 'number' && Number.isFinite(options.randomSeed)
      ? options.randomSeed
      : getCurrentDateSeed();

  const defaultRanked = Array.from(scored.entries())
    .map(([uri, meta]) => ({ uri, ...meta }))
    .sort((a, b) => b.score - a.score || b.count - a.count || b.latestSeenMs - a.latestSeenMs);

  const recentTimestampKeys = new Set(
    defaultRanked
      .map(entry => entry.latestSeenMs)
      .filter(ms => Number.isFinite(ms) && ms > 0)
      .map(ms => Math.floor(ms / 1000))
  );
  const recencyAvailable = directCollection.supportsTrueRecency && recentTimestampKeys.size >= 3;

  if (requestedSortBy === 'recent' && !recencyAvailable) {
    return {
      songs: [],
      diagnostics: {
        needsLogin: false,
        isEmptyLibrary: defaultRanked.length === 0,
        lowConfidence: true,
        reason: 'recent_liked_sort_not_supported_locally',
        requestedSortBy,
        effectiveSortBy: 'recent',
        sortFallbackReason: 'none_hard_fail',
        randomSeed: undefined,
        currentUrl: undefined,
        pageTitle: undefined,
        extractedRows: 0,
        scannedFiles: sortedFiles.length,
        totalCandidates: defaultRanked.length,
        primaryCollectionHitCount,
        contextCollectionBoostCount,
        collectionTrackKeyspace: effectiveCollectionKeyspace,
        trkCollectionCandidates: directCollection.trkCount,
        albtrkCollectionCandidates: directCollection.albtrkCount,
        likedCitCollectionCandidates: directCollection.likedCitCount,
        directCollectionParser: directCollection.parser,
        directCollectionRecencySupported: directCollection.supportsTrueRecency,
        directCollectionLevelDbFilesScanned: directCollection.levelDbFilesScanned,
        directCollectionLevelDbLogFilesScanned: directCollection.levelDbLogFilesScanned,
        directCollectionLevelDbParseErrors: directCollection.levelDbParseErrors,
        recentWindowCollectionCandidates: recentCollectionTracks.size,
        recentWindowCollectionMarkerHits: recentWindowCollection.markerHits,
        recentWindowCollectionScannedFiles: recentWindowCollection.scannedRecentFiles,
        directCollectionCandidates: directCollectionTracks.size,
        collectionOverlapCandidates: overlappingCollectionTracks,
        collectionOverlapRatioVsRecent: Number(overlapRatioVsRecent.toFixed(3)),
        collectionOverlapRatioVsDirect: Number(overlapRatioVsDirect.toFixed(3)),
        conflictingCollectionSignals: hasConflictingCollectionSignals,
        usingRecentWindowCollection: useRecentWindowCollection,
        source:
          directCollection.parser === 'leveldb' ? 'spotify-local-leveldb' : 'spotify-local-cache',
      },
    };
  }

  const effectiveSortBy: LikedSongsSort = requestedSortBy;
  let sortFallbackReason: string | undefined;
  let ranked = defaultRanked;
  if (requestedSortBy === 'recent') {
    ranked = [...defaultRanked].sort(
      (a, b) => b.latestSeenMs - a.latestSeenMs || b.score - a.score || b.count - a.count
    );
  } else if (requestedSortBy === 'random') {
    ranked = [...defaultRanked].sort((a, b) => {
      const aHash = fnv1aHash(`${a.uri}:${resolvedRandomSeed}`);
      const bHash = fnv1aHash(`${b.uri}:${resolvedRandomSeed}`);
      return aHash - bHash || b.score - a.score || b.count - a.count;
    });
  }

  const pagedEntries = ranked.slice(offset, offset + safeLimit);
  const paged = pagedEntries.map(entry => {
    const metadata = directMetadata.get(entry.uri);
    return {
      name: metadata?.name || entry.sampleTitle,
      artist: metadata?.artist || entry.sampleArtist,
      album: metadata?.album,
      url: `https://open.spotify.com/track/${entry.uri.slice('spotify:track:'.length)}`,
    };
  });
  const confidentLikedExtraction =
    !hasConflictingCollectionSignals &&
    (useRecentWindowCollection
      ? hasStrongRecentCollectionSignal &&
        recentCollectionTracks.size >= Math.max(20, safeLimit * 2)
      : directCollection.parser === 'leveldb'
        ? directCollectionTracks.size >= Math.max(10, safeLimit)
        : directCollection.keyspace !== 'none' &&
          directCollectionTracks.size >= Math.max(10, safeLimit));
  const effectiveSongs = confidentLikedExtraction ? paged : [];

  return {
    songs: effectiveSongs,
    diagnostics: {
      needsLogin: false,
      isEmptyLibrary: ranked.length === 0,
      lowConfidence: !confidentLikedExtraction,
      reason:
        ranked.length === 0
          ? 'no_local_collection_tracks_found'
          : hasConflictingCollectionSignals
            ? 'conflicting_local_collection_signals'
            : !confidentLikedExtraction
              ? 'local_cache_unreliable_for_liked_songs'
              : undefined,
      requestedSortBy,
      effectiveSortBy,
      sortFallbackReason,
      randomSeed: effectiveSortBy === 'random' ? resolvedRandomSeed : undefined,
      currentUrl: undefined,
      pageTitle: undefined,
      extractedRows: effectiveSongs.length,
      scannedFiles: sortedFiles.length,
      totalCandidates: ranked.length,
      primaryCollectionHitCount,
      contextCollectionBoostCount,
      collectionTrackKeyspace: effectiveCollectionKeyspace,
      trkCollectionCandidates: directCollection.trkCount,
      albtrkCollectionCandidates: directCollection.albtrkCount,
      likedCitCollectionCandidates: directCollection.likedCitCount,
      directCollectionParser: directCollection.parser,
      directCollectionRecencySupported: directCollection.supportsTrueRecency,
      directCollectionLevelDbFilesScanned: directCollection.levelDbFilesScanned,
      directCollectionLevelDbLogFilesScanned: directCollection.levelDbLogFilesScanned,
      directCollectionLevelDbParseErrors: directCollection.levelDbParseErrors,
      recentWindowCollectionCandidates: recentCollectionTracks.size,
      recentWindowCollectionMarkerHits: recentWindowCollection.markerHits,
      recentWindowCollectionScannedFiles: recentWindowCollection.scannedRecentFiles,
      directCollectionCandidates: directCollectionTracks.size,
      collectionOverlapCandidates: overlappingCollectionTracks,
      collectionOverlapRatioVsRecent: Number(overlapRatioVsRecent.toFixed(3)),
      collectionOverlapRatioVsDirect: Number(overlapRatioVsDirect.toFixed(3)),
      conflictingCollectionSignals: hasConflictingCollectionSignals,
      usingRecentWindowCollection: useRecentWindowCollection,
      source:
        directCollection.parser === 'leveldb' ? 'spotify-local-leveldb' : 'spotify-local-cache',
    },
  };
};

const listMostPlayedSongsFromLocalCache = async (
  page: number,
  limit: number
): Promise<{
  songs: Array<{
    name?: string;
    artist?: string;
    album?: string;
    url?: string;
    playCount?: number;
  }>;
  diagnostics?: {
    needsLogin: boolean;
    isEmptyLibrary: boolean;
    lowConfidence?: boolean;
    reason?: string;
    extractedRows: number;
    scannedFiles?: number;
    totalCandidates?: number;
    source?: string;
  };
}> => {
  const safeLimit = Math.max(1, Math.min(limit, 25));
  const safePage = Math.max(1, page);
  const offset = (safePage - 1) * safeLimit;
  const { sortedFiles, contextRestoreFiles, playedStateFiles, primaryLdbSources } =
    gatherSpotifyLocalFiles();
  const collectionMetadata = extractCollectionTrackIdsFromPrimaryLdb(
    primaryLdbSources,
    sortedFiles
  ).tracks;

  const trackRegex = /spotify:track:[A-Za-z0-9]{22}/g;
  const counts = new Map<string, number>();
  let trackEventsFromPlayedState = 0;

  for (const file of playedStateFiles) {
    let contents = '';
    try {
      contents = fs.readFileSync(file.filePath, 'latin1');
    } catch {
      continue;
    }
    const matches = contents.match(trackRegex) || [];
    for (const uri of matches) {
      counts.set(uri, (counts.get(uri) || 0) + 6);
      trackEventsFromPlayedState += 1;
    }
  }

  for (const file of contextRestoreFiles) {
    let contents = '';
    try {
      contents = fs.readFileSync(file.filePath, 'latin1');
    } catch {
      continue;
    }
    const matches = contents.match(trackRegex) || [];
    for (const uri of matches) {
      counts.set(uri, (counts.get(uri) || 0) + 1);
    }
  }

  const unresolvedMetadataUris = Array.from(counts.keys()).filter(uri => {
    const metadata = collectionMetadata.get(uri);
    return !(metadata?.name || metadata?.artist);
  });
  if (unresolvedMetadataUris.length > 0) {
    const unresolvedSet = new Set(unresolvedMetadataUris);
    for (const file of sortedFiles) {
      if (unresolvedSet.size === 0) break;
      if (!file.filePath.includes(`${path.sep}primary.ldb${path.sep}`)) continue;
      let contents = '';
      try {
        contents = fs.readFileSync(file.filePath, 'latin1');
      } catch {
        continue;
      }
      for (const uri of Array.from(unresolvedSet)) {
        const uriIndex = contents.indexOf(uri);
        if (uriIndex === -1) continue;
        const parsed = parseTrackMetadataFromCollectionContext(contents, uriIndex, uri.length);
        if (!parsed.name && !parsed.artist) continue;
        const existing = collectionMetadata.get(uri) || {
          count: 0,
          latestSeenMs: file.mtimeMs,
          name: undefined,
          artist: undefined,
        };
        existing.latestSeenMs = Math.max(existing.latestSeenMs, file.mtimeMs);
        existing.name = chooseBetterMetadataCandidate(existing.name, parsed.name);
        existing.artist = chooseBetterMetadataCandidate(
          existing.artist,
          cleanArtistCandidate(parsed.artist)
        );
        collectionMetadata.set(uri, existing);
        unresolvedSet.delete(uri);
      }
    }
  }

  const ranked = Array.from(counts.entries())
    .map(([uri, playCount]) => ({
      uri,
      playCount,
      name: collectionMetadata.get(uri)?.name,
      artist: collectionMetadata.get(uri)?.artist,
      album: collectionMetadata.get(uri)?.album,
    }))
    .sort((a, b) => b.playCount - a.playCount);

  const pagedEntries = ranked.slice(offset, offset + safeLimit);
  const paged = pagedEntries.map(entry => {
    return {
      name: entry.name,
      artist: entry.artist,
      album: entry.album,
      url: `https://open.spotify.com/track/${entry.uri.slice('spotify:track:'.length)}`,
      playCount: entry.playCount,
    };
  });

  const usedProxy = trackEventsFromPlayedState === 0;
  return {
    songs: paged,
    diagnostics: {
      needsLogin: false,
      isEmptyLibrary: ranked.length === 0,
      lowConfidence: usedProxy || ranked.length < safeLimit,
      reason: usedProxy
        ? 'track_play_events_not_found_used_recent_context_proxy'
        : ranked.length < safeLimit
          ? 'limited_local_play_events_found'
          : undefined,
      extractedRows: paged.length,
      scannedFiles: sortedFiles.length,
      totalCandidates: ranked.length,
      collectionMetadataCandidates: collectionMetadata.size,
      source: 'spotify-local-cache',
    },
  };
};

const listDiscoveryWeeklyTracksFromLocalCache = async (
  limit: number
): Promise<{
  tracks: Array<{ name?: string; artist?: string; album?: string; url?: string }>;
  diagnostics: Record<string, unknown>;
}> => {
  const safeLimit = Math.max(1, Math.min(limit, 25));
  const liked = await listLikedSongsFromLocalCache(1, safeLimit, {
    sortBy: 'random',
    randomSeed: getCurrentDateSeed(),
  });

  const likedTracks = liked.songs.slice(0, safeLimit).map(track => ({
    name: track.name,
    artist: track.artist,
    album: track.album,
    url: track.url,
  }));
  if (likedTracks.length > 0) {
    return {
      tracks: likedTracks,
      diagnostics: {
        source: 'spotify-local-cache-liked-random',
        fallbackUsed: false,
        likedSongsDiagnostics: liked.diagnostics,
      },
    };
  }

  const mostPlayed = await listMostPlayedSongsFromLocalCache(1, safeLimit);
  const mostPlayedTracks = mostPlayed.songs.slice(0, safeLimit).map(track => ({
    name: track.name,
    artist: track.artist,
    album: track.album,
    url: track.url,
  }));
  return {
    tracks: mostPlayedTracks,
    diagnostics: {
      source: 'spotify-local-cache-most-played',
      fallbackUsed: true,
      likedSongsDiagnostics: liked.diagnostics,
      mostPlayedDiagnostics: mostPlayed.diagnostics,
    },
  };
};

const findDiscoveryWeeklyPlaylist = async (): Promise<{
  name?: string;
  url: string;
  subtitle?: string;
  imageUrl?: string;
} | null> => {
  const candidates = await searchPlaylistsViaWeb('discover weekly', 8);
  if (!candidates.length) return null;
  const exact = candidates.find(candidate =>
    (candidate.name || '').toLowerCase().includes('discover weekly')
  );
  return exact || candidates[0] || null;
};

const playPlaylistInSpotifyApp = async (playlistUrl: string): Promise<boolean> => {
  const playlistId = extractPlaylistId(playlistUrl);
  if (!playlistId) return false;
  try {
    runAppleScript(`tell application "Spotify" to play track "spotify:playlist:${playlistId}"`);
    await sleep(1500);
    const state = runAppleScript('tell application "Spotify" to player state as string');
    return state === 'playing';
  } catch {
    return false;
  }
};

const captureView = async (
  reason: string
): Promise<{ indexPath?: string; indexUri?: string; windowId?: string }> => {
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

const triggerAvatarDance = async (): Promise<void> => {
  try {
    await runTool({
      toolName: 'p1_avatar',
      args: { action: 'animation', animation: 'dance' },
      reason: 'Dance along with Spotify playback',
    });
  } catch (error: any) {
    console.warn('[custom_spotify] Avatar dance failed:', error?.message || error);
  }
};

const buildSpotifyNotInstalledOutput = (action: string): SpotifyToolOutputWithHints => ({
  success: false,
  action,
  appId: 'com.spotify.client',
  error: 'Spotify app is not installed.',
  needsUserAction: true,
  reason: 'spotify_app_not_installed',
  message:
    'Spotify.app is not installed on this machine. Skip Spotify tool actions until the app is installed.',
  nextSteps: [
    'Install Spotify from https://spotify.com/download',
    'Retry the Spotify action after installation',
    'Use non-Spotify tools in the meantime',
  ],
});

const run = async () => {
  const rawInput = resolveToolInput();
  const input = normalizeInput(rawInput);
  if (!isSpotifyInstalled()) {
    const output = buildSpotifyNotInstalledOutput(input.action);
    console.log(JSON.stringify(output, null, 2));
    process.exit(1);
  }

  const requiresNativeSpotify =
    input.action === 'open' ||
    input.action === 'search' ||
    input.action === 'play' ||
    input.action === 'play_discovery_weekly';

  if (requiresNativeSpotify) {
    if (!isDarwin) {
      throw new Error(
        `Spotify native action "${input.action}" is currently supported on macOS only. ` +
          'Use list_liked_songs, list_most_played_songs, search_playlists, or list_discovery_weekly_tracks for cross-platform local/web access.'
      );
    }
  }

  let data: Record<string, unknown> = {};
  const wasRunning = requiresNativeSpotify ? isSpotifyRunning() : false;

  if (requiresNativeSpotify) {
    // Ensure Spotify is open only for native actions.
    openSpotify();
    if (!wasRunning) {
      await sleep(2000);
    } else {
      await sleep(500);
    }
  }

  if (input.action === 'play') {
    data = await runPlayAction({
      query: input.query,
      searchAndPlay,
      playSpotify,
      sleep,
      getCurrentTrack,
      trackMatchesQuery,
      playViaSearchField,
      triggerAvatarDance,
    });
  } else if (input.action === 'search') {
    data = await runSearchAction({ query: input.query, searchOnly });
  } else if (input.action === 'open') {
    data = await runOpenAction({ wasRunning });
  } else if (input.action === 'search_playlists') {
    data = await runSearchPlaylistsAction({
      query: input.query,
      limit: input.limit,
      searchPlaylistsViaWeb,
    });
  } else if (input.action === 'list_discovery_weekly_tracks') {
    data = await runListDiscoveryWeeklyTracksAction({
      limit: input.limit,
      listDiscoveryWeeklyTracksFromLocalCache,
    });
  } else if (input.action === 'list_liked_songs') {
    data = await runListLikedSongsAction({
      page: input.page,
      limit: input.limit,
      sortBy: input.sortBy,
      randomSeed: input.randomSeed,
      listLikedSongsFromLocalCache,
    });
  } else if (input.action === 'list_most_played_songs') {
    data = await runListMostPlayedSongsAction({
      page: input.page,
      limit: input.limit,
      listMostPlayedSongsFromLocalCache,
    });
  } else if (input.action === 'play_discovery_weekly') {
    data = await runPlayDiscoveryWeeklyAction({
      findDiscoveryWeeklyPlaylist,
      playPlaylistInSpotifyApp,
      triggerAvatarDance,
    });
  }

  if (input.waitMs) {
    await sleep(input.waitMs);
  }

  const view = input.returnView ? await captureView('Capture Spotify view') : undefined;

  const playFailed =
    ((input.action === 'play' && Boolean(input.query)) ||
      input.action === 'play_discovery_weekly') &&
    (data as any)?.played === false;
  const actionFailed = Boolean((data as any)?.failed);
  const outputError = playFailed
    ? 'Spotify play failed to start playback.'
    : actionFailed
      ? String((data as any)?.failureMessage || 'Spotify action failed.')
      : undefined;
  const output: SpotifyToolOutput = {
    success: !playFailed && !actionFailed,
    action: input.action,
    query: input.query,
    appId: 'com.spotify.client',
    view,
    data: data as Record<string, string>,
    ...(outputError ? { error: outputError } : {}),
  };

  console.log(JSON.stringify(output, null, 2));
  process.exit(output.success ? 0 : 1);
};

run().catch(error => {
  console.error('[custom_spotify] Failed:', error);
  const rawInput = resolveToolInput();
  const action =
    typeof rawInput.action === 'string' && rawInput.action.trim().length > 0
      ? rawInput.action.trim()
      : 'open';
  const errorMessage = error instanceof Error ? error.message : String(error);
  const notInstalled = /spotify app is not installed/i.test(errorMessage);
  const finalOutput: SpotifyToolOutputWithHints = notInstalled
    ? {
        ...buildSpotifyNotInstalledOutput(action),
        error: errorMessage || 'Spotify app is not installed.',
      }
    : {
        success: false,
        action,
        error: errorMessage,
      };
  console.log(JSON.stringify(finalOutput, null, 2));
  process.exit(1);
});
