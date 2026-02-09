import * as fs from 'fs';
import * as path from 'path';
import type { CallToolResult } from '@aglit-ai/types';
import type { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseTool } from '../../base-tool';
import { compositeEditedWithMask } from './mask-composite';
import {
  asBackend,
  asNumber,
  asOptionalNumber,
  asString,
  assertMacMemorySafeForFlux2,
  ensureFileExists,
  randomSeed,
  withDefaultQuality,
} from './image-tool-utils';
import {
  describeMissingModelHint,
  ensureComfyInstalled,
  executeComfyPrompt,
  getComfyStatus,
  openComfyUi,
  resolveComfyRoot,
  resolveComfyPythonPath,
  stageComfyImageInput,
  startComfyServer,
  stopComfyServer,
} from '../comfy-runtime';
import {
  ensureMfluxInstalled,
  getMfluxWorkerStatus,
  loadMfluxWorkerModels,
  runMfluxEditFlux2,
  runMfluxGenerateFlux2,
  runMfluxUpscaleSeedvr2,
  unloadMfluxWorker,
} from '../mflux-runtime';
import { buildMfluxLoadResponse, buildMfluxUnloadResponse } from './image-tool-mflux-control';
import {
  buildFlux2GenerateWorkflow,
  buildFlux2InpaintWorkflow,
  buildFluxFillInpaintWorkflow,
  buildImageScaleWorkflow,
} from './workflows';

type ImageAction =
  | 'install'
  | 'status'
  | 'start'
  | 'open_ui'
  | 'stop'
  | 'load'
  | 'unload'
  | 'generate'
  | 'inpaint'
  | 'upscale';

const DEFAULT_PORT = 8188;
const DEFAULT_GENERATE_WIDTH = 1024;
const DEFAULT_GENERATE_HEIGHT = 640;
const DEFAULT_INPAINT_STEPS = 4;
const DEFAULT_INPAINT_GUIDANCE = 2.5;
const DEFAULT_INPAINT_MAX_SIDE = 512;
const DEFAULT_GENERATE_STEPS = 6;
const DEFAULT_GENERATE_GUIDANCE = 2.5;
const DEFAULT_MFLUX_WIDTH = 768;
const DEFAULT_MFLUX_HEIGHT = 512;
const DEFAULT_MFLUX_STEPS = 4;
const DEFAULT_MFLUX_QUANTIZE = 8;

