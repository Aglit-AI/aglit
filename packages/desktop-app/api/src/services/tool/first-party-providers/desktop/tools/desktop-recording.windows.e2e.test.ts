/// <reference types="jest" />
/**
 * Windows E2E test for desktop screen recording.
 *
 * Prerequisites:
 *   - Dev server running locally (pnpm run dev)
 *   - ffmpeg available in PATH
 *
 * Run with:
 *   pnpm exec jest --config packages/desktop-app/api/jest.integration.config.js packages/desktop-app/api/src/services/tool/first-party-providers/desktop/tools/desktop-recording.windows.e2e.test.ts --runInBand
 */

import { execFile } from 'child_process';
import { promisify } from 'util';

import { TestHarness } from '@aglit-ai/testing';

const execFileAsync = promisify(execFile);
const TEST_TIMEOUT_MS = 120000;
const DESCRIBE = process.platform === 'win32' ? describe : describe.skip;

const hasFfmpeg = async (): Promise<boolean> => {
  try {
    await execFileAsync('ffmpeg', ['-version']);
    return true;
  } catch {
    return false;
  }
};

DESCRIBE('Desktop recording (Windows)', () => {
  let harness: TestHarness;
  let serverAvailable = false;
  let agentId: string | null = null;
  let ffmpegAvailable = false;

  beforeAll(async () => {
    jest.setTimeout(TEST_TIMEOUT_MS);
    if (process.platform !== 'win32') {
      return;
    }

    ffmpegAvailable = await hasFfmpeg();
    if (!ffmpegAvailable) {
      console.log('⚠️ ffmpeg not available - skipping Windows recording e2e');
      return;
    }

    harness = new TestHarness();
    serverAvailable = await harness.ensureServerAvailable();
    if (!serverAvailable) {
      console.log('⚠️ Server not available - start with pnpm run dev');
      return;
    }

    const agent = await harness.createTestAgent({
      id: 'desktop-recording-windows-e2e',
      name: 'Desktop Recording Windows E2E',
      shortDescription: 'Windows desktop recording test agent',
      provider: 'claude',
      toolIds: ['p1_desktop'],
      systemPrompt: 'You are a test agent for Windows desktop recording.',
    });
    agentId = agent.id;
  }, 30000);

  afterAll(async () => {
    if (harness) {
      await harness.cleanup();
    }
  });

  it(
    'starts and stops a screen recording',
    async () => {
      if (process.platform !== 'win32') return;
      if (!ffmpegAvailable) return;
      if (!serverAvailable || !agentId) return;

      const sessionId = `desktop-recording-windows-${Date.now().toString(36)}`;

      const startResult = await harness.executeTool(
        'p1_desktop',
        { action: 'start_recording', display: 1 },
        agentId,
        { sessionId, timeout: 15000 }
      );

      expect(startResult.success).toBe(true);

      await new Promise(resolve => setTimeout(resolve, 1500));

      const stopResult = await harness.executeTool(
        'p1_desktop',
        { action: 'stop_recording' },
        agentId,
        { sessionId, timeout: 20000 }
      );

      expect(stopResult.success).toBe(true);

      const meta = stopResult.rawResult?._meta ?? stopResult.rawResult?.metadata ?? {};
      const recordingPath =
        meta.recordingPath ?? meta.data?.recordingPath ?? meta.result?.recordingPath;

      expect(typeof recordingPath).toBe('string');
      expect((recordingPath as string).length).toBeGreaterThan(0);
    },
    TEST_TIMEOUT_MS
  );
});
