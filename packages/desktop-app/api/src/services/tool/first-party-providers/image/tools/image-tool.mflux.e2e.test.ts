/**
 * E2E test for p1_image + MFLUX (MLX) backend.
 *
 * Prerequisites:
 *   - Dev server running locally (pnpm run dev)
 *
 * Run:
 *   P1_IMAGE_MFLUX_E2E_RUN=1 P1_IMAGE_MFLUX_E2E_OPEN_IMAGES=1 pnpm exec jest \
 *     --config packages/desktop-app/api/jest.integration.config.js \
 *     packages/desktop-app/api/src/services/tool/first-party-providers/image/tools/image-tool.mflux.e2e.test.ts \
 *     --runInBand
 *
 * Notes:
 *   - First run will download FLUX.2 weights via Hugging Face cache (large).
 *   - This test uses `backend: "mflux"` so it does NOT start ComfyUI.
 */

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import { TestHarness, ToolExecutionResult } from '@aglit-ai/testing';

const TEST_TIMEOUT_MS = 60 * 60 * 1000;
const TEST_AGENT_ID = 'test-p1-image-mflux-e2e';

const RUN_MFLUX = process.env.P1_IMAGE_MFLUX_E2E_RUN === '1';
const OPEN_IMAGES = process.env.P1_IMAGE_MFLUX_E2E_OPEN_IMAGES === '1';
const RUN_UPSCALE = process.env.P1_IMAGE_MFLUX_E2E_RUN_UPSCALE === '1';
const RUN_WARM_BENCH = process.env.P1_IMAGE_MFLUX_E2E_RUN_WARM_BENCH === '1';

const ENV_WIDTH = Number(process.env.P1_IMAGE_MFLUX_E2E_WIDTH);
const ENV_HEIGHT = Number(process.env.P1_IMAGE_MFLUX_E2E_HEIGHT);
const ENV_STEPS = Number(process.env.P1_IMAGE_MFLUX_E2E_STEPS);
const ENV_QUANTIZE = Number(process.env.P1_IMAGE_MFLUX_E2E_QUANTIZE);
const ENV_UPSCALE_RESOLUTION = process.env.P1_IMAGE_MFLUX_E2E_UPSCALE_RESOLUTION;

function extractToolData(harness: TestHarness, result: ToolExecutionResult): any {
  return (
    result.rawResult?._meta?.result ?? harness.parseStructuredResponse(result.response) ?? null
  );
}

function maybeOpenFiles(filePaths: string[]): void {
  if (!OPEN_IMAGES) return;
  try {
    const { spawn } = require('child_process');
    if (process.platform === 'darwin') {
      spawn('open', filePaths, { detached: true, stdio: 'ignore' }).unref();
    }
  } catch {
    // best effort
  }
}

async function writeFullMaskPng(outputPath: string, width: number, height: number): Promise<void> {
  fs.mkdirSync(path.dirname(outputPath), { recursive: true });
  // Sharp's TS types are sometimes out of sync with the `{ create: ... }` input overload,
  // so generate masks via raw buffers to keep this test type-stable.
  const sharp = require('sharp');
  const buf = Buffer.alloc(width * height, 255); // 1-channel white mask
  await sharp(buf, { raw: { width, height, channels: 1 } })
    .png()
    .toFile(outputPath);
}

