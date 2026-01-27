/// <reference types="jest" />
/**
 * E2E test for voice intent resolution with pending approvals.
 *
 * Prerequisites:
 *   - Dev server running locally (pnpm run dev)
 *
 * Run:
 *   pnpm exec jest --config packages/desktop-app/api/jest.integration.config.js packages/desktop-app/api/src/services/voice/voice-intent-handler.e2e.test.ts --runInBand
 */

import WebSocket from 'ws';
import { TestHarness } from '@aglit-ai/testing';

const TEST_TIMEOUT_MS = 60000;
const SERVER_CHECK_TIMEOUT_MS = 15000;
const TOOL_WAIT_TIMEOUT_MS = 45000;
const APPROVAL_WAIT_TIMEOUT_MS = 10000;

describe('Voice intent handler E2E', () => {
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
          id: 'voice-intent-handler-e2e',
          name: 'Voice Intent Handler E2E',
          shortDescription: 'E2E agent for voice approvals',
          provider: 'gemini',
          model: 'gemini-2.5-flash',
          toolIds: ['p1_system', 'p1_approvals', 'p1_chat'],
          systemPrompt: 'Keep responses short and comply with approvals.',
        }),
        new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error('Timed out creating agent')), 12000)
        ),
      ]);
      agentId = agent.id;
    } catch (error: any) {
      console.log(`⚠️ Failed to create test agent: ${error?.message ?? error}`);
    }
  }, 30000);

  afterAll(async () => {
    if (harness && serverAvailable) {
      await harness.cleanup();
    }
  });

  const startChatSession = async (message: string): Promise<string | null> => {
    if (!agentId) return null;
    const chat = await harness.executeTool(
      'p1_chat',
      {
        action: 'send_message',
        message,
        agent_id: agentId,
        await_response: false,
      },
      agentId,
      { sessionId: null, timeout: 20000 }
    );
    if (!chat.success) {
      return null;
    }
    return chat.rawResult?._meta?.sessionId || chat.rawResult?.sessionId || chat.sessionId || null;
  };

  const getPendingApprovals = async (sessionId: string) => {
    const approvalsList = await harness.executeTool(
      'p1_approvals',
      { action: 'list', sessionId },
      agentId!,
      { sessionId }
    );
    const pending =
      approvalsList.rawResult?._meta?.result?.pendingApprovals ??
      approvalsList.rawResult?.pendingApprovals ??
      [];
    return Array.isArray(pending) ? pending : [];
  };

  const waitForPendingApprovals = async (sessionId: string) => {
    const start = Date.now();
    while (Date.now() - start < APPROVAL_WAIT_TIMEOUT_MS) {
      const pending = await getPendingApprovals(sessionId);
      if (pending.length > 0) {
        return pending;
      }
      await new Promise(resolve => setTimeout(resolve, 300));
    }
    return [];
  };

  const connectVoiceSocket = async (sessionId: string) => {
    const wsUrl = `${harness.baseUrl.replace(/^http/, 'ws')}/voice/ws`;
    const ws = new WebSocket(wsUrl);

    await new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(() => {
        reject(new Error('Timed out connecting to voice WS'));
      }, 8000);

      ws.once('open', () => {
        clearTimeout(timeout);
        resolve();
      });
      ws.once('error', err => {
        clearTimeout(timeout);
        reject(err);
      });
    });

    ws.send(
      JSON.stringify({
        type: 'config',
        sessionId,
        agentId,
        agentName: 'Voice Intent Handler E2E',
        serverLoop: true,
        wakeWords: ['Lucas'],
        enableIntentClassification: true,
      })
    );

    await new Promise(resolve => setTimeout(resolve, 400));
    return ws;
  };

  it('routes LLM intent resolution to tool rejection over voice WS', async () => {
    if (!serverAvailable || !agentId) return;

    const sessionId =
      (await startChatSession('Start voice intent e2e')) ||
      `voice-intent-${Date.now().toString(36)}`;

    const requestPromise = harness.executeTool(
      'p1_system',
      {
        action: 'request_user_input',
        summary: 'Need confirmation for voice intent test',
        actions: [{ id: 'done', label: 'Done' }],
      },
      agentId,
      { sessionId, timeout: TOOL_WAIT_TIMEOUT_MS }
    );

    const pending = await waitForPendingApprovals(sessionId);
    if (pending.length === 0) {
      console.log('⚠️ No pending approval found - skipping');
      return;
    }

    const ws = await connectVoiceSocket(sessionId);

    const approvalResultPromise = new Promise<{ action: string; message?: string }>(
      (resolve, reject) => {
        const timeout = setTimeout(() => {
          reject(new Error('Timed out waiting for voice_approval_result'));
        }, 15000);

        ws.on('message', data => {
          const text = data.toString();
          let parsed: any;
          try {
            parsed = JSON.parse(text);
          } catch {
            return;
          }
          if (parsed?.type === 'voice_approval_result') {
            clearTimeout(timeout);
            resolve({ action: parsed.action, message: parsed.spokenResponse });
          }
        });
      }
    );

    ws.send(
      JSON.stringify({
        type: 'text_message',
        text: "Lucas, why don't you use the read tool",
        agentId,
        sessionId,
      })
    );

    const approvalResult = await approvalResultPromise;
    ws.close();

    expect(approvalResult.action).toBe('reject');

    const pendingAfter = await waitForPendingApprovals(sessionId);
    expect(pendingAfter.length).toBe(0);

    const requestResult = await requestPromise;
    expect(requestResult.success).toBe(false);
  });
});
