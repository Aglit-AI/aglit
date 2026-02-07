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

const extractResultPayload = (raw: Record<string, any>): Record<string, unknown> => {
  if (raw && typeof raw.result === 'object' && raw.result !== null) {
    return raw.result as Record<string, unknown>;
  }
  return raw;
};

const buildImageArgs = (
  raw: Record<string, unknown>,
  mappedAction: string
): Record<string, unknown> => {
  const passthroughKeys = [
    'comfyRoot',
    'pythonPath',
    'port',
    'forceInstallRequirements',
    'startupTimeoutMs',
    'prompt',
    'imagePath',
    'maskPath',
    'outputPath',
    'filenamePrefix',
    'width',
    'height',
    'steps',
    'guidance',
    'seed',
    'timeoutMs',
  ] as const;

  const args: Record<string, unknown> = {
    action: mappedAction,
  };

  for (const key of passthroughKeys) {
    if (raw[key] !== undefined) {
      args[key] = raw[key];
    }
  }

  return args;
};

const run = async () => {
  const rawInput = resolveToolInput();
  const action = normalizeAction(rawInput.action);
  const mappedAction = mapAction(action);

  const output: ComfyUiOutput = {
    success: true,
    action,
  };

  try {
    const args = buildImageArgs(rawInput, mappedAction);

    const response = await runTool({
      toolName: 'p1_image',
      args,
      reason: `custom_comfy_ui ${action}`,
    });

    const rawResult = (unwrapToolResult(response) || {}) as Record<string, any>;
    const result = extractResultPayload(rawResult);

    output.result = result;
    output.message =
      (typeof result.message === 'string' && result.message) ||
      `Executed p1_image action "${mappedAction}".`;

    if (result.success === false) {
      output.success = false;
      output.error = (result.error as string) || 'p1_image returned success=false.';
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
