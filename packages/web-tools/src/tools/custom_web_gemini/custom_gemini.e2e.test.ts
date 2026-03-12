/**
 * E2E tests for custom_web_gemini (via p1_custom).
 *
 * Run with:
 *   npx tsx packages/web-tools/src/tools/custom_web_gemini/custom_web_gemini.e2e.test.ts
 */

import { TestHarness } from '@aglit-ai/testing';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import {
  cleanupTrackedBrowserTabs,
  createBrowserTabCleanupTracker,
  trackBrowserResult,
} from '../shared/e2e-tab-cleanup.js';

const harness = new TestHarness();
const TOOL_TIMEOUT_MS = 60000;
const TOOL_WAIT_SECONDS = Number(process.env.AGLIT_E2E_WAIT_SECONDS || 240);
const TOOL_WAIT_TIMEOUT_MS = Math.max(TOOL_TIMEOUT_MS, TOOL_WAIT_SECONDS * 1000 + 30_000);
const tabCleanupTracker = createBrowserTabCleanupTracker();
let testAgentId = 'root-agent';
const REAL_BROWSER_PROFILE_ID = 'browser-profile-lucas-real';

const SESSION_ID = `custom-gemini-cdp-e2e-${Date.now().toString(36)}-${Math.random()
  .toString(16)
  .slice(2, 8)}`;

async function cleanupHarness(): Promise<void> {
  await cleanupTrackedBrowserTabs({
    harness,
    tracker: tabCleanupTracker,
    agentId: testAgentId,
    sessionId: SESSION_ID,
  });
  await harness.cleanup();
}

function stripExecutionIdSuffix(text: string): string {
  return text.replace(/\n+\[Tool Execution ID: [^\]]+\]\s*$/, '');
}

function parseJsonPayload(text: string): any {
  const cleaned = stripExecutionIdSuffix(text).trim();
  const tryParse = (candidate: string): any | undefined => {
    try {
      return JSON.parse(candidate);
    } catch {
      return undefined;
    }
  };
  const direct = tryParse(cleaned);
  if (direct !== undefined) return direct;
  const firstObj = cleaned.indexOf('{');
  const lastObj = cleaned.lastIndexOf('}');
  if (firstObj !== -1 && lastObj !== -1 && lastObj > firstObj) {
    const objectParsed = tryParse(cleaned.slice(firstObj, lastObj + 1));
    if (objectParsed !== undefined) return objectParsed;
  }
  const firstArr = cleaned.indexOf('[');
  const lastArr = cleaned.lastIndexOf(']');
  if (firstArr !== -1 && lastArr !== -1 && lastArr > firstArr) {
    const arrayParsed = tryParse(cleaned.slice(firstArr, lastArr + 1));
    if (arrayParsed !== undefined) return arrayParsed;
  }
  throw new SyntaxError(`Unable to parse JSON payload: ${cleaned.slice(0, 160)}`);
}

function parseToolResultJson(result: { rawResult?: any; response: string }): any {
  const rawContent = result.rawResult?.content?.[0];
  let textToParse = '';
  if (rawContent?.type === 'text' && rawContent.text) {
    textToParse = rawContent.text;
  } else {
    textToParse = result.response;
  }
  const parsed = parseJsonPayload(textToParse);
  if (typeof parsed === 'string') {
    const trimmed = stripExecutionIdSuffix(parsed);
    try {
      return parseJsonPayload(trimmed);
    } catch {
      return trimmed;
    }
  }
  return parsed;
}

function normalizeParsedResult(parsed: any): any {
  if (typeof parsed !== 'string') {
    return parsed;
  }
  const direct = stripExecutionIdSuffix(parsed);
  try {
    return JSON.parse(direct);
  } catch {
    const withoutTruncationNotice = direct.replace(
      /\n\.\.\. \[Output truncated[^\n]*\]\n\n📁 Full output:[^\n]*\s*$/,
      ''
    );
    if (withoutTruncationNotice !== direct) {
      try {
        return JSON.parse(withoutTruncationNotice);
      } catch {
        return withoutTruncationNotice;
      }
    }
    return direct;
  }
}

function unwrapNestedResult(parsed: any): any {
  const value = parsed && typeof parsed === 'object' ? ((parsed as any).result ?? parsed) : parsed;
  return normalizeParsedResult(typeof value === 'string' ? stripExecutionIdSuffix(value) : value);
}

function extractDeferredResultFilePath(text: string): string | undefined {
  if (typeof text !== 'string') return undefined;
  const match = text.match(/^Result file:\s*(.+)$/m);
  const filePath = match?.[1]?.trim();
  return filePath && filePath.length > 0 ? filePath : undefined;
}

