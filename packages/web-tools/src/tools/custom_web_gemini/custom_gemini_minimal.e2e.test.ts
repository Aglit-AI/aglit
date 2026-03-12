/**
 * Minimal Myra Gemini E2E:
 * - open Gemini tab
 * - generate one image
 * - download and validate the image bytes
 *
 * Run with:
 *   pnpm exec tsx packages/web-tools/src/tools/custom_web_gemini/custom_gemini_minimal.e2e.test.ts
 */

import { TestHarness } from '@aglit-ai/testing';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const harness = new TestHarness();
const SESSION_ID = `custom-gemini-minimal-${Date.now().toString(36)}`;
const AGENT_ID = process.env.AGLIT_E2E_AGENT_ID || 'myra-personalization';
const TOOL_TIMEOUT_MS = Number(process.env.AGLIT_E2E_TOOL_TIMEOUT_MS || 180_000);
const TOOL_WAIT_SECONDS = Number(process.env.AGLIT_E2E_WAIT_SECONDS || 300);

function stripExecutionIdSuffix(text: string): string {
  return text.replace(/\n+\[Tool Execution ID: [^\]]+\]\s*$/, '');
}

function parseJsonPayload(text: string): any {
  const cleaned = stripExecutionIdSuffix(text).trim();
  const attempt = (candidate: string): any | undefined => {
    try {
      return JSON.parse(candidate);
    } catch {
      return undefined;
    }
  };

  const direct = attempt(cleaned);
  if (direct !== undefined) return direct;

  const firstObj = cleaned.indexOf('{');
  const lastObj = cleaned.lastIndexOf('}');
  if (firstObj !== -1 && lastObj !== -1 && lastObj > firstObj) {
    const parsedObj = attempt(cleaned.slice(firstObj, lastObj + 1));
    if (parsedObj !== undefined) return parsedObj;
  }

  throw new Error(`Unable to parse JSON payload: ${cleaned.slice(0, 160)}`);
}

function parseToolResultJson(result: { rawResult?: any; response: string }): any {
  const rawContent = result.rawResult?.content?.[0];
  const text = rawContent?.type === 'text' && rawContent.text ? rawContent.text : result.response;
  const parsed = parseJsonPayload(text);
  if (typeof parsed !== 'string') return parsed;
  const trimmed = stripExecutionIdSuffix(parsed);
  try {
    return parseJsonPayload(trimmed);
  } catch {
    return trimmed;
  }
}

function normalizeParsedResult(parsed: any): any {
  if (typeof parsed !== 'string') return parsed;
  const direct = stripExecutionIdSuffix(parsed);
  try {
    return JSON.parse(direct);
  } catch {
    return direct;
  }
}

function unwrapNestedResult(parsed: any): any {
  const value = parsed && typeof parsed === 'object' ? ((parsed as any).result ?? parsed) : parsed;
  return normalizeParsedResult(typeof value === 'string' ? stripExecutionIdSuffix(value) : value);
}

function parseString(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function extractToolExecutionId(text: string): string | undefined {
  const directMatch = text.match(/Tool execution ID:\s*([0-9a-f-]{36})/i);
  if (directMatch?.[1]) return directMatch[1];
  const inlineMatch = text.match(/tool_execution_id:\s*([0-9a-f-]{36})/i);
  if (inlineMatch?.[1]) return inlineMatch[1];
  return undefined;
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
    AGENT_ID,
    {
      timeout: Math.max(TOOL_TIMEOUT_MS, TOOL_WAIT_SECONDS * 1000 + 30_000),
      sessionId: SESSION_ID,
      reason: `Wait for deferred execution ${toolExecutionId}`,
    }
  );
  if (!waitResult.success) {
    throw new Error(waitResult.error || waitResult.response || 'wait failed');
  }

  const toolUseFilePath = parseString(waitResult.rawResult?._meta?.result?.toolUseFilePath);
  if (!toolUseFilePath || !fs.existsSync(toolUseFilePath)) {
    throw new Error(`Deferred output file missing for ${toolExecutionId}`);
  }

  const raw = fs.readFileSync(toolUseFilePath, 'utf-8');
  const parsedFile = JSON.parse(raw) as any;
  const responseText = parsedFile?.response?.content?.[0]?.text;
  if (typeof responseText !== 'string') {
    throw new Error(`Deferred output missing response text for ${toolExecutionId}`);
  }

  const parsedOuter = normalizeParsedResult(parseJsonPayload(responseText));
  const parsedResult = unwrapNestedResult(parsedOuter);
  if (parsedResult?.success === false) {
    throw new Error(
      typeof parsedResult?.error === 'string' ? parsedResult.error : 'Deferred execution failed'
    );
  }
  return parsedResult;
}

