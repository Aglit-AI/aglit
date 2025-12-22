/**
 * E2E tests for Terminal Close Tool (p1_terminal_session)
 *
 * Tests closing terminal sessions and close_all_for_session functionality.
 *
 * Prerequisites:
 *   - Dev server running locally (pnpm run dev)
 *
 * Run with:
 *   pnpm exec jest --config tests/integration/jest.config.js packages/desktop-app/api/src/services/tool/first-party-providers/terminal/tools/close-terminal.e2e.test.ts --runInBand
 */

import { TestHarness } from '../../../../../../../../../tests/integration/helpers/tool-test-harness';

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

const TEST_TOOL_IDS = ['p1_terminal_session'] as const;

const TEST_AGENT_ID = 'test-terminal-close';
const TEST_TIMEOUT_MS = 60000;

function generateSessionId(): string {
  return `close-term-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

describe('Terminal Close Tool (p1_terminal_session) E2E', () => {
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
        name: 'Test Terminal Close',
        shortDescription: 'Test agent for terminal close tool',
        provider: 'claude',
        toolIds: [...TEST_TOOL_IDS],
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

  it('should open and close a single terminal session', async () => {
    if (!serverAvailable || !agentId) return;

    const sessionId = generateSessionId();

    // Open terminal
    console.log('   Opening terminal...');
    const openResult = await harness.executeTool(
      'p1_terminal_session',
      { action: 'open' },
      agentId,
      { sessionId }
    );

    expect(openResult.success).toBe(true);
    const windowId = openResult.rawResult?._meta?.windowId;
    expect(windowId).toBeTruthy();
    console.log(`   Terminal opened: ${windowId}`);

    await sleep(1000);

    // Close terminal
    console.log('   Closing terminal...');
    const closeResult = await harness.executeTool(
      'p1_terminal_session',
      { action: 'close', windowId, reason: 'Test close' },
      agentId,
      { sessionId }
    );

    expect(closeResult.success).toBe(true);
    expect(closeResult.rawResult?._meta?.sessionClosed).toBe(true);
    console.log('   ✅ Terminal closed');
  }, TEST_TIMEOUT_MS);

  it('should close all terminals for a session using close_all_for_session', async () => {
    if (!serverAvailable || !agentId) return;

    const sessionId = generateSessionId();
    const terminalIds: string[] = [];

    // Open multiple terminals
    console.log('   Opening 3 terminals...');
    for (let i = 0; i < 3; i++) {
      const openResult = await harness.executeTool(
        'p1_terminal_session',
        { action: 'open' },
        agentId,
        { sessionId }
      );

      expect(openResult.success).toBe(true);
      const windowId = openResult.rawResult?._meta?.windowId;
      if (windowId) {
        terminalIds.push(windowId);
        console.log(`   Terminal ${i + 1}: ${windowId}`);
      }
      await sleep(500);
    }

    expect(terminalIds.length).toBe(3);

    // Close all for session
    console.log('   Closing all terminals for session...');
    const closeResult = await harness.executeTool(
      'p1_terminal_session',
      {
        action: 'close',
        close_all_for_session: true,
        session_id: sessionId,
        reason: 'Test close all',
      },
      agentId,
      { sessionId }
    );

    expect(closeResult.success).toBe(true);
    expect(closeResult.response).toContain('Closed all terminals for session');
    console.log('   ✅ All terminals closed');
  }, TEST_TIMEOUT_MS);

  it('should clean up terminal session resources via API', async () => {
    if (!serverAvailable || !agentId) return;

    const sessionId = generateSessionId();

    // Open terminals
    for (let i = 0; i < 2; i++) {
      await harness.executeTool(
        'p1_terminal_session',
        { action: 'open' },
        agentId,
        { sessionId }
      );
      await sleep(500);
    }

    // Close session resources via API
    console.log('   Closing session resources via API...');
    const closeData = await harness.deleteTerminalSessionResources(sessionId);
    console.log(`   ✅ Closed ${closeData.closedCount ?? 0} terminal resources`);
  }, TEST_TIMEOUT_MS);
});
