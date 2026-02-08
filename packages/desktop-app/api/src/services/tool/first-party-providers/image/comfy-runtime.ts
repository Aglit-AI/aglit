import { randomUUID } from 'crypto';
import { spawn, spawnSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import * as net from 'net';

import { PathManager } from '../../../../utils/path-manager';
import { ComfyRunPromptResult, executeComfyPrompt, stageComfyImageInput } from './comfy-prompt';

export { executeComfyPrompt, stageComfyImageInput, type ComfyRunPromptResult };

export type ComfyInstallResult = {
  installed: boolean;
  comfyRoot: string;
  pythonPath: string;
  createdClone: boolean;
  createdVenv: boolean;
  installedRequirements: boolean;
  notes: string[];
};

export type ComfyRuntimeStatus = {
  installed: boolean;
  running: boolean;
  healthy: boolean;
  comfyRoot: string;
  pythonPath: string;
  port: number;
  pid?: number;
  logPath: string;
  models: {
    flux2Klein4b: boolean;
    fluxFillDev: boolean;
  };
  missingModels: string[];
};

export type ComfyStartResult = {
  started: boolean;
  alreadyRunning: boolean;
  comfyRoot: string;
  pythonPath: string;
  port: number;
  pid?: number;
  logPath: string;
};

export type ComfyStopResult = {
  stopped: boolean;
  wasRunning: boolean;
  pid?: number;
};

const DEFAULT_PORT = 8188;
const COMFY_REPO_URL = 'https://github.com/comfyanonymous/ComfyUI.git';
const RUNTIME_DIRNAME = 'image-runtime';
const STATE_FILENAME = 'comfy-runtime.json';
const LOG_FILENAME = 'comfy-server.log';

// Flux2 weights come in multiple quantization variants. On macOS (MPS) we
// generally prefer non-FP8/FP4 weights for compatibility.
const FLUX2_REQUIRED_GROUPS: string[][] =
  process.platform === 'darwin'
    ? [
        ['models/unet/flux-2-klein-4b.safetensors', 'models/unet/flux-2-klein-4b-fp8.safetensors'],
        [
          'models/text_encoders/qwen_3_4b.safetensors',
          'models/text_encoders/qwen_3_4b_fp4_flux2.safetensors',
        ],
        ['models/vae/flux2-vae.safetensors'],
      ]
    : [
        ['models/unet/flux-2-klein-4b-fp8.safetensors', 'models/unet/flux-2-klein-4b.safetensors'],
        [
          'models/text_encoders/qwen_3_4b_fp4_flux2.safetensors',
          'models/text_encoders/qwen_3_4b.safetensors',
        ],
        ['models/vae/flux2-vae.safetensors'],
      ];

const FLUX_FILL_REQUIRED_FILES = [
  'models/unet/black-forest-labs_FLUX.1-Fill-dev_flux1-fill-dev_fp8.safetensors',
  'models/vae/dev_vae.safetensors',
  'models/clip/clip_l.safetensors',
  'models/clip/t5xxl_fp8_e4m3fn.safetensors',
];

type RuntimeState = {
  pid?: number;
  comfyRoot: string;
  pythonPath: string;
  port: number;
  startedAt: string;
};

type RunCommandResult = {
  ok: boolean;
  stdout: string;
  stderr: string;
};

const runtimeDir = (): string => {
  const dir = path.join(PathManager.getUserDataPath(), RUNTIME_DIRNAME);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
};

const statePath = (): string => path.join(runtimeDir(), STATE_FILENAME);

export const comfyLogPath = (): string => path.join(runtimeDir(), LOG_FILENAME);

const toNumber = (value: unknown, fallback: number): number => {
  const numeric = Number(value);
  return Number.isFinite(numeric) ? numeric : fallback;
};

const hasCommand = (command: string): boolean => {
  try {
    const probe = process.platform === 'win32' ? 'where' : 'which';
    const result = spawnSync(probe, [command], {
      stdio: 'ignore',
      windowsHide: true,
      shell: process.platform === 'win32',
    });
    return result.status === 0;
  } catch {
    return false;
  }
};

const runCommand = (command: string, args: string[], cwd?: string): RunCommandResult => {
  try {
    const result = spawnSync(command, args, {
      cwd,
      encoding: 'utf8',
      windowsHide: true,
      shell: process.platform === 'win32' && /^(py|python|python3)$/i.test(command),
    });

    if (result.status === 0) {
      return {
        ok: true,
        stdout: result.stdout || '',
        stderr: result.stderr || '',
      };
    }

    return {
      ok: false,
      stdout: result.stdout || '',
      stderr: result.stderr || `Command exited with status ${result.status}`,
    };
  } catch (error) {
    return {
      ok: false,
      stdout: '',
      stderr: error instanceof Error ? error.message : String(error),
    };
  }
};

const readState = (): RuntimeState | null => {
  try {
    const file = statePath();
    if (!fs.existsSync(file)) return null;
    const raw = fs.readFileSync(file, 'utf8');
    const parsed = JSON.parse(raw) as RuntimeState;
    if (!parsed || typeof parsed !== 'object') return null;
    if (!parsed.comfyRoot || !parsed.pythonPath || !parsed.port) return null;
    return parsed;
  } catch {
    return null;
  }
};

const writeState = (state: RuntimeState): void => {
  fs.writeFileSync(statePath(), JSON.stringify(state, null, 2), 'utf8');
};

const clearState = (): void => {
  const file = statePath();
  if (fs.existsSync(file)) {
    fs.unlinkSync(file);
  }
};

const resolveWindowsComfySibling = (): string => {
  try {
    const sibling = path.resolve(process.cwd(), '..', 'ComfyUI');
    if (fs.existsSync(sibling)) {
      return sibling;
    }
  } catch {
    // ignore
  }
  return '';
};

export const resolveComfyRoot = (explicit?: string): string => {
  if (explicit && explicit.trim()) {
    return path.resolve(explicit.trim());
  }

  const env = process.env.AGLIT_COMFYUI_ROOT || process.env.COMFYUI_ROOT;
  if (env && env.trim()) {
    return path.resolve(env.trim());
  }

  if (process.platform === 'win32') {
    const sibling = resolveWindowsComfySibling();
    if (sibling) {
      return sibling;
    }
  }

  return path.join(PathManager.getUserDataPath(), 'comfyui');
};

const resolveSystemPython = (): string | null => {
  const envPython = process.env.AGLIT_PYTHON_PATH || process.env.PYTHON_PATH;
  if (envPython && envPython.trim()) {
    return envPython.trim();
  }

  const candidates = process.platform === 'win32' ? ['python', 'py'] : ['python3', 'python'];
  for (const candidate of candidates) {
    if (hasCommand(candidate)) {
      return candidate;
    }
  }

  return null;
};

export const resolveComfyPythonPath = (comfyRoot: string, explicit?: string): string => {
  if (explicit && explicit.trim()) {
    return path.resolve(explicit.trim());
  }

  const venvPython =
    process.platform === 'win32'
      ? path.join(comfyRoot, '.venv', 'Scripts', 'python.exe')
      : path.join(comfyRoot, '.venv', 'bin', 'python');

  if (fs.existsSync(venvPython)) {
    return venvPython;
  }

  return resolveSystemPython() || 'python';
};

const pidAlive = (pid?: number): boolean => {
  if (!pid || !Number.isFinite(pid)) {
    return false;
  }
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

const isPortInUse = async (port: number): Promise<boolean> => {
  // Fast, cross-platform check. If something is listening we will get EADDRINUSE.
  return await new Promise(resolve => {
    const server = net.createServer();
    server.once('error', (err: any) => {
      resolve(Boolean(err && err.code === 'EADDRINUSE'));
    });
    server.once('listening', () => {
      server.close(() => resolve(false));
    });
    server.listen(port, '127.0.0.1');
  });
};

const pidsListeningOnPort = (port: number): number[] => {
  // Best-effort. If lsof is unavailable or blocked, return empty list.
  try {
    if (process.platform === 'win32') return [];
    const result = runCommand('lsof', ['-nP', '-t', `-iTCP:${port}`, '-sTCP:LISTEN']);
    if (!result.ok) return [];
    return result.stdout
      .split('\n')
      .map(line => Number(line.trim()))
      .filter(n => Number.isFinite(n) && n > 0);
  } catch {
    return [];
  }
};

const fetchJson = async (
  url: string,
  options?: RequestInit,
  timeoutMs = 10000
): Promise<Record<string, any>> => {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<Response>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`Timed out fetching ${url}`)), timeoutMs);
  });

  try {
    const response = (await Promise.race([fetch(url, options), timeout])) as Response;
    if (!response.ok) {
      throw new Error(`HTTP ${response.status} for ${url}`);
    }
    return (await response.json()) as Record<string, any>;
  } finally {
    if (timer) {
      clearTimeout(timer);
    }
  }
};

