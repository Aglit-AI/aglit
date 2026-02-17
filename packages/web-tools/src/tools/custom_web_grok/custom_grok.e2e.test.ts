/**
 * E2E tests for custom_web_grok (via p1_custom).
 *
 * Run with:
 *   npx tsx packages/web-tools/src/tools/custom_web_grok/custom_web_grok.e2e.test.ts
 */

import { TestHarness } from '@aglit-ai/testing';
const harness = new TestHarness();
const TOOL_TIMEOUT_MS = 180_000;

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

async function invokeTool(payload: Record<string, unknown>) {
  const result = await harness.executeCustomTool(
    'p1_custom',
    { action: 'invoke', x_aglit_tool_name: 'custom_web_grok', payload },
    'root-agent',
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
  console.log('🧪 custom_web_grok E2E Tests');
  console.log('='.repeat(40));

  const available = await harness.ensureServerAvailable();
  if (!available) {
    console.error('❌ Server not available. Start with "pnpm run dev".');
    await harness.cleanup();
    process.exit(1);
  }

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

  try {
    const result = await invokeTool({
      action: 'imagine',
      prompt: 'Use the provided start image. Make the cat do kung fu, with dynamic action poses.',
      imagineType: 'image',
      generationTimeoutMs: 120000,
      waitMs: 800,
      startImageUrl:
        'https://encrypted-tbn0.gstatic.com/images?q=tbn:ANd9GcSgVfHORQFLyUf_rNove-xUmxIskDeMJ63REz_YIMQ6S0vCyQdkBvJos4igKspvCgpqnpy8h0xM--1uckzZIxDgyoHy37-MowkF-YzvVx8&s=10',
      downloadResult: true,
    });

    const maybeError = typeof result?.error === 'string' ? result.error : null;
    if (maybeError && maybeError.includes('not_logged_in_or_blocked')) {
      console.log('⚠️ imagine skipped (not logged in / blocked by Grok)');
      results.push({ name: 'imagine (skipped)', passed: true });
    } else {
      const ok =
        typeof result?.windowId === 'string' &&
        (typeof result?.screenshotPath === 'string' ||
          typeof result?.data?.startScreenshotPath === 'string') &&
        // We now best-effort download the generated output into the session folder.
        (typeof result?.data?.downloadedResult?.filePath === 'string' ||
          typeof result?.data?.downloadedResult === 'undefined' ||
          result?.data?.downloadedResult === null);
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
