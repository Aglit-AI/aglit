#!/usr/bin/env -S npx tsx
import { resolveToolInput } from './shared/args.js';
import { runTool, sleep, unwrapToolResult } from './shared/runtime.js';
import * as fs from 'fs';
const BASE_URL = 'https://www.youtube.com';
const DEFAULT_WAIT_MS = 1200;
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
            args: { action: 'execute_javascript', windowId, code },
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
const extractTranscription = async (windowId) => {
    // Use natural async/await syntax - will be automatically transformed to polling by execute-javascript
    // Strategy: First try to use ytInitialPlayerResponse (already in page), fallback to Innertube API
    const script = `
(async () => {
  let debug = { method: 'unknown' };

  const decodeHtmlEntities = (text) => {
    let decoded = text
      .replace(/&quot;/g, '"')
      .replace(/&apos;/g, "'")
      .replace(/&#39;/g, "'")
      .replace(/&amp;/g, '&')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&nbsp;/g, ' ');
    decoded = decoded.replace(/&#([0-9]+);/g, (match, code) => {
      return String.fromCharCode(parseInt(code, 10));
    });
    decoded = decoded.replace(/&#x([0-9A-Fa-f]+);/g, (match, code) => {
      return String.fromCharCode(parseInt(code, 16));
    });
    return decoded;
  };

  const parseCaptionXml = (captionText) => {
    const captions = [];
    const textRegex = /<text[^>]*start="([^"]*)"[^>]*>([\\s\\S]*?)<\\/text>/gi;
    let match;

    while ((match = textRegex.exec(captionText)) !== null) {
      const startSeconds = parseFloat(match[1]);
      if (!Number.isFinite(startSeconds)) continue;

      let text = match[2]?.trim();
      if (text) {
        text = decodeHtmlEntities(text).replace(/\\n/g, ' ').trim();
        if (text) {
          const h = Math.floor(startSeconds / 3600);
          const m = Math.floor((startSeconds % 3600) / 60);
          const s = Math.floor(startSeconds % 60);
          const timestamp = [h, m, s].map(v => String(v).padStart(2, '0')).join(':');
          captions.push({ timestamp, text });
        }
      }
    }
    return captions;
  };

  const extractCaptions = async () => {
    try {
      // Method 1: Try to get caption tracks from ytInitialPlayerResponse (already in page)
      debug.method = 'ytInitialPlayerResponse';
      let captionTracks = null;

      if (typeof ytInitialPlayerResponse !== 'undefined' && ytInitialPlayerResponse?.captions) {
        captionTracks = ytInitialPlayerResponse?.captions?.playerCaptionsTracklistRenderer?.captionTracks;
        debug.foundYtInitialPlayerResponse = true;
      }

      // Method 2: Try to extract from page HTML if ytInitialPlayerResponse not available
      if (!captionTracks?.length) {
        debug.method = 'html-extraction';
        const pageHtml = document.documentElement.innerHTML;
        const playerResponseMatch = pageHtml.match(/ytInitialPlayerResponse\\s*=\\s*(\\{.+?\\});/);
        if (playerResponseMatch?.[1]) {
          try {
            const parsed = JSON.parse(playerResponseMatch[1]);
            captionTracks = parsed?.captions?.playerCaptionsTracklistRenderer?.captionTracks;
            debug.parsedFromHtml = true;
          } catch (e) {
            debug.htmlParseError = e.message;
          }
        }
      }

      // Method 3: Fall back to Innertube API if still no tracks
      if (!captionTracks?.length) {
        debug.method = 'innertube-api';

        const pageHtml = document.documentElement.innerHTML;
        const apiKeyMatch = pageHtml.match(/"INNERTUBE_API_KEY":"([a-zA-Z0-9_-]+)"/);
        if (!apiKeyMatch?.[1]) {
          return { captions: [], _debug: { ...debug, error: 'No INNERTUBE_API_KEY found' } };
        }

        const apiKey = apiKeyMatch[1];
        const videoIdMatch = window.location.href.match(/[?&]v=([a-zA-Z0-9_-]{11})/);
        if (!videoIdMatch?.[1]) {
          return { captions: [], _debug: { ...debug, error: 'Could not extract video ID' } };
        }

        const videoId = videoIdMatch[1];
        debug.videoId = videoId;

        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), 10000);

        const response = await fetch('https://www.youtube.com/youtubei/v1/player?key=' + apiKey, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          signal: controller.signal,
          body: JSON.stringify({
            context: { client: { clientName: 'WEB', clientVersion: '2.20241230.00.00', hl: 'en' } },
            videoId: videoId
          })
        });
        clearTimeout(timeoutId);

        if (!response.ok) {
          return { captions: [], _debug: { ...debug, error: 'API failed: ' + response.status } };
        }

        const playerResponse = await response.json();
        captionTracks = playerResponse?.captions?.playerCaptionsTracklistRenderer?.captionTracks;
        debug.apiCallSuccess = true;
      }

      if (!captionTracks?.length) {
        return { captions: [], _debug: { ...debug, error: 'No caption tracks available', noCaptions: true } };
      }

      debug.captionTracksFound = captionTracks.length;

      // Prefer English captions, fall back to first available
      let selectedTrack = captionTracks.find(t => t.languageCode === 'en' || t.languageCode?.startsWith('en'));
      if (!selectedTrack) selectedTrack = captionTracks[0];

      debug.selectedLanguage = selectedTrack.languageCode;
      const captionUrl = selectedTrack.baseUrl;

      const captionResponse = await fetch(captionUrl);
      if (!captionResponse.ok) {
        return { captions: [], _debug: { ...debug, error: 'Caption fetch failed: ' + captionResponse.status } };
      }

      const captionText = await captionResponse.text();
      debug.captionDataReceived = true;

      const captions = parseCaptionXml(captionText);
      debug.captionsParsed = captions.length;

      return { captions, _debug: debug };

    } catch (error) {
      return {
        captions: [],
        _debug: {
          ...debug,
          error: error instanceof Error ? error.message : String(error),
          errorType: error?.constructor?.name
        }
      };
    }
  };

  return await extractCaptions();
})();
  `;
    const result = await runBrowserScript(windowId, script, 'Extract YouTube captions using Innertube API');
    // The browser tool returns a complex response object with the JavaScript result embedded somewhere
    // Try to find the actual return value from the IIFE
    let scriptResult = null;
    if (result && typeof result === 'object') {
        // Try direct properties first
        if (result._debug !== undefined || result.captions !== undefined) {
            scriptResult = result;
        }
        // Try structuredResponse
        else if (result.structuredResponse && (result.structuredResponse._debug !== undefined || result.structuredResponse.captions !== undefined)) {
            scriptResult = result.structuredResponse;
        }
        // Try returnValue
        else if (result.returnValue && typeof result.returnValue === 'object') {
            scriptResult = result.returnValue;
        }
        // Check _meta which sometimes contains the script response
        else if (result._meta && (result._meta._debug !== undefined || result._meta.captions !== undefined)) {
            scriptResult = result._meta;
        }
    }
    const captions = scriptResult?.captions;
    const debugInfo = scriptResult?._debug;
    // Log what we found
    fs.writeFileSync('/tmp/youtube-extraction-debug.log', JSON.stringify({
        found: !!scriptResult,
        scriptResultKeys: scriptResult ? Object.keys(scriptResult) : null,
        scriptResultType: scriptResult ? typeof scriptResult : null,
        hasCaptions: Array.isArray(captions),
        captionCount: captions?.length || 0,
        hasDebug: !!debugInfo,
        debugMethod: debugInfo?.method,
        debugKeys: debugInfo ? Object.keys(debugInfo).slice(0, 15) : null,
        fullScriptResult: JSON.stringify(scriptResult).substring(0, 500)
    }, null, 2));
    // If captions were extracted from the browser via Innertube API, return them
    if (Array.isArray(captions) && captions.length > 0) {
        return captions;
    }
    // Return debug info if no captions found
    if (debugInfo) {
        return { _debug: debugInfo };
    }
    return [];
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
            // Skip the wait - navigation already waited, and we'll use shorter timeout
            // Immediately try to extract captions
            // Extract captions - skip debug script to save time
            let transcription = [];
            let debugInfo = {
                stage: 'starting_extraction'
            };
            try {
                const extractionResult = await extractTranscription(nav.windowId);
                // Check what we got back
                if (Array.isArray(extractionResult)) {
                    transcription = extractionResult;
                }
                else if (extractionResult && typeof extractionResult === 'object' && '_debug' in extractionResult) {
                    // Got debug info from extraction script
                    debugInfo.extraction = extractionResult._debug;
                    transcription = [];
                }
                else {
                    // Unknown format
                    debugInfo.extractionResult = typeof extractionResult;
                }
                debugInfo.stage = 'extraction_completed';
                debugInfo.transcriptionCount = transcription.length;
            }
            catch (e) {
                // Log error for debugging
                debugInfo.extractionError = e instanceof Error ? e.message : String(e);
                debugInfo.stage = 'extraction_failed';
            }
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
            fullData: data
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
    console.log(JSON.stringify(output, null, 2));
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
            }
        },
    };
    console.log(JSON.stringify(output, null, 2));
    process.exit(1);
});
// Also catch unhandled promise rejections
process.on('unhandledRejection', (reason) => {
    const output = {
        success: false,
        action: 'open',
        error: `Unhandled rejection: ${reason instanceof Error ? reason.message : String(reason)}`,
    };
    console.log(JSON.stringify(output, null, 2));
    process.exit(1);
});
