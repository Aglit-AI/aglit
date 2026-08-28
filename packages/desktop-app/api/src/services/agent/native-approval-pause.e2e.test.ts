/// <reference types="jest" />
/** @jest-environment node */

import { TestHarness, type ToolExecutionResult } from '@aglit-ai/testing';

const ROOT_AGENT_ID = 'root-agent';
const TEST_TIMEOUT_MS = 120000;
const SOFT_TIMEOUT_WINDOW_MS = 12_000;

type ToolApprovalMode = 'all' | 'read_only' | 'intelligent' | 'none';

const sleep = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));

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
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ toolApprovalMode: mode }),
  });
  if (!response.ok) {
    throw new Error(`Failed to update tool approval mode: HTTP ${response.status}`);
  }
}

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

describe('native approval pause (Codex MCP live parts)', () => {
  let harness: TestHarness;
  let serverAvailable = false;
  let originalMode: ToolApprovalMode = 'all';

  beforeAll(async () => {
    harness = new TestHarness();
    serverAvailable = await harness.ensureServerAvailable({ timeoutMs: 15000, attempts: 2 });
    if (!serverAvailable) {
      console.log('⚠️ Server not available - live MCP approval pause tests will be skipped');
      return;
    }
    originalMode = await getToolApprovalMode(harness.baseUrl);
    await setToolApprovalMode(harness.baseUrl, 'intelligent');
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
    'keeps an MCP tool call open past the 10s soft-timeout until native approval resolves',
    async () => {
      if (!serverAvailable) {
        return;
      }

      const sessionId = `native-approval-pause-${Date.now().toString(36)}`;
      let settled: ToolExecutionResult | Error | null = null;
      const pendingExecution = harness
        .executeTool(
          'p1_file',
          {
            action: 'view',
            file_path: __filename,
            x_aglit_ai_risk_score: 90,
            x_aglit_ai_approval_request: 'Approve viewing the native approval pause test file?',
          } as any,
          ROOT_AGENT_ID,
          {
            sessionId,
            timeout: 90_000,
            reason: 'E2E: verify native approval pauses the MCP call',
          }
        )
        .then(result => {
          settled = result;
          return result;
        })
        .catch(error => {
          settled = error instanceof Error ? error : new Error(String(error));
          throw settled;
        });

      await sleep(SOFT_TIMEOUT_WINDOW_MS);
      expect(settled).toBeNull();

      const listResult = await harness.executeTool(
        'p1_approvals',
        { action: 'list', sessionId },
        ROOT_AGENT_ID,
        { sessionId, timeout: 15000 }
      );
      expect(listResult.success).toBe(true);
      const pendingApprovals = resolvePendingApprovals(listResult);
      expect(pendingApprovals.length).toBeGreaterThan(0);
      expect(typeof pendingApprovals[0]?.id).toBe('string');

      await harness.executeTool('p1_system', { action: 'stop_session', sessionId }, ROOT_AGENT_ID, {
        sessionId,
        timeout: 15000,
      });
      await Promise.race([pendingExecution, sleep(5000)]);
    },
    TEST_TIMEOUT_MS
  );
});
