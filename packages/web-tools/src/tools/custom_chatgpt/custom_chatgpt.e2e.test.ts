/**
 * E2E tests for custom_chatgpt (via p1_custom).
 *
 * Run with:
 *   npx tsx packages/web-tools/src/tools/custom_chatgpt/custom_chatgpt.e2e.test.ts
 */

import { TestHarness } from '@aglit-ai/testing';

const harness = new TestHarness();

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

async function invokeChatgpt(payload: Record<string, unknown>) {
  const result = await harness.executeCustomTool(
    'p1_custom',
    { action: 'invoke', x_aglit_tool_name: 'custom_chatgpt', payload },
    'root-agent',
    { timeout: 120000 }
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
  console.log('🧪 custom_chatgpt E2E Tests');
  console.log('='.repeat(40));

  const available = await harness.ensureServerAvailable();
  if (!available) {
    console.error('❌ Server not available. Start with "pnpm run dev".');
    process.exit(1);
  }

  const results: { name: string; passed: boolean }[] = [];
  const prompt = process.env.CHATGPT_TEST_PROMPT || 'Hello';
  const query = process.env.CHATGPT_TEST_QUERY || 'Hello';

  try {
    const result = await invokeChatgpt({ action: 'open', waitMs: 0 });
    const ok = Boolean(result?.success) && typeof result?.url === 'string';
    results.push({ name: 'open', passed: ok });
    console.log(ok ? '✅ open' : '❌ open');
  } catch (error) {
    console.error('❌ open threw:', error);
    results.push({ name: 'open', passed: false });
  }

  try {
    const result = await invokeChatgpt({ action: 'ask', prompt, waitMs: 0 });
    const ok = Boolean(result?.success) && typeof result?.url === 'string';
    results.push({ name: 'ask', passed: ok });
    if (!ok) {
      console.log('❌ ask', {
        resultType: typeof result,
        success: result?.success,
        urlType: typeof result?.url,
        url: result?.url,
        result,
      });
    } else {
      console.log('✅ ask');
    }
  } catch (error) {
    console.error('❌ ask threw:', error);
    results.push({ name: 'ask', passed: false });
  }

  try {
    const result = await invokeChatgpt({
      action: 'search_conversations',
      query,
      openFirst: false,
      waitMs: 0,
    });
    const ok = Boolean(result?.success) && typeof result?.url === 'string';
    results.push({ name: 'search_conversations', passed: ok });
    console.log(ok ? '✅ search_conversations' : '❌ search_conversations');
  } catch (error) {
    console.error('❌ search_conversations threw:', error);
    results.push({ name: 'search_conversations', passed: false });
  }

  const passed = results.filter(r => r.passed).length;
  const total = results.length;

  console.log('='.repeat(40));
  for (const r of results) {
    console.log(`   ${r.passed ? '✅' : '❌'} ${r.name}`);
  }
  console.log(`\n   ${passed}/${total} tests passed`);

  if (passed < total) {
    process.exit(1);
  }
  process.exit(0);
}

main().catch(error => {
  console.error('Fatal error:', error);
  process.exit(1);
});