const normalizeAction = (value: unknown): ImageAction => {
  const action = (asString(value) || 'status') as ImageAction;
  const allowed: ImageAction[] = [
    'install',
    'status',
    'start',
    'open_ui',
    'stop',
    'load',
    'unload',
    'generate',
    'inpaint',
    'upscale',
  ];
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
    return 'Install and run local ComfyUI image generation/inpainting workflows';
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
        case 'install':
          return await this.handleInstall(args);
        case 'status':
          return await this.handleStatus(args);
        case 'start':
          return await this.handleStart(args, false);
        case 'open_ui':
          return await this.handleStart(args, true);
        case 'stop':
          return await this.handleStop(args);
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

  private async ensureInstalledAndStarted(
    args: Record<string, any>,
    headed = false
  ): Promise<{
    comfyRoot: string;
    pythonPath: string;
    port: number;
    status: Awaited<ReturnType<typeof getComfyStatus>>;
  }> {
    const comfyRoot = resolveComfyRoot(asString(args.comfyRoot));
    const pythonPath = resolveComfyPythonPath(comfyRoot, asString(args.pythonPath));
    const requestedPort = asOptionalNumber(args.port);

    await ensureComfyInstalled({
      comfyRoot,
      pythonPath,
      forceInstallRequirements: args.forceInstallRequirements === true,
    });

    const started = await startComfyServer({
      comfyRoot,
      pythonPath,
      ...(requestedPort ? { port: requestedPort } : {}),
      headed,
      startupTimeoutMs: asNumber(args.startupTimeoutMs, 120000),
    });

    const status = await getComfyStatus({ comfyRoot, pythonPath, port: started.port });
    if (!status.healthy) {
      throw new Error(`ComfyUI is not healthy on port ${status.port}.`);
    }

    return {
      comfyRoot,
      pythonPath,
      port: status.port,
      status,
    };
  }

  private async handleInstall(args: Record<string, any>): Promise<CallToolResult> {
    const comfyRoot = resolveComfyRoot(asString(args.comfyRoot));
    const pythonPath = resolveComfyPythonPath(comfyRoot, asString(args.pythonPath));

    const install = await ensureComfyInstalled({
      comfyRoot,
      pythonPath,
      forceInstallRequirements: args.forceInstallRequirements === true,
    });

    const status = await getComfyStatus({
      comfyRoot,
      pythonPath,
      port: asOptionalNumber(args.port),
    });

    const missingHint = describeMissingModelHint(status);

    return this.createSuccessResult(
      {
        success: true,
        action: 'install',
        install,
        status,
        ...(missingHint ? { message: missingHint } : {}),
      },
      'system',
      missingHint
        ? `ComfyUI installed. ${missingHint}`
        : 'ComfyUI installed and required FLUX models are present.'
    );
  }

  private async handleStatus(args: Record<string, any>): Promise<CallToolResult> {
    const status = await getComfyStatus({
      comfyRoot: asString(args.comfyRoot),
      pythonPath: asString(args.pythonPath),
      port: asOptionalNumber(args.port),
    });

    const missingHint = describeMissingModelHint(status);
    return this.createSuccessResult(
      {
        success: true,
        action: 'status',
        ...status,
        mfluxWorker: getMfluxWorkerStatus(),
        ...(missingHint ? { message: missingHint } : {}),
      },
      'system',
      missingHint ? `ComfyUI status retrieved. ${missingHint}` : 'ComfyUI status retrieved.'
    );
  }

  private async handleStart(args: Record<string, any>, headed: boolean): Promise<CallToolResult> {
    const comfyRoot = resolveComfyRoot(asString(args.comfyRoot));
    const pythonPath = resolveComfyPythonPath(comfyRoot, asString(args.pythonPath));
    const port = asOptionalNumber(args.port);

    await ensureComfyInstalled({
      comfyRoot,
      pythonPath,
      forceInstallRequirements: args.forceInstallRequirements === true,
    });

    const started = await startComfyServer({
      comfyRoot,
      pythonPath,
      port,
      headed,
      startupTimeoutMs: asNumber(args.startupTimeoutMs, 120000),
    });

    if (headed) {
      openComfyUi(started.port);
    }

    const status = await getComfyStatus({ comfyRoot, pythonPath, port: started.port });

    return this.createSuccessResult(
      {
        success: true,
        action: headed ? 'open_ui' : 'start',
        ...started,
        status,
      },
      'system',
      headed
        ? `ComfyUI is running and UI opened on http://127.0.0.1:${status.port}`
        : `ComfyUI is running on http://127.0.0.1:${status.port}`
    );
  }

  private async handleStop(args: Record<string, any>): Promise<CallToolResult> {
    const port = asOptionalNumber(args.port);
    const stop = await stopComfyServer({
      port,
      pid: asOptionalNumber(args.pid),
    });

    const status = await getComfyStatus({ port });

    return this.createSuccessResult(
      {
        success: true,
        action: 'stop',
        ...stop,
        status,
      },
      'system',
      stop.stopped
        ? `Stopped ComfyUI on port ${port}.`
        : `No running ComfyUI instance found on port ${port}.`
    );
  }

  private async handleLoad(args: Record<string, any>): Promise<CallToolResult> {
    const response = await buildMfluxLoadResponse({
      args,
      defaultQuantize: DEFAULT_MFLUX_QUANTIZE,
    });
    return this.createSuccessResult(response.data, 'system', response.message);
  }

  private async handleUnload(args: Record<string, any>): Promise<CallToolResult> {
    const response = await buildMfluxUnloadResponse({ args });
    return this.createSuccessResult(response.data, 'system', response.message);
  }

  private async handleGenerate(args: Record<string, any>): Promise<CallToolResult> {
    const prompt = asString(args.prompt);
    if (!prompt) {
      throw new Error('generate requires prompt.');
    }
    const effectivePrompt = withDefaultQuality(prompt);

    const backend = asBackend(args.backend);
    if (backend === 'comfy') {
      assertMacMemorySafeForFlux2(args);
    }

    if (backend === 'mflux') {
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

    const { comfyRoot, pythonPath, port, status } = await this.ensureInstalledAndStarted(
      args,
      false
    );

    if (!status.models.flux2Klein4b) {
      throw new Error(
        describeMissingModelHint(status) ||
          'Missing FLUX2 model files required for generate action.'
      );
    }

    const width = Math.max(256, asNumber(args.width, DEFAULT_GENERATE_WIDTH));
    const height = Math.max(256, asNumber(args.height, DEFAULT_GENERATE_HEIGHT));
    const steps = Math.max(1, asNumber(args.steps, DEFAULT_GENERATE_STEPS));
    const guidance = asNumber(args.guidance, DEFAULT_GENERATE_GUIDANCE);
    const seed = asNumber(args.seed, randomSeed());
    const filenamePrefix =
      asString(args.filenamePrefix) ||
      (asString(args.imagePath) ? 'p1_image_flux2_ref' : 'p1_image_flux2_generate');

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
        backend,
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
      `Generated image with FLUX2 in ${result.elapsedSec}s: ${result.outputPath}`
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

    const backend = asBackend(args.backend);
    if (backend === 'mflux') {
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

    const { comfyRoot, pythonPath, port, status } = await this.ensureInstalledAndStarted(
      args,
      false
    );

    const useFluxFill = args.useFluxFill === true;
    if (useFluxFill) {
      if (process.platform === 'darwin') {
        throw new Error(
          'FLUX Fill uses FP8 weights that are not supported by the MPS backend on macOS. ' +
            'Use FLUX2 inpaint instead (useFluxFill=false).'
        );
      }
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

    if (!useFluxFill) {
      assertMacMemorySafeForFlux2(args);
    }

    const imageName = stageComfyImageInput({
      comfyRoot,
      imagePath,
      prefix: 'p1_image_inpaint_source',
    });
    const maskName = stageComfyImageInput({
      comfyRoot,
      imagePath: maskPath,
      prefix: 'p1_image_inpaint_mask',
    });

    const steps = Math.max(1, asNumber(args.steps, DEFAULT_INPAINT_STEPS));
    const guidance = asNumber(args.guidance, DEFAULT_INPAINT_GUIDANCE);
    const seed = asNumber(args.seed, randomSeed());
    const filenamePrefix =
      asString(args.filenamePrefix) ||
      (useFluxFill ? 'p1_image_flux_fill_inpaint' : 'p1_image_flux2_inpaint');

    const workflow = await (async () => {
      if (useFluxFill) {
        return buildFluxFillInpaintWorkflow({
          prompt: effectivePrompt,
          imageName,
          maskName,
          steps,
          guidance,
          seed,
          filenamePrefix,
        });
      }

      // Scale to maxSide by default to avoid OOM on 16GB unified memory.
      const sharp = require('sharp');
      const meta = await sharp(path.resolve(imagePath)).metadata();
      const sourceWidth = Number.isFinite(meta?.width) ? meta.width : undefined;
      const sourceHeight = Number.isFinite(meta?.height) ? meta.height : undefined;
      const requestedWidth = asOptionalNumber(args.width);
      const requestedHeight = asOptionalNumber(args.height);
      const maxSide = Math.max(256, asNumber(args.maxSide, DEFAULT_INPAINT_MAX_SIDE));

      const roundTo16 = (value: number): number => Math.max(256, Math.round(value / 16) * 16);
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
        imageName,
        maskName,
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
        backend,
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
      },
      'system',
      useFluxFill
        ? `Inpainted image with FLUX Fill in ${result.elapsedSec}s: ${result.outputPath}`
        : `Inpainted image with FLUX2 in ${result.elapsedSec}s: ${result.outputPath}`
    );
  }

  private async handleUpscale(args: Record<string, any>): Promise<CallToolResult> {
    const imagePath = asString(args.imagePath);
    if (!imagePath) {
      throw new Error('upscale requires imagePath.');
    }

    ensureFileExists(imagePath, 'upscale imagePath');

    const backend = asBackend(args.backend);
    if (backend === 'mflux') {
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

    const { comfyRoot, pythonPath, port } = await this.ensureInstalledAndStarted(args, false);

    const width = asOptionalNumber(args.width);
    const height = asOptionalNumber(args.height);
    if (!width || !height) {
      throw new Error('upscale requires both width and height.');
    }

    const imageName = stageComfyImageInput({
      comfyRoot,
      imagePath,
      prefix: 'p1_image_upscale_source',
    });

    const filenamePrefix = asString(args.filenamePrefix) || 'p1_image_upscale';
    const workflow = buildImageScaleWorkflow({
      imageName,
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
      `Upscaled image in ${result.elapsedSec}s: ${result.outputPath}`
    );
  }
}
