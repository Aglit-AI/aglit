import * as path from 'path';

import type { CallToolResult } from '@aglit-ai/types';

import type { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseTool } from '../../base-tool';
import {
  describeMissingModelHint,
  ensureComfyInstalled,
  executeComfyPrompt,
  getComfyStatus,
  resolveComfyRoot,
  resolveComfyPythonPath,
  stageComfyImageInput,
  startComfyServer,
  stopComfyServer,
} from '../comfy-runtime';
import {
  ensureMfluxInstalled,
  getMfluxWorkerStatus,
  runMfluxEditFlux2,
  runMfluxGenerateFlux2,
  runMfluxUpscaleSeedvr2,
} from '../mflux-runtime';
import { buildMfluxLoadResponse, buildMfluxUnloadResponse } from './image-tool-mflux-control';
import {
  buildFlux2GenerateWorkflow,
  buildFlux2InpaintWorkflow,
  buildFluxFillInpaintWorkflow,
  buildImageScaleWorkflow,
} from './workflows';
import { compositeEditedWithMask } from './mask-composite';
import {
  asNumber,
  asOptionalNumber,
  asString,
  ensureFileExists,
  randomSeed,
  withDefaultQuality,
} from './image-tool-utils';

type ImageAction = 'status' | 'load' | 'unload' | 'generate' | 'inpaint' | 'upscale';

type ImageBackend = 'mflux' | 'comfyui';

const DEFAULT_MFLUX_WIDTH = 256;
const DEFAULT_MFLUX_HEIGHT = 384;
const DEFAULT_MFLUX_STEPS = process.platform === 'darwin' ? 2 : 4;
const DEFAULT_MFLUX_QUANTIZE = 8;

const DEFAULT_COMFY_PORT = 8188;
const DEFAULT_COMFY_STARTUP_TIMEOUT_MS = 120000;

const DEFAULT_COMFY_GENERATE_WIDTH = 1024;
const DEFAULT_COMFY_GENERATE_HEIGHT = 640;
const DEFAULT_COMFY_GENERATE_STEPS = 6;
const DEFAULT_COMFY_GENERATE_GUIDANCE = 2.5;

const DEFAULT_COMFY_INPAINT_STEPS = 4;
const DEFAULT_COMFY_INPAINT_GUIDANCE = 2.5;
const DEFAULT_COMFY_INPAINT_MAX_SIDE = 512;

const supportsMflux = (): boolean => process.platform === 'darwin' && process.arch === 'arm64';

const normalizeAction = (value: unknown): ImageAction => {
  const action = (asString(value) || 'status') as ImageAction;
  const allowed: ImageAction[] = ['status', 'load', 'unload', 'generate', 'inpaint', 'upscale'];
  if (!allowed.includes(action)) {
    throw new Error(`Unsupported image action: ${action}`);
  }
  return action;
};

const roundTo16 = (value: number): number => Math.max(256, Math.round(value / 16) * 16);

export class ImageTool extends BaseTool {
  get id(): string {
    return 'p1_image';
  }

  get name(): string {
    return 'p1_image';
  }

  get shortDescription(): string {
    return 'Local FLUX2 image generation, editing (mask-based), and upscaling';
  }

  get categories(): string[] {
    return ['App', 'Image'];
  }

  async execute(
    args: Record<string, any>,
    _context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    const action = normalizeAction(args.action);

    try {
      switch (action) {
        case 'status':
          return await this.handleStatus(args);
        case 'load':
          return await this.handleLoad(args);
        case 'unload':
          return await this.handleUnload(args);
        case 'generate':
          return await this.handleGenerate(args);
        case 'inpaint':
          return await this.handleInpaint(args);
        case 'upscale':
          return await this.handleUpscale(args);
        default:
          return this.createErrorResult(`Unsupported p1_image action: ${action}`, {
            windowId: 'system',
          });
      }
    } catch (error) {
      return this.createErrorResult(error instanceof Error ? error.message : String(error), {
        windowId: 'system',
      });
    }
  }

  private async ensureComfyInstalledAndStarted(args: Record<string, any>): Promise<{
    comfyRoot: string;
    pythonPath: string;
    port: number;
    status: Awaited<ReturnType<typeof getComfyStatus>>;
  }> {
    const comfyRoot = resolveComfyRoot(asString(args.comfyRoot));
    const pythonPath = resolveComfyPythonPath(comfyRoot, asString(args.pythonPath));
    const port = asNumber(args.port, DEFAULT_COMFY_PORT);

    await ensureComfyInstalled({
      comfyRoot,
      pythonPath,
      forceInstallRequirements: args.forceInstallRequirements === true,
    });

    await startComfyServer({
      comfyRoot,
      pythonPath,
      port,
      headed: args.headed === true,
      startupTimeoutMs: asNumber(args.startupTimeoutMs, DEFAULT_COMFY_STARTUP_TIMEOUT_MS),
    });

    const status = await getComfyStatus({ comfyRoot, pythonPath, port });
    if (!status.healthy) {
      throw new Error(`ComfyUI is not healthy on port ${port}.`);
    }

    return { comfyRoot, pythonPath, port, status };
  }

