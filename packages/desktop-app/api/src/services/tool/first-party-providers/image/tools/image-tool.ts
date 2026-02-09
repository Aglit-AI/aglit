import * as path from 'path';
import type { CallToolResult } from '@aglit-ai/types';
import type { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseTool } from '../../base-tool';
import { compositeEditedWithMask } from './mask-composite';
import {
  asNumber,
  asOptionalNumber,
  asString,
  ensureFileExists,
  randomSeed,
  withDefaultQuality,
} from './image-tool-utils';
import {
  ensureMfluxInstalled,
  getMfluxWorkerStatus,
  runMfluxEditFlux2,
  runMfluxGenerateFlux2,
  runMfluxUpscaleSeedvr2,
} from '../mflux-runtime';
import { buildMfluxLoadResponse, buildMfluxUnloadResponse } from './image-tool-mflux-control';

type ImageAction = 'status' | 'load' | 'unload' | 'generate' | 'inpaint' | 'upscale';

type ImageBackend = 'mflux';

const DEFAULT_MFLUX_WIDTH = 256;
const DEFAULT_MFLUX_HEIGHT = 384;
const DEFAULT_MFLUX_STEPS = process.platform === 'darwin' ? 2 : 4;
const DEFAULT_MFLUX_QUANTIZE = 8;

const supportsMflux = (): boolean => process.platform === 'darwin' && process.arch === 'arm64';

const normalizeAction = (value: unknown): ImageAction => {
  const action = (asString(value) || 'status') as ImageAction;
  const allowed: ImageAction[] = ['status', 'load', 'unload', 'generate', 'inpaint', 'upscale'];
  if (!allowed.includes(action)) {
    throw new Error(`Unsupported image action: ${action}`);
  }
  return action;
};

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

  private async handleStatus(args: Record<string, any>): Promise<CallToolResult> {
    const backend: ImageBackend = 'mflux';
    const mfluxWorker = getMfluxWorkerStatus();
    const supported = supportsMflux();
    return this.createSuccessResult(
      {
        success: true,
        action: 'status',
        backend,
        supported,
        mfluxWorker,
        recommendations: supportsMflux()
          ? {
              macos: {
                steps: 2,
                width: 256,
                height: 384,
                quantize: 8,
                note: 'Prefer small images + 2 steps, then upscale if needed.',
              },
            }
          : undefined,
      },
      'system',
      supportsMflux()
        ? 'Image backend ready (mflux/MLX). Tip: use 2 steps + small size, then upscale.'
        : 'p1_image is currently supported only on macOS Apple Silicon (mflux/MLX).'
    );
  }

  private async handleLoad(args: Record<string, any>): Promise<CallToolResult> {
    if (!supportsMflux()) {
      throw new Error('load is only supported on macOS Apple Silicon (mflux/MLX).');
    }
    const response = await buildMfluxLoadResponse({
      args,
      defaultQuantize: DEFAULT_MFLUX_QUANTIZE,
    });
    return this.createSuccessResult(response.data, 'system', response.message);
  }

  private async handleUnload(args: Record<string, any>): Promise<CallToolResult> {
    if (!supportsMflux()) {
      return this.createSuccessResult(
        { success: true, action: 'unload', stopped: true },
        'system',
        'No mflux worker running (non-mac platform).'
      );
    }
    const response = await buildMfluxUnloadResponse({ args });
    return this.createSuccessResult(response.data, 'system', response.message);
  }

  private async handleGenerate(args: Record<string, any>): Promise<CallToolResult> {
    if (!supportsMflux()) {
      throw new Error('p1_image is currently supported only on macOS Apple Silicon (mflux/MLX).');
    }

    const prompt = asString(args.prompt);
    if (!prompt) {
      throw new Error('generate requires prompt.');
    }
    const effectivePrompt = withDefaultQuality(prompt);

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

  private async handleInpaint(args: Record<string, any>): Promise<CallToolResult> {
    if (!supportsMflux()) {
      throw new Error('p1_image is currently supported only on macOS Apple Silicon (mflux/MLX).');
    }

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

  private async handleUpscale(args: Record<string, any>): Promise<CallToolResult> {
    if (!supportsMflux()) {
      throw new Error('p1_image is currently supported only on macOS Apple Silicon (mflux/MLX).');
    }

    const imagePath = asString(args.imagePath);
    if (!imagePath) {
      throw new Error('upscale requires imagePath.');
    }

    ensureFileExists(imagePath, 'upscale imagePath');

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
}
