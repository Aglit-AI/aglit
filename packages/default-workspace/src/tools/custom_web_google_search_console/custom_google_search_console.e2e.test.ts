/**
 * E2E tests for custom_web_google_search_console (via p1_custom).
 *
 * Run with:
 *   npx tsx packages/default-workspace/src/tools/custom_web_google_search_console/custom_google_search_console.e2e.test.ts
 */

import { TestHarness } from '@aglit-ai/testing';

const harness = new TestHarness();
const TOOL_TIMEOUT_MS = 70000;

function stripExecutionIdSuffix(text: string): string {
  return text.replace(/\n+\[Tool Execution ID: [^\]]+\]\s*$/, '');
}

type ToolExecutionResult = {
  rawResult?: {
    content?: Array<{ type?: string; text?: string }>;
  };
  response: string;
};

function asObject(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' ? (value as Record<string, unknown>) : {};
}

function asBoolean(value: unknown): boolean | undefined {
  return typeof value === 'boolean' ? value : undefined;
}

function getSubmitAttempt(result: Record<string, unknown>): Record<string, unknown> {
  const data = asObject(result.data);
  return asObject(data.submitAttempt);
}

function parseToolResultJson(result: ToolExecutionResult): unknown {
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

function normalizeParsedResult(parsed: unknown): unknown {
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

function unwrapNestedResult(parsed: unknown): unknown {
  const parsedObject = asObject(parsed);
  const value = parsedObject.result ?? parsed;
  return normalizeParsedResult(typeof value === 'string' ? stripExecutionIdSuffix(value) : value);
}

async function invokeTool(payload: Record<string, unknown>) {
  const result = await harness.executeCustomTool(
    'p1_custom',
    { action: 'invoke', x_aglit_tool_name: 'custom_web_google_search_console', payload },
    'root-agent',
    { timeout: TOOL_TIMEOUT_MS }
  );

  if (!result.success) {
    throw new Error(result.error || 'Invoke failed');
  }

  const parsed = normalizeParsedResult(parseToolResultJson(result));
  return asObject(unwrapNestedResult(parsed));
}

async function main() {
  console.log('🧪 custom_web_google_search_console E2E Tests');
  console.log('='.repeat(60));

  const available = await harness.ensureServerAvailable();
  if (!available) {
    console.error('❌ Server not available. Start with "pnpm run dev".');
    await harness.cleanup();
    process.exit(1);
  }

  const results: Array<{ name: string; passed: boolean; skipped?: boolean }> = [];
  let toolUnavailable = false;
  const propertyUrl = process.env.GSC_E2E_PROPERTY_URL;
  const sitemapUrl = process.env.GSC_E2E_SITEMAP_URL || 'sitemap.xml';

  try {
    const openSitemapsResult = await invokeTool({
      action: 'open_sitemaps',
      ...(propertyUrl ? { propertyUrl } : {}),
      waitMs: 0,
    });
    const openSitemapsPassed =
      openSitemapsResult?.success === true &&
      typeof openSitemapsResult?.tabId === 'string' &&
      typeof openSitemapsResult?.url === 'string' &&
      openSitemapsResult.url.includes('/sitemaps');
    results.push({ name: 'open_sitemaps', passed: openSitemapsPassed });
    console.log(openSitemapsPassed ? '✅ open_sitemaps' : '❌ open_sitemaps');
    if (!openSitemapsPassed) {
      console.log('open_sitemaps result:', openSitemapsResult);
    }
  } catch (error) {
    const errorText = error instanceof Error ? error.message : String(error);
    if (
      errorText.includes('Invalid custom tool reference: custom_web_google_search_console') ||
      errorText.includes('INVALID_TOOL_REFERENCE')
    ) {
      console.log(
        'ℹ️ Skipping: custom_web_google_search_console is not installed on this endpoint.'
      );
      results.push({ name: 'open_sitemaps', passed: true, skipped: true });
      toolUnavailable = true;
    } else {
      console.error('❌ open_sitemaps threw:', error);
      results.push({ name: 'open_sitemaps', passed: false });
    }
  }

  if (toolUnavailable) {
    console.log('ℹ️ Skipping submit_sitemap dry-run test (tool not installed on this endpoint).');
    results.push({ name: 'submit_sitemap_dry_run', passed: true, skipped: true });
  } else if (!propertyUrl) {
    console.log('ℹ️ Skipping submit_sitemap dry-run test (set GSC_E2E_PROPERTY_URL to enable).');
    results.push({ name: 'submit_sitemap_dry_run', passed: true, skipped: true });
  } else {
    try {
      const submitResult = await invokeTool({
        action: 'submit_sitemap',
        propertyUrl,
        sitemapUrl,
        dryRun: true,
        waitMs: 500,
      });
      const submitAttempt = getSubmitAttempt(submitResult);

      const loginRequired = Boolean(
        asBoolean(submitResult.loginRequired) || asBoolean(submitAttempt.loginRequired)
      );
      if (loginRequired) {
        console.log('ℹ️ submit_sitemap dry-run skipped: login required in browser session.');
        results.push({ name: 'submit_sitemap_dry_run', passed: true, skipped: true });
      } else {
        const dryRunPassed =
          asBoolean(submitResult.success) === true &&
          asBoolean(submitResult.dryRun) === true &&
          (asBoolean(submitAttempt.inputFound) === true ||
            asBoolean(submitAttempt.submitButtonFound) === true);

        results.push({ name: 'submit_sitemap_dry_run', passed: dryRunPassed });
        console.log(dryRunPassed ? '✅ submit_sitemap_dry_run' : '❌ submit_sitemap_dry_run');
        if (!dryRunPassed) {
          console.log('submit_sitemap dry-run result:', submitResult);
        }
      }
    } catch (error) {
      console.error('❌ submit_sitemap_dry_run threw:', error);
      results.push({ name: 'submit_sitemap_dry_run', passed: false });
    }
  }

  const passed = results.filter(r => r.passed).length;
  const total = results.length;

  console.log('='.repeat(60));
  for (const result of results) {
    const icon = result.skipped ? '⏭️' : result.passed ? '✅' : '❌';
    console.log(`   ${icon} ${result.name}`);
  }
  console.log(`\n   ${passed}/${total} checks passed`);

  await harness.cleanup();
  process.exit(passed === total ? 0 : 1);
}

main().catch(async error => {
  console.error('Fatal error:', error);
  await harness.cleanup();
  process.exit(1);
});
