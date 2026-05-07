/// <reference types="jest" />
/** @jest-environment node */

import { executeTool as sdkExecuteTool } from '@aglit-ai/sdk';
import { TestHarness, type ToolExecutionResult } from '@aglit-ai/testing';

const ROOT_AGENT_ID = 'root-agent';
const TEST_TIMEOUT_MS = 120000;

type ToolApprovalMode = 'all' | 'read_only' | 'intelligent' | 'none';

const sleep = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));

const resolvePendingApprovals = (
  result: ToolExecutionResult
): Array<{
  id: string;
  toolName?: string;
  presentation?: { resolvedToolId?: string; displayName?: string };
}> => {
  const meta = result.rawResult?._meta?.result ?? result.rawResult?.result ?? result.rawResult;
  const pendingApprovals = meta?.pendingApprovals ?? meta?.pending ?? [];
  return Array.isArray(pendingApprovals) ? pendingApprovals : [];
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

async function executeReadOnlyFileView(sessionId: string): Promise<any> {
  return sdkExecuteTool({
    agentId: ROOT_AGENT_ID,
    request: {
      params: {
        name: 'p1_file',
        arguments: {
          action: 'view',
          file_path: __filename,
          x_aglit_ai_tool_reason:
            'E2E test: verify that Require Approval for All Tools blocks read-only tools.',
          x_aglit_ai_approval_request: 'Can I view a file as part of this settings test?',
        },
      },
      _meta: {
        sessionId,
        useDesktopApprovals: true,
      },
    },
    timeoutMs: 45000,
  });
}

describe('Tool approval mode (e2e)', () => {
  let harness: TestHarness;
  let serverAvailable = false;
  let originalMode: ToolApprovalMode = 'all';

  beforeAll(async () => {
    harness = new TestHarness();
    serverAvailable = await harness.ensureServerAvailable({ timeoutMs: 15000, attempts: 2 });
    if (!serverAvailable) {
      console.log('⚠️ Server not available - tests will be skipped (run pnpm run dev)');
      return;
    }

    originalMode = await getToolApprovalMode(harness.baseUrl);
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
    'creates a pending approval for a read-only tool when mode is set to "all"',
    async () => {
      if (!serverAvailable) {
        return;
      }

      const sessionId = `approval-mode-all-${Date.now().toString(36)}`;
      await setToolApprovalMode(harness.baseUrl, 'all');

      const pendingExecution = executeReadOnlyFileView(sessionId).catch(error => error);
      await sleep(1000);

      const listResult = await harness.executeTool(
        'p1_approvals',
        { action: 'list', sessionId },
        ROOT_AGENT_ID,
        { sessionId, timeout: 15000 }
      );
      expect(listResult.success).toBe(true);

      const pendingApprovals = resolvePendingApprovals(listResult);
      expect(pendingApprovals.length).toBeGreaterThan(0);

      const pendingFileApproval = pendingApprovals.find(entry => {
        const resolvedToolId = (
          entry?.presentation?.resolvedToolId ??
          entry?.toolName ??
          ''
        ).toLowerCase();
        return resolvedToolId.includes('p1_file');
      });

      const approvalToResolve = pendingFileApproval ?? pendingApprovals[0];
      expect(typeof approvalToResolve?.id).toBe('string');

      // End the session to avoid leaving an indefinitely pending approval in local dev.
      await harness.executeTool('p1_system', { action: 'stop_session', sessionId }, ROOT_AGENT_ID, {
        sessionId,
        timeout: 15000,
      });

      // Best effort: allow the original request a brief window to settle without
      // making the test dependent on environment-specific execution speed.
      await Promise.race([pendingExecution, sleep(2000)]);
    },
    TEST_TIMEOUT_MS
  );
});
