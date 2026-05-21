#!/usr/bin/env -S node --experimental-strip-types
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const MESHY_API_BASE_URL = 'https://api.meshy.ai';
const MESHY_DUMMY_API_KEY = 'msy_dummy_api_key_for_test_mode_12345678';
const DEFAULT_POLL_TIMEOUT_MS = 180_000;
const DEFAULT_POLL_INTERVAL_MS = 5_000;

type JsonRecord = Record<string, unknown>;

export type MeshyApiSmokeOptions = {
  apiKey?: string;
  useDummyKey?: boolean;
  checkBalance?: boolean;
  listTasks?: boolean;
  createPreview?: boolean;
  poll?: boolean;
  prompt?: string;
  allowRealCreditSpend?: boolean;
  pollTimeoutMs?: number;
  pollIntervalMs?: number;
};

export type MeshyApiSmokeResult = {
  ok: boolean;
  keyMode: 'dummy' | 'real';
  apiBaseUrl: string;
  balance?: unknown;
  listedTasks?: { count: number; firstTaskId?: string; firstTaskStatus?: string };
  createdPreviewTaskId?: string;
  previewTask?: JsonRecord;
  errors: Array<{ step: string; message: string; status?: number; body?: unknown }>;
};

type CliFlags = MeshyApiSmokeOptions & {
  json?: boolean;
  help?: boolean;
};

export function redactMeshyApiKey(value: string | undefined): string {
  const key = String(value || '').trim();
  if (!key) return '';
  if (key === MESHY_DUMMY_API_KEY) return 'msy_dummy_api_key_for_test_mode_12345678';
  if (key.length <= 10) return '<redacted>';
  return `${key.slice(0, 4)}...${key.slice(-4)}`;
}

function parseDotenvLine(line: string): { key: string; value: string } | null {
  const trimmed = line.trim();
  if (!trimmed || trimmed.startsWith('#')) return null;
  const match = trimmed.match(/^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)=(.*)$/);
  if (!match) return null;
  let value = match[2]?.trim() || '';
  if (
    (value.startsWith('"') && value.endsWith('"')) ||
    (value.startsWith("'") && value.endsWith("'"))
  ) {
    value = value.slice(1, -1);
  }
  return { key: match[1], value };
}

export function loadMeshyApiKeyFromEnvFiles(cwd = process.cwd()): string | undefined {
  const files = ['.env.local', '.env.development', '.env', '.env.shared'];
  for (const name of files) {
    const filePath = path.join(cwd, name);
    if (!fs.existsSync(filePath)) continue;
    const content = fs.readFileSync(filePath, 'utf8');
    for (const line of content.split(/\r?\n/)) {
      const entry = parseDotenvLine(line);
      if (entry?.key === 'MESHY_API_KEY' && entry.value.trim()) {
        return entry.value.trim();
      }
    }
  }
  return undefined;
}

function getApiKey(options: MeshyApiSmokeOptions): { apiKey: string; keyMode: 'dummy' | 'real' } {
  if (options.useDummyKey) {
    return { apiKey: MESHY_DUMMY_API_KEY, keyMode: 'dummy' };
  }

  const apiKey =
    options.apiKey?.trim() ||
    process.env.MESHY_API_KEY?.trim() ||
    loadMeshyApiKeyFromEnvFiles()?.trim();
  if (!apiKey) {
    throw new Error(
      'Missing MESHY_API_KEY. Set MESHY_API_KEY or pass --dummy to use Meshy test mode.'
    );
  }
  return { apiKey, keyMode: apiKey === MESHY_DUMMY_API_KEY ? 'dummy' : 'real' };
}

async function readJsonResponse(response: Response): Promise<unknown> {
  const text = await response.text();
  if (!text.trim()) return null;
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

async function meshyFetch<T = unknown>(
  apiKey: string,
  pathName: string,
  init?: RequestInit
): Promise<T> {
  const response = await fetch(`${MESHY_API_BASE_URL}${pathName}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${apiKey}`,
      ...(init?.body ? { 'Content-Type': 'application/json' } : {}),
      ...(init?.headers || {}),
    },
  });
  const body = await readJsonResponse(response);
  if (!response.ok) {
    const message =
      body && typeof body === 'object' && 'message' in body
        ? String((body as { message?: unknown }).message || response.statusText)
        : response.statusText;
    const error = new Error(message) as Error & { status?: number; body?: unknown };
    error.status = response.status;
    error.body = body;
    throw error;
  }
  return body as T;
}

function getErrorRecord(step: string, error: unknown): MeshyApiSmokeResult['errors'][number] {
  const typed = error as Error & { status?: number; body?: unknown };
  return {
    step,
    message: typed?.message || String(error || 'unknown_error'),
    status: typed?.status,
    body: typed?.body,
  };
}

function isTaskTerminal(task: JsonRecord): boolean {
  const status = String(task.status || '').toUpperCase();
  return status === 'SUCCEEDED' || status === 'FAILED' || status === 'CANCELED';
}

async function pollTextTo3dTask(
  apiKey: string,
  taskId: string,
  timeoutMs: number,
  intervalMs: number
): Promise<JsonRecord> {
  const deadline = Date.now() + Math.max(1, timeoutMs);
  let lastTask: JsonRecord | null = null;
  while (Date.now() < deadline) {
    const task = await meshyFetch<JsonRecord>(apiKey, `/openapi/v2/text-to-3d/${taskId}`);
    lastTask = task;
    if (isTaskTerminal(task)) return task;
    await new Promise(resolve => setTimeout(resolve, Math.max(500, intervalMs)));
  }
  throw new Error(
    `Timed out waiting for Meshy task ${taskId}; last status=${String(lastTask?.status || 'unknown')}`
  );
}

