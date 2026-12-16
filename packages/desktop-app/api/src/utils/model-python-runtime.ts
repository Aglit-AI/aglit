import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { PathManager } from './path-manager';
import { getVenvPythonPath } from './python-env';
import { prepareLiteLLMAccountWorker } from '@aglit-ai/runtime-api/node/providers/litellm-account-transport';

// Official python-build-standalone archives. These pins are independent of the
// machine building the app; no developer environment or credentials are shipped.
const pythonArchives: Record<string, { tag: string; file: string; sha256: string }> = {
  'darwin-arm64': {
    tag: '20250106', file: 'cpython-3.11.11+20250106-aarch64-apple-darwin-install_only_stripped.tar.gz',
    sha256: 'fc6cb8fa7ed727acdb317fb6e5149cdcd29128583e99a6dc14640a7e57a9cd34',
  },
  'darwin-x64': {
    tag: '20250106', file: 'cpython-3.11.11+20250106-x86_64-apple-darwin-install_only_stripped.tar.gz',
    sha256: '5b036f1403725f91bd2fe5a90c5a763b14da4bc94182fb48e1a62d063de66c5e',
  },
  'win32-x64': {
    tag: '20241205', file: 'cpython-3.12.8+20241205-x86_64-pc-windows-msvc-install_only_stripped.tar.gz',
    sha256: 'd09c2c3a978c2c42fad3b4ff8563f1305e7f3a626f410f671b6732ac7ec5b817',
  },
};
const preparations = new Map<string, Promise<string>>();

function privateDirectory(directory: string): void {
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  const value = fs.lstatSync(directory);
  if (!value.isDirectory() || value.isSymbolicLink() ||
      process.platform !== 'win32' && (value.uid !== process.getuid?.() || (value.mode & 0o022))) {
    throw Error('Private local model runtime directory required');
  }
}

async function run(executable: string, args: string[], signal: AbortSignal): Promise<void> {
  signal.throwIfAborted();
  await new Promise<void>((resolve, reject) => {
    const child = spawn(executable, args, {
      windowsHide: true, signal, stdio: 'ignore',
      // No ambient provider credentials, pip configuration, proxy or user modules.
      env: { PATH: path.dirname(executable), ...(process.platform === 'win32' ? {
        SystemRoot: process.env.SystemRoot, TEMP: process.env.TEMP, TMP: process.env.TMP,
      } : { TMPDIR: process.env.TMPDIR || '/tmp' }) },
    });
    let failure: Error | undefined;
    child.once('error', error => { failure = error; });
    child.once('close', code => {
      if (failure || code !== 0) reject(Error('Local model runtime preparation failed'));
      else resolve();
    });
  });
}

async function verifyInstalledRuntime(venv: string, signal: AbortSignal): Promise<void> {
  signal.throwIfAborted();
  // Validate the pinned installation in the serving process on both platforms.
  // Its isolated environment uses the bundled cost map. A separate bare import
  // can block on a network fetch and discards all initialized modules.
  await prepareLiteLLMAccountWorker(venv);
  signal.throwIfAborted();
}

async function provision(venv: string): Promise<string> {
  const pin = pythonArchives[`${process.platform}-${process.arch}`];
  const signal = AbortSignal.timeout(5 * 60 * 1000);
  if (!pin) {
    // Keep existing native environments on platforms outside this release lane.
    if (!fs.existsSync(venv)) throw Error('Local model runtime is unavailable on this platform');
    await run(venv, ['-I', '-c', 'import litellm'], signal);
    return venv;
  }
  const appRoot = PathManager.getAppInstallationPath();
  const sourceRoot = PathManager.isDevMode()
    ? require('../../../shared/computer-use-development.cjs').readComputerUseDevelopment()?.sourceRoot
      ?? PathManager.findWorkspaceRoot()
    : null;
  const requirementsPath = sourceRoot
    ? path.join(sourceRoot, 'packages/runtime-api/python/requirements.txt')
    : PathManager.isDevMode()
      ? path.resolve(appRoot, '../runtime-api/python/requirements.txt')
      : path.join(appRoot, 'model-python-requirements.txt');
  const requirements = fs.readFileSync(requirementsPath);
  if (requirements.length < 1 || requirements.length > 1024 * 1024) throw Error('Pinned model requirements unavailable');
  const fingerprint = createHash('sha256').update(pin.sha256).update(requirements).digest('hex');
  const venvRoot = path.dirname(path.dirname(venv));
  const receipt = path.join(venvRoot, '.aglit-model-runtime.json');
  try {
    if (fs.existsSync(venv) && JSON.parse(fs.readFileSync(receipt, 'utf8')).fingerprint === fingerprint) {
      await verifyInstalledRuntime(venv, signal);
      return venv;
    }
  } catch { /* Repair an absent or interrupted preparation below. */ }
  const base = path.dirname(venvRoot);
  privateDirectory(base);
  const runtimeRoot = path.join(base, '.model-python-' + pin.sha256.slice(0, 16));
  const python = path.join(runtimeRoot, 'python', ...(process.platform === 'win32' ? ['python.exe'] : ['bin', 'python3']));
  if (!fs.existsSync(python)) {
    const staging = runtimeRoot + '-' + randomUUID();
    privateDirectory(staging);
    const archive = path.join(staging, 'python.tar.gz');
    try {
      const response = await fetch(`https://github.com/astral-sh/python-build-standalone/releases/download/${pin.tag}/${pin.file}`, { signal });
      if (!response.ok || !response.body) throw Error('Local model runtime download failed');
      const fd = fs.openSync(archive, 'wx', 0o600), hash = createHash('sha256');
      let bytes = 0;
      try {
        for await (const chunk of response.body) {
          bytes += chunk.length;
          if (bytes > 100 * 1024 * 1024) throw Error('Local model runtime download exceeded its limit');
          hash.update(chunk); fs.writeFileSync(fd, chunk);
        }
      } finally { fs.closeSync(fd); }
      if (bytes < 1 || hash.digest('hex') !== pin.sha256) throw Error('Local model runtime checksum mismatch');
      const tar = process.platform === 'win32' ? path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe') : '/usr/bin/tar';
      await run(tar, ['-xzf', archive, '-C', staging], signal);
      fs.unlinkSync(archive);
      fs.renameSync(staging, runtimeRoot);
    } finally { fs.rmSync(staging, { recursive: true, force: true }); }
  }
  await run(python, ['-I', '-c', 'import ssl, venv'], signal);
  privateDirectory(venvRoot);
  // Profile moves can leave absolute interpreter links in an invalid venv.
  await run(python, ['-I', '-m', 'venv', '--clear', venvRoot], signal);
  await run(venv, ['-I', '-m', 'pip', '--isolated', 'install', '--quiet', '--disable-pip-version-check',
    '--no-cache-dir', '--only-binary=:all:', '--require-hashes', '-r', requirementsPath], signal);
  await verifyInstalledRuntime(venv, signal);
  fs.writeFileSync(receipt, JSON.stringify({ fingerprint }) + '\n', { mode: 0o600 });
  return venv;
}

/** One private, pinned model environment per app profile and platform. The
 * caller rechecks its original account owner after this credential-free setup. */
export function ensureModelPythonRuntime(): Promise<string> {
  const python = getVenvPythonPath('litellm');
  let pending = preparations.get(python);
  if (!pending) {
    pending = provision(python).catch(error => { preparations.delete(python); throw error; });
    preparations.set(python, pending);
  }
  return pending;
}
