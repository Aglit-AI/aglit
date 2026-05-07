/**
 * E2E tests for p1_system action=execute_tools approval and dispatch behavior.
 *
 * Prerequisites:
 *   - Dev server running locally (pnpm run dev)
 *
 * Run with:
 *   pnpm exec jest --config packages/desktop-app/api/jest.integration.config.js packages/desktop-app/api/src/services/tool/first-party-providers/system/system-execute-tools.e2e.test.ts --runInBand
 */

import { executeTool as sdkExecuteTool } from '@aglit-ai/sdk';
import { TestHarness, type ToolExecutionResult } from '@aglit-ai/testing';

const TEST_TIMEOUT_MS = 120000;
const TEST_AGENT_ID = 'test-system-execute-tools';

type ToolApprovalMode = 'all' | 'read_only' | 'intelligent' | 'none';

const sleep = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));

const resolvePendingApprovals = (
  result: ToolExecutionResult
): Array<{
  id: string;
  toolName?: string;
  presentation?: { resolvedToolId?: string; displayName?: string };
  arguments?: Record<string, any>;
}> => {
  const meta = result.rawResult?._meta?.result ?? result.rawResult?.result ?? result.rawResult;
  const pendingApprovals = meta?.pendingApprovals ?? meta?.pending ?? [];
  return Array.isArray(pendingApprovals) ? pendingApprovals : [];
};

const resolveExecuteToolsIds = (payload: any): string[] => {
  const result = payload?.result ?? payload;
  const meta = result?._meta?.result ?? result?.result ?? result;
  const ids = meta?.toolExecutionIds;
  return Array.isArray(ids) ? ids.filter((id: unknown) => typeof id === 'string') : [];
};

async function getToolApprovalMode(baseUrl: string): Promise<ToolApprovalMode> {
  const response = await fetch(`${baseUrl}/system/settings`, { method: 'GET' });
  if (!response.ok) {
    throw new Error(`Failed to read settings: HTTP ${response.status}`);
  }
  const payload = await response.json();
  const mode = payload?.settings?.toolApprovalMode;
  return mode === 'read_only' || mode === 'intelligent' || mode === 'none' ? mode : 'all';
}

async function setToolApprovalMode(baseUrl: string, mode: ToolApprovalMode): Promise<void> {
  const response = await fetch(`${baseUrl}/system/user-settings`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ toolApprovalMode: mode }),
  });
  if (!response.ok) {
    const text = await response.text();
    throw new Error(`Failed to update tool approval mode: HTTP ${response.status}: ${text}`);
  }
  const payload = await response.json();
  if (!payload?.success) {
    throw new Error(payload?.error || 'Failed to update tool approval mode');
  }
}

