/**
 * E2E tests for system task tool (p1_task)
 *
 * Prerequisites:
 *   - Dev server running locally (pnpm run dev)
 *
 * Run with:
 *   pnpm exec jest --config packages/desktop-app/api/jest.integration.config.js packages/desktop-app/api/src/services/tool/first-party-providers/system/system-task.e2e.test.ts --runInBand
 */

import { TestHarness } from '@aglit-ai/testing';

const TEST_TIMEOUT_MS = 60000;
const TEST_AGENT_ID = 'test-system-task';

describe('System task tool (p1_task) E2E', () => {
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
        name: 'System Task Test Agent',
        shortDescription: 'Test agent for system task tool',
        provider: 'claude',
        toolIds: ['p1_task'],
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
    'creates, updates, lists, clones, and deletes a task',
    async () => {
      if (!serverAvailable || !agentId) return;

      const sessionId = `system-task-${Date.now().toString(36)}`;

      const createResult = await harness.executeTool(
        'p1_task',
        {
          action: 'create',
          name: `E2E Task ${Date.now()}`,
          description: 'Created by system task e2e test',
          status: 'active',
        },
        agentId,
        { sessionId }
      );
      expect(createResult.success).toBe(true);
      const createdTask = createResult.rawResult?._meta?.result?.task;
      const taskId = createdTask?.id;
      expect(typeof taskId).toBe('string');

      const updateResult = await harness.executeTool(
        'p1_task',
        {
          action: 'update',
          taskId,
          description: 'Updated by e2e test',
          status: 'paused',
        },
        agentId,
        { sessionId }
      );
      expect(updateResult.success).toBe(true);

      const listResult = await harness.executeTool('p1_task', { action: 'list' }, agentId, {
        sessionId,
      });
      expect(listResult.success).toBe(true);

      const cloneResult = await harness.executeTool(
        'p1_task',
        { action: 'clone', cloneFrom: taskId },
        agentId,
        { sessionId }
      );
      expect(cloneResult.success).toBe(true);
      const clonedTask = cloneResult.rawResult?._meta?.result?.task;
      const clonedTaskId = clonedTask?.id;

      const deleteResult = await harness.executeTool(
        'p1_task',
        { action: 'delete', taskId },
        agentId,
        { sessionId }
      );
      expect(deleteResult.success).toBe(true);

      if (typeof clonedTaskId === 'string') {
        await harness.executeTool('p1_task', { action: 'delete', taskId: clonedTaskId }, agentId, {
          sessionId,
        });
      }
    },
    TEST_TIMEOUT_MS
  );

  it(
    'creates an ephemeral browser link task with preview metadata',
    async () => {
      if (!serverAvailable || !agentId) return;

      const sessionId = `system-task-link-${Date.now().toString(36)}`;
      const createResult = await harness.executeTool(
        'p1_task',
        {
          action: 'create_ephemeral_browser_link_task',
          url: 'https://example.com/article',
          title: 'Example Article',
          description: 'A proactive suggestion card',
          imageUrl: 'https://example.com/article.jpg',
          source: 'Example',
          openNow: false,
        },
        agentId,
        { sessionId }
      );

      expect(createResult.success).toBe(true);
      const createdTask = createResult.rawResult?._meta?.result?.task;
      const taskId = createdTask?.id;
      expect(typeof taskId).toBe('string');
      expect(createdTask?.sequence?.tool?.config?.arguments?.url).toBe(
        'https://example.com/article'
      );
      expect(createdTask?.sequence?.tool?.config?.metadata?.uiPreview?.imageUrl).toBe(
        'https://example.com/article.jpg'
      );

      if (typeof taskId === 'string') {
        const deleteResult = await harness.executeTool(
          'p1_task',
          { action: 'delete', taskId },
          agentId,
          { sessionId }
        );
        expect(deleteResult.success).toBe(true);
      }
    },
    TEST_TIMEOUT_MS
  );

  it(
    'creates an ephemeral native link task with expiry metadata',
    async () => {
      if (!serverAvailable || !agentId) return;

      const sessionId = `system-task-native-link-${Date.now().toString(36)}`;
      const createResult = await harness.executeTool(
        'p1_task',
        {
          action: 'create_ephemeral_native_link_task',
          url: 'https://example.com/weather/today',
          title: 'Today Weather',
          description: 'Local weather quick check',
          imageUrl: 'https://example.com/weather.jpg',
          source: 'Example Weather',
          topic: 'weather',
          expiresInMinutes: 180,
          openNow: false,
        },
        agentId,
        { sessionId }
      );

      expect(createResult.success).toBe(true);
      const createdTask = createResult.rawResult?._meta?.result?.task;
      const taskId = createdTask?.id;
      expect(typeof taskId).toBe('string');
      expect(createdTask?.sequence?.tool?.config?.toolId).toBe('native_browser_open_url');
      expect(createdTask?.sequence?.tool?.config?.arguments?.url).toBe(
        'https://example.com/weather/today'
      );
      expect(createdTask?.sequence?.tool?.config?.metadata?.taskLifecycle?.ephemeral).toBe(true);

      if (typeof taskId === 'string') {
        const deleteResult = await harness.executeTool(
          'p1_task',
          { action: 'delete', taskId },
          agentId,
          { sessionId }
        );
        expect(deleteResult.success).toBe(true);
      }
    },
    TEST_TIMEOUT_MS
  );

  it(
    'creates an ephemeral play music task for Spotify-style web playback',
    async () => {
      if (!serverAvailable || !agentId) return;

      const sessionId = `system-task-play-music-${Date.now().toString(36)}`;
      const createResult = await harness.executeTool(
        'p1_task',
        {
          action: 'create_ephemeral_play_music_task',
          spotifyTrackUrl: 'https://open.spotify.com/track/2TpxZ7JUBn3uw46aR7qd6V',
          title: 'Play Lose Yourself to Dance',
          description: 'Open the track in Spotify Web',
          source: 'Spotify',
          imageUrl: 'https://i.scdn.co/image/ab67616d0000b2732b9e6c7b5dbf7860f4d7f34f',
          openNow: false,
        },
        agentId,
        { sessionId }
      );

      expect(createResult.success).toBe(true);
      const createdTask = createResult.rawResult?._meta?.result?.task;
      const taskId = createdTask?.id;
      expect(typeof taskId).toBe('string');
      expect(createdTask?.sequence?.tool?.config?.toolId).toBe('native_browser_open_url');
      expect(createdTask?.sequence?.tool?.config?.arguments?.url).toBe(
        'https://open.spotify.com/track/2TpxZ7JUBn3uw46aR7qd6V'
      );
      expect(createdTask?.sequence?.tool?.config?.metadata?.uiPreview?.mediaType).toBe('music');

      if (typeof taskId === 'string') {
        const deleteResult = await harness.executeTool(
          'p1_task',
          { action: 'delete', taskId },
          agentId,
          { sessionId }
        );
        expect(deleteResult.success).toBe(true);
      }
    },
    TEST_TIMEOUT_MS
  );

  it(
    'creates an ephemeral play video task for built-in local playback',
    async () => {
      if (!serverAvailable || !agentId) return;

      const sessionId = `system-task-play-video-${Date.now().toString(36)}`;
      const createResult = await harness.executeTool(
        'p1_task',
        {
          action: 'create_ephemeral_play_video_task',
          path: '/tmp/demo-video.mp4',
          subtitlePath: '/tmp/demo-video.en.vtt',
          title: 'Watch demo clip',
          description: 'Play the downloaded demo in-app',
          source: 'Files',
          openNow: false,
        },
        agentId,
        { sessionId }
      );

      expect(createResult.success).toBe(true);
      const createdTask = createResult.rawResult?._meta?.result?.task;
      const taskId = createdTask?.id;
      expect(typeof taskId).toBe('string');
      expect(createdTask?.sequence?.tool?.config?.toolId).toBe('p1_system');
      expect(createdTask?.sequence?.tool?.config?.arguments?.action).toBe('play_video');
      expect(createdTask?.sequence?.tool?.config?.arguments?.path).toBe('/tmp/demo-video.mp4');
      expect(createdTask?.sequence?.tool?.config?.arguments?.copy_to_session).toBe(true);
      expect(createdTask?.sequence?.tool?.config?.arguments?.subtitle_path).toBe(
        '/tmp/demo-video.en.vtt'
      );
      expect(createdTask?.sequence?.tool?.config?.metadata?.uiPreview?.mediaType).toBe('video');

      if (typeof taskId === 'string') {
        const deleteResult = await harness.executeTool(
          'p1_task',
          { action: 'delete', taskId },
          agentId,
          { sessionId }
        );
        expect(deleteResult.success).toBe(true);
      }
    },
    TEST_TIMEOUT_MS
  );
});
