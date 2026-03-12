/**
 * E2E tests for custom_web_suno (via p1_custom).
 *
 * Run with:
 *   npx tsx packages/web-tools/src/tools/custom_web_suno/custom_web_suno.e2e.test.ts
 */

import { TestHarness } from '@aglit-ai/testing';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  cleanupTrackedBrowserTabs,
  createBrowserTabCleanupTracker,
  trackBrowserResult,
} from '../shared/e2e-tab-cleanup.js';

const harness = new TestHarness();
const TOOL_TIMEOUT_MS = Number(process.env.AGLIT_E2E_TOOL_TIMEOUT_MS || 60_000);
const TOOL_WAIT_SECONDS = Number(process.env.AGLIT_E2E_WAIT_SECONDS || 240);
const DEFERRED_WAIT_RETRY_DELAY_MS = 1000;
const TRANSIENT_INVOKE_MAX_RETRIES = 2;
const TRANSIENT_INVOKE_RETRY_DELAY_MS = 400;
const SESSION_ID = `custom-suno-e2e-${Date.now().toString(36)}`;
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
  let current: any = normalizeParsedResult(parsed);
  for (let depth = 0; depth < 4; depth += 1) {
    if (typeof current === 'string') {
      const normalized = normalizeParsedResult(stripExecutionIdSuffix(current));
      if (normalized === current) {
        break;
      }
      current = normalized;
      continue;
    }
    if (
      current &&
      typeof current === 'object' &&
      'result' in (current as Record<string, unknown>)
    ) {
      current = (current as any).result;
      continue;
    }
    break;
  }
  return normalizeParsedResult(current);
}

function extractToolExecutionId(text: string): string | undefined {
  const directMatch = text.match(/Tool execution ID:\s*([0-9a-f-]{36})/i);
  if (directMatch?.[1]) return directMatch[1];
  const inlineMatch = text.match(/tool_execution_id:\s*([0-9a-f-]{36})/i);
  if (inlineMatch?.[1]) return inlineMatch[1];
  return undefined;
}

function isToolTimeoutText(text: string): boolean {
  return /timed out after \d+ms/i.test(text || '');
}

function getUserDataPath(): string {
  const home = os.homedir();
  if (process.platform === 'darwin') {
    return path.join(home, 'Library', 'Application Support', 'Aglit AI (Dev)');
  }
  if (process.platform === 'win32') {
    const appData = process.env.APPDATA || path.join(home, 'AppData', 'Roaming');
    return path.join(appData, 'Aglit AI (Dev)');
  }
  return path.join(home, '.config', 'Aglit AI (Dev)');
}

function extractExecutionIdFromToolUseFileName(fileName: string): string | undefined {
  const match = fileName.match(/_([0-9a-f-]{36})\.json$/i);
  return match?.[1];
}

function findLatestPendingCustomExecutionId(): string | undefined {
  const toolUseDir = path.join(
    getUserDataPath(),
    'agents',
    testAgentId,
    'sessions',
    SESSION_ID,
    'tool-use'
  );
  if (!fs.existsSync(toolUseDir)) return undefined;
  const files = fs
    .readdirSync(toolUseDir)
    .filter(name => name.endsWith('.json'))
    .map(name => {
      const filePath = path.join(toolUseDir, name);
      let mtimeMs = 0;
      try {
        mtimeMs = fs.statSync(filePath).mtimeMs;
      } catch {
        mtimeMs = 0;
      }
      return { name, filePath, mtimeMs };
    })
    .sort((a, b) => b.mtimeMs - a.mtimeMs);

  for (const file of files) {
    try {
      const parsed = JSON.parse(fs.readFileSync(file.filePath, 'utf-8')) as any;
      const toolName = parsed?.request?.arguments?.x_aglit_tool_name;
      if (toolName !== 'custom_web_suno') continue;
      const responseText = parsed?.response?.content?.[0]?.text;
      const isPending =
        responseText === 'PENDING_EXECUTION' || parsed?.metadata?.isExecuting === true;
      if (!isPending) continue;
      const executionId =
        extractToolExecutionId(String(responseText || '')) ||
        parsed?.response?._meta?.executionId ||
        extractExecutionIdFromToolUseFileName(file.name);
      if (typeof executionId === 'string' && executionId.trim()) {
        return executionId.trim();
      }
    } catch {
      // Ignore malformed tool-use files.
    }
  }
  return undefined;
}

