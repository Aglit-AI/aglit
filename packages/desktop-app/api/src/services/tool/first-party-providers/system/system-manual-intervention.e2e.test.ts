/**
 * E2E tests for manual intervention flow (p1_system action: manual_intervention)
 *
 * Prerequisites:
 *   - Dev server running locally (pnpm run dev)
 *
 * Run with:
 * pnpm exec jest --config packages/desktop-app/api/jest.integration.config.js packages/desktop-app/api/src/services/tool/first-party-providers/system/system-manual-intervention.e2e.test.ts --runInBand
 */

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import { TestHarness } from '../../../../testing/tool-test-harness';

const TEST_TIMEOUT_MS = 30000;
const TEST_AGENT_ID = 'test-system-manual-intervention';
const VOICE_LOG_CANDIDATES = [
  path.join(os.homedir(), '.aglit-ai-dev', 'logs', 'voice-ws.log'),
  path.join(os.homedir(), '.aglit-ai', 'logs', 'voice-ws.log'),
];
const TOOL_WAIT_TIMEOUT_MS = 60000;

describe('System manual intervention (p1_system manual_intervention) E2E', () => {
  let harness: TestHarness;
  let serverAvailable = false;
  let agentId: string | null = null;
  let voiceLogPath: string | null = null;
  let originalVoiceLog: string | null = null;
  let voiceLogCreated = false;
  let voiceLogReady = false;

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
        name: 'System Manual Intervention Test Agent',
        shortDescription: 'Test agent for manual intervention tool',
        provider: 'gemini',
        model: 'gemini-2.5-flash',
        toolIds: ['p1_system', 'p1_approvals', 'p1_chat'],
        systemPrompt:
          'If the user message appears truncated or cut off, immediately call p1_system with action "view_speech" and windowSeconds ~60 to inspect recent transcripts. If view_speech still leaves ambiguity, call p1_system manual_intervention to ask for clarification. Keep responses concise.',
      });
      agentId = agent.id;
    } catch (error: any) {
      console.log(`⚠️ Failed to create test agent: ${error?.message ?? error}`);
    }

    try {
      for (const candidate of VOICE_LOG_CANDIDATES) {
        try {
          fs.mkdirSync(path.dirname(candidate), { recursive: true });
          voiceLogPath = candidate;
          if (fs.existsSync(candidate)) {
            originalVoiceLog = fs.readFileSync(candidate, 'utf-8');
          } else {
            voiceLogCreated = true;
          }
          voiceLogReady = true;
          break;
        } catch (logError) {
          console.warn(`⚠️ Unable to prepare voice log at ${candidate}:`, logError);
        }
      }
    } catch (error) {
      console.warn('⚠️ Failed to set up voice log fixture:', error);
    }
  }, 30000);

  afterAll(async () => {
    if (harness) {
      await harness.cleanup();
    }

    if (voiceLogPath) {
      try {
        if (originalVoiceLog !== null) {
          fs.writeFileSync(voiceLogPath, originalVoiceLog, 'utf-8');
        } else if (voiceLogCreated && fs.existsSync(voiceLogPath)) {
          fs.unlinkSync(voiceLogPath);
        }
      } catch (error) {
        console.warn('⚠️ Failed to restore voice log fixture:', error);
      }
    }
  });

  const startChatSession = async (message: string): Promise<string | null> => {
    if (!agentId) return null;
    const chat = await harness.executeTool(
      'p1_chat',
      {
        action: 'send_message',
        message,
        agentId,
      },
      agentId,
      { timeout: 20000 }
    );
    if (!chat.success) {
      return null;
    }
    return (
      chat.rawResult?._meta?.sessionId ||
      chat.rawResult?.sessionId ||
      chat.sessionId ||
      null
    );
  };

  const refreshVoiceLogFixture = () => {
    if (!voiceLogPath) return;

    const now = Date.now();
    const lines = [
      `[${new Date(now - 1500).toISOString()}] 🎤 [VoiceWS] Direct buffer result: {"text":"i want you to vue"}`,
      `[${new Date(now - 900).toISOString()}] 🎤 [VoiceWS] Direct buffer result: {"text":"The result is"}`,
      `[${new Date(now - 300).toISOString()}] 🎤 [VoiceWS] Direct buffer result: {"text":"Empty transcription after fallback"}`,
    ];

    try {
      fs.writeFileSync(voiceLogPath, lines.join('\n'), 'utf-8');
    } catch (error) {
      console.warn('⚠️ Failed to write voice log fixture:', error);
      voiceLogReady = false;
    }
  };

  it('surfaces recent speech snippets for partial phrases via view_speech', async () => {
    if (!serverAvailable || !agentId) return;
    if (!voiceLogReady) {
      console.log('⚠️ Voice log fixture unavailable - skipping view_speech E2E');
      return;
    }

    // Create a chat session to simulate the user speaking to the agent
    const sessionId = await startChatSession('The result is');
    expect(sessionId).toBeTruthy();

    refreshVoiceLogFixture();

    const result = await harness.executeTool(
      'p1_system',
      { action: 'view_speech', windowSeconds: 60 },
      agentId
    );

    expect(result.success).toBe(true);
    const entriesRaw =
      result.rawResult?._meta?.result?.entries ??
      result.rawResult?.entries ??
      (Array.isArray(result.rawResult) ? result.rawResult : []);
    const entries = Array.isArray(entriesRaw) ? entriesRaw : [];
    const hasVue = entries.some((e: any) => typeof e?.text === 'string' && e.text.includes('vue'));
    const hasResultIs = entries.some(
      (e: any) => typeof e?.text === 'string' && e.text.includes('The result is')
    );
    expect(hasVue).toBe(true);
    expect(hasResultIs).toBe(true);
  });

  it('waits for manual resolution even when agent mode could auto-approve', async () => {
    if (!serverAvailable || !agentId) return;

    const sessionId = await startChatSession('i want you to vue');
    expect(sessionId).toBeTruthy();
    if (!sessionId) return;
    // Kick off manual intervention (will wait for resolution)
    const manualPromise = harness.executeTool(
      'p1_system',
      {
        action: 'manual_intervention',
        summary: 'Need user to enter password',
        actions: [
          { id: 'done', label: 'Done' },
          { id: 'find_alt', label: 'Find alternative' },
        ],
      },
      agentId,
      { sessionId }
    );

    // Give the server a moment to register the pending action, then fetch the approval id
    await new Promise(resolve => setTimeout(resolve, 800));

    const approvalsList = await harness.executeTool(
      'p1_approvals',
      { action: 'list', sessionId },
      agentId,
      { sessionId }
    );

    const pendingId =
      approvalsList.rawResult?._meta?.result?.pendingApprovals?.[0]?.id ??
      approvalsList.rawResult?.pendingApprovals?.[0]?.id;
    expect(pendingId).toBeTruthy();

    if (!pendingId) {
      return;
    }

    // Approve with explicit manual action id
    await harness.approvePendingTool({
      agentId,
      toolExecutionId: pendingId,
      toolName: 'p1_system_manual_intervention',
      sessionId,
      manualActionId: 'done',
    });

    const manualResult = await manualPromise;
    expect(manualResult.success).toBe(true);
    const meta = manualResult.rawResult?._meta?.result ?? manualResult.rawResult;
    expect(meta?.manualActionId).toBe('done');
    expect(meta?.manualActionLabel).toBe('Done');
  });

  it('propagates cutoff hints when recent speech looked empty', async () => {
    if (!serverAvailable || !agentId) return;
    if (!voiceLogReady) {
      console.log('⚠️ Voice log fixture unavailable - skipping cutoff detection E2E');
      return;
    }

    const sessionId = await startChatSession('The result is still pending');
    expect(sessionId).toBeTruthy();
    if (!sessionId) return;

    refreshVoiceLogFixture();

    const manualPromise = harness.executeTool(
      'p1_system',
      {
        action: 'manual_intervention',
        summary: 'Need clarification on truncated request',
        details: 'User message may have been cut off',
      },
      agentId,
      { sessionId }
    );

    await new Promise(resolve => setTimeout(resolve, 800));

    const approvalsList = await harness.executeTool(
      'p1_approvals',
      { action: 'list', sessionId },
      agentId,
      { sessionId }
    );

    const pendingId =
      approvalsList.rawResult?._meta?.result?.pendingApprovals?.[0]?.id ??
      approvalsList.rawResult?.pendingApprovals?.[0]?.id;
    expect(pendingId).toBeTruthy();

    if (!pendingId) {
      return;
    }

    await harness.approvePendingTool({
      agentId,
      toolExecutionId: pendingId,
      toolName: 'p1_system_manual_intervention',
      sessionId,
      manualActionId: 'done',
    });

    const manualResult = await manualPromise;
    expect(manualResult.success).toBe(true);
    const meta = manualResult.rawResult?._meta?.result ?? manualResult.rawResult;
    expect(meta?.cutoffSuspected).toBe(true);
    expect(
      Array.isArray(meta?.cutoffSnippets) &&
        meta.cutoffSnippets.some((snippet: string) => snippet.includes('Empty transcription'))
    ).toBe(true);
  });

  it(
    'LLM invokes view_speech when user message seems truncated',
    async () => {
      if (!serverAvailable || !agentId) return;
      if (!voiceLogReady) {
        console.log('⚠️ Voice log fixture unavailable - skipping LLM tool-choice E2E');
        return;
      }

      refreshVoiceLogFixture();

      const chat = await harness.executeTool(
        'p1_chat',
        {
          action: 'send_message',
          message:
            'VOICE INPUT (truncated): "The result is". Recover the full intent by calling p1_system view_speech with windowSeconds:60, then continue.',
          agentId,
          await_response: true,
        } as any,
        agentId,
        { timeout: TOOL_WAIT_TIMEOUT_MS }
      );

      if (!chat.success || harness.looksLikeProviderMisconfiguration(chat)) {
        console.log('⚠️ Skipping LLM tool-choice test due to provider error/misconfig');
        return;
      }

      const sessionId =
        chat.rawResult?._meta?.sessionId || chat.rawResult?.sessionId || chat.sessionId || null;
      expect(sessionId).toBeTruthy();
      if (!sessionId) return;

      const waitForTool = async () => {
        const deadline = Date.now() + TOOL_WAIT_TIMEOUT_MS;
        while (Date.now() < deadline) {
          const convo = await harness.getChat(sessionId, { agentId });
          const toolExec =
            convo.conversation.toolExecutions.find(exec => {
              const name = (exec.toolName || '').toLowerCase();
              const action = (exec.arguments as any)?.action;
              return name === 'p1_system' && (action === 'view_speech' || action === 'manual_intervention');
            }) || null;
          if (toolExec) {
            return toolExec;
          }
          await new Promise(resolve => setTimeout(resolve, 1500));
        }
        return null;
      };

      const toolExec = await waitForTool();
      if (!toolExec) {
        try {
          const convo = await harness.getChat(sessionId, { agentId });
          const providerError = (convo.conversation.messages || []).some(msg =>
            typeof msg.content === 'string'
              ? msg.content.toLowerCase().includes('provider') ||
                msg.content.toLowerCase().includes('gemini exited')
              : false
          );
          if (providerError) {
            console.log('⚠️ Skipping LLM tool-choice assertion due to provider error in convo');
            return;
          }
        } catch {
          // Ignore fetch issues; will fall through to assertion
        }
      }
      expect(toolExec).not.toBeNull();
      if (toolExec) {
        expect((toolExec.arguments as any)?.action).toBe('view_speech');
      }
    },
    80000
  );
});
