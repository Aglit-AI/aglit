#!/usr/bin/env -S npx tsx
import { resolveToolInput } from './shared/args.js';
import { runTool, sleep, unwrapToolResult } from './shared/runtime.js';
import { execFile } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import { promisify } from 'util';
const BASE_URL = 'https://www.youtube.com';
const DEFAULT_WAIT_MS = 1200;
const BROWSER_SCRIPT_TIMEOUT_MS = 60000;
const CAPTION_FETCH_TIMEOUT_MS = 15000;
const TRANSCRIPT_TIMEOUT_MS = 20000;
const MAX_TRANSCRIPTION_ENTRIES = 20;
const execFileAsync = promisify(execFile);
const findRepoRoot = () => {
    let current = process.cwd();
    while (true) {
        if (fs.existsSync(path.join(current, 'pnpm-workspace.yaml')) ||
            fs.existsSync(path.join(current, '.git'))) {
            return current;
        }
        const parent = path.dirname(current);
        if (parent === current) {
            return process.cwd();
        }
        current = parent;
    }
};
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
const sanitizeJsonString = (text) => {
    return text.replace(/[\x00-\x1F\x7F\u2028\u2029]/g, ' ');
};
const sanitizeTranscriptText = (text) => {
    return sanitizeJsonString(text).replace(/\s+/g, ' ').trim();
};
const safeStringify = (value) => JSON.stringify(value, (_key, val) => (typeof val === 'string' ? sanitizeJsonString(val) : val), 2);
const normalizeInput = (raw) => {
    const action = (parseString(raw.action) || 'open');
    const allowed = ['open', 'search', 'play', 'get_transcription'];
    if (!allowed.includes(action)) {
        throw new Error(`Unsupported action "${action}".`);
    }
    const waitMs = parseNumber(raw.waitMs);
    return {
        action,
        query: parseString(raw.query),
        videoUrl: parseString(raw.videoUrl),
        videoId: parseString(raw.videoId),
        windowId: parseString(raw.windowId),
        browserType: parseString(raw.browserType),
        displayNumber: parseNumber(raw.displayNumber),
        waitMs: waitMs && waitMs >= 0 ? Math.min(waitMs, 10000) : DEFAULT_WAIT_MS,
        returnView: parseBoolean(raw.returnView) ?? false,
    };
};
const navigateTo = async (url, input, reason) => {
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
    }
    catch (error) {
        throw new Error(`Navigation failed: ${error instanceof Error ? error.message : String(error)}`);
    }
};
const runBrowserScript = async (windowId, code, reason) => {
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
        fs.writeFileSync('/tmp/youtube-raw-response.log', JSON.stringify(response, null, 2).substring(0, 5000));
        const result = unwrapToolResult(response);
        console.error(`[runBrowserScript] Unwrapped result:`, JSON.stringify(result).substring(0, 500));
        // Log the unwrapped result
        fs.writeFileSync('/tmp/youtube-unwrapped-result.log', JSON.stringify(result, null, 2).substring(0, 5000));
        // execute_javascript puts the JS return value in returnValue (from _meta) or structuredResponse.result
        const returnVal = result?.returnValue ?? result?.structuredResponse?.result ?? result?.result ?? result;
        console.error(`[runBrowserScript] Return value type:`, typeof returnVal);
        return returnVal;
    }
    catch (error) {
        const msg = error instanceof Error ? error.message : String(error);
        console.error(`[runBrowserScript] Error: ${msg}`);
        throw new Error(`Browser script execution failed: ${msg}`);
    }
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
    const url = new URL(`${BASE_URL}/results`);
    url.searchParams.set('search_query', query);
    return url.toString();
};
const buildVideoUrl = (videoId) => {
    return `${BASE_URL}/watch?v=${videoId}`;
};
const extractVideoId = (urlOrId) => {
    // If it's already a video ID (no slashes or special chars), return as-is
    if (!urlOrId.includes('/') && !urlOrId.includes('?')) {
        return urlOrId;
    }
    // Try to extract from full URL
    try {
        const url = new URL(urlOrId);
        const videoId = url.searchParams.get('v');
        if (videoId)
            return videoId;
        // Try youtu.be short URLs
        if (url.hostname.includes('youtu.be')) {
            return url.pathname.substring(1);
        }
    }
    catch {
        // Not a valid URL, return as-is
    }
    return urlOrId;
};
const clickFirstVideo = async (windowId) => {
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
const formatSeconds = (seconds) => {
    const h = Math.floor(seconds / 3600);
    const m = Math.floor((seconds % 3600) / 60);
    const s = Math.floor(seconds % 60);
    return [h, m, s].map(v => String(v).padStart(2, '0')).join(':');
};
const decodeHtmlEntities = (text) => {
    let decoded = text
        .replace(/&quot;/g, '"')
        .replace(/&apos;/g, "'")
        .replace(/&#39;/g, "'")
        .replace(/&amp;/g, '&')
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&nbsp;/g, ' ');
    decoded = decoded.replace(/&#([0-9]+);/g, (_match, code) => String.fromCharCode(parseInt(code, 10)));
    decoded = decoded.replace(/&#x([0-9A-Fa-f]+);/g, (_match, code) => String.fromCharCode(parseInt(code, 16)));
    return decoded;
};
const parseCaptionXml = (captionText) => {
    const captions = [];
    const textRegex = new RegExp('<text[^>]*start="([^"]*)"[^>]*>([\\s\\S]*?)<\\/text>', 'gi');
    let match;
    while ((match = textRegex.exec(captionText)) !== null) {
        const startSeconds = parseFloat(match[1]);
        if (!Number.isFinite(startSeconds))
            continue;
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
const parseCaptionJson = (captionText) => {
    const parsed = JSON.parse(captionText);
    const events = Array.isArray(parsed?.events) ? parsed.events : [];
    const captions = [];
    for (const event of events) {
        const startMs = event?.tStartMs;
        if (typeof startMs !== 'number') {
            continue;
        }
        const segments = Array.isArray(event?.segs) ? event.segs : [];
        const text = segments
            .map((seg) => seg?.utf8 ?? '')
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
const fetchWithTimeout = async (url, timeoutMs) => {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), timeoutMs);
    try {
        const response = await fetch(url, { signal: controller.signal });
        return response;
    }
    finally {
        clearTimeout(timeoutId);
    }
};
const extractCaptionMetadata = async (windowId) => {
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
    const scriptResult = (result && typeof result === 'object' ? result : null);
    if (!scriptResult) {
        return { _debug: { error: 'No metadata returned from browser script.' } };
    }
    return scriptResult;
};
const fetchCaptionTracksFromApi = async (apiKey, videoId) => {
    const response = await fetchWithTimeout(`https://www.youtube.com/youtubei/v1/player?key=${apiKey}`, CAPTION_FETCH_TIMEOUT_MS);
    if (!response.ok) {
        throw new Error(`API failed: ${response.status}`);
    }
    const playerResponse = await response.json();
    return playerResponse?.captions?.playerCaptionsTracklistRenderer?.captionTracks ?? null;
};
const fetchTranscriptViaPython = async (videoId, language = 'en') => {
    const scriptPath = path.join(process.cwd(), 'get_transcript.py');
    const repoRoot = findRepoRoot();
    const defaultPythonPath = path.join(repoRoot, '.venv', 'bin', 'python3');
    const pythonPath = process.env.AGLIT_YOUTUBE_PYTHON ??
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
        return parsed.captions;
    }
    catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (message.includes('No module named') && message.includes('youtube_transcript_api')) {
            throw new Error('Missing youtube-transcript-api. Run: python3 -m pip install youtube-transcript-api');
        }
        throw error;
    }
};
const fetchCaptionTextInBrowser = async (windowId, captionUrl) => {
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
    const record = result;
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
const extractTranscription = async (windowId) => {
    const debugInfo = { stage: 'starting_extraction' };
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
            }
            catch (error) {
                debugInfo.innertubeError = error instanceof Error ? error.message : String(error);
            }
        }
        if (!captionTracks?.length) {
            debugInfo.stage = 'no_caption_tracks';
            return { _debug: debugInfo };
        }
        debugInfo.captionTracksFound = captionTracks.length;
        debugInfo.captionTrackSummary = captionTracks.map((track) => ({
            languageCode: track.languageCode ?? null,
            kind: track.kind ?? null,
            name: track.name?.simpleText ?? null,
        }));
        fs.writeFileSync('/tmp/youtube-caption-tracks.log', JSON.stringify(captionTracks, null, 2));
        const selectedTrack = captionTracks.find((track) => track.languageCode ? track.languageCode.startsWith('en') && track.kind !== 'asr' : false) ??
            captionTracks.find((track) => track.languageCode ? track.languageCode.startsWith('en') : false) ??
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
        fs.writeFileSync('/tmp/youtube-caption-response.log', captionText.substring(0, 5000));
        if (!captionText.trim() && !captionUrl.includes('fmt=')) {
            debugInfo.captionRetry = 'fmt_json3';
            const retryUrl = `${captionUrl}&fmt=json3`;
            const retryResponse = await fetchWithTimeout(retryUrl, CAPTION_FETCH_TIMEOUT_MS);
            debugInfo.captionRetryStatus = retryResponse.status;
            if (retryResponse.ok) {
                const retryText = await retryResponse.text();
                if (retryText.trim()) {
                    captionText = retryText;
                    fs.writeFileSync('/tmp/youtube-caption-response.log', retryText.substring(0, 5000));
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
                }
                catch (error) {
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
                    fs.writeFileSync('/tmp/youtube-caption-response.log', browserResult.text.substring(0, 5000));
                    captions = parseCaptionXml(browserResult.text);
                    if (!captions.length) {
                        const trimmed = browserResult.text.trim();
                        if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
                            try {
                                captions = parseCaptionJson(trimmed);
                                debugInfo.captionFormat = 'json';
                            }
                            catch (error) {
                                debugInfo.captionJsonError = error instanceof Error ? error.message : String(error);
                            }
                        }
                    }
                }
            }
            catch (error) {
                debugInfo.captionFallbackError = error instanceof Error ? error.message : String(error);
            }
        }
        debugInfo.stage = 'captions_parsed';
        debugInfo.captionsParsed = captions.length;
        if (captions.length > 0) {
            return captions;
        }
        return { _debug: debugInfo };
    }
    catch (error) {
        debugInfo.stage = 'extraction_failed';
        debugInfo.extractionError = error instanceof Error ? error.message : String(error);
        return { _debug: debugInfo };
    }
    finally {
        fs.writeFileSync('/tmp/youtube-extraction-debug.log', JSON.stringify(debugInfo, null, 2));
    }
};
const run = async () => {
    const rawInput = resolveToolInput();
    const input = normalizeInput(rawInput);
    let targetUrl = BASE_URL;
    if (input.action === 'get_transcription') {
        // For transcription, support direct URL or videoId
        if (input.videoUrl) {
            targetUrl = input.videoUrl;
        }
        else if (input.videoId) {
            targetUrl = buildVideoUrl(input.videoId);
        }
        else if (input.query) {
            targetUrl = buildSearchUrl(input.query);
        }
        else {
            throw new Error('get_transcription requires either videoUrl, videoId, or query parameter.');
        }
    }
    else if (input.action === 'search' || input.action === 'play') {
        if (!input.query) {
            throw new Error('query is required for search or play actions.');
        }
        targetUrl = buildSearchUrl(input.query);
    }
    const nav = await navigateTo(targetUrl, input, 'Open YouTube');
    if (input.waitMs) {
        await sleep(input.waitMs);
    }
    let data;
    if (input.action === 'play') {
        data = await clickFirstVideo(nav.windowId);
    }
    else if (input.action === 'get_transcription') {
        try {
            let transcription = [];
            let transcriptionTotal = 0;
            let transcriptionPath;
            const debugInfo = {
                stage: 'starting_transcript_api',
            };
            if (input.query) {
                await clickFirstVideo(nav.windowId);
                await sleep(1200);
            }
            const currentUrl = input.videoUrl
                ? input.videoUrl
                : await runBrowserScript(nav.windowId, '(() => window.location.href)()', 'Read YouTube URL');
            const resolvedVideoId = input.videoId ?? (currentUrl ? extractVideoId(String(currentUrl)) : undefined);
            if (!resolvedVideoId) {
                throw new Error('Unable to resolve videoId for transcript fetch.');
            }
            transcription = await fetchTranscriptViaPython(resolvedVideoId);
            transcription = transcription.map(entry => ({
                ...entry,
                text: sanitizeTranscriptText(entry.text),
            }));
            transcriptionTotal = transcription.length;
            if (transcriptionTotal > MAX_TRANSCRIPTION_ENTRIES) {
                transcriptionPath = '/tmp/youtube-transcription.json';
                fs.writeFileSync(transcriptionPath, safeStringify(transcription));
                transcription = transcription.slice(0, MAX_TRANSCRIPTION_ENTRIES);
            }
            debugInfo.stage = 'transcript_api_completed';
            debugInfo.transcriptionCount = transcription.length;
            debugInfo.transcriptionTotal = transcriptionTotal;
            // Use the page title from navigation as video title (it usually contains the video title)
            const pageTitle = nav.title || 'Unknown Title';
            // Extract just the video title from page title if it includes " - YouTube"
            let videoTitle = pageTitle;
            if (pageTitle && pageTitle.includes(' - YouTube')) {
                videoTitle = pageTitle.split(' - YouTube')[0];
            }
            data = {
                title: videoTitle,
                transcription: transcription.length > 0 ? transcription : undefined,
                transcriptionTotal: transcriptionTotal || undefined,
                transcriptionTruncated: transcriptionTotal > MAX_TRANSCRIPTION_ENTRIES ? true : undefined,
                transcriptionPath,
                _debug: debugInfo,
            };
        }
        catch (error) {
            throw new Error(`Failed to extract transcription: ${error instanceof Error ? error.message : String(error)}`);
        }
    }
    const view = input.returnView ? await captureView(nav.appId, 'Capture YouTube view') : undefined;
    // Log debug info to file for debugging
    if (input.action === 'get_transcription' && data) {
        fs.writeFileSync('/tmp/youtube-extraction.log', JSON.stringify({
            transcriptionLength: data?.transcription?.length || 0,
            debugInfo: data?._debug,
            fullData: data,
        }, null, 2));
    }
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
    const outputText = safeStringify(output);
    fs.writeFileSync('/tmp/youtube-tool-output.json', outputText);
    console.log(outputText);
    process.exit(0);
};
run().catch(error => {
    // Don't log to console.error as it can corrupt output
    const errorMessage = error instanceof Error ? error.message : String(error);
    const errorStack = error instanceof Error && error.stack ? error.stack : '';
    const output = {
        success: false,
        action: 'open',
        error: errorMessage,
        data: {
            _debug: {
                error: errorMessage,
                errorStack: errorStack.substring(0, 500),
                errorType: error?.constructor?.name,
            },
        },
    };
    const outputText = safeStringify(output);
    fs.writeFileSync('/tmp/youtube-tool-output.json', outputText);
    console.log(outputText);
    process.exit(1);
});
// Also catch unhandled promise rejections
process.on('unhandledRejection', reason => {
    const output = {
        success: false,
        action: 'open',
        error: `Unhandled rejection: ${reason instanceof Error ? reason.message : String(reason)}`,
    };
    const outputText = safeStringify(output);
    fs.writeFileSync('/tmp/youtube-tool-output.json', outputText);
    console.log(outputText);
    process.exit(1);
});
