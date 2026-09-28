/**
 * E2E tests for custom_web_vercel (via p1_custom).
 *
 * Run with:
 *   npx tsx packages/default-workspace/src/tools/custom_web_vercel/custom_vercel.e2e.test.ts
 */

import { TestHarness } from '@aglit-ai/testing';

const harness = new TestHarness();
const TOOL_TIMEOUT_MS = 120_000;
const VERIFY_URL = process.env.VERCEL_E2E_VERIFY_URL?.trim();
const VERIFY_TEXT = process.env.VERCEL_E2E_VERIFY_TEXT?.trim();
const DEPLOY_PROJECT_PATH = process.env.VERCEL_E2E_PROJECT_PATH?.trim();
const RUN_DEPLOY = process.env.VERCEL_E2E_RUN_DEPLOY === '1' && DEPLOY_PROJECT_PATH;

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
    { action: 'invoke', x_aglit_tool_name: 'custom_web_vercel', payload },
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
  console.log('🧪 custom_web_vercel E2E Tests');
  console.log('='.repeat(40));

  const available = await harness.ensureServerAvailable();
  if (!available) {
    console.error('❌ Server not available. Start with "pnpm run dev".');
    await harness.cleanup();
    process.exit(1);
  }

  const results: { name: string; passed: boolean }[] = [];

  try {
    const result = await invokeTool({ action: 'view_projects', waitMs: 0 });
    const ok =
      typeof result?.url === 'string' &&
      typeof result?.tabId === 'string' &&
      result.tabId.length > 0 &&
      (result?.success === undefined || result?.success === true) &&
      (result?.data === undefined || Array.isArray(result?.data?.projects));
    results.push({ name: 'view_projects', passed: ok });
    console.log(
      ok ? `✅ view_projects (${result?.data?.projects?.length ?? 0} projects)` : '❌ view_projects'
    );
    if (!ok) {
      console.log('❌ view_projects result:', result);
    }
  } catch (error) {
    console.error('❌ view_projects threw:', error);
    results.push({ name: 'view_projects', passed: false });
  }

  try {
    const result = await invokeTool({
      action: 'open_link',
      url: 'https://vercel.com/docs',
      waitMs: 0,
    });
    const ok =
      typeof result?.url === 'string' &&
      typeof result?.tabId === 'string' &&
      result.tabId.length > 0 &&
      (result?.success === undefined || result?.success === true);
    results.push({ name: 'open_link', passed: ok });
    console.log(ok ? '✅ open_link' : '❌ open_link');
    if (!ok) {
      console.log('❌ open_link result:', result);
    }
  } catch (error) {
    console.error('❌ open_link threw:', error);
    results.push({ name: 'open_link', passed: false });
  }

  if (VERIFY_URL) {
    try {
      const result = await invokeTool({
        action: 'verify_deployment',
        url: VERIFY_URL,
        ...(VERIFY_TEXT ? { expectedText: VERIFY_TEXT } : {}),
        waitMs: 0,
      });
      const ok =
        typeof result?.url === 'string' &&
        typeof result?.tabId === 'string' &&
        result.tabId.length > 0 &&
        typeof result?.verified === 'boolean';
      results.push({ name: 'verify_deployment', passed: ok });
      console.log(ok ? '✅ verify_deployment' : '❌ verify_deployment');
      if (!ok) {
        console.log('❌ verify_deployment result:', result);
      }
    } catch (error) {
      console.error('❌ verify_deployment threw:', error);
      results.push({ name: 'verify_deployment', passed: false });
    }
  }

  if (RUN_DEPLOY) {
    try {
      const result = await invokeTool({
        action: 'deploy',
        projectPath: DEPLOY_PROJECT_PATH,
        ...(VERIFY_TEXT ? { expectedText: VERIFY_TEXT } : {}),
      });
      const ok =
        typeof result?.deployUrl === 'string' &&
        result.deployUrl.includes('.vercel.app') &&
        typeof result?.tabId === 'string' &&
        result.tabId.length > 0 &&
        result?.verified === true &&
        (result?.success === undefined || result?.success === true);
      results.push({ name: 'deploy', passed: ok });
      console.log(ok ? `✅ deploy (${result?.deployUrl})` : '❌ deploy');
      if (!ok) {
        console.log('❌ deploy result:', result);
      }
    } catch (error) {
      console.error('❌ deploy threw:', error);
      results.push({ name: 'deploy', passed: false });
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