describe('System execute_tools (e2e)', () => {
  let harness: TestHarness;
  let serverAvailable = false;
  let agentId: string | null = null;
  let originalMode: ToolApprovalMode = 'all';

  beforeAll(async () => {
    jest.setTimeout(TEST_TIMEOUT_MS);
    harness = new TestHarness();
    serverAvailable = await harness.ensureServerAvailable({ timeoutMs: 15000, attempts: 2 });
    if (!serverAvailable) {
      console.log('⚠️ Server not available - tests will be skipped (run pnpm run dev)');
      return;
    }

    originalMode = await getToolApprovalMode(harness.baseUrl);
    await setToolApprovalMode(harness.baseUrl, 'all');

    try {
      const agent = await harness.createTestAgent({
        id: TEST_AGENT_ID,
        name: 'System Execute Tools Test Agent',
        shortDescription: 'Test agent for execute_tools approval and dispatch behavior',
        provider: 'claude',
        toolIds: ['p1_system', 'p1_memory', 'p1_file', 'p1_approvals'],
        systemPrompt: 'You are a test agent.',
      });
      agentId = agent.id;
    } catch (error: any) {
      console.log(`⚠️ Failed to create test agent: ${error?.message ?? error}`);
    }
  }, TEST_TIMEOUT_MS);

  afterAll(async () => {
    if (serverAvailable) {
      try {
        await setToolApprovalMode(harness.baseUrl, originalMode);
      } catch (error: any) {
        console.log(`⚠️ Failed to restore tool approval mode: ${error?.message ?? error}`);
      }
    }
    if (harness) {
      await harness.cleanup();
    }
  }, TEST_TIMEOUT_MS);

  it(
    'dispatches immediately when all children are approval-free',
    async () => {
      if (!serverAvailable || !agentId) {
        return;
      }

      const sessionId = `execute-tools-free-${Date.now().toString(36)}`;
      const result = await harness.executeTool(
        'p1_system',
        {
          action: 'execute_tools',
          calls: [
            { name: 'p1_system', arguments: { action: 'wait', seconds: 1 } },
            {
              name: 'p1_memory',
              arguments: { action: 'search', agentId, query: 'execute tools e2e' },
            },
          ],
        },
        agentId,
        { sessionId, timeout: 30000 }
      );

      expect(result.success).toBe(true);
      const executeToolsIds = resolveExecuteToolsIds(result.rawResult);
      expect(executeToolsIds.length).toBe(2);
      expect(result.rawResult?._meta?.result?.status).not.toBe('pending_approval');
    },
    TEST_TIMEOUT_MS
  );

  it(
    'waits on wrapper approval when any child is approval-gated and then dispatches all children',
    async () => {
      if (!serverAvailable || !agentId) {
        return;
      }

      const sessionId = `execute-tools-approval-${Date.now().toString(36)}`;
      const executePromise = sdkExecuteTool({
        agentId,
        request: {
          params: {
            name: 'p1_system',
            arguments: {
              action: 'execute_tools',
              calls: [
                {
                  name: 'p1_file',
                  arguments: {
                    action: 'view',
                    file_path: __filename,
                  },
                },
                {
                  name: 'p1_memory',
                  arguments: {
                    action: 'search',
                    agentId,
                    query: 'execute_tools approval e2e',
                  },
                },
              ],
              x_aglit_ai_tool_reason: 'E2E test execute_tools wrapper approval',
              x_aglit_ai_approval_request:
                'Can I run this execute_tools batch that includes reading a file?',
            },
          },
          _meta: {
            sessionId,
            useDesktopApprovals: true,
          },
        },
        timeoutMs: 45000,
      });

      await sleep(1200);

      const listApprovals = await harness.executeTool(
        'p1_approvals',
        { action: 'list', sessionId },
        agentId,
        { sessionId, timeout: 15000 }
      );
      expect(listApprovals.success).toBe(true);

      const pendingApprovals = resolvePendingApprovals(listApprovals);
      expect(pendingApprovals.length).toBeGreaterThan(0);

      const executeToolsApproval =
        pendingApprovals.find(entry => {
          const normalizedToolName = (
            entry?.presentation?.resolvedToolId ??
            entry?.toolName ??
            ''
          ).toLowerCase();
          const normalizedAction = String(entry?.arguments?.action ?? '').toLowerCase();
          return normalizedToolName === 'p1_system' && normalizedAction === 'execute_tools';
        }) ?? pendingApprovals[0];

      expect(typeof executeToolsApproval?.id).toBe('string');

      const approveResult = await harness.executeTool(
        'p1_system',
        { action: 'approve', toolExecutionId: executeToolsApproval!.id },
        agentId,
        { sessionId, timeout: 15000 }
      );
      expect(approveResult.success).toBe(true);

      const executeResponse = await executePromise;
      expect(executeResponse.data?.error).toBeUndefined();

      const executeToolsIds = resolveExecuteToolsIds(executeResponse.data);
      expect(executeToolsIds.length).toBe(2);

      // Sanity check: wrapper approval should have been consumed.
      const listAfterApprove = await harness.executeTool(
        'p1_approvals',
        { action: 'list', sessionId },
        agentId,
        { sessionId, timeout: 15000 }
      );
      expect(listAfterApprove.success).toBe(true);
      const pendingAfterApprove = resolvePendingApprovals(listAfterApprove);
      expect(pendingAfterApprove.length).toBe(0);
    },
    TEST_TIMEOUT_MS
  );
});
