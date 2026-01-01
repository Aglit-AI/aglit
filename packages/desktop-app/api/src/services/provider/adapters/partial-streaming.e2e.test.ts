/**
 * E2E tests for partial streaming (text_delta events) across all provider adapters.
 *
 * These tests verify that each provider correctly emits text_delta SSE events
 * during LLM response streaming, enabling real-time partial text rendering in the UI.
 *
 * To run:
 *   1. Start the dev server: pnpm run dev
 *   2. Run the test: npx tsx packages/desktop-app/api/src/services/provider/adapters/partial-streaming.e2e.test.ts
 */

import { TestHarness } from '../../../testing/tool-test-harness';

const harness = new TestHarness();

interface TextDeltaEvent {
  type: 'text_delta';
  delta: string;
  timestamp: number;
}

interface StreamingTestResult {
  provider: string;
  textDeltaCount: number;
  totalDeltaLength: number;
  firstDeltaMs: number | null;
  finalResponseLength: number;
  success: boolean;
  error?: string;
}

/**
 * Send a message via SSE and collect text_delta events.
 */
async function testProviderStreaming(
  agentId: string,
  prompt: string,
  timeoutMs: number = 60000
): Promise<StreamingTestResult> {
  const startTime = Date.now();
  const textDeltas: TextDeltaEvent[] = [];
  let firstDeltaTime: number | null = null;
  let finalResponse = '';
  let sessionEnded = false;

  return new Promise(resolve => {
    const controller = new AbortController();
    const timeout = setTimeout(() => {
      controller.abort();
      resolve({
        provider: agentId,
        textDeltaCount: textDeltas.length,
        totalDeltaLength: textDeltas.reduce((sum, d) => sum + d.delta.length, 0),
        firstDeltaMs: firstDeltaTime ? firstDeltaTime - startTime : null,
        finalResponseLength: finalResponse.length,
        success: false,
        error: 'Timeout waiting for response',
      });
    }, timeoutMs);

    const sessionId = `test-streaming-${Date.now()}`;
    // Use the correct chat endpoint: /chats/:agentId/stream
    const url = `${harness.baseUrl}/chats/${agentId}/stream?sessionId=${encodeURIComponent(sessionId)}`;

    fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'text/event-stream',
      },
      body: JSON.stringify({ query: prompt }),
      signal: controller.signal,
    })
      .then(async response => {
        if (!response.ok) {
          throw new Error(`HTTP ${response.status}: ${await response.text()}`);
        }

        const reader = response.body?.getReader();
        if (!reader) {
          throw new Error('No response body');
        }

        const decoder = new TextDecoder();
        let buffer = '';

        while (!sessionEnded) {
          const { done, value } = await reader.read();
          if (done) break;

          buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split('\n');
          buffer = lines.pop() || '';

          for (const line of lines) {
            if (!line.startsWith('data: ')) continue;
            const jsonStr = line.slice(6);
            if (!jsonStr.trim() || jsonStr === '[DONE]') continue;

            try {
              const event = JSON.parse(jsonStr);

              // Track text_delta events (our new streaming mechanism)
              if (event.type === 'text_delta') {
                if (firstDeltaTime === null) {
                  firstDeltaTime = Date.now();
                }
                textDeltas.push(event as TextDeltaEvent);
              }

              // Track final response from message_added
              if (event.type === 'message_added' && event.message?.content) {
                finalResponse += event.message.content;
              }

              // Session end signals
              if (
                event.type === 'session_stop' ||
                event.type === 'session_end' ||
                event.type === 'done'
              ) {
                sessionEnded = true;
              }
            } catch {
              // Skip malformed JSON
            }
          }
        }

        clearTimeout(timeout);
        resolve({
          provider: agentId,
          textDeltaCount: textDeltas.length,
          totalDeltaLength: textDeltas.reduce((sum, d) => sum + d.delta.length, 0),
          firstDeltaMs: firstDeltaTime ? firstDeltaTime - startTime : null,
          finalResponseLength: finalResponse.length,
          success: textDeltas.length > 0,
          error: textDeltas.length === 0 ? 'No text_delta events received' : undefined,
        });
      })
      .catch(error => {
        clearTimeout(timeout);
        resolve({
          provider: agentId,
          textDeltaCount: textDeltas.length,
          totalDeltaLength: 0,
          firstDeltaMs: null,
          finalResponseLength: 0,
          success: false,
          error: error.message,
        });
      });
  });
}

