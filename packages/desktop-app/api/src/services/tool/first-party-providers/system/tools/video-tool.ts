import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import type { CallToolResult } from '@aglit-ai/types';

import type { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseTool } from '../../base-tool';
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
} from '../../image/comfy-runtime';

type VideoAction = 'install' | 'status' | 'start' | 'open_ui' | 'stop' | 'generate';

const DEFAULT_PORT = 8188;
const DEFAULT_WIDTH = 960;
const DEFAULT_HEIGHT = 544;
const DEFAULT_FRAMES = 17;
const DEFAULT_FPS = 12;
const DEFAULT_STEPS = 20;
const DEFAULT_CFG = 5;
const DEFAULT_SHIFT = 8;
const DEFAULT_TIMEOUT_MS = 600000;
const DEFAULT_CODEC = 'vp9';
const DEFAULT_CRF = 20;
const DEFAULT_SAMPLER = 'uni_pc';
const DEFAULT_SCHEDULER = 'simple';
const DEFAULT_MODEL = 'wan22_5b';

const WAN22_5B_REQUIRED_PATHS = {
  mainModel: [
    'models/unet/wan2.2_ti2v_5B_fp16.safetensors',
    'models/diffusion_models/wan2.2_ti2v_5B_fp16.safetensors',
  ],
  vae: ['models/vae/wan2.2_vae.safetensors'],
  textEncoder: ['models/text_encoders/umt5_xxl_fp8_e4m3fn_scaled.safetensors'],
};

const asString = (value: unknown): string | undefined => {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
};

const asNumber = (value: unknown, fallback: number): number => {
  const numeric = Number(value);
  return Number.isFinite(numeric) ? numeric : fallback;
};

const asOptionalNumber = (value: unknown): number | undefined => {
  const numeric = Number(value);
  return Number.isFinite(numeric) ? numeric : undefined;
};

const asBoolean = (value: unknown, fallback = false): boolean => {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'string') {
    const normalized = value.trim().toLowerCase();
    if (normalized === 'true') return true;
    if (normalized === 'false') return false;
  }
  return fallback;
};

const randomSeed = (): number => {
  return Math.floor(Math.random() * 0x7fffffff);
};

const ensureFileExists = (filePath: string, label: string): void => {
  const absolute = path.resolve(filePath);
  if (!fs.existsSync(absolute)) {
    throw new Error(`${label} does not exist: ${absolute}`);
  }
};

const clampInt = (value: number, min: number, max: number): number => {
  const rounded = Math.round(value);
  return Math.max(min, Math.min(max, rounded));
};

const toMultipleOf16 = (value: number): number => {
  const rounded = Math.round(value / 16) * 16;
  return Math.max(256, rounded);
};

const normalizeAction = (value: unknown): VideoAction => {
  const action = (asString(value) || 'status') as VideoAction;
  const allowed: VideoAction[] = ['install', 'status', 'start', 'open_ui', 'stop', 'generate'];
  if (!allowed.includes(action)) {
    throw new Error(`Unsupported video action: ${action}`);
  }
  return action;
};

const modelCheck = (comfyRoot: string): { ok: boolean; missing: string[] } => {
  const hasAny = (candidates: string[]): boolean =>
    candidates.some(relativePath => fs.existsSync(path.join(comfyRoot, relativePath)));

  const missing: string[] = [];
  if (!hasAny(WAN22_5B_REQUIRED_PATHS.mainModel)) {
    missing.push(WAN22_5B_REQUIRED_PATHS.mainModel[0]);
  }
  if (!hasAny(WAN22_5B_REQUIRED_PATHS.vae)) {
    missing.push(WAN22_5B_REQUIRED_PATHS.vae[0]);
  }
  if (!hasAny(WAN22_5B_REQUIRED_PATHS.textEncoder)) {
    missing.push(WAN22_5B_REQUIRED_PATHS.textEncoder[0]);
  }

  return {
    ok: missing.length === 0,
    missing,
  };
};

