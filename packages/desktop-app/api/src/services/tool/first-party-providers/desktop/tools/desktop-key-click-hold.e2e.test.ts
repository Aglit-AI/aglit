import { TestHarness } from '@aglit-ai/testing';

const TEST_TIMEOUT_MS = 60000;

describe('Desktop key + click hold E2E', () => {
  let harness: TestHarness;
  let serverAvailable = false;
  let agentId: string;

  beforeAll(async () => {
    jest.setTimeout(TEST_TIMEOUT_MS);
    harness = new TestHarness();
    serverAvailable = await harness.ensureServerAvailable();
    if (!serverAvailable) {
      throw new Error('Server not available - start with pnpm run dev.');
    }

    const agent = await harness.createTestAgent({
      id: 'desktop-key-click-hold-agent',
      name: 'Desktop Key Click Hold Agent',
      shortDescription: 'E2E agent for desktop key/click hold actions',
      provider: 'claude',
      toolIds: ['p1_desktop'],
      systemPrompt: 'You are a test agent for desktop key and click actions.',
    });
    agentId = agent.id;
  }, TEST_TIMEOUT_MS);

  afterAll(async () => {
    if (harness) {
      await harness.cleanup();
    }
  });

  it(
    'supports click hold duration',
    async () => {
      if (!serverAvailable) {
        throw new Error('Server unavailable');
      }

      const result = await harness.executeTool(
        'p1_desktop',
        { action: 'click', appId: 'desktop', x: 30, y: 30, clickType: 'left', holdMs: 120 },
        agentId
      );

      expect(result.success).toBe(true);
      const holdMs = result.rawResult?._meta?.holdMs ?? result.rawResult?._meta?.result?.holdMs;
      expect(holdMs).toBe(120);
    },
    TEST_TIMEOUT_MS
  );

  it(
    'supports holding multiple keys with down/up events',
    async () => {
      if (!serverAvailable) {
        throw new Error('Server unavailable');
      }

      const downResult = await harness.executeTool(
        'p1_desktop',
        { action: 'key', appId: 'desktop', keys: ['a', 'd'], event: 'down' },
        agentId
      );
      expect(downResult.success).toBe(true);

      const upResult = await harness.executeTool(
        'p1_desktop',
        { action: 'key', appId: 'desktop', keys: ['a', 'd'], event: 'up' },
        agentId
      );
      expect(upResult.success).toBe(true);
    },
    TEST_TIMEOUT_MS
  );
});
