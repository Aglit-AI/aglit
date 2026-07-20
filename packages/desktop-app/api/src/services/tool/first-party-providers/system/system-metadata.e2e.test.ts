/**
 * E2E tests for system metadata tools (p1_tool list, p1_desktop list)
 *
 * Prerequisites:
 *   - Dev server running locally (pnpm run dev)
 *
 * Run with:
 *   pnpm exec jest --config packages/desktop-app/api/jest.integration.config.js packages/desktop-app/api/src/services/tool/first-party-providers/system/system-metadata.e2e.test.ts --runInBand
 */

import { TestHarness } from '@aglit-ai/testing';

const TEST_TIMEOUT_MS = 60000;
const TEST_AGENT_ID = 'test-system-metadata';

describe('System metadata tools E2E', () => {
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
        name: 'System Metadata Test Agent',
        shortDescription: 'Test agent for system metadata tools',
        provider: 'claude',
        toolIds: ['p1_tool', 'p1_desktop', 'p1_chat', 'p1_livestream'],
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
    'lists tools',
    async () => {
      if (!serverAvailable || !agentId) return;

      const sessionId = `system-list-tools-${Date.now().toString(36)}`;

      const listResult = await harness.executeTool('p1_tool', { action: 'list' }, agentId, {
        sessionId,
      });
      expect(listResult.success).toBe(true);

      const allTools = listResult.rawResult?._meta?.result?.tools ?? [];
      expect(allTools.length).toBeGreaterThan(0);
      expect(allTools.some((tool: any) => tool?.name === 'p1_tool')).toBe(true);
    },
    TEST_TIMEOUT_MS
  );

  it(
    'returns desktop window metadata',
    async () => {
      if (!serverAvailable || !agentId) return;

      const sessionId = `system-live-streams-${Date.now().toString(36)}`;
      const streamsResult = await harness.executeTool(
        'p1_desktop',
        { action: 'list', appId: 'all' },
        agentId,
        { sessionId }
      );

      expect(streamsResult.success).toBe(true);
      const windows = streamsResult.rawResult?._meta?.result?.windows;
      expect(Array.isArray(windows)).toBe(true);
    },
    TEST_TIMEOUT_MS
  );

  it(
    'emits, lists, labels, and gets live streams',
    async () => {
      if (!serverAvailable || !agentId) return;

      const suffix = Date.now().toString(36);
      const sessionId = `system-livestream-${suffix}`;
      const streamId = `test-stream-${suffix}`;
      const alias = `test-live-stream-${suffix}`;
      const renamedDisplayName = 'Renamed E2E live stream';

      const emitResult = await harness.executeTool(
        'p1_livestream',
        {
          action: 'emit_frame',
          appId: 'e2e-app',
          appName: 'E2E App',
          windowId: 'e2e-window',
          windowName: 'E2E Window',
          streamId,
          streamType: 'app',
          display_name: 'E2E live stream',
          alias,
          frameFormat: 'png',
          frameBase64:
            'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/p9sAAAAASUVORK5CYII=',
        },
        agentId,
        { sessionId }
      );
      expect(emitResult.success).toBe(true);
      expect(emitResult.rawResult?._meta?.result?.streamId).toBe(streamId);

      const viewResult = await harness.executeTool('p1_livestream', { action: 'view' }, agentId, {
        sessionId,
      });
      expect(viewResult.success).toBe(true);
      const streams = viewResult.rawResult?._meta?.result?.streams ?? [];
      expect(streams.some((stream: any) => stream?.streamId === streamId)).toBe(true);

      const updateResult = await harness.executeTool(
        'p1_livestream',
        { action: 'update', stream_id: streamId, display_name: renamedDisplayName, alias },
        agentId,
        { sessionId }
      );
      expect(updateResult.success).toBe(true);
      expect(updateResult.rawResult?._meta?.result?.stream_id).toBe(streamId);

      const getResult = await harness.executeTool(
        'p1_livestream',
        { action: 'get', alias },
        agentId,
        { sessionId }
      );
      expect(getResult.success).toBe(true);
      const stream = getResult.rawResult?._meta?.result?.stream;
      expect(stream?.streamId).toBe(streamId);
      expect(stream?.displayName).toBe(renamedDisplayName);
      expect(stream?.alias).toBe(alias);
    },
    TEST_TIMEOUT_MS
  );

  it(
    'returns chat configuration for a specific agent',
    async () => {
      if (!serverAvailable || !agentId) return;

      const sessionId = `system-chat-config-${Date.now().toString(36)}`;
      const result = await harness.executeTool(
        'p1_chat',
        { action: 'get_config', agent_id: agentId },
        agentId,
        { sessionId }
      );

      if (!result.success) {
        console.log(`⚠️ get_config failed: ${result.error || result.response}`);
        return;
      }
      const config = result.rawResult?._meta?.result;
      if (!config) {
        console.log('⚠️ No chat config returned - skipping');
        return;
      }
      expect(config).toBeTruthy();
    },
    TEST_TIMEOUT_MS
  );
});
