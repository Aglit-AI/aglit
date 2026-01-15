/**
 * E2E tests for custom_linkedin (via p1_custom).
 *
 * Run with:
 *   npx tsx packages/web-tools/src/tools/custom_linkedin/custom_linkedin.e2e.test.ts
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
  return JSON.parse(stripExecutionIdSuffix(textToParse));
}

async function invokeLinkedin(payload: Record<string, unknown>) {
  const result = await harness.executeCustomTool(
    'p1_custom',
    { action: 'invoke', x_aglit_tool_name: 'custom_linkedin', payload },
    'root-agent',
    { timeout: 120000 }
  );

  if (!result.success) {
    throw new Error(result.error || 'Invoke failed');
  }

  const parsed = parseToolResultJson(result);
  if (parsed?.success === false) {
    const errorText = typeof parsed?.error === 'string' ? parsed.error : 'Unknown error';
    throw new Error(errorText);
  }
  return parsed?.result ?? parsed;
}

async function main() {
  console.log('🧪 custom_linkedin E2E Tests');
  console.log('='.repeat(40));

  const available = await harness.ensureServerAvailable();
  if (!available) {
    console.error('❌ Server not available. Start with "pnpm run dev".');
    process.exit(1);
  }

  const results: { name: string; passed: boolean }[] = [];
  const recipientProfileUrl = process.env.LINKEDIN_TEST_RECIPIENT_URL || '';
  const postUrl = process.env.LINKEDIN_TEST_POST_URL || '';

  if (!recipientProfileUrl) {
    console.error('❌ LINKEDIN_TEST_RECIPIENT_URL is required for send_message tests.');
    process.exit(1);
  }

  if (!postUrl) {
    console.error('❌ LINKEDIN_TEST_POST_URL is required for view_post tests.');
    process.exit(1);
  }

  try {
    const result = await invokeLinkedin({ action: 'view_feed', waitMs: 0 });
    const ok = Boolean(result?.success) && typeof result?.url === 'string';
    results.push({ name: 'view_feed', passed: ok });
    console.log(ok ? '✅ view_feed' : '❌ view_feed');
  } catch (error) {
    console.error('❌ view_feed threw:', error);
    results.push({ name: 'view_feed', passed: false });
  }

  try {
    const result = await invokeLinkedin({ action: 'view_messages', waitMs: 0 });
    const ok = Boolean(result?.success) && typeof result?.url === 'string';
    results.push({ name: 'view_messages', passed: ok });
    console.log(ok ? '✅ view_messages' : '❌ view_messages');
  } catch (error) {
    console.error('❌ view_messages threw:', error);
    results.push({ name: 'view_messages', passed: false });
  }

  try {
    const result = await invokeLinkedin({ action: 'view_post', postUrl, waitMs: 0 });
    const ok = Boolean(result?.success) && typeof result?.url === 'string';
    results.push({ name: 'view_post', passed: ok });
    console.log(ok ? '✅ view_post' : '❌ view_post');
  } catch (error) {
    console.error('❌ view_post threw:', error);
    results.push({ name: 'view_post', passed: false });
  }

  try {
    const result = await invokeLinkedin({
      action: 'send_message',
      recipientProfileUrl,
      messageText: 'Hello from Aglit tools test.',
      waitMs: 0,
    });
    const ok = Boolean(result?.success) && typeof result?.url === 'string';
    results.push({ name: 'send_message', passed: ok });
    console.log(ok ? '✅ send_message' : '❌ send_message');
  } catch (error) {
    console.error('❌ send_message threw:', error);
    results.push({ name: 'send_message', passed: false });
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
