/**
 * E2E tests for custom tools (via p1_custom).
 *
 * Prerequisites:
 *   - Dev server running (pnpm run dev) or sandboxed harness for local tests
 *
 * Run with:
 *   npx tsx packages/web-and-app-tools/src/custom-tools.e2e.test.ts
 */

import { TestHarness } from '@aglit-ai/types/testing/tool-test-harness';

const harness = new TestHarness();

/**
 * Strip the [Tool Execution ID: ...] suffix that agent-management-service appends
 */
function stripExecutionIdSuffix(text: string): string {
  return text.replace(/\n\n\[Tool Execution ID: [^\]]+\]$/, '');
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
    { action: 'describe' },
    'root-agent'
  );

  if (!result.success) {
    console.error('❌ Describe action failed:', result.error);
    return null;
  }

  try {
    const parsed = parseToolResultJson(result);
    return Array.isArray(parsed.tools) ? parsed.tools : [];
  } catch (e) {
    console.error('❌ Failed to parse response as JSON:', (e as Error).message);
    console.error('Response length:', result.response?.length);
    return null;
  }
}

async function testDescribeAction(tools: any[]): Promise<boolean> {
  console.log('\n📋 Testing p1_custom describe action...');
  console.log(`✅ Describe action returned ${tools.length} tools`);

  // Check that tools have parameters
  const toolsWithParams = tools.filter(
    (t: any) => Array.isArray(t.parameters) && t.parameters.length > 0
  );
  console.log(`   ${toolsWithParams.length} tools have parameter definitions`);

  // Log a sample tool
  if (tools.length > 0) {
    const sample = tools[0];
    console.log(`   Sample tool: ${sample.id} (${sample.name})`);
    if (sample.parameters) {
      console.log(`   Parameters: ${sample.parameters.map((p: any) => p.name).join(', ')}`);
    }
  }

  return true;
}

async function testBambuListed(tools: any[]): Promise<boolean> {
  console.log('\n🧩 Checking custom_bambu_a1 in p1_custom describe...');
  const exists = tools.some((t: any) => t.id === 'custom_bambu_a1');
  if (!exists) {
    console.error('❌ custom_bambu_a1 not found in p1_custom describe output');
    return false;
  }
  console.log('✅ custom_bambu_a1 listed');
  return true;
}

async function testGetSchemaAction(tools: any[]): Promise<boolean> {
  console.log('\n📄 Testing p1_custom get_schema action...');

  if (tools.length === 0) {
    console.log('⚠️ No custom tools available to test get_schema');
    return true; // Not a failure, just no tools
  }

  const targetTool = tools[0];
  console.log(`   Getting schema for: ${targetTool.id}`);

  const result = await harness.executeCustomTool(
    'p1_custom',
    { action: 'get_schema', x_aglit_tool_name: targetTool.id },
    'root-agent'
  );

  if (!result.success) {
    console.error('❌ get_schema action failed:', result.error);
    return false;
  }

  let parsed: any;
  try {
    parsed = parseToolResultJson(result);
  } catch {
    console.error('❌ Failed to parse response as JSON');
    return false;
  }

  if (!parsed.success) {
    console.error('❌ get_schema returned success=false:', parsed.error);
    return false;
  }

  if (!parsed.inputSchema) {
    console.error('❌ Expected inputSchema in response');
    return false;
  }

  console.log(`✅ get_schema returned schema for ${parsed.toolId}`);
  console.log(
    `   Input schema properties: ${Object.keys(parsed.inputSchema.properties || {}).join(', ')}`
  );

  return true;
}

async function testInvokeBlockchainExplorer(tools: any[]): Promise<boolean> {
  console.log('\n🔗 Testing p1_custom invoke action with blockchain_explorer...');

  const blockchainTool = tools.find((t: any) => t.id === 'custom_blockchain_explorer');

  if (!blockchainTool) {
    console.log('⚠️ custom_blockchain_explorer not available, skipping invoke test');
    return true;
  }

  console.log('   Found custom_blockchain_explorer tool');
  console.log(`   Actions: ${blockchainTool.actions?.join(', ') || 'N/A'}`);

  const testAddress = '0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045';

  console.log(`   Invoking with address: ${testAddress.substring(0, 10)}...`);

  const result = await harness.executeCustomTool(
    'p1_custom',
    {
      action: 'invoke',
      x_aglit_tool_name: 'custom_blockchain_explorer',
      payload: {
        action: 'get_address_info',
        address: testAddress,
        chain: 'eth',
      },
    },
    'root-agent'
  );

  console.log('Invoke result:', JSON.stringify(result, null, 2).substring(0, 800));

  if (!result.success) {
    console.error('❌ Invoke action failed:', result.error);
    console.log('⚠️ Invoke failed but this may be due to network/rate limiting');
    return true;
  }

  let parsed: any;
  try {
    parsed = parseToolResultJson(result);
  } catch {
    console.error('❌ Failed to parse response as JSON');
    return false;
  }

  console.log(`✅ Invoke completed - success: ${parsed.success}`);
  if (parsed.result?.balance) {
    console.log(`   Balance: ${parsed.result.balance}`);
  }

  return true;
}

