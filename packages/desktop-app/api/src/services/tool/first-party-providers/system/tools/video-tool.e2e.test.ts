/**
 * E2E test for p1_video.
 *
 * Prerequisites:
 *   - Dev server running locally (pnpm run dev)
 *   - ComfyUI + Wan model files available (for generate test)
 *
 * Run with:
 *   - Status only (default):
 *     pnpm exec jest --config packages/desktop-app/api/jest.integration.config.js packages/desktop-app/api/src/services/tool/first-party-providers/system/tools/video-tool.e2e.test.ts --runInBand
 *   - Status + real generation:
 *     set P1_VIDEO_E2E_RUN_GENERATE=1
 *     pnpm exec jest --config packages/desktop-app/api/jest.integration.config.js packages/desktop-app/api/src/services/tool/first-party-providers/system/tools/video-tool.e2e.test.ts --runInBand
 */

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import { TestHarness, ToolExecutionResult } from '@aglit-ai/testing';

const TEST_TIMEOUT_MS = 50 * 60 * 1000;
const TEST_AGENT_ID = 'test-p1-video-e2e';
const RUN_GENERATE = process.env.P1_VIDEO_E2E_RUN_GENERATE === '1';

const DEFAULT_COMFY_ROOT = 'C:\\Users\\Allen\\Projects\\ComfyUI';
const DEFAULT_COMFY_PYTHON = path.join(DEFAULT_COMFY_ROOT, '.venv', 'Scripts', 'python.exe');
const DEFAULT_START_IMAGE = path.join(
  process.cwd(),
  'packages',
  'desktop-app',
  'public',
  'models',
  'aglit-extract',
  'image_07.png'
);

function extractToolData(harness: TestHarness, result: ToolExecutionResult): any {
  return (
    result.rawResult?._meta?.result ?? harness.parseStructuredResponse(result.response) ?? null
  );
}

describe('p1_video E2E', () => {
  let harness: TestHarness;
  let serverAvailable = false;
  let agentId: string | null = null;

  const comfyRoot = process.env.P1_VIDEO_E2E_COMFY_ROOT || DEFAULT_COMFY_ROOT;
  const pythonPath = process.env.P1_VIDEO_E2E_PYTHON_PATH || DEFAULT_COMFY_PYTHON;
  const startImagePath = process.env.P1_VIDEO_E2E_START_IMAGE || DEFAULT_START_IMAGE;

  beforeAll(async () => {
    jest.setTimeout(TEST_TIMEOUT_MS);
    harness = new TestHarness();

    serverAvailable = await harness.ensureServerAvailable();
    if (!serverAvailable) {
      console.log('Server not available - p1_video e2e will be skipped (run pnpm run dev)');
      return;
    }

    const agent = await harness.createTestAgent({
      id: TEST_AGENT_ID,
      name: 'P1 Video E2E Test Agent',
      shortDescription: 'Validates p1_video status and generation flow',
      provider: 'claude',
      toolIds: ['p1_video'],
      systemPrompt: 'You are a test agent.',
    });
    agentId = agent.id;
  }, 120_000);

  afterAll(async () => {
    if (harness) {
      await harness.cleanup();
    }
  });

  it(
    'returns runtime status',
    async () => {
      if (!serverAvailable || !agentId) return;

      const result = await harness.executeCustomTool(
        'p1_video',
        {
          action: 'status',
          comfy_root: comfyRoot,
          ...(fs.existsSync(pythonPath) ? { python_path: pythonPath } : {}),
          port: 8188,
        },
        agentId,
        { sessionId: `p1-video-status-${Date.now().toString(36)}`, timeout: 120_000 }
      );

      expect(result.success).toBe(true);
      const data = extractToolData(harness, result);
      expect(data?.action).toBe('status');
      expect(typeof data?.installed).toBe('boolean');
      expect(typeof data?.running).toBe('boolean');
    },
    TEST_TIMEOUT_MS
  );

  (RUN_GENERATE ? it : it.skip)(
    'generates a short anime-style Lucas clip with optional start image',
    async () => {
      if (!serverAvailable || !agentId) return;

      if (!fs.existsSync(comfyRoot)) {
        throw new Error(`Comfy root not found: ${comfyRoot}`);
      }

      const outputPath = path.join(os.tmpdir(), `p1_video_e2e_${Date.now().toString(36)}.webm`);
      const sessionId = `p1-video-generate-${Date.now().toString(36)}`;

      const args: Record<string, any> = {
        action: 'generate',
        model: 'wan22_5b',
        prompt:
          'anime opening scene, Lucas AI avatar hero with short blue hair, white sweater with tiny bunny logo, dramatic lighting, dynamic camera, cinematic composition, high detail, clean line art',
        negative_prompt:
          'blurry, low quality, distorted face, extra limbs, disconnected limbs, text artifacts, watermark',
        width: 960,
        height: 544,
        frames: 49,
        fps: 12,
        steps: 20,
        guidance: 5,
        seed: 2026020801,
        filename_prefix: 'video/p1_video_e2e_lucas_opening',
        output_path: outputPath,
        comfy_root: comfyRoot,
        ...(fs.existsSync(pythonPath) ? { python_path: pythonPath } : {}),
        port: 8188,
        timeout_ms: 900_000,
      };

      if (fs.existsSync(startImagePath)) {
        args.start_image_path = startImagePath;
      } else {
        console.warn(`start image not found (continuing without it): ${startImagePath}`);
      }

      const result = await harness.executeCustomTool('p1_video', args, agentId, {
        sessionId,
        timeout: 920_000,
      });

      expect(result.success).toBe(true);
      const data = extractToolData(harness, result);
      const generatedPath = data?.output_path || outputPath;
      expect(typeof generatedPath).toBe('string');
      expect(fs.existsSync(generatedPath)).toBe(true);
      expect(fs.statSync(generatedPath).size).toBeGreaterThan(1024);
      expect(typeof data?.elapsed_sec).toBe('number');

      console.log(`p1_video output path: ${generatedPath}`);
    },
    TEST_TIMEOUT_MS
  );
});
