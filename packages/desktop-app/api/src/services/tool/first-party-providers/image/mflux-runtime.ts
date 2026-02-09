import { spawn, spawnSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import { PathManager } from '../../../../utils/path-manager';
import { getMfluxWorkerScriptContent } from './mflux-worker-template';

export type MfluxInstallResult = {
  installed: boolean;
  mfluxRoot: string;
  pythonPath: string;
  createdVenv: boolean;
  installedRequirements: boolean;
  notes: string[];
  logPath: string;
};

type RunResult = {
  ok: boolean;
  code: number | null;
  stdout: string;
  stderr: string;
  elapsedMs: number;
};

const RUNTIME_DIRNAME = 'image-runtime';
const MFLUX_DIRNAME = 'mflux-runtime';
const LOG_FILENAME = 'mflux-runtime.log';
const OUTPUT_DIRNAME = 'mflux-output';
const WORKER_FILENAME = 'mflux-worker.py';

const runtimeDir = (): string => {
  const dir = path.join(PathManager.getUserDataPath(), RUNTIME_DIRNAME);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
};

export const mfluxLogPath = (): string => path.join(runtimeDir(), LOG_FILENAME);

export const resolveMfluxRoot = (override?: string): string => {
  if (override && override.trim()) return path.resolve(override.trim());
  return path.join(PathManager.getUserDataPath(), MFLUX_DIRNAME);
};

const resolveSystemPython = (): string | null => {
  const candidates = process.platform === 'win32' ? ['python', 'py'] : ['python3', 'python'];
  for (const cmd of candidates) {
    try {
      const res = spawnSync(cmd, ['--version'], { stdio: 'ignore' });
      if (res.status === 0) return cmd;
    } catch {
      // keep going
    }
  }
  return null;
};

const runCommand = async (
  cmd: string,
  args: string[],
  cwd?: string,
  env?: NodeJS.ProcessEnv
): Promise<RunResult> => {
  const start = Date.now();
  return await new Promise(resolve => {
    const child = spawn(cmd, args, {
      cwd,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    let stdout = '';
    let stderr = '';
    child.stdout?.on('data', chunk => {
      stdout += String(chunk);
    });
    child.stderr?.on('data', chunk => {
      stderr += String(chunk);
    });
    child.on('close', code => {
      resolve({
        ok: code === 0,
        code,
        stdout,
        stderr,
        elapsedMs: Date.now() - start,
      });
    });
    child.on('error', err => {
      resolve({
        ok: false,
        code: null,
        stdout,
        stderr: `${stderr}\n${String(err)}`.trim(),
        elapsedMs: Date.now() - start,
      });
    });
  });
};

const mfluxVenvPythonPath = (mfluxRoot: string): string => {
  return process.platform === 'win32'
    ? path.join(mfluxRoot, '.venv', 'Scripts', 'python.exe')
    : path.join(mfluxRoot, '.venv', 'bin', 'python');
};

const mfluxBinPath = (mfluxRoot: string, binName: string): string => {
  return process.platform === 'win32'
    ? path.join(mfluxRoot, '.venv', 'Scripts', `${binName}.exe`)
    : path.join(mfluxRoot, '.venv', 'bin', binName);
};

const appendLog = (text: string): void => {
  const logFile = mfluxLogPath();
  fs.mkdirSync(path.dirname(logFile), { recursive: true });
  fs.appendFileSync(logFile, text.endsWith(os.EOL) ? text : `${text}${os.EOL}`);
};

let mfluxInstallPromise: Promise<MfluxInstallResult> | null = null;

export const ensureMfluxInstalled = async (params?: {
  mfluxRoot?: string;
  pythonPath?: string;
  forceInstallRequirements?: boolean;
}): Promise<MfluxInstallResult> => {
  if (mfluxInstallPromise) return await mfluxInstallPromise;
  mfluxInstallPromise = (async () => {
    const mfluxRoot = resolveMfluxRoot(params?.mfluxRoot);
    fs.mkdirSync(mfluxRoot, { recursive: true });

    const notes: string[] = [];
    const logPath = mfluxLogPath();

    const systemPython = params?.pythonPath?.trim() || resolveSystemPython();
    if (!systemPython) {
      throw new Error('Python was not found on PATH. Install Python 3.10+ first.');
    }

    const venvPython = mfluxVenvPythonPath(mfluxRoot);
    let createdVenv = false;
    if (!fs.existsSync(venvPython)) {
      const venv = await runCommand(systemPython, ['-m', 'venv', '.venv'], mfluxRoot);
      appendLog(`[mflux] create venv: ${venv.ok ? 'ok' : 'fail'} (${venv.elapsedMs}ms)`);
      if (!venv.ok) {
        throw new Error(`Failed to create MFLUX virtualenv: ${venv.stderr || venv.stdout}`);
      }
      createdVenv = true;
      notes.push('Created MFLUX virtualenv (.venv)');
    }

    let installedRequirements = false;
    const shouldInstall =
      params?.forceInstallRequirements === true ||
      createdVenv ||
      !fs.existsSync(mfluxBinPath(mfluxRoot, 'mflux-generate-flux2'));
    if (shouldInstall) {
      const pipUp = await runCommand(
        venvPython,
        ['-m', 'pip', 'install', '--upgrade', 'pip'],
        mfluxRoot
      );
      appendLog(`[mflux] pip upgrade: ${pipUp.ok ? 'ok' : 'fail'} (${pipUp.elapsedMs}ms)`);

      const install = await runCommand(
        venvPython,
        ['-m', 'pip', 'install', '--upgrade', 'mflux'],
        mfluxRoot
      );
      appendLog(
        `[mflux] pip install mflux: ${install.ok ? 'ok' : 'fail'} (${install.elapsedMs}ms)`
      );
      if (!install.ok) {
        throw new Error(`Failed installing mflux: ${install.stderr || install.stdout}`);
      }
      installedRequirements = true;
      notes.push('Installed/updated mflux in virtualenv');
    }

    return {
      installed: true,
      mfluxRoot,
      pythonPath: venvPython,
      createdVenv,
      installedRequirements,
      notes,
      logPath,
    };
  })();

  try {
    return await mfluxInstallPromise;
  } finally {
    // Allow retries on failure (e.g. transient network issues).
    mfluxInstallPromise = null;
  }
};

const mfluxOutputDir = (): string => {
  const dir = path.join(runtimeDir(), OUTPUT_DIRNAME);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
};

const mfluxRunLockByModel = new Map<string, Promise<void>>();
const withMfluxRunLock = async <T>(key: string, fn: () => Promise<T>): Promise<T> => {
  const prev = mfluxRunLockByModel.get(key) ?? Promise.resolve();
  let release: () => void = () => {};
  const next = new Promise<void>(resolve => {
    release = resolve;
  });
  mfluxRunLockByModel.set(
    key,
    prev.then(() => next)
  );
  await prev;
  try {
    return await fn();
  } finally {
    release();
    // cleanup when chain is done
    if (mfluxRunLockByModel.get(key) === next) {
      mfluxRunLockByModel.delete(key);
    }
  }
};

const baseEnv = (): NodeJS.ProcessEnv => {
  const hfHome = path.join(PathManager.getUserDataPath(), 'hf-cache');
  fs.mkdirSync(hfHome, { recursive: true });
  return {
    ...process.env,
    HF_HOME: hfHome,
    TRANSFORMERS_CACHE: path.join(hfHome, 'transformers'),
    HUGGINGFACE_HUB_CACHE: path.join(hfHome, 'hub'),
  };
};

type WorkerRequest = { id: string; method: string; params?: any };
type WorkerResponse = { id?: string; ok?: boolean; result?: any; error?: string };

export type MfluxWorkerStatus = {
  running: boolean;
  pid?: number;
  loaded?: {
    flux2?: { quantize?: number | null } | null;
    seedvr2?: { quantize?: number | null } | null;
  };
};

const pidAlive = (pid?: number): boolean => {
  if (!pid || !Number.isFinite(pid)) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

const workerScriptPath = (): string => path.join(runtimeDir(), WORKER_FILENAME);

const ensureWorkerScript = (): string => {
  const scriptPath = workerScriptPath();
  const content = getMfluxWorkerScriptContent();

  try {
    const existing = fs.existsSync(scriptPath) ? fs.readFileSync(scriptPath, 'utf8') : '';
    if (existing !== content) fs.writeFileSync(scriptPath, content, 'utf8');
  } catch {
    fs.writeFileSync(scriptPath, content, 'utf8');
  }
  return scriptPath;
};

class MfluxWorkerClient {
  private child: ReturnType<typeof spawn>;
  private buffer = '';
  private pending = new Map<
    string,
    { resolve: (value: any) => void; reject: (err: Error) => void; timer: NodeJS.Timeout }
  >();
  private lastLoaded: MfluxWorkerStatus['loaded'] | undefined;

  constructor(child: ReturnType<typeof spawn>) {
    this.child = child;
    child.stdout?.on('data', chunk => this.onStdout(String(chunk)));
    child.stderr?.on('data', chunk => appendLog(`[mflux-worker][stderr] ${String(chunk)}`.trim()));
    child.on('exit', code => {
      appendLog(`[mflux-worker] exit code=${code ?? 'null'}`);
      const err = new Error(`mflux worker exited (code ${code ?? 'null'})`);
      for (const [, entry] of this.pending) {
        clearTimeout(entry.timer);
        entry.reject(err);
      }
      this.pending.clear();
    });
  }

  get pid(): number | undefined {
    return this.child.pid ?? undefined;
  }

  get loaded(): MfluxWorkerStatus['loaded'] | undefined {
    return this.lastLoaded;
  }

  private onStdout(text: string): void {
    this.buffer += text;
    while (true) {
      const idx = this.buffer.indexOf('\n');
      if (idx < 0) break;
      const line = this.buffer.slice(0, idx).trim();
      this.buffer = this.buffer.slice(idx + 1);
      if (!line) continue;
      let msg: WorkerResponse | null = null;
      try {
        msg = JSON.parse(line) as WorkerResponse;
      } catch {
        appendLog(`[mflux-worker] non-json: ${line}`);
        continue;
      }
      if (!msg?.id) continue;
      const entry = this.pending.get(msg.id);
      if (!entry) continue;
      clearTimeout(entry.timer);
      this.pending.delete(msg.id);
      if (msg.ok) {
        const loaded = msg.result?.loaded;
        if (loaded && typeof loaded === 'object') this.lastLoaded = loaded;
        entry.resolve(msg.result);
      } else {
        entry.reject(new Error(String(msg.error || 'mflux_worker_error')));
      }
    }
  }

  async request<T = any>(method: string, params: any, timeoutMs: number): Promise<T> {
    const id = `${Date.now().toString(36)}_${Math.random().toString(16).slice(2)}`;
    const payload: WorkerRequest = { id, method, params };
    const line = JSON.stringify(payload) + os.EOL;
    return await new Promise<T>((resolve, reject) => {
      if (!this.child.pid || !pidAlive(this.child.pid)) {
        reject(new Error('mflux worker is not running'));
        return;
      }
      if (!this.child.stdin || this.child.stdin.destroyed) {
        reject(new Error('mflux worker stdin is not available'));
        return;
      }
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`mflux worker timeout after ${timeoutMs}ms`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      try {
        this.child.stdin.write(line);
      } catch (error) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(new Error(`mflux worker write failed: ${String(error)}`));
      }
    });
  }

  kill(): void {
    try {
      this.child.kill('SIGTERM');
    } catch {
      // ignore
    }
  }
}

let workerClient: MfluxWorkerClient | null = null;
let workerStartPromise: Promise<MfluxWorkerClient> | null = null;

const ensureWorkerRunning = async (mfluxRoot: string): Promise<MfluxWorkerClient> => {
  if (workerClient?.pid && pidAlive(workerClient.pid)) return workerClient;
  if (workerStartPromise) return await workerStartPromise;
  workerStartPromise = (async () => {
    const scriptPath = ensureWorkerScript();
    const pythonPath = mfluxVenvPythonPath(mfluxRoot);
    if (!fs.existsSync(pythonPath)) {
      throw new Error('MFLUX venv python not found. Run ensureMfluxInstalled first.');
    }
    appendLog(`[mflux-worker] start: ${pythonPath} -u ${scriptPath}`);
    const child = spawn(pythonPath, ['-u', scriptPath], {
      cwd: mfluxRoot,
      env: baseEnv(),
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });
    workerClient = new MfluxWorkerClient(child);
    return workerClient;
  })();
  try {
    return await workerStartPromise;
  } finally {
    workerStartPromise = null;
  }
};

export const getMfluxWorkerStatus = (): MfluxWorkerStatus => {
  const running = Boolean(workerClient?.pid && pidAlive(workerClient.pid));
  return {
    running,
    pid: running ? workerClient?.pid : undefined,
    loaded: workerClient?.loaded,
  };
};

// Keep the protocol single-flight. Even though we support request ids, the python
// side executes sequentially and interleaving writes is not worth the complexity.
let workerTail: Promise<void> = Promise.resolve();
const withWorkerTail = async <T>(fn: () => Promise<T>): Promise<T> => {
  const prev = workerTail.catch(() => {});
  let release!: () => void;
  const next = new Promise<void>(resolve => (release = resolve));
  workerTail = prev.then(() => next);
  await prev;
  try {
    return await fn();
  } finally {
    release();
  }
};

export const loadMfluxWorkerModels = async (params: {
  mfluxRoot: string;
  quantize?: number;
  loadSeedvr2?: boolean;
  warmup?: boolean;
  warmupWidth?: number;
  warmupHeight?: number;
  warmupSteps?: number;
}): Promise<{ loaded: any; pid?: number }> => {
  return await withWorkerTail(async () => {
    const client = await ensureWorkerRunning(params.mfluxRoot);
    const warmupSteps =
      params.warmup === true && typeof params.warmupSteps === 'number'
        ? Math.max(2, Math.round(params.warmupSteps))
        : params.warmupSteps;
    const result = await client.request<any>(
      'load',
      {
        quantize: typeof params.quantize === 'number' ? params.quantize : null,
        flux2: true,
        seedvr2: Boolean(params.loadSeedvr2),
        warmup: Boolean(params.warmup),
        warmupWidth: params.warmupWidth,
        warmupHeight: params.warmupHeight,
        warmupSteps,
      },
      30 * 60 * 1000
    );
    return { loaded: result.loaded, pid: client.pid };
  });
};

export const unloadMfluxWorker = async (params?: {
  exit?: boolean;
}): Promise<{ stopped: boolean }> => {
  return await withWorkerTail(async () => {
    const client = workerClient;
    if (!client?.pid || !pidAlive(client.pid)) {
      workerClient = null;
      return { stopped: true };
    }
    try {
      await client.request('unload', { exit: params?.exit !== false }, 60_000);
    } catch {
      // ignore and attempt to kill below
    }
    try {
      client.kill();
    } catch {
      // ignore
    }
    const start = Date.now();
    while (Date.now() - start < 2500) {
      if (!pidAlive(client.pid)) break;
      await new Promise(r => setTimeout(r, 100));
    }
    if (pidAlive(client.pid)) {
      try {
        process.kill(client.pid, 'SIGKILL');
      } catch {
        // ignore
      }
    }
    workerClient = null;
    return { stopped: true };
  });
};

export const runMfluxGenerateFlux2 = async (params: {
  mfluxRoot: string;
  prompt: string;
  model?: string; // e.g. flux2-klein-4b
  steps: number;
  width: number;
  height: number;
  seed: number;
  outputPath?: string;
  quantize?: number;
}): Promise<{ outputPath: string; elapsedSec: number; stdout: string; stderr: string }> => {
  const model = params.model?.trim() || 'flux2-klein-4b';
  return await withMfluxRunLock(`flux2:${model}`, async () => {
    const out =
      params.outputPath?.trim() ||
      path.join(mfluxOutputDir(), `p1_image_mflux_generate_${Date.now()}_${model}.png`);

    // If a persistent worker is loaded, prefer it to keep the model warm in memory.
    try {
      const start = Date.now();
      await withWorkerTail(async () => {
        const client = await ensureWorkerRunning(params.mfluxRoot);
        const loadedQ = client.loaded?.flux2?.quantize ?? null;
        const wantQ = typeof params.quantize === 'number' ? params.quantize : null;
        const needsLoad =
          !client.loaded?.flux2 || (typeof params.quantize === 'number' && loadedQ !== wantQ);
        if (needsLoad) {
          await client.request(
            'load',
            {
              quantize: wantQ,
              flux2: true,
              seedvr2: false,
              warmup: false,
            },
            30 * 60 * 1000
          );
        }
        await client.request(
          'generate_flux2',
          {
            seed: params.seed,
            prompt: params.prompt,
            steps: params.steps,
            width: params.width,
            height: params.height,
            guidance: 1.0,
            outputPath: out,
          },
          20 * 60 * 1000
        );
      });
      return {
        outputPath: out,
        elapsedSec: Math.max(0.001, (Date.now() - start) / 1000),
        stdout: '',
        stderr: '',
      };
    } catch (error) {
      appendLog(`[mflux-worker] generate fallback to CLI: ${String(error)}`);
    }

    const bin = mfluxBinPath(params.mfluxRoot, 'mflux-generate-flux2');
    const args = [
      '--model',
      model,
      '--prompt',
      params.prompt,
      '--steps',
      String(params.steps),
      '--seed',
      String(params.seed),
      '--width',
      String(params.width),
      '--height',
      String(params.height),
      '--output',
      out,
    ];
    if (params.quantize && Number.isFinite(params.quantize)) {
      args.push('-q', String(params.quantize));
    }

    appendLog(`[mflux] run: ${bin} ${args.map(a => JSON.stringify(a)).join(' ')}`);
    const result = await runCommand(bin, args, params.mfluxRoot, baseEnv());
    appendLog(`[mflux] exit=${result.code} ok=${result.ok} elapsedMs=${result.elapsedMs}`);
    if (!result.ok) {
      throw new Error(
        `mflux generate failed (code ${result.code}): ${result.stderr || result.stdout}`
      );
    }
    return {
      outputPath: out,
      elapsedSec: Math.max(0.001, result.elapsedMs / 1000),
      stdout: result.stdout,
      stderr: result.stderr,
    };
  });
};

export const runMfluxEditFlux2 = async (params: {
  mfluxRoot: string;
  prompt: string;
  imagePaths: string[];
  model?: string; // e.g. flux2-klein-4b
  steps: number;
  seed: number;
  outputPath?: string;
  quantize?: number;
}): Promise<{ outputPath: string; elapsedSec: number; stdout: string; stderr: string }> => {
  const model = params.model?.trim() || 'flux2-klein-4b';
  return await withMfluxRunLock(`flux2-edit:${model}`, async () => {
    if (!params.imagePaths.length) throw new Error('mflux edit requires at least one image path.');
    const out =
      params.outputPath?.trim() ||
      path.join(mfluxOutputDir(), `p1_image_mflux_edit_${Date.now()}_${model}.png`);

    try {
      const start = Date.now();
      await withWorkerTail(async () => {
        const client = await ensureWorkerRunning(params.mfluxRoot);
        const loadedQ = client.loaded?.flux2?.quantize ?? null;
        const wantQ = typeof params.quantize === 'number' ? params.quantize : null;
        const needsLoad =
          !client.loaded?.flux2 || (typeof params.quantize === 'number' && loadedQ !== wantQ);
        if (needsLoad) {
          await client.request(
            'load',
            {
              quantize: wantQ,
              flux2: true,
              seedvr2: false,
              warmup: false,
            },
            30 * 60 * 1000
          );
        }
        await client.request(
          'edit_flux2',
          {
            seed: params.seed,
            prompt: params.prompt,
            steps: params.steps,
            guidance: 1.0,
            imagePaths: params.imagePaths,
            outputPath: out,
          },
          20 * 60 * 1000
        );
      });
      return {
        outputPath: out,
        elapsedSec: Math.max(0.001, (Date.now() - start) / 1000),
        stdout: '',
        stderr: '',
      };
    } catch (error) {
      appendLog(`[mflux-worker] edit fallback to CLI: ${String(error)}`);
    }

    const bin = mfluxBinPath(params.mfluxRoot, 'mflux-generate-flux2-edit');
    const args = [
      '--model',
      model,
      '--image-paths',
      ...params.imagePaths,
      '--prompt',
      params.prompt,
      '--steps',
      String(params.steps),
      '--seed',
      String(params.seed),
      '--output',
      out,
    ];
    if (params.quantize && Number.isFinite(params.quantize)) {
      args.push('-q', String(params.quantize));
    }

    appendLog(`[mflux] run: ${bin} ${args.map(a => JSON.stringify(a)).join(' ')}`);
    const result = await runCommand(bin, args, params.mfluxRoot, baseEnv());
    appendLog(`[mflux] exit=${result.code} ok=${result.ok} elapsedMs=${result.elapsedMs}`);
    if (!result.ok) {
      throw new Error(`mflux edit failed (code ${result.code}): ${result.stderr || result.stdout}`);
    }
    return {
      outputPath: out,
      elapsedSec: Math.max(0.001, result.elapsedMs / 1000),
      stdout: result.stdout,
      stderr: result.stderr,
    };
  });
};

export const runMfluxUpscaleSeedvr2 = async (params: {
  mfluxRoot: string;
  imagePath: string;
  outputPath?: string;
  resolution: string; // e.g. "2x" or "2160"
  softness?: number; // 0..1
  seed?: number;
  quantize?: number;
  lowRam?: boolean;
}): Promise<{ outputPath: string; elapsedSec: number; stdout: string; stderr: string }> => {
  return await withMfluxRunLock('seedvr2', async () => {
    const out =
      params.outputPath?.trim() ||
      path.join(mfluxOutputDir(), `p1_image_mflux_upscale_seedvr2_${Date.now()}.png`);

    // The worker path currently does not support a "low RAM" mode. On 16GB unified
    // memory Macs, SeedVR2 can be much more reliable with the CLI `--low-ram` flag.
    if (!params.lowRam) {
      try {
        const start = Date.now();
        await withWorkerTail(async () => {
          const client = await ensureWorkerRunning(params.mfluxRoot);
          const loadedQ = client.loaded?.seedvr2?.quantize ?? null;
          const wantQ = typeof params.quantize === 'number' ? params.quantize : null;
          const needsLoad =
            !client.loaded?.seedvr2 || (typeof params.quantize === 'number' && loadedQ !== wantQ);
          if (needsLoad) {
            await client.request(
              'load',
              {
                quantize: wantQ,
                flux2: false,
                seedvr2: true,
                warmup: false,
              },
              30 * 60 * 1000
            );
          }
          await client.request(
            'upscale_seedvr2',
            {
              seed: params.seed ?? 0,
              imagePath: path.resolve(params.imagePath),
              resolution: params.resolution,
              softness: params.softness ?? 0,
              outputPath: out,
            },
            20 * 60 * 1000
          );
        });
        return {
          outputPath: out,
          elapsedSec: Math.max(0.001, (Date.now() - start) / 1000),
          stdout: '',
          stderr: '',
        };
      } catch (error) {
        appendLog(`[mflux-worker] upscale fallback to CLI: ${String(error)}`);
      }
    }

    const bin = mfluxBinPath(params.mfluxRoot, 'mflux-upscale-seedvr2');
    const args = [
      '--image-path',
      path.resolve(params.imagePath),
      '--resolution',
      params.resolution,
      '--output',
      out,
    ];

    const softness = params.softness;
    if (typeof softness === 'number' && Number.isFinite(softness)) {
      args.push('--softness', String(Math.max(0, Math.min(1, softness))));
    }

    if (params.seed && Number.isFinite(params.seed)) {
      args.push('--seed', String(params.seed));
    }

    if (params.lowRam) {
      args.push('--low-ram');
    }

    if (params.quantize && Number.isFinite(params.quantize)) {
      args.push('-q', String(params.quantize));
    }

    appendLog(`[mflux] run: ${bin} ${args.map(a => JSON.stringify(a)).join(' ')}`);
    const result = await runCommand(bin, args, params.mfluxRoot, baseEnv());
    appendLog(`[mflux] exit=${result.code} ok=${result.ok} elapsedMs=${result.elapsedMs}`);
    if (!result.ok) {
      throw new Error(
        `mflux upscale (seedvr2) failed (code ${result.code}): ${result.stderr || result.stdout}`
      );
    }
    return {
      outputPath: out,
      elapsedSec: Math.max(0.001, result.elapsedMs / 1000),
      stdout: result.stdout,
      stderr: result.stderr,
    };
  });
};