  private async handleStatus(args: Record<string, any>): Promise<CallToolResult> {
    const mfluxSupported = supportsMflux();

    const comfyStatus = await getComfyStatus({
      comfyRoot: asString(args.comfyRoot),
      pythonPath: asString(args.pythonPath),
      port: asOptionalNumber(args.port),
    });

    return this.createSuccessResult(
      {
        success: true,
        action: 'status',
        mflux: {
          supported: mfluxSupported,
          worker: getMfluxWorkerStatus(),
        },
        comfyui: comfyStatus,
        recommendations: mfluxSupported
          ? {
              macos: {
                steps: 2,
                width: 256,
                height: 384,
                quantize: 8,
                note: 'Prefer small images + 2 steps, then upscale if needed.',
              },
            }
          : {
              windows: {
                note: 'On Windows, p1_image uses ComfyUI. Run action=load to start it, then generate/inpaint/upscale.',
              },
            },
      },
      'system',
      mfluxSupported
        ? 'mflux available (macOS Apple Silicon). ComfyUI status also included.'
        : 'mflux unavailable. Using ComfyUI on this platform.'
    );
  }

  private async handleLoad(args: Record<string, any>): Promise<CallToolResult> {
    if (supportsMflux()) {
      const response = await buildMfluxLoadResponse({
        args,
        defaultQuantize: DEFAULT_MFLUX_QUANTIZE,
      });
      return this.createSuccessResult(response.data, 'system', response.message);
    }

    const { comfyRoot, pythonPath, port, status } = await this.ensureComfyInstalledAndStarted(args);

    const missingHint = describeMissingModelHint(status);

    return this.createSuccessResult(
      {
        success: true,
        action: 'load',
        backend: 'comfyui' satisfies ImageBackend,
        comfyRoot,
        pythonPath,
        port,
        status,
        ...(missingHint ? { message: missingHint } : {}),
      },
      'system',
      missingHint
        ? `ComfyUI started on http://127.0.0.1:${port}. ${missingHint}`
        : `ComfyUI started on http://127.0.0.1:${port}.`
    );
  }

  private async handleUnload(args: Record<string, any>): Promise<CallToolResult> {
    if (supportsMflux()) {
      const response = await buildMfluxUnloadResponse({ args });
      return this.createSuccessResult(response.data, 'system', response.message);
    }

    const port = asNumber(args.port, DEFAULT_COMFY_PORT);
    const pid = asOptionalNumber(args.pid);
    const stop = await stopComfyServer({ port, pid });
    const status = await getComfyStatus({ port });

    return this.createSuccessResult(
      {
        success: true,
        action: 'unload',
        backend: 'comfyui' satisfies ImageBackend,
        stop,
        status,
      },
      'system',
      stop.stopped
        ? `Stopped ComfyUI on port ${port}.`
        : `No running ComfyUI found on port ${port}.`
    );
  }

