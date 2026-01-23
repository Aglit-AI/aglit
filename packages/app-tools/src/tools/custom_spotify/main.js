#!/usr/bin/env -S npx ts-node
import { execSync } from 'child_process';
import { resolveToolInput } from './shared/args.js';
import { runTool, sleep, unwrapToolResult } from './shared/runtime.js';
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
const escapeAppleScriptString = (value) => value.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
const extractTrackId = (url) => {
    if (!url)
        return null;
    const match = url.match(/\/track\/([a-zA-Z0-9]+)/);
    return match ? match[1] : null;
};
const trackMatchesQuery = (track, query) => {
    const tokens = query
        .toLowerCase()
        .split(/\s+/)
        .map(token => token.trim())
        .filter(Boolean);
    if (tokens.length === 0)
        return true;
    const haystack = `${track.name} ${track.artist}`.toLowerCase();
    return tokens.every(token => haystack.includes(token));
};
const playViaSearchField = async (query) => {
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
const normalizeInput = (raw) => {
    const action = (parseString(raw.action) || 'open');
    const allowed = ['open', 'search', 'play'];
    if (!allowed.includes(action)) {
        throw new Error(`Unsupported action "${action}".`);
    }
    const waitMs = parseNumber(raw.waitMs);
    return {
        action,
        query: parseString(raw.query),
        windowId: parseString(raw.windowId),
        browserType: parseString(raw.browserType),
        displayNumber: parseNumber(raw.displayNumber),
        waitMs: waitMs && waitMs >= 0 ? Math.min(waitMs, 10000) : 1000,
        returnView: parseBoolean(raw.returnView) ?? false,
    };
};
/**
 * Run AppleScript and return result
 */
const runAppleScript = (script) => {
    try {
        const result = execSync(`osascript -e '${script.replace(/'/g, "'\"'\"'")}'`, {
            encoding: 'utf-8',
            timeout: 10000,
        });
        return result.trim();
    }
    catch (error) {
        throw new Error(`AppleScript failed: ${error.message}`);
    }
};
/**
 * Check if Spotify app is installed
 */
const isSpotifyInstalled = () => {
    try {
        const result = execSync('mdfind "kMDItemCFBundleIdentifier == com.spotify.client"', {
            encoding: 'utf-8',
            timeout: 5000,
        });
        return result.trim().length > 0;
    }
    catch {
        return false;
    }
};
/**
 * Check if Spotify is running
 */
const isSpotifyRunning = () => {
    try {
        const result = runAppleScript('tell application "System Events" to (name of processes) contains "Spotify"');
        return result === 'true';
    }
    catch {
        return false;
    }
};
/**
 * Open Spotify app
 */
const openSpotify = () => {
    runAppleScript('tell application "Spotify" to activate');
};
/**
 * Play/resume playback
 */
const playSpotify = () => {
    runAppleScript('tell application "Spotify" to play');
};
/**
 * Pause playback
 */
const pauseSpotify = () => {
    runAppleScript('tell application "Spotify" to pause');
};
/**
 * Get current track info
 */
const getCurrentTrack = () => {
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
    }
    catch {
        return { name: '', artist: '', album: '', isPlaying: false };
    }
};
/**
 * Search and play using Spotify URI scheme
 * This opens Spotify's search and plays the first result
 */
const searchAndPlay = async (query) => {
    const spotifyUri = `spotify:search:${encodeURIComponent(query)}`;
    const escapedQuery = escapeAppleScriptString(query);
    try {
        runAppleScript(`tell application "Spotify" to play track "${spotifyUri}"`);
        await sleep(1200);
        const state = runAppleScript('tell application "Spotify" to player state as string');
        if (state === 'playing') {
            return { searched: true, played: true, method: 'applescript-search-uri' };
        }
    }
    catch (error) {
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
    }
    catch (error) {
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
    }
    catch (error) {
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
    }
    catch (error) {
        console.error('Search and play failed:', error.message);
        return { searched: true, played: false, method: 'ui-fallback' };
    }
};
/**
 * Just search without auto-playing
 */
const searchOnly = (query) => {
    const spotifyUri = `spotify:search:${encodeURIComponent(query)}`;
    execSync(`open "${spotifyUri}"`, { timeout: 5000 });
};
const captureView = async (reason) => {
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
    }
    catch {
        return {};
    }
};
const triggerAvatarDance = async () => {
    try {
        await runTool({
            toolName: 'p1_avatar',
            args: { action: 'animation', animation: 'dance' },
            reason: 'Dance along with Spotify playback',
        });
    }
    catch (error) {
        console.warn('[custom_spotify] Avatar dance failed:', error?.message || error);
    }
};
const run = async () => {
    const rawInput = resolveToolInput();
    const input = normalizeInput(rawInput);
    // Check if Spotify is installed
    if (!isSpotifyInstalled()) {
        throw new Error('Spotify app is not installed. Please install Spotify from https://spotify.com/download');
    }
    let data = {};
    const wasRunning = isSpotifyRunning();
    // Always ensure Spotify is open
    openSpotify();
    if (!wasRunning) {
        // Give Spotify time to fully launch
        await sleep(2000);
    }
    else {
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
        }
        else {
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
        const currentTrack = data.currentTrack;
        if (currentTrack?.isPlaying) {
            await triggerAvatarDance();
        }
    }
    else if (input.action === 'search') {
        if (!input.query) {
            throw new Error('query is required for search action.');
        }
        searchOnly(input.query);
        data = {
            searched: true,
            method: 'native-app',
            query: input.query,
        };
    }
    else if (input.action === 'open') {
        data = {
            opened: true,
            method: 'native-app',
            wasAlreadyRunning: wasRunning,
        };
    }
    if (input.waitMs) {
        await sleep(input.waitMs);
    }
    const view = input.returnView ? await captureView('Capture Spotify view') : undefined;
    const playFailed = input.action === 'play' && Boolean(input.query) && data?.played === false;
    const output = {
        success: !playFailed,
        action: input.action,
        query: input.query,
        appId: 'com.spotify.client',
        view,
        data: data,
        ...(playFailed ? { error: 'Spotify play failed to start playback.' } : {}),
    };
    console.log(JSON.stringify(output, null, 2));
};
run().catch(error => {
    console.error('[custom_spotify] Failed:', error);
    const output = {
        success: false,
        action: 'open',
        error: error instanceof Error ? error.message : String(error),
    };
    console.log(JSON.stringify(output, null, 2));
    process.exitCode = 1;
});
