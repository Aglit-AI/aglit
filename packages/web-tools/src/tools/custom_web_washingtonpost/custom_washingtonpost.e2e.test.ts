/**
 * E2E tests for custom_web_washingtonpost (via p1_custom).
 *
 * Run with:
 *   npx tsx packages/web-tools/src/tools/custom_web_washingtonpost/custom_web_washingtonpost.e2e.test.ts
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
    { action: 'invoke', x_aglit_tool_name: 'custom_web_washingtonpost', payload },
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
  console.log('🧪 custom_web_washingtonpost E2E Tests');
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

  let firstHeadlineUrl: string | undefined;
  try {
    const result = await invokeTool({ action: 'get_news_stores', waitMs: 1500, limit: 5 });
    const headlines = Array.isArray(result?.data?.headlines) ? result.data.headlines : null;
    firstHeadlineUrl = Array.isArray(headlines)
      ? headlines
          .map((entry: any) => (typeof entry?.url === 'string' ? entry.url : undefined))
          .find((url: string | undefined) => Boolean(url))
      : undefined;
    const ok =
      typeof result?.url === 'string' &&
      Array.isArray(headlines) &&
      headlines.length > 0 &&
      (result?.success === undefined || result?.success === true);
    results.push({ name: 'get_news_stores', passed: ok });
    console.log(ok ? '✅ get_news_stores' : '❌ get_news_stores');
    if (!ok) {
      console.log('❌ get_news_stores result:', result);
    }
  } catch (error) {
    console.error('❌ get_news_stores threw:', error);
    results.push({ name: 'get_news_stores', passed: false });
  }

  try {
    const result = await invokeTool({
      action: 'get_news_article',
      articleUrl: firstHeadlineUrl,
      limit: 1,
      waitMs: 1200,
    });
    const articles = Array.isArray(result?.data?.articles) ? result.data.articles : null;
    const firstArticle = Array.isArray(articles) ? articles[0] : null;
    const ok =
      Array.isArray(articles) &&
      articles.length > 0 &&
      typeof firstArticle?.content === 'string' &&
      firstArticle.content.length > 50 &&
      (result?.success === undefined || result?.success === true);
    results.push({ name: 'get_news_article', passed: ok });
    console.log(ok ? '✅ get_news_article' : '❌ get_news_article');
    if (!ok) {
      console.log('❌ get_news_article result:', result);
    }
  } catch (error) {
    console.error('❌ get_news_article threw:', error);
    results.push({ name: 'get_news_article', passed: false });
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