  private async handleGenerate(args: Record<string, any>): Promise<CallToolResult> {
    const prompt = asString(args.prompt);
    if (!prompt) {
      throw new Error('generate requires prompt.');
    }
    const effectivePrompt = withDefaultQuality(prompt);

    if (supportsMflux()) {
      const backend: ImageBackend = 'mflux';
      const install = await ensureMfluxInstalled();
      const width = Math.max(256, asNumber(args.width, DEFAULT_MFLUX_WIDTH));
      const height = Math.max(256, asNumber(args.height, DEFAULT_MFLUX_HEIGHT));
      const steps = Math.max(1, asNumber(args.steps, DEFAULT_MFLUX_STEPS));
      const seed = asNumber(args.seed, randomSeed());
      const outputPath = asString(args.outputPath);
      const quantize = asOptionalNumber(args.quantize) ?? DEFAULT_MFLUX_QUANTIZE;

      const result = await runMfluxGenerateFlux2({
        mfluxRoot: install.mfluxRoot,
        prompt: effectivePrompt,
        steps,
        width,
        height,
        seed,
        outputPath,
        quantize,
      });

      return this.createSuccessResult(
        {
          success: true,
          action: 'generate',
          backend,
          seed,
          steps,
          width,
          height,
          prompt: effectivePrompt,
          elapsedSec: result.elapsedSec,
          outputPath: result.outputPath,
        },
        'system',
        `Generated image with MFLUX (FLUX2) in ${result.elapsedSec}s: ${result.outputPath}`
      );
    }

    const { comfyRoot, pythonPath, port, status } = await this.ensureComfyInstalledAndStarted(args);

    if (!status.models.flux2Klein4b) {
      throw new Error(
        describeMissingModelHint(status) ||
          'Missing FLUX2 model files required for generate action.'
      );
    }

    const width = Math.max(256, asNumber(args.width, DEFAULT_COMFY_GENERATE_WIDTH));
    const height = Math.max(256, asNumber(args.height, DEFAULT_COMFY_GENERATE_HEIGHT));
    const steps = Math.max(1, asNumber(args.steps, DEFAULT_COMFY_GENERATE_STEPS));
    const guidance = asNumber(args.guidance, DEFAULT_COMFY_GENERATE_GUIDANCE);
    const seed = asNumber(args.seed, randomSeed());
    const filenamePrefix = asString(args.filenamePrefix) || 'p1_image_flux2_generate';

    let imageName: string | undefined;
    const imagePath = asString(args.imagePath);
    if (imagePath) {
      ensureFileExists(imagePath, 'generate imagePath');
      imageName = stageComfyImageInput({
        comfyRoot,
        imagePath,
        prefix: 'p1_image_reference',
      });
    }

    const workflow = buildFlux2GenerateWorkflow({
      prompt: effectivePrompt,
      imageName,
      width,
      height,
      steps,
      guidance,
      seed,
      filenamePrefix,
    });

    const result = await executeComfyPrompt({
      comfyRoot,
      port,
      prompt: workflow.prompt,
      outputNodeId: workflow.outputNodeId,
      timeoutMs: asNumber(args.timeoutMs, 300000),
      outputPath: asString(args.outputPath),
      defaultOutputBaseName: `${filenamePrefix}_${Date.now()}`,
    });

    return this.createSuccessResult(
      {
        success: true,
        action: 'generate',
        backend: 'comfyui' satisfies ImageBackend,
        comfyRoot,
        pythonPath,
        port,
        seed,
        steps,
        guidance,
        width,
        height,
        prompt: effectivePrompt,
        referenceImagePath: imagePath,
        promptId: result.promptId,
        elapsedSec: result.elapsedSec,
        outputPath: result.outputPath,
      },
      'system',
      `Generated image with ComfyUI (FLUX2) in ${result.elapsedSec}s: ${result.outputPath}`
    );
  }