function extractToolExecutionId(text: string): string | undefined {
  const directMatch = text.match(/Tool execution ID:\s*([0-9a-f-]{36})/i);
  if (directMatch?.[1]) return directMatch[1];
  const inlineMatch = text.match(/tool_execution_id:\s*([0-9a-f-]{36})/i);
  if (inlineMatch?.[1]) return inlineMatch[1];
  return undefined;
}

function extractToolUseFilePath(waitResult: {
  rawResult?: any;
  response?: string;
}): string | undefined {
  const metaPath = waitResult.rawResult?._meta?.result?.toolUseFilePath;
  if (typeof metaPath === 'string' && metaPath.trim()) {
    return metaPath.trim();
  }
  const responseText = typeof waitResult.response === 'string' ? waitResult.response : '';
  const textPathMatch = responseText.match(/toolUseFile:\s*(.+)/i);
  if (textPathMatch?.[1]) {
    return textPathMatch[1].trim();
  }
  return undefined;
}

async function waitForFile(path: string, timeoutMs: number): Promise<boolean> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const stat = fs.statSync(path);
      if (stat.isFile() && stat.size > 0) return true;
    } catch {
      // ignore
    }
    await new Promise(resolve => setTimeout(resolve, 250));
  }
  return false;
}

async function waitForToolUseResponseJson(path: string, timeoutMs: number): Promise<any> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const stat = fs.statSync(path);
      if (stat.isFile() && stat.size > 0) {
        const raw = fs.readFileSync(path, 'utf-8');
        const parsed = JSON.parse(raw);
        if (parsed?.response?.content) {
          return parsed;
        }
      }
    } catch {
      // ignore
    }
    await new Promise(resolve => setTimeout(resolve, 250));
  }
  return null;
}

async function waitForDeferredToolResult(toolExecutionId: string): Promise<any> {
  const waitResult = await harness.executeTool(
    'p1_system',
    {
      action: 'wait',
      seconds: TOOL_WAIT_SECONDS,
      tool_execution_id: toolExecutionId,
      poll_interval_ms: 1000,
    } as any,
    testAgentId,
    {
      timeout: TOOL_WAIT_TIMEOUT_MS,
      sessionId: SESSION_ID,
      reason: `Wait for deferred custom tool execution ${toolExecutionId}`,
    }
  );

  if (!waitResult.success) {
    throw new Error(waitResult.error || waitResult.response || 'wait failed');
  }

  const toolUseFilePath = extractToolUseFilePath(waitResult);
  if (!toolUseFilePath || !fs.existsSync(toolUseFilePath)) {
    throw new Error(`Unable to find deferred tool output file for ${toolExecutionId}`);
  }

  const rawFile = fs.readFileSync(toolUseFilePath, 'utf-8');
  const record = JSON.parse(rawFile) as any;
  const responseText = record?.response?.content?.[0]?.text;
  if (typeof responseText !== 'string') {
    throw new Error(`Deferred tool output missing text content for ${toolExecutionId}`);
  }
  const parsedOuter = normalizeParsedResult(parseJsonPayload(responseText));
  const parsedResult = unwrapNestedResult(parsedOuter);
  if (parsedResult?.success === false) {
    const errorText =
      typeof parsedResult?.error === 'string' ? parsedResult.error : 'Unknown error';
    throw new Error(errorText);
  }
  return parsedResult;
}

function parseString(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed ? trimmed : undefined;
}

function listMediaUrls(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .map(entry => parseString(entry))
    .filter((entry): entry is string => Boolean(entry))
    .slice(0, 5);
}

function firstMediaUrl(result: any, key: 'images' | 'videos' | 'audio'): string | undefined {
  if (!result || typeof result !== 'object') return undefined;
  return listMediaUrls((result as any)[key])[0];
}

function readDownloadStreamId(result: any): string | undefined {
  const streamId =
    parseString(result?.rawResult?._meta?.downloadStreamId) ||
    parseString(result?.rawResult?._meta?.streamId);
  if (streamId) return streamId;
  const payloadText = parseString(result?.response);
  if (!payloadText) return undefined;
  const match = payloadText.match(/Stream ID:\s*([0-9a-f-]{8,})/i);
  return match?.[1];
}