async function invokeGemini(payload: Record<string, unknown>): Promise<any> {
  const result = await harness.executeTool('custom_web_gemini' as any, payload as any, AGENT_ID, {
    timeout: TOOL_TIMEOUT_MS,
    sessionId: SESSION_ID,
  });

  if (!result.success) {
    const deferredId =
      extractToolExecutionId(result.error || '') || extractToolExecutionId(result.response || '');
    if (deferredId) return waitForDeferredToolResult(deferredId);
    throw new Error(result.error || result.response || 'custom_web_gemini execution failed');
  }

  const deferredId =
    extractToolExecutionId(result.response || '') ||
    extractToolExecutionId(result.rawResult?.content?.[0]?.text || '');
  if (deferredId) {
    return waitForDeferredToolResult(deferredId);
  }

  const parsed = normalizeParsedResult(parseToolResultJson(result));
  const parsedResult = unwrapNestedResult(parsed);
  if (parsedResult?.success === false) {
    throw new Error(typeof parsedResult?.error === 'string' ? parsedResult.error : 'Invoke failed');
  }
  return parsedResult;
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
  return png || jpg || gif || webp;
}

async function run(): Promise<void> {
  console.log(`🧪 Gemini minimal e2e (agent=${AGENT_ID})`);
  let openedWindowId = '';

  try {
    const openResult = await invokeGemini({ action: 'open', waitMs: 0, browserType: 'chrome' });
    openedWindowId = parseString(openResult?.windowId) || '';
    const openedTabId = parseString(openResult?.tabId) || '';
    if (!openedWindowId) {
      throw new Error(`Open failed to return windowId: ${JSON.stringify(openResult)}`);
    }

    const generatePayload: Record<string, unknown> = {
      action: 'generate_image',
      prompt: 'Create one clean illustration of a smiling potato on a white background.',
      waitMs: 400,
      waitForResponse: true,
      responseTimeoutMs: 45_000,
    };
    if (openedTabId) {
      generatePayload.tabId = openedTabId;
    } else {
      generatePayload.windowId = openedWindowId;
    }

    const imageResult = await invokeGemini(generatePayload);
    const imageUrl = Array.isArray(imageResult?.data?.images)
      ? parseString(imageResult.data.images[0])
      : undefined;
    if (!imageUrl) {
      throw new Error(`No image URL returned: ${JSON.stringify(imageResult)}`);
    }

    const response = await fetch(imageUrl);
    if (!response.ok) {
      throw new Error(`Image URL fetch failed: HTTP ${response.status}`);
    }
    const bytes = Buffer.from(await response.arrayBuffer());
    if (!isLikelyImageBuffer(bytes.subarray(0, 4096))) {
      throw new Error('Fetched bytes are not a valid image payload');
    }
    const filePath = path.join(os.tmpdir(), `gemini-minimal-${Date.now()}.img`);
    fs.writeFileSync(filePath, bytes);

    console.log('✅ Minimal Gemini flow passed');
    console.log(`   windowId=${openedWindowId}`);
    console.log(`   tabId=${openedTabId || '<none>'}`);
    console.log(`   imageUrl=${imageUrl}`);
    console.log(`   downloadedFile=${filePath}`);
  } finally {
    await harness.cleanup();
  }
}

run().catch(error => {
  console.error('❌ Minimal Gemini flow failed');
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
