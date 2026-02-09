#!/usr/bin/env -S npx ts-node
import { resolveToolInput } from './shared/args';
import { runTool, unwrapToolResult } from './shared/runtime';

type ComfyUiAction =
  | 'install'
  | 'status'
  | 'start_server'
  | 'open_ui'
  | 'stop_server'
  | 'generate_image'
  | 'inpaint_image'
  | 'upscale_image';

type ComfyUiOutput = {
  success: boolean;
  action: ComfyUiAction;
  message?: string;
  error?: string;
  result?: Record<string, unknown>;
};

const parseString = (value: unknown): string | undefined => {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
};

const normalizeAction = (value: unknown): ComfyUiAction => {
  const action = (parseString(value) || 'status') as ComfyUiAction;
  const allowed: ComfyUiAction[] = [
    'install',
    'status',
    'start_server',
    'open_ui',
    'stop_server',
    'generate_image',
    'inpaint_image',
    'upscale_image',
  ];

  if (!allowed.includes(action)) {
    throw new Error(`Unsupported action "${action}".`);
  }

  return action;
};

const mapAction = (action: ComfyUiAction): string => {
  switch (action) {
    case 'install':
      return 'install';
    case 'status':
      return 'status';
    case 'start_server':
      return 'start';
    case 'open_ui':
      return 'open_ui';
    case 'stop_server':
      return 'stop';
    case 'generate_image':
      return 'generate';
    case 'inpaint_image':
      return 'inpaint';
    case 'upscale_image':
      return 'upscale';
    default:
      return 'status';
  }
};

const pickToolName = (action: ComfyUiAction): 'p1_comfy' | 'p1_image' => {
  switch (action) {
    case 'install':
    case 'status':
    case 'start_server':
    case 'open_ui':
    case 'stop_server':
      return 'p1_comfy';
    case 'generate_image':
    case 'inpaint_image':
    case 'upscale_image':
      return 'p1_image';
    default:
      return 'p1_comfy';
  }
};

const extractResultPayload = (raw: Record<string, any>): Record<string, unknown> => {
  if (raw && typeof raw.result === 'object' && raw.result !== null) {
    return raw.result as Record<string, unknown>;
  }
  return raw;
};

const buildImageArgs = (
  raw: Record<string, unknown>,
  mappedAction: string,
  toolName: 'p1_comfy' | 'p1_image',
  originalAction: ComfyUiAction
): Record<string, unknown> => {
  const comfyPassthrough = [
    'comfyRoot',
    'pythonPath',
    'port',
    'forceInstallRequirements',
    'startupTimeoutMs',
  ] as const;
  const imagePassthrough = [
    'prompt',
    'imagePath',
    'maskPath',
    'outputPath',
    'width',
    'height',
    'steps',
    'seed',
    'timeoutMs',
    'quantize',
    'maskFeatherPx',
    'maskThreshold',
    'resolution',
    'softness',
    'lowRam',
  ] as const;

  const args: Record<string, unknown> = {
    action: mappedAction,
  };

  if (toolName === 'p1_comfy') {
    for (const key of comfyPassthrough) {
      if (raw[key] !== undefined) {
        args[key] = raw[key];
      }
    }
    return args;
  }

  for (const key of imagePassthrough) {
    if (raw[key] === undefined) continue;
    // p1_image schema uses referenceImagePath for generate; custom tool uses imagePath.
    if (originalAction === 'generate_image' && key === 'imagePath') {
      args.referenceImagePath = raw[key];
      continue;
    }
    args[key] = raw[key];
  }

  return args;
};

const run = async () => {
  const rawInput = resolveToolInput();
  const action = normalizeAction(rawInput.action);
  const mappedAction = mapAction(action);
  const toolName = pickToolName(action);

  const output: ComfyUiOutput = {
    success: true,
    action,
  };

  try {
    const args = buildImageArgs(rawInput, mappedAction, toolName, action);

    const response = await runTool({
      toolName,
      args,
      reason: `custom_comfy_ui ${action}`,
    });

    const rawResult = (unwrapToolResult(response) || {}) as Record<string, any>;
    const result = extractResultPayload(rawResult);

    output.result = result;
    output.message =
      (typeof result.message === 'string' && result.message) ||
      `Executed ${toolName} action "${mappedAction}".`;

    if (result.success === false) {
      output.success = false;
      output.error = (result.error as string) || `${toolName} returned success=false.`;
    }
  } catch (error) {
    output.success = false;
    output.error = error instanceof Error ? error.message : String(error);
  }

  console.log(JSON.stringify(output, null, 2));
};

run().catch(error => {
  const output: ComfyUiOutput = {
    success: false,
    action: 'status',
    error: error instanceof Error ? error.message : String(error),
  };
  console.log(JSON.stringify(output, null, 2));
  process.exit(1);
});
