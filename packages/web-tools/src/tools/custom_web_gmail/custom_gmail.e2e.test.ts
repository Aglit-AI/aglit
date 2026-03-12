/**
 * E2E tests for custom_web_gmail (via p1_custom).
 *
 * Run with:
 *   npx tsx packages/web-tools/src/tools/custom_web_gmail/custom_web_gmail.e2e.test.ts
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
    { action: 'invoke', x_aglit_tool_name: 'custom_web_gmail', payload },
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
  console.log('🧪 custom_web_gmail E2E Tests');
  console.log('='.repeat(40));

  const available = await harness.ensureServerAvailable();
  if (!available) {
    console.error('❌ Server not available. Start with "pnpm run dev".');
    await harness.cleanup();
    process.exit(1);
  }

  const results: { name: string; passed: boolean }[] = [];

  try {
    const result = await invokeTool({ action: 'view_inbox', waitMs: 0 });
    const ok =
      typeof result?.url === 'string' &&
      (result?.success === undefined || result?.success === true);
    results.push({ name: 'view_inbox', passed: ok });
    console.log(ok ? '✅ view_inbox' : '❌ view_inbox');
    if (!ok) {
      console.log('❌ view_inbox result:', result);
    }
  } catch (error) {
    console.error('❌ view_inbox threw:', error);
    results.push({ name: 'view_inbox', passed: false });
  }

  try {
    const nav = await harness.executeTool(
      'p1_browser',
      { action: 'navigate', url: 'about:blank', browserType: 'chrome' },
      'root-agent',
      { timeout: 60000, reason: 'E2E: open local login fixture' }
    );
    const tabId = String((nav as any)?.rawResult?._meta?.tabId || '');
    if (!tabId) {
      throw new Error(`Failed to open browser fixture tab: ${nav.error || nav.response}`);
    }

    const fixtureHtml = `<!doctype html>
<html>
  <head><meta charset="utf-8"><title>OAuth Email Fixture</title></head>
  <body>
    <button id="google-btn" type="button">Continue with Google</button>
    <form id="login-form">
      <label for="email">Email</label>
      <input id="email" name="email" type="email" autocomplete="username" />
      <button id="next-btn" type="submit">Next</button>
    </form>
    <div id="status"></div>
    <script>
      const form = document.getElementById('login-form');
      const email = document.getElementById('email');
      const google = document.getElementById('google-btn');
      const status = document.getElementById('status');
      google.addEventListener('click', () => {
        document.body.setAttribute('data-google-clicked', '1');
        status.textContent = 'google-clicked';
      });
      form.addEventListener('submit', (event) => {
        event.preventDefault();
        document.body.setAttribute('data-submitted', '1');
        document.body.setAttribute('data-email', email.value);
        status.textContent = 'submitted:' + email.value;
        if (!document.getElementById('password')) {
          const input = document.createElement('input');
          input.type = 'password';
          input.id = 'password';
          input.setAttribute('aria-label', 'Password');
          document.body.appendChild(input);
        }
      });
    </script>
  </body>
</html>`;

    await harness.executeTool(
      'p1_browser',
      {
        action: 'execute_javascript',
        tabId,
        timeout: 8000,
        code: `(() => { document.open(); document.write(${JSON.stringify(fixtureHtml)}); document.close(); return { ok: true }; })()`,
      },
      'root-agent',
      { timeout: 60000, reason: 'E2E: install login fixture' }
    );

    const loginEmail = 'qa.oauth@example.com';
    const loginResult = await invokeTool({
      action: 'login_with_email',
      emailAddress: loginEmail,
      tabId,
      waitMs: 400,
    });
    const stage = loginResult?.data?.loginAssist?.stage || loginResult?.data?.loginProgress?.stage;
    const stageOk = stage === 'password_step' || stage === 'next_step';

    const verify = await harness.executeTool(
      'p1_browser',
      {
        action: 'execute_javascript',
        tabId,
        timeout: 6000,
        code: `(() => ({
          submitted: document.body.getAttribute('data-submitted') === '1',
          email: document.body.getAttribute('data-email') || '',
          hasPassword: Boolean(document.querySelector('input[type="password"]'))
        }))()`,
      },
      'root-agent',
      { timeout: 60000, reason: 'E2E: verify login fixture submission' }
    );
    const verifyMeta = verify.rawResult?._meta;
    const verifyValue = verifyMeta?.returnValue ?? verifyMeta?.structuredResponse?.result ?? null;
    const verifyResult = verifyValue && typeof verifyValue === 'object' ? verifyValue : {};

    const ok =
      Boolean(verifyResult.submitted) &&
      String(verifyResult.email || '') === loginEmail &&
      Boolean(verifyResult.hasPassword) &&
      stageOk;
    results.push({ name: 'login_with_email', passed: ok });
    console.log(ok ? '✅ login_with_email' : '❌ login_with_email');
    if (!ok) {
      console.log('❌ login_with_email result:', {
        stage,
        loginResult,
        verifyResult,
      });
    }
  } catch (error) {
    console.error('❌ login_with_email threw:', error);
    results.push({ name: 'login_with_email', passed: false });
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
