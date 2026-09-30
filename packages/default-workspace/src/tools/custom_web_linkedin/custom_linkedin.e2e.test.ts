/**
 * E2E tests for custom_web_linkedin (via p1_custom).
 *
 * Run with:
 *   npx tsx packages/default-workspace/src/tools/custom_web_linkedin/custom_linkedin.e2e.test.ts
 */

import { TestHarness } from '@aglit-ai/testing';

const harness = new TestHarness();
const TOOL_TIMEOUT_MS = 45_000;

function stripExecutionIdSuffix(text: string): string {
  return text.replace(/\n+\[Tool Execution ID: [^\]]+\]\s*$/, '');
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

async function invokeTool(payload: Record<string, unknown>) {
  const result = await harness.executeCustomTool(
    'p1_custom',
    { action: 'invoke', x_aglit_tool_name: 'custom_web_linkedin', payload },
    'root-agent',
    { timeout: TOOL_TIMEOUT_MS }
  );

  if (!result.success) {
    throw new Error(result.error || 'Invoke failed');
  }

  const parsed = normalizeParsedResult(parseToolResultJson(result));
  const parsedResult = unwrapNestedResult(parsed);
  if (parsedResult?.success === false) {
    const errorText =
      typeof parsedResult?.error === 'string' ? parsedResult.error : 'Unknown error';
    throw new Error(errorText);
  }
  return parsedResult;
}

async function main() {
  console.log('🧪 custom_web_linkedin E2E Tests');
  console.log('='.repeat(40));

  const available = await harness.ensureServerAvailable();
  if (!available) {
    console.error('❌ Server not available. Start with "pnpm run dev".');
    await harness.cleanup();
    process.exit(1);
  }

  const results: { name: string; passed: boolean }[] = [];

  try {
    const result = await invokeTool({ action: 'search', query: 'software engineer', waitMs: 0 });
    const ok =
      typeof result?.url === 'string' &&
      typeof result?.tabId === 'string' &&
      result.tabId.length > 0 &&
      (result?.success === undefined || result?.success === true) &&
      (result?.data === undefined || Array.isArray(result?.data?.results));
    results.push({ name: 'search', passed: ok });
    console.log(ok ? `✅ search (${result?.data?.results?.length ?? 0} results)` : '❌ search');
    if (!ok) {
      console.log('❌ search result:', result);
    }
  } catch (error) {
    console.error('❌ search threw:', error);
    results.push({ name: 'search', passed: false });
  }

  try {
    const result = await invokeTool({ action: 'view_feed', waitMs: 0 });
    const ok =
      ((typeof result?.url === 'string' &&
        typeof result?.tabId === 'string' &&
        result.tabId.length > 0) ||
        result?.data?.source === 'linkedin_api') &&
      (result?.success === undefined || result?.success === true) &&
      (result?.data === undefined || Array.isArray(result?.data?.posts));
    results.push({ name: 'view_feed', passed: ok });
    console.log(ok ? `✅ view_feed (${result?.data?.posts?.length ?? 0} posts)` : '❌ view_feed');
    if (!ok) {
      console.log('❌ view_feed result:', result);
    }
  } catch (error) {
    console.error('❌ view_feed threw:', error);
    results.push({ name: 'view_feed', passed: false });
  }

  try {
    const result = await invokeTool({ action: 'view_messages', waitMs: 0 });
    const ok =
      ((typeof result?.url === 'string' &&
        typeof result?.tabId === 'string' &&
        result.tabId.length > 0) ||
        result?.data?.source === 'linkedin_api') &&
      (result?.success === undefined || result?.success === true) &&
      (result?.data === undefined ||
        Array.isArray(result?.data?.threads) ||
        typeof result?.data?.source === 'string');
    results.push({ name: 'view_messages', passed: ok });
    console.log(
      ok ? `✅ view_messages (${result?.data?.threads?.length ?? 0} threads)` : '❌ view_messages'
    );
    if (!ok) {
      console.log('❌ view_messages result:', result);
    }
  } catch (error) {
    console.error('❌ view_messages threw:', error);
    results.push({ name: 'view_messages', passed: false });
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