async function waitForBrowserDownload(
  streamId: string,
  timeoutMs: number
): Promise<{ status: string; filePath?: string }> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const progress = await harness.executeTool(
      'p1_browser',
      { action: 'check_download_progress', streamId },
      testAgentId,
      { timeout: 12_000, sessionId: SESSION_ID, reason: 'Gemini: wait for media download progress' }
    );

    const status = parseString(progress.rawResult?._meta?.status) || 'unknown';
    const filePath = parseString(progress.rawResult?._meta?.filePath) || undefined;

    if (status === 'completed' && filePath) {
      return { status, filePath };
    }
    if (status === 'error') {
      throw new Error(`Gemini browser download failed with status: ${status}`);
    }

    await new Promise(resolve => setTimeout(resolve, 1000));
  }

  throw new Error(`Timed out waiting for browser download stream ${streamId}`);
}

async function downloadGeminiMedia(
  url: string,
  windowId: string,
  mediaType: string
): Promise<string> {
  const download = await harness.executeTool(
    'p1_browser',
    {
      action: 'download_file',
      url,
      windowId,
      file_name: `gemini-${mediaType}-${Date.now()}`,
    },
    testAgentId,
    { timeout: 30_000, sessionId: SESSION_ID, reason: `Gemini: download ${mediaType}` }
  );

  if (!download.success) {
    throw new Error(download.error || download.response || 'Gemini media download failed');
  }

  const streamId = readDownloadStreamId(download);
  if (!streamId) {
    const directPath = parseString(download.rawResult?._meta?.filePath);
    if (directPath) {
      return directPath;
    }
    throw new Error('Gemini download did not return a streamId');
  }

  const completed = await waitForBrowserDownload(streamId, 180_000);
  if (!completed.filePath) {
    throw new Error(`Gemini download stream ${streamId} completed without file path`);
  }
  return completed.filePath;
}

function isLikelyImageBuffer(buffer: Buffer): boolean {
  if (buffer.length < 12) return false;
  const png = buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47;
  const jpg = buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
  const gif = buffer[0] === 0x47 && buffer[1] === 0x49 && buffer[2] === 0x46;
  const webp =
    buffer[0] === 0x52 &&
    buffer[1] === 0x49 &&
    buffer[2] === 0x46 &&
    buffer[3] === 0x46 &&
    buffer[8] === 0x57 &&
    buffer[9] === 0x45 &&
    buffer[10] === 0x42 &&
    buffer[11] === 0x50;
  const textPrefix = buffer.subarray(0, 256).toString('utf8').trimStart().toLowerCase();
  const svg =
    textPrefix.startsWith('<svg') ||
    (textPrefix.startsWith('<?xml') && textPrefix.includes('<svg'));
  return png || jpg || gif || webp || svg;
}

function isLikelyVideoBuffer(buffer: Buffer): boolean {
  if (buffer.length < 12) return false;
  const ftyp = buffer[4] === 0x66 && buffer[5] === 0x74 && buffer[6] === 0x79 && buffer[7] === 0x70;
  const webm = buffer.includes(Buffer.from([0x1a, 0x45, 0xdf, 0xa3]));
  return ftyp || webm;
}

function assertDownloadedMediaLooksValid(filePath: string, mediaType: 'image' | 'video'): void {
  const sample = fs.readFileSync(filePath).subarray(0, 4096);
  const textSample = sample.toString('utf8');
  if (/^\s*<!doctype html/i.test(textSample) || /^\s*<html/i.test(textSample)) {
    throw new Error(`Downloaded ${mediaType} is HTML, not media: ${filePath}`);
  }
  if (mediaType === 'image' && !isLikelyImageBuffer(sample)) {
    throw new Error(`Downloaded file is not a valid image payload: ${filePath}`);
  }
  if (mediaType === 'video' && !isLikelyVideoBuffer(sample)) {
    throw new Error(`Downloaded file is not a valid video payload: ${filePath}`);
  }
}

function getDefaultUserDataPath(): string {
  // Matches TestHarness defaults (macOS dev).
  return path.join(process.env.HOME || '', 'Library', 'Application Support', 'Aglit AI (Dev)');
}

