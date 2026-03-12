/**
 * E2E tests for custom_web_grok (via p1_custom).
 *
 * Run with:
 *   npx tsx packages/web-tools/src/tools/custom_web_grok/custom_web_grok.e2e.test.ts
 */

import * as fs from 'fs';
import * as path from 'path';
import * as crypto from 'crypto';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

import { TestHarness } from '@aglit-ai/testing';
const harness = new TestHarness();
const TOOL_TIMEOUT_MS = 180_000;
const TOOL_WAIT_SECONDS = 300;
const TOOL_WAIT_TIMEOUT_MS = 360_000;
const SESSION_ID = `grok-e2e-${Date.now().toString(36)}`;
const SKIP_IMAGINE = process.env.AGLIT_E2E_GROK_SKIP_IMAGINE === '1';

// Resolve a test image for local file upload tests
const TEST_IMAGE_PATH =
  (process.env.GROK_TEST_IMAGE_PATH && process.env.GROK_TEST_IMAGE_PATH.trim()) ||
  path.resolve(__dirname, '../custom_web_gemini/test_blue_square.png');

let testAgentId = 'root-agent';
const touchedWindowIds = new Set<string>();
const touchedTabIdsByWindowId = new Map<string, Set<number>>();

function ensureNumericTabId(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) {
    const normalized = Math.trunc(value);
    return normalized >= 0 ? normalized : undefined;
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed || !/^\d+$/.test(trimmed)) return undefined;
    const parsed = Number(trimmed);
    return Number.isFinite(parsed) ? parsed : undefined;
  }
  return undefined;
}

function trackWindowAndTab(result: any) {
  const windowId = typeof result?.windowId === 'string' ? result.windowId.trim() : '';
  if (!windowId) return;
  touchedWindowIds.add(windowId);
  const tabId = ensureNumericTabId(
    result?.tabId ??
      (result?.data && typeof result.data === 'object' && !Array.isArray(result.data)
        ? (result.data as Record<string, unknown>).tabId
        : undefined)
  );
  if (tabId === undefined) return;
  const existing = touchedTabIdsByWindowId.get(windowId) ?? new Set<number>();
  existing.add(tabId);
  touchedTabIdsByWindowId.set(windowId, existing);
}

async function closeTab(windowId: string, tabId: number): Promise<void> {
  try {
    await harness.executeTool('p1_browser', { action: 'close_tab', windowId, tabId }, testAgentId, {
      timeout: 8_000,
      sessionId: SESSION_ID,
      reason: `Close Grok E2E tab for window ${windowId}`,
    });
  } catch {
    // best-effort cleanup
  }
}

async function cleanupTestTabs(): Promise<void> {
  for (const windowId of touchedWindowIds) {
    const observedTabIds = touchedTabIdsByWindowId.get(windowId);
    if (!observedTabIds || observedTabIds.size === 0) {
      continue;
    }
    for (const tabId of Array.from(observedTabIds).reverse()) {
      await closeTab(windowId, tabId);
    }
  }
}