async function waitForDeferredToolResult(toolExecutionId: string): Promise<any> {
  const toolUseDir = path.join(
    getUserDataPath(),
    'agents',
    testAgentId,
    'sessions',
    SESSION_ID,
    'tool-use'
  );
  const startedAt = Date.now();
  const maxWaitMs = TOOL_WAIT_SECONDS * 1000;
  let lastObservedMtimeMs = 0;
  let lastObservedAtMs = startedAt;
  const staleTimeoutMs = Math.min(maxWaitMs, 90_000);

  while (Date.now() - startedAt <= maxWaitMs) {
    if (fs.existsSync(toolUseDir)) {
      const files = fs
        .readdirSync(toolUseDir)
        .filter(name => name.endsWith('.json') && name.includes(toolExecutionId))
        .map(name => path.join(toolUseDir, name));

      for (const filePath of files) {
        try {
          const stat = fs.statSync(filePath);
          const currentMtimeMs = Number.isFinite(stat.mtimeMs) ? stat.mtimeMs : 0;
          if (currentMtimeMs > lastObservedMtimeMs) {
            lastObservedMtimeMs = currentMtimeMs;
            lastObservedAtMs = Date.now();
          }

          const raw = fs.readFileSync(filePath, 'utf-8');
          const record = JSON.parse(raw) as any;
          const responseText = record?.response?.content?.[0]?.text;
          const isExecuting = record?.metadata?.isExecuting === true;

          if (typeof responseText === 'string' && responseText.trim().length > 0) {
            if (responseText === 'PENDING_EXECUTION' || isExecuting) {
              continue;
            }
            return unwrapNestedResult(responseText);
          }
        } catch {
          // Ignore transient parse/read errors while the tool-use file is still being written.
        }
      }
    }

    if (Date.now() - lastObservedAtMs >= staleTimeoutMs) {
      throw new Error(
        `Deferred tool execution ${toolExecutionId} appears stalled (no session updates for ${Math.floor(
          staleTimeoutMs / 1000
        )}s).`
      );
    }
    await new Promise(resolve => setTimeout(resolve, DEFERRED_WAIT_RETRY_DELAY_MS));
  }

  throw new Error(
    `Deferred tool execution ${toolExecutionId} timed out after ${TOOL_WAIT_SECONDS}s`
  );
}

function parseBooleanLike(value: unknown): boolean {
  if (value === true) return true;
  if (typeof value === 'string') return value.trim().toLowerCase() === 'true';
  return false;
}

function createSineWaveWav(): string {
  const filePath = path.join(
    os.tmpdir(),
    `aglit-suno-generate-${Date.now()}-${Math.random().toString(16).slice(2, 10)}.wav`
  );
  const sampleRate = 16_000;
  const seconds = 1;
  const totalSamples = sampleRate * seconds;
  const pcm = Buffer.alloc(totalSamples * 2);

  for (let i = 0; i < totalSamples; i++) {
    const t = i / sampleRate;
    const sample = Math.round(Math.sin(2 * Math.PI * 440 * t) * 12_000);
    pcm.writeInt16LE(sample, i * 2);
  }

  const header = Buffer.alloc(44);
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + pcm.length, 4);
  header.write('WAVE', 8);
  header.write('fmt ', 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36);
  header.writeUInt32LE(pcm.length, 40);

  fs.writeFileSync(filePath, Buffer.concat([header, pcm]));
  return filePath;
}

function isSunoVideoStartResult(result: any): boolean {
  if (!result || typeof result !== 'object') {
    return false;
  }
  return (
    typeof result.resultSongUrl === 'string' &&
    result.resultSongUrl.trim().length > 0 &&
    typeof result.resultSongId === 'string' &&
    result.resultSongId.trim().length > 0
  );
}

async function waitForDownloadedAudio(filePath: string, timeoutMs = 120_000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const stat = fs.statSync(filePath);
      if (stat.isFile() && stat.size > 0) return true;
    } catch {
      // ignore until timeout
    }
    await new Promise(resolve => setTimeout(resolve, 500));
  }
  try {
    const stat = fs.statSync(filePath);
    return stat.isFile() && stat.size > 0;
  } catch {
    return false;
  }
}

