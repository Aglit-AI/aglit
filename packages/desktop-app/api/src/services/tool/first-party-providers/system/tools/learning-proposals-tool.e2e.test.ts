/// <reference types="jest" />
/**
 * learning-proposals-tool.e2e.test.ts
 *
 * Ensures the learning proposals tool returns a stable shape after
 * a chat session and learning pipeline run.
 */

import { TestHarness } from '../../../../../testing/tool-test-harness';

const TEST_TIMEOUT_MS = 120000;

const getToolResult = (result: any) => result.rawResult?._meta?.result ?? result.rawResult;

describe('p1_system_get_learning_proposals (e2e)', () => {
  const harness = new TestHarness();
  let serverAvailable = false;
  let testAgentId: string | null = null;

  beforeAll(async () => {
    serverAvailable = await harness.ensureServerAvailable();
    if (!serverAvailable) return;

    const agent = await harness.createTestAgent({
      name: 'Learning Proposals Test Agent',
      toolIds: ['p1_chat', 'p1_system_get_learning_proposals'],
      hidden: true,
    });
    testAgentId = agent.id;
  }, TEST_TIMEOUT_MS);

  it(
    'returns proposals after a chat + learning process',
    async () => {
      if (!serverAvailable || !testAgentId) return;

      const createResult = await harness.executeTool(
        'p1_chat',
        {
          action: 'create',
          title: 'Learning proposals test chat',
          initialMessage: 'Test message for learning service.',
        },
        testAgentId
      );
      expect(createResult.success).toBe(true);

      const processResponse = await fetch(`${harness.baseUrl}/system/agent-learning/process`, {
        method: 'POST',
      });
      expect(processResponse.ok).toBe(true);

      const proposalsResult = await harness.executeTool(
        'p1_system_get_learning_proposals',
        {},
        testAgentId
      );

      expect(proposalsResult.success).toBe(true);
      const data = getToolResult(proposalsResult);
      expect(data?.success).toBe(true);
      expect(Array.isArray(data?.proposals?.agents)).toBe(true);
      expect(Array.isArray(data?.proposals?.tools)).toBe(true);
    },
    TEST_TIMEOUT_MS
  );
});
