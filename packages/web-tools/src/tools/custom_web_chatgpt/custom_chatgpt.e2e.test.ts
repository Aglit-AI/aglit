/**
 * E2E tests for custom_web_chatgpt (via p1_custom).
 *
 * Run with:
 *   npx tsx packages/web-tools/src/tools/custom_web_chatgpt/custom_web_chatgpt.e2e.test.ts
 */

import { TestHarness } from '@aglit-ai/testing';
import fs from 'node:fs';
import crypto from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import {
  cleanupTrackedBrowserTabs,
  createBrowserTabCleanupTracker,
  trackBrowserResult,
} from '../shared/e2e-tab-cleanup.js';

const harness = new TestHarness();
const TOOL_TIMEOUT_MS = Number(process.env.AGLIT_E2E_TOOL_TIMEOUT_MS || 90_000);
const IMAGE_WAIT_MS = Number(process.env.AGLIT_E2E_IMAGE_WAIT_MS || 90_000);
const TOOL_WAIT_SECONDS = Number(process.env.AGLIT_E2E_WAIT_SECONDS || 120);
const DEFERRED_WAIT_RETRY_DELAY_MS = 1000;
const SESSION_ID = `custom-chatgpt-e2e-${Date.now().toString(36)}`;

function normalizeFilePath(value: string): string {
  return String(value || '')
    .replace(/[\u0000-\u001f\u007f\u200b-\u200d\u2060\ufeff]/g, '')
    .trim();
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
    if (typeof parsed?.response === 'string' && parsed.response.trim()) {
      return parsed.response;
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
  const clean = (text: string) => {
    let out = stripExecutionIdSuffix(text);
    const markers = ['\n\n📁 Full output:', '\n\n[Output truncated', '... [Output truncated'];
    for (const m of markers) {
      const idx = out.indexOf(m);
      if (idx !== -1) out = out.slice(0, idx);
    }
    return out.trim();
  };
  const cleaned = clean(parsed);
  try {
    return JSON.parse(cleaned);
  } catch {
    if (depth < 4) {
      const fullOutputText = tryLoadFullOutputText(rawText);
      if (fullOutputText) {
        return normalizeParsedResult(fullOutputText, depth + 1);
      }
    }
    const firstObj = cleaned.indexOf('{');
    const lastObj = cleaned.lastIndexOf('}');
    if (firstObj !== -1 && lastObj !== -1 && lastObj > firstObj) {
      try {
        return JSON.parse(cleaned.slice(firstObj, lastObj + 1));
      } catch {
        // ignore
      }
    }
    const firstArr = cleaned.indexOf('[');
    const lastArr = cleaned.lastIndexOf(']');
    if (firstArr !== -1 && lastArr !== -1 && lastArr > firstArr) {
      try {
        return JSON.parse(cleaned.slice(firstArr, lastArr + 1));
      } catch {
        // ignore
      }
    }
    return parsed;
  }
}

function unwrapNestedResult(value: any): any {
  let current = normalizeParsedResult(value);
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
      return normalizeFilePath(direct);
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
    const normalized = normalizeFilePath(decoded);
    if (normalized) return normalized;
  }
  return undefined;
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
      if (toolName !== 'custom_web_chatgpt') continue;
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
      // ignore malformed tool-use files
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

  while (Date.now() - startedAt <= maxWaitMs) {
    if (fs.existsSync(toolUseDir)) {
      const files = fs
        .readdirSync(toolUseDir)
        .filter(name => name.endsWith('.json') && name.includes(toolExecutionId))
        .map(name => path.join(toolUseDir, name));

      for (const filePath of files) {
        try {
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

          if (!isExecuting && responseText == null) {
            throw new Error(
              `Deferred tool execution ${toolExecutionId} finished without response text.`
            );
          }
        } catch {
          // Ignore transient parse/read errors while files are being written.
        }
      }
    }

    await new Promise(resolve => setTimeout(resolve, DEFERRED_WAIT_RETRY_DELAY_MS));
  }

  throw new Error(
    `Deferred tool execution ${toolExecutionId} timed out after ${TOOL_WAIT_SECONDS}s`
  );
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
      { action: 'invoke', x_aglit_tool_name: 'custom_web_chatgpt', payload },
      testAgentId,
      { timeout: TOOL_TIMEOUT_MS, sessionId: SESSION_ID }
    );
  } catch (error) {
    const errorText = error instanceof Error ? error.message : String(error || '');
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

  if (!result?.success) {
    const errorText = result.error || 'Invoke failed';
    const deferredExecutionId = extractToolExecutionId(errorText);
    const pendingExecutionId =
      deferredExecutionId ||
      (isToolTimeoutText(errorText) ? findLatestPendingCustomExecutionId() : undefined);
    if (pendingExecutionId) {
      const deferredResult = await waitForDeferredToolResult(pendingExecutionId);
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

  const parsed = unwrapNestedResult(parseToolResultJson(result));
  if (parsed?.success === false) {
    const errorText = typeof parsed?.error === 'string' ? parsed.error : 'Unknown error';
    const deferredExecutionId = extractToolExecutionId(errorText);
    if (deferredExecutionId) {
      const deferredResult = await waitForDeferredToolResult(deferredExecutionId);
      trackBrowserResult(tabCleanupTracker, deferredResult);
      return deferredResult;
    }
    throw new Error(errorText);
  }
  trackBrowserResult(tabCleanupTracker, parsed);
  return parsed;
}

let testAgentId = 'root-agent';
const tabCleanupTracker = createBrowserTabCleanupTracker();

async function cleanupHarness(): Promise<void> {
  await cleanupTrackedBrowserTabs({
    harness,
    tracker: tabCleanupTracker,
    agentId: testAgentId,
    sessionId: SESSION_ID,
  });
  await harness.cleanup();
}

async function waitForFile(path: string, timeoutMs = 10000): Promise<boolean> {
  const normalizedPath = normalizeFilePath(path);
  const deadline = Date.now() + Math.max(0, timeoutMs);
  while (Date.now() < deadline) {
    if (fs.existsSync(normalizedPath)) return true;
    await new Promise(resolve => setTimeout(resolve, 250));
  }
  return fs.existsSync(normalizedPath);
}

function sha256File(filePath: string): string {
  const buf = fs.readFileSync(filePath);
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function isFileFresh(filePath: string, startedAtMs: number): boolean {
  try {
    const stat = fs.statSync(filePath);
    return stat.mtimeMs >= startedAtMs - 1000;
  } catch {
    return false;
  }
}

async function main() {
  console.log('🧪 custom_web_chatgpt E2E Tests');
  console.log('='.repeat(40));

  const available = await harness.ensureServerAvailable({
    attempts: 10,
    delayMs: 1000,
    timeoutMs: 4000,
  });
  if (!available) {
    console.error('❌ Server not available. Start with "pnpm run dev".');
    await cleanupHarness();
    process.exit(1);
  }

  // Use a dedicated test agent with auto-approval. Without this, p1_custom can block on approval UI.
  const agent = await harness.createTestAgent({
    name: 'custom_chatgpt_e2e',
    toolIds: ['p1_custom', 'p1_browser', 'p1_desktop', 'p1_file', 'p1_system'],
    hidden: true,
  });
  testAgentId = agent.id;

  const results: { name: string; passed: boolean }[] = [];
  let openWindowId: string | undefined;
  let openTabId: string | undefined;

  try {
    let result = await invokeTool({ action: 'open', waitMs: 0 });
    let ok =
      typeof result?.url === 'string' &&
      (result?.success === undefined || result?.success === true);
    if (!ok) {
      await new Promise(resolve => setTimeout(resolve, 1500));
      result = await invokeTool({ action: 'open', waitMs: 0 });
      ok =
        typeof result?.url === 'string' &&
        (result?.success === undefined || result?.success === true);
    }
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

  let generatedPath: string | undefined;
  try {
    const startedAt = Date.now();
    const payload: Record<string, unknown> = {
      action: 'generate_image',
      prompt: 'Create an image: a potato jumping on a rainbow',
      resultWaitMs: IMAGE_WAIT_MS,
      waitMs: 0,
    };
    if (openTabId) {
      payload.tabId = openTabId;
    } else if (openWindowId) {
      payload.windowId = openWindowId;
    }
    const result = await invokeTool(payload);
    const filePath = extractDownloadedImagePath(result) || '';
    const exists = !!filePath && (await waitForFile(filePath, 60000));
    const fresh = exists ? isFileFresh(filePath, startedAt) : false;
    const ok = exists && fresh;
    results.push({ name: 'generate_image_download', passed: ok });
    console.log(ok ? '✅ generate_image_download' : '❌ generate_image_download');
    console.log('   elapsed_ms:', Date.now() - startedAt);
    if (!ok) {
      console.log('❌ generate_image result:', result);
      console.log('❌ generate_image path:', JSON.stringify(filePath));
      console.log('❌ generate_image exists_now:', filePath ? fs.existsSync(filePath) : false);
      if (filePath) {
        const dir = path.dirname(filePath);
        console.log(
          '❌ generate_image dir_files:',
          fs.existsSync(dir) ? fs.readdirSync(dir).slice(0, 20) : []
        );
      }
    } else {
      generatedPath = filePath;
      console.log('   downloaded:', filePath);
    }
  } catch (error) {
    console.error('❌ generate_image threw:', error);
    results.push({ name: 'generate_image_download', passed: false });
  }

  try {
    const startedAt = Date.now();
    if (!generatedPath) {
      throw new Error('Missing generatedPath from generate_image.');
    }
    const payload: Record<string, unknown> = {
      action: 'edit_image',
      imageFilePath: generatedPath,
      prompt:
        'Edit this image: make the potato a sweet potato (keep the rainbow and the overall style)',
      resultWaitMs: IMAGE_WAIT_MS,
      waitMs: 0,
    };
    if (openTabId) {
      payload.tabId = openTabId;
    } else if (openWindowId) {
      payload.windowId = openWindowId;
    }
    const result = await invokeTool(payload);
    const filePath = extractDownloadedImagePath(result) || '';
    // Image-edit downloads can be slower (larger artifacts + auth-bound fetches). Give it more time.
    const exists = !!filePath && (await waitForFile(filePath, 180000));
    const fresh = exists ? isFileFresh(filePath, startedAt) : false;
    const ok = exists && fresh;
    results.push({ name: 'edit_image_download', passed: ok });
    console.log(ok ? '✅ edit_image_download' : '❌ edit_image_download');
    console.log('   elapsed_ms:', Date.now() - startedAt);
    if (!ok) {
      console.log('❌ edit_image result:', result);
      console.log('❌ edit_image path:', JSON.stringify(filePath));
      console.log('❌ edit_image exists_now:', filePath ? fs.existsSync(filePath) : false);
      if (filePath) {
        const dir = path.dirname(filePath);
        console.log(
          '❌ edit_image dir_files:',
          fs.existsSync(dir) ? fs.readdirSync(dir).slice(0, 20) : []
        );
      }
    } else {
      try {
        const genHash = sha256File(generatedPath);
        const editHash = sha256File(filePath);
        if (genHash === editHash) {
          console.log('❌ edit_image_download: edited image hash matches generated image hash');
          results[results.length - 1] = { name: 'edit_image_download', passed: false };
        }
      } catch (e) {
        console.log('⚠️ hash compare skipped:', e instanceof Error ? e.message : String(e));
      }
      console.log('   downloaded:', filePath);
    }
  } catch (error) {
    console.error('❌ edit_image threw:', error);
    results.push({ name: 'edit_image_download', passed: false });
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