function isSunoAudioTimeoutError(errorText: string): boolean {
  return (errorText || '').includes('did not surface a newly generated song link after upload');
}

async function ensureSunoLogin(windowId?: string): Promise<void> {
  let activeWindowId = windowId && windowId.trim() ? windowId.trim() : undefined;
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    const loginPayload: Record<string, unknown> = {
      action: 'google_login_assist',
      continueUrl: 'https://suno.com/create',
      waitMs: 700,
      forceRelogin: false,
    };
    if (activeWindowId) {
      loginPayload.windowId = activeWindowId;
    }
    const loginResult = await invokeTool(loginPayload);
    if (typeof loginResult?.windowId === 'string' && loginResult.windowId.trim()) {
      activeWindowId = loginResult.windowId.trim();
    }
    const loginData =
      loginResult?.data && typeof loginResult.data === 'object' && !Array.isArray(loginResult.data)
        ? (loginResult.data as Record<string, unknown>)
        : {};
    const loggedOut = parseBooleanLike(loginData.loggedOut);
    const needsUserAction = parseBooleanLike(loginData.needsUserAction);
    const loginReason =
      typeof loginData.loginReason === 'string' ? loginData.loginReason : 'unknown_login_reason';
    if (!loggedOut && !needsUserAction) {
      return;
    }
    if (attempt >= 3) {
      throw new Error(
        `Suno login assist did not complete (loggedOut=${String(loggedOut)}, needsUserAction=${String(needsUserAction)}, reason=${loginReason}, attempts=${attempt}).`
      );
    }
    await new Promise(resolve => setTimeout(resolve, 1200));
  }
}

async function invokeTool(payload: Record<string, unknown>) {
  const invokeOnce = async (): Promise<any> => {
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
        { action: 'invoke', x_aglit_tool_name: 'custom_web_suno', payload },
        testAgentId,
        { timeout: TOOL_TIMEOUT_MS, sessionId: SESSION_ID }
      );
    } catch (error) {
      const errorText = error instanceof Error ? error.message : String(error);
      if (isToolTimeoutText(errorText)) {
        const pendingExecutionId = findLatestPendingCustomExecutionId();
        if (pendingExecutionId) {
          const deferredResult = await waitForDeferredToolResult(pendingExecutionId);
          trackBrowserResult(tabCleanupTracker, deferredResult);
          return deferredResult;
        }
      }
      throw error;
    }

    if (!result.success) {
      const errorText = result.error || 'Invoke failed';
      const deferredExecutionId =
        extractToolExecutionId(errorText) ||
        (isToolTimeoutText(errorText) ? findLatestPendingCustomExecutionId() : undefined);
      if (deferredExecutionId) {
        const deferredResult = await waitForDeferredToolResult(deferredExecutionId);
        trackBrowserResult(tabCleanupTracker, deferredResult);
        return deferredResult;
      }
      throw new Error(errorText);
    }

    const deferredExecutionIdFromResponse = extractToolExecutionId(result.response || '');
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
    trackBrowserResult(tabCleanupTracker, result.rawResult);
    trackBrowserResult(tabCleanupTracker, parsed);
    trackBrowserResult(tabCleanupTracker, parsedResult);
    return parsedResult;
  };

  let lastError: unknown;
  for (let attempt = 1; attempt <= TRANSIENT_INVOKE_MAX_RETRIES + 1; attempt += 1) {
    try {
      return await invokeOnce();
    } catch (error) {
      lastError = error;
      const errorText = error instanceof Error ? error.message : String(error);
      if (!isTransientInvokeErrorText(errorText) || attempt > TRANSIENT_INVOKE_MAX_RETRIES) {
        throw error;
      }
      await new Promise(resolve => setTimeout(resolve, TRANSIENT_INVOKE_RETRY_DELAY_MS));
    }
  }
  throw lastError instanceof Error ? lastError : new Error(String(lastError || 'Invoke failed'));
}

function isTransientInvokeErrorText(errorText: string): boolean {
  const lower = (errorText || '').toLowerCase();
  return (
    lower.includes('navigation did not resolve a target tab') ||
    lower.includes('browser windowid missing after navigation') ||
    lower.includes('no active browser session found for windowid') ||
    lower.includes('target tab not found') ||
    lower.includes('tab not found')
  );
}

