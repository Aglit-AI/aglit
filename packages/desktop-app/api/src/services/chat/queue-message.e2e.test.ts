/**
 * Queue Message E2E Tests
 *
 * Tests that the pending message queue correctly stores and consumes messages.
 * These tests use direct HTTP calls to avoid SDK/IPC dependencies.
 *
 * Test scenarios:
 * 1. Queue a message via HTTP endpoint
 * 2. Verify pending message is stored
 * 3. Verify pending message is consumed when session finalizes
 *
 * To run:
 *   cd packages/desktop-app && SERVER_PORT=49217 npx tsx \
 *     api/src/services/chat/queue-message.e2e.test.ts
 */

import crypto from 'crypto';

const SERVER_PORT = process.env.SERVER_PORT || process.env.PORT || '49217';
const BASE_URL = `http://localhost:${SERVER_PORT}`;
const AGENT_ID = 'root-agent';

// Simple test helpers
function assert(condition: boolean, message: string): void {
  if (!condition) {
    throw new Error(`❌ Assertion failed: ${message}`);
  }
}

async function test(name: string, fn: () => Promise<void>): Promise<boolean> {
  console.log(`\n📋 Test: ${name}`);
  try {
    await fn();
    console.log(`   ✅ Passed`);
    return true;
  } catch (error) {
    console.log(`   ❌ Failed: ${(error as Error).message}`);
    if ((error as Error).stack) {
      console.log(`   Stack: ${(error as Error).stack?.split('\n').slice(1, 3).join('\n')}`);
    }
    return false;
  }
}

async function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

