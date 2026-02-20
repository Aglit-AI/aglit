#!/usr/bin/env -S npx ts-node
import { spawn } from 'child_process';
import { resolveToolInput } from './shared/args';

type ComfyUiAction = 'status' | 'open_ui';

type ComfyUiOutput = {
  success: boolean;
  action: ComfyUiAction;
  message?: string;
  error?: string;
  result?: Record<string, unknown>;
};

const DEFAULT_PORT = 8188;

const parseString = (value: unknown): string | undefined => {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
};

const normalizeAction = (value: unknown): ComfyUiAction => {
  const action = (parseString(value) || 'status') as ComfyUiAction;
  const allowed: ComfyUiAction[] = ['status', 'open_ui'];

  if (!allowed.includes(action)) {
    throw new Error(`Unsupported action "${action}".`);
  }

  return action;
};

const toNumber = (value: unknown, fallback: number): number => {
  const numeric = Number(value);
  return Number.isFinite(numeric) ? numeric : fallback;
};

const fetchWithTimeout = async (url: string, timeoutMs: number): Promise<Response> => {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
};

const openUrl = (url: string): void => {
  try {
    if (process.platform === 'darwin') {
      spawn('open', [url], { detached: true, stdio: 'ignore' }).unref();
      return;
    }
    if (process.platform === 'win32') {
      spawn('cmd', ['/c', 'start', '', url], { detached: true, stdio: 'ignore' }).unref();
      return;
    }
    spawn('xdg-open', [url], { detached: true, stdio: 'ignore' }).unref();
  } catch {
    // ignore
  }
};

const run = async () => {
  const rawInput = resolveToolInput();
  const action = normalizeAction(rawInput.action);
  const port = toNumber((rawInput as any).port, DEFAULT_PORT);
  const timeoutMs = Math.max(250, toNumber((rawInput as any).timeoutMs, 2500));
  const uiUrl = `http://127.0.0.1:${port}`;

  const output: ComfyUiOutput = {
    success: true,
    action,
  };

  try {
    if (action === 'open_ui') {
      openUrl(uiUrl);
      output.result = { opened: true, url: uiUrl, port };
      output.message = `Opened ComfyUI UI: ${uiUrl}`;
      console.log(JSON.stringify(output, null, 2));
      process.exit(0);
      return;
    }

    const statsUrl = `${uiUrl}/system_stats`;
    const response = await fetchWithTimeout(statsUrl, timeoutMs);
    if (!response.ok) {
      output.success = false;
      output.error = `HTTP ${response.status} from ${statsUrl}`;
      output.result = { healthy: false, url: uiUrl, port };
      console.log(JSON.stringify(output, null, 2));
      process.exit(1);
      return;
    }

    output.result = { healthy: true, url: uiUrl, port };
    output.message = `ComfyUI appears to be running: ${uiUrl}`;
  } catch (error) {
    output.success = false;
    output.error = error instanceof Error ? error.message : String(error);
  }

  console.log(JSON.stringify(output, null, 2));
  process.exit(output.success ? 0 : 1);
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