const serverStatsUrl = (port: number): string => `http://127.0.0.1:${port}/system_stats`;

export const isComfyHealthy = async (port: number): Promise<boolean> => {
  try {
    await fetchJson(serverStatsUrl(port), undefined, 2500);
    return true;
  } catch {
    return false;
  }
};

const waitForHealthy = async (port: number, timeoutMs: number): Promise<boolean> => {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (await isComfyHealthy(port)) {
      return true;
    }
    await new Promise(resolve => setTimeout(resolve, 1000));
  }
  return false;
};

const modelCheck = (
  comfyRoot: string,
  requiredGroups: string[][]
): { ok: boolean; missing: string[] } => {
  const missing: string[] = [];
  for (const group of requiredGroups) {
    const exists = group.some(relativePath => fs.existsSync(path.join(comfyRoot, relativePath)));
    if (!exists) {
      missing.push(group[0]);
    }
  }
  return { ok: missing.length === 0, missing };
};

export const getComfyStatus = async (params?: {
  comfyRoot?: string;
  pythonPath?: string;
  port?: number;
}): Promise<ComfyRuntimeStatus> => {
  const comfyRoot = resolveComfyRoot(params?.comfyRoot);
  const pythonPath = resolveComfyPythonPath(comfyRoot, params?.pythonPath);
  const port = toNumber(params?.port, readState()?.port ?? DEFAULT_PORT);

  const installed = fs.existsSync(path.join(comfyRoot, 'main.py'));
  const healthy = installed ? await isComfyHealthy(port) : false;

  const state = readState();
  const running = healthy || (state?.port === port && pidAlive(state?.pid));

  if (!running && state?.port === port && !healthy && !pidAlive(state?.pid)) {
    clearState();
  }

  const flux2 = modelCheck(comfyRoot, FLUX2_REQUIRED_GROUPS);
  const fluxFill = modelCheck(
    comfyRoot,
    FLUX_FILL_REQUIRED_FILES.map(relativePath => [relativePath])
  );

  return {
    installed,
    running,
    healthy,
    comfyRoot,
    pythonPath,
    port,
    pid: state?.port === port ? state?.pid : undefined,
    logPath: comfyLogPath(),
    models: {
      flux2Klein4b: flux2.ok,
      fluxFillDev: fluxFill.ok,
    },
    missingModels: [...flux2.missing, ...fluxFill.missing],
  };
};