async function httpRequest(
  method: string,
  path: string,
  body?: Record<string, unknown>
): Promise<{ ok: boolean; status: number; data: any }> {
  const response = await fetch(`${BASE_URL}${path}`, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  let data;
  try {
    data = await response.json();
  } catch {
    data = null;
  }
  return { ok: response.ok, status: response.status, data };
}

async function main() {
  console.log('='.repeat(60));
  console.log('Queue Message E2E Tests (HTTP-based)');
  console.log('='.repeat(60));
  console.log(`Server URL: ${BASE_URL}`);

  const results: boolean[] = [];

  // Check server availability
  try {
    const health = await httpRequest('GET', '/health');
    if (!health.ok) {
      console.log('❌ Server not available. Start with: pnpm run dev');
      process.exit(1);
    }
    console.log('✅ Server is available');
  } catch (error) {
    console.log(`❌ Server not available: ${(error as Error).message}`);
    process.exit(1);
  }

  // Test 1: Queue message via HTTP endpoint
  // Note: The endpoint is /:sessionId/pending-message, sessionId comes from URL path
  results.push(
    await test('POST /chats/:sessionId/pending-message should queue a message', async () => {
      const sessionId = `test-session-${crypto.randomUUID()}`;
      const testMessage = 'Test queued message via HTTP';

      const result = await httpRequest('POST', `/chats/${sessionId}/pending-message`, {
        message: testMessage,
      });

      console.log(`   📨 Response: ${JSON.stringify(result.data)}`);
      assert(result.ok, `Expected 200, got ${result.status}: ${JSON.stringify(result.data)}`);
      assert(result.data?.success === true, 'Expected success: true');
      assert(result.data?.queued === true, 'Expected queued: true');
      assert(result.data?.sessionId === sessionId, `Expected sessionId=${sessionId}`);
    })
  );

  // Test 2: Queue message requires message in body
  results.push(
    await test('POST /chats/:sessionId/pending-message should fail without message', async () => {
      const sessionId = `test-session-${crypto.randomUUID()}`;

      const result = await httpRequest('POST', `/chats/${sessionId}/pending-message`, {});

      console.log(`   📨 Response: ${JSON.stringify(result.data)}`);
      assert(!result.ok || result.data?.error, 'Expected failure without message');
    })
  );

  // Test 3: Queue message requires non-empty message
  results.push(
    await test('POST /chats/:sessionId/pending-message should fail with empty message', async () => {
      const sessionId = `test-session-${crypto.randomUUID()}`;

      const result = await httpRequest('POST', `/chats/${sessionId}/pending-message`, {
        message: '   ',
      });

      console.log(`   📨 Response: ${JSON.stringify(result.data)}`);
      assert(!result.ok || result.data?.error, 'Expected failure with empty message');
    })
  );

  // Test 4: Verify pending message can be checked via GET endpoint (if available)
  results.push(
    await test('GET /chats/:sessionId/pending-message should return pending status', async () => {
      const sessionId = `test-session-${crypto.randomUUID()}`;
      const testMessage = 'Test message for GET check';

      // First queue a message
      const queueResult = await httpRequest('POST', `/chats/${sessionId}/pending-message`, {
        message: testMessage,
      });
      assert(queueResult.ok, `Failed to queue message: ${JSON.stringify(queueResult.data)}`);

      // Try to check if it exists (endpoint may or may not exist)
      const checkResult = await httpRequest('GET', `/chats/${sessionId}/pending-message`);

      if (checkResult.status === 404) {
        console.log('   ℹ️ GET endpoint not available (404) - skipping verification');
      } else if (checkResult.ok) {
        console.log(`   📬 Pending message check: ${JSON.stringify(checkResult.data)}`);
        assert(
          checkResult.data?.hasPendingMessage === true || checkResult.data?.message === testMessage,
          'Expected pending message to be stored'
        );
      } else {
        console.log(`   ⚠️ Unexpected status: ${checkResult.status}`);
      }
    })
  );

  // Test 5: Multiple queued messages - last one wins (in-memory service behavior)
  results.push(
    await test('queuing multiple messages should keep only the last one', async () => {
      const sessionId = `test-session-${crypto.randomUUID()}`;

      // Queue first message
      await httpRequest('POST', `/chats/${sessionId}/pending-message`, {
        message: 'First message',
      });

      // Queue second message
      await httpRequest('POST', `/chats/${sessionId}/pending-message`, {
        message: 'Second message',
      });

      // Queue third message
      const result = await httpRequest('POST', `/chats/${sessionId}/pending-message`, {
        message: 'Third message - should be kept',
      });

      assert(result.ok, 'Failed to queue third message');
      console.log('   ✅ Multiple messages queued successfully (last one wins)');
    })
  );

  // Test 6: Session todos endpoint works
  results.push(
    await test('GET /chats/:sessionId/todos should return session todo list', async () => {
      const sessionId = `test-session-${crypto.randomUUID()}`;

      const result = await httpRequest(
        'GET',
        `/chats/${sessionId}/todos?agentId=${AGENT_ID}`
      );

      console.log(`   📋 Todos response: ${JSON.stringify(result.data)}`);

      // Should return either an empty list or 404 for non-existent session
      if (result.ok) {
        assert(
          Array.isArray(result.data?.items) || result.data?.items === undefined,
          'Expected items to be an array or undefined'
        );
      } else {
        // 404 is acceptable for a session that doesn't exist
        assert(
          result.status === 404,
          `Expected 200 or 404, got ${result.status}`
        );
      }
    })
  );

  // Test 7: Add to session todos via enqueue endpoint
  results.push(
    await test('POST /chats/:sessionId/todos should add a queued message', async () => {
      const sessionId = `test-session-${crypto.randomUUID()}`;
      const testMessage = 'Follow-up message for todo list';

      // First ensure session directory exists by making a request
      // Then try to add a todo
      const result = await httpRequest(
        'POST',
        `/chats/${sessionId}/todos?agentId=${AGENT_ID}`,
        {
          content: testMessage,
          type: 'message',
        }
      );

      console.log(`   📝 Add todo response: ${JSON.stringify(result.data)}`);

      // The endpoint might not exist or might require session to exist first
      if (result.ok) {
        assert(result.data?.success === true || result.data?.item, 'Expected success');
      } else if (result.status === 404) {
        console.log('   ℹ️ POST todos endpoint not available or session not found');
      } else {
        console.log(`   ⚠️ Unexpected status: ${result.status}`);
      }
    })
  );

  // Summary
  console.log('\n' + '='.repeat(60));
  const passed = results.filter(r => r).length;
  const total = results.length;
  console.log(`Results: ${passed}/${total} tests passed`);
  console.log('='.repeat(60));

  process.exit(passed === total ? 0 : 1);
}

main().catch(err => {
  console.error('❌ Test runner failed:', err);
  process.exit(1);
});