export async function runMeshyApiSmoke(
  options: MeshyApiSmokeOptions = {}
): Promise<MeshyApiSmokeResult> {
  const { apiKey, keyMode } = getApiKey(options);
  const result: MeshyApiSmokeResult = {
    ok: true,
    keyMode,
    apiBaseUrl: MESHY_API_BASE_URL,
    errors: [],
  };

  if (options.checkBalance !== false) {
    try {
      result.balance = await meshyFetch(apiKey, '/openapi/v1/balance');
    } catch (error) {
      result.errors.push(getErrorRecord('balance', error));
    }
  }

  if (options.listTasks) {
    try {
      const tasks = await meshyFetch<unknown>(
        apiKey,
        '/openapi/v2/text-to-3d?page_num=1&page_size=3&sort_by=-created_at'
      );
      const list = Array.isArray(tasks) ? tasks : [];
      const first = list[0] && typeof list[0] === 'object' ? (list[0] as JsonRecord) : undefined;
      result.listedTasks = {
        count: list.length,
        firstTaskId: typeof first?.id === 'string' ? first.id : undefined,
        firstTaskStatus: typeof first?.status === 'string' ? first.status : undefined,
      };
    } catch (error) {
      result.errors.push(getErrorRecord('list_tasks', error));
    }
  }

  if (options.createPreview) {
    if (keyMode === 'real' && !options.allowRealCreditSpend) {
      result.errors.push({
        step: 'create_preview',
        message:
          'Refusing to create a real Meshy preview task without --allow-real-credit-spend or MESHY_API_RUN_GENERATION=1.',
      });
    } else {
      try {
        const created = await meshyFetch<JsonRecord>(apiKey, '/openapi/v2/text-to-3d', {
          method: 'POST',
          body: JSON.stringify({
            mode: 'preview',
            prompt: options.prompt || 'a small low-poly calibration cube with rounded edges',
            target_formats: ['glb'],
          }),
        });
        const taskId = typeof created.result === 'string' ? created.result : undefined;
        if (!taskId) {
          throw new Error(`Meshy create response did not include result task id.`);
        }
        result.createdPreviewTaskId = taskId;
        if (options.poll) {
          result.previewTask = await pollTextTo3dTask(
            apiKey,
            taskId,
            options.pollTimeoutMs ?? DEFAULT_POLL_TIMEOUT_MS,
            options.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS
          );
        }
      } catch (error) {
        result.errors.push(getErrorRecord('create_preview', error));
      }
    }
  }

  result.ok = result.errors.length === 0;
  return result;
}

function parseCliFlags(argv: string[]): CliFlags {
  const flags: CliFlags = {};
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--help' || arg === '-h') flags.help = true;
    else if (arg === '--dummy') flags.useDummyKey = true;
    else if (arg === '--real') flags.useDummyKey = false;
    else if (arg === '--no-balance') flags.checkBalance = false;
    else if (arg === '--balance') flags.checkBalance = true;
    else if (arg === '--list') flags.listTasks = true;
    else if (arg === '--create-preview') flags.createPreview = true;
    else if (arg === '--poll') flags.poll = true;
    else if (arg === '--json') flags.json = true;
    else if (arg === '--allow-real-credit-spend') flags.allowRealCreditSpend = true;
    else if (arg === '--prompt') {
      flags.prompt = argv[index + 1] || '';
      index += 1;
    } else if (arg === '--poll-timeout-ms') {
      flags.pollTimeoutMs = Number(argv[index + 1] || '');
      index += 1;
    }
  }

  if (process.env.MESHY_API_RUN_GENERATION === '1') {
    flags.allowRealCreditSpend = true;
  }
  return flags;
}

function printHelp(): void {
  process.stdout.write(`Meshy API smoke test

Usage:
  node --experimental-strip-types packages/default-workspace/src/tools/custom_web_meshy_ai/meshy-api-smoke.ts [flags]

Safe checks:
  --balance                  Check authenticated Meshy credit balance (default)
  --list                     List the latest text-to-3D tasks
  --dummy                    Use Meshy's documented no-credit test key

Generation checks:
  --create-preview           Create a text-to-3D preview task
  --poll                     Poll the created preview task until terminal status
  --allow-real-credit-spend  Permit real-key generation that may consume Meshy credits
  --prompt <text>            Prompt used for preview generation

Output:
  --json                     Emit JSON only
`);
}

function sanitizeResultForConsole(result: MeshyApiSmokeResult): MeshyApiSmokeResult {
  return JSON.parse(JSON.stringify(result)) as MeshyApiSmokeResult;
}

async function runCli(): Promise<void> {
  const flags = parseCliFlags(process.argv.slice(2));
  if (flags.help) {
    printHelp();
    return;
  }

  const key = flags.useDummyKey
    ? MESHY_DUMMY_API_KEY
    : process.env.MESHY_API_KEY || loadMeshyApiKeyFromEnvFiles();
  if (!flags.json) {
    process.stdout.write(
      `[MeshyAPI] key=${redactMeshyApiKey(key)} mode=${flags.useDummyKey ? 'dummy' : 'real/env'}\n`
    );
  }

  const result = await runMeshyApiSmoke(flags);
  const sanitized = sanitizeResultForConsole(result);
  process.stdout.write(`${JSON.stringify(sanitized, null, 2)}\n`);
  if (!result.ok) process.exitCode = 1;
}

const entryPath = process.argv[1] ? path.resolve(process.argv[1]) : '';
const currentPath = fileURLToPath(import.meta.url);
if (entryPath === currentPath) {
  void runCli().catch(error => {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  });
}

