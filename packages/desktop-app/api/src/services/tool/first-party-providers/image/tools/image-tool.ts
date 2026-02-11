import * as fs from 'fs';
import os from 'os';
import * as path from 'path';
import { randomUUID } from 'crypto';

import type { CallToolResult, LiveStream, VisualFrame } from '@aglit-ai/types';
import { WELL_KNOWN_APP_IDS } from '@aglit-ai/types';
import { container } from 'tsyringe';

import type { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseTool } from '../../base-tool';
import { buildSessionAssetUri } from '../../../../../config/app-scheme';
import { PathManager } from '../../../../../utils/path-manager';
import type { LiveStreamControllerService } from '../../../../live-stream/live-stream-controller-service';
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

const bytesToGiB = (bytes: number): number => bytes / 1024 / 1024 / 1024;

const fluxFillWarnings = (): string[] => {
  const totalGiB = bytesToGiB(os.totalmem());
  const warnings: string[] = [
    `useFluxFill uses the FLUX.1 Fill [dev] model (ComfyUI-only) and is extremely memory intensive; expect tens of GB of RAM/unified memory. This machine reports ${totalGiB.toFixed(
      1
    )} GiB total.`,
    'FLUX.1 Fill [dev] weights are under the FLUX.1 [dev] Non-Commercial License. Using the model itself for commercial/production use requires a separate commercial license from Black Forest Labs (see LICENSE.md in the model repo).',
  ];
  if (process.platform === 'darwin') {
    warnings.push(
      'Note: FP8/float8 Flux Fill checkpoints can fail on macOS/MPS (float8 dtype unsupported).'
    );
  }
  return warnings;
};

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
  private get liveStreamService(): LiveStreamControllerService {
    // Avoid importing the stream controller at module load time to reduce circular
    // dependency risk in tsx/esbuild dev environments.
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { LiveStreamControllerService } =
      require('../../../../live-stream/live-stream-controller-service') as typeof import('../../../../live-stream/live-stream-controller-service');
    return container.resolve(LiveStreamControllerService);
  }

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
    context?: ToolExecutionContext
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
          return await this.handleGenerate(args, context);
        case 'inpaint':
          return await this.handleInpaint(args, context);
        case 'upscale':
          return await this.handleUpscale(args, context);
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
        warnings: {
          useFluxFill: fluxFillWarnings(),
        },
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
        stop,
        status,
      },
      'system',
      stop.stopped
        ? `Stopped ComfyUI on port ${port}.`
        : `No running ComfyUI found on port ${port}.`
    );
  }

  private sanitizeForStreamId(value: string): string {
    return (value || '').replace(/[^a-zA-Z0-9_-]+/g, '_');
  }

  private canPublishStream(context?: ToolExecutionContext): context is ToolExecutionContext & {
    agentId: string;
    sessionId: string;
  } {
    return Boolean(context?.agentId && context?.sessionId);
  }

  private copyPathToSessionArtifacts(params: {
    agentId: string;
    sessionId: string;
    sourcePath: string;
    filenameHint: string;
  }): { sessionAssetUri: string; absolutePath: string; fileName: string } {
    const userDataDir = PathManager.getUserDataPath();
    const artifactsDir = path.join(
      userDataDir,
      'agents',
      params.agentId,
      'sessions',
      params.sessionId,
      'artifacts'
    );
    fs.mkdirSync(artifactsDir, { recursive: true });

    const parsed = path.parse(params.sourcePath);
    const ext = parsed.ext || '.png';
    const safeHint = this.sanitizeForStreamId(params.filenameHint) || 'p1_image';
    const fileName = `${safeHint}-${Date.now().toString(36)}-${randomUUID().slice(0, 8)}${ext}`;
    const destPath = path.join(artifactsDir, fileName);
    fs.copyFileSync(params.sourcePath, destPath);

    const sessionAssetUri = buildSessionAssetUri(
      `agents/${params.agentId}/sessions/${params.sessionId}/artifacts/${fileName}`
    );
    return { sessionAssetUri, absolutePath: destPath, fileName };
  }

  private async publishFileStreamSnapshot(params: {
    context: ToolExecutionContext & { agentId: string; sessionId: string };
    streamId: string;
    title: string;
    windowId: string;
    windowName: string;
    status: 'running' | 'ended' | 'error';
    frames: VisualFrame[];
    annotations?: LiveStream['annotations'];
  }): Promise<void> {
    const { agentId, sessionId } = params.context;
    const now = Date.now();
    const snapshot: LiveStream = {
      streamId: params.streamId,
      sessionId,
      agentId,
      type: 'file',
      appId: WELL_KNOWN_APP_IDS.FILE,
      appName: params.title,
      windowId: params.windowId,
      windowName: params.windowName,
      timestamp: now,
      updatedAt: now,
      status: params.status,
      frames: params.frames,
      ...(params.annotations ? { annotations: params.annotations } : {}),
    };

    await this.liveStreamService.publishEvent(agentId, sessionId, snapshot);
    await this.liveStreamService.persistStreamSnapshot({
      agentId,
      sessionId,
      streamId: params.streamId,
      streamType: 'file',
      snapshot,
    });
  }

  private async handleGenerate(
    args: Record<string, any>,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    const prompt = asString(args.prompt);
    if (!prompt) {
      throw new Error('generate requires prompt.');
    }
    const effectivePrompt = withDefaultQuality(prompt);

    const streamId = `p1_image_generate_${Date.now().toString(36)}_${randomUUID().slice(0, 8)}`;
    const hasStreamContext = this.canPublishStream(context);
    if (hasStreamContext) {
      // Show a file-stream tile immediately so the user sees the generation in progress.
      // (No visual frame yet because we don't have an image until the backend finishes.)
      void this.publishFileStreamSnapshot({
        context,
        streamId,
        title: 'Image',
        windowId: 'p1_image:generate',
        windowName: 'Generating image',
        status: 'running',
        frames: [],
        annotations: [
          {
            timestamp: Date.now(),
            toolReason: 'Generating image',
            action: 'generate',
            toolId: 'p1_image',
            ...(context.id ? { executionId: context.id } : {}),
          },
        ],
      }).catch(() => undefined);
    }

    try {
      if (supportsMflux()) {
        const backend = 'mflux';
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

        let sessionAssetUri: string | undefined;
        if (hasStreamContext) {
          try {
            const copied = this.copyPathToSessionArtifacts({
              agentId: context.agentId,
              sessionId: context.sessionId,
              sourcePath: result.outputPath,
              filenameHint: 'p1_image_generate',
            });
            sessionAssetUri = copied.sessionAssetUri;
            const frame: VisualFrame = {
              type: 'visual',
              path: sessionAssetUri,
              timestamp: Date.now(),
            };
            await this.publishFileStreamSnapshot({
              context,
              streamId,
              title: 'Image',
              windowId: sessionAssetUri,
              windowName: path.basename(result.outputPath),
              status: 'ended',
              frames: [frame],
            });
          } catch {
            // Best-effort: tool result still returns outputPath on disk.
          }
        }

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
            ...(sessionAssetUri ? { sessionAssetUri } : {}),
          },
          'system',
          `Generated image with MFLUX (FLUX2) in ${result.elapsedSec}s: ${result.outputPath}`
        );
      }

      const { comfyRoot, pythonPath, port, status } =
        await this.ensureComfyInstalledAndStarted(args);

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

      let sessionAssetUri: string | undefined;
      if (hasStreamContext) {
        try {
          const copied = this.copyPathToSessionArtifacts({
            agentId: context.agentId,
            sessionId: context.sessionId,
            sourcePath: result.outputPath,
            filenameHint: filenamePrefix,
          });
          sessionAssetUri = copied.sessionAssetUri;
          const frame: VisualFrame = {
            type: 'visual',
            path: sessionAssetUri,
            timestamp: Date.now(),
          };
          await this.publishFileStreamSnapshot({
            context,
            streamId,
            title: 'Image',
            windowId: sessionAssetUri,
            windowName: path.basename(result.outputPath),
            status: 'ended',
            frames: [frame],
          });
        } catch {
          // Best-effort.
        }
      }

      return this.createSuccessResult(
        {
          success: true,
          action: 'generate',
          backend: 'comfyui',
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
          ...(sessionAssetUri ? { sessionAssetUri } : {}),
        },
        'system',
        `Generated image with ComfyUI (FLUX2) in ${result.elapsedSec}s: ${result.outputPath}`
      );
    } catch (error) {
      if (hasStreamContext) {
        void this.publishFileStreamSnapshot({
          context,
          streamId,
          title: 'Image',
          windowId: 'p1_image:generate',
          windowName: 'Image generation failed',
          status: 'error',
          frames: [],
          annotations: [
            {
              timestamp: Date.now(),
              toolReason:
                error instanceof Error ? `Generate failed: ${error.message}` : `Generate failed`,
              action: 'generate',
              toolId: 'p1_image',
              ...(context.id ? { executionId: context.id } : {}),
            },
          ],
        }).catch(() => undefined);
      }
      throw error;
    }
  }

  private async handleInpaint(
    args: Record<string, any>,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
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

    const streamId = `p1_image_inpaint_${Date.now().toString(36)}_${randomUUID().slice(0, 8)}`;
    const hasStreamContext = this.canPublishStream(context);
    let sourceSessionAssetUri: string | undefined;
    if (hasStreamContext) {
      try {
        const copied = this.copyPathToSessionArtifacts({
          agentId: context.agentId,
          sessionId: context.sessionId,
          sourcePath: path.resolve(imagePath),
          filenameHint: 'p1_image_inpaint_source',
        });
        sourceSessionAssetUri = copied.sessionAssetUri;
        const frame: VisualFrame = {
          type: 'visual',
          path: sourceSessionAssetUri,
          timestamp: Date.now(),
        };
        await this.publishFileStreamSnapshot({
          context,
          streamId,
          title: 'Image',
          windowId: sourceSessionAssetUri,
          windowName: path.basename(imagePath),
          status: 'running',
          frames: [frame],
          annotations: [
            {
              timestamp: Date.now(),
              toolReason: 'Inpainting image',
              action: 'inpaint',
              toolId: 'p1_image',
              ...(context.id ? { executionId: context.id } : {}),
            },
          ],
        });
      } catch {
        // Best-effort.
      }
    }

    try {
      if (supportsMflux()) {
        const backend = 'mflux';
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

        let outputSessionAssetUri: string | undefined;
        if (hasStreamContext) {
          try {
            const copied = this.copyPathToSessionArtifacts({
              agentId: context.agentId,
              sessionId: context.sessionId,
              sourcePath: outputPath,
              filenameHint: 'p1_image_inpaint_output',
            });
            outputSessionAssetUri = copied.sessionAssetUri;
            const frames: VisualFrame[] = [];
            if (sourceSessionAssetUri) {
              frames.push({
                type: 'visual',
                path: sourceSessionAssetUri,
                timestamp: Date.now() - 1,
              });
            }
            frames.push({ type: 'visual', path: outputSessionAssetUri, timestamp: Date.now() });
            await this.publishFileStreamSnapshot({
              context,
              streamId,
              title: 'Image',
              windowId: outputSessionAssetUri,
              windowName: path.basename(outputPath),
              status: 'ended',
              frames,
            });
          } catch {
            // Best-effort.
          }
        }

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
            ...(outputSessionAssetUri ? { sessionAssetUri: outputSessionAssetUri } : {}),
          },
          'system',
          `Edited+masked image with MFLUX (FLUX2) in ${(edited.elapsedSec + compositeSec).toFixed(
            2
          )}s: ${outputPath}`
        );
      }

      const useFluxFill = args.useFluxFill === true;

      const { comfyRoot, pythonPath, port, status } =
        await this.ensureComfyInstalledAndStarted(args);

      if (useFluxFill) {
        if (!status.models.fluxFillDev) {
          throw new Error(
            describeMissingModelHint(status) ||
              'Missing FLUX Fill model files required for inpaint action.'
          );
        }
      } else if (!status.models.flux2Klein4b) {
        throw new Error(
          describeMissingModelHint(status) ||
            'Missing FLUX2 model files required for inpaint action.'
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

      let outputSessionAssetUri: string | undefined;
      if (hasStreamContext) {
        try {
          const copied = this.copyPathToSessionArtifacts({
            agentId: context.agentId,
            sessionId: context.sessionId,
            sourcePath: result.outputPath,
            filenameHint: filenamePrefix,
          });
          outputSessionAssetUri = copied.sessionAssetUri;
          const frames: VisualFrame[] = [];
          if (sourceSessionAssetUri) {
            frames.push({ type: 'visual', path: sourceSessionAssetUri, timestamp: Date.now() - 1 });
          }
          frames.push({ type: 'visual', path: outputSessionAssetUri, timestamp: Date.now() });
          await this.publishFileStreamSnapshot({
            context,
            streamId,
            title: 'Image',
            windowId: outputSessionAssetUri,
            windowName: path.basename(result.outputPath),
            status: 'ended',
            frames,
          });
        } catch {
          // Best-effort.
        }
      }

      return this.createSuccessResult(
        {
          success: true,
          action: 'inpaint',
          backend: 'comfyui',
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
          ...(useFluxFill ? { warnings: fluxFillWarnings() } : {}),
          ...(outputSessionAssetUri ? { sessionAssetUri: outputSessionAssetUri } : {}),
        },
        'system',
        useFluxFill
          ? `Inpainted image with ComfyUI (FLUX Fill) in ${result.elapsedSec}s: ${result.outputPath}`
          : `Inpainted image with ComfyUI (FLUX2) in ${result.elapsedSec}s: ${result.outputPath}`
      );
    } catch (error) {
      if (hasStreamContext) {
        void this.publishFileStreamSnapshot({
          context,
          streamId,
          title: 'Image',
          windowId: sourceSessionAssetUri ?? 'p1_image:inpaint',
          windowName: 'Image inpaint failed',
          status: 'error',
          frames: sourceSessionAssetUri
            ? [{ type: 'visual', path: sourceSessionAssetUri, timestamp: Date.now() }]
            : [],
          annotations: [
            {
              timestamp: Date.now(),
              toolReason:
                error instanceof Error ? `Inpaint failed: ${error.message}` : `Inpaint failed`,
              action: 'inpaint',
              toolId: 'p1_image',
              ...(context.id ? { executionId: context.id } : {}),
            },
          ],
        }).catch(() => undefined);
      }
      throw error;
    }
  }

  private async handleUpscale(
    args: Record<string, any>,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    const imagePath = asString(args.imagePath);
    if (!imagePath) {
      throw new Error('upscale requires imagePath.');
    }

    ensureFileExists(imagePath, 'upscale imagePath');

    const streamId = `p1_image_upscale_${Date.now().toString(36)}_${randomUUID().slice(0, 8)}`;
    const hasStreamContext = this.canPublishStream(context);
    let sourceSessionAssetUri: string | undefined;
    if (hasStreamContext) {
      try {
        const copied = this.copyPathToSessionArtifacts({
          agentId: context.agentId,
          sessionId: context.sessionId,
          sourcePath: path.resolve(imagePath),
          filenameHint: 'p1_image_upscale_source',
        });
        sourceSessionAssetUri = copied.sessionAssetUri;
        const frame: VisualFrame = {
          type: 'visual',
          path: sourceSessionAssetUri,
          timestamp: Date.now(),
        };
        await this.publishFileStreamSnapshot({
          context,
          streamId,
          title: 'Image',
          windowId: sourceSessionAssetUri,
          windowName: path.basename(imagePath),
          status: 'running',
          frames: [frame],
          annotations: [
            {
              timestamp: Date.now(),
              toolReason: 'Upscaling image',
              action: 'upscale',
              toolId: 'p1_image',
              ...(context.id ? { executionId: context.id } : {}),
            },
          ],
        });
      } catch {
        // Best-effort.
      }
    }

    try {
      if (supportsMflux()) {
        const backend = 'mflux';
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

        let outputSessionAssetUri: string | undefined;
        if (hasStreamContext) {
          try {
            const copied = this.copyPathToSessionArtifacts({
              agentId: context.agentId,
              sessionId: context.sessionId,
              sourcePath: result.outputPath,
              filenameHint: 'p1_image_upscale_output',
            });
            outputSessionAssetUri = copied.sessionAssetUri;
            const frames: VisualFrame[] = [];
            if (sourceSessionAssetUri) {
              frames.push({
                type: 'visual',
                path: sourceSessionAssetUri,
                timestamp: Date.now() - 1,
              });
            }
            frames.push({ type: 'visual', path: outputSessionAssetUri, timestamp: Date.now() });
            await this.publishFileStreamSnapshot({
              context,
              streamId,
              title: 'Image',
              windowId: outputSessionAssetUri,
              windowName: path.basename(result.outputPath),
              status: 'ended',
              frames,
            });
          } catch {
            // Best-effort.
          }
        }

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
            ...(outputSessionAssetUri ? { sessionAssetUri: outputSessionAssetUri } : {}),
          },
          'system',
          `Upscaled image with MFLUX (SeedVR2) in ${result.elapsedSec}s: ${result.outputPath}`
        );
      }

      const { comfyRoot, pythonPath, port, status } =
        await this.ensureComfyInstalledAndStarted(args);

      if (!status.models.flux2Klein4b) {
        throw new Error(
          describeMissingModelHint(status) ||
            'Missing FLUX2 model files required for upscale action.'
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

      let outputSessionAssetUri: string | undefined;
      if (hasStreamContext) {
        try {
          const copied = this.copyPathToSessionArtifacts({
            agentId: context.agentId,
            sessionId: context.sessionId,
            sourcePath: result.outputPath,
            filenameHint: filenamePrefix,
          });
          outputSessionAssetUri = copied.sessionAssetUri;
          const frames: VisualFrame[] = [];
          if (sourceSessionAssetUri) {
            frames.push({ type: 'visual', path: sourceSessionAssetUri, timestamp: Date.now() - 1 });
          }
          frames.push({ type: 'visual', path: outputSessionAssetUri, timestamp: Date.now() });
          await this.publishFileStreamSnapshot({
            context,
            streamId,
            title: 'Image',
            windowId: outputSessionAssetUri,
            windowName: path.basename(result.outputPath),
            status: 'ended',
            frames,
          });
        } catch {
          // Best-effort.
        }
      }

      return this.createSuccessResult(
        {
          success: true,
          action: 'upscale',
          backend: 'comfyui',
          comfyRoot,
          pythonPath,
          port,
          width,
          height,
          imagePath,
          promptId: result.promptId,
          elapsedSec: result.elapsedSec,
          outputPath: result.outputPath,
          ...(outputSessionAssetUri ? { sessionAssetUri: outputSessionAssetUri } : {}),
        },
        'system',
        `Upscaled image with ComfyUI in ${result.elapsedSec}s: ${result.outputPath}`
      );
    } catch (error) {
      if (hasStreamContext) {
        void this.publishFileStreamSnapshot({
          context,
          streamId,
          title: 'Image',
          windowId: sourceSessionAssetUri ?? 'p1_image:upscale',
          windowName: 'Image upscale failed',
          status: 'error',
          frames: sourceSessionAssetUri
            ? [{ type: 'visual', path: sourceSessionAssetUri, timestamp: Date.now() }]
            : [],
          annotations: [
            {
              timestamp: Date.now(),
              toolReason:
                error instanceof Error ? `Upscale failed: ${error.message}` : `Upscale failed`,
              action: 'upscale',
              toolId: 'p1_image',
              ...(context.id ? { executionId: context.id } : {}),
            },
          ],
        }).catch(() => undefined);
      }
      throw error;
    }
  }
}
