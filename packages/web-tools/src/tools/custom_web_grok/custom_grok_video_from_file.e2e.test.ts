/**
 * E2E smoke: Grok video generation from a local start image file.
 *
 * Run with:
 *   npx tsx packages/web-tools/src/tools/custom_web_grok/custom_grok_video_from_file.e2e.test.ts
 *
 * Optionally override the start image:
 *   START_IMAGE_PATH=/abs/path/to/image.png npx tsx ...
 */

import { TestHarness } from '@aglit-ai/testing';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFileSync } from 'node:child_process';

const harness = new TestHarness();
// Grok video generation can be slow (queue + render + download). Give the tool enough headroom.
const TOOL_TIMEOUT_MS = 12 * 60_000;

function stripExecutionIdSuffix(text: string): string {
  return text.replace(/\n\n\[Tool Execution ID: [^\]]+\]$/, '');
}

function parseToolResultJson(result: { rawResult?: any; response: string }): any {
  const rawContent = result.rawResult?.content?.[0];
  let textToParse = '';
  if (rawContent?.type === 'text' && rawContent.text) {
    textToParse = rawContent.text;
  } else {
    textToParse = result.response;
  }
  const parsed = JSON.parse(stripExecutionIdSuffix(textToParse));
  if (typeof parsed === 'string') {
    const trimmed = stripExecutionIdSuffix(parsed);
    try {
      return JSON.parse(trimmed);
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
  try {
    return JSON.parse(parsed);
  } catch {
    return parsed;
  }
}

async function waitForFile(filePath: string, timeoutMs = 120_000): Promise<boolean> {
  const deadline = Date.now() + Math.max(0, timeoutMs);
  while (Date.now() < deadline) {
    if (fs.existsSync(filePath)) return true;
    await new Promise(resolve => setTimeout(resolve, 500));
  }
  return fs.existsSync(filePath);
}

function bestEffortOpen(filePath: string) {
  try {
    execFileSync('open', [filePath], { stdio: 'ignore' });
  } catch {
    // ignore
  }
}

function findLatestChatgptEditPng(): string | null {
  const root = path.join(
    os.homedir(),
    'Library',
    'Application Support',
    'Aglit AI (Dev)',
    'agents'
  );
  if (!fs.existsSync(root)) return null;
  let best: { p: string; mtimeMs: number } | null = null;

  const agents = fs.readdirSync(root, { withFileTypes: true }).filter(d => d.isDirectory());
  for (const a of agents) {
    const p = path.join(root, a.name, 'sessions', 'hidden', 'downloads', 'chatgpt-edit.png');
    try {
      const st = fs.statSync(p);
      if (!st.isFile()) continue;
      if (!best || st.mtimeMs > best.mtimeMs) best = { p, mtimeMs: st.mtimeMs };
    } catch {
      // ignore
    }
  }
  return best?.p ?? null;
}

async function invokeTool(payload: Record<string, unknown>) {
  const result = await harness.executeCustomTool(
    'p1_custom',
    { action: 'invoke', x_aglit_tool_name: 'custom_web_grok', payload },
    testAgentId,
    { timeout: TOOL_TIMEOUT_MS }
  );

  if (!result.success) {
    throw new Error(result.error || 'Invoke failed');
  }

  const parsed = normalizeParsedResult(parseToolResultJson(result));
  if (parsed?.success === false) {
    const errorText = typeof parsed?.error === 'string' ? parsed.error : 'Unknown error';
    throw new Error(errorText);
  }
  return parsed?.result ?? parsed;
}

let testAgentId = 'root-agent';

async function main() {
  console.log('🧪 custom_web_grok video E2E');
  console.log('='.repeat(40));

  const available = await harness.ensureServerAvailable({ attempts: 10, delayMs: 1000 });
  if (!available) {
    console.error('❌ Server not available. Start with "pnpm run dev".');
    await harness.cleanup();
    process.exit(1);
  }

  // Use a dedicated test agent with auto-approval. Without this, p1_custom can block on approval UI.
  const agent = await harness.createTestAgent({
    name: 'custom_grok_e2e',
    toolIds: ['p1_custom', 'p1_browser', 'p1_desktop', 'p1_file', 'p1_system'],
    hidden: true,
  });
  testAgentId = agent.id;

  const startImage =
    (process.env.START_IMAGE_PATH && process.env.START_IMAGE_PATH.trim()) ||
    findLatestChatgptEditPng();
  if (!startImage) {
    throw new Error('No start image found. Set START_IMAGE_PATH or run ChatGPT edit first.');
  }
  if (!fs.existsSync(startImage)) {
    throw new Error(`Start image not found on disk: ${startImage}`);
  }
  console.log('Using start image:', startImage);

  // Reuse an already logged-in Grok tab if available (helps avoid login/CAPTCHA flakiness).
  const windowIdEnv = process.env.GROK_WINDOW_ID && process.env.GROK_WINDOW_ID.trim();
  const opened = await invokeTool({
    action: 'open',
    waitMs: 0,
    ...(windowIdEnv ? { windowId: windowIdEnv } : {}),
  });
  console.log(typeof opened?.url === 'string' ? '✅ open' : '❌ open');

  const result = await invokeTool({
    action: 'imagine',
    imagineType: 'video',
    prompt:
      'Use the provided start image. Create a short looping video: the sweet potato bounces along the rainbow with sparkles.',
    startImageFilePath: startImage,
    generationTimeoutMs: 240000,
    downloadResult: true,
    downloadResultTimeoutMs: 240000,
    autoPlayResult: true,
    waitMs: 800,
    ...(windowIdEnv ? { windowId: windowIdEnv } : {}),
  });

  const maybeError = typeof result?.error === 'string' ? result.error : null;
  if (maybeError && maybeError.includes('not_logged_in_or_blocked')) {
    throw new Error('Grok is not logged in / blocked (not_logged_in_or_blocked)');
  }

  const videoPath =
    typeof result?.data?.downloadedResult?.filePath === 'string'
      ? result.data.downloadedResult.filePath.trim()
      : '';
  if (!videoPath) {
    const errText =
      typeof result?.data?.downloadedResultError === 'string'
        ? result.data.downloadedResultError
        : null;
    if (errText) {
      console.log('❌ download error:', errText);
    } else {
      // Keep this reasonably small; the tool can return lots of nested debug fields.
      console.log('❌ grok result (truncated):', JSON.stringify(result, null, 2).slice(0, 2500));
    }
    throw new Error('Missing downloadedResult.filePath from Grok result');
  }
  if (!(await waitForFile(videoPath))) {
    throw new Error(`Video file did not appear on disk: ${videoPath}`);
  }

  console.log('✅ downloaded:', videoPath);
  bestEffortOpen(videoPath);

  console.log('='.repeat(40));
  console.log('✅ PASS');
  await harness.cleanup();
}

main().catch(async error => {
  console.error('❌ FAIL:', error instanceof Error ? error.message : String(error));
  await harness.cleanup();
  process.exit(1);
});
