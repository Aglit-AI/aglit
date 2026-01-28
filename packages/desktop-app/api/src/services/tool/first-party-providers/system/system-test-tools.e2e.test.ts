/**
 * E2E tests for p1_system_test_agent and p1_system_test_tool using the shared tool test harness.
 *
 * These tests require the desktop API server to be running locally (pnpm run dev).
 * If the server is unavailable, the tests will be skipped.
 */

import 'reflect-metadata';
import { TestHarness } from '@aglit-ai/testing';

const TEST_TIMEOUT_MS = 120000;
const IS_WINDOWS = process.platform === 'win32';

describe('System test tools (p1_system_test_agent, p1_system_test_tool)', () => {
  let harness: TestHarness;
  let serverAvailable = false;
  let executorAgentId: string;

  beforeAll(async () => {
    jest.setTimeout(TEST_TIMEOUT_MS);

    harness = new TestHarness();
    serverAvailable = await harness.ensureServerAvailable();

    if (!serverAvailable) {
      console.log(
        '⚠️ Server not available - skipping system test tool e2e tests (run pnpm run dev)'
      );
      return;
    }

    const executorAgent = await harness.createTestAgent({
      name: 'System Test Tool Executor',
      toolIds: ['p1_agent', 'p1_tool', 'p1_chat'],
      systemPrompt: 'Executor agent for system test tools.',
    });
    executorAgentId = executorAgent.id;
  }, 60000);

  afterAll(async () => {
    if (harness) {
      await harness.cleanup();
    }
  });

  it(
    'runs p1_system_test_agent via the hidden test agent and returns a session',
    async () => {
      if (!serverAvailable) {
        console.log('⏭️ Skipping - server not available');
        return;
      }

      const prompt = 'Hello from system test agent e2e';
      const result = await harness.executeCustomTool(
        'p1_agent',
        {
          action: 'test',
          agentConfig: {
            id: 'source-agent-for-system-test',
            name: 'Source Agent for System Test',
            systemPrompt: 'You are a test agent.',
            toolIds: [],
            provider: 'codex',
            providerSettings: { chatProvider: 'codex' },
            examplePhrases: [prompt],
          },
          prompts: [prompt],
          waitSeconds: 0,
        },
        executorAgentId,
        { timeout: TEST_TIMEOUT_MS }
      );

      if (!result.success && harness.looksLikeProviderMisconfiguration(result)) {
        console.log('⚠️ Provider misconfigured, skipping assertions');
        return;
      }

      expect(result.success).toBe(true);

      const metaResult = result.rawResult?._meta?.result;
      expect(metaResult).toBeTruthy();
      expect(metaResult.agentId).toBe('system-test-agent');
      expect(typeof metaResult.agentVersion === 'number' || metaResult.agentVersion === null).toBe(
        true
      );
      expect(metaResult.sessionId).toBeTruthy();
      expect(Array.isArray(metaResult.promptsTested)).toBe(true);
      expect(metaResult.promptsTested[0]).toBe(prompt);
      expect(metaResult.provider).toBeDefined();
    },
    TEST_TIMEOUT_MS
  );

  it(
    'executes p1_system_test_tool against a custom tool and captures stdout',
    async () => {
      if (!serverAvailable) {
        console.log('⏭️ Skipping - server not available');
        return;
      }
      if (IS_WINDOWS) {
        console.log('⏭️ Skipping - bash tool execution not supported on Windows');
        return;
      }

      // Create a minimal custom tool and write a simple main.sh that echoes a marker
      const createdTool = await harness.createCustomTool({
        tool: {
          name: 'System Test Tool Echo',
          description: 'Echo tool for p1_system_test_tool e2e',
          categories: ['System'],
          inputSchema: { type: 'object', properties: {} },
          outputSchema: { type: 'object', properties: {} },
        },
      });
      const toolId: string = createdTool?.id || createdTool?.tool?.id;
      expect(typeof toolId).toBe('string');

      await harness.writeToolFile({
        toolId,
        filePath: 'main.sh',
        content: '#!/bin/bash\necho \"ECHO_OK\"\n',
        makeExecutable: true,
      });

      const result = await harness.executeCustomTool(
        'p1_tool',
        {
          toolId,
          action: 'test',
          args: {},
          timeout: 10000,
        },
        executorAgentId,
        { timeout: TEST_TIMEOUT_MS }
      );

      expect(result.success).toBe(true);

      const metaResult = result.rawResult?._meta?.result;
      expect(metaResult).toBeTruthy();
      expect(metaResult.toolId).toBe(toolId);
      expect(metaResult.success).toBe(true);
      expect(metaResult.stdout || '').toContain('ECHO_OK');
    },
    TEST_TIMEOUT_MS
  );
});