const defaultVideoOutputPathFor = (baseName: string): string => {
  const downloadsDir = path.join(os.homedir(), 'Downloads');
  const outputDir = fs.existsSync(downloadsDir)
    ? downloadsDir
    : path.join(os.tmpdir(), 'aglit-video');
  fs.mkdirSync(outputDir, { recursive: true });
  const safeBase = baseName.replace(/[^a-zA-Z0-9._-]+/g, '_');
  return path.join(outputDir, `${safeBase}.webm`);
};

const pick = <T = unknown>(args: Record<string, any>, ...keys: string[]): T | undefined => {
  for (const key of keys) {
    if (args[key] !== undefined) return args[key] as T;
  }
  return undefined;
};

const buildWan22VideoWorkflow = (params: {
  prompt: string;
  negativePrompt: string;
  width: number;
  height: number;
  frames: number;
  steps: number;
  guidance: number;
  seed: number;
  samplerName: string;
  scheduler: string;
  shift: number;
  filenamePrefix: string;
  fps: number;
  codec: string;
  crf: number;
  startImageName?: string;
}): { prompt: Record<string, any>; outputNodeId: string } => {
  const prompt: Record<string, any> = {
    '37': {
      class_type: 'UNETLoader',
      inputs: {
        unet_name: 'wan2.2_ti2v_5B_fp16.safetensors',
        weight_dtype: 'default',
      },
    },
    '48': {
      class_type: 'ModelSamplingSD3',
      inputs: {
        model: ['37', 0],
        shift: params.shift,
      },
    },
    '38': {
      class_type: 'CLIPLoader',
      inputs: {
        clip_name: 'umt5_xxl_fp8_e4m3fn_scaled.safetensors',
        type: 'wan',
        device: 'default',
      },
    },
    '6': {
      class_type: 'CLIPTextEncode',
      inputs: {
        text: params.prompt,
        clip: ['38', 0],
      },
    },
    '7': {
      class_type: 'CLIPTextEncode',
      inputs: {
        text: params.negativePrompt,
        clip: ['38', 0],
      },
    },
    '39': {
      class_type: 'VAELoader',
      inputs: {
        vae_name: 'wan2.2_vae.safetensors',
      },
    },
    '55': {
      class_type: 'Wan22ImageToVideoLatent',
      inputs: {
        vae: ['39', 0],
        width: params.width,
        height: params.height,
        length: params.frames,
        batch_size: 1,
      },
    },
    '3': {
      class_type: 'KSampler',
      inputs: {
        model: ['48', 0],
        seed: params.seed,
        steps: params.steps,
        cfg: params.guidance,
        sampler_name: params.samplerName,
        scheduler: params.scheduler,
        positive: ['6', 0],
        negative: ['7', 0],
        latent_image: ['55', 0],
        denoise: 1,
      },
    },
    '8': {
      class_type: 'VAEDecode',
      inputs: {
        samples: ['3', 0],
        vae: ['39', 0],
      },
    },
    '47': {
      class_type: 'SaveWEBM',
      inputs: {
        images: ['8', 0],
        filename_prefix: params.filenamePrefix,
        codec: params.codec,
        fps: params.fps,
        crf: params.crf,
      },
    },
  };

  if (params.startImageName) {
    prompt['60'] = {
      class_type: 'LoadImage',
      inputs: {
        image: params.startImageName,
      },
    };
    prompt['55'].inputs.start_image = ['60', 0];
  }

  return {
    prompt,
    outputNodeId: '47',
  };
};

export class VideoTool extends BaseTool {
  get id(): string {
    return 'p1_video';
  }

  get name(): string {
    return 'p1_video';
  }

  get shortDescription(): string {
    return 'Generate local Wan 2.2 videos with optional start images';
  }

