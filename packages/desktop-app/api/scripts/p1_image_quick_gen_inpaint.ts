import os from 'os';
import path from 'path';

import sharp from 'sharp';

import {
  executeComfyPrompt,
  stageComfyImageInput,
} from '../src/services/tool/first-party-providers/image/comfy-prompt';
import {
  buildFlux2GenerateWorkflow,
  buildFlux2InpaintWorkflow,
} from '../src/services/tool/first-party-providers/image/tools/workflows';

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
  const port = 8190;

  // Keep this modest to avoid unified-memory blowups.
  const width = 384;
  const height = 256;
  const stepsGen = 4;
  const stepsInpaint = 3;
  const guidance = 2.5;

  const promptGen =
    'a photorealistic orange tabby cat sitting on white steps, high quality, sharp focus, detailed fur';
  const promptEdit =
    'preserve scene, lighting, and pose; change ONLY the cat fur color to realistic black fur, keep background unchanged';

  const outGen = path.join(os.tmpdir(), `p1_image_quick_gen_${Date.now().toString(36)}.png`);
  const outInpaint = path.join(
    os.tmpdir(),
    `p1_image_quick_inpaint_${Date.now().toString(36)}.png`
  );

  const seed = Math.floor(Math.random() * 0x7fffffff);

  const wfGen = buildFlux2GenerateWorkflow({
    prompt: promptGen,
    width,
    height,
    steps: stepsGen,
    guidance,
    seed,
    filenamePrefix: 'p1_image_quick_generate',
  });

  const gen = await executeComfyPrompt({
    comfyRoot,
    port,
    prompt: wfGen.prompt,
    outputNodeId: wfGen.outputNodeId,
    timeoutMs: undefined,
    outputPath: outGen,
    defaultOutputBaseName: `p1_image_quick_generate_${Date.now()}`,
  });
  console.log(`[quick] generate elapsedSec=${gen.elapsedSec} output=${gen.outputPath}`);
  await assertNotBlack(gen.outputPath);

  // Center mask (roughly cat area). White=edit, black=preserve.
  const maskPath = path.join(os.tmpdir(), `p1_image_quick_mask_${Date.now().toString(36)}.png`);
  const svg = `
    <svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">
      <rect width="100%" height="100%" fill="black" />
      <ellipse cx="${Math.round(width * 0.5)}" cy="${Math.round(height * 0.55)}"
        rx="${Math.round(width * 0.22)}" ry="${Math.round(height * 0.33)}"
        fill="white" />
    </svg>
  `;
  await sharp(Buffer.from(svg)).png().toFile(maskPath);

  const imageName = stageComfyImageInput({
    comfyRoot,
    imagePath: gen.outputPath,
    prefix: 'p1_image_quick_source',
  });
  const maskName = stageComfyImageInput({
    comfyRoot,
    imagePath: maskPath,
    prefix: 'p1_image_quick_mask',
  });

  const wfInpaint = buildFlux2InpaintWorkflow({
    prompt: promptEdit,
    imageName,
    maskName,
    width,
    height,
    steps: stepsInpaint,
    guidance,
    seed: seed + 1,
    filenamePrefix: 'p1_image_quick_inpaint',
  });

  const inp = await executeComfyPrompt({
    comfyRoot,
    port,
    prompt: wfInpaint.prompt,
    outputNodeId: wfInpaint.outputNodeId,
    timeoutMs: undefined,
    outputPath: outInpaint,
    defaultOutputBaseName: `p1_image_quick_inpaint_${Date.now()}`,
  });
  console.log(`[quick] inpaint elapsedSec=${inp.elapsedSec} output=${inp.outputPath}`);
  await assertNotBlack(inp.outputPath);

  // Open both for visual inspection.
  const { spawn } = await import('child_process');
  spawn('open', [gen.outputPath], { stdio: 'ignore', detached: true }).unref();
  spawn('open', [inp.outputPath], { stdio: 'ignore', detached: true }).unref();
}

main().catch(err => {
  console.error(String(err?.stack || err));
  process.exitCode = 1;
});