  private async handleInpaint(args: Record<string, any>): Promise<CallToolResult> {
    const prompt = asString(args.prompt);
    if (!prompt) {
      throw new Error('inpaint requires prompt.');
    }
    const effectivePrompt = withDefaultQuality(prompt);

    const imagePath = asString(args.imagePath);
    const maskPath = asString(args.maskPath);
    if (!imagePath) {
      throw new Error('inpaint requires imagePath.');
    }
    if (!maskPath) {
      throw new Error('inpaint requires maskPath.');
    }

    ensureFileExists(imagePath, 'inpaint imagePath');
    ensureFileExists(maskPath, 'inpaint maskPath');

    if (supportsMflux()) {
      const backend: ImageBackend = 'mflux';
      const install = await ensureMfluxInstalled();
      const steps = Math.max(1, asNumber(args.steps, DEFAULT_MFLUX_STEPS));
      const seed = asNumber(args.seed, randomSeed());
      const outputPath =
        asString(args.outputPath) ||
        path.join(process.cwd(), `p1_image_mflux_inpaint_${Date.now()}.png`);
      const quantize = asOptionalNumber(args.quantize) ?? DEFAULT_MFLUX_QUANTIZE;
      const maskFeatherPx = asOptionalNumber(args.maskFeatherPx ?? args.mask_feather_px);
      const maskThreshold = asOptionalNumber(args.maskThreshold ?? args.mask_threshold);

      // First run an image-conditioned edit with Flux2, then composite the edited
      // result into the original using the provided mask.
      const edited = await runMfluxEditFlux2({
        mfluxRoot: install.mfluxRoot,
        prompt: effectivePrompt,
        imagePaths: [path.resolve(imagePath)],
        steps,
        seed,
        quantize,
      });

      const startComposite = Date.now();
      await compositeEditedWithMask({
        sourcePath: imagePath,
        editedPath: edited.outputPath,
        maskPath,
        outputPath,
        maskFeatherPx,
        maskThreshold,
      });
      const compositeSec = (Date.now() - startComposite) / 1000;

      return this.createSuccessResult(
        {
          success: true,
          action: 'inpaint',
          backend,
          seed,
          steps,
          prompt: effectivePrompt,
          imagePath,
          maskPath,
          elapsedSec: edited.elapsedSec + compositeSec,
          outputPath,
          details: {
            editedOutputPath: edited.outputPath,
            editElapsedSec: edited.elapsedSec,
            compositeElapsedSec: compositeSec,
          },
        },
        'system',
        `Edited+masked image with MFLUX (FLUX2) in ${(edited.elapsedSec + compositeSec).toFixed(
          2
        )}s: ${outputPath}`
      );
    }

    const useFluxFill = args.useFluxFill === true;

    const { comfyRoot, pythonPath, port, status } = await this.ensureComfyInstalledAndStarted(args);

    if (useFluxFill) {
      if (!status.models.fluxFillDev) {
        throw new Error(
          describeMissingModelHint(status) ||
            'Missing FLUX Fill model files required for inpaint action.'
        );
      }
    } else if (!status.models.flux2Klein4b) {
      throw new Error(
        describeMissingModelHint(status) || 'Missing FLUX2 model files required for inpaint action.'
      );
    }

    const stagedImageName = stageComfyImageInput({
      comfyRoot,
      imagePath,
      prefix: 'p1_image_inpaint_source',
    });
    const stagedMaskName = stageComfyImageInput({
      comfyRoot,
      imagePath: maskPath,
      prefix: 'p1_image_inpaint_mask',
    });

    const steps = Math.max(1, asNumber(args.steps, DEFAULT_COMFY_INPAINT_STEPS));
    const guidance = asNumber(args.guidance, DEFAULT_COMFY_INPAINT_GUIDANCE);
    const seed = asNumber(args.seed, randomSeed());
    const filenamePrefix =
      asString(args.filenamePrefix) ||
      (useFluxFill ? 'p1_image_flux_fill_inpaint' : 'p1_image_flux2_inpaint');

    const workflow = await (async () => {
      if (useFluxFill) {
        return buildFluxFillInpaintWorkflow({
          prompt: effectivePrompt,
          imageName: stagedImageName,
          maskName: stagedMaskName,
          steps,
          guidance,
          seed,
          filenamePrefix,
        });
      }

      const requestedWidth = asOptionalNumber(args.width);
      const requestedHeight = asOptionalNumber(args.height);
      const maxSide = Math.max(256, asNumber(args.maxSide, DEFAULT_COMFY_INPAINT_MAX_SIDE));

      const sharp = require('sharp');
      const meta = await sharp(path.resolve(imagePath)).metadata();
      const sourceWidth = Number.isFinite(meta?.width) ? meta.width : undefined;
      const sourceHeight = Number.isFinite(meta?.height) ? meta.height : undefined;

      const [targetWidth, targetHeight] = (() => {
        if (requestedWidth && requestedHeight) {
          return [roundTo16(requestedWidth), roundTo16(requestedHeight)];
        }
        if (sourceWidth && sourceHeight) {
          const scale = Math.min(1, maxSide / Math.max(sourceWidth, sourceHeight));
          return [roundTo16(sourceWidth * scale), roundTo16(sourceHeight * scale)];
        }
        return [512, 512];
      })();

      return buildFlux2InpaintWorkflow({
        prompt: effectivePrompt,
        imageName: stagedImageName,
        maskName: stagedMaskName,
        width: targetWidth,
        height: targetHeight,
        steps,
        guidance,
        seed,
        filenamePrefix,
      });
    })();

    const result = await executeComfyPrompt({
      comfyRoot,
      port,
      prompt: workflow.prompt,
      outputNodeId: workflow.outputNodeId,
      timeoutMs: asNumber(args.timeoutMs, 300000),
      outputPath: asString(args.outputPath),
      defaultOutputBaseName: `${filenamePrefix}_${Date.now()}`,
    });

    return this.createSuccessResult(
      {
        success: true,
        action: 'inpaint',
        backend: 'comfyui' satisfies ImageBackend,
        comfyRoot,
        pythonPath,
        port,
        seed,
        steps,
        guidance,
        prompt: effectivePrompt,
        imagePath,
        maskPath,
        promptId: result.promptId,
        elapsedSec: result.elapsedSec,
        outputPath: result.outputPath,
        useFluxFill,
      },
      'system',
      useFluxFill
        ? `Inpainted image with ComfyUI (FLUX Fill) in ${result.elapsedSec}s: ${result.outputPath}`
        : `Inpainted image with ComfyUI (FLUX2) in ${result.elapsedSec}s: ${result.outputPath}`
    );
  }

