/**
 * E2E test for p1_image + ComfyUI runtime flow.
 *
 * Prerequisites:
 *   - Dev server running locally (pnpm run dev)
 *   - ComfyUI installed locally if running generate/inpaint/upscale checks
 *
 * Run on macOS:
 *   - Status only (default):
 *     pnpm exec jest --config packages/desktop-app/api/jest.integration.config.js packages/desktop-app/api/src/services/tool/first-party-providers/image/tools/image-tool.e2e.test.ts --runInBand
 *
 *   - Include install/start runtime checks:
 *     P1_IMAGE_E2E_RUN_INSTALL_START=1 pnpm exec jest --config packages/desktop-app/api/jest.integration.config.js packages/desktop-app/api/src/services/tool/first-party-providers/image/tools/image-tool.e2e.test.ts --runInBand
 *
 *   - Include generation checks:
 *     P1_IMAGE_E2E_RUN_GENERATE=1 P1_IMAGE_E2E_RUN_INPAINT=1 P1_IMAGE_E2E_RUN_UPSCALE=1 pnpm exec jest --config packages/desktop-app/api/jest.integration.config.js packages/desktop-app/api/src/services/tool/first-party-providers/image/tools/image-tool.e2e.test.ts --runInBand
 */

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import { TestHarness, ToolExecutionResult } from '@aglit-ai/testing';

const TEST_TIMEOUT_MS = 60 * 60 * 1000;
const TEST_AGENT_ID = 'test-p1-image-e2e';

const RUN_INSTALL_START = process.env.P1_IMAGE_E2E_RUN_INSTALL_START === '1';
const RUN_GENERATE = process.env.P1_IMAGE_E2E_RUN_GENERATE === '1';
const RUN_INPAINT = process.env.P1_IMAGE_E2E_RUN_INPAINT === '1';
const RUN_UPSCALE = process.env.P1_IMAGE_E2E_RUN_UPSCALE === '1';
const OPEN_IMAGES = process.env.P1_IMAGE_E2E_OPEN_IMAGES === '1';

const DEFAULT_COMFY_ROOT = path.join(os.homedir(), 'ComfyUI');
const DEFAULT_COMFY_PYTHON =
  process.platform === 'win32'
    ? path.join(DEFAULT_COMFY_ROOT, '.venv', 'Scripts', 'python.exe')
    : path.join(DEFAULT_COMFY_ROOT, '.venv', 'bin', 'python');

