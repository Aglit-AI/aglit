/**
 * codex-speed-test.e2e.test.ts
 *
 * Speed test for Codex provider to identify performance bottlenecks.
 *
 * Run with:
 *   npx tsx packages/desktop-app/api/src/services/provider/codex-speed-test.e2e.test.ts
 */

import { TestHarness } from '@aglit-ai/testing';

const harness = new TestHarness();

interface TimingResult {
  testName: string;
  provider: string;
  prompt: string;
  timeToFirstResponse?: number;
  totalTime: number;
  success: boolean;
  error?: string;
  responsePreview?: string;
}

async function runProviderSpeedTest(
  provider: 'codex' | 'claude' | 'gemini' | 'qwen',
  prompt: string,
  testName: string
): Promise<TimingResult> {
  const startTime = Date.now();
  let firstResponseTime: number | undefined;

  try {
    // Create a test agent with the specified provider
    const agent = await harness.createTestAgent({
      name: `Speed Test Agent (${provider})`,
      provider,
      toolIds: ['p1_system'],
      systemPrompt: 'You are a helpful assistant. Keep responses concise.',
      hidden: true,
    });

    const agentCreatedTime = Date.now();
    console.log(`   Agent created in ${agentCreatedTime - startTime}ms`);

    // Execute a simple prompt via p1_chat tool
    const chatResult = await harness.executeTool(
      'p1_chat',
      {
        action: 'send_message',
        agent_id: agent.id,
        message: prompt,
        await_response: true, // Wait for response synchronously
        x_aglit_tool_reason: `Speed test: ${provider}`,
      },
      'root-agent',
      { timeout: 120000 }
    );

    const endTime = Date.now();
    const totalTime = endTime - startTime;

    // Clean up
    await harness.deleteAgent(agent.id);

    if (!chatResult.success) {
      return {
        testName,
        provider,
        prompt,
        totalTime,
        success: false,
        error: chatResult.error || 'Unknown error',
      };
    }

    return {
      testName,
      provider,
      prompt,
      totalTime,
      success: true,
      responsePreview: chatResult.response?.slice(0, 200),
    };
  } catch (error: any) {
    const endTime = Date.now();
    return {
      testName,
      provider,
      prompt,
      totalTime: endTime - startTime,
      success: false,
      error: error.message,
    };
  }
}

async function main() {
  console.log('🚀 Codex Speed Test\n');
  console.log('='.repeat(60));

  const available = await harness.ensureServerAvailable();
  if (!available) {
    console.error('❌ Server not available. Start with: pnpm run dev');
    process.exit(1);
  }

  console.log('\n📊 Running speed tests...\n');

  const testPrompt = 'Say "Hello, World!" and nothing else.';
  const results: TimingResult[] = [];

  // Test Codex
  console.log('Testing Codex...');
  const codexResult = await runProviderSpeedTest('codex', testPrompt, 'Simple Hello');
  results.push(codexResult);
  console.log(`   Codex: ${codexResult.totalTime}ms (${codexResult.success ? '✅' : '❌'})`);

  // Test Claude for comparison (if ClaudeDirectService is available)
  console.log('\nTesting Claude (via CLI)...');
  const claudeResult = await runProviderSpeedTest('claude', testPrompt, 'Simple Hello');
  results.push(claudeResult);
  console.log(`   Claude: ${claudeResult.totalTime}ms (${claudeResult.success ? '✅' : '❌'})`);

  // Test Gemini
  console.log('\nTesting Gemini...');
  const geminiResult = await runProviderSpeedTest('gemini', testPrompt, 'Simple Hello');
  results.push(geminiResult);
  console.log(`   Gemini: ${geminiResult.totalTime}ms (${geminiResult.success ? '✅' : '❌'})`);

  // Test Qwen
  console.log('\nTesting Qwen...');
  const qwenResult = await runProviderSpeedTest('qwen', testPrompt, 'Simple Hello');
  results.push(qwenResult);
  console.log(`   Qwen: ${qwenResult.totalTime}ms (${qwenResult.success ? '✅' : '❌'})`);

  // Summary
  console.log('\n' + '='.repeat(60));
  console.log('📈 SUMMARY\n');
  console.log('Provider      | Total Time | Status');
  console.log('-'.repeat(45));
  for (const r of results) {
    const status = r.success ? '✅ Success' : `❌ ${r.error?.slice(0, 30)}`;
    console.log(`${r.provider.padEnd(13)} | ${String(r.totalTime).padStart(8)}ms | ${status}`);
  }

  // Calculate speedup potential
  const successfulResults = results.filter(r => r.success);
  if (successfulResults.length >= 2) {
    const codex = successfulResults.find(r => r.provider === 'codex');
    const fastest = successfulResults.reduce((a, b) => (a.totalTime < b.totalTime ? a : b));

    if (codex && fastest.provider !== 'codex') {
      const speedup = (codex.totalTime / fastest.totalTime).toFixed(2);
      console.log(`\n💡 Codex is ${speedup}x slower than ${fastest.provider}`);
      console.log(
        `   Potential time savings: ${codex.totalTime - fastest.totalTime}ms per request`
      );
    }
  }

  console.log('\n' + '='.repeat(60));
  console.log('\n🔍 Analysis of Codex bottlenecks:');
  console.log('1. CLI startup overhead - spawning node + codex CLI process');
  console.log('2. Config file writes - writing ~/.codex/config.toml each session');
  console.log('3. MCP bridge overhead - tools go through MCP stdio server');
  console.log('4. Process coordination - multiple processes communicating');
  console.log('\n💡 Solution: Create CodexDirectService similar to ClaudeDirectService');
  console.log('   - Direct OpenAI SDK calls instead of CLI');
  console.log('   - Local tool execution via ToolsProviderService');
  console.log('   - Stream responses directly to clients');

  await harness.cleanup();
  console.log('\n✅ Test complete');
}

main().catch(error => {
  console.error('❌ Test failed:', error);
  process.exit(1);
});