  private async handleUpscale(args: Record<string, any>): Promise<CallToolResult> {
    const imagePath = asString(args.imagePath);
    if (!imagePath) {
      throw new Error('upscale requires imagePath.');
    }

    ensureFileExists(imagePath, 'upscale imagePath');

    if (supportsMflux()) {
      const backend: ImageBackend = 'mflux';
      const install = await ensureMfluxInstalled();
      const outputPath = asString(args.outputPath);
      const resolution = asString(args.resolution) || '2x';
      const softness = asOptionalNumber(args.softness);
      const seed = asOptionalNumber(args.seed);
      const quantize = asOptionalNumber(args.quantize);
      const lowRam = args.lowRam === true || args.low_ram === true;

      const result = await runMfluxUpscaleSeedvr2({
        mfluxRoot: install.mfluxRoot,
        imagePath,
        outputPath,
        resolution,
        softness: typeof softness === 'number' ? softness : undefined,
        seed: typeof seed === 'number' ? seed : undefined,
        quantize: typeof quantize === 'number' ? quantize : undefined,
        lowRam,
      });

      return this.createSuccessResult(
        {
          success: true,
          action: 'upscale',
          backend,
          imagePath,
          resolution,
          softness: typeof softness === 'number' ? softness : undefined,
          seed: typeof seed === 'number' ? seed : undefined,
          quantize: typeof quantize === 'number' ? quantize : undefined,
          lowRam,
          elapsedSec: result.elapsedSec,
          outputPath: result.outputPath,
        },
        'system',
        `Upscaled image with MFLUX (SeedVR2) in ${result.elapsedSec}s: ${result.outputPath}`
      );
    }

    const { comfyRoot, pythonPath, port, status } = await this.ensureComfyInstalledAndStarted(args);

    if (!status.models.flux2Klein4b) {
      throw new Error(
        describeMissingModelHint(status) || 'Missing FLUX2 model files required for upscale action.'
      );
    }

    const requestedWidth = asOptionalNumber(args.width);
    const requestedHeight = asOptionalNumber(args.height);

    const parse2x = (raw?: string): number | null => {
      if (!raw) return null;
      const match = raw.trim().match(/^([0-9]+(?:\.[0-9]+)?)x$/i);
      if (!match) return null;
      const n = Number(match[1]);
      return Number.isFinite(n) && n > 0 ? n : null;
    };

    const scale = parse2x(asString(args.resolution));

    const [width, height] = await (async (): Promise<[number, number]> => {
      if (requestedWidth && requestedHeight) {
        return [roundTo16(requestedWidth), roundTo16(requestedHeight)];
      }

      if (scale) {
        const sharp = require('sharp');
        const meta = await sharp(path.resolve(imagePath)).metadata();
        const sourceWidth = Number.isFinite(meta?.width) ? meta.width : undefined;
        const sourceHeight = Number.isFinite(meta?.height) ? meta.height : undefined;
        if (sourceWidth && sourceHeight) {
          return [roundTo16(sourceWidth * scale), roundTo16(sourceHeight * scale)];
        }
      }

      throw new Error(
        'upscale on this platform uses ComfyUI and requires width+height or resolution like "2x".'
      );
    })();

    const stagedImageName = stageComfyImageInput({
      comfyRoot,
      imagePath,
      prefix: 'p1_image_upscale_source',
    });

    const filenamePrefix = asString(args.filenamePrefix) || 'p1_image_upscale';
    const workflow = buildImageScaleWorkflow({
      imageName: stagedImageName,
      width,
      height,
      filenamePrefix,
    });

    const result = await executeComfyPrompt({
      comfyRoot,
      port,
      prompt: workflow.prompt,
      outputNodeId: workflow.outputNodeId,
      timeoutMs: asNumber(args.timeoutMs, 180000),
      outputPath: asString(args.outputPath),
      defaultOutputBaseName: `${filenamePrefix}_${Date.now()}`,
    });

    return this.createSuccessResult(
      {
        success: true,
        action: 'upscale',
        backend: 'comfyui' satisfies ImageBackend,
        comfyRoot,
        pythonPath,
        port,
        width,
        height,
        imagePath,
        promptId: result.promptId,
        elapsedSec: result.elapsedSec,
        outputPath: result.outputPath,
      },
      'system',
      `Upscaled image with ComfyUI in ${result.elapsedSec}s: ${result.outputPath}`
    );
  }
}
