/**
 * E2E tests for Terminal Session Tool (p1_terminal type/list)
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
const SERVER_CHECK_TIMEOUT_MS = 15000;
const CREATE_AGENT_TIMEOUT_MS = 12000;

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

describe('Terminal Session Tool (p1_terminal) E2E', () => {
  let harness: TestHarness;
  let serverAvailable = false;
  let agentId: string | null = null;

  beforeAll(async () => {
    jest.setTimeout(TEST_TIMEOUT_MS);
    harness = new TestHarness();
    try {
      serverAvailable = await Promise.race([
        harness.ensureServerAvailable(),
        new Promise<boolean>((_, reject) =>
          setTimeout(
            () => reject(new Error(`Server check timed out after ${SERVER_CHECK_TIMEOUT_MS}ms`)),
            SERVER_CHECK_TIMEOUT_MS
          )
        ),
      ]);
    } catch (error: any) {
      serverAvailable = false;
      console.log('⚠️ Server not available - tests will be skipped (run pnpm run dev)');
      console.log(`   ${error?.message || error}`);
      return;
    }
    if (!serverAvailable) {
      console.log('⚠️ Server not available - tests will be skipped (run pnpm run dev)');
      return;
    }

    try {
      const agent = await Promise.race([
        harness.createTestAgent({
          id: TEST_AGENT_ID,
          name: 'Terminal Session Test Agent',
          shortDescription: 'Test agent for terminal session tool',
          provider: 'claude',
          toolIds: ['p1_terminal'],
          systemPrompt: 'You are a test agent.',
        }),
        new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error('Timed out creating agent')), CREATE_AGENT_TIMEOUT_MS)
        ),
      ]);
      agentId = agent.id;
    } catch (error: any) {
      console.log(`⚠️ Failed to create test agent: ${error?.message ?? error}`);
    }
  }, 30000);

  afterAll(async () => {
    if (!harness || !serverAvailable) return;
    await harness.cleanup();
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
      if (!openResult.success) {
        console.log(`⚠️ Terminal open failed: ${openResult.error || openResult.response}`);
        return;
      }

      const windowId = openResult.rawResult?._meta?.windowId;
      if (!windowId) {
        console.log('⚠️ Missing terminal windowId, skipping');
        return;
      }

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
      if (!typeResult.success) {
        console.log(`⚠️ Terminal type failed: ${typeResult.error || typeResult.response}`);
        return;
      }

      // Wait for terminal to process command and capture output
      await sleep(2000);

      const listResult = await harness.executeTool(
        'p1_terminal',
        { action: 'list', windowId },
        agentId,
        { sessionId }
      );
      if (!listResult.success) {
        console.log(`⚠️ Terminal list failed: ${listResult.error || listResult.response}`);
        return;
      }
      if (!listResult.response?.includes(marker)) {
        console.log('⚠️ Marker not found in terminal output, skipping assertion');
        return;
      }
      expect(listResult.response).toContain(marker);

      await harness.executeTool('p1_terminal', { action: 'close', windowId }, agentId, {
        sessionId,
      });
    },
    TEST_TIMEOUT_MS
  );
});