  get categories(): string[] {
    return ['System', 'App'];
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
        case 'generate':
          return await this.handleGenerate(args);
        default:
          return this.createErrorResult(`Unsupported p1_video action: ${action}`, {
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
    videoModelStatus: { ok: boolean; missing: string[] };
  }> {
    const comfyRoot = resolveComfyRoot(asString(pick(args, 'comfy_root', 'comfyRoot')));
    const pythonPath = resolveComfyPythonPath(
      comfyRoot,
      asString(pick(args, 'python_path', 'pythonPath'))
    );
    const port = asOptionalNumber(pick(args, 'port'));

    await ensureComfyInstalled({
      comfyRoot,
      pythonPath,
      forceInstallRequirements: asBoolean(
        pick(args, 'force_install_requirements', 'forceInstallRequirements'),
        false
      ),
    });

    const started = await startComfyServer({
      comfyRoot,
      pythonPath,
      port,
      headed,
      startupTimeoutMs: asNumber(pick(args, 'startup_timeout_ms', 'startupTimeoutMs'), 120000),
    });

    const status = await getComfyStatus({ comfyRoot, pythonPath, port: started.port });
    if (!status.healthy) {
      throw new Error(`ComfyUI is not healthy on port ${status.port}.`);
    }

    const videoModelStatus = modelCheck(comfyRoot);

    return {
      comfyRoot,
      pythonPath,
      port: status.port,
      status,
      videoModelStatus,
    };
  }

  private async handleInstall(args: Record<string, any>): Promise<CallToolResult> {
    const comfyRoot = resolveComfyRoot(asString(pick(args, 'comfy_root', 'comfyRoot')));
    const pythonPath = resolveComfyPythonPath(
      comfyRoot,
      asString(pick(args, 'python_path', 'pythonPath'))
    );

    const install = await ensureComfyInstalled({
      comfyRoot,
      pythonPath,
      forceInstallRequirements: asBoolean(
        pick(args, 'force_install_requirements', 'forceInstallRequirements'),
        false
      ),
    });

    const status = await getComfyStatus({
      comfyRoot,
      pythonPath,
      port: asOptionalNumber(pick(args, 'port')),
    });

    const videoModelStatus = modelCheck(comfyRoot);
    const missingHint = describeMissingModelHint(status);
    const videoMissingHint = videoModelStatus.ok
      ? null
      : `Missing Wan video model files:\n${videoModelStatus.missing.map(item => `- ${item}`).join('\n')}`;

    return this.createSuccessResult(
      {
        success: true,
        action: 'install',
        install,
        installed: status.installed,
        running: status.running,
        healthy: status.healthy,
        comfy_root: comfyRoot,
        python_path: pythonPath,
        port: status.port,
        model_status: {
          wan22_5b: {
            installed: videoModelStatus.ok,
            missing: videoModelStatus.missing,
          },
        },
        missing_models: videoModelStatus.missing,
        details: status,
        ...(missingHint || videoMissingHint
          ? { message: [missingHint, videoMissingHint].filter(Boolean).join('\n\n') }
          : {}),
      },
      'system',
      videoMissingHint
        ? `ComfyUI installed, but video model files are missing.\n${videoMissingHint}`
        : 'ComfyUI installed and Wan video model files look available.'
    );
  }

  private async handleStatus(args: Record<string, any>): Promise<CallToolResult> {
    const comfyRoot = resolveComfyRoot(asString(pick(args, 'comfy_root', 'comfyRoot')));
    const pythonPath = resolveComfyPythonPath(
      comfyRoot,
      asString(pick(args, 'python_path', 'pythonPath'))
    );
    const port = asOptionalNumber(pick(args, 'port'));

    const status = await getComfyStatus({
      comfyRoot,
      pythonPath,
      port,
    });

    const videoModelStatus = modelCheck(comfyRoot);
    const missingHint = describeMissingModelHint(status);
    const videoMissingHint = videoModelStatus.ok
      ? null
      : `Missing Wan video model files:\n${videoModelStatus.missing.map(item => `- ${item}`).join('\n')}`;

    return this.createSuccessResult(
      {
        success: true,
        action: 'status',
        installed: status.installed,
        running: status.running,
        healthy: status.healthy,
        comfy_root: status.comfyRoot,
        python_path: status.pythonPath,
        port: status.port,
        model_status: {
          wan22_5b: {
            installed: videoModelStatus.ok,
            missing: videoModelStatus.missing,
          },
        },
        missing_models: videoModelStatus.missing,
        details: status,
        ...(missingHint || videoMissingHint
          ? { message: [missingHint, videoMissingHint].filter(Boolean).join('\n\n') }
          : {}),
      },
      'system',
      videoMissingHint
        ? `ComfyUI status retrieved.\n${videoMissingHint}`
        : 'ComfyUI status retrieved.'
    );
  }

  private async handleStart(args: Record<string, any>, headed: boolean): Promise<CallToolResult> {
    const comfyRoot = resolveComfyRoot(asString(pick(args, 'comfy_root', 'comfyRoot')));
    const pythonPath = resolveComfyPythonPath(
      comfyRoot,
      asString(pick(args, 'python_path', 'pythonPath'))
    );
    const port = asOptionalNumber(pick(args, 'port'));

    await ensureComfyInstalled({
      comfyRoot,
      pythonPath,
      forceInstallRequirements: asBoolean(
        pick(args, 'force_install_requirements', 'forceInstallRequirements'),
        false
      ),
    });

    const started = await startComfyServer({
      comfyRoot,
      pythonPath,
      port,
      headed,
      startupTimeoutMs: asNumber(pick(args, 'startup_timeout_ms', 'startupTimeoutMs'), 120000),
    });

    if (headed) {
      openComfyUi(started.port);
    }

    const status = await getComfyStatus({ comfyRoot, pythonPath, port: started.port });
    const videoModelStatus = modelCheck(comfyRoot);

    return this.createSuccessResult(
      {
        success: true,
        action: headed ? 'open_ui' : 'start',
        installed: status.installed,
        running: status.running,
        healthy: status.healthy,
        comfy_root: comfyRoot,
        python_path: pythonPath,
        port: status.port,
        model_status: {
          wan22_5b: {
            installed: videoModelStatus.ok,
            missing: videoModelStatus.missing,
          },
        },
        missing_models: videoModelStatus.missing,
        details: {
          started,
          status,
        },
      },
      'system',
      headed
        ? `ComfyUI is running and UI opened on http://127.0.0.1:${status.port}`
        : `ComfyUI is running on http://127.0.0.1:${status.port}`
    );
  }

  private async handleStop(args: Record<string, any>): Promise<CallToolResult> {
    const port = asOptionalNumber(pick(args, 'port'));
    const stop = await stopComfyServer({
      port,
      pid: asOptionalNumber(pick(args, 'pid')),
    });

    const status = await getComfyStatus({ port });

    return this.createSuccessResult(
      {
        success: true,
        action: 'stop',
        installed: status.installed,
        running: status.running,
        healthy: status.healthy,
        comfy_root: status.comfyRoot,
        python_path: status.pythonPath,
        port: status.port,
        details: {
          stop,
          status,
        },
      },
      'system',
      stop.stopped
        ? `Stopped ComfyUI on port ${port}.`
        : `No running ComfyUI instance found on port ${port}.`
    );
  }

  private async handleGenerate(args: Record<string, any>): Promise<CallToolResult> {
    const prompt = asString(pick(args, 'prompt'));
    if (!prompt) {
      throw new Error('generate requires prompt.');
    }

    const model = asString(pick(args, 'model')) || DEFAULT_MODEL;
    if (model !== DEFAULT_MODEL) {
      throw new Error(`Unsupported model "${model}". Supported models: ${DEFAULT_MODEL}.`);
    }

    const { comfyRoot, pythonPath, port, status, videoModelStatus } =
      await this.ensureInstalledAndStarted(args, false);

    if (!videoModelStatus.ok) {
      throw new Error(
        `Missing Wan video model files:\n${videoModelStatus.missing.map(item => `- ${item}`).join('\n')}`
      );
    }

    const negativePrompt =
      asString(pick(args, 'negative_prompt', 'negativePrompt')) ||
      'blurry, low quality, artifacts, deformed anatomy, disconnected limbs, extra limbs, flicker, noisy';

    const width = toMultipleOf16(
      clampInt(asNumber(pick(args, 'width') ?? DEFAULT_WIDTH, DEFAULT_WIDTH), 256, 2048)
    );
    const height = toMultipleOf16(
      clampInt(asNumber(pick(args, 'height') ?? DEFAULT_HEIGHT, DEFAULT_HEIGHT), 256, 2048)
    );
    const frames = clampInt(
      asNumber(pick(args, 'frames') ?? DEFAULT_FRAMES, DEFAULT_FRAMES),
      9,
      241
    );
    const fps = Math.max(1, Math.min(60, asNumber(pick(args, 'fps') ?? DEFAULT_FPS, DEFAULT_FPS)));
    const steps = clampInt(asNumber(pick(args, 'steps') ?? DEFAULT_STEPS, DEFAULT_STEPS), 1, 80);
    const guidance = Math.max(
      1,
      Math.min(20, asNumber(pick(args, 'guidance') ?? DEFAULT_CFG, DEFAULT_CFG))
    );
    const seed = asNumber(pick(args, 'seed') ?? randomSeed(), randomSeed());
    const shift = asNumber(pick(args, 'shift') ?? DEFAULT_SHIFT, DEFAULT_SHIFT);
    const codec = asString(pick(args, 'codec')) || DEFAULT_CODEC;
    const crf = Math.max(0, Math.min(63, asNumber(pick(args, 'crf') ?? DEFAULT_CRF, DEFAULT_CRF)));
    const samplerName = asString(pick(args, 'sampler_name', 'samplerName')) || DEFAULT_SAMPLER;
    const scheduler = asString(pick(args, 'scheduler')) || DEFAULT_SCHEDULER;
    const timeoutMs = asNumber(
      pick(args, 'timeout_ms', 'timeoutMs') ?? DEFAULT_TIMEOUT_MS,
      DEFAULT_TIMEOUT_MS
    );

    const filenamePrefix =
      asString(pick(args, 'filename_prefix', 'filenamePrefix')) || 'video/p1_video_wan22_5b';

    const startImagePath = asString(pick(args, 'start_image_path', 'startImagePath'));
    let startImageName: string | undefined;
    if (startImagePath) {
      ensureFileExists(startImagePath, 'generate start_image_path');
      startImageName = stageComfyImageInput({
        comfyRoot,
        imagePath: startImagePath,
        prefix: 'p1_video_start_image',
      });
    }

    const workflow = buildWan22VideoWorkflow({
      prompt,
      negativePrompt,
      width,
      height,
      frames,
      steps,
      guidance,
      seed,
      samplerName,
      scheduler,
      shift,
      filenamePrefix,
      fps,
      codec,
      crf,
      startImageName,
    });

    const outputPath =
      asString(pick(args, 'output_path', 'outputPath')) ||
      defaultVideoOutputPathFor(`p1_video_wan22_5b_${Date.now()}`);

    const result = await executeComfyPrompt({
      comfyRoot,
      port,
      prompt: workflow.prompt,
      outputNodeId: workflow.outputNodeId,
      timeoutMs,
      outputPath,
      defaultOutputBaseName: `p1_video_wan22_5b_${Date.now()}`,
    });

    return this.createSuccessResult(
      {
        success: true,
        action: 'generate',
        model: DEFAULT_MODEL,
        installed: status.installed,
        running: status.running,
        healthy: status.healthy,
        comfy_root: comfyRoot,
        python_path: pythonPath,
        port,
        prompt_id: result.promptId,
        output_path: result.outputPath,
        elapsed_sec: result.elapsedSec,
        missing_models: videoModelStatus.missing,
        model_status: {
          wan22_5b: {
            installed: true,
            missing: [],
          },
        },
        details: {
          prompt,
          negative_prompt: negativePrompt,
          start_image_path: startImagePath,
          width,
          height,
          frames,
          fps,
          steps,
          guidance,
          seed,
          sampler_name: samplerName,
          scheduler,
          shift,
          codec,
          crf,
          filename_prefix: filenamePrefix,
        },
      },
      'system',
      `Generated video with ${DEFAULT_MODEL} in ${result.elapsedSec}s: ${result.outputPath}`
    );
  }
}