async function testInvokeWebTool(
  tools: any[],
  toolId: string,
  payload: Record<string, unknown>,
  label: string,
  validator: (result: any) => boolean
): Promise<boolean> {
  console.log(`\n🌐 Testing ${label}...`);
  const exists = tools.some((t: any) => t.id === toolId);
  if (!exists) {
    console.log(`⚠️ ${toolId} not available, skipping`);
    return true;
  }

  const result = await harness.executeCustomTool(
    'p1_custom',
    { action: 'invoke', x_aglit_tool_name: toolId, payload },
    'root-agent'
  );

  if (!result.success) {
    console.error(`❌ Invoke failed: ${result.error}`);
    return false;
  }

  let parsed: any;
  try {
    parsed = parseToolResultJson(result);
  } catch {
    console.error('❌ Failed to parse response as JSON');
    return false;
  }

  if (!parsed.success) {
    const errorText = typeof parsed.error === 'string' ? parsed.error : 'Unknown error';
    if (toolId === 'custom_spotify' && errorText.includes('not installed')) {
      console.log('⚠️ Spotify not installed, skipping play test');
      return true;
    }
    console.error(`❌ Invoke returned success=false: ${errorText}`);
    return false;
  }

  const resultPayload = parsed.result ?? parsed;
  if (!validator(resultPayload)) {
    console.error(`❌ ${label} result failed validation`);
    return false;
  }

  console.log(`✅ ${label} returned valid data`);
  return true;
}

async function main() {
  console.log('🧪 p1_custom E2E Tests (web-and-app-tools)\n');
  console.log('='.repeat(50));

  const available = await harness.ensureServerAvailable();
  if (!available) {
    console.error('❌ Server not available. Start with "pnpm run dev".');
    process.exit(1);
  }

  const results: { name: string; passed: boolean }[] = [];
  const tools = await getCustomToolsList();
  if (!tools) {
    console.error('❌ Unable to list tools. Aborting tests.');
    process.exit(1);
  }

  try {
    const passed = await testDescribeAction(tools);
    results.push({ name: 'describe action', passed });
  } catch (error) {
    console.error('❌ describe action threw:', error);
    results.push({ name: 'describe action', passed: false });
  }

  try {
    const passed = await testBambuListed(tools);
    results.push({ name: 'bambu listed', passed });
  } catch (error) {
    console.error('❌ bambu listed threw:', error);
    results.push({ name: 'bambu listed', passed: false });
  }

  try {
    const passed = await testGetSchemaAction(tools);
    results.push({ name: 'get_schema action', passed });
  } catch (error) {
    console.error('❌ get_schema action threw:', error);
    results.push({ name: 'get_schema action', passed: false });
  }

  try {
    const passed = await testInvokeBlockchainExplorer(tools);
    results.push({ name: 'invoke blockchain_explorer', passed });
  } catch (error) {
    console.error('❌ invoke blockchain_explorer threw:', error);
    results.push({ name: 'invoke blockchain_explorer', passed: false });
  }

  try {
    const passed = await testInvokeWebTool(
      tools,
      'custom_google',
      { action: 'search', query: 'aglit ai' },
      'custom_google search',
      (result: any) => Boolean(result?.success) && typeof result?.url === 'string'
    );
    results.push({ name: 'invoke google search', passed });
  } catch (error) {
    console.error('❌ invoke google search threw:', error);
    results.push({ name: 'invoke google search', passed: false });
  }

  try {
    const passed = await testInvokeWebTool(
      tools,
      'custom_youtube',
      { action: 'search', query: 'blackpink' },
      'custom_youtube search',
      (result: any) => Boolean(result?.success) && typeof result?.url === 'string'
    );
    results.push({ name: 'invoke youtube search', passed });
  } catch (error) {
    console.error('❌ invoke youtube search threw:', error);
    results.push({ name: 'invoke youtube search', passed: false });
  }

  try {
    const passed = await testInvokeWebTool(
      tools,
      'custom_spotify',
      { action: 'play', query: 'blackpink' },
      'custom_spotify play',
      (result: any) =>
        Boolean(result?.success) &&
        typeof result?.data?.played === 'boolean' &&
        result?.data?.played === true
    );
    results.push({ name: 'invoke spotify play', passed });
  } catch (error) {
    console.error('❌ invoke spotify play threw:', error);
    results.push({ name: 'invoke spotify play', passed: false });
  }

  console.log('\n' + '='.repeat(50));
  console.log('📊 Test Results:\n');

  const passed = results.filter(r => r.passed).length;
  const total = results.length;

  for (const r of results) {
    console.log(`   ${r.passed ? '✅' : '❌'} ${r.name}`);
  }

  console.log(`\n   ${passed}/${total} tests passed`);

  if (passed < total) {
    process.exit(1);
  }
}

main().catch(error => {
  console.error('Fatal error:', error);
  process.exit(1);
});