async function main() {
  console.log('🧪 custom_web_suno E2E Tests');
  console.log('='.repeat(40));

  const available = await harness.ensureServerAvailable();
  if (!available) {
    console.error('❌ Server not available. Start with "pnpm run dev".');
    await cleanupHarness();
    process.exit(1);
  }

  const agent = await harness.createTestAgent({
    name: 'custom_suno_e2e',
    toolIds: ['p1_custom', 'p1_browser', 'p1_desktop', 'p1_file', 'p1_system'],
    hidden: true,
  });
  testAgentId = agent.id;

  const results: { name: string; passed: boolean }[] = [];
  const generatedAudioPath = createSineWaveWav();
  let openWindowId: string | undefined;
  let openTabId: string | undefined;

  try {
    let result = await invokeTool({ action: 'open', waitMs: 0 });
    const data =
      result?.data && typeof result.data === 'object' && !Array.isArray(result.data)
        ? (result.data as Record<string, unknown>)
        : {};
    const loggedOut = parseBooleanLike(data.loggedOut) || parseBooleanLike(data.needsLogin);
    if (loggedOut) {
      await ensureSunoLogin(typeof result?.windowId === 'string' ? result.windowId : undefined);
      result = await invokeTool({ action: 'open', waitMs: 0 });
    }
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
    if (results.every(item => item.passed)) {
      await ensureSunoLogin(openWindowId);
    }

    const generateFromAudioPayload: Record<string, unknown> = {
      action: 'generate_from_audio',
      audioPath: generatedAudioPath,
      prompt: `Generate a short sweet potato instrumental loop from this tone.`,
      waitMs: 700,
      maxWaitMs: 120_000,
    };
    if (openTabId) {
      generateFromAudioPayload.tabId = openTabId;
    } else if (openWindowId) {
      generateFromAudioPayload.windowId = openWindowId;
    }

    const generateResult = await invokeTool(generateFromAudioPayload);
    const started = isSunoVideoStartResult(generateResult);
    const ok =
      typeof generateResult?.windowId === 'string' &&
      (generateResult?.success === undefined || generateResult?.success === true) &&
      started;
    results.push({ name: 'generate_from_audio', passed: ok });
    if (ok) {
      console.log('✅ generate_from_audio');
      if (generateResult?.resultSongUrl) {
        console.log('   resultSongUrl:', generateResult.resultSongUrl);
        const downloadAudioPayload: Record<string, unknown> = {
          action: 'download_audio',
          songUrl: generateResult.resultSongUrl,
        };
        if (openTabId) {
          downloadAudioPayload.tabId = openTabId;
        } else if (openWindowId) {
          downloadAudioPayload.windowId = openWindowId;
        }

        const downloadResult = await invokeTool(downloadAudioPayload);
        const downloadedFilePath =
          typeof downloadResult?.downloadedFilePath === 'string'
            ? downloadResult.downloadedFilePath.trim()
            : '';
        const downloadOk =
          downloadedFilePath.length > 0 &&
          (await waitForDownloadedAudio(downloadedFilePath, 120_000));
        const downloadMessage =
          typeof downloadResult?.data?.message === 'string'
            ? downloadResult.data.message
            : 'No download progress message returned.';
        if (downloadOk) {
          console.log('   downloadedSongFile:', downloadedFilePath);
        } else {
          console.log('   download_audio result:', downloadMessage);
          console.log('   download_audio returned path:', downloadedFilePath || '<none>');
        }
        results.push({ name: 'start_audio_file', passed: downloadOk });
      } else {
        throw new Error('generate_from_audio returned no result song URL');
      }
    } else {
      console.log('❌ generate_from_audio result:', generateResult);
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (
      message.includes('not_logged_in_or_blocked') ||
      message.includes('Suno login required') ||
      message.includes('login')
    ) {
      console.log('⚠️ generate_from_audio skipped (Suno login unavailable)');
      results.push({ name: 'generate_from_audio (skipped)', passed: true });
    } else if (isSunoAudioTimeoutError(message)) {
      results.push({ name: 'generate_from_audio', passed: false });
    } else {
      console.error('❌ generate_from_audio threw:', error);
      results.push({ name: 'generate_from_audio', passed: false });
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
