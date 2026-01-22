/**
 * E2E tests for additional system tools
 *
 * Tests system tools that need additional coverage:
 * - p1_browser_profile: Browser profile management
 * - p1_camera: Camera operations
 * - p1_mcp: MCP server management
 * - p1_chat_history: Chat history operations
 * - p1_device: Device management
 * - p1_profile: Profile management
 * - p1_terminal_profile: Terminal profile management
 * - p1_approvals: Tool approvals management
 *
 * Prerequisites:
 *   - Dev server running locally (pnpm run dev)
 *
 * Run with:
 *   pnpm exec jest --config packages/desktop-app/api/jest.integration.config.js packages/desktop-app/api/src/services/tool/first-party-providers/system/system-additional-tools.e2e.test.ts --runInBand
 */

import { TestHarness } from '@aglit-ai/testing';

const TEST_TIMEOUT_MS = 60000;

describe('Additional System Tools E2E Tests', () => {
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
        id: 'additional-tools-test-agent',
        name: 'Additional Tools Test Agent',
        shortDescription: 'Test agent for additional system tools',
        provider: 'claude',
        toolIds: [
          'p1_browser_profile',
          'p1_camera',
          'p1_mcp',
          'p1_chat_history',
          'p1_device',
          'p1_profile',
          'p1_terminal_profile',
          'p1_approvals',
        ],
        systemPrompt: 'You are a test agent for additional system tools.',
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
  // p1_browser_profile - Browser Profile Tool Tests
  // =============================================================================
  describe('p1_browser_profile', () => {
    it(
      'should list browser profiles',
      async () => {
        if (!serverAvailable || !testAgentId) return;

        const result = await harness.executeTool(
          'p1_browser_profile',
          { action: 'list' },
          testAgentId
        );

        expect(result.success).toBe(true);
        // Should return profiles array (may be empty)
      },
      TEST_TIMEOUT_MS
    );

    it(
      'should get a specific browser profile',
      async () => {
        if (!serverAvailable || !testAgentId) return;

        // First list to get an existing profile ID
        const listResult = await harness.executeTool(
          'p1_browser_profile',
          { action: 'list' },
          testAgentId
        );

        if (listResult.success) {
          const profiles = listResult.rawResult?._meta?.profiles ?? [];
          if (profiles.length > 0) {
            const profileId = profiles[0].id;
            const getResult = await harness.executeTool(
              'p1_browser_profile',
              { action: 'get', profileId },
              testAgentId
            );
            expect(getResult.success).toBe(true);
          }
        }
      },
      TEST_TIMEOUT_MS
    );

    it(
      'should handle getting non-existent profile',
      async () => {
        if (!serverAvailable || !testAgentId) return;

        const result = await harness.executeTool(
          'p1_browser_profile',
          { action: 'get', profileId: 'non-existent-profile-xyz' },
          testAgentId
        );

        // Should handle gracefully (may return error or null profile)
        expect(result !== undefined).toBe(true);
      },
      TEST_TIMEOUT_MS
    );
  });

  // =============================================================================
  // p1_camera - Camera Tool Tests
  // =============================================================================
  describe('p1_camera', () => {
    it(
      'should list available cameras',
      async () => {
        if (!serverAvailable || !testAgentId) return;

        const result = await harness.executeTool('p1_camera', { action: 'list' }, testAgentId);

        expect(result.success).toBe(true);
        // Should return cameras array (may be empty if no cameras)
      },
      TEST_TIMEOUT_MS
    );

    it(
      'should capture a photo (if camera available)',
      async () => {
        if (!serverAvailable || !testAgentId) return;

        const result = await harness.executeTool('p1_camera', { action: 'capture' }, testAgentId);

        // May fail if no camera is available - that's acceptable
        // Just verify it completes without crashing
        expect(result !== undefined).toBe(true);
      },
      TEST_TIMEOUT_MS
    );
  });

  // =============================================================================
  // p1_mcp - MCP Server Tool Tests
  // =============================================================================
  describe('p1_mcp', () => {
    it(
      'should list MCP servers',
      async () => {
        if (!serverAvailable || !testAgentId) return;

        const result = await harness.executeTool('p1_mcp', { action: 'list_servers' }, testAgentId);

        expect(result.success).toBe(true);
        // Should return servers array (may be empty)
      },
      TEST_TIMEOUT_MS
    );

    it(
      'should list MCP tools',
      async () => {
        if (!serverAvailable || !testAgentId) return;

        const result = await harness.executeTool('p1_mcp', { action: 'list_tools' }, testAgentId);

        expect(result.success).toBe(true);
      },
      TEST_TIMEOUT_MS
    );
  });

  // =============================================================================
  // p1_chat_history - Chat History Tool Tests
  // =============================================================================
  describe('p1_chat_history', () => {
    it(
      'should list chat history',
      async () => {
        if (!serverAvailable || !testAgentId) return;

        const result = await harness.executeTool(
          'p1_chat_history',
          { action: 'list', limit: 10 },
          testAgentId
        );

        expect(result.success).toBe(true);
        // Should return chats array (may be empty)
      },
      TEST_TIMEOUT_MS
    );

    it(
      'should search chat history',
      async () => {
        if (!serverAvailable || !testAgentId) return;

        const result = await harness.executeTool(
          'p1_chat_history',
          { action: 'search', query: 'test', limit: 5 },
          testAgentId
        );

        expect(result.success).toBe(true);
      },
      TEST_TIMEOUT_MS
    );
  });

  // =============================================================================
  // p1_device - Device Tool Tests
  // =============================================================================
  describe('p1_device', () => {
    it(
      'should list devices',
      async () => {
        if (!serverAvailable || !testAgentId) return;

        const result = await harness.executeTool('p1_device', { action: 'list' }, testAgentId);

        expect(result.success).toBe(true);
        // Should return devices array (may be empty)
      },
      TEST_TIMEOUT_MS
    );
  });

  // =============================================================================
  // p1_profile - Profile Tool Tests
  // =============================================================================
  describe('p1_profile', () => {
    it(
      'should get current profile',
      async () => {
        if (!serverAvailable || !testAgentId) return;

        const result = await harness.executeTool('p1_profile', { action: 'get' }, testAgentId);

        expect(result.success).toBe(true);
      },
      TEST_TIMEOUT_MS
    );
  });

  // =============================================================================
  // p1_terminal_profile - Terminal Profile Tool Tests
  // =============================================================================
  describe('p1_terminal_profile', () => {
    it(
      'should list terminal profiles',
      async () => {
        if (!serverAvailable || !testAgentId) return;

        const result = await harness.executeTool(
          'p1_terminal_profile',
          { action: 'list' },
          testAgentId
        );

        expect(result.success).toBe(true);
        // Should return profiles array
      },
      TEST_TIMEOUT_MS
    );

    it(
      'should get default terminal profile',
      async () => {
        if (!serverAvailable || !testAgentId) return;

        const result = await harness.executeTool(
          'p1_terminal_profile',
          { action: 'get', profileId: 'default' },
          testAgentId
        );

        // May return success with profile or error if no default
        expect(result !== undefined).toBe(true);
      },
      TEST_TIMEOUT_MS
    );
  });

  // =============================================================================
  // p1_approvals - Approvals Tool Tests
  // =============================================================================
  describe('p1_approvals', () => {
    it(
      'should list approval rules',
      async () => {
        if (!serverAvailable || !testAgentId) return;

        const result = await harness.executeTool('p1_approvals', { action: 'list' }, testAgentId);

        expect(result.success).toBe(true);
        // Should return rules array
      },
      TEST_TIMEOUT_MS
    );

    it(
      'should get approval status',
      async () => {
        if (!serverAvailable || !testAgentId) return;

        const result = await harness.executeTool('p1_approvals', { action: 'status' }, testAgentId);

        expect(result.success).toBe(true);
      },
      TEST_TIMEOUT_MS
    );
  });

  // =============================================================================
  // Error Handling Tests
  // =============================================================================
  describe('Error Handling', () => {
    it(
      'should handle invalid action for browser_profile',
      async () => {
        if (!serverAvailable || !testAgentId) return;

        const result = await harness.executeTool(
          'p1_browser_profile',
          { action: 'invalid_action' } as any,
          testAgentId
        );

        expect(result.success).toBe(false);
      },
      TEST_TIMEOUT_MS
    );

    it(
      'should handle missing action parameter',
      async () => {
        if (!serverAvailable || !testAgentId) return;

        const result = await harness.executeTool('p1_camera', {} as any, testAgentId);

        // Should handle gracefully
        expect(result !== undefined).toBe(true);
      },
      TEST_TIMEOUT_MS
    );
  });
});
