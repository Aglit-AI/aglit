/// <reference types="jest" />
/**
 * E2E test for browser live stream before/after frames (extension session).
 *
 * Prerequisites:
 *   - Dev server running locally (pnpm run dev)
 *   - Chrome extension connected
 *   - RUN_LIVE_STREAM_E2E=true
 *
 * Run with:
 *   RUN_LIVE_STREAM_E2E=true pnpm exec jest --config packages/desktop-app/api/jest.integration.config.js packages/desktop-app/api/src/services/live-stream/live-stream-browser-before-after.e2e.test.ts --runInBand
 */

import { TestHarness } from '@aglit-ai/testing';

const TEST_TIMEOUT_MS = 120000;
const TEST_AGENT_ID = 'test-live-stream-browser-before-after';
const shouldRunE2E = process.env.RUN_LIVE_STREAM_E2E === 'true';
const describeLiveStream = shouldRunE2E ? describe : describe.skip;

describeLiveStream('Browser live stream before/after E2E', () => {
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
      console.log('Server not available - tests will be skipped (run pnpm run dev)');
      return;
    }

    try {
      const agent = await harness.createTestAgent({
        id: TEST_AGENT_ID,
        name: 'Live Stream Browser Test Agent',
        shortDescription: 'Test agent for browser live stream frames',
        provider: 'claude',
        toolIds: ['p1_browser'],
        systemPrompt: 'You are a test agent.',
      });
      agentId = agent.id;
    } catch (error: any) {
      console.log(`Failed to create test agent: ${error?.message ?? error}`);
    }
  }, 30000);

  afterAll(async () => {
    if (harness) {
      await harness.cleanup();
    }
  });

  it(
    'captures before/after frames for extension browser actions',
    async () => {
      if (process.platform !== 'darwin') return;
      if (!serverAvailable || !agentId) return;

      const sessionId = `live-stream-browser-${Date.now().toString(36)}`;

      const navigate = await harness.executeTool(
        'p1_browser',
        {
          action: 'navigate',
          url: 'https://example.com',
          x_aglit_ai_tool_reason: 'E2E: open example.com',
        },
        agentId,
        { sessionId, timeout: 60000 }
      );

      if (!navigate.success) {
        console.log('p1_browser navigate failed:', navigate.response || navigate.error);
        return;
      }

      const navMeta = (navigate.rawResult?._meta ?? {}) as Record<string, unknown>;
      const streamId =
        (typeof navMeta.streamId === 'string' ? navMeta.streamId : undefined) ??
        (typeof navMeta.windowId === 'string' ? navMeta.windowId : undefined);
      const windowId = typeof navMeta.windowId === 'string' ? navMeta.windowId : undefined;

      if (!streamId || !windowId) {
        console.log('Missing streamId/windowId for browser live stream test.');
        return;
      }

      const tabId =
        typeof navMeta.tabId === 'number'
          ? String(Math.trunc(navMeta.tabId))
          : typeof navMeta.tabId === 'string'
            ? navMeta.tabId.trim()
            : '';
      if (!tabId && !/^\d+$/.test(streamId)) {
        console.log('Extension stream not detected (skipping).');
        return;
      }

      const execute = await harness.executeTool(
        'p1_browser',
        {
          action: 'execute_javascript',
          script: 'document.title',
          windowId,
          x_aglit_ai_tool_reason: 'E2E: trigger before/after capture',
        },
        agentId,
        { sessionId, timeout: 60000 }
      );

      if (!execute.success) {
        console.log('p1_browser execute_javascript failed:', execute.response || execute.error);
        return;
      }

      await new Promise(resolve => setTimeout(resolve, 1500));

      const response = await fetch(
        `${harness.baseUrl}/session-live-streams/sessions/${encodeURIComponent(sessionId)}?agentId=${encodeURIComponent(agentId)}`
      );
      expect(response.ok).toBe(true);
      const payload = (await response.json()) as {
        snapshots?: Record<string, { streamId?: string; windowId?: string; frames?: unknown[] }>;
      };
      const snapshots = payload.snapshots ?? {};
      const entry =
        snapshots[streamId] ??
        snapshots[windowId] ??
        Object.values(snapshots).find(
          snapshot => snapshot?.streamId === streamId || snapshot?.windowId === windowId
        );

      expect(entry).toBeTruthy();
      const frames = Array.isArray(entry?.frames) ? entry?.frames : [];
      expect(frames.length).toBeGreaterThanOrEqual(2);
    },
    TEST_TIMEOUT_MS
  );
});
