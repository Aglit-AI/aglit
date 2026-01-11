#!/usr/bin/env -S npx ts-node
import type { YoutubeToolInput, YoutubeToolOutput } from './shared/action-tool-types.js';
import { resolveToolInput } from './shared/args.js';
import { runTool, sleep, unwrapToolResult } from './shared/runtime.js';
import * as fs from 'fs';

type YoutubeAction = YoutubeToolInput['action'];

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

type NormalizedInput = YoutubeToolInput & {
  action: YoutubeAction;
  waitMs: number;
  returnView: boolean;
  videoUrl?: string;
  videoId?: string;
};

const normalizeInput = (raw: Record<string, unknown>): NormalizedInput => {
  const action = (parseString(raw.action) || 'open') as YoutubeAction;
  const allowed: YoutubeAction[] = ['open', 'search', 'play', 'get_transcription'];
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
    browserType: parseString(raw.browserType) as YoutubeToolInput['browserType'],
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
      args: { action: 'execute_javascript', windowId, code },
      reason,
    });
    console.error(`[runBrowserScript] Response received`);
    const result = unwrapToolResult(response);
    console.error(`[runBrowserScript] Unwrapped result:`, JSON.stringify(result).substring(0, 200));
    return result?.result ?? result;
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

const formatSeconds = (seconds: number): string => {
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = Math.floor(seconds % 60);
  return [h, m, s].map(v => String(v).padStart(2, '0')).join(':');
};

