/**
 * E2E tests for custom_cloudflare (via p1_custom).
 *
 * Run with:
 *   npx tsx packages/web-tools/src/tools/custom_cloudflare/custom_cloudflare.e2e.test.ts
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

async function invokeCloudflare(payload: Record<string, unknown>, timeoutMs = 60000) {
  const result = await harness.executeCustomTool(
    'p1_custom',
    { action: 'invoke', x_aglit_tool_name: 'custom_cloudflare', payload },
    'root-agent',
    { timeout: timeoutMs }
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
  console.log('🧪 custom_cloudflare E2E Tests');
  console.log('='.repeat(40));

  const available = await harness.ensureServerAvailable();
  if (!available) {
    console.error('❌ Server not available. Start with "pnpm run dev".');
    process.exit(1);
  }

  const results: { name: string; passed: boolean }[] = [];

  // Test 1: open (dashboard home)
  try {
    const result = await invokeCloudflare({ action: 'open', waitMs: 0 });
    const ok = Boolean(result?.success) && typeof result?.url === 'string';
    results.push({ name: 'open', passed: ok });
    console.log(ok ? '✅ open' : '❌ open');
    if (!ok) {
      console.log('   result:', JSON.stringify(result, null, 2));
    }
  } catch (error) {
    console.error('❌ open threw:', error);
    results.push({ name: 'open', passed: false });
  }

  // Test 2: view_domains (no accountId — falls back to dashboard home)
  try {
    const result = await invokeCloudflare({ action: 'view_domains', waitMs: 0 });
    const ok = Boolean(result?.success) && typeof result?.url === 'string';
    results.push({ name: 'view_domains (no accountId)', passed: ok });
    console.log(ok ? '✅ view_domains (no accountId)' : '❌ view_domains (no accountId)');
    if (!ok) {
      console.log('   result:', JSON.stringify(result, null, 2));
    }
  } catch (error) {
    console.error('❌ view_domains (no accountId) threw:', error);
    results.push({ name: 'view_domains (no accountId)', passed: false });
  }

  // Test 3: view_workers (no accountId — falls back to dashboard home)
  try {
    const result = await invokeCloudflare({ action: 'view_workers', waitMs: 0 });
    const ok = Boolean(result?.success) && typeof result?.url === 'string';
    results.push({ name: 'view_workers (no accountId)', passed: ok });
    console.log(ok ? '✅ view_workers (no accountId)' : '❌ view_workers (no accountId)');
    if (!ok) {
      console.log('   result:', JSON.stringify(result, null, 2));
    }
  } catch (error) {
    console.error('❌ view_workers (no accountId) threw:', error);
    results.push({ name: 'view_workers (no accountId)', passed: false });
  }

  // Test 4: view_pages (no accountId — falls back to dashboard home)
  try {
    const result = await invokeCloudflare({ action: 'view_pages', waitMs: 0 });
    const ok = Boolean(result?.success) && typeof result?.url === 'string';
    results.push({ name: 'view_pages (no accountId)', passed: ok });
    console.log(ok ? '✅ view_pages (no accountId)' : '❌ view_pages (no accountId)');
    if (!ok) {
      console.log('   result:', JSON.stringify(result, null, 2));
    }
  } catch (error) {
    console.error('❌ view_pages (no accountId) threw:', error);
    results.push({ name: 'view_pages (no accountId)', passed: false });
  }

  // Test 5: view_r2 (no accountId — falls back to dashboard home)
  try {
    const result = await invokeCloudflare({ action: 'view_r2', waitMs: 0 });
    const ok = Boolean(result?.success) && typeof result?.url === 'string';
    results.push({ name: 'view_r2 (no accountId)', passed: ok });
    console.log(ok ? '✅ view_r2 (no accountId)' : '❌ view_r2 (no accountId)');
    if (!ok) {
      console.log('   result:', JSON.stringify(result, null, 2));
    }
  } catch (error) {
    console.error('❌ view_r2 (no accountId) threw:', error);
    results.push({ name: 'view_r2 (no accountId)', passed: false });
  }

  // Test 6: view_zero_trust (no accountId — falls back to dashboard home)
  try {
    const result = await invokeCloudflare({ action: 'view_zero_trust', waitMs: 0 });
    const ok = Boolean(result?.success) && typeof result?.url === 'string';
    results.push({ name: 'view_zero_trust (no accountId)', passed: ok });
    console.log(ok ? '✅ view_zero_trust (no accountId)' : '❌ view_zero_trust (no accountId)');
    if (!ok) {
      console.log('   result:', JSON.stringify(result, null, 2));
    }
  } catch (error) {
    console.error('❌ view_zero_trust (no accountId) threw:', error);
    results.push({ name: 'view_zero_trust (no accountId)', passed: false });
  }

  // Test 7: view_dns without domain — should fail with error
  try {
    await invokeCloudflare({ action: 'view_dns', waitMs: 0 });
    // Should not reach here — missing domain must throw
    results.push({ name: 'view_dns (missing domain → error)', passed: false });
    console.log('❌ view_dns (missing domain → error): expected error but got success');
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    const ok = msg.includes('domain');
    results.push({ name: 'view_dns (missing domain → error)', passed: ok });
    console.log(
      ok ? '✅ view_dns (missing domain → error)' : '❌ view_dns (missing domain → error)'
    );
    if (!ok) {
      console.log('   error:', msg);
    }
  }

  // Test 8: register_domain without domain — should fail with error
  try {
    await invokeCloudflare({ action: 'register_domain', accountId: 'test123', waitMs: 0 });
    results.push({ name: 'register_domain (missing domain → error)', passed: false });
    console.log('❌ register_domain (missing domain → error): expected error but got success');
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    const ok = msg.includes('domain');
    results.push({ name: 'register_domain (missing domain → error)', passed: ok });
    console.log(
      ok
        ? '✅ register_domain (missing domain → error)'
        : '❌ register_domain (missing domain → error)'
    );
    if (!ok) {
      console.log('   error:', msg);
    }
  }

  const passed = results.filter(r => r.passed).length;
  const total = results.length;

  console.log('='.repeat(40));
  console.log(`Result: ${passed}/${total} tests passed`);
  process.exitCode = passed === total ? 0 : 1;
}

main().catch(error => {
  console.error('❌ Test run failed:', error);
  process.exit(1);
});
