/**
 * E2E tests for manual intervention flow (p1_system action: manual_intervention)
 *
 * Prerequisites:
 *   - Dev server running locally (pnpm run dev)
 *
 * Run with:
 * pnpm exec jest --config packages/desktop-app/api/jest.integration.config.js packages/desktop-app/api/src/services/tool/first-party-providers/system/system-manual-intervention.e2e.test.ts --runInBand
 */

import { TestHarness } from '../../../../testing/tool-test-harness';

const TEST_TIMEOUT_MS = 30000;
const TEST_AGENT_ID = 'test-system-manual-intervention';

describe('System manual intervention (p1_system manual_intervention) E2E', () => {
  let harness: TestHarness;
  let serverAvailable = false;
  let agentId: string | null = null;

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
        provider: 'claude',
        toolIds: ['p1_system', 'p1_approvals'],
        systemPrompt: 'You are a test agent.',
      });
      agentId = agent.id;
    } catch (error: any) {
      console.log(`⚠️ Failed to create test agent: ${error?.message ?? error}`);
    }
  }, 30000);

  afterAll(async () => {
    if (harness) {
      await harness.cleanup();
    }
  });

  it('waits for manual resolution even when agent mode could auto-approve', async () => {
    if (!serverAvailable || !agentId) return;

    const sessionId = `system-manual-${Date.now().toString(36)}`;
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
});