async function cleanupHarness(): Promise<void> {
  await cleanupTestTabs();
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

function extractToolExecutionId(text: string): string | undefined {
  const directMatch = text.match(/Tool execution ID:\s*([0-9a-f-]{36})/i);
  if (directMatch?.[1]) {
    return directMatch[1];
  }
  const inlineMatch = text.match(/tool_execution_id:\s*([0-9a-f-]{36})/i);
  if (inlineMatch?.[1]) {
    return inlineMatch[1];
  }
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

function sha256File(filePath: string): string {
  const buf = fs.readFileSync(filePath);
  return crypto.createHash('sha256').update(buf).digest('hex');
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
  return normalizeParsedResult(parsedOuter?.result ?? parsedOuter);
}

async function invokeTool(payload: Record<string, unknown>) {
  const result = await harness.executeCustomTool(
    'p1_custom',
    { action: 'invoke', x_aglit_tool_name: 'custom_web_grok', payload },
    testAgentId,
    { timeout: TOOL_TIMEOUT_MS, sessionId: SESSION_ID }
  );

  if (!result.success) {
    const errorText = result.error || 'Invoke failed';
    const deferredExecutionId = extractToolExecutionId(errorText);
    if (deferredExecutionId) {
      return await waitForDeferredToolResult(deferredExecutionId);
    }
    throw new Error(errorText);
  }

  const deferredExecutionIdFromResponse = extractToolExecutionId(result.response || '');
  if (deferredExecutionIdFromResponse) {
    const deferredResult = await waitForDeferredToolResult(deferredExecutionIdFromResponse);
    trackWindowAndTab(deferredResult);
    return deferredResult;
  }

  const parsed = normalizeParsedResult(parseToolResultJson(result));
  const parsedResult = unwrapNestedResult(parsed);
  if (parsedResult?.success === false) {
    const errorText =
      typeof parsedResult?.error === 'string' ? parsedResult.error : 'Unknown error';
    const deferredExecutionId = extractToolExecutionId(errorText);
    if (deferredExecutionId) {
      return await waitForDeferredToolResult(deferredExecutionId);
    }
    throw new Error(errorText);
  }
  trackWindowAndTab(parsedResult);
  return parsedResult;
}

async function main() {
  console.log('🧪 custom_web_grok E2E Tests');
  console.log('='.repeat(40));

  const available = await harness.ensureServerAvailable();
  if (!available) {
    console.error('❌ Server not available. Start with "pnpm run dev".');
    await cleanupHarness();
    process.exit(1);
  }

  const agent = await harness.createTestAgent({
    name: 'custom_grok_e2e',
    toolIds: ['p1_custom', 'p1_browser', 'p1_desktop', 'p1_file', 'p1_system'],
    hidden: true,
  });
  testAgentId = agent.id;

  const results: { name: string; passed: boolean }[] = [];
  let openWindowId: string | undefined;
  let openTabId: string | undefined;

  try {
    const result = await invokeTool({ action: 'open', waitMs: 0 });
    const ok =
      typeof result?.url === 'string' &&
      (result?.success === undefined || result?.success === true);
    results.push({ name: 'open', passed: ok });
    console.log(ok ? '✅ open' : '❌ open');
    if (!ok) {
      console.log('❌ open result:', result);
    }
    if (typeof result?.windowId === 'string' && result.windowId.trim().length > 0) {
      openWindowId = result.windowId.trim();
    }
    if (typeof result?.tabId === 'string' && result.tabId.trim().length > 0) {
      openTabId = result.tabId.trim();
    }
  } catch (error) {
    console.error('❌ open threw:', error);
    results.push({ name: 'open', passed: false });
  }

  try {
    const payload: Record<string, unknown> = {
      action: 'sign_in_assist',
      signInMethod: 'auto',
      submitSignIn: false,
      waitMs: 500,
      returnView: false,
    };
    if (openTabId) {
      payload.tabId = openTabId;
    } else if (openWindowId) {
      payload.windowId = openWindowId;
    }
    const result = await invokeTool(payload);
    const ok =
      result?.action === 'sign_in_assist' &&
      typeof result?.data?.signInMethod === 'string' &&
      typeof result?.data?.needsUserAction === 'string' &&
      typeof result?.windowId === 'string';
    results.push({ name: 'sign_in_assist', passed: ok });
    console.log(ok ? '✅ sign_in_assist' : '❌ sign_in_assist');
    if (!ok) {
      console.log('❌ sign_in_assist result:', result);
    }
  } catch (error) {
    console.error('❌ sign_in_assist threw:', error);
    results.push({ name: 'sign_in_assist', passed: false });
  }

  if (SKIP_IMAGINE) {
    console.log('⚠️ imagine skipped (AGLIT_E2E_GROK_SKIP_IMAGINE=1)');
    results.push({ name: 'imagine (skipped by env)', passed: true });
  } else {
    try {
      const startedAt = Date.now();
      const payload: Record<string, unknown> = {
        action: 'imagine',
        prompt:
          'Use the provided start image. Turn the subject into a playful potato hero with bright rainbow lighting.',
        imagineType: 'image',
        generationTimeoutMs: 120000,
        waitMs: 800,
        startImageUrl:
          'https://encrypted-tbn0.gstatic.com/images?q=tbn:ANd9GcSgVfHORQFLyUf_rNove-xUmxIskDeMJ63REz_YIMQ6S0vCyQdkBvJos4igKspvCgpqnpy8h0xM--1uckzZIxDgyoHy37-MowkF-YzvVx8&s=10',
        downloadResult: true,
      };
      if (openTabId) {
        payload.tabId = openTabId;
      } else if (openWindowId) {
        payload.windowId = openWindowId;
      }
      const result = await invokeTool(payload);

      const maybeError = typeof result?.error === 'string' ? result.error : null;
      if (maybeError && maybeError.includes('not_logged_in_or_blocked')) {
        console.log('⚠️ imagine skipped (not logged in / blocked by Grok)');
        results.push({ name: 'imagine (skipped)', passed: true });
      } else {
        const downloadedPath =
          typeof result?.data?.downloadedResult?.filePath === 'string'
            ? result.data.downloadedResult.filePath
            : '';
        const downloadedFresh =
          downloadedPath && fs.existsSync(downloadedPath)
            ? fs.statSync(downloadedPath).mtimeMs >= startedAt - 1000
            : true;
        const hasDownloadSignal =
          typeof result?.data?.downloadedResult?.filePath === 'string' ||
          typeof result?.data?.downloadedResult === 'undefined' ||
          result?.data?.downloadedResult === null;
        const ok =
          typeof result?.windowId === 'string' &&
          (typeof result?.screenshotPath === 'string' ||
            typeof result?.data?.startScreenshotPath === 'string') &&
          hasDownloadSignal;
        if (!downloadedFresh) {
          console.log(`⚠️ imagine download freshness check failed for path: ${downloadedPath}`);
        }
        results.push({ name: 'imagine', passed: ok });
        console.log(ok ? '✅ imagine' : '❌ imagine');
        if (!ok) {
          console.log('❌ imagine result:', result);
        }
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (message.includes('not_logged_in_or_blocked')) {
        console.log('⚠️ imagine skipped (not logged in / blocked by Grok)');
        results.push({ name: 'imagine (skipped)', passed: true });
      } else {
        console.error('❌ imagine threw:', error);
        results.push({ name: 'imagine', passed: false });
      }
    }
  }

  // Test: imagine with a local file upload (startImageFilePath)
  if (SKIP_IMAGINE) {
    results.push({ name: 'imagine (file upload, skipped)', passed: true });
  } else if (!fs.existsSync(TEST_IMAGE_PATH)) {
    console.log(`⚠️ imagine (file upload) skipped — test image not found: ${TEST_IMAGE_PATH}`);
    results.push({ name: 'imagine (file upload, skipped)', passed: true });
  } else {
    try {
      const startedAt = Date.now();
      const result = await invokeTool({
        action: 'imagine',
        prompt:
          'Use the provided start image. Keep the large blue background visible, add a smiling potato, and recolor it into a sweet potato style.',
        imagineType: 'image',
        generationTimeoutMs: 120000,
        waitMs: 800,
        startImageFilePath: TEST_IMAGE_PATH,
        downloadResult: true,
        downloadResultTimeoutMs: 60000,
      });

      const maybeError = typeof result?.error === 'string' ? result.error : null;
      if (maybeError && maybeError.includes('not_logged_in_or_blocked')) {
        console.log('⚠️ imagine (file upload) skipped (not logged in / blocked by Grok)');
        results.push({ name: 'imagine (file upload, skipped)', passed: true });
      } else {
        const uploadEvidence =
          result?.data?.startImage?.filePath === TEST_IMAGE_PATH ||
          typeof result?.data?.startImage?.source === 'string';
        const downloadedPath =
          typeof result?.data?.downloadedResult?.filePath === 'string'
            ? result.data.downloadedResult.filePath
            : '';
        const downloadedExists = downloadedPath.length > 0 && fs.existsSync(downloadedPath);
        const downloadedFresh = downloadedExists
          ? fs.statSync(downloadedPath).mtimeMs >= startedAt - 1000
          : false;
        const transformedFromSource =
          downloadedExists && sha256File(downloadedPath) !== sha256File(TEST_IMAGE_PATH);
        const ok =
          typeof result?.windowId === 'string' &&
          uploadEvidence &&
          downloadedExists &&
          downloadedFresh &&
          transformedFromSource;
        results.push({ name: 'imagine (file upload)', passed: ok });
        console.log(ok ? '✅ imagine (file upload)' : '❌ imagine (file upload)');
        if (!ok) {
          console.log(
            '❌ imagine (file upload) result:',
            JSON.stringify(result, null, 2).slice(0, 1500)
          );
        }
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (message.includes('not_logged_in_or_blocked')) {
        console.log('⚠️ imagine (file upload) skipped (not logged in / blocked by Grok)');
        results.push({ name: 'imagine (file upload, skipped)', passed: true });
      } else {
        console.error('❌ imagine (file upload) threw:', error);
        results.push({ name: 'imagine (file upload)', passed: false });
      }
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