describe('p1_image MFLUX E2E', () => {
  let harness: TestHarness;
  let serverAvailable = false;
  let agentId: string | null = null;

  const outDir = path.join(process.cwd(), 'tmp', 'mflux-e2e');

  beforeAll(async () => {
    jest.setTimeout(TEST_TIMEOUT_MS);
    harness = new TestHarness();

    serverAvailable = await harness.ensureServerAvailable();
    if (!serverAvailable) {
      console.log('Server not available - mflux e2e will be skipped (run pnpm run dev)');
      return;
    }

    const agent = await harness.createTestAgent({
      id: TEST_AGENT_ID,
      name: 'P1 Image MFLUX E2E Test Agent',
      shortDescription: 'Validates p1_image mflux generate + edit/mask flow',
      provider: 'claude',
      toolIds: ['p1_image'],
      systemPrompt: 'You are a test agent.',
    });
    agentId = agent.id;
  }, 120_000);

  afterAll(async () => {
    if (harness) {
      await harness.cleanup();
    }
  });

  (RUN_MFLUX ? it : it.skip)(
    'generates an orange cat and edits it to a black cat (mflux backend)',
    async () => {
      if (!serverAvailable || !agentId) return;

      const stamp = Date.now();
      const orangePath = path.join(outDir, `orange_cat_${stamp}.png`);
      const orangeWarmPath = path.join(outDir, `orange_cat_warm_${stamp}.png`);
      const maskPath = path.join(outDir, `mask_full_${stamp}.png`);
      const blackPath = path.join(outDir, `black_cat_${stamp}.png`);
      const upscaledPath = path.join(outDir, `black_cat_${stamp}_upscaled.png`);

      const orangePrompt =
        'A photorealistic orange tabby cat sitting on a wooden floor, soft window light, sharp focus';
      const blackPrompt =
        'Change the cat to be a black cat with black fur, keep the pose and background the same';

      const width = Number.isFinite(ENV_WIDTH) && ENV_WIDTH > 0 ? ENV_WIDTH : 512;
      const height = Number.isFinite(ENV_HEIGHT) && ENV_HEIGHT > 0 ? ENV_HEIGHT : 320;
      const steps = Number.isFinite(ENV_STEPS) && ENV_STEPS > 0 ? ENV_STEPS : 4;
      const quantize = Number.isFinite(ENV_QUANTIZE) && ENV_QUANTIZE > 0 ? ENV_QUANTIZE : 8;

      // Keep FLUX2 warm in a persistent worker process to reduce subsequent-call latency.
      const loadResult = await harness.executeCustomTool(
        'p1_image',
        {
          action: 'load',
          backend: 'mflux',
          quantize,
          loadSeedvr2: RUN_UPSCALE,
          warmup: true,
          warmupWidth: 256,
          warmupHeight: 256,
          warmupSteps: 2,
        },
        agentId,
        { sessionId: `p1-image-mflux-load-${stamp.toString(36)}`, timeout: TEST_TIMEOUT_MS }
      );
      expect(loadResult.success).toBe(true);

      const genResult = await harness.executeCustomTool(
        'p1_image',
        {
          action: 'generate',
          backend: 'mflux',
          prompt: orangePrompt,
          width,
          height,
          steps,
          quantize,
          seed: 1337,
          outputPath: orangePath,
        },
        agentId,
        { sessionId: `p1-image-mflux-generate-${stamp.toString(36)}`, timeout: TEST_TIMEOUT_MS }
      );

      expect(genResult.success).toBe(true);
      const gen = extractToolData(harness, genResult);
      expect(gen?.action).toBe('generate');
      expect(gen?.backend).toBe('mflux');
      expect(typeof gen?.elapsedSec).toBe('number');
      expect(gen?.outputPath).toBe(orangePath);
      expect(fs.existsSync(orangePath)).toBe(true);

      let warmGenSec: number | null = null;
      if (RUN_WARM_BENCH) {
        const warmResult = await harness.executeCustomTool(
          'p1_image',
          {
            action: 'generate',
            backend: 'mflux',
            prompt: orangePrompt,
            width,
            height,
            steps,
            quantize,
            seed: 1337,
            outputPath: orangeWarmPath,
          },
          agentId,
          {
            sessionId: `p1-image-mflux-generate-warm-${stamp.toString(36)}`,
            timeout: TEST_TIMEOUT_MS,
          }
        );
        expect(warmResult.success).toBe(true);
        const warmGen = extractToolData(harness, warmResult);
        warmGenSec = typeof warmGen?.elapsedSec === 'number' ? warmGen.elapsedSec : null;
        expect(fs.existsSync(orangeWarmPath)).toBe(true);
      }

      const sharp = require('sharp');
      const meta = await sharp(orangePath).metadata();
      expect(meta?.width).toBeGreaterThan(0);
      expect(meta?.height).toBeGreaterThan(0);
      await writeFullMaskPng(maskPath, meta.width, meta.height);
      expect(fs.existsSync(maskPath)).toBe(true);

      const editResult = await harness.executeCustomTool(
        'p1_image',
        {
          action: 'inpaint',
          backend: 'mflux',
          prompt: blackPrompt,
          imagePath: orangePath,
          maskPath,
          steps,
          quantize,
          seed: 1337,
          outputPath: blackPath,
        },
        agentId,
        { sessionId: `p1-image-mflux-inpaint-${stamp.toString(36)}`, timeout: TEST_TIMEOUT_MS }
      );

      expect(editResult.success).toBe(true);
      const edit = extractToolData(harness, editResult);
      expect(edit?.action).toBe('inpaint');
      expect(edit?.backend).toBe('mflux');
      expect(typeof edit?.elapsedSec).toBe('number');
      expect(edit?.outputPath).toBe(blackPath);
      expect(fs.existsSync(blackPath)).toBe(true);
      expect(fs.statSync(blackPath).size).toBeGreaterThan(10_000);

      console.log(
        `[mflux-e2e] generate=${gen.elapsedSec?.toFixed?.(2)}s` +
          (typeof warmGenSec === 'number' ? ` generate_warm=${warmGenSec.toFixed(2)}s` : '') +
          ` edit=${edit.elapsedSec?.toFixed?.(2)}s`
      );
      console.log(`[mflux-e2e] orange=${orangePath}`);
      if (RUN_WARM_BENCH) console.log(`[mflux-e2e] orange_warm=${orangeWarmPath}`);
      console.log(`[mflux-e2e] black=${blackPath}`);

      if (RUN_UPSCALE) {
        const resolution = ENV_UPSCALE_RESOLUTION || '2x';
        const upscaleResult = await harness.executeCustomTool(
          'p1_image',
          {
            action: 'upscale',
            backend: 'mflux',
            imagePath: blackPath,
            resolution,
            lowRam: true,
            quantize,
            seed: 1337,
            outputPath: upscaledPath,
          },
          agentId,
          { sessionId: `p1-image-mflux-upscale-${stamp.toString(36)}`, timeout: TEST_TIMEOUT_MS }
        );

        expect(upscaleResult.success).toBe(true);
        const up = extractToolData(harness, upscaleResult);
        expect(up?.action).toBe('upscale');
        expect(up?.backend).toBe('mflux');
        expect(fs.existsSync(upscaledPath)).toBe(true);
        console.log(`[mflux-e2e] upscale=${up.elapsedSec?.toFixed?.(2)}s -> ${upscaledPath}`);

        maybeOpenFiles([orangePath, blackPath, upscaledPath]);
      } else {
        maybeOpenFiles([orangePath, blackPath]);
      }

      const unloadResult = await harness.executeCustomTool(
        'p1_image',
        { action: 'unload', backend: 'mflux', exit: true },
        agentId,
        { sessionId: `p1-image-mflux-unload-${stamp.toString(36)}`, timeout: TEST_TIMEOUT_MS }
      );
      expect(unloadResult.success).toBe(true);
    },
    TEST_TIMEOUT_MS
  );
});
