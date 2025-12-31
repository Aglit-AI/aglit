/**
 * Voice Intent Classifier E2E Tests
 *
 * Tests the VoiceIntentClassifier directly to measure real latency.
 * The classifier uses an ephemeral agent with NO tools and minimal system prompt.
 *
 * Prerequisites:
 * - Server running with `pnpm run dev`
 *
 * Run:
 *   cd packages/desktop-app && npx tsx api/src/services/voice/voice-intent-classifier.e2e.test.ts
 */

import { TestHarness } from '../../testing/tool-test-harness';

/**
 * Test scenarios for continuous listening classification
 */
interface TestCase {
  transcription: string;
  expectedShouldProcess: boolean;
  description: string;
  conversationContext?: string;
}

const TEST_CASES: TestCase[] = [
  // SHOULD PROCESS - Direct commands/questions
  { transcription: 'What time is it', expectedShouldProcess: true, description: 'Time question' },
  { transcription: 'Open YouTube', expectedShouldProcess: true, description: 'App command' },
  { transcription: 'Yes, do that', expectedShouldProcess: true, description: 'Continuation' },

  // SHOULD IGNORE - Background/noise
  {
    transcription: 'The stock market closed at an all-time high today',
    expectedShouldProcess: false,
    description: 'TV news',
  },
  {
    transcription: 'Previously on Game of Thrones',
    expectedShouldProcess: false,
    description: 'TV show',
  },

  // SHOULD IGNORE - Talking to someone else
  {
    transcription: 'Hey can you grab me a coffee',
    expectedShouldProcess: false,
    description: 'To another person',
  },
  {
    transcription: 'Mom, where are my keys',
    expectedShouldProcess: false,
    description: 'To family member',
  },
];

/**
 * Test classification via a minimal agent (no tools, short system prompt)
 * This simulates what the VoiceIntentClassifier does internally.
 */
async function classifyViaMinimalAgent(
  harness: TestHarness,
  transcription: string,
  classifierAgentId: string
): Promise<{
  shouldProcess: boolean;
  reason?: string;
  latencyMs: number;
  error?: string;
}> {
  const startTime = Date.now();

  const prompt = `TRANSCRIPTION: "${transcription}"

Classify: PROCESS or IGNORE?
Reply with ONLY: PROCESS: <reason> or IGNORE: <reason>`;

  try {
    const result = await harness.executeTool(
      'p1_chat',
      {
        action: 'send_message',
        message: prompt,
        agentId: classifierAgentId,
        sessionId: `classify-${Date.now()}`,
      },
      classifierAgentId,
      { timeout: 10000 }
    );

    const latencyMs = Date.now() - startTime;

    if (!result.success) {
      return { shouldProcess: true, latencyMs, error: result.error };
    }

    const response = result.response || '';
    const upper = response.toUpperCase();
    const shouldProcess = upper.includes('IGNORE') ? false : true;

    const match = response.match(/(PROCESS|IGNORE):\s*(.+)/i);
    const reason = match?.[2] || response.substring(0, 50);

    return { shouldProcess, reason: reason.trim(), latencyMs };
  } catch (error) {
    return {
      shouldProcess: true,
      latencyMs: Date.now() - startTime,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

async function runTests() {
  console.log('🧪 Voice Intent Classifier E2E Tests');
  console.log('====================================\n');

  const harness = new TestHarness();

  if (!(await harness.ensureServerAvailable())) {
    console.log('❌ Server not available. Start with: pnpm run dev');
    process.exit(1);
  }

  // Create a minimal classifier agent (only p1_chat for messaging, no other tools)
  console.log('Creating minimal classifier agent...');
  const classifierAgent = await harness.createTestAgent({
    name: 'Intent Classifier Test',
    toolIds: ['p1_chat'], // Only chat tool - no browser/terminal/etc
    provider: 'gemini',
    model: 'gemini-2.0-flash',
    systemPrompt: `You classify voice input for a continuous listening assistant.

PROCESS if: Direct command/question to assistant, or conversation continuation.
IGNORE if: TV/radio background, user talking to someone else, gibberish.

Reply with ONLY: PROCESS: <brief reason> or IGNORE: <brief reason>`,
  });
  console.log(`✅ Created agent: ${classifierAgent.id}\n`);

  const results: { description: string; passed: boolean; latencyMs: number; reason?: string }[] =
    [];
  let passed = 0,
    failed = 0;

  for (const testCase of TEST_CASES) {
    process.stdout.write(`Testing: ${testCase.description}... `);

    const result = await classifyViaMinimalAgent(
      harness,
      testCase.transcription,
      classifierAgent.id
    );
    const testPassed = result.shouldProcess === testCase.expectedShouldProcess;

    if (testPassed) {
      passed++;
      console.log(`✅ (${result.latencyMs}ms) ${result.reason || ''}`);
    } else {
      failed++;
      console.log(
        `❌ Expected ${testCase.expectedShouldProcess ? 'PROCESS' : 'IGNORE'}, got ${result.shouldProcess ? 'PROCESS' : 'IGNORE'}`
      );
      console.log(`   Reason: ${result.reason || result.error}`);
    }

    results.push({
      description: testCase.description,
      passed: testPassed,
      latencyMs: result.latencyMs,
      reason: result.reason,
    });
    await new Promise(r => setTimeout(r, 100));
  }

  // Cleanup
  await harness.cleanup();

  // Summary
  const latencies = results.map(r => r.latencyMs);
  const avgLatency = latencies.reduce((a, b) => a + b, 0) / latencies.length;

  console.log('\n====================================');
  console.log(`Summary: ${passed}/${TEST_CASES.length} passed`);
  console.log(
    `Latency: avg=${avgLatency.toFixed(0)}ms, min=${Math.min(...latencies)}ms, max=${Math.max(...latencies)}ms`
  );
  console.log('====================================');

  process.exit(failed > 0 ? 1 : 0);
}

runTests().catch(err => {
  console.error('Test error:', err);
  process.exit(1);
});
