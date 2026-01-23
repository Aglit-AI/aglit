/**
 * E2E tests for Android TV control tool via p1_device (device=tv).
 *
 * Prerequisites:
 *   - Dev server running locally (pnpm run dev)
 *   - ADB installed and reachable in PATH
 *   - Set RUN_TV_E2E=true to enable the test
 *   - Optional: set AGLIT_TV_DEVICE to target a specific device id
 *
 * Run with:
 *   pnpm exec jest --config packages/desktop-app/api/jest.integration.config.js packages/desktop-app/api/src/services/tool/first-party-providers/tv/tv-tool.e2e.test.ts --runInBand
 */

import { TestHarness } from '@aglit-ai/testing';

const TEST_TIMEOUT_MS = 60000;
const TEST_AGENT_ID = 'test-tv-tool';

const shouldRunE2E = process.env.RUN_TV_E2E === 'true';
const describeTv = shouldRunE2E ? describe : describe.skip;
const shouldRunAirplay = process.env.RUN_TV_AIRPLAY_E2E === 'true';
const shouldRunAirplayMedia = process.env.RUN_TV_AIRPLAY_MEDIA_E2E === 'true';
const defaultAirplayMediaUrl =
  'https://commondatastorage.googleapis.com/gtv-videos-bucket/sample/BigBuckBunny.mp4';

const parsePayloadFromText = (response: string): Record<string, any> | null => {
  const start = response.indexOf('{');
  const end = response.lastIndexOf('}');
  if (start === -1 || end === -1 || end <= start) {
    return null;
  }
  try {
    return JSON.parse(response.slice(start, end + 1));
  } catch {
    return null;
  }
};

const extractPayload = (result: {
  response: string;
  rawResult?: any;
}): Record<string, any> | null => {
  const fromText = parsePayloadFromText(result.response || '');
  if (fromText) {
    return fromText;
  }

  const rawText = Array.isArray(result.rawResult?.content)
    ? result.rawResult.content
        .filter((chunk: any) => chunk?.type === 'text' && typeof chunk?.text === 'string')
        .map((chunk: any) => chunk.text)
        .join('\n')
    : '';

  return parsePayloadFromText(rawText);
};

