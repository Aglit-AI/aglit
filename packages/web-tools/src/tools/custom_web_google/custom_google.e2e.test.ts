/**
 * E2E tests for custom_web_google (via p1_custom).
 *
 * Run with:
 *   npx tsx packages/web-tools/src/tools/custom_web_google/custom_web_google.e2e.test.ts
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
    { action: 'invoke', x_aglit_tool_name: 'custom_web_google', payload },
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

async function runBrowserScript(windowId: string, code: string) {
  const result = await harness.executeCustomTool(
    'p1_browser',
    { action: 'execute_javascript', windowId, code },
    'root-agent',
    { timeout: TOOL_TIMEOUT_MS }
  );

  if (!result.success) {
    throw new Error(result.error || 'p1_browser execute_javascript failed');
  }

  const parsed = normalizeParsedResult(parseToolResultJson(result));
  const parsedResult = unwrapNestedResult(parsed);
  return (
    parsedResult?.returnValue ??
    parsedResult?.structuredResponse?.result ??
    parsedResult?.result ??
    parsedResult
  );
}

async function navigateBrowser(url: string) {
  const result = await harness.executeCustomTool(
    'p1_browser',
    { action: 'navigate', url },
    'root-agent',
    { timeout: TOOL_TIMEOUT_MS }
  );

  if (!result.success) {
    throw new Error(result.error || 'p1_browser navigate failed');
  }

  const parsed = normalizeParsedResult(parseToolResultJson(result));
  const parsedResult = unwrapNestedResult(parsed);
  const windowId = String(parsedResult?.windowId || parsedResult?.tabId || '');
  if (!windowId) {
    throw new Error('p1_browser navigate did not return windowId');
  }
  return { windowId, parsedResult };
}

async function main() {
  console.log('🧪 custom_web_google E2E Tests');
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

  let oauthWindowId = '';
  try {
    const fixtureHtml = `
      <!doctype html>
      <html>
        <body>
          <button id="continue" aria-label="Continue with Google">Continue with Google</button>
          <script>
            window.__aglitGoogleOauthClicks = 0;
            document.getElementById('continue').addEventListener('click', function () {
              window.__aglitGoogleOauthClicks = Number(window.__aglitGoogleOauthClicks || 0) + 1;
            });
          </script>
        </body>
      </html>
    `;
    const fixtureUrl = `data:text/html;charset=utf-8,${encodeURIComponent(fixtureHtml)}`;
    const nav = await navigateBrowser(fixtureUrl);
    oauthWindowId = nav.windowId;

    const clickResult = await invokeTool({
      action: 'click_continue_with_google',
      windowId: oauthWindowId,
      waitMs: 0,
    });
    const clickCount = await runBrowserScript(
      oauthWindowId,
      `(() => Number(window.__aglitGoogleOauthClicks || 0))();`
    );

    const serializedClickResult =
      typeof clickResult === 'string' ? clickResult : JSON.stringify(clickResult || {});
    const ok =
      serializedClickResult.includes('click_continue_with_google') && Number(clickCount) >= 1;
    results.push({ name: 'click_continue_with_google', passed: ok });
    console.log(ok ? '✅ click_continue_with_google' : '❌ click_continue_with_google');
    if (!ok) {
      console.log('❌ click_continue_with_google result:', clickResult);
      console.log('❌ click count:', clickCount);
    }
  } catch (error) {
    console.error('❌ click_continue_with_google threw:', error);
    results.push({ name: 'click_continue_with_google', passed: false });
  } finally {
    if (oauthWindowId) {
      try {
        await navigateBrowser('about:blank');
      } catch {
        // Best effort cleanup.
      }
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
