/**
 * E2E tests for custom_web_reddit (via p1_custom).
 *
 * Run with:
 *   npx tsx packages/default-workspace/src/tools/custom_web_reddit/custom_reddit.e2e.test.ts
 */

import { TestHarness } from '@aglit-ai/testing';

const harness = new TestHarness();
const TOOL_TIMEOUT_MS = 45000;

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
    { action: 'invoke', x_aglit_tool_name: 'custom_web_reddit', payload },
    'root-agent',
    { timeout: TOOL_TIMEOUT_MS }
  );

  if (!result.success) {
    throw new Error(result.error || 'Invoke failed');
  }

  const parsedResult = unwrapNestedResult(normalizeParsedResult(parseToolResultJson(result)));
  if (parsedResult?.success === false) {
    const errorText =
      typeof parsedResult?.error === 'string' ? parsedResult.error : 'Unknown error';
    throw new Error(errorText);
  }
  return parsedResult;
}

async function invokeToolRaw(payload: Record<string, unknown>) {
  const result = await harness.executeCustomTool(
    'p1_custom',
    { action: 'invoke', x_aglit_tool_name: 'custom_web_reddit', payload },
    'root-agent',
    { timeout: TOOL_TIMEOUT_MS }
  );

  if (!result.success) {
    throw new Error(result.error || 'Invoke failed');
  }

  return unwrapNestedResult(normalizeParsedResult(parseToolResultJson(result)));
}

async function main() {
  console.log('🧪 custom_web_reddit E2E Tests');
  console.log('='.repeat(40));

  const available = await harness.ensureServerAvailable();
  if (!available) {
    console.error('❌ Server not available. Start with "pnpm run dev".');
    await harness.cleanup();
    process.exit(1);
  }

  const results: { name: string; passed: boolean }[] = [];

  try {
    const result = await invokeTool({ action: 'view_popular', waitMs: 0 });
    const ok =
      typeof result?.url === 'string' &&
      (result?.success === undefined || result?.success === true);
    results.push({ name: 'view_popular', passed: ok });
    console.log(ok ? '✅ view_popular' : '❌ view_popular');
    if (!ok) {
      console.log('❌ view_popular result:', result);
    }
  } catch (error) {
    console.error('❌ view_popular threw:', error);
    results.push({ name: 'view_popular', passed: false });
  }

  try {
    const result = await invokeToolRaw({
      action: 'create_post',
      subreddit: 'testingground4bots',
      postTitle: 'Aglit draft validation',
      postBody: 'Draft-only validation from custom_web_reddit e2e.',
      waitMs: 0,
    });
    const ok =
      typeof result?.url === 'string' &&
      /reddit\.com\/r\/[^/]+\/submit|reddit\.com\/submit/i.test(result.url) &&
      ((result?.success === true &&
        result?.drafted === true &&
        result?.needsUserAction === true &&
        result?.ready === false) ||
        (result?.success === false &&
          result?.needsUserAction === true &&
          (result?.reason === 'sign_in_required' || result?.reason === 'compose_form_not_ready')));
    results.push({ name: 'create_post draft flow', passed: ok });
    console.log(ok ? '✅ create_post draft flow' : '❌ create_post draft flow');
    if (!ok) {
      console.log('❌ create_post draft flow result:', result);
    }
  } catch (error) {
    console.error('❌ create_post draft flow threw:', error);
    results.push({ name: 'create_post draft flow', passed: false });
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