export const ensureComfyInstalled = async (params?: {
  comfyRoot?: string;
  pythonPath?: string;
  forceInstallRequirements?: boolean;
}): Promise<ComfyInstallResult> => {
  const comfyRoot = resolveComfyRoot(params?.comfyRoot);
  const notes: string[] = [];

  let createdClone = false;
  if (!fs.existsSync(path.join(comfyRoot, 'main.py'))) {
    fs.mkdirSync(path.dirname(comfyRoot), { recursive: true });
    const clone = runCommand('git', ['clone', '--depth', '1', COMFY_REPO_URL, comfyRoot]);
    if (!clone.ok) {
      throw new Error(`Failed to clone ComfyUI: ${clone.stderr || clone.stdout}`);
    }
    createdClone = true;
    notes.push(`Cloned ComfyUI into ${comfyRoot}`);
  }

  const systemPython = resolveSystemPython();
  if (!systemPython) {
    throw new Error('Python was not found on PATH. Install Python 3.10+ first.');
  }

  const venvPython =
    process.platform === 'win32'
      ? path.join(comfyRoot, '.venv', 'Scripts', 'python.exe')
      : path.join(comfyRoot, '.venv', 'bin', 'python');

  let createdVenv = false;
  if (!fs.existsSync(venvPython)) {
    const venv = runCommand(systemPython, ['-m', 'venv', '.venv'], comfyRoot);
    if (!venv.ok) {
      throw new Error(`Failed to create ComfyUI virtualenv: ${venv.stderr || venv.stdout}`);
    }
    createdVenv = true;
    notes.push('Created ComfyUI virtualenv (.venv)');
  }

  const pythonPath = resolveComfyPythonPath(comfyRoot, params?.pythonPath);

  let installedRequirements = false;
  const shouldInstallReqs =
    params?.forceInstallRequirements === true || createdClone || createdVenv;
  if (shouldInstallReqs) {
    runCommand(pythonPath, ['-m', 'pip', 'install', '--upgrade', 'pip'], comfyRoot);

    const requirements = runCommand(
      pythonPath,
      ['-m', 'pip', 'install', '-r', 'requirements.txt'],
      comfyRoot
    );
    if (!requirements.ok) {
      throw new Error(
        `Failed installing ComfyUI requirements: ${requirements.stderr || requirements.stdout}`
      );
    }
    installedRequirements = true;
    notes.push('Installed ComfyUI Python requirements');
  }

  return {
    installed: true,
    comfyRoot,
    pythonPath,
    createdClone,
    createdVenv,
    installedRequirements,
    notes,
  };
};

