/**
 * E2E tests for Terminal Session Tool (p1_terminal_session type/list)
 *
 * Prerequisites:
 *   - Dev server running locally (pnpm run dev)
 *
 * Run with:
 *   pnpm exec jest --config packages/desktop-app/api/jest.integration.config.js packages/desktop-app/api/src/services/tool/first-party-providers/terminal/tools/terminal-session.e2e.test.ts --runInBand
 */

import { TestHarness } from '@aglit-ai/testing';

const TEST_TIMEOUT_MS = 60000;
const TEST_AGENT_ID = 'test-terminal-session';

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

describe('Terminal Session Tool (p1_terminal_session) E2E', () => {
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
        name: 'Terminal Session Test Agent',
        shortDescription: 'Test agent for terminal session tool',
        provider: 'claude',
        toolIds: ['p1_terminal'],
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
    'types a command and reads output via list',
    async () => {
      if (!serverAvailable || !agentId) return;

      const sessionId = `terminal-session-${Date.now().toString(36)}`;
      const marker = `AGLIT_TERMINAL_${Date.now().toString(36)}`;

      const openResult = await harness.executeTool('p1_terminal', { action: 'open' }, agentId, {
        sessionId,
      });
      expect(openResult.success).toBe(true);

      const windowId = openResult.rawResult?._meta?.windowId;
      expect(windowId).toBeTruthy();

      const typeResult = await harness.executeTool(
        'p1_terminal',
        {
          action: 'type',
          windowId,
          text: `echo "${marker}"`,
          submit_command: true,
        },
        agentId,
        { sessionId }
      );
      expect(typeResult.success).toBe(true);

      // Wait for terminal to process command and capture output
      await sleep(2000);

      const listResult = await harness.executeTool(
        'p1_terminal',
        { action: 'list', windowId },
        agentId,
        { sessionId }
      );
      expect(listResult.success).toBe(true);
      expect(listResult.response).toContain(marker);

      await harness.executeTool('p1_terminal', { action: 'close', windowId }, agentId, {
        sessionId,
      });
    },
    TEST_TIMEOUT_MS
  );
});
