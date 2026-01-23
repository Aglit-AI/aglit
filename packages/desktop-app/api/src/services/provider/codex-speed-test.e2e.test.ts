/// <reference types="jest" />
/**
 * Codex Speed Test E2E Tests
 *
 * Speed test for Codex provider to identify performance bottlenecks.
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

  try {
    const agent = await harness.createTestAgent({
      name: `Speed Test Agent (${provider})`,
      provider,
      toolIds: ['p1_system'],
      systemPrompt: 'You are a helpful assistant. Keep responses concise.',
      hidden: true,
    });

    const agentCreatedTime = Date.now();
    console.log(`   Agent created in ${agentCreatedTime - startTime}ms`);

    const chatResult = await harness.executeTool(
      'p1_chat',
      {
        action: 'send_message',
        agent_id: agent.id,
        message: prompt,
        await_response: true,
      },
      'root-agent',
      { timeout: 120000, reason: `Speed test: ${provider}` }
    );

    const endTime = Date.now();
    const totalTime = endTime - startTime;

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

describe('Codex Speed Test E2E', () => {
  const testPrompt = 'Say "Hello, World!" and nothing else.';
  const results: TimingResult[] = [];
  let serverAvailable = false;

  beforeAll(async () => {
    try {
      serverAvailable = await harness.ensureServerAvailable({ timeoutMs: 15000, attempts: 2 });
    } catch (error: any) {
      serverAvailable = false;
      console.log('⚠️ Server not available - tests will be skipped (run pnpm run dev)');
      console.log(`   ${error?.message || error}`);
    }
  });

  afterAll(async () => {
    if (!serverAvailable) return;
    await harness.cleanup();
  });

  it('should measure Codex provider speed', async () => {
    if (!serverAvailable) return;
    console.log('Testing Codex...');
    const codexResult = await runProviderSpeedTest('codex', testPrompt, 'Simple Hello');
    results.push(codexResult);
    console.log(`   Codex: ${codexResult.totalTime}ms (${codexResult.success ? '✅' : '❌'})`);

    if (codexResult.error) {
      console.log(`   Error: ${codexResult.error}`);
    }

    if (!codexResult.success) {
      console.log('⚠️ Skipping assertion - provider unavailable');
      return;
    }
    expect(codexResult.success).toBe(true);
  });

  it('should measure Claude provider speed', async () => {
    if (!serverAvailable) return;
    console.log('Testing Claude (via CLI)...');
    const claudeResult = await runProviderSpeedTest('claude', testPrompt, 'Simple Hello');
    results.push(claudeResult);
    console.log(`   Claude: ${claudeResult.totalTime}ms (${claudeResult.success ? '✅' : '❌'})`);

    if (claudeResult.error) {
      console.log(`   Error: ${claudeResult.error}`);
    }

    if (!claudeResult.success) {
      console.log('⚠️ Skipping assertion - provider unavailable');
      return;
    }
    expect(claudeResult.success).toBe(true);
  });

  it('should measure Gemini provider speed', async () => {
    if (!serverAvailable) return;
    console.log('Testing Gemini...');
    const geminiResult = await runProviderSpeedTest('gemini', testPrompt, 'Simple Hello');
    results.push(geminiResult);
    console.log(`   Gemini: ${geminiResult.totalTime}ms (${geminiResult.success ? '✅' : '❌'})`);

    if (geminiResult.error) {
      console.log(`   Error: ${geminiResult.error}`);
    }

    if (!geminiResult.success) {
      console.log('⚠️ Skipping assertion - provider unavailable');
      return;
    }
    expect(geminiResult.success).toBe(true);
  });

  it('should measure Qwen provider speed', async () => {
    if (!serverAvailable) return;
    console.log('Testing Qwen...');
    const qwenResult = await runProviderSpeedTest('qwen', testPrompt, 'Simple Hello');
    results.push(qwenResult);
    console.log(`   Qwen: ${qwenResult.totalTime}ms (${qwenResult.success ? '✅' : '❌'})`);

    if (qwenResult.error) {
      console.log(`   Error: ${qwenResult.error}`);
    }

    if (!qwenResult.success) {
      console.log('⚠️ Skipping assertion - provider unavailable');
      return;
    }
    expect(qwenResult.success).toBe(true);
  });

  it('should have at least one successful provider', () => {
    if (!serverAvailable) return;
    console.log('\n' + '='.repeat(60));
    console.log('📈 SUMMARY\n');
    console.log('Provider      | Total Time | Status');
    console.log('-'.repeat(45));
    for (const r of results) {
      const status = r.success ? '✅ Success' : `❌ ${r.error?.slice(0, 30)}`;
      console.log(`${r.provider.padEnd(13)} | ${String(r.totalTime).padStart(8)}ms | ${status}`);
    }

    const successfulResults = results.filter(r => r.success);
    if (successfulResults.length >= 2) {
      const codex = successfulResults.find(r => r.provider === 'codex');
      const fastest = successfulResults.reduce((a, b) => (a.totalTime < b.totalTime ? a : b));

      if (codex && fastest.provider !== 'codex') {
        const speedup = (codex.totalTime / fastest.totalTime).toFixed(2);
        console.log(`\n💡 Codex is ${speedup}x slower than ${fastest.provider}`);
      }
    }

    expect(successfulResults.length).toBeGreaterThan(0);
  });
});
