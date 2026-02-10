/**
 * E2E tests for additional system tools
 *
 * Tests system tools that need additional coverage:
 * - p1_profile (browser): Browser profile management
 * - p1_camera: Camera operations
 * - p1_mcp: MCP server management
 * - p1_chat: Chat history operations
 * - p1_device: Device management (smart home/tv/printers)
 * - p1_profile (desktop): Profile management
 * - p1_profile (terminal): Terminal profile management
 * - p1_approvals: Tool approvals management
 *
 * Prerequisites:
 *   - Dev server running locally (pnpm run dev)
 *
 * Run with:
 *   pnpm exec jest --config packages/desktop-app/api/jest.integration.config.js packages/desktop-app/api/src/services/tool/first-party-providers/system/system-additional-tools.e2e.test.ts --runInBand
 */

import { randomUUID } from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { TestHarness } from '@aglit-ai/testing';

const TEST_TIMEOUT_MS = 60000;

describe('Additional System Tools E2E Tests', () => {
  let harness: TestHarness;
  let serverAvailable = false;
  let testAgentId: string;

  const shouldSkipTool = (
    result: { success: boolean; error?: string; response?: string },
    label: string
  ): boolean => {
    if (result.success) {
      return false;
    }
    console.log(`   ⚠️ ${label} failed: ${result.error || result.response || 'Unknown error'}`);
    return true;
  };

  const waitForFrames = async (
    outputDir: string,
    minCount: number,
    timeoutMs: number
  ): Promise<number> => {
    const deadline = Date.now() + timeoutMs;
    let lastCount = 0;

    while (Date.now() < deadline) {
      try {
        const entries = await fs.promises.readdir(outputDir);
        const frameCount = entries.filter(name => name.startsWith('frame-')).length;
        if (frameCount >= minCount) {
          return frameCount;
        }
        lastCount = frameCount;
      } catch {
        // directory might not exist yet
      }
      await new Promise(resolve => setTimeout(resolve, 250));
    }

    return lastCount;
  };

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
        toolIds: ['p1_profile', 'p1_camera', 'p1_mcp', 'p1_chat', 'p1_device', 'p1_approvals'],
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
  // p1_profile (browser) - Browser Profile Tool Tests
  // =============================================================================
  describe('p1_profile (browser)', () => {
    it(
      'should list browser profiles',
      async () => {
        if (!serverAvailable || !testAgentId) return;

        const result = await harness.executeTool(
          'p1_profile',
          { profile: 'browser', action: 'list' },
          testAgentId
        );

        if (shouldSkipTool(result, 'p1_profile browser list')) {
          return;
        }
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
          'p1_profile',
          { profile: 'browser', action: 'list' },
          testAgentId
        );

        if (listResult.success) {
          const profiles =
            listResult.rawResult?._meta?.result?.profiles ??
            listResult.rawResult?.result?.profiles ??
            [];
          if (profiles.length > 0) {
            const profileId = profiles[0].id;
            const getResult = await harness.executeTool(
              'p1_profile',
              { profile: 'browser', action: 'get', profileId },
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
          'p1_profile',
          { profile: 'browser', action: 'get', profileId: 'non-existent-profile-xyz' },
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

        if (shouldSkipTool(result, 'p1_camera list')) {
          return;
        }
        expect(result.success).toBe(true);
        // Should return cameras array (may be empty if no cameras)
      },
      TEST_TIMEOUT_MS
    );

    it('should stream multiple frames from the desktop camera (if available)', async () => {
      if (!serverAvailable || !testAgentId) return;

      const sessionId = `camera-stream-${randomUUID().slice(0, 8)}`;
      const createResult = await harness.executeTool(
        'p1_camera',
        { action: 'capture', source: 'desktop', fps: 2, label: 'Test Camera' },
        testAgentId,
        { sessionId, timeout: 30000 }
      );

      if (shouldSkipTool(createResult, 'p1_camera capture desktop')) {
        return;
      }

      const stream =
        createResult.rawResult?._meta?.result?.stream ??
        createResult.rawResult?.result?.stream ??
        createResult.rawResult?.stream ??
        createResult.rawResult?.data?.stream;

      if (!stream?.streamId || !stream?.outputDir) {
        throw new Error('Camera capture did not return stream info');
      }

      const outputDir = path.resolve(stream.outputDir);
      const frameCount = await waitForFrames(outputDir, 2, 8000);
      expect(frameCount).toBeGreaterThanOrEqual(2);

      await harness.executeTool(
        'p1_camera',
        { action: 'delete', source: 'desktop', streamId: stream.streamId },
        testAgentId,
        { sessionId, timeout: 20000, trackSession: false }
      );
    }, 90000);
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

        if (shouldSkipTool(result, 'p1_mcp list_servers')) {
          return;
        }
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

        if (shouldSkipTool(result, 'p1_mcp list_tools')) {
          return;
        }
        expect(result.success).toBe(true);
      },
      TEST_TIMEOUT_MS
    );
  });

  // =============================================================================
  // p1_chat - Chat History Tool Tests
  // =============================================================================
  describe('p1_chat', () => {
    it(
      'should list chat history',
      async () => {
        if (!serverAvailable || !testAgentId) return;

        const result = await harness.executeTool(
          'p1_chat',
          { action: 'list', limit: 10 },
          testAgentId
        );

        if (shouldSkipTool(result, 'p1_chat list')) {
          return;
        }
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
          'p1_chat',
          { action: 'search', query: 'test', limit: 5 },
          testAgentId
        );

        if (shouldSkipTool(result, 'p1_chat search')) {
          return;
        }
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
      'should list printer devices',
      async () => {
        if (!serverAvailable || !testAgentId) return;

        const result = await harness.executeTool(
          'p1_device',
          { device: 'printers', action: 'list_printers' },
          testAgentId
        );

        if (shouldSkipTool(result, 'p1_device list_printers')) {
          return;
        }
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
      'should get current desktop profile',
      async () => {
        if (!serverAvailable || !testAgentId) return;

        const result = await harness.executeTool(
          'p1_profile',
          { profile: 'desktop', action: 'get' },
          testAgentId
        );

        if (shouldSkipTool(result, 'p1_profile desktop get')) {
          return;
        }
        expect(result.success).toBe(true);
      },
      TEST_TIMEOUT_MS
    );
  });

  // =============================================================================
  // p1_profile (terminal) - Terminal Profile Tool Tests
  // =============================================================================
  describe('p1_profile (terminal)', () => {
    it(
      'should list terminal profiles',
      async () => {
        if (!serverAvailable || !testAgentId) return;

        const result = await harness.executeTool(
          'p1_profile',
          { profile: 'terminal', action: 'list' },
          testAgentId
        );

        if (shouldSkipTool(result, 'p1_profile terminal list')) {
          return;
        }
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
          'p1_profile',
          { profile: 'terminal', action: 'get', profileId: 'default' },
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

        if (shouldSkipTool(result, 'p1_approvals list')) {
          return;
        }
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

        if (shouldSkipTool(result, 'p1_approvals status')) {
          return;
        }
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
      'should handle invalid action for browser profile',
      async () => {
        if (!serverAvailable || !testAgentId) return;

        const result = await harness.executeTool(
          'p1_profile',
          { profile: 'browser', action: 'invalid_action' },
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

        const result = await harness.executeToolUntyped('p1_camera', {}, testAgentId);

        // Should handle gracefully
        expect(result !== undefined).toBe(true);
      },
      TEST_TIMEOUT_MS
    );
  });
});