describeTv('TV tool (p1_device tv) E2E', () => {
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
        name: 'TV Tool Test Agent',
        shortDescription: 'Test agent for p1_device tv',
        provider: 'claude',
        toolIds: ['p1_device'],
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
    'lists devices and runs a shell command',
    async () => {
      if (!serverAvailable || !agentId) return;

      const tvsResult = await harness.executeTool(
        'p1_device',
        {
          device: 'tv',
          action: 'list_tvs',
          args: { includeOffline: true, includePackages: false },
        },
        agentId,
        { sessionId: `tv-list-${Date.now().toString(36)}` }
      );
      if (!tvsResult.success) {
        console.log('⚠️ list_tvs failed:', tvsResult.response);
      } else {
        const tvsPayload = extractPayload(tvsResult);
        const tvs = Array.isArray(tvsPayload?.tvs) ? tvsPayload.tvs : [];
        console.log(
          `TVs discovered: ${tvs.length} -> ${tvs.map((tv: any) => tv.name || tv.id).join(', ')}`
        );
      }

      const listResult = await harness.executeTool(
        'p1_device',
        { device: 'tv', action: 'list_devices' },
        agentId,
        {
          sessionId: `tv-list-${Date.now().toString(36)}`,
        }
      );

      if (!listResult.success) {
        console.log('⚠️ list_devices failed:', listResult.response);
      }
      if (!listResult.success && listResult.response.includes('adb not found')) {
        console.log('⚠️ adb not available - skipping TV e2e');
        return;
      }

      expect(listResult.success).toBe(true);
      const listPayload = extractPayload(listResult);
      expect(listPayload?.action).toBe('list_devices');

      const devices = Array.isArray(listPayload?.devices) ? listPayload.devices : [];
      if (devices.length === 0 && !process.env.AGLIT_TV_DEVICE) {
        console.log('⚠️ No connected ADB devices - skipping TV e2e');
        return;
      }

      const deviceId = process.env.AGLIT_TV_DEVICE || devices[0]?.id;
      if (!deviceId) {
        console.log('⚠️ No device id available - skipping TV e2e');
        return;
      }

      const shellResult = await harness.executeTool(
        'p1_device',
        { device: 'tv', action: 'shell', args: { deviceId, command: 'getprop ro.product.model' } },
        agentId,
        { sessionId: `tv-shell-${Date.now().toString(36)}` }
      );

      if (!shellResult.success) {
        console.log('⚠️ shell failed:', shellResult.response);
      }
      expect(shellResult.success).toBe(true);
      const shellPayload = extractPayload(shellResult);
      if (shellPayload) {
        expect(shellPayload.action).toBe('shell');
        expect(shellPayload.stdout || shellPayload.stderr).toBeTruthy();
      } else {
        expect(shellResult.response.length).toBeGreaterThan(0);
      }

      const testPackage = process.env.AGLIT_TV_TEST_PACKAGE;
      if (testPackage) {
        const launchResult = await harness.executeTool(
          'p1_device',
          {
            device: 'tv',
            action: 'launch_app',
            args: { deviceId, packageName: testPackage },
          },
          agentId,
          { sessionId: `tv-launch-${Date.now().toString(36)}` }
        );
        expect(launchResult.success).toBe(true);
      }
    },
    TEST_TIMEOUT_MS
  );

  it(
    'tries AirPlay mirroring (macOS only)',
    async () => {
      if (!shouldRunAirplay) return;
      if (!serverAvailable || !agentId) return;
      if (process.platform !== 'darwin') return;

      const listResult = await harness.executeTool(
        'p1_device',
        {
          device: 'tv',
          action: 'list_tvs',
          args: { includeOffline: true, includePackages: false },
        },
        agentId,
        { sessionId: `tv-airplay-list-${Date.now().toString(36)}` }
      );

      if (!listResult.success) {
        console.log('⚠️ list_tvs failed:', listResult.response);
      }

      const listPayload = extractPayload(listResult);
      const tvs = Array.isArray(listPayload?.tvs) ? listPayload.tvs : [];
      const defaultTarget = tvs.find((tv: any) =>
        String(tv.name || '')
          .toLowerCase()
          .includes('roku')
      );
      const targetName = process.env.AGLIT_TV_AIRPLAY_TARGET || defaultTarget?.name;

      if (!targetName) {
        console.log('⚠️ No AirPlay target found - skipping AirPlay test');
        return;
      }

      const airplayResult = await harness.executeTool(
        'p1_device',
        { device: 'tv', action: 'airplay_mirror', args: { targetName } },
        agentId,
        { sessionId: `tv-airplay-${Date.now().toString(36)}` }
      );

      if (!airplayResult.success) {
        console.log('⚠️ airplay_mirror failed:', airplayResult.response);
      }
      expect(airplayResult.success).toBe(true);

      if (!shouldRunAirplayMedia) {
        return;
      }

      const mediaUrl = process.env.AGLIT_TV_AIRPLAY_MEDIA_URL || defaultAirplayMediaUrl;
      const mediaResult = await harness.executeTool(
        'p1_device',
        { device: 'tv', action: 'airplay_media', args: { targetName, url: mediaUrl } },
        agentId,
        { sessionId: `tv-airplay-media-${Date.now().toString(36)}` }
      );

      if (!mediaResult.success) {
        console.log('⚠️ airplay_media failed:', mediaResult.response);
      }
      expect(mediaResult.success).toBe(true);
    },
    TEST_TIMEOUT_MS
  );

  it(
    'runs mDNS debug scan (macOS only)',
    async () => {
      if (!serverAvailable || !agentId) return;
      if (process.platform !== 'darwin') return;

      const mdnsResult = await harness.executeTool(
        'p1_device',
        { device: 'tv', action: 'debug_mdns' },
        agentId,
        { sessionId: `tv-mdns-${Date.now().toString(36)}` }
      );

      if (!mdnsResult.success) {
        console.log('⚠️ debug_mdns failed:', mdnsResult.response);
      }
      expect(mdnsResult.success).toBe(true);
      const mdnsPayload = extractPayload(mdnsResult);
      expect(mdnsPayload?.action).toBe('debug_mdns');
    },
    TEST_TIMEOUT_MS
  );
});
