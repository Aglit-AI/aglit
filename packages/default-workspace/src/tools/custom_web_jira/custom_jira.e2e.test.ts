/**
 * E2E tests for custom_web_jira (via p1_custom).
 *
 * Run with:
 *   npx tsx packages/default-workspace/src/tools/custom_web_jira/custom_web_jira.e2e.test.ts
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
    { action: 'invoke', x_aglit_tool_name: 'custom_web_jira', payload },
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
  console.log('🧪 custom_web_jira E2E Tests');
  console.log('='.repeat(40));

  const available = await harness.ensureServerAvailable({
    attempts: 8,
    delayMs: 1000,
    timeoutMs: 4000,
  });
  if (!available) {
    console.error('❌ Server not available. Start with "pnpm run dev".');
    await harness.cleanup();
    process.exit(1);
  }

  const results: { name: string; passed: boolean }[] = [];

  try {
    const result = await invokeTool({ action: 'view_projects', waitMs: 0 });
    const hasTab = typeof result?.tabId === 'string' && result.tabId.length > 0;
    const requiresAuth = result?.needsUserAction === true && result?.reason === 'oauth_required';
    const hasProjects =
      result?.success === true &&
      result?.action === 'view_projects' &&
      Array.isArray(result?.data?.projects);
    const ok = hasTab && (requiresAuth || hasProjects);
    results.push({ name: 'view_projects', passed: ok });
    if (ok && requiresAuth) {
      console.log('✅ view_projects (auth_required flow)');
    } else {
      console.log(ok ? '✅ view_projects' : '❌ view_projects');
    }
    if (!ok) {
      console.log('❌ view_projects result:', result);
    }
  } catch (error) {
    console.error('❌ view_projects threw:', error);
    results.push({ name: 'view_projects', passed: false });
  }

  try {
    const result = await invokeTool({ action: 'search_issues', query: 'platform', waitMs: 0 });
    const hasTab = typeof result?.tabId === 'string' && result.tabId.length > 0;
    const requiresAuth = result?.needsUserAction === true && result?.reason === 'oauth_required';
    const hasIssues =
      result?.success === true &&
      result?.action === 'search_issues' &&
      Array.isArray(result?.data?.issues);
    const ok = hasTab && (requiresAuth || hasIssues);
    results.push({ name: 'search_issues', passed: ok });
    if (ok && requiresAuth) {
      console.log('✅ search_issues (auth_required flow)');
    } else {
      console.log(ok ? '✅ search_issues' : '❌ search_issues');
    }
    if (!ok) {
      console.log('❌ search_issues result:', result);
    }
  } catch (error) {
    console.error('❌ search_issues threw:', error);
    results.push({ name: 'search_issues', passed: false });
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
