import os from 'os';
import path from 'path';

import sharp from 'sharp';

import {
  executeComfyPrompt,
  stageComfyImageInput,
} from '../src/services/tool/first-party-providers/image/comfy-prompt';
import { buildFlux2InpaintWorkflow } from '../src/services/tool/first-party-providers/image/tools/workflows';

async function assertNotBlack(p: string): Promise<void> {
  const stats = await sharp(p).stats();
  const max = Math.max(...stats.channels.map(c => c.max ?? 0));
  if (!(Number.isFinite(max) && max > 0)) {
    throw new Error(`Image appears all-black: ${p}`);
  }
}

async function main(): Promise<void> {
  const comfyRoot = path.join(
    os.homedir(),
    'Library',
    'Application Support',
    'Aglit AI (Dev)',
    'comfyui-e2e'
  );
  const port = Number(process.env.P1_IMAGE_PORT || 8190);

  const baseImagePath = process.env.P1_IMAGE_BASE_IMAGE;
  if (!baseImagePath) {
    throw new Error('Set P1_IMAGE_BASE_IMAGE to an existing PNG path.');
  }

  const meta = await sharp(path.resolve(baseImagePath)).metadata();
  const width = meta.width ?? 0;
  const height = meta.height ?? 0;
  if (!width || !height) {
    throw new Error(`Unable to read base image dimensions: ${baseImagePath}`);
  }

  const steps = Number(process.env.P1_IMAGE_STEPS || 4);
  const guidance = Number(process.env.P1_IMAGE_GUIDANCE || 2.5);
  const seed = Number(process.env.P1_IMAGE_SEED || Math.floor(Math.random() * 0x7fffffff));

  const promptEdit =
    process.env.P1_IMAGE_PROMPT_EDIT ||
    'preserve scene, lighting, and pose; change the ENTIRE cat (including ears, paws/feet, and tail) to realistic black fur; keep background unchanged';

  const outInpaint = path.join(
    os.tmpdir(),
    `p1_image_quick_inpaint_fullcat_${Date.now().toString(36)}.png`
  );

  // Big mask covering the full cat area (approx): union of a tall body ellipse + a top ellipse for ears/head + right ellipse for tail.
  const maskPath = path.join(
    os.tmpdir(),
    `p1_image_quick_mask_fullcat_${Date.now().toString(36)}.png`
  );
  const svg = `
    <svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">
      <rect width="100%" height="100%" fill="black" />
      <!-- body -->
      <ellipse cx="${Math.round(width * 0.48)}" cy="${Math.round(height * 0.6)}"
        rx="${Math.round(width * 0.34)}" ry="${Math.round(height * 0.48)}" fill="white" />
      <!-- head/ears -->
      <ellipse cx="${Math.round(width * 0.46)}" cy="${Math.round(height * 0.3)}"
        rx="${Math.round(width * 0.22)}" ry="${Math.round(height * 0.22)}" fill="white" />
      <!-- tail (rough) -->
      <ellipse cx="${Math.round(width * 0.75)}" cy="${Math.round(height * 0.62)}"
        rx="${Math.round(width * 0.18)}" ry="${Math.round(height * 0.26)}" fill="white" />
    </svg>
  `;
  await sharp(Buffer.from(svg)).png().toFile(maskPath);

  const imageName = stageComfyImageInput({
    comfyRoot,
    imagePath: baseImagePath,
    prefix: 'p1_image_fullcat_source',
  });
  const maskName = stageComfyImageInput({
    comfyRoot,
    imagePath: maskPath,
    prefix: 'p1_image_fullcat_mask',
  });

  const wfInpaint = buildFlux2InpaintWorkflow({
    prompt: promptEdit,
    imageName,
    maskName,
    width,
    height,
    steps,
    guidance,
    seed,
    filenamePrefix: 'p1_image_quick_inpaint_fullcat',
  });

  const inp = await executeComfyPrompt({
    comfyRoot,
    port,
    prompt: wfInpaint.prompt,
    outputNodeId: wfInpaint.outputNodeId,
    timeoutMs: undefined,
    outputPath: outInpaint,
    defaultOutputBaseName: `p1_image_quick_inpaint_fullcat_${Date.now()}`,
  });

  console.log(`[fullcat] inpaint elapsedSec=${inp.elapsedSec} output=${inp.outputPath}`);
  await assertNotBlack(inp.outputPath);

  const { spawn } = await import('child_process');
  spawn('open', [path.resolve(baseImagePath)], { stdio: 'ignore', detached: true }).unref();
  spawn('open', [inp.outputPath], { stdio: 'ignore', detached: true }).unref();
}

main().catch(err => {
  console.error(String(err?.stack || err));
  process.exitCode = 1;
});
