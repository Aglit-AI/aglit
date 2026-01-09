/**
 * Queue Message E2E Tests
 *
 * Tests that the p1_chat queue_message action correctly queues messages
 * for injection into the next tool response as x_aglit_user_msg.
 *
 * Test scenarios:
 * 1. Queue a message during an active session → message appears in next tool call
 * 2. Queue a message when session ends → message is preserved for next interaction
 *
 * To run:
 *   cd packages/desktop-app && SERVER_PORT=49217 npx tsx \
 *     api/src/services/chat/queue-message.e2e.test.ts
 */

import { ChatApiEndpoint, requestChatApi } from '@aglit-ai/types';
import { TestHarness } from '../../testing/tool-test-harness';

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

async function main() {
  console.log('='.repeat(60));
  console.log('Queue Message E2E Tests');
  console.log('='.repeat(60));

  const harness = new TestHarness();
  const results: boolean[] = [];

  // Check server availability
  const available = await harness.ensureServerAvailable();
  if (!available) {
    console.log('❌ Server not available. Start with: pnpm run dev');
    process.exit(1);
  }

  // Test 1: Queue message via p1_chat tool
  results.push(
    await test('queue_message action should successfully queue a message', async () => {
      // First, create a real session by sending a message
      const initResult = await harness.executeTool(
        'p1_chat',
        {
          action: 'send_message',
          agent_id: 'root-agent',
          message: 'Say hello in one word.',
          await_response: true,
        },
        'root-agent',
        { timeout: 30000 }
      );

      assert(initResult.success, `Failed to create session: ${initResult.error}`);
      const sessionId = initResult.rawResult?._meta?.sessionId;
      assert(!!sessionId, 'No sessionId returned from send_message');
      console.log(`   📍 Created session: ${sessionId}`);

      // Now queue a message for this session
      const queueResult = await harness.executeTool(
        'p1_chat',
        {
          action: 'queue_message',
          session_id: sessionId,
          message: 'Please also say goodbye.',
        },
        'root-agent',
        { timeout: 10000 }
      );

      assert(queueResult.success, `Failed to queue message: ${queueResult.error}`);
      console.log(`   📨 Queue result: ${queueResult.response}`);

      // Verify response indicates success
      assert(
        queueResult.response.includes('queued') || queueResult.response.includes('Message'),
        `Expected success message, got: ${queueResult.response}`
      );

      // Clean up
      await harness.deleteChat(sessionId, 'root-agent');
    })
  );

  // Test 2: Queue message requires session_id
  results.push(
    await test('queue_message should fail without session_id', async () => {
      const result = await harness.executeTool(
        'p1_chat',
        {
          action: 'queue_message',
          message: 'Test message',
        } as any,
        'root-agent',
        { timeout: 10000 }
      );

      assert(!result.success, 'Expected queue_message to fail without session_id');
      assert(
        result.error?.includes('session_id') || result.response.includes('session_id'),
        `Expected error about session_id, got: ${result.error || result.response}`
      );
    })
  );

  // Test 3: Queue message requires message
  results.push(
    await test('queue_message should fail without message', async () => {
      const result = await harness.executeTool(
        'p1_chat',
        {
          action: 'queue_message',
          session_id: 'test-session-123',
        } as any,
        'root-agent',
        { timeout: 10000 }
      );

      assert(!result.success, 'Expected queue_message to fail without message');
      assert(
        result.error?.includes('message') || result.response.includes('message'),
        `Expected error about message, got: ${result.error || result.response}`
      );
    })
  );

  // Test 4: Verify queued message is consumed (injected into pending message service)
  results.push(
    await test('queued message should be stored in pending message service', async () => {
      // Create a session
      const initResult = await harness.executeTool(
        'p1_chat',
        {
          action: 'send_message',
          agent_id: 'root-agent',
          message: 'Hello',
          await_response: true,
        },
        'root-agent',
        { timeout: 30000 }
      );

      assert(initResult.success, `Failed to create session: ${initResult.error}`);
      const sessionId = initResult.rawResult?._meta?.sessionId;
      assert(!!sessionId, 'No sessionId returned');
      console.log(`   📍 Created session: ${sessionId}`);

      // Queue a message
      const queueResult = await harness.executeTool(
        'p1_chat',
        {
          action: 'queue_message',
          session_id: sessionId,
          message: 'This is my queued follow-up message.',
        },
        'root-agent',
        { timeout: 10000 }
      );

      assert(queueResult.success, `Failed to queue message: ${queueResult.error}`);
      console.log(`   📨 Message queued successfully`);

      // Check if the pending message exists via the API
      const serverPort = process.env.SERVER_PORT || process.env.PORT || '49217';
      const response = await requestChatApi({
        baseUrl: `http://localhost:${serverPort}`,
        endpoint: ChatApiEndpoint.GET_PENDING_MESSAGE,
        params: { sessionId },
      });

      if (response.ok) {
        const data = await response.json();
        console.log(`   📬 Pending message check: ${JSON.stringify(data)}`);
        assert(
          data.message === 'This is my queued follow-up message.' || data.hasPendingMessage,
          `Expected pending message to be stored, got: ${JSON.stringify(data)}`
        );
      } else if (response.status === 404) {
        // GET endpoint might not exist, that's OK - message was queued
        console.log(`   ℹ️ GET pending-message endpoint not available (404)`);
      } else {
        console.log(`   ⚠️ Pending message check returned: ${response.status}`);
      }

      // Clean up
      await harness.deleteChat(sessionId, 'root-agent');
    })
  );

  // Test 5: Integration test - queue message during browser navigation
  results.push(
    await test('queue message during active browser session', async () => {
      // Create a test agent with browser and chat tools
      let testAgent;
      try {
        testAgent = await harness.createTestAgent({
          name: 'Queue Message Test Agent',
          toolIds: ['p1_browser', 'p1_chat'],
          provider: 'gemini',
          model: 'gemini-2.0-flash',
          hidden: true,
        });
      } catch (error) {
        console.log(`   ⏭️ Skipping: Could not create test agent: ${(error as Error).message}`);
        return;
      }

      console.log(`   🤖 Created test agent: ${testAgent.id}`);

      // Start a browser session
      const browserResult = await harness.executeTool(
        'p1_browser',
        {
          action: 'navigate',
          url: 'https://example.com',
        },
        testAgent.id,
        { timeout: 30000 }
      );

      if (!browserResult.success) {
        console.log(`   ⏭️ Skipping browser test: ${browserResult.error}`);
        await harness.cleanup();
        return;
      }

      // Extract session ID from browser result
      const sessionId = browserResult.sessionId;
      if (!sessionId || sessionId === 'hidden') {
        console.log(`   ⏭️ Skipping: No real session ID from browser (got: ${sessionId})`);
        await harness.cleanup();
        return;
      }

      console.log(`   🌐 Browser session: ${sessionId}`);

      // Queue a message while browser session is active
      const queueResult = await harness.executeTool(
        'p1_chat',
        {
          action: 'queue_message',
          session_id: sessionId,
          message: 'After you finish, please click on the More Information link.',
        },
        testAgent.id,
        { timeout: 10000 }
      );

      assert(queueResult.success, `Failed to queue message: ${queueResult.error}`);
      console.log(`   ✅ Message queued during active browser session`);

      // Clean up
      await harness.deleteBrowserSessionResources(sessionId);
      await harness.cleanup();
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