const openBrowser = (url: string): void => {
  try {
    if (process.platform === 'win32') {
      const child = spawn('cmd', ['/c', 'start', '', url], {
        detached: true,
        windowsHide: true,
        stdio: 'ignore',
      });
      child.unref();
      return;
    }

    if (process.platform === 'darwin') {
      const child = spawn('open', [url], {
        detached: true,
        stdio: 'ignore',
      });
      child.unref();
      return;
    }

    if (hasCommand('xdg-open')) {
      const child = spawn('xdg-open', [url], {
        detached: true,
        stdio: 'ignore',
      });
      child.unref();
    }
  } catch {
    // best effort
  }
};

export const startComfyServer = async (params?: {
  comfyRoot?: string;
  pythonPath?: string;
  port?: number;
  headed?: boolean;
  startupTimeoutMs?: number;
}): Promise<ComfyStartResult> => {
  const comfyRoot = resolveComfyRoot(params?.comfyRoot);
  const pythonPath = resolveComfyPythonPath(comfyRoot, params?.pythonPath);
  const port = toNumber(params?.port, readState()?.port ?? DEFAULT_PORT);

  if (!fs.existsSync(path.join(comfyRoot, 'main.py'))) {
    throw new Error(`ComfyUI is not installed at ${comfyRoot}. Run install first.`);
  }

  const alreadyHealthy = await isComfyHealthy(port);
  if (alreadyHealthy) {
    if (params?.headed) {
      openBrowser(`http://127.0.0.1:${port}`);
    }
    const state = readState();
    return {
      started: false,
      alreadyRunning: true,
      comfyRoot,
      pythonPath,
      port,
      pid: state?.pid,
      logPath: comfyLogPath(),
    };
  }

  // If something is already bound but unhealthy, try to stop it to avoid
  // starting multiple ComfyUI instances and OOMing on macOS.
  if (await isPortInUse(port)) {
    const state = readState();
    const statePid = state?.port === port ? state?.pid : undefined;
    if (statePid && pidAlive(statePid)) {
      killProcess(statePid);
    } else {
      for (const listenerPid of pidsListeningOnPort(port)) {
        if (pidAlive(listenerPid)) {
          killProcess(listenerPid);
        }
      }
    }
    clearState();
    // Give the OS a moment to release the port.
    await new Promise(resolve => setTimeout(resolve, 500));
  }

  const logFile = comfyLogPath();
  fs.mkdirSync(path.dirname(logFile), { recursive: true });
  const fd = fs.openSync(logFile, 'a');

  const args = [
    'main.py',
    '--listen',
    '127.0.0.1',
    '--port',
    String(port),
    '--disable-auto-launch',
  ];

  // macOS safety defaults: ComfyUI + Flux can easily OOM unified memory if we
  // don't run in low VRAM mode.
  if (process.platform === 'darwin') {
    args.push('--use-split-cross-attention', '--lowvram', '--cache-lru', '1');
  }

  const child = spawn(pythonPath, args, {
    cwd: comfyRoot,
    detached: true,
    windowsHide: true,
    stdio: ['ignore', fd, fd],
    env:
      process.platform === 'darwin'
        ? { ...process.env, PYTORCH_ENABLE_MPS_FALLBACK: '1' }
        : process.env,
    shell: process.platform === 'win32' && /^(py|python|python3)$/i.test(pythonPath),
  });
  child.unref();
  fs.closeSync(fd);

  writeState({
    pid: child.pid,
    comfyRoot,
    pythonPath,
    port,
    startedAt: new Date().toISOString(),
  });

  const timeoutMs = toNumber(params?.startupTimeoutMs, 120000);
  const healthy = await waitForHealthy(port, timeoutMs);
  if (!healthy) {
    throw new Error(
      `ComfyUI did not become healthy within ${timeoutMs}ms. Check logs at ${logFile}.`
    );
  }

  if (params?.headed) {
    openBrowser(`http://127.0.0.1:${port}`);
  }

  return {
    started: true,
    alreadyRunning: false,
    comfyRoot,
    pythonPath,
    port,
    pid: child.pid,
    logPath: logFile,
  };
};

