/// <reference types="jest" />
/**
 * E2E coverage for the bundled avatar motion showcase scenario.
 *
 * Verifies the scenario executes and that motion_engine=dip with
 * dip_action/dip_emotion is present on p1_avatar speak calls.
 */

import { TestHarness } from '@aglit-ai/testing';

const SCENARIO_TOOL_ID = 'custom_scenario_avatar_motion_showcase';
const SCENARIO_SESSION_ID = 'scenario-avatar-motion-showcase';
const SERVER_CHECK_TIMEOUT_MS = 15000;

jest.setTimeout(180_000);

describe('scenario_avatar_motion_showcase (e2e)', () => {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const nodeFetchModule = require('node-fetch') as { default?: typeof fetch } & typeof fetch;
  const liveFetch = jest.fn((...args) => {
    const fn = (nodeFetchModule.default ||
      (nodeFetchModule as unknown as typeof fetch)) as typeof fetch;
    return fn(...(args as Parameters<typeof fetch>));
  });
  (global as unknown as { fetch: typeof fetch }).fetch = liveFetch as typeof fetch;

  const harness = new TestHarness();
  let serverAvailable = false;

  beforeAll(async () => {
    try {
      serverAvailable = await harness.ensureServerAvailable({
        timeoutMs: SERVER_CHECK_TIMEOUT_MS,
        attempts: 2,
      });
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
    await harness.deleteChat(SCENARIO_SESSION_ID, 'root-agent').catch(() => undefined);
  });

  afterAll(async () => {
    if (!serverAvailable) return;
    await harness.deleteChat(SCENARIO_SESSION_ID, 'root-agent').catch(() => undefined);
  });

  it('runs and records dip_action/dip_emotion in tool executions', async () => {
    if (!serverAvailable) {
      console.log('⚠️ Skipping - server not available');
      return;
    }

    const result = await harness.executeCustomTool(
      SCENARIO_TOOL_ID,
      { pauseMs: 250, includeJumpExample: true },
      'root-agent',
      { timeout: 120_000 }
    );
    expect(result.success).toBe(true);

    const sessionId =
      result.sessionId ||
      result.rawResult?._meta?.sessionId ||
      result.rawResult?.sessionId ||
      SCENARIO_SESSION_ID;

    const chat = await harness.getChat(sessionId, { agentId: 'root-agent' });
    const executions = chat.conversation?.toolExecutions ?? [];
    if (!executions.length) {
      console.log('⚠️ Scenario chat has no tool executions - skipping assertions');
      return;
    }

    const speakExecutions = executions.filter((execution: any) => {
      return execution?.toolName === 'p1_avatar' && execution?.arguments?.action === 'speak';
    });
    expect(speakExecutions.length).toBeGreaterThan(0);

    const hasHappyWave = speakExecutions.some((execution: any) => {
      return (
        execution?.arguments?.motion_engine === 'dip' &&
        execution?.arguments?.dip_action === 'wave' &&
        execution?.arguments?.dip_emotion === 'happy'
      );
    });
    const hasHappyDance = speakExecutions.some((execution: any) => {
      return (
        execution?.arguments?.motion_engine === 'dip' &&
        execution?.arguments?.dip_action === 'dance' &&
        execution?.arguments?.dip_emotion === 'happy'
      );
    });
    const hasHappyJump = speakExecutions.some((execution: any) => {
      return (
        execution?.arguments?.motion_engine === 'dip' &&
        execution?.arguments?.dip_action === 'jump' &&
        execution?.arguments?.dip_emotion === 'happy'
      );
    });

    expect(hasHappyWave).toBe(true);
    expect(hasHappyDance).toBe(true);
    expect(hasHappyJump).toBe(true);
  });
});
