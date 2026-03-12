/**
 * End-to-end smoke: ChatGPT image generate -> ChatGPT image edit -> Grok video generation.
 *
 * Run with:
 *   npx tsx packages/web-tools/src/tools/custom_web_chatgpt/chatgpt_to_grok_video.e2e.test.ts
 */

import { TestHarness } from '@aglit-ai/testing';
import fs from 'node:fs';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import {
  cleanupTrackedBrowserTabs,
  createBrowserTabCleanupTracker,
  trackBrowserResult,
} from '../shared/e2e-tab-cleanup.js';

const harness = new TestHarness();

const TOOL_TIMEOUT_MS = 8 * 60_000;
const IMAGE_WAIT_MS = 180_000;
const VIDEO_WAIT_MS = 240_000;
const TOOL_WAIT_SECONDS = 300;
const DEFERRED_WAIT_MAX_ATTEMPTS = 4;
const DEFERRED_WAIT_RETRY_DELAY_MS = 5000;
const SESSION_ID = `chatgpt-to-grok-video-e2e-${Date.now().toString(36)}`;
const tabCleanupTracker = createBrowserTabCleanupTracker();
let testAgentId = 'root-agent';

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

  throw new SyntaxError(`Unable to parse JSON payload: ${cleaned.slice(0, 180)}`);
}

function parseToolResultJson(result: { rawResult?: any; response: string }): any {
  const rawContent = result.rawResult?.content?.[0];
  let textToParse = '';
  if (rawContent?.type === 'text' && rawContent.text) {
    textToParse = rawContent.text;
  } else {
    textToParse = result.response;
  }
  let parsed: any;
  try {
    parsed = parseJsonPayload(textToParse);
  } catch {
    return stripExecutionIdSuffix(String(textToParse || ''));
  }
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

function extractFullOutputFilePath(text: string): string | undefined {
  const match = text.match(/📁 Full output:\s*(.+)/);
  if (!match?.[1]) return undefined;
  const cleaned = match[1]
    .trim()
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .replace(/["'`)\]}.,;:]+$/g, '')
    .trim();
  return cleaned || undefined;
}

function tryLoadFullOutputText(text: string): string | undefined {
  const filePath = extractFullOutputFilePath(text);
  if (!filePath || !fs.existsSync(filePath)) return undefined;
  try {
    const raw = fs.readFileSync(filePath, 'utf8');
    const parsed = JSON.parse(raw) as any;
    const fromContent = parsed?.response?.content?.[0]?.text;
    if (typeof fromContent === 'string' && fromContent.trim()) {
      return fromContent;
    }
  } catch {
    // ignore
  }
  return undefined;
}

function normalizeParsedResult(parsed: any, depth = 0): any {
  if (typeof parsed !== 'string') {
    return parsed;
  }
  const rawText = stripExecutionIdSuffix(parsed).trim();
  const direct = stripExecutionIdSuffix(parsed);
  try {
    return JSON.parse(direct);
  } catch {
    if (depth < 4) {
      const fullOutputText = tryLoadFullOutputText(rawText);
      if (fullOutputText) {
        return normalizeParsedResult(fullOutputText, depth + 1);
      }
    }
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
  let current: any = normalizeParsedResult(parsed);
  for (let i = 0; i < 6; i += 1) {
    if (current && typeof current === 'object' && 'result' in current) {
      const next = normalizeParsedResult((current as any).result);
      if (next === current) break;
      current = next;
      continue;
    }
    if (typeof current === 'string') {
      const next = normalizeParsedResult(current);
      if (next === current) break;
      current = next;
      continue;
    }
    break;
  }
  return current;
}

function extractDownloadedImagePath(value: unknown): string | undefined {
  if (value && typeof value === 'object') {
    const direct = (value as any).downloadedImagePath;
    if (typeof direct === 'string' && direct.trim()) {
      return direct.trim();
    }
    if ('result' in (value as any)) {
      const nestedPath = extractDownloadedImagePath((value as any).result);
      if (nestedPath) return nestedPath;
    }
  }

  if (typeof value !== 'string') {
    return undefined;
  }

  const fullOutputText = tryLoadFullOutputText(value);
  if (fullOutputText) {
    const nested = unwrapNestedResult(fullOutputText);
    const nestedPath = extractDownloadedImagePath(nested);
    if (nestedPath) return nestedPath;
  }

  const patterns = [
    /"downloadedImagePath"\s*:\s*"((?:\\.|[^"\\])+)"/,
    /\\"downloadedImagePath\\"\s*:\s*\\"((?:\\\\.|[^"\\])+)\\"/,
    /downloadedImagePath[^:\n]*:\s*["']([^"'\n]+)["']/,
  ];
  for (const pattern of patterns) {
    const match = value.match(pattern);
    if (!match?.[1]) continue;
    let decoded = match[1];
    try {
      decoded = JSON.parse(`"${decoded.replace(/"/g, '\\"')}"`);
    } catch {
      decoded = decoded.replace(/\\"/g, '"').replace(/\\\\/g, '\\');
    }
    const trimmed = decoded.trim();
    if (trimmed) return trimmed;
  }
  return undefined;
}

