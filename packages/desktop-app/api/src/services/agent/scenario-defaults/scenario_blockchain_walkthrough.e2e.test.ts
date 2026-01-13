/// <reference types="jest" />
/**
 * E2E coverage for the bundled blockchain scenario tool.
 *
 * This uses the TestHarness to execute the scenario tool end-to-end and then
 * inspects the resulting chat to confirm avatar speech was recorded in the
 * conversation (it should appear as chat bubbles).
 */

import { TestHarness } from '@aglit-ai/testing';

const SCENARIO_TOOL_ID = 'custom_scenario_blockchain_walkthrough';
const SCENARIO_SESSION_ID = 'scenario-blockchain-demo';
const MISSING_HASH_SHORT = '0x4444...66ff';

jest.setTimeout(180_000);

describe('scenario_blockchain_walkthrough (e2e)', () => {
  // Override the mocked fetch from jest.setup.ts so the harness can reach the dev server.
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const nodeFetchModule = require('node-fetch') as { default?: typeof fetch } & typeof fetch;
  const liveFetch = jest.fn((...args) => {
    const fn = (nodeFetchModule.default ||
      (nodeFetchModule as unknown as typeof fetch)) as typeof fetch;
    return fn(...(args as Parameters<typeof fetch>));
  });
  (global as unknown as { fetch: typeof fetch }).fetch = liveFetch as typeof fetch;
  const harness = new TestHarness();

  beforeAll(async () => {
    const available = await harness.ensureServerAvailable();
    if (!available) {
      throw new Error('Server not available. Start dev server with "pnpm run dev".');
    }
    await harness.deleteChat(SCENARIO_SESSION_ID, 'root-agent').catch(() => undefined);
  });

  afterAll(async () => {
    await harness.deleteChat(SCENARIO_SESSION_ID, 'root-agent').catch(() => undefined);
  });

  it('runs the scenario and logs avatar speech to chat', async () => {
    const result = await harness.executeCustomTool(SCENARIO_TOOL_ID, {}, 'root-agent', {
      timeout: 120_000,
    });

    expect(result.success).toBe(true);

    // Fetch chat for the scenario session and assert an assistant message exists.
    const chat = await harness.getChat(SCENARIO_SESSION_ID, { agentId: 'root-agent' });
    const assistantMessages =
      chat.conversation?.messages?.filter(
        m => m.role === 'assistant' && typeof m.content === 'string'
      ) || [];
    const userMessages =
      chat.conversation?.messages?.filter(
        m => m.role === 'user' && typeof m.content === 'string'
      ) || [];

    expect(assistantMessages.length).toBeGreaterThan(0);
    expect(
      userMessages.some(msg => msg.content.toLowerCase().includes('which transactions are missing'))
    ).toBe(true);
    expect(
      assistantMessages.some(
        msg =>
          msg.content.toLowerCase().includes('missing') ||
          msg.content.toLowerCase().includes('removed') ||
          msg.content.toLowerCase().includes('transaction') ||
          msg.content.includes(MISSING_HASH_SHORT)
      )
    ).toBe(true);
  });
});
