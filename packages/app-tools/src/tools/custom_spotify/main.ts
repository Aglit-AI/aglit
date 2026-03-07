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
  ];
  if (!allowed.includes(action)) {
    throw new Error(`Unsupported action "${action}".`);
  }

  const waitMs = parseNumber(raw.waitMs);
  const limit = parseNumber(raw.limit);

  return {
    action,
    query: parseString(raw.query),
    limit: limit && limit > 0 ? Math.min(Math.floor(limit), 25) : 5,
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

const navigateSpotifyWeb = async (url: string): Promise<string | undefined> => {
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
  return typeof result.windowId === 'string' ? result.windowId : undefined;
};

const executeSpotifyPageScript = async (windowId: string, code: string): Promise<unknown> => {
  const response = await runTool({
    toolName: 'p1_browser',
    args: {
      action: 'execute_javascript',
      windowId,
      code,
    },
    reason: 'Extract structured Spotify metadata from page',
  });
  const result = unwrapToolResult(response) || {};
  if (Object.prototype.hasOwnProperty.call(result, 'result')) {
    return (result as Record<string, unknown>).result;
  }
  return result;
};

const searchPlaylistsViaWeb = async (
  query: string,
  limit: number
): Promise<Array<{ name?: string; url: string; subtitle?: string; imageUrl?: string }>> => {
  const windowId = await navigateSpotifyWeb(
    `https://open.spotify.com/search/${encodeURIComponent(query)}/playlists`
  );
  if (!windowId) return [];
  await sleep(2200);

  const extracted = await executeSpotifyPageScript(
    windowId,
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
})()`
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

const listPlaylistTracksViaWeb = async (
  playlistUrl: string,
  limit: number
): Promise<Array<{ name?: string; artist?: string; url?: string }>> => {
  const windowId = await navigateSpotifyWeb(playlistUrl);
  if (!windowId) return [];
  await sleep(2200);

  const extracted = await executeSpotifyPageScript(
    windowId,
    `(() => {
  const maxItems = ${Math.max(1, Math.min(limit, 25))};
  const rows = Array.from(document.querySelectorAll('[data-testid="tracklist-row"]'));
  const tracks = [];
  for (const row of rows) {
    const titleAnchor =
      row.querySelector('a[href*="/track/"]') ||
      row.querySelector('[data-testid="internal-track-link"]');
    const artistAnchor =
      row.querySelector('a[href*="/artist/"]') ||
      row.querySelector('[data-testid="track-row-artist-name-link"]');
    const hrefRaw = titleAnchor?.getAttribute('href') || '';
    tracks.push({
      name: (titleAnchor?.textContent || '').trim() || undefined,
      artist: (artistAnchor?.textContent || '').trim() || undefined,
      url: hrefRaw
        ? (hrefRaw.startsWith('http') ? hrefRaw : 'https://open.spotify.com' + hrefRaw)
        : undefined,
    });
    if (tracks.length >= maxItems) break;
  }
  return tracks;
})()`
  );

  return Array.isArray(extracted)
    ? extracted.map(item => {
        const row = item as Record<string, unknown>;
        return {
          name: typeof row.name === 'string' ? row.name : undefined,
          artist: typeof row.artist === 'string' ? row.artist : undefined,
          url: typeof row.url === 'string' ? row.url : undefined,
        };
      })
    : [];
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

const run = async () => {
  const rawInput = resolveToolInput();
  const input = normalizeInput(rawInput);

  // Check if Spotify is installed
  if (!isSpotifyInstalled()) {
    throw new Error(
      'Spotify app is not installed. Please install Spotify from https://spotify.com/download'
    );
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
    data.matchedQuery = trackMatchesQuery(track, input.query ?? '');

    if (input.query && data.matchedQuery === false) {
      const retry = await playViaSearchField(input.query);
      data.playMethod = retry.method;
      data.played = retry.played;
      const retryTrack = getCurrentTrack();
      data.currentTrack = retryTrack;
      data.matchedQuery = trackMatchesQuery(retryTrack, input.query);
    }

    const currentTrack = data.currentTrack as { isPlaying?: boolean } | undefined;
    if (currentTrack?.isPlaying) {
      await triggerAvatarDance();
    }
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
  } else if (input.action === 'search_playlists') {
    if (!input.query) {
      throw new Error('query is required for search_playlists action.');
    }
    const playlists = await searchPlaylistsViaWeb(input.query, input.limit);
    data = {
      searched: true,
      method: 'spotify-web-playlists',
      query: input.query,
      playlistCount: playlists.length,
      playlistsJson: JSON.stringify(playlists),
    };
  } else if (input.action === 'list_discovery_weekly_tracks') {
    const playlist = await findDiscoveryWeeklyPlaylist();
    if (!playlist) {
      data = {
        foundDiscoveryWeekly: false,
        method: 'spotify-web-playlists',
        trackCount: 0,
        tracksJson: '[]',
      };
    } else {
      const tracks = await listPlaylistTracksViaWeb(playlist.url, input.limit);
      data = {
        foundDiscoveryWeekly: true,
        method: 'spotify-web-playlists',
        playlistUrl: playlist.url,
        playlistName: playlist.name || 'Discover Weekly',
        playlistImageUrl: playlist.imageUrl,
        trackCount: tracks.length,
        tracksJson: JSON.stringify(tracks),
      };
    }
  } else if (input.action === 'play_discovery_weekly') {
    const playlist = await findDiscoveryWeeklyPlaylist();
    if (!playlist) {
      data = {
        foundDiscoveryWeekly: false,
        played: false,
        method: 'spotify-web-playlists',
      };
    } else {
      const played = await playPlaylistInSpotifyApp(playlist.url);
      data = {
        foundDiscoveryWeekly: true,
        played,
        method: 'native-app-playlist',
        playlistUrl: playlist.url,
        playlistName: playlist.name || 'Discover Weekly',
        playlistImageUrl: playlist.imageUrl,
      };
      if (played) {
        await triggerAvatarDance();
      }
    }
  }

  if (input.waitMs) {
    await sleep(input.waitMs);
  }

  const view = input.returnView ? await captureView('Capture Spotify view') : undefined;

  const playFailed =
    ((input.action === 'play' && Boolean(input.query)) ||
      input.action === 'play_discovery_weekly') &&
    (data as any)?.played === false;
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
  process.exit(output.success ? 0 : 1);
};

run().catch(error => {
  console.error('[custom_spotify] Failed:', error);
  const output: SpotifyToolOutput = {
    success: false,
    action: 'open',
    error: error instanceof Error ? error.message : String(error),
  };
  console.log(JSON.stringify(output, null, 2));
  process.exit(1);
});