/**
 * Create a test agent for a specific provider.
 */
async function createProviderTestAgent(
  provider: 'claude' | 'qwen' | 'gemini' | 'codex'
): Promise<string> {
  const agent = await harness.createTestAgent({
    name: `Streaming Test (${provider})`,
    provider,
    toolIds: [], // No tools needed - just testing text streaming
    systemPrompt: 'You are a helpful assistant. Respond concisely.',
    hidden: true,
  });
  return agent.id;
}

async function main() {
  console.log('🧪 Partial Streaming E2E Tests\n');
  console.log('Testing that text_delta SSE events are emitted during LLM response streaming.\n');

  const available = await harness.ensureServerAvailable();
  if (!available) {
    console.error('❌ Server not available. Start with: pnpm run dev');
    process.exit(1);
  }

  const providers: Array<'claude' | 'qwen' | 'gemini' | 'codex'> = [
    'claude',
    'qwen',
    'gemini',
    'codex',
  ];

  const results: StreamingTestResult[] = [];
  const testPrompt = 'What is 2 + 2? Answer in one sentence.';

  for (const provider of providers) {
    console.log(`\n📡 Testing ${provider.toUpperCase()} adapter...`);

    try {
      const agentId = await createProviderTestAgent(provider);
      console.log(`   Created test agent: ${agentId}`);

      const result = await testProviderStreaming(agentId, testPrompt);
      results.push({ ...result, provider });

      if (result.success) {
        console.log(`   ✅ ${provider}: ${result.textDeltaCount} text_delta events`);
        console.log(
          `      First delta: ${result.firstDeltaMs}ms, Total chars: ${result.totalDeltaLength}`
        );
      } else {
        console.log(`   ⚠️  ${provider}: ${result.error}`);
        if (result.error?.includes('Provider') || result.error?.includes('API')) {
          console.log(`      (Provider may not be configured - skipping)`);
        }
      }
    } catch (error: any) {
      console.log(`   ❌ ${provider}: ${error.message}`);
      results.push({
        provider,
        textDeltaCount: 0,
        totalDeltaLength: 0,
        firstDeltaMs: null,
        finalResponseLength: 0,
        success: false,
        error: error.message,
      });
    }
  }

  // Cleanup
  console.log('\n🧹 Cleaning up test agents...');
  await harness.cleanup();

  // Summary
  console.log('\n📊 Summary:\n');
  console.log('Provider    | text_delta | First Delta | Status');
  console.log('------------|------------|-------------|--------');

  let passCount = 0;
  let skipCount = 0;

  for (const result of results) {
    const status = result.success
      ? '✅ PASS'
      : result.error?.includes('Provider') || result.error?.includes('not configured')
        ? '⏭️  SKIP'
        : '❌ FAIL';

    if (result.success) passCount++;
    if (status.includes('SKIP')) skipCount++;

    const firstDelta = result.firstDeltaMs ? `${result.firstDeltaMs}ms` : 'N/A';
    console.log(
      `${result.provider.padEnd(11)} | ${String(result.textDeltaCount).padEnd(10)} | ${firstDelta.padEnd(11)} | ${status}`
    );
  }

  console.log('\n');

  const failCount = results.length - passCount - skipCount;
  if (failCount > 0) {
    console.log(`❌ ${failCount} adapter(s) failed streaming tests.`);
    process.exit(1);
  } else if (passCount === 0 && skipCount === results.length) {
    console.log('⚠️  All providers skipped (not configured). Configure at least one provider.');
    process.exit(0);
  } else {
    console.log(`✅ ${passCount} adapter(s) passed streaming tests.`);
    process.exit(0);
  }
}

main().catch(error => {
  console.error('Fatal error:', error);
  process.exit(1);
});