const extractTranscription = async (windowId: string): Promise<CaptionEntry[] | { _debug: any }> => {
  // Use natural async/await syntax - will be automatically transformed to polling by execute-javascript
  const script = `
(async () => {
  let debug = { method: 'innertube-api' };

  const decodeHtmlEntities = (text) => {
    let decoded = text
      .replace(/&quot;/g, '"')
      .replace(/&apos;/g, "'")
      .replace(/&#39;/g, "'")
      .replace(/&amp;/g, '&')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&nbsp;/g, ' ');
    decoded = decoded.replace(/&#+([0-9]+);/g, (match, code) => {
      return String.fromCharCode(parseInt(code, 10));
    });
    decoded = decoded.replace(/&#x([0-9A-Fa-f]+);/g, (match, code) => {
      return String.fromCharCode(parseInt(code, 16));
    });
    return decoded;
  };

  const extractCaptions = async () => {
    try {
      // Step 1: Find the API key in page HTML
      const pageHtml = document.documentElement.innerHTML;
      const apiKeyMatch = pageHtml.match(/"INNERTUBE_API_KEY":"([a-zA-Z0-9_-]+)"/);

      if (!apiKeyMatch?.[1]) {
        return { captions: [], _debug: { ...debug, error: 'No INNERTUBE_API_KEY found', pageLength: pageHtml.length } };
      }

      const apiKey = apiKeyMatch[1];
      debug.apiKeyFound = true;

      // Step 2: Extract video ID from current URL
      const currentUrl = window.location.href;
      debug.currentUrl = currentUrl;
      const videoIdMatch = currentUrl.match(/(?:youtube\\.com\\/watch\\?v=|youtu\\.be\\/)([a-zA-Z0-9_-]{11})/);

      if (!videoIdMatch?.[1]) {
        return { captions: [], _debug: { ...debug, error: 'Could not extract video ID from URL' } };
      }

      const videoId = videoIdMatch[1];
      debug.videoId = videoId;

      // Step 3: Call Innertube API to get player response
      const url = 'https://www.youtube.com/youtubei/v1/player?key=' + apiKey;
      let response;
      try {
        response = await fetch(url, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'User-Agent': 'Mozilla/5.0'
          },
          body: JSON.stringify({
            context: {
              client: {
                clientName: 'WEB',
                clientVersion: '2.20250101.00.00'
              }
            },
            videoId: videoId
          })
        });
      } catch (fetchErr) {
        return { captions: [], _debug: { ...debug, error: 'Fetch error: ' + (fetchErr instanceof Error ? fetchErr.message : String(fetchErr)), fetchErrorType: typeof fetchErr } };
      }

      if (!response.ok) {
        const responseText = await response.text().catch(() => '');
        return { captions: [], _debug: { ...debug, error: 'Innertube API failed: ' + response.status, responseText: responseText.substring(0, 200) } };
      }

      const playerResponse = await response.json();
      debug.apiCallSuccess = true;

      // Step 4: Extract caption tracks
      const captionTracks = playerResponse?.captions?.playerCaptionsTracklistRenderer?.captionTracks;

      if (!captionTracks?.length) {
        return { captions: [], _debug: { ...debug, error: 'No caption tracks found', hasCaption: !!playerResponse?.captions } };
      }

      debug.captionTracksFound = captionTracks.length;

      // Step 5: Fetch the caption XML/VTT data
      const captionUrl = captionTracks[0].baseUrl;
      const captionResponse = await fetch(captionUrl);

      if (!captionResponse.ok) {
        return { captions: [], _debug: { ...debug, error: 'Caption fetch failed: ' + captionResponse.status } };
      }

      const captionText = await captionResponse.text();
      debug.captionDataReceived = true;

      // Step 6: Parse XML captions into timestamp + text format
      const captions = [];
      const textRegex = /<text[^>]*start="([^"]*)"[^>]*>([^<]*)<\\/text>/gi;
      let match;

      while ((match = textRegex.exec(captionText)) !== null) {
        const startSeconds = parseFloat(match[1]);
        if (!Number.isFinite(startSeconds)) continue;

        const startMs = startSeconds * 1000;
        let text = match[2]?.trim();

        if (text) {
          text = decodeHtmlEntities(text);
          const h = Math.floor(startMs / 3600000);
          const m = Math.floor((startMs % 3600000) / 60000);
          const s = Math.floor((startMs % 60000) / 1000);
          const timestamp = [h, m, s].map(v => String(v).padStart(2, '0')).join(':');
          captions.push({ timestamp, text });
        }
      }

      debug.captionsParsed = captions.length;
      return { captions, _debug: debug };

    } catch (error) {
      return {
        captions: [],
        _debug: {
          ...debug,
          error: error instanceof Error ? error.message : String(error),
          errorType: error?.constructor?.name,
          errorStack: error instanceof Error ? error.stack?.substring(0, 200) : undefined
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
    return { _debug: debugInfo } as any;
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
    } else if (input.videoId) {
      targetUrl = buildVideoUrl(input.videoId);
    } else if (input.query) {
      targetUrl = buildSearchUrl(input.query);
    } else {
      throw new Error('get_transcription requires either videoUrl, videoId, or query parameter.');
    }
  } else if (input.action === 'search' || input.action === 'play') {
    if (!input.query) {
      throw new Error('query is required for search or play actions.');
    }
    targetUrl = buildSearchUrl(input.query);
  }

  const nav = await navigateTo(targetUrl, input, 'Open YouTube');

  if (input.waitMs) {
    await sleep(input.waitMs);
  }

  let data: YoutubeToolOutput['data'] | undefined;
  if (input.action === 'play') {
    data = await clickFirstVideo(nav.windowId);
  } else if (input.action === 'get_transcription') {
    try {
      // Skip the wait - navigation already waited, and we'll use shorter timeout
      // Immediately try to extract captions

      // Extract captions - skip debug script to save time
      let transcription: CaptionEntry[] = [];
      let debugInfo: any = {
        stage: 'starting_extraction'
      };
      try {
        const extractionResult = await extractTranscription(nav.windowId);

        // Check what we got back
        if (Array.isArray(extractionResult)) {
          transcription = extractionResult;
        } else if (extractionResult && typeof extractionResult === 'object' && '_debug' in extractionResult) {
          // Got debug info from extraction script
          debugInfo.extraction = (extractionResult as any)._debug;
          transcription = [];
        } else {
          // Unknown format
          debugInfo.extractionResult = typeof extractionResult;
        }

        debugInfo.stage = 'extraction_completed';
        debugInfo.transcriptionCount = transcription.length;
      } catch (e) {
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
    } catch (error) {
      throw new Error(`Failed to extract transcription: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  const view = input.returnView ? await captureView(nav.appId, 'Capture YouTube view') : undefined;

  // Log debug info to file for debugging
  if (input.action === 'get_transcription' && data) {
    fs.writeFileSync('/tmp/youtube-extraction.log', JSON.stringify({
      transcriptionLength: (data as any)?.transcription?.length || 0,
      debugInfo: (data as any)?._debug,
      fullData: data
    }, null, 2));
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

  console.log(JSON.stringify(output, null, 2));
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
      }
    } as any,
  };
  console.log(JSON.stringify(output, null, 2));
  process.exit(1);
});

// Also catch unhandled promise rejections
process.on('unhandledRejection', (reason) => {
  const output: YoutubeToolOutput = {
    success: false,
    action: 'open',
    error: `Unhandled rejection: ${reason instanceof Error ? reason.message : String(reason)}`,
  };
  console.log(JSON.stringify(output, null, 2));
  process.exit(1);
});