const killProcess = (pid: number): void => {
  if (process.platform === 'win32') {
    runCommand('taskkill', ['/PID', String(pid), '/T', '/F']);
    return;
  }

  try {
    process.kill(pid, 'SIGTERM');
  } catch {
    // ignore
  }

  const start = Date.now();
  while (Date.now() - start < 3000) {
    if (!pidAlive(pid)) {
      return;
    }
  }

  try {
    process.kill(pid, 'SIGKILL');
  } catch {
    // ignore
  }
};

export const stopComfyServer = async (params?: {
  port?: number;
  pid?: number;
}): Promise<ComfyStopResult> => {
  const port = toNumber(params?.port, readState()?.port ?? DEFAULT_PORT);
  const state = readState();

  const pid = toNumber(params?.pid, state?.port === port ? (state?.pid ?? 0) : 0);
  const healthyBefore = await isComfyHealthy(port);

  if (pid && pidAlive(pid)) {
    killProcess(pid);
  }

  // If state is stale or missing, also kill any listener on the port.
  if (!healthyBefore) {
    for (const listenerPid of pidsListeningOnPort(port)) {
      if (listenerPid !== pid && pidAlive(listenerPid)) {
        killProcess(listenerPid);
      }
    }
  }

  clearState();

  const healthyAfter = await isComfyHealthy(port);

  return {
    stopped: healthyBefore && !healthyAfter,
    wasRunning: healthyBefore || Boolean(pid),
    pid: pid || undefined,
  };
};

export const openComfyUi = (port: number): void => {
  openBrowser(`http://127.0.0.1:${port}`);
};

export const describeMissingModelHint = (status: ComfyRuntimeStatus): string | null => {
  if (status.missingModels.length === 0) {
    return null;
  }

  const formatted = status.missingModels.map(item => `- ${item}`).join('\n');
  return `Required model files are missing in ${status.comfyRoot}:\n${formatted}`;
};

export const formatRunCommandPreview = (command: string, args: string[], cwd: string): string => {
  const quote = (value: string): string => {
    if (process.platform === 'win32') {
      return `"${value.replace(/\"/g, '\\\"')}"`;
    }
    return `'${value.replace(/'/g, "'\\''")}'`;
  };

  const rendered = [quote(command), ...args.map(arg => quote(arg))].join(' ');
  return `cd ${quote(cwd)} && ${rendered}`;
};
