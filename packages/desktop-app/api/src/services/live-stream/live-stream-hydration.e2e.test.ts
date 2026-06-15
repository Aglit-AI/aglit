/// <reference types="jest" />
/**
 * E2E test for live stream frame hydration from disk.
 *
 * Prerequisites:
 *   - Dev server running locally (pnpm run dev)
 *   - RUN_LIVE_STREAM_E2E=true
 *
 * Run with:
 *   RUN_LIVE_STREAM_E2E=true pnpm exec jest --config packages/desktop-app/api/jest.integration.config.js packages/desktop-app/api/src/services/live-stream/live-stream-hydration.e2e.test.ts --runInBand
 */

import { TestHarness } from '@aglit-ai/testing';

const TEST_TIMEOUT_MS = 90000;
const TEST_AGENT_ID = 'test-live-stream-hydration';
const shouldRunE2E = process.env.RUN_LIVE_STREAM_E2E === 'true';
const describeLiveStream = shouldRunE2E ? describe : describe.skip;

describeLiveStream('Live stream hydration E2E', () => {
  let harness: TestHarness;
  let serverAvailable = false;
  let agentId: string | null = null;

  beforeAll(async () => {
    jest.setTimeout(TEST_TIMEOUT_MS);
    if (process.platform !== 'darwin') {
      return;
    }
    harness = new TestHarness();
    serverAvailable = await harness.ensureServerAvailable();
    if (!serverAvailable) {
      console.log('⚠️ Server not available - tests will be skipped (run pnpm run dev)');
      return;
    }

    try {
      const agent = await harness.createTestAgent({
        id: TEST_AGENT_ID,
        name: 'Live Stream Hydration Test Agent',
        shortDescription: 'Test agent for live stream hydration',
        provider: 'claude',
        toolIds: ['p1_desktop'],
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

  it(
    'hydrates multiple app frames from disk in session live stream snapshots',
    async () => {
      if (process.platform !== 'darwin') return;
      if (!serverAvailable || !agentId) return;

      const sessionId = `live-stream-hydration-${Date.now().toString(36)}`;

      const firstView = await harness.executeTool('p1_desktop', { action: 'view' }, agentId, {
        sessionId,
        timeout: 60000,
      });

      if (!firstView.success) {
        console.log('⚠️ p1_desktop view failed:', firstView.response || firstView.error);
        return;
      }

      const firstMeta = (firstView.rawResult?._meta ?? {}) as Record<string, unknown>;
      const appId = typeof firstMeta.appId === 'string' ? firstMeta.appId : undefined;
      const windowId = typeof firstMeta.windowId === 'string' ? firstMeta.windowId : undefined;

      if (!appId || !windowId || appId === 'desktop') {
        console.log('⚠️ Missing appId/windowId for live stream hydration test.');
        return;
      }

      const secondView = await harness.executeTool(
        'p1_desktop',
        { action: 'view', appId, windowId },
        agentId,
        { sessionId, timeout: 60000 }
      );

      if (!secondView.success) {
        console.log('⚠️ p1_desktop view retry failed:', secondView.response || secondView.error);
        return;
      }

      await new Promise(resolve => setTimeout(resolve, 1000));

      const response = await fetch(
        `${harness.baseUrl}/session-live-streams/sessions/${encodeURIComponent(sessionId)}?agentId=${encodeURIComponent(agentId)}`
      );
      expect(response.ok).toBe(true);
      const payload = (await response.json()) as {
        snapshots?: Record<string, { frames?: Array<unknown>; windowId?: string }>;
      };
      const snapshots = payload.snapshots ?? {};
      const streamEntry =
        snapshots[windowId] ?? Object.values(snapshots).find(entry => entry?.windowId === windowId);

      expect(streamEntry).toBeTruthy();
      const frames = Array.isArray(streamEntry?.frames) ? streamEntry?.frames : [];
      expect(frames.length).toBeGreaterThanOrEqual(2);
    },
    TEST_TIMEOUT_MS
  );
});
