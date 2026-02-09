import { spawn, spawnSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import { PathManager } from '../../../../utils/path-manager';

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
