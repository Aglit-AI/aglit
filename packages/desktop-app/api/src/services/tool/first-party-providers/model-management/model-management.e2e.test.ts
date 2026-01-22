/**
 * E2E tests for model management tools
 *
 * Tests the p1_model tool for managing custom model providers and models:
 * - list_providers, get_provider, register_provider, update_provider, delete_provider
 * - list_models, get_model, register_model, update_model, delete_model
 * - test action for testing model connectivity
 *
 * Prerequisites:
 *   - Dev server running locally (pnpm run dev)
 *
 * Run with:
 *   pnpm exec jest --config packages/desktop-app/api/jest.integration.config.js packages/desktop-app/api/src/services/tool/first-party-providers/model-management/model-management.e2e.test.ts --runInBand
 */

import { TestHarness } from '@aglit-ai/testing';

const TEST_TIMEOUT_MS = 60000;

describe('Model Management Tools E2E Tests', () => {
  let harness: TestHarness;
  let serverAvailable = false;
  let testAgentId: string;
  const testProviderId = `test-provider-${Date.now()}`;
  const testModelId = `test-model-${Date.now()}`;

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
        id: 'model-management-test-agent',
        name: 'Model Management Test Agent',
        shortDescription: 'Test agent for model management tools',
        provider: 'claude',
        toolIds: ['p1_model'],
        systemPrompt: 'You are a test agent for model management tools.',
      });
      testAgentId = agent.id;
      console.log(`   Created test agent: ${testAgentId}`);
    } catch (error: any) {
      console.log(`⚠️ Failed to create test agent: ${error?.message ?? error}`);
    }
  }, 30000);

  afterAll(async () => {
    // Clean up test provider if it was created
    if (serverAvailable && testAgentId) {
      try {
        await harness.executeCustomTool(
          'p1_model',
          { action: 'delete_provider', providerId: testProviderId },
          testAgentId
        );
      } catch {
        // Ignore cleanup errors
      }
    }

    if (harness) {
      await harness.cleanup();
    }
  });

  // =============================================================================
  // Provider Management Tests
  // =============================================================================
  describe('Provider Management', () => {
    it(
      'should list providers',
      async () => {
        if (!serverAvailable || !testAgentId) return;

        const result = await harness.executeCustomTool(
          'p1_model',
          { action: 'list_providers' },
          testAgentId
        );

        expect(result.success).toBe(true);
        const data = result.rawResult?._meta?.result ?? result.rawResult;
        expect(data?.success).toBe(true);
        // Should return providers array (may be empty)
        expect(data?.providers !== undefined || data?.action === 'list_providers').toBe(true);
      },
      TEST_TIMEOUT_MS
    );

    it(
      'should register a new provider',
      async () => {
        if (!serverAvailable || !testAgentId) return;

        const result = await harness.executeCustomTool(
          'p1_model',
          {
            action: 'register_provider',
            providerId: testProviderId,
            displayName: 'Test Provider',
            transport: {
              type: 'stdout',
              url: 'http://localhost:11434/v1',
            },
          },
          testAgentId
        );

        expect(result.success).toBe(true);
        const data = result.rawResult?._meta?.result ?? result.rawResult;
        expect(data?.success).toBe(true);
      },
      TEST_TIMEOUT_MS
    );

    it(
      'should get provider details',
      async () => {
        if (!serverAvailable || !testAgentId) return;

        const result = await harness.executeCustomTool(
          'p1_model',
          { action: 'get_provider', providerId: testProviderId },
          testAgentId
        );

        expect(result.success).toBe(true);
        const data = result.rawResult?._meta?.result ?? result.rawResult;
        expect(data?.success).toBe(true);
      },
      TEST_TIMEOUT_MS
    );

    it(
      'should update provider',
      async () => {
        if (!serverAvailable || !testAgentId) return;

        const result = await harness.executeCustomTool(
          'p1_model',
          {
            action: 'update_provider',
            providerId: testProviderId,
            displayName: 'Updated Test Provider',
            transport: {
              type: 'stdout',
              url: 'http://localhost:11434/v1',
            },
          },
          testAgentId
        );

        expect(result.success).toBe(true);
        const data = result.rawResult?._meta?.result ?? result.rawResult;
        expect(data?.success).toBe(true);
      },
      TEST_TIMEOUT_MS
    );
  });

  // =============================================================================
  // Model Management Tests
  // =============================================================================
  describe('Model Management', () => {
    it(
      'should list models for a provider',
      async () => {
        if (!serverAvailable || !testAgentId) return;

        const result = await harness.executeCustomTool(
          'p1_model',
          { action: 'list_models', providerId: testProviderId },
          testAgentId
        );

        expect(result.success).toBe(true);
        const data = result.rawResult?._meta?.result ?? result.rawResult;
        expect(data?.success).toBe(true);
      },
      TEST_TIMEOUT_MS
    );

    it(
      'should register a new model',
      async () => {
        if (!serverAvailable || !testAgentId) return;

        const result = await harness.executeCustomTool(
          'p1_model',
          {
            action: 'register_model',
            providerId: testProviderId,
            modelId: testModelId,
            displayName: 'Test Model',
            supportsVision: false,
            isDefault: true,
          },
          testAgentId
        );

        expect(result.success).toBe(true);
        const data = result.rawResult?._meta?.result ?? result.rawResult;
        expect(data?.success).toBe(true);
      },
      TEST_TIMEOUT_MS
    );

    it(
      'should get model details',
      async () => {
        if (!serverAvailable || !testAgentId) return;

        const result = await harness.executeCustomTool(
          'p1_model',
          { action: 'get_model', providerId: testProviderId, modelId: testModelId },
          testAgentId
        );

        expect(result.success).toBe(true);
        const data = result.rawResult?._meta?.result ?? result.rawResult;
        expect(data?.success).toBe(true);
      },
      TEST_TIMEOUT_MS
    );

    it(
      'should update model',
      async () => {
        if (!serverAvailable || !testAgentId) return;

        const result = await harness.executeCustomTool(
          'p1_model',
          {
            action: 'update_model',
            providerId: testProviderId,
            modelId: testModelId,
            displayName: 'Updated Test Model',
            supportsVision: true,
          },
          testAgentId
        );

        expect(result.success).toBe(true);
        const data = result.rawResult?._meta?.result ?? result.rawResult;
        expect(data?.success).toBe(true);
      },
      TEST_TIMEOUT_MS
    );

    it(
      'should delete model',
      async () => {
        if (!serverAvailable || !testAgentId) return;

        const result = await harness.executeCustomTool(
          'p1_model',
          { action: 'delete_model', providerId: testProviderId, modelId: testModelId },
          testAgentId
        );

        expect(result.success).toBe(true);
        const data = result.rawResult?._meta?.result ?? result.rawResult;
        expect(data?.success).toBe(true);
      },
      TEST_TIMEOUT_MS
    );
  });

  // =============================================================================
  // Provider Cleanup Tests
  // =============================================================================
  describe('Provider Cleanup', () => {
    it(
      'should delete provider',
      async () => {
        if (!serverAvailable || !testAgentId) return;

        const result = await harness.executeCustomTool(
          'p1_model',
          { action: 'delete_provider', providerId: testProviderId },
          testAgentId
        );

        expect(result.success).toBe(true);
        const data = result.rawResult?._meta?.result ?? result.rawResult;
        expect(data?.success).toBe(true);
      },
      TEST_TIMEOUT_MS
    );
  });

  // =============================================================================
  // Error Handling Tests
  // =============================================================================
  describe('Error Handling', () => {
    it(
      'should handle getting non-existent provider',
      async () => {
        if (!serverAvailable || !testAgentId) return;

        const result = await harness.executeCustomTool(
          'p1_model',
          { action: 'get_provider', providerId: 'non-existent-provider-xyz' },
          testAgentId
        );

        // Should either succeed with null/undefined provider or return error
        const data = result.rawResult?._meta?.result ?? result.rawResult;
        expect(data !== undefined).toBe(true);
      },
      TEST_TIMEOUT_MS
    );

    it(
      'should handle missing required parameters for register_provider',
      async () => {
        if (!serverAvailable || !testAgentId) return;

        const result = await harness.executeCustomTool(
          'p1_model',
          { action: 'register_provider' }, // Missing required params
          testAgentId
        );

        // Should return error or validation failure
        const data = result.rawResult?._meta?.result ?? result.rawResult;
        expect(data !== undefined).toBe(true);
      },
      TEST_TIMEOUT_MS
    );
  });
});