const DEFAULT_SOURCE_IMAGE = path.join(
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

async function writeMaskPng(params: {
  outputPath: string;
  width: number;
  height: number;
  // 0..1 (fraction of image width/height)
  rectW: number;
  rectH: number;
}): Promise<void> {
  // White = edit, black = preserve.
  const sharp = require('sharp');
  const { outputPath, width, height, rectW, rectH } = params;
  const bg = await sharp({
    create: {
      width,
      height,
      channels: 3,
      background: { r: 0, g: 0, b: 0 },
    },
  })
    .png()
    .toBuffer();

  const rw = Math.max(1, Math.round(width * rectW));
  const rh = Math.max(1, Math.round(height * rectH));
  const left = Math.max(0, Math.round((width - rw) / 2));
  const top = Math.max(0, Math.round((height - rh) / 2));

  const rect = await sharp({
    create: {
      width: rw,
      height: rh,
      channels: 3,
      background: { r: 255, g: 255, b: 255 },
    },
  })
    .png()
    .toBuffer();

  await sharp(bg)
    .composite([{ input: rect, left, top }])
    .png()
    .toFile(outputPath);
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

describe('p1_image E2E', () => {
  let harness: TestHarness;
  let serverAvailable = false;
  let agentId: string | null = null;
  let resolvedPort: number | null = null;

  const comfyRoot = process.env.P1_IMAGE_E2E_COMFY_ROOT || DEFAULT_COMFY_ROOT;
  const pythonPath = process.env.P1_IMAGE_E2E_PYTHON_PATH || DEFAULT_COMFY_PYTHON;
  const sourceImagePath = process.env.P1_IMAGE_E2E_SOURCE_IMAGE || DEFAULT_SOURCE_IMAGE;
  const configuredPort = process.env.P1_IMAGE_E2E_PORT;

  const pickFreePort = async (): Promise<number> => {
    // Bind to port 0 to pick an available ephemeral port.
    const net = require('net');
    return await new Promise((resolve, reject) => {
      const server = net.createServer();
      server.once('error', reject);
      server.listen(0, '127.0.0.1', () => {
        const address = server.address();
        server.close(() => resolve(address.port));
      });
    });
  };

  const baseArgs = () => ({
    comfyRoot,
    ...(fs.existsSync(pythonPath) ? { pythonPath } : {}),
    port: resolvedPort ?? Number(configuredPort || 8188),
  });

  beforeAll(async () => {
    jest.setTimeout(TEST_TIMEOUT_MS);
    harness = new TestHarness();

    serverAvailable = await harness.ensureServerAvailable();
    if (!serverAvailable) {
      console.log('Server not available - p1_image e2e will be skipped (run pnpm run dev)');
      return;
    }

    const agent = await harness.createTestAgent({
      id: TEST_AGENT_ID,
      name: 'P1 Image E2E Test Agent',
      shortDescription: 'Validates p1_image status/generate/inpaint/upscale flow',
      provider: 'claude',
      toolIds: ['p1_image'],
      systemPrompt: 'You are a test agent.',
    });
    agentId = agent.id;

    resolvedPort = configuredPort ? Number(configuredPort) : await pickFreePort();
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
        'p1_image',
        {
          action: 'status',
          ...baseArgs(),
        },
        agentId,
        { sessionId: `p1-image-status-${Date.now().toString(36)}`, timeout: 120_000 }
      );

      expect(result.success).toBe(true);
      const data = extractToolData(harness, result);
      expect(data?.action).toBe('status');
      expect(typeof data?.installed).toBe('boolean');
      expect(typeof data?.running).toBe('boolean');
      expect(typeof data?.healthy).toBe('boolean');
    },
    TEST_TIMEOUT_MS
  );

  (RUN_INSTALL_START ? it : it.skip)(
    'installs dependencies (if needed) and starts ComfyUI runtime',
    async () => {
      if (!serverAvailable || !agentId) return;

      const sessionId = `p1-image-install-start-${Date.now().toString(36)}`;

      const installResult = await harness.executeCustomTool(
        'p1_image',
        {
          action: 'install',
          ...baseArgs(),
        },
        agentId,
        { sessionId, timeout: 600_000 }
      );
      expect(installResult.success).toBe(true);

      const startResult = await harness.executeCustomTool(
        'p1_image',
        {
          action: 'start',
          ...baseArgs(),
          startupTimeoutMs: 180_000,
        },
        agentId,
        { sessionId, timeout: 300_000 }
      );
      if (!startResult.success) {
        console.log('startResult failed:', startResult);
      }
      expect(startResult.success).toBe(true);

      const statusResult = await harness.executeCustomTool(
        'p1_image',
        {
          action: 'status',
          ...baseArgs(),
        },
        agentId,
        { sessionId, timeout: 120_000 }
      );
      expect(statusResult.success).toBe(true);
      const statusData = extractToolData(harness, statusResult);
      expect(statusData?.running).toBe(true);
      expect(statusData?.healthy).toBe(true);
    },
    TEST_TIMEOUT_MS
  );

  (RUN_GENERATE ? it : it.skip)(
    'generates an orange-cat variant from reference image (Flux2, safe defaults)',
    async () => {
      if (!serverAvailable || !agentId) return;
      if (!fs.existsSync(sourceImagePath)) {
        throw new Error(`Source image not found: ${sourceImagePath}`);
      }

      const outputPath = path.join(
        os.tmpdir(),
        `p1_image_e2e_generate_${Date.now().toString(36)}.png`
      );
      const result = await harness.executeCustomTool(
        'p1_image',
        {
          action: 'generate',
          ...baseArgs(),
          prompt:
            'same cat on the same white steps, preserve pose and composition, fur color changed to orange tabby, photorealistic',
          imagePath: sourceImagePath,
          outputPath,
          width: 512,
          height: 320,
          steps: 4,
          guidance: 2.5,
          seed: 1337,
          timeoutMs: 600_000,
        },
        agentId,
        { sessionId: `p1-image-generate-${Date.now().toString(36)}`, timeout: 620_000 }
      );

      if (!result.success) {
        console.log('generate failed:', result);
      }
      expect(result.success).toBe(true);
      const data = extractToolData(harness, result);
      const generatedPath = data?.outputPath || outputPath;
      expect(typeof generatedPath).toBe('string');
      expect(fs.existsSync(generatedPath)).toBe(true);
      expect(fs.statSync(generatedPath).size).toBeGreaterThan(1024);
      expect(typeof data?.elapsedSec).toBe('number');
      console.log(`generate elapsedSec=${data.elapsedSec} output=${generatedPath}`);
      maybeOpenFiles([generatedPath]);
    },
    TEST_TIMEOUT_MS
  );

  (RUN_INPAINT ? it : it.skip)(
    'runs Flux2 inpaint with a broad (cat-sized) mask and then a full-image mask',
    async () => {
      if (!serverAvailable || !agentId) return;
      if (!fs.existsSync(sourceImagePath)) {
        throw new Error(`Source image not found: ${sourceImagePath}`);
      }

      const tmp = os.tmpdir();
      const maskBroad = path.join(tmp, `p1_image_e2e_mask_broad_${Date.now().toString(36)}.png`);
      const maskFull = path.join(tmp, `p1_image_e2e_mask_full_${Date.now().toString(36)}.png`);

      // Generate masks at the same resolution the tool will use (maxSide=512, rounded to 16).
      const sharp = require('sharp');
      const meta = await sharp(sourceImagePath).metadata();
      const srcW = meta?.width ?? 512;
      const srcH = meta?.height ?? 512;
      const maxSide = 512;
      const scale = Math.min(1, maxSide / Math.max(srcW, srcH));
      const w = Math.max(256, Math.round((srcW * scale) / 16) * 16);
      const h = Math.max(256, Math.round((srcH * scale) / 16) * 16);

      await writeMaskPng({ outputPath: maskBroad, width: w, height: h, rectW: 0.9, rectH: 0.9 });
      await writeMaskPng({ outputPath: maskFull, width: w, height: h, rectW: 1.0, rectH: 1.0 });

      const prompt =
        'preserve scene, pose, and lighting. Change the cat fur color to black while keeping realistic fur texture. Keep background unchanged.';

      const outputPathBroad = path.join(
        tmp,
        `p1_image_e2e_inpaint_broad_${Date.now().toString(36)}.png`
      );
      const resultBroad = await harness.executeCustomTool(
        'p1_image',
        {
          action: 'inpaint',
          ...baseArgs(),
          prompt,
          imagePath: sourceImagePath,
          maskPath: maskBroad,
          outputPath: outputPathBroad,
          steps: 4,
          guidance: 2.5,
          maxSide: 512,
          seed: 1337,
          timeoutMs: 600_000,
        },
        agentId,
        { sessionId: `p1-image-inpaint-broad-${Date.now().toString(36)}`, timeout: 620_000 }
      );

      if (!resultBroad.success) {
        console.log('inpaint(broad) failed:', resultBroad);
      }
      expect(resultBroad.success).toBe(true);
      const dataBroad = extractToolData(harness, resultBroad);
      const broadPath = dataBroad?.outputPath || outputPathBroad;
      expect(typeof broadPath).toBe('string');
      expect(fs.existsSync(broadPath)).toBe(true);
      expect(fs.statSync(broadPath).size).toBeGreaterThan(1024);
      expect(typeof dataBroad?.elapsedSec).toBe('number');
      console.log(`inpaint(broad) elapsedSec=${dataBroad.elapsedSec} output=${broadPath}`);

      const outputPathFull = path.join(
        tmp,
        `p1_image_e2e_inpaint_full_${Date.now().toString(36)}.png`
      );
      const resultFull = await harness.executeCustomTool(
        'p1_image',
        {
          action: 'inpaint',
          ...baseArgs(),
          prompt,
          imagePath: sourceImagePath,
          maskPath: maskFull,
          outputPath: outputPathFull,
          steps: 4,
          guidance: 2.5,
          maxSide: 512,
          seed: 1337,
          timeoutMs: 600_000,
        },
        agentId,
        { sessionId: `p1-image-inpaint-full-${Date.now().toString(36)}`, timeout: 620_000 }
      );

      if (!resultFull.success) {
        console.log('inpaint(full) failed:', resultFull);
      }
      expect(resultFull.success).toBe(true);
      const dataFull = extractToolData(harness, resultFull);
      const fullPath = dataFull?.outputPath || outputPathFull;
      expect(typeof fullPath).toBe('string');
      expect(fs.existsSync(fullPath)).toBe(true);
      expect(fs.statSync(fullPath).size).toBeGreaterThan(1024);
      expect(typeof dataFull?.elapsedSec).toBe('number');
      console.log(`inpaint(full) elapsedSec=${dataFull.elapsedSec} output=${fullPath}`);

      maybeOpenFiles([broadPath, fullPath]);
    },
    TEST_TIMEOUT_MS
  );

  (RUN_UPSCALE ? it : it.skip)(
    'upscales source image via Comfy image scale flow',
    async () => {
      if (!serverAvailable || !agentId) return;
      if (!fs.existsSync(sourceImagePath)) {
        throw new Error(`Source image not found: ${sourceImagePath}`);
      }

      const outputPath = path.join(
        os.tmpdir(),
        `p1_image_e2e_upscale_${Date.now().toString(36)}.png`
      );
      const result = await harness.executeCustomTool(
        'p1_image',
        {
          action: 'upscale',
          ...baseArgs(),
          imagePath: sourceImagePath,
          outputPath,
          width: 1536,
          height: 1024,
          timeoutMs: 300_000,
        },
        agentId,
        { sessionId: `p1-image-upscale-${Date.now().toString(36)}`, timeout: 320_000 }
      );

      expect(result.success).toBe(true);
      const data = extractToolData(harness, result);
      const generatedPath = data?.outputPath || outputPath;
      expect(typeof generatedPath).toBe('string');
      expect(fs.existsSync(generatedPath)).toBe(true);
      expect(fs.statSync(generatedPath).size).toBeGreaterThan(1024);
      expect(typeof data?.elapsedSec).toBe('number');
    },
    TEST_TIMEOUT_MS
  );
});