function extractDownloadedVideoPath(value: unknown): string | undefined {
  if (value && typeof value === 'object') {
    const direct = (value as any)?.data?.downloadedResult?.filePath;
    if (typeof direct === 'string' && direct.trim()) {
      return direct.trim();
    }
    if ('result' in (value as any)) {
      const nested = extractDownloadedVideoPath((value as any).result);
      if (nested) return nested;
    }
  }
  if (typeof value !== 'string') {
    return undefined;
  }
  const fullOutputText = tryLoadFullOutputText(value);
  if (fullOutputText) {
    const nested = unwrapNestedResult(fullOutputText);
    const nestedPath = extractDownloadedVideoPath(nested);
    if (nestedPath) return nestedPath;
  }
  const match = value.match(/"filePath"\s*:\s*"((?:\\.|[^"\\])+)"/);
  if (!match?.[1]) return undefined;
  return match[1].replace(/\\"/g, '"').replace(/\\\\/g, '\\').trim();
}

function extractVideoResultUrl(value: unknown): string | undefined {
  if (value && typeof value === 'object') {
    const direct = (value as any)?.data?.result?.url;
    if (typeof direct === 'string' && /^https?:\/\//i.test(direct.trim())) {
      return direct.trim();
    }
    if ('result' in (value as any)) {
      const nested = extractVideoResultUrl((value as any).result);
      if (nested) return nested;
    }
  }
  if (typeof value !== 'string') {
    return undefined;
  }
  const fullOutputText = tryLoadFullOutputText(value);
  if (fullOutputText) {
    const nested = unwrapNestedResult(fullOutputText);
    const nestedUrl = extractVideoResultUrl(nested);
    if (nestedUrl) return nestedUrl;
  }
  const match = value.match(/https?:\/\/[^\s"']+\.mp4(?:\?[^\s"']*)?/i);
  return match?.[0];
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

async function waitForDeferredToolResult(
  testAgentId: string,
  toolExecutionId: string
): Promise<any> {
  let waitResult:
    | {
        success: boolean;
        error?: string;
        response: string;
        rawResult?: any;
      }
    | undefined;

  for (let attempt = 1; attempt <= DEFERRED_WAIT_MAX_ATTEMPTS; attempt += 1) {
    waitResult = await harness.executeTool(
      'p1_system',
      {
        action: 'wait',
        seconds: TOOL_WAIT_SECONDS,
        tool_execution_id: toolExecutionId,
        poll_interval_ms: 1000,
      } as any,
      testAgentId,
      {
        timeout: TOOL_TIMEOUT_MS,
        sessionId: SESSION_ID,
        reason: `Wait for deferred custom tool execution ${toolExecutionId} (attempt ${attempt}/${DEFERRED_WAIT_MAX_ATTEMPTS})`,
      }
    );

    if (waitResult.success) break;

    const waitError = waitResult.error || waitResult.response || 'wait failed';
    const retryable =
      /deferred tool execution exceeded recovery timeout/i.test(waitError) ||
      /still running in the background/i.test(waitError);
    if (!retryable || attempt >= DEFERRED_WAIT_MAX_ATTEMPTS) {
      throw new Error(waitError);
    }
    await new Promise(resolve => setTimeout(resolve, DEFERRED_WAIT_RETRY_DELAY_MS));
  }

  if (!waitResult?.success) {
    throw new Error(waitResult?.error || waitResult?.response || 'wait failed');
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

  return unwrapNestedResult(responseText);
}

async function waitForFile(filePath: string, timeoutMs = 60_000): Promise<boolean> {
  const deadline = Date.now() + Math.max(0, timeoutMs);
  while (Date.now() < deadline) {
    if (fs.existsSync(filePath)) return true;
    await new Promise(resolve => setTimeout(resolve, 250));
  }
  return fs.existsSync(filePath);
}

function sha256File(filePath: string): string {
  const buf = fs.readFileSync(filePath);
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function bestEffortOpen(filePath: string) {
  try {
    execFileSync('open', [filePath], { stdio: 'ignore' });
  } catch {
    // ignore
  }
}

async function invokeCustomTool(
  testAgentId: string,
  toolName: string,
  payload: Record<string, unknown>
): Promise<any> {
  const result = await harness.executeCustomTool(
    'p1_custom',
    { action: 'invoke', x_aglit_tool_name: toolName, payload },
    testAgentId,
    { timeout: TOOL_TIMEOUT_MS, sessionId: SESSION_ID }
  );

  if (!result.success) {
    const errorText = result.error || 'Invoke failed';
    const deferredExecutionId = extractToolExecutionId(errorText);
    if (deferredExecutionId) {
      const deferredResult = await waitForDeferredToolResult(testAgentId, deferredExecutionId);
      trackBrowserResult(tabCleanupTracker, deferredResult);
      return deferredResult;
    }
    throw new Error(errorText);
  }

  const parsed = normalizeParsedResult(parseToolResultJson(result));
  const parsedResult = unwrapNestedResult(parsed);
  if (typeof parsedResult === 'string') {
    const deferredExecutionId = extractToolExecutionId(parsedResult);
    if (deferredExecutionId) {
      const deferredResult = await waitForDeferredToolResult(testAgentId, deferredExecutionId);
      trackBrowserResult(tabCleanupTracker, deferredResult);
      return deferredResult;
    }
    if (/tool .* failed|error|timed out|timeout/i.test(parsedResult)) {
      throw new Error(parsedResult);
    }
  }
  if (parsedResult?.success === false) {
    const errorText =
      typeof parsedResult?.error === 'string' ? parsedResult.error : 'Unknown error';
    const deferredExecutionId = extractToolExecutionId(errorText);
    if (deferredExecutionId) {
      const deferredResult = await waitForDeferredToolResult(testAgentId, deferredExecutionId);
      trackBrowserResult(tabCleanupTracker, deferredResult);
      return deferredResult;
    }
    throw new Error(errorText);
  }
  trackBrowserResult(tabCleanupTracker, parsedResult);
  return parsedResult;
}

async function main() {
  console.log('🧪 chatgpt_to_grok_video E2E');
  console.log('='.repeat(40));

  const available = await harness.ensureServerAvailable({ attempts: 10, delayMs: 1000 });
  if (!available) {
    console.error('❌ Server not available. Start with "pnpm run dev".');
    await cleanupHarness();
    process.exit(1);
  }

  const agent = await harness.createTestAgent({
    name: 'chatgpt_to_grok_video_e2e',
    toolIds: ['p1_custom', 'p1_browser', 'p1_desktop', 'p1_file', 'p1_system'],
    hidden: true,
  });
  testAgentId = agent.id;

  try {
    const chatgptOpen = await invokeCustomTool(testAgentId, 'custom_web_chatgpt', {
      action: 'open',
      waitMs: 0,
    });
    console.log(typeof chatgptOpen?.url === 'string' ? '✅ chatgpt open' : '❌ chatgpt open');

    const gen = await invokeCustomTool(testAgentId, 'custom_web_chatgpt', {
      action: 'generate_image',
      prompt: 'Create an image: a potato jumping on a rainbow',
      resultWaitMs: IMAGE_WAIT_MS,
      waitMs: 0,
    });

    const genPath = extractDownloadedImagePath(gen) || '';
    if (!genPath || !(await waitForFile(genPath, 120_000))) {
      throw new Error('ChatGPT generate_image did not produce a downloadedImagePath');
    }
    bestEffortOpen(genPath);
    console.log('✅ chatgpt generate ->', genPath);

    const edit = await invokeCustomTool(testAgentId, 'custom_web_chatgpt', {
      action: 'edit_image',
      imageFilePath: genPath,
      prompt:
        'Edit this image: make the potato a sweet potato (keep the rainbow and the overall style)',
      resultWaitMs: IMAGE_WAIT_MS,
      waitMs: 0,
    });

    if (!edit || typeof edit !== 'object') {
      console.log('❌ edit_image raw result:', edit);
    }
    const editPath = extractDownloadedImagePath(edit) || '';
    if (!editPath) {
      console.log(
        '❌ edit_image missing downloadedImagePath. keys=',
        edit && typeof edit === 'object' ? Object.keys(edit as any) : null
      );
    }
    if (!editPath || !(await waitForFile(editPath, 120_000))) {
      throw new Error('ChatGPT edit_image did not produce a downloadedImagePath');
    }

    const genHash = sha256File(genPath);
    const editHash = sha256File(editPath);
    if (genHash === editHash) {
      throw new Error(
        'ChatGPT edit_image produced the same bytes as generate_image (edit likely failed)'
      );
    }

    bestEffortOpen(editPath);
    console.log('✅ chatgpt edit ->', editPath);

    const grokOpen = await invokeCustomTool(testAgentId, 'custom_web_grok', {
      action: 'open',
      waitMs: 0,
    });
    console.log(typeof grokOpen?.url === 'string' ? '✅ grok open' : '❌ grok open');

    const video = await invokeCustomTool(testAgentId, 'custom_web_grok', {
      action: 'imagine',
      imagineType: 'video',
      prompt:
        'Use the provided start image. Create a short looping video of the sweet potato happily jumping along the rainbow with sparkles.',
      startImageFilePath: editPath,
      generationTimeoutMs: VIDEO_WAIT_MS,
      downloadResult: true,
      downloadResultTimeoutMs: VIDEO_WAIT_MS,
      autoPlayResult: true,
      waitMs: 800,
    });

    const maybeError = typeof video?.error === 'string' ? video.error : null;
    if (maybeError && maybeError.includes('not_logged_in_or_blocked')) {
      throw new Error('Grok is not logged in / blocked (not_logged_in_or_blocked)');
    }

    const videoPath = extractDownloadedVideoPath(video) || '';
    if (videoPath && (await waitForFile(videoPath, 120_000))) {
      bestEffortOpen(videoPath);
      console.log('✅ grok video ->', videoPath);
    } else {
      const resultUrl = extractVideoResultUrl(video);
      const found = (video as any)?.data?.result?.found === true;
      if (found && resultUrl) {
        console.log('⚠️ grok video download unavailable; using result URL fallback ->', resultUrl);
      } else {
        console.log(
          '❌ grok video raw result:',
          typeof video === 'string'
            ? video.slice(0, 6000)
            : JSON.stringify(video, null, 2).slice(0, 6000)
        );
        throw new Error('Grok video did not download a result file');
      }
    }

    console.log('='.repeat(40));
    console.log('✅ PASS');
  } finally {
    await cleanupHarness();
  }
}

main().catch(async error => {
  console.error('❌ FAIL:', error instanceof Error ? error.message : String(error));
  await cleanupHarness();
  process.exit(1);
});
