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

const harness = new TestHarness();

const TOOL_TIMEOUT_MS = 8 * 60_000;
const IMAGE_WAIT_MS = 180_000;
const VIDEO_WAIT_MS = 240_000;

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

async function main() {
  console.log('🧪 chatgpt_to_grok_video E2E');
  console.log('='.repeat(40));

  const available = await harness.ensureServerAvailable({ attempts: 10, delayMs: 1000 });
  if (!available) {
    console.error('❌ Server not available. Start with "pnpm run dev".');
    await harness.cleanup();
    process.exit(1);
  }

  const agent = await harness.createTestAgent({
    name: 'chatgpt_to_grok_video_e2e',
    toolIds: ['p1_custom', 'p1_browser', 'p1_desktop', 'p1_file', 'p1_system'],
    hidden: true,
  });
  const testAgentId = agent.id;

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

    const genPath =
      typeof gen?.downloadedImagePath === 'string' ? gen.downloadedImagePath.trim() : '';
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
    const editPath =
      typeof edit?.downloadedImagePath === 'string' ? edit.downloadedImagePath.trim() : '';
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

    const videoPath =
      typeof video?.data?.downloadedResult?.filePath === 'string'
        ? video.data.downloadedResult.filePath.trim()
        : '';
    if (!videoPath || !(await waitForFile(videoPath, 120_000))) {
      throw new Error('Grok video did not download a result file');
    }

    bestEffortOpen(videoPath);
    console.log('✅ grok video ->', videoPath);

    console.log('='.repeat(40));
    console.log('✅ PASS');
  } finally {
    await harness.cleanup();
  }
}

main().catch(async error => {
  console.error('❌ FAIL:', error instanceof Error ? error.message : String(error));
  await harness.cleanup();
  process.exit(1);
});
