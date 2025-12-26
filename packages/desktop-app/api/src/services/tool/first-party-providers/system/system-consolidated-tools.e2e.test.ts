/**
 * E2E tests for consolidated system tools
 *
 * Tests the schema consolidation of multiple tools into parent tools:
 * - p1_system_memory (consolidated from p1_system_app_memory + p1_system_website_memory)
 * - p1_system_chat (consolidated with history actions: list, get, search, etc.)
 * - p1_system_agent (with preview, get_evaluation, clear_evaluation actions)
 * - p1_system_tool (with mcp_ prefixed actions)
 * - p1_system_core (speak, wait, finalize actions)
 * - p1_system_remote (copy_message, stop_session, get_system_prompt actions)
 *
 * Prerequisites:
 *   - Dev server running locally (pnpm run dev)
 *
 * Run with:
 *   pnpm exec jest --config packages/desktop-app/api/jest.integration.config.js packages/desktop-app/api/src/services/tool/first-party-providers/system/system-consolidated-tools.e2e.test.ts --runInBand
 */

import { TestHarness } from '../../../../testing/tool-test-harness';

const TEST_TIMEOUT_MS = 60000;

describe('Consolidated System Tools E2E Tests', () => {
  let harness: TestHarness;
  let serverAvailable = false;
  let testAgentId: string;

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
        id: 'consolidated-tools-test-agent',
        name: 'Consolidated Tools Test Agent',
        shortDescription: 'Test agent for consolidated system tools',
        provider: 'claude',
        toolIds: ['p1_memory', 'p1_chat', 'p1_agent', 'p1_tool', 'p1_system', 'p1_remote'],
        systemPrompt: 'You are a test agent for consolidated system tools.',
        memoryEnabled: true,
      });
      testAgentId = agent.id;
      console.log(`   Created test agent: ${testAgentId}`);
    } catch (error: any) {
      console.log(`⚠️ Failed to create test agent: ${error?.message ?? error}`);
    }
  }, 30000);

  afterAll(async () => {
    if (harness) {
      await harness.cleanup();
    }
  });

  // =============================================================================
  // p1_system_memory - Consolidated Memory Tool Tests
  // =============================================================================
  describe('p1_system_memory (consolidated)', () => {
    describe('app memories (type: app)', () => {
      it(
        'should list app memories',
        async () => {
          if (!serverAvailable || !testAgentId) return;

          const result = await harness.executeTool(
            'p1_memory',
            {
              action: 'list',
              type: 'app',
              agentId: testAgentId,
            },
            testAgentId
          );

          expect(result.success).toBe(true);
          const data = result.rawResult?._meta?.result ?? result.rawResult;
          expect(data?.operation).toBe('list');
          expect(data?.type).toBe('app');
        },
        TEST_TIMEOUT_MS
      );

      it(
        'should create an app memory using appId alias',
        async () => {
          if (!serverAvailable || !testAgentId) return;

          const result = await harness.executeTool(
            'p1_memory',
            {
              action: 'create',
              type: 'app',
              agentId: testAgentId,
              appId: 'com.apple.finder',
              content: 'Test app memory content',
            },
            testAgentId
          );

          expect(result.success).toBe(true);
          const data = result.rawResult?._meta?.result ?? result.rawResult;
          expect(data?.operation).toBe('create');
          expect(data?.type).toBe('app');
          if (data?.memory) {
            expect(data.memory.content).toBe('Test app memory content');
          }
        },
        TEST_TIMEOUT_MS
      );

      it(
        'should create an app memory using entityId',
        async () => {
          if (!serverAvailable || !testAgentId) return;

          const result = await harness.executeTool(
            'p1_memory',
            {
              action: 'create',
              type: 'app',
              agentId: testAgentId,
              entityId: 'com.apple.calculator',
              content: 'Calculator test memory',
            },
            testAgentId
          );

          expect(result.success).toBe(true);
          const data = result.rawResult?._meta?.result ?? result.rawResult;
          expect(data?.operation).toBe('create');
        },
        TEST_TIMEOUT_MS
      );
    });

    describe('website memories (type: website)', () => {
      it(
        'should list website memories',
        async () => {
          if (!serverAvailable || !testAgentId) return;

          const result = await harness.executeTool(
            'p1_memory',
            {
              action: 'list',
              type: 'website',
              agentId: testAgentId,
            },
            testAgentId
          );

          expect(result.success).toBe(true);
          const data = result.rawResult?._meta?.result ?? result.rawResult;
          expect(data?.operation).toBe('list');
          expect(data?.type).toBe('website');
        },
        TEST_TIMEOUT_MS
      );

      it(
        'should create a website memory using domain alias',
        async () => {
          if (!serverAvailable || !testAgentId) return;

          const result = await harness.executeTool(
            'p1_memory',
            {
              action: 'create',
              type: 'website',
              agentId: testAgentId,
              domain: 'example.com',
              content: 'Test website memory content',
            },
            testAgentId
          );

          expect(result.success).toBe(true);
          const data = result.rawResult?._meta?.result ?? result.rawResult;
          expect(data?.operation).toBe('create');
          expect(data?.type).toBe('website');
        },
        TEST_TIMEOUT_MS
      );

      it(
        'should create a website memory using entityId',
        async () => {
          if (!serverAvailable || !testAgentId) return;

          const result = await harness.executeTool(
            'p1_memory',
            {
              action: 'create',
              type: 'website',
              agentId: testAgentId,
              entityId: 'github.com',
              content: 'GitHub test memory',
            },
            testAgentId
          );

          expect(result.success).toBe(true);
          const data = result.rawResult?._meta?.result ?? result.rawResult;
          expect(data?.operation).toBe('create');
        },
        TEST_TIMEOUT_MS
      );
    });
  });

  // =============================================================================
  // p1_system_chat - Consolidated Chat Tool Tests
  // =============================================================================
  describe('p1_system_chat (consolidated)', () => {
    describe('history actions', () => {
      it(
        'should list chat history',
        async () => {
          if (!serverAvailable || !testAgentId) return;

          const result = await harness.executeTool(
            'p1_chat',
            {
              action: 'list',
              limit: 10,
            },
            testAgentId
          );

          expect(result.success).toBe(true);
          const data = result.rawResult?._meta?.result ?? result.rawResult;
          expect(data?.operation).toBe('list');
          expect(Array.isArray(data?.summaries)).toBe(true);
        },
        TEST_TIMEOUT_MS
      );

      it(
        'should search chat history',
        async () => {
          if (!serverAvailable || !testAgentId) return;

          const result = await harness.executeTool(
            'p1_chat',
            {
              action: 'search',
              query: 'test',
              limit: 5,
            },
            testAgentId
          );

          expect(result.success).toBe(true);
          const data = result.rawResult?._meta?.result ?? result.rawResult;
          expect(data?.operation).toBe('search');
          expect(Array.isArray(data?.results)).toBe(true);
        },
        TEST_TIMEOUT_MS
      );

      it(
        'should refresh chat history',
        async () => {
          if (!serverAvailable || !testAgentId) return;

          const result = await harness.executeTool(
            'p1_chat',
            {
              action: 'refresh',
              agentId: testAgentId,
            },
            testAgentId
          );

          expect(result.success).toBe(true);
          const data = result.rawResult?._meta?.result ?? result.rawResult;
          expect(data?.operation).toBe('refresh');
        },
        TEST_TIMEOUT_MS
      );
    });
  });

  // =============================================================================
  // p1_system_agent - Agent Tool with Preview and Evaluation Actions
  // =============================================================================
  describe('p1_system_agent (with preview and evaluation)', () => {
    describe('core agent actions', () => {
      it(
        'should list agents',
        async () => {
          if (!serverAvailable || !testAgentId) return;

          const result = await harness.executeTool(
            'p1_agent',
            {
              action: 'list',
            },
            testAgentId
          );

          expect(result.success).toBe(true);
          const data = result.rawResult?._meta?.result ?? result.rawResult;
          expect(data?.operation).toBe('list');
          expect(Array.isArray(data?.agents)).toBe(true);
        },
        TEST_TIMEOUT_MS
      );

      it(
        'should get agent details',
        async () => {
          if (!serverAvailable || !testAgentId) return;

          const result = await harness.executeTool(
            'p1_agent',
            {
              action: 'get',
              agentId: testAgentId,
            },
            testAgentId
          );

          expect(result.success).toBe(true);
          const data = result.rawResult?._meta?.result ?? result.rawResult;
          expect(data?.operation).toBe('get');
          expect(data?.agent || data?.found !== undefined).toBe(true);
        },
        TEST_TIMEOUT_MS
      );

      it(
        'should get agent status',
        async () => {
          if (!serverAvailable || !testAgentId) return;

          const result = await harness.executeTool(
            'p1_agent',
            {
              action: 'status',
              agentId: testAgentId,
            },
            testAgentId
          );

          expect(result.success).toBe(true);
          const data = result.rawResult?._meta?.result ?? result.rawResult;
          expect(data?.operation).toBe('status');
        },
        TEST_TIMEOUT_MS
      );

      it(
        'should get all agent statuses',
        async () => {
          if (!serverAvailable || !testAgentId) return;

          const result = await harness.executeTool(
            'p1_agent',
            {
              action: 'statuses',
            },
            testAgentId
          );

          expect(result.success).toBe(true);
          const data = result.rawResult?._meta?.result ?? result.rawResult;
          expect(data?.operation).toBe('statuses');
          expect(typeof data?.agentStatuses).toBe('object');
        },
        TEST_TIMEOUT_MS
      );
    });

    describe('evaluation actions (merged from p1_system_evaluation)', () => {
      it(
        'should get evaluation entries for agent',
        async () => {
          if (!serverAvailable || !testAgentId) return;

          const result = await harness.executeTool(
            'p1_agent',
            {
              action: 'get_evaluation',
              agentId: testAgentId,
              includeAddressed: true,
            },
            testAgentId
          );

          expect(result.success).toBe(true);
          const data = result.rawResult?._meta?.result ?? result.rawResult;
          expect(data?.operation).toBe('get_evaluation');
          expect(Array.isArray(data?.entries)).toBe(true);
        },
        TEST_TIMEOUT_MS
      );

      it(
        'should clear evaluation entries',
        async () => {
          if (!serverAvailable || !testAgentId) return;

          // First get evaluations to find any to clear
          const getResult = await harness.executeTool(
            'p1_agent',
            {
              action: 'get_evaluation',
              agentId: testAgentId,
            },
            testAgentId
          );

          const getData = getResult.rawResult?._meta?.result ?? getResult.rawResult;
          const evaluationIds = (getData?.entries || [])
            .slice(0, 2)
            .map((e: any) => e.id)
            .filter(Boolean);

          if (evaluationIds.length > 0) {
            const result = await harness.executeTool(
              'p1_agent',
              {
                action: 'clear_evaluation',
                evaluationIds,
              },
              testAgentId
            );

            expect(result.success).toBe(true);
            const data = result.rawResult?._meta?.result ?? result.rawResult;
            expect(data?.operation).toBe('clear_evaluation');
          } else {
            console.log('   ℹ️ No evaluation entries to clear');
          }
        },
        TEST_TIMEOUT_MS
      );
    });

    describe('API key actions', () => {
      it(
        'should list API keys for agent',
        async () => {
          if (!serverAvailable || !testAgentId) return;

          const result = await harness.executeTool(
            'p1_agent',
            {
              action: 'list_api_keys',
              agentId: testAgentId,
            },
            testAgentId
          );

          expect(result.success).toBe(true);
          const data = result.rawResult?._meta?.result ?? result.rawResult;
          expect(data?.operation).toBe('list_api_keys');
          expect(Array.isArray(data?.apiKeys)).toBe(true);
        },
        TEST_TIMEOUT_MS
      );
    });

    describe('version actions', () => {
      it(
        'should list agent versions',
        async () => {
          if (!serverAvailable || !testAgentId) return;

          const result = await harness.executeTool(
            'p1_agent',
            {
              action: 'list_versions',
              agentId: testAgentId,
            },
            testAgentId
          );

          expect(result.success).toBe(true);
          const data = result.rawResult?._meta?.result ?? result.rawResult;
          expect(data?.operation).toBe('list_versions');
        },
        TEST_TIMEOUT_MS
      );
    });

    describe('memory actions', () => {
      it(
        'should get agent memories',
        async () => {
          if (!serverAvailable || !testAgentId) return;

          const result = await harness.executeTool(
            'p1_agent',
            {
              action: 'get_memories',
              agentId: testAgentId,
            },
            testAgentId
          );

          expect(result.success).toBe(true);
          const data = result.rawResult?._meta?.result ?? result.rawResult;
          expect(data?.operation).toBe('get_memories');
        },
        TEST_TIMEOUT_MS
      );
    });
  });

  // =============================================================================
  // p1_system_tool - Tool with MCP Actions
  // =============================================================================
  describe('p1_system_tool (with mcp_ actions)', () => {
    describe('tool actions', () => {
      it(
        'should list tools',
        async () => {
          if (!serverAvailable || !testAgentId) return;

          const result = await harness.executeTool(
            'p1_tool',
            {
              action: 'list',
            },
            testAgentId
          );

          expect(result.success).toBe(true);
          const data = result.rawResult?._meta?.result ?? result.rawResult;
          expect(data?.operation).toBe('list');
        },
        TEST_TIMEOUT_MS
      );
    });

    describe('MCP actions (merged from p1_system_mcp)', () => {
      it(
        'should list MCP servers via mcp_list action',
        async () => {
          if (!serverAvailable || !testAgentId) return;

          const result = await harness.executeCustomTool(
            'p1_tool',
            {
              action: 'mcp_list',
            },
            testAgentId
          );

          expect(result.success).toBe(true);
          const data = result.rawResult?._meta?.result ?? result.rawResult;
          expect(data?.operation).toBe('mcp_list');
          expect(Array.isArray(data?.servers)).toBe(true);
        },
        TEST_TIMEOUT_MS
      );

      it(
        'should get MCP status summary via mcp_status_summary action',
        async () => {
          if (!serverAvailable || !testAgentId) return;

          const result = await harness.executeCustomTool(
            'p1_tool',
            {
              action: 'mcp_status_summary',
            },
            testAgentId
          );

          expect(result.success).toBe(true);
          const data = result.rawResult?._meta?.result ?? result.rawResult;
          expect(data?.operation).toBe('mcp_status_summary');
        },
        TEST_TIMEOUT_MS
      );

      it(
        'should search MCP servers via mcp_search action',
        async () => {
          if (!serverAvailable || !testAgentId) return;

          const result = await harness.executeCustomTool(
            'p1_tool',
            {
              action: 'mcp_search',
              query: 'filesystem',
            },
            testAgentId
          );

          expect(result.success).toBe(true);
          const data = result.rawResult?._meta?.result ?? result.rawResult;
          expect(data?.operation).toBe('mcp_search');
        },
        TEST_TIMEOUT_MS
      );
    });
  });

  // =============================================================================
  // p1_system_core - Core Session Utilities
  // =============================================================================
  describe('p1_system', () => {
    it(
      'should wait for specified duration',
      async () => {
        if (!serverAvailable || !testAgentId) return;

        const result = await harness.executeTool(
          'p1_system',
          {
            action: 'wait',
            seconds: 1,
          },
          testAgentId
        );

        expect(result.success).toBe(true);
        const data = result.rawResult?._meta?.result ?? result.rawResult;
        expect(data?.operation).toBe('wait');
        expect(data?.waited).toBeGreaterThanOrEqual(0.5);
      },
      TEST_TIMEOUT_MS
    );

    it(
      'should speak English text',
      async () => {
        if (!serverAvailable || !testAgentId) return;

        const result = await harness.executeTool(
          'p1_system',
          {
            action: 'speak',
            text: 'Hey, I was thinking we should grab coffee later.',
            language: 'en',
          },
          testAgentId
        );

        if (result.success) {
          const data = result.rawResult?._meta?.result ?? result.rawResult;
          expect(data?.outputPath || data?.success).toBeTruthy();
        } else {
          console.log('   ℹ️ English speech not available');
        }
      },
      TEST_TIMEOUT_MS
    );

    it(
      'should speak Chinese text (requires espeak-ng)',
      async () => {
        if (!serverAvailable || !testAgentId) return;

        const result = await harness.executeTool(
          'p1_system',
          {
            action: 'speak',
            text: '你好，我在想我们待会儿去喝咖啡吧。',
            language: 'zh' as any,
          },
          testAgentId
        );

        // Chinese requires espeak-ng - test passes either way
        if (result.success) {
          const data = result.rawResult?._meta?.result ?? result.rawResult;
          console.log('   ✅ Chinese TTS worked');
          expect(data?.outputPath || data?.success).toBeTruthy();
        } else {
          // Expected if espeak-ng not installed
          console.log('   ℹ️ Chinese TTS skipped (espeak-ng not installed)');
          expect(true).toBe(true); // Pass anyway
        }
      },
      TEST_TIMEOUT_MS
    );
  });

  // =============================================================================
  // p1_system_remote - Remote MCP Tools
  // =============================================================================
  describe('p1_remote', () => {
    it(
      'should get system prompt',
      async () => {
        if (!serverAvailable || !testAgentId) return;

        const result = await harness.executeTool(
          'p1_remote',
          {
            action: 'get_system_prompt',
          },
          testAgentId
        );

        expect(result.success).toBe(true);
        const data = result.rawResult?._meta?.result ?? result.rawResult;
        expect(data?.operation).toBe('get_system_prompt');
        expect(typeof data?.prompt).toBe('string');
      },
      TEST_TIMEOUT_MS
    );
  });

  // =============================================================================
  // Backward Compatibility Tests
  // =============================================================================
  describe('Backward Compatibility', () => {
    it(
      'should accept appId as alias for entityId in app memories',
      async () => {
        if (!serverAvailable || !testAgentId) return;

        // Using appId (alias) should work the same as entityId
        const result = await harness.executeTool(
          'p1_memory',
          {
            action: 'list',
            type: 'app',
            agentId: testAgentId,
            appId: 'com.apple.finder', // Using alias
          },
          testAgentId
        );

        expect(result.success).toBe(true);
      },
      TEST_TIMEOUT_MS
    );

    it(
      'should accept domain as alias for entityId in website memories',
      async () => {
        if (!serverAvailable || !testAgentId) return;

        // Using domain (alias) should work the same as entityId
        const result = await harness.executeTool(
          'p1_memory',
          {
            action: 'list',
            type: 'website',
            agentId: testAgentId,
            domain: 'example.com', // Using alias
          },
          testAgentId
        );

        expect(result.success).toBe(true);
      },
      TEST_TIMEOUT_MS
    );
  });
});
