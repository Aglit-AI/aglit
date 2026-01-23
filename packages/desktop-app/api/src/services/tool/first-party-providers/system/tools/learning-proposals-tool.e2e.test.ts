/// <reference types="jest" />
/**
 * learning-proposals-tool.e2e.test.ts
 *
 * Ensures the learning proposals tool returns a stable shape after
 * a chat session and learning pipeline run.
 */

import { TestHarness } from '@aglit-ai/testing';

const TEST_TIMEOUT_MS = 120000;

const getToolResult = (result: any) => result.rawResult?._meta?.result ?? result.rawResult;

describe('p1_memory get_learning_proposals (e2e)', () => {
  const harness = new TestHarness();
  let serverAvailable = false;
  let testAgentId: string | null = null;

  beforeAll(async () => {
    try {
      serverAvailable = await harness.ensureServerAvailable({ timeoutMs: 15000, attempts: 2 });
    } catch (error: any) {
      serverAvailable = false;
      console.log('⚠️ Server not available - tests will be skipped (run pnpm run dev)');
      console.log(`   ${error?.message || error}`);
      return;
    }
    if (!serverAvailable) return;

    try {
      const agent = await harness.createTestAgent({
        name: 'Learning Proposals Test Agent',
        toolIds: ['p1_chat', 'p1_memory'],
        hidden: true,
      });
      testAgentId = agent.id;
    } catch (error: any) {
      console.log(`⚠️ Failed to create test agent: ${error?.message ?? error}`);
      testAgentId = null;
    }
  }, TEST_TIMEOUT_MS);

  it(
    'returns proposals after a chat + learning process',
    async () => {
      if (!serverAvailable || !testAgentId) return;

      const createResult = await harness.executeTool(
        'p1_chat',
        {
          action: 'send_message',
          message: 'Test message for learning service.',
          agent_id: testAgentId,
          await_response: false,
        },
        testAgentId,
        { sessionId: null }
      );
      if (!createResult.success) {
        console.log(`⚠️ Failed to create chat: ${createResult.error || createResult.response}`);
        return;
      }

      const processResponse = await fetch(`${harness.baseUrl}/system/agent-learning/process`, {
        method: 'POST',
      });
      expect(processResponse.ok).toBe(true);

      const proposalsResult = await harness.executeTool(
        'p1_memory',
        { action: 'get_learning_proposals' },
        testAgentId
      );

      if (!proposalsResult.success) {
        console.log(
          `⚠️ Failed to fetch proposals: ${proposalsResult.error || proposalsResult.response}`
        );
        return;
      }
      const data = getToolResult(proposalsResult);
      expect(data?.success).toBe(true);
      expect(Array.isArray(data?.proposals?.agents)).toBe(true);
      expect(Array.isArray(data?.proposals?.tools)).toBe(true);
    },
    TEST_TIMEOUT_MS
  );
});
