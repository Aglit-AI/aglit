/**
 * E2E test: pending user messages are drained into the next tool response.
 *
 * Prerequisites:
 *   - Dev server running locally (pnpm run dev)
 *
 * Run with:
 *   pnpm exec jest --config packages/desktop-app/api/jest.integration.config.js packages/desktop-app/api/src/services/chat/pending-user-message-service.e2e.test.ts --runInBand
 */

import { TestHarness } from '@aglit-ai/testing';

const TEST_TIMEOUT_MS = 20000;
const TEST_AGENT_ID = 'test-pending-user-message';

describe('Pending user message drain E2E', () => {
  let harness: TestHarness;
  let serverAvailable = false;
  let agentId: string | null = null;

  beforeAll(async () => {
    jest.setTimeout(TEST_TIMEOUT_MS);
    harness = new TestHarness();
    serverAvailable = await harness.ensureServerAvailable();
    if (!serverAvailable) {
      console.log('⚠️ Server not available - tests will be skipped (run pnpm run dev)');
      return;
    }

    try {
      const agent = await harness.createTestAgent({
        id: TEST_AGENT_ID,
        name: 'Pending Message Test Agent',
        shortDescription: 'Test agent for pending user message draining',
        provider: 'claude',
        toolIds: ['p1_chat', 'p1_system'],
        systemPrompt: 'You are a test agent.',
      });
      agentId = agent.id;
    } catch (error: any) {
      console.log(`⚠️ Failed to create test agent: ${error?.message ?? error}`);
    }
  }, 30000);

  afterAll(async () => {
    if (harness) {
      await harness.cleanup();
    }
  });

  it(
    'injects all queued messages into _meta.x_aglit_user_msg and clears the queue',
    async () => {
      if (!serverAvailable || !agentId) return;

      const sessionId = `pending-user-msg-${Date.now().toString(36)}`;
      const firstMessage = 'First queued message';
      const secondMessage = 'Second queued message';

      await harness.executeTool(
        'p1_chat',
        { action: 'queue_message', message: firstMessage, session_id: sessionId },
        agentId,
        { sessionId }
      );

      await harness.executeTool(
        'p1_chat',
        { action: 'queue_message', message: secondMessage, session_id: sessionId },
        agentId,
        { sessionId }
      );

      const waitResult = await harness.executeTool(
        'p1_system',
        { action: 'wait', seconds: 1 },
        agentId,
        { sessionId }
      );

      expect(waitResult.success).toBe(true);
      const meta = waitResult.rawResult?._meta ?? {};
      expect(meta.x_aglit_user_msg).toBe(`${firstMessage}\n\n${secondMessage}`);

      const secondWaitResult = await harness.executeTool(
        'p1_system',
        { action: 'wait', seconds: 1 },
        agentId,
        { sessionId }
      );

      expect(secondWaitResult.success).toBe(true);
      const secondMeta = secondWaitResult.rawResult?._meta ?? {};
      expect(secondMeta.x_aglit_user_msg).toBeUndefined();
    },
    TEST_TIMEOUT_MS
  );
});
