/**
 * custom_web_smarttv_crunchyroll.e2e.test.ts
 *
 * E2E tests for the SmartTV Crunchyroll tool via p1_custom.
 *
 * Requires: pnpm run dev (desktop app + API running).
 *
 * Run with:
 *   npx tsx packages/default-workspace/src/tools/custom_web_smarttv_crunchyroll/custom_web_smarttv_crunchyroll.e2e.test.ts
 */

import { TestHarness } from '@aglit-ai/testing';

const harness = new TestHarness();
const TOOL_TIMEOUT_MS = 45000;

const DEVICE_NAME = process.env.SMARTTV_DEVICE_NAME || 'SmartTV 4k';
const DEVICE_IP = process.env.SMARTTV_DEVICE_IP || '';
const QUERY = process.env.SMARTTV_QUERY || "JoJo's Bizarre Adventure";

/**
 * Strip the [Tool Execution ID: ...] suffix that agent-management-service appends
 */
function stripExecutionIdSuffix(text: string): string {
  return text.replace(/\n+\[Tool Execution ID: [^\]]+\]\s*$/, '');
}

/**
 * Parse JSON from tool result, handling the execution ID suffix
 */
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

async function getCustomToolsList(): Promise<any[] | null> {
  const result = await harness.executeCustomTool(
    'p1_custom',
    { action: 'describe', search: 'smarttv', limit: 100 },
    'root-agent',
    { timeout: TOOL_TIMEOUT_MS }
  );

  if (!result.success) {
    console.error('Describe action failed:', result.error);
    return null;
  }

  try {
    const parsed = parseToolResultJson(result);
    return Array.isArray(parsed.tools) ? parsed.tools : [];
  } catch (e) {
    console.error('Failed to parse response as JSON:', (e as Error).message);
    return null;
  }
}

async function main() {
  console.log('🧪 custom_web_smarttv_crunchyroll E2E Tests');
  console.log('='.repeat(50));

  const available = await harness.ensureServerAvailable();
  if (!available) {
    console.error('❌ Server not available. Start with "pnpm run dev".');
    await harness.cleanup();
    process.exit(1);
  }

  const results: { name: string; passed: boolean }[] = [];

  // Test 1: Tool is discoverable
  try {
    console.log('\n📝 Test 1: Tool is discoverable');
    const tools = await getCustomToolsList();
    if (tools === null) {
      throw new Error('Failed to get custom tools list');
    }
    const ids = tools.map(tool => tool.id);
    const found = ids.includes('custom_web_smarttv_crunchyroll');
    results.push({ name: 'tool is discoverable', passed: found });
    console.log(found ? '✅ Tool found in custom tools list' : '❌ Tool not found');
  } catch (error) {
    console.error('❌ Test failed:', error);
    results.push({ name: 'tool is discoverable', passed: false });
  }

  // Test 2: Play on SmartTV (requires device)
  if (DEVICE_IP) {
    try {
      console.log('\n📝 Test 2: Play on SmartTV via Roku ECP');
      console.log(`   Device: ${DEVICE_NAME} (${DEVICE_IP})`);
      console.log(`   Query: ${QUERY}`);

      const payload: Record<string, unknown> = {
        action: 'play',
        deviceName: DEVICE_NAME,
        deviceIp: DEVICE_IP,
        query: QUERY,
      };

      const result = await harness.executeCustomTool(
        'p1_custom',
        { action: 'invoke', x_aglit_tool_name: 'custom_web_smarttv_crunchyroll', payload },
        'root-agent',
        { timeout: TOOL_TIMEOUT_MS }
      );

      if (!result.success) {
        throw new Error(result.error || 'Tool execution failed');
      }

      const parsed = parseToolResultJson(result);
      const passed = parsed.success === true && parsed.action === 'play' && parsed.query === QUERY;

      results.push({ name: 'play on SmartTV', passed });
      console.log(passed ? '✅ Play command succeeded' : '❌ Play command failed');
    } catch (error) {
      console.error('❌ Test failed:', error);
      results.push({ name: 'play on SmartTV', passed: false });
    }
  } else {
    console.log('\n⏭️  Skipping SmartTV test (SMARTTV_DEVICE_IP not set)');
  }

  // Summary
  const passed = results.filter(r => r.passed).length;
  const total = results.length;

  console.log('\n' + '='.repeat(50));
  console.log('📊 Test Summary:');
  for (const r of results) {
    console.log(`   ${r.passed ? '✅' : '❌'} ${r.name}`);
  }
  console.log(`\n   ${passed}/${total} tests passed`);

  if (passed < total) {
    await harness.cleanup();
    process.exit(1);
  }
  await harness.cleanup();
  process.exit(0);
}

main().catch(async error => {
  console.error('Fatal error:', error);
  await harness.cleanup();
  process.exit(1);
});