function listFilesRecursive(root: string, predicate: (absPath: string) => boolean): string[] {
  const out: string[] = [];
  const stack: string[] = [root];
  while (stack.length) {
    const current = stack.pop()!;
    let entries: fs.Dirent[] = [];
    try {
      entries = fs.readdirSync(current, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const ent of entries) {
      const abs = path.join(current, ent.name);
      if (ent.isDirectory()) {
        stack.push(abs);
      } else if (ent.isFile()) {
        if (predicate(abs)) out.push(abs);
      }
    }
  }
  return out;
}

function extractFrameTimestamp(filePath: string): number {
  const base = path.basename(filePath);
  const match = base.match(/^frame-(\d+)-/);
  if (!match) return 0;
  const ts = Number(match[1]);
  return Number.isFinite(ts) ? ts : 0;
}

function escapeConcatPath(filePath: string): string {
  // ffmpeg concat demuxer: file '<path>'
  return filePath.replace(/'/g, "'\\''");
}

function buildSessionRoot(sessionId: string): string {
  return path.join(
    process.env.AGLIT_USER_DATA_PATH ?? getDefaultUserDataPath(),
    'agents',
    testAgentId,
    'sessions',
    sessionId
  );
}

function listBrowserFrameFiles(sessionId: string): string[] {
  const sessionRoot = buildSessionRoot(sessionId);
  const browsersRoot = path.join(sessionRoot, 'browsers');
  return listFilesRecursive(
    browsersRoot,
    abs =>
      (abs.endsWith('.png') || abs.endsWith('.jpg') || abs.endsWith('.jpeg')) &&
      path.basename(abs).startsWith('frame-')
  ).sort((a, b) => extractFrameTimestamp(a) - extractFrameTimestamp(b));
}

async function generateVideoFromBrowserFrames(sessionId: string): Promise<{
  videoPath: string;
  frameCount: number;
}> {
  const sessionRoot = buildSessionRoot(sessionId);
  const browsersRoot = path.join(sessionRoot, 'browsers');
  const start = Date.now();
  const maxWaitMs = 10_000;
  let frames: string[] = [];
  while (Date.now() - start < maxWaitMs) {
    frames = listBrowserFrameFiles(sessionId);
    if (frames.length > 0) {
      break;
    }
    await new Promise(resolve => setTimeout(resolve, 250));
  }

  if (frames.length === 0) {
    throw new Error(`No browser frames found under ${browsersRoot}`);
  }

  const desktopOutDir = path.join(sessionRoot, 'desktop');
  fs.mkdirSync(desktopOutDir, { recursive: true });

  const concatFilePath = path.join(desktopOutDir, 'browser-frames.txt');
  const concatBody = frames.map(f => `file '${escapeConcatPath(f)}'`).join('\n') + '\n';
  fs.writeFileSync(concatFilePath, concatBody, 'utf-8');

  const videoPath = path.join(desktopOutDir, `browser-cdp-click-demo.mp4`);
  execFileSync(
    'ffmpeg',
    [
      '-y',
      '-hide_banner',
      '-loglevel',
      'error',
      '-r',
      '6',
      '-f',
      'concat',
      '-safe',
      '0',
      '-i',
      concatFilePath,
      '-pix_fmt',
      'yuv420p',
      '-vcodec',
      'libx264',
      videoPath,
    ],
    { stdio: 'ignore' }
  );

  const stat = fs.statSync(videoPath);
  if (!stat.isFile() || stat.size < 1024) {
    throw new Error(`Video output missing/too small at ${videoPath}`);
  }

  return { videoPath, frameCount: frames.length };
}

const CDP_DEMO_HTML = `<!doctype html>
<html>
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>CDP Click Demo</title>
    <style>
      body { font-family: ui-sans-serif, system-ui, -apple-system, Segoe UI, sans-serif; padding: 24px; }
      textarea { width: min(720px, 92vw); height: 140px; font-size: 16px; padding: 12px; }
      button { margin-top: 12px; padding: 10px 14px; font-size: 16px; }
      pre { margin-top: 14px; background: #111; color: #f8f8f2; padding: 10px; border-radius: 8px; width: min(720px, 92vw); overflow: auto; }
    </style>
  </head>
  <body>
    <h1>CDP Click Demo</h1>
    <p>E2E fixture page.</p>
    <textarea id="t" placeholder="Click here, then type and press Enter"></textarea>
    <br />
    <button id="b">Click Me</button>
    <pre id="out"></pre>
    <script>
      const out = document.getElementById('out');
      const t = document.getElementById('t');
      const b = document.getElementById('b');
      const render = () => {
        out.textContent = JSON.stringify({
          enter: document.body.dataset.enter || null,
          clicked: document.body.dataset.clicked || null,
          value: t.value
        }, null, 2);
      };
      t.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          document.body.dataset.enter = '1';
          render();
        }
      });
      b.addEventListener('click', () => {
        document.body.dataset.clicked = '1';
        render();
      });
      render();
    </script>
  </body>
</html>`;

function parseJsonLoosely(text: string): any {
  const stripped = stripExecutionIdSuffix(text).trim();
  try {
    return JSON.parse(stripped);
  } catch {
    return null;
  }
}

function isGeminiLoginIssue(message: string): boolean {
  const lower = (message || '').toLowerCase();
  return (
    lower.includes('not_logged_in_or_blocked') ||
    lower.includes('login') ||
    lower.includes('log in') ||
    lower.includes('sign in') ||
    lower.includes('google account chooser')
  );
}

type BrowserTabDetails = {
  tabId?: number;
  title?: string;
};

async function listTabsForWindow(windowId: string): Promise<BrowserTabDetails[]> {
  const result = await harness.executeTool(
    'p1_browser',
    { action: 'list_tabs', windowId },
    testAgentId,
    { timeout: 30000, sessionId: SESSION_ID, reason: 'E2E: list tabs for deterministic cleanup' }
  );
  if (!result.success) return [];
  const tabs = result.rawResult?._meta?.tabs;
  if (!Array.isArray(tabs)) return [];
  return tabs
    .filter((tab: any) => tab && typeof tab === 'object')
    .map((tab: any) => ({
      tabId:
        typeof tab.tabId === 'number'
          ? tab.tabId
          : typeof tab.tabId === 'string' && /^\d+$/.test(tab.tabId)
            ? Number(tab.tabId)
            : undefined,
      title: typeof tab.title === 'string' ? tab.title : undefined,
    }));
}

async function closeDemoTabs(windowId: string, baselineTabs: BrowserTabDetails[]): Promise<void> {
  const baselineTabIds = new Set(
    baselineTabs
      .map(tab => tab.tabId)
      .filter((tabId): tabId is number => typeof tabId === 'number' && Number.isFinite(tabId))
  );
  const afterTabs = await listTabsForWindow(windowId);
  const candidates = afterTabs.filter(tab => {
    if (typeof tab.tabId !== 'number' || !Number.isFinite(tab.tabId)) return false;
    if (!baselineTabIds.has(tab.tabId)) return true;
    return tab.title === 'CDP Click Demo';
  });

  for (const tab of candidates.reverse()) {
    if (typeof tab.tabId !== 'number') continue;
    await harness
      .executeTool('p1_browser', { action: 'close_tab', windowId, tabId: tab.tabId }, testAgentId, {
        timeout: 30000,
        sessionId: SESSION_ID,
        reason: 'E2E: close demo tab',
      })
      .catch(() => null);
  }
}

async function executeToolWithDeferred(
  toolName: string,
  args: Record<string, unknown>,
  options: { timeout?: number; sessionId?: string; reason?: string } = {}
): Promise<{
  success: boolean;
  response: string;
  error?: string;
  rawResult?: any;
  sessionId?: string;
}> {
  const result = await harness.executeTool(toolName as any, args as any, testAgentId, options);
  if (result.success) {
    return result;
  }
  const text = `${result.error || ''}\n${result.response || ''}`;
  const deferredPath = extractDeferredResultFilePath(text);
  if (!deferredPath) {
    return result;
  }
  const deferred = await waitForToolUseResponseJson(deferredPath, 120000);
  if (!deferred?.response) {
    return result;
  }
  const responsePayload = deferred.response;
  const responseText =
    responsePayload?.content?.find?.((entry: any) => entry?.type === 'text')?.text ||
    result.response ||
    '';
  const success = responsePayload?.isError !== true;
  return {
    success,
    response: responseText,
    error: success ? undefined : responseText || result.error,
    rawResult: responsePayload,
    sessionId: options.sessionId,
  };
}

async function invokeTool(payload: Record<string, unknown>) {
  let result:
    | {
        success: boolean;
        error?: string;
        response: string;
        rawResult?: any;
      }
    | undefined;
  try {
    result = await harness.executeCustomTool(
      'p1_custom',
      { action: 'invoke', x_aglit_tool_name: 'custom_web_gemini', payload },
      testAgentId,
      { timeout: TOOL_TIMEOUT_MS, sessionId: SESSION_ID }
    );
  } catch (error) {
    const text = error instanceof Error ? error.message : String(error);
    const deferredExecutionId = extractToolExecutionId(text);
    if (deferredExecutionId) {
      const deferredResult = await waitForDeferredToolResult(deferredExecutionId);
      trackBrowserResult(tabCleanupTracker, deferredResult);
      return deferredResult;
    }
    throw error;
  }

  if (!result.success) {
    const deferredExecutionId =
      extractToolExecutionId(result.error || '') || extractToolExecutionId(result.response || '');
    if (deferredExecutionId) {
      const deferredResult = await waitForDeferredToolResult(deferredExecutionId);
      trackBrowserResult(tabCleanupTracker, deferredResult);
      return deferredResult;
    }

    const deferredPath =
      extractDeferredResultFilePath(result.response) ||
      (result.rawResult?._meta?.toolUseFilePath as string | undefined) ||
      (result.rawResult?._meta?.toolUseFilePath as string | undefined);

    if (deferredPath) {
      const toolUse = await waitForToolUseResponseJson(deferredPath, 60000);
      if (!toolUse) {
        throw new Error(`Invoke soft-timed-out and result file never appeared: ${deferredPath}`);
      }
      const text = toolUse?.response?.content?.[0]?.text;
      if (typeof text !== 'string') {
        throw new Error(
          `Invoke soft-timed-out but result file was missing response text: ${deferredPath}`
        );
      }

      const invokeOutput = JSON.parse(text);
      if (invokeOutput?.success !== true) {
        const err =
          typeof invokeOutput?.error === 'string'
            ? invokeOutput.error
            : typeof invokeOutput?.result === 'string'
              ? invokeOutput.result
              : 'Invoke failed (deferred)';
        throw new Error(err);
      }

      // When invoke succeeds, invokeOutput.result is the tool's JSON output (string or object).
      const inner = invokeOutput?.result;
      if (typeof inner === 'string') {
        const parsedInner = normalizeParsedResult(JSON.parse(stripExecutionIdSuffix(inner)));
        trackBrowserResult(tabCleanupTracker, parsedInner);
        return parsedInner;
      }
      trackBrowserResult(tabCleanupTracker, inner);
      return inner;
    }

    throw new Error(result.error || result.response || 'Invoke failed');
  }

  const deferredExecutionIdFromResponse =
    extractToolExecutionId(result.response || '') ||
    extractToolExecutionId(result.rawResult?.content?.[0]?.text || '');
  if (deferredExecutionIdFromResponse) {
    const deferredResult = await waitForDeferredToolResult(deferredExecutionIdFromResponse);
    trackBrowserResult(tabCleanupTracker, deferredResult);
    return deferredResult;
  }

  const parsed = normalizeParsedResult(parseToolResultJson(result));
  const parsedResult = unwrapNestedResult(parsed);
  if (parsedResult?.success === false) {
    const errorText =
      typeof parsedResult?.error === 'string' ? parsedResult.error : 'Unknown error';
    throw new Error(errorText);
  }
  trackBrowserResult(tabCleanupTracker, parsedResult);
  return parsedResult;
}

async function main() {
  console.log('🧪 custom_web_gemini E2E Tests');
  console.log('='.repeat(40));

  try {
    const agent = await harness.createTestAgent({
      name: 'custom_gemini_e2e',
      toolIds: ['p1_custom', 'p1_browser', 'p1_desktop', 'p1_file', 'p1_system'],
      hidden: true,
    });
    testAgentId = agent.id;
    console.log('   Created test agent:', testAgentId);
  } catch (error) {
    console.error(
      '❌ Tool backend not available (SDK IPC or HTTP). Start the desktop app/dev server.'
    );
    console.error('   ' + (error instanceof Error ? error.message : String(error)));
    await cleanupHarness();
    process.exit(1);
  }

  const results: { name: string; passed: boolean }[] = [];
  let openWindowId: string | undefined;
  let openTabId: string | undefined;
  try {
    const result = await invokeTool({ action: 'open', waitMs: 0, browserType: 'chrome' });
    const ok =
      typeof result?.url === 'string' &&
      (result?.success === undefined || result?.success === true);
    if (typeof result?.windowId === 'string' && result.windowId.trim().length > 0) {
      openWindowId = result.windowId.trim();
    }
    if (typeof result?.tabId === 'string' && result.tabId.trim().length > 0) {
      openTabId = result.tabId.trim();
    }
    results.push({ name: 'open', passed: ok });
    console.log(ok ? '✅ open' : '❌ open');
    if (!ok) {
      console.log('❌ open result:', result);
    }
  } catch (error) {
    console.error('❌ open threw:', error);
    results.push({ name: 'open', passed: false });
  }

  try {
    const imagePayload: Record<string, unknown> = {
      action: 'generate_image',
      prompt:
        'Create an image of a happy potato jumping on a rainbow, then shift it into sweet potato colors.',
      waitMs: 700,
      waitForResponse: true,
      responseTimeoutMs: 30000,
    };
    if (openTabId) {
      imagePayload.tabId = openTabId;
    } else if (openWindowId) {
      imagePayload.windowId = openWindowId;
    }
    const result = await invokeTool(imagePayload);
    const windowId = parseString(result?.windowId);
    const imageUrl = firstMediaUrl(result?.data, 'images');
    let downloadedPath: string | undefined;
    const hasImageUrl =
      Array.isArray(result?.data?.images) &&
      result.data.images.some((value: unknown) => typeof value === 'string');

    if (windowId && imageUrl) {
      downloadedPath = await downloadGeminiMedia(imageUrl, windowId, 'image');
      const fileReady = await waitForFile(downloadedPath, 30_000);
      if (!fileReady) {
        throw new Error(`Gemini image download did not materialize: ${downloadedPath}`);
      }
      assertDownloadedMediaLooksValid(downloadedPath, 'image');
      console.log('   image:', imageUrl);
      console.log('   downloadedImage:', downloadedPath);
      execFileSync('open', [downloadedPath], { stdio: 'ignore' });
    }

    const ok =
      typeof windowId === 'string' &&
      (result?.success === undefined || result?.success === true) &&
      hasImageUrl &&
      typeof downloadedPath === 'string' &&
      downloadedPath.length > 0;

    results.push({ name: 'generate_image_potato_submit', passed: ok });
    if (ok) {
      console.log('✅ generate_image_potato_submit');
      console.log('   image[0]:', imageUrl);
    } else {
      console.log('❌ generate_image_potato_submit result:', result);
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (isGeminiLoginIssue(message)) {
      console.log('⚠️ generate_image_potato_submit skipped (Gemini login unavailable)');
      results.push({ name: 'generate_image_potato_submit (skipped)', passed: true });
    } else {
      console.error('❌ generate_image_potato_submit threw:', error);
      results.push({ name: 'generate_image_potato_submit', passed: false });
    }
  }

  try {
    const videoPayload: Record<string, unknown> = {
      action: 'generate_video',
      prompt:
        'Create a 3-second sweet potato animation: the potato dances on a rainbow loop with a playful glow.',
      waitMs: 700,
      waitForResponse: true,
      responseTimeoutMs: 60000,
    };
    if (openTabId) {
      videoPayload.tabId = openTabId;
    } else if (openWindowId) {
      videoPayload.windowId = openWindowId;
    }
    const result = await invokeTool(videoPayload);

    const windowId = parseString(result?.windowId);
    const videoUrl = firstMediaUrl(result?.data, 'videos');
    let downloadedPath: string | undefined;
    if (windowId && videoUrl) {
      downloadedPath = await downloadGeminiMedia(videoUrl, windowId, 'video');
      const fileReady = await waitForFile(downloadedPath, 60_000);
      if (!fileReady) {
        throw new Error(`Gemini video download did not materialize: ${downloadedPath}`);
      }
      assertDownloadedMediaLooksValid(downloadedPath, 'video');
      console.log('   video:', videoUrl);
      console.log('   downloadedVideo:', downloadedPath);
      execFileSync('open', [downloadedPath], { stdio: 'ignore' });
    }

    const videos = Array.isArray(result?.data?.videos)
      ? result.data.videos.filter((value: unknown) => typeof value === 'string')
      : [];
    const ok =
      typeof windowId === 'string' &&
      (result?.success === undefined || result?.success === true) &&
      typeof downloadedPath === 'string' &&
      videos.length > 0;

    if (ok) {
      console.log('✅ generate_video_potato_submit');
      console.log('   video[0]:', videos[0]);
    } else {
      console.log('❌ generate_video_potato_submit result:', result);
    }

    results.push({ name: 'generate_video_potato_submit', passed: ok });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (isGeminiLoginIssue(message)) {
      console.log('⚠️ generate_video_potato_submit skipped (Gemini login unavailable)');
      results.push({ name: 'generate_video_potato_submit (skipped)', passed: true });
    } else {
      console.error('❌ generate_video_potato_submit threw:', error);
      results.push({ name: 'generate_video_potato_submit', passed: false });
    }
  }

  if (process.env.AGLIT_E2E_RUN_CDP_DEMO === '1') {
    try {
      let openedWindowId: string | undefined;
      let baselineTabs: BrowserTabDetails[] = [];
      try {
        // Pre-open a deterministic fixture page and compute click points outside the custom tool.
        // This keeps the custom tool itself fast (only click + type_text).
        const nav = await executeToolWithDeferred(
          'p1_browser',
          {
            action: 'navigate',
            url: 'about:blank',
            browserType: 'chrome',
            browserProfileId: REAL_BROWSER_PROFILE_ID,
            openInBackground: true,
            background: true,
            active: false,
          },
          { timeout: 60000, sessionId: SESSION_ID, reason: 'E2E: open about:blank' }
        );
        const windowId = harness.extractWindowId(nav);
        if (!windowId) {
          throw new Error(
            `Failed to get windowId from p1_browser navigate: ${nav.error || nav.response}`
          );
        }
        if (!/^\d+$/.test(windowId)) {
          throw new Error(`Expected extension tab-backed windowId, got ${windowId}`);
        }
        openedWindowId = windowId;

        const navTabIdRaw = nav.rawResult?._meta?.tabId ?? nav.rawResult?._meta?.result?.tabId;
        const navTabId =
          typeof navTabIdRaw === 'number'
            ? navTabIdRaw
            : typeof navTabIdRaw === 'string' && /^\d+$/.test(navTabIdRaw)
              ? Number(navTabIdRaw)
              : undefined;
        trackBrowserResult(tabCleanupTracker, {
          windowId,
          ...(navTabId !== undefined ? { tabId: navTabId } : {}),
        });
        baselineTabs = await listTabsForWindow(windowId);

        const setup = await executeToolWithDeferred(
          'p1_browser',
          {
            action: 'execute_javascript',
            windowId,
            browserProfileId: REAL_BROWSER_PROFILE_ID,
            timeout: 8000,
            code: `(() => {
          document.open();
          document.write(${JSON.stringify(CDP_DEMO_HTML)});
          document.close();

          const center = (el) => {
            el.scrollIntoView({ block: 'center', inline: 'center' });
            const r = el.getBoundingClientRect();
            return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + Math.min(20, r.height / 2)) };
          };

          const t = document.querySelector('#t');
          const b = document.querySelector('#b');
          if (!t || !b) return { ok: false, error: 'demo elements missing' };
          return { ok: true, textarea: center(t), button: center(b), title: document.title };
        })()`,
          },
          {
            timeout: 60000,
            sessionId: SESSION_ID,
            reason: 'E2E: install demo DOM + compute points',
          }
        );

        const setupMeta = setup.rawResult?._meta;
        const setupValue = setupMeta?.returnValue ?? setupMeta?.structuredResponse?.result ?? null;
        const setupFallback =
          typeof setup.response === 'string' ? parseJsonLoosely(setup.response) : null;
        const setupResult = setupValue ?? setupFallback?.result ?? setupFallback ?? null;

        if (!setupResult || setupResult.ok !== true) {
          throw new Error(
            `Failed to setup demo DOM: ${setup.error || setup.response || 'unknown'}`
          );
        }
        const points = setupResult;

        const result = await invokeTool({
          action: 'cdp_click_demo',
          windowId,
          waitMs: 0,
          demoSkipSetup: true,
          demoClickButton: false,
          points: {
            textarea: points.textarea,
            button: points.button,
          },
        });
        const ok =
          result?.success === true &&
          typeof result?.windowId === 'string' &&
          typeof result?.data?.points?.textarea?.x === 'number' &&
          typeof result?.data?.points?.textarea?.y === 'number' &&
          (result?.data?.points?.button == null ||
            (typeof result?.data?.points?.button?.x === 'number' &&
              typeof result?.data?.points?.button?.y === 'number'));
        results.push({ name: 'cdp_click_demo', passed: ok });
        console.log(ok ? '✅ cdp_click_demo' : '❌ cdp_click_demo');
        if (!ok) {
          console.log('❌ cdp_click_demo result:', result);
        }
      } finally {
        if (openedWindowId) {
          await closeDemoTabs(openedWindowId, baselineTabs);
        }
      }
    } catch (error) {
      console.error('❌ cdp_click_demo threw:', error);
      results.push({ name: 'cdp_click_demo', passed: false });
    }
  } else {
    console.log('⚠️ cdp_click_demo skipped (set AGLIT_E2E_RUN_CDP_DEMO=1 to enable)');
    results.push({ name: 'cdp_click_demo (skipped)', passed: true });
  }

  try {
    const { videoPath, frameCount } = await generateVideoFromBrowserFrames(SESSION_ID);
    results.push({ name: 'video_generated', passed: true });
    console.log('✅ video_generated');
    console.log(`🎬 video: ${videoPath} (frames: ${frameCount})`);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (message.includes('No browser frames found')) {
      console.log('⚠️ video_generated skipped (no browser frames captured)');
      results.push({ name: 'video_generated (skipped)', passed: true });
    } else {
      console.error('❌ video_generated threw:', error);
      results.push({ name: 'video_generated', passed: false });
    }
  }

  const passed = results.filter(r => r.passed).length;
  const total = results.length;

  console.log('='.repeat(40));
  for (const r of results) {
    console.log('   ' + (r.passed ? '✅' : '❌') + ' ' + r.name);
  }
  console.log('\n   ' + passed + '/' + total + ' tests passed');

  await cleanupHarness();
  process.exit(passed === total ? 0 : 1);
}

main().catch(async error => {
  console.error('Fatal error:', error);
  await cleanupHarness();
  process.exit(1);
});
