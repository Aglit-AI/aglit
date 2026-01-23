/// <reference types="jest" />
/**
 * agent-learning-service.e2e.test.ts
 *
 * Verifies that a failing custom tool triggers auto-fix when configured.
 */

import { TestHarness, ToolExecutionResult } from '@aglit-ai/testing';

const TEST_TIMEOUT_MS = 60000;
const FIX_WAIT_MS = 20000;
const POLL_INTERVAL_MS = 500;

async function sleep(ms: number): Promise<void> {
  await new Promise(resolve => setTimeout(resolve, ms));
}

async function readToolFile(
  harness: TestHarness,
  toolId: string,
  filePath: string
): Promise<string> {
  const response = await fetch(`${harness.baseUrl}/system/read-tool-file`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ toolId, filePath }),
  });

  if (!response.ok) {
    const text = await response.text();
    throw new Error(`Failed to read tool file: HTTP ${response.status}: ${text}`);
  }

  const payload = await response.json();
  if (!payload?.success) {
    throw new Error(payload?.error || 'Failed to read tool file');
  }

  return typeof payload.content === 'string' ? payload.content : '';
}

async function updateMockSettings(
  harness: TestHarness,
  updates: Record<string, unknown>
): Promise<void> {
  const response = await fetch(`${harness.baseUrl}/system/mock-settings`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(updates),
  });

  if (!response.ok) {
    const text = await response.text();
    throw new Error(`Failed to update mock settings: HTTP ${response.status}: ${text}`);
  }

  const payload = await response.json();
  if (!payload?.success) {
    throw new Error(payload?.error || 'Failed to update mock settings');
  }
}

async function waitForToolFix(
  harness: TestHarness,
  toolId: string,
  filePath: string,
  expectedContent: string
): Promise<string | null> {
  const expected = expectedContent.trim();
  const start = Date.now();

  while (Date.now() - start < FIX_WAIT_MS) {
    const content = await readToolFile(harness, toolId, filePath);
    if (content.trim() === expected) {
      return content;
    }
    await sleep(POLL_INTERVAL_MS);
  }

  return null;
}

// Tool errors are sanitized to isError=false; use _meta to detect failures.
const isToolError = (result: ToolExecutionResult): boolean => {
  const meta = result.rawResult?._meta as
    | { exitCode?: number; agentToolError?: boolean }
    | undefined;
  if (meta?.agentToolError === true) {
    return true;
  }
  if (typeof meta?.exitCode === 'number') {
    return meta.exitCode !== 0;
  }
  return result.success === false;
};

describe('AgentLearningService auto-fix (e2e)', () => {
  let harness: TestHarness;
  let serverAvailable = false;

  beforeAll(async () => {
    harness = new TestHarness();
    try {
      serverAvailable = await harness.ensureServerAvailable({ timeoutMs: 15000, attempts: 2 });
    } catch (error: any) {
      serverAvailable = false;
      console.log('⚠️ Server not available - tests will be skipped (run pnpm run dev)');
      console.log(`   ${error?.message || error}`);
    }
  }, TEST_TIMEOUT_MS);

  afterAll(async () => {
    if (!harness || !serverAvailable) return;
    await harness.cleanup();
  }, TEST_TIMEOUT_MS);

  it(
    'applies a tool fix after a failure',
    async () => {
      if (!serverAvailable) {
        return;
      }
      const expectedContent = '#!/bin/bash\necho "FIXED_OK"\n';
      const mockResponse = JSON.stringify({
        action: 'update',
        updatedContent: expectedContent,
      });

      let createdTool: any;
      try {
        createdTool = await harness.createCustomTool({
          tool: {
            name: 'Agent Learning Auto Fix',
            description: 'E2E tool for auto-fix validation',
            categories: ['Testing'],
            inputSchema: { type: 'object', properties: {} },
            outputSchema: { type: 'object', properties: {} },
          },
        });
      } catch (error: any) {
        console.log(`⚠️ Failed to create custom tool: ${error?.message ?? error}`);
        return;
      }
      const toolId: string = createdTool?.id || createdTool?.tool?.id;
      expect(typeof toolId).toBe('string');

      await harness.writeToolFile({
        toolId,
        filePath: 'main.sh',
        content: '#!/bin/bash\necho \"FAIL\" >&2\nexit 1\n',
        makeExecutable: true,
      });

      await updateMockSettings(harness, { agentLearningToolFixResponse: mockResponse });
      try {
        const agent = await harness.createTestAgent({
          name: 'Agent Learning Auto Fix Agent',
          toolIds: [toolId],
        });

        const firstRun = await harness.executeCustomTool(toolId, {}, agent.id, {
          timeout: 20000,
        });
        expect(isToolError(firstRun)).toBe(true);

        const fixedContent = await waitForToolFix(harness, toolId, 'main.sh', expectedContent);
        expect(fixedContent).not.toBeNull();

        const secondRun = await harness.executeCustomTool(toolId, {}, agent.id, {
          timeout: 20000,
        });
        expect(isToolError(secondRun)).toBe(false);
      } finally {
        await updateMockSettings(harness, { agentLearningToolFixResponse: '' });
      }
    },
    TEST_TIMEOUT_MS
  );
});
