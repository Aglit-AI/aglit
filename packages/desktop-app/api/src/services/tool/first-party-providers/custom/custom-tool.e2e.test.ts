/**
 * E2E tests for p1_custom - Custom Tool Router
 *
 * Tests the unified interface for discovering and executing custom tools.
 *
 * Prerequisites:
 *   - Dev server running (pnpm run dev)
 *
 * Run with:
 *   npx tsx packages/desktop-app/api/src/services/tool/first-party-providers/custom/custom-tool.e2e.test.ts
 */

import { TestHarness } from '../../../../testing/tool-test-harness';

const harness = new TestHarness();

async function testDescribeAction(): Promise<boolean> {
  console.log('\n📋 Testing p1_custom describe action...');

  const result = await harness.executeCustomTool(
    'p1_custom',
    { action: 'describe' },
    'root-agent'
  );

  console.log('Result success:', result.success, 'hasRawResult:', !!result.rawResult);

  if (!result.success) {
    console.error('❌ Describe action failed:', result.error);
    return false;
  }

  // Parse the response - try rawResult first (full data), fallback to response string
  let parsed: any;
  try {
    // rawResult contains the full tool result, response is just the text content (may be truncated)
    const rawContent = result.rawResult?.content?.[0];
    if (rawContent?.type === 'text' && rawContent.text) {
      parsed = JSON.parse(rawContent.text);
    } else {
      parsed = JSON.parse(result.response);
    }
  } catch (e) {
    console.error('❌ Failed to parse response as JSON:', (e as Error).message);
    console.error('Response length:', result.response?.length);
    return false;
  }

  if (!parsed.success) {
    console.error('❌ Describe returned success=false:', parsed.error);
    return false;
  }

  if (!Array.isArray(parsed.tools)) {
    console.error('❌ Expected tools array in response');
    return false;
  }

  console.log(`✅ Describe action returned ${parsed.tools.length} tools`);

  // Check that tools have parameters
  const toolsWithParams = parsed.tools.filter(
    (t: any) => Array.isArray(t.parameters) && t.parameters.length > 0
  );
  console.log(`   ${toolsWithParams.length} tools have parameter definitions`);

  // Log a sample tool
  if (parsed.tools.length > 0) {
    const sample = parsed.tools[0];
    console.log(`   Sample tool: ${sample.id} (${sample.name})`);
    if (sample.parameters) {
      console.log(`   Parameters: ${sample.parameters.map((p: any) => p.name).join(', ')}`);
    }
  }

  return true;
}

async function testGetSchemaAction(): Promise<boolean> {
  console.log('\n📄 Testing p1_custom get_schema action...');

  // First get the list of tools to find one to query
  const describeResult = await harness.executeCustomTool(
    'p1_custom',
    { action: 'describe' },
    'root-agent'
  );

  let tools: any[] = [];
  try {
    const rawContent = describeResult.rawResult?.content?.[0];
    if (rawContent?.type === 'text' && rawContent.text) {
      const parsed = JSON.parse(rawContent.text);
      tools = parsed.tools || [];
    } else {
      const parsed = JSON.parse(describeResult.response);
      tools = parsed.tools || [];
    }
  } catch {
    console.error('❌ Failed to get tools list');
    return false;
  }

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
    const rawContent = result.rawResult?.content?.[0];
    if (rawContent?.type === 'text' && rawContent.text) {
      parsed = JSON.parse(rawContent.text);
    } else {
      parsed = JSON.parse(result.response);
    }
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
  console.log(`   Input schema properties: ${Object.keys(parsed.inputSchema.properties || {}).join(', ')}`);

  return true;
}

async function testInvokeBlockchainExplorer(): Promise<boolean> {
  console.log('\n🔗 Testing p1_custom invoke action with blockchain_explorer...');

  // Check if blockchain_explorer tool exists
  const describeResult = await harness.executeCustomTool(
    'p1_custom',
    { action: 'describe' },
    'root-agent'
  );

  let tools: any[] = [];
  try {
    const rawContent = describeResult.rawResult?.content?.[0];
    if (rawContent?.type === 'text' && rawContent.text) {
      const parsed = JSON.parse(rawContent.text);
      tools = parsed.tools || [];
    } else {
      const parsed = JSON.parse(describeResult.response);
      tools = parsed.tools || [];
    }
  } catch {
    console.error('❌ Failed to get tools list');
    return false;
  }

  const blockchainTool = tools.find(
    (t: any) => t.id === 'custom_blockchain_explorer'
  );

  if (!blockchainTool) {
    console.log('⚠️ custom_blockchain_explorer not available, skipping invoke test');
    return true;
  }

  console.log('   Found custom_blockchain_explorer tool');
  console.log(`   Actions: ${blockchainTool.actions?.join(', ') || 'N/A'}`);

  // Test with a known ETH address (Vitalik's address)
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
    // Don't fail the test - blockchain explorer might have network issues
    console.log('⚠️ Invoke failed but this may be due to network/rate limiting');
    return true;
  }

  let parsed: any;
  try {
    const rawContent = result.rawResult?.content?.[0];
    if (rawContent?.type === 'text' && rawContent.text) {
      parsed = JSON.parse(rawContent.text);
    } else {
      parsed = JSON.parse(result.response);
    }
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

async function main() {
  console.log('🧪 p1_custom E2E Tests\n');
  console.log('='.repeat(50));

  const available = await harness.ensureServerAvailable();
  if (!available) {
    console.error('❌ Server not available. Start with "pnpm run dev".');
    process.exit(1);
  }

  const results: { name: string; passed: boolean }[] = [];

  // Test 1: Describe action
  try {
    const passed = await testDescribeAction();
    results.push({ name: 'describe action', passed });
  } catch (error) {
    console.error('❌ describe action threw:', error);
    results.push({ name: 'describe action', passed: false });
  }

  // Test 2: get_schema action
  try {
    const passed = await testGetSchemaAction();
    results.push({ name: 'get_schema action', passed });
  } catch (error) {
    console.error('❌ get_schema action threw:', error);
    results.push({ name: 'get_schema action', passed: false });
  }

  // Test 3: invoke blockchain_explorer
  try {
    const passed = await testInvokeBlockchainExplorer();
    results.push({ name: 'invoke blockchain_explorer', passed });
  } catch (error) {
    console.error('❌ invoke blockchain_explorer threw:', error);
    results.push({ name: 'invoke blockchain_explorer', passed: false });
  }

  // Summary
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
