#!/usr/bin/env -S npx ts-node
import { resolveToolInput } from './shared/args.js';
import { runTool, sleep, unwrapToolResult } from './shared/runtime.js';
const BASE_URL = 'https://www.crunchyroll.com';
const DEFAULT_WAIT_MS = 1200;
const DEFAULT_TV_WAIT_MS = 1200;
const DEFAULT_TV_EPISODE = 5;
const DEFAULT_TV_SEASON = 1;
const DEFAULT_TV_APP_ID = '2595';
const DEFAULT_TV_MEDIA_TYPE = 'episode';
const TV_CRUNCHYROLL_PACKAGE = 'com.crunchyroll.crunchyroid';
const TV_CRUNCHYROLL_ACTIVITY = '.splash.ui.SplashActivity';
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
const normalizeInput = (raw) => {
    const action = (parseString(raw.action) || 'open');
    const allowed = [
        'open',
        'search',
        'play',
        'play_on_tv',
    ];
    if (!allowed.includes(action)) {
        throw new Error(`Unsupported action "${action}".`);
    }
    const waitMs = parseNumber(raw.waitMs);
    const tvWaitMs = parseNumber(raw.tvWaitMs);
    const episodeNumber = parseNumber(raw.episodeNumber);
    const seasonNumber = parseNumber(raw.seasonNumber);
    return {
        action,
        query: parseString(raw.query),
        windowId: parseString(raw.windowId),
        browserType: parseString(raw.browserType),
        displayNumber: parseNumber(raw.displayNumber),
        waitMs: waitMs && waitMs >= 0 ? Math.min(waitMs, 10000) : DEFAULT_WAIT_MS,
        returnView: parseBoolean(raw.returnView) ?? false,
        tvDeviceId: parseString(raw.tvDeviceId),
        tvAppId: parseString(raw.tvAppId) || DEFAULT_TV_APP_ID,
        tvContentId: parseString(raw.tvContentId),
        tvMediaType: parseString(raw.tvMediaType) || DEFAULT_TV_MEDIA_TYPE,
        tvWaitMs: tvWaitMs && tvWaitMs >= 0 ? Math.min(tvWaitMs, 10000) : DEFAULT_TV_WAIT_MS,
        episodeNumber: episodeNumber && episodeNumber > 0 ? Math.round(episodeNumber) : DEFAULT_TV_EPISODE,
        seasonNumber: seasonNumber && seasonNumber > 0 ? Math.round(seasonNumber) : DEFAULT_TV_SEASON,
    };
};
const navigateTo = async (url, input, reason) => {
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
const runBrowserScript = async (windowId, code, reason) => {
    const response = await runTool({
        toolName: 'p1_browser',
        args: { action: 'execute_javascript', windowId, code },
        reason,
    });
    const result = unwrapToolResult(response);
    return result?.result ?? result;
};
const captureView = async (appId, reason) => {
    if (!appId)
        return {};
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
const buildSearchUrl = (query) => {
    const url = new URL(`${BASE_URL}/search`);
    url.searchParams.set('q', query);
    return url.toString();
};
const clickFirstResult = async (windowId) => {
    const script = `(() => {
  const link = document.querySelector('a[href*="/series/"]') || document.querySelector('a[href*="/watch/"]');
  if (!link) {
    return { clicked: false };
  }
  const title = (link.textContent || '').trim();
  link.click();
  return { clicked: true, title };
})()`;
    return runBrowserScript(windowId, script, 'Play Crunchyroll result');
};
const runTvTool = async (args, reason) => {
    const response = await runTool({
        toolName: 'p1_tv',
        args,
        reason,
        timeoutMs: 90000,
    });
    return unwrapToolResult(response) || {};
};
const escapeRegex = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const extractBounds = (xml, matcher) => {
    const match = xml.match(matcher);
    return match?.[1];
};
const boundsCenter = (bounds) => {
    const match = bounds.match(/\[(\d+),(\d+)\]\[(\d+),(\d+)\]/);
    if (!match)
        return null;
    const x1 = Number(match[1]);
    const y1 = Number(match[2]);
    const x2 = Number(match[3]);
    const y2 = Number(match[4]);
    if (![x1, y1, x2, y2].every(Number.isFinite))
        return null;
    return { x: Math.round((x1 + x2) / 2), y: Math.round((y1 + y2) / 2) };
};
const findBoundsByResourceId = (xml, resourceId) => extractBounds(xml, new RegExp(`resource-id="${escapeRegex(resourceId)}"[^>]*bounds="(\\[[^"]+\\])"`));
const findBoundsByContent = (xml, text) => {
    const escaped = escapeRegex(text);
    return extractBounds(xml, new RegExp(`content-desc="[^"]*${escaped}[^"]*"[^>]*bounds="(\\[[^"]+\\])"`));
};
const findBoundsByText = (xml, text) => {
    const escaped = escapeRegex(text);
    return extractBounds(xml, new RegExp(`text="[^"]*${escaped}[^"]*"[^>]*bounds="(\\[[^"]+\\])"`));
};
const tapBounds = async (deviceId, bounds, reason) => {
    const center = boundsCenter(bounds);
    if (!center) {
        throw new Error(`Invalid bounds: ${bounds}`);
    }
    await runTvTool({
        action: 'shell',
        deviceId,
        command: `input tap ${center.x} ${center.y}`,
    }, reason);
};
const playOnTv = async (input) => {
    if (!input.query) {
        throw new Error('query is required for play_on_tv.');
    }
    const steps = [];
    const deviceId = input.tvDeviceId;
    const waitMs = input.tvWaitMs;
    await runTvTool({
        action: 'launch_app',
        deviceId,
        packageName: TV_CRUNCHYROLL_PACKAGE,
        activity: TV_CRUNCHYROLL_ACTIVITY,
    }, 'Launch Crunchyroll on TV');
    steps.push('launch_app: Crunchyroll');
    await sleep(waitMs);
    let dump = await runTvTool({ action: 'uidump', deviceId }, 'Capture TV UI');
    let xml = String(dump.xml || '');
    const profileBounds = findBoundsByResourceId(xml, 'lupinCard_0');
    if (profileBounds) {
        await tapBounds(deviceId, profileBounds, 'Select Crunchyroll profile');
        steps.push('select_profile: lupinCard_0');
        await sleep(waitMs);
        dump = await runTvTool({ action: 'uidump', deviceId }, 'Capture TV UI');
        xml = String(dump.xml || '');
    }
    if (!xml.includes('searchScreen')) {
        const searchBounds = findBoundsByResourceId(xml, 'searchNavDrawer');
        if (searchBounds) {
            await tapBounds(deviceId, searchBounds, 'Open Search');
            steps.push('open_search');
            await sleep(waitMs);
            dump = await runTvTool({ action: 'uidump', deviceId }, 'Capture TV Search UI');
            xml = String(dump.xml || '');
        }
    }
    const searchBarBounds = findBoundsByResourceId(xml, 'searchBarTestTag');
    if (!searchBarBounds) {
        throw new Error('Search bar not found on TV.');
    }
    await tapBounds(deviceId, searchBarBounds, 'Focus search bar');
    await runTvTool({ action: 'type_text', deviceId, text: input.query }, 'Type search query');
    await runTvTool({ action: 'keyevent', deviceId, keycode: 'KEYCODE_ENTER' }, 'Submit search');
    steps.push(`search: ${input.query}`);
    await sleep(waitMs * 2);
    dump = await runTvTool({ action: 'uidump', deviceId }, 'Capture TV search results');
    xml = String(dump.xml || '');
    const showBounds = findBoundsByContent(xml, "JoJo's Bizarre Adventure") ||
        findBoundsByText(xml, "JoJo's Bizarre Adventure");
    if (!showBounds) {
        throw new Error('JoJo show card not found on TV search results.');
    }
    await tapBounds(deviceId, showBounds, 'Open JoJo show');
    steps.push('open_show: JoJo');
    await sleep(waitMs * 2);
    let episodeBounds;
    for (let attempt = 0; attempt < 4; attempt += 1) {
        dump = await runTvTool({ action: 'uidump', deviceId }, 'Capture show details');
        xml = String(dump.xml || '');
        episodeBounds =
            findBoundsByContent(xml, `Episode ${input.episodeNumber}`) ||
                findBoundsByText(xml, `E${input.episodeNumber}`) ||
                findBoundsByContent(xml, `E${input.episodeNumber}`);
        if (episodeBounds) {
            break;
        }
        await runTvTool({
            action: 'shell',
            deviceId,
            command: 'input swipe 1500 900 1500 500 300',
        }, 'Scroll episode list');
        steps.push('scroll_episodes');
        await sleep(waitMs);
    }
    if (!episodeBounds) {
        throw new Error(`Episode ${input.episodeNumber} not found in list.`);
    }
    await tapBounds(deviceId, episodeBounds, `Play episode ${input.episodeNumber}`);
    steps.push(`play_episode: ${input.episodeNumber}`);
    await sleep(waitMs);
    return { steps, deviceId };
};
const playEpisodeOnTv = async (input) => {
    if (!input.tvContentId) {
        throw new Error('tvContentId is required for play_episode_on_tv.');
    }
    const steps = [];
    const deviceId = input.tvDeviceId;
    const isRoku = typeof deviceId === 'string' && deviceId.startsWith('roku:');
    const launchArgs = {
        action: 'launch_app',
        deviceId,
        params: {
            contentId: input.tvContentId,
            mediaType: input.tvMediaType,
        },
    };
    if (isRoku) {
        launchArgs.appId = input.tvAppId;
    }
    else {
        launchArgs.packageName = TV_CRUNCHYROLL_PACKAGE;
        launchArgs.activity = TV_CRUNCHYROLL_ACTIVITY;
    }
    await runTvTool(launchArgs, 'Deep link Crunchyroll episode on TV');
    steps.push(`deep_link: ${input.tvContentId}`);
    return { steps, deviceId };
};
const run = async () => {
    const rawInput = resolveToolInput();
    const input = normalizeInput(rawInput);
    if (input.action === 'play_on_tv') {
        const tvResult = await playOnTv(input);
        const output = {
            success: true,
            action: input.action,
            query: input.query,
            tvDeviceId: tvResult.deviceId,
            tvEpisodeNumber: input.episodeNumber,
            tvSeasonNumber: input.seasonNumber,
            steps: tvResult.steps,
        };
        console.log(JSON.stringify(output, null, 2));
        return;
    }
    // if (input.action === 'play_episode_on_tv') {
    //   const tvResult = await playEpisodeOnTv(input);
    //   const output: CrunchyrollToolOutput = {
    //     success: true,
    //     action: input.action,
    //     // tvDeviceId: tvResult.deviceId,
    //     // tvContentId: input.tvContentId,
    //     // tvMediaType: input.tvMediaType,
    //     // tvEpisodeNumber: input.episodeNumber,
    //     // tvSeasonNumber: input.seasonNumber,
    //     // steps: tvResult.steps,
    //   };
    //   console.log(JSON.stringify(output, null, 2));
    //   return;
    // }
    let targetUrl = BASE_URL;
    if (input.action === 'search' || input.action === 'play') {
        if (!input.query) {
            throw new Error('query is required for search or play actions.');
        }
        targetUrl = buildSearchUrl(input.query);
    }
    const nav = await navigateTo(targetUrl, input, 'Open Crunchyroll');
    if (input.waitMs) {
        await sleep(input.waitMs);
    }
    let data;
    if (input.action === 'play') {
        data = await clickFirstResult(nav.windowId);
    }
    const view = input.returnView ? await captureView(nav.appId, 'Capture Crunchyroll view') : undefined;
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
    };
    console.log(JSON.stringify(output, null, 2));
};
run().catch(error => {
    console.error('[custom_crunchyroll] Failed:', error);
    const output = {
        success: false,
        action: 'open',
        error: error instanceof Error ? error.message : String(error),
    };
    console.log(JSON.stringify(output, null, 2));
    process.exitCode = 1;
});
