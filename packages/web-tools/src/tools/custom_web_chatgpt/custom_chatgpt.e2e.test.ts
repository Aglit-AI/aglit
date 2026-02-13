/**
 * E2E tests for custom_web_chatgpt (via p1_custom).
 *
 * Run with:
 *   npx tsx packages/web-tools/src/tools/custom_web_chatgpt/custom_web_chatgpt.e2e.test.ts
 */

import { TestHarness } from '@aglit-ai/testing';
import fs from 'node:fs';
import crypto from 'node:crypto';
import path from 'node:path';

const harness = new TestHarness();
const TOOL_TIMEOUT_MS = 360000;
const IMAGE_WAIT_MS = 180000;

function normalizeFilePath(value: string): string {
  return String(value || '')
    .replace(/[\u0000-\u001f\u007f\u200b-\u200d\u2060\ufeff]/g, '')
    .trim();
}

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

async function invokeTool(payload: Record<string, unknown>) {
  const result = await harness.executeCustomTool(
    'p1_custom',
    { action: 'invoke', x_aglit_tool_name: 'custom_web_chatgpt', payload },
    testAgentId,
    { timeout: TOOL_TIMEOUT_MS }
  );

  if (!result.success) {
    throw new Error(result.error || 'Invoke failed');
  }

  const outer = normalizeParsedResult(parseToolResultJson(result));
  const parsed = normalizeParsedResult(outer?.result ?? outer);
  if (parsed?.success === false) {
    const errorText = typeof parsed?.error === 'string' ? parsed.error : 'Unknown error';
    throw new Error(errorText);
  }
  return parsed;
}

let testAgentId = 'root-agent';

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
    await harness.cleanup();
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
  } catch (error) {
    console.error('❌ open threw:', error);
    results.push({ name: 'open', passed: false });
  }

  let generatedPath: string | undefined;
  try {
    const startedAt = Date.now();
    const result = await invokeTool({
      action: 'generate_image',
      prompt: 'Create an image: a potato jumping on a rainbow',
      resultWaitMs: IMAGE_WAIT_MS,
      waitMs: 0,
    });
    const filePath =
      typeof result?.downloadedImagePath === 'string'
        ? normalizeFilePath(result.downloadedImagePath)
        : '';
    const ok = !!filePath && (await waitForFile(filePath, 60000));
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
    const result = await invokeTool({
      action: 'edit_image',
      imageFilePath: generatedPath,
      prompt:
        'Edit this image: make the potato a sweet potato (keep the rainbow and the overall style)',
      resultWaitMs: IMAGE_WAIT_MS,
      waitMs: 0,
    });
    const filePath =
      typeof result?.downloadedImagePath === 'string'
        ? normalizeFilePath(result.downloadedImagePath)
        : '';
    // Image-edit downloads can be slower (larger artifacts + auth-bound fetches). Give it more time.
    const ok = !!filePath && (await waitForFile(filePath, 180000));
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

  await harness.cleanup();
  process.exit(passed === total ? 0 : 1);
}

main().catch(async error => {
  console.error('Fatal error:', error);
  await harness.cleanup();
  process.exit(1);
});
