#!/usr/bin/env node
/**
 * Robust native rebuild for local development.
 *
 * This runs electron-rebuild against the Electron version used by this workspace,
 * with retries for transient Windows EPERM/unlink errors (often caused by AV scans).
 *
 * Note: This script is for local dev convenience only; deploy packaging is handled
 * separately by electron-builder hooks.
 */

const path = require('path');
const fs = require('fs');
const os = require('os');
const crypto = require('crypto');
const { spawnSync } = require('child_process');

const PROJECT_ROOT = path.join(__dirname, '..');

// Public Mac binaries must not embed the builder's checkout/home in __FILE__,
// coverage or debug records. Keep local development, Host and Windows unchanged.
function publicMacCompilerPolicy() {
  if (process.platform !== 'darwin' || process.env.AGLIT_GITHUB_RELEASE !== '1' ||
      process.env.AGLIT_GITHUB_RELEASE_PACKAGE !== 'desktop-app') return null;
  const homes = [...new Set([os.homedir(), fs.realpathSync(os.homedir())])];
  const sources = [...new Set([repoRoot(), fs.realpathSync(repoRoot())])];
  const mappings = [...homes.map(from => [from, '/aglit/build-home']),
    ...sources.map(from => [from, '/aglit/source'])];
  // Flags are consumed by make's shell. Quote each source prefix; reject
  // characters which cannot represent an unambiguous prefix-map old side.
  const quote = value => {
    if (/[\0\r\n$=]/.test(value)) throw new Error('Unambiguous public compiler path required');
    return "'" + value.replace(/'/g, "'\\''") + "'";
  };
  const flags = [...mappings.map(([from,to]) => '-ffile-prefix-map=' + quote(from) + '=' + to),
    '-fdebug-compilation-dir=/aglit/source'].join(' ');
  const env = { ...process.env };
  for (const name of ['CFLAGS', 'CXXFLAGS']) env[name] = [env[name], flags].filter(Boolean).join(' ');
  // ld emits N_OSO object paths independently of compiler prefix maps. Strip
  // only this actual checkout prefix while generating its normal debug map.
  const linkerFlags = '-Xlinker -oso_prefix -Xlinker ' + quote(fs.realpathSync(repoRoot()) + path.sep);
  env.LDFLAGS = [env.LDFLAGS, linkerFlags].filter(Boolean).join(' ');
  // Only a digest enters .rebuild-cache.json: never package the actual paths or
  // the caller's compiler environment as cache metadata.
  const cacheKey = crypto.createHash('sha256').update(JSON.stringify({
    policy: 'public-mac-file-prefix-and-oso-v2', mappings,
    CFLAGS: env.CFLAGS, CXXFLAGS: env.CXXFLAGS, LDFLAGS: env.LDFLAGS,
  })).digest('hex');
  return { env, cacheKey };
}

// Keep the native addon's debug reference independent of the Windows builder's
// home. The PDB stays in its normal local output; only its embedded path changes.
function publicWindowsCompilerPolicy() {
  if (process.platform !== 'win32' || process.env.AGLIT_GITHUB_RELEASE !== '1' ||
      process.env.AGLIT_GITHUB_RELEASE_PACKAGE !== 'desktop-app') return null;
  const env = { ...process.env };
  // Rebuilt addons also embed __FILE__ in native assertion strings. MSVC needs
  // deterministic mode for /pathmap; the option alone warns and leaves paths.
  // Map the checkout before its enclosing home, retaining useful public paths.
  const sources = [...new Set([repoRoot(), fs.realpathSync(repoRoot())])];
  const homes = [...new Set([os.homedir(), fs.realpathSync(os.homedir())])];
  const mappings = [...sources.map(from => [from, 'C:\\aglit\\source']),
    ...homes.map(from => [from, 'C:\\aglit\\build-home'])];
  const pathMap = ([from, to]) => {
    if (!path.win32.isAbsolute(from) || /[\0\r\n"=]/.test(from))
      throw new Error('Unambiguous public Windows compiler path required');
    return '/pathmap:"' + from + '=' + to + '"';
  };
  // _CL_ follows project options, so generated MSBuild flags cannot restore
  // private source names. Existing caller flags remain part of the cache key.
  env._CL_ = [env._CL_, '/experimental:deterministic', ...mappings.map(pathMap)].filter(Boolean).join(' ');
  // MSVC appends _LINK_ after project arguments. Its built-in %_PDB% expands to
  // the PDB basename, so no checkout/profile path enters the shipped .node file.
  env._LINK_ = [env._LINK_, '/PDBALTPATH:%_PDB%'].filter(Boolean).join(' ');
  const cacheKey = crypto.createHash('sha256').update(JSON.stringify({
    policy: 'public-windows-source-prefix-and-pdb-v3', mappings,
    CL: env.CL, _CL_: env._CL_, LINK: env.LINK, _LINK_: env._LINK_,
  })).digest('hex');
  return { env, cacheKey };
}

// MSBuild's file tracker cannot create a tracking log whose full path reaches
// 260 characters (FTK1011), also when Windows long paths are enabled. A
// Pipeline step sets TEMP to a deep per-command folder, which pushed
// <project>.tlog\link-cvtres.read.1.tlog to 261. Use TEMP only when it is short.
const WINDOWS_INTERMEDIATE_BASE_LIMIT = 100;
function windowsIntermediateBase(candidates = [os.tmpdir(), path.join(os.homedir(), '.aglit-ai', 'native-obj')]) {
  const resolved = candidates.map(candidate => path.resolve(candidate));
  const base = resolved.find(candidate => candidate.length <= WINDOWS_INTERMEDIATE_BASE_LIMIT);
  if (!base) {
    throw new Error('[rebuild-native] No short folder for MSVC intermediates (limit ' +
      WINDOWS_INTERMEDIATE_BASE_LIMIT + ' characters): ' + resolved.map(candidate => candidate.length).join(', '));
  }
  if (base !== resolved[0]) {
    console.log('[rebuild-native] TEMP is ' + resolved[0].length + ' characters long; MSVC intermediates go to ' + base);
  }
  fs.mkdirSync(base, { recursive: true });
  return base;
}

function getElectronVersion() {
  try {
    const pkgPath = require.resolve('electron/package.json', { paths: [PROJECT_ROOT] });
    const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
    return pkg.version;
  } catch {
    return null;
  }
}

function getElectronPrebuiltDir() {
  try {
    const pkgPath = require.resolve('electron/package.json', { paths: [PROJECT_ROOT] });
    // electron-rebuild expects the module dir (the folder that contains package.json).
    return path.dirname(pkgPath);
  } catch {
    return null;
  }
}

function repoRoot() {
  return path.resolve(PROJECT_ROOT, '..', '..');
}

function electronRebuildBin() {
  const binName = process.platform === 'win32' ? 'electron-rebuild.cmd' : 'electron-rebuild';
  const rootBin = path.join(repoRoot(), 'node_modules', '.bin', binName);
  if (fs.existsSync(rootBin)) {
    return rootBin;
  }
  return binName;
}

function pnpmBin() {
  return process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm';
}

function sleep(ms) {
  const end = Date.now() + ms;
  // Simple sync sleep to keep this dependency-free.
  while (Date.now() < end) {
    // busy wait
  }
}

function runCapture({ cwd, command, args, env }) {
  const res = spawnSync(command, args, {
    cwd,
    env: env || process.env,
    encoding: 'utf8',
    maxBuffer: 20 * 1024 * 1024,
    shell: process.platform === 'win32',
  });
  return {
    status: res.status ?? 1,
    error: res.error || null,
    stdout: res.stdout || '',
    stderr: res.stderr || '',
  };
}

function tail(text, maxChars) {
  if (!text) return '';
  if (text.length <= maxChars) return text;
  return text.slice(text.length - maxChars);
}

function main() {
  const electronVersion = getElectronVersion();
  if (!electronVersion) {
    console.error('[rebuild-native] ERROR: Could not resolve Electron version.');
    process.exit(1);
  }
  const electronPrebuiltDir = getElectronPrebuiltDir();
  if (!electronPrebuiltDir) {
    console.error('[rebuild-native] ERROR: Could not resolve Electron prebuilt dir.');
    process.exit(1);
  }

  // electron-rebuild expects the project directory (it will locate node_modules + package.json beneath).
  const moduleDir = PROJECT_ROOT;
  // Rebuild Electron-sensitive native modules here and validate sharp separately below.
  // Sharp ships prebuilt platform packages and must not be rebuilt against Electron.
  // better-sqlite3 ships N-API prebuilds. Rebuilding every native dependency
  // also finds optional provider-owned legacy dependencies,
  // which cannot compile against Electron 43's V8 headers. Keep supported
  // prebuilds and rebuild only ABI-bound addons. Provider keytar must target
  // Electron's ABI. OpenSheetMusicDisplay's optional headless-gl binding is
  // absent from the Windows release and does not link against Electron 43 there.
  // Keep the Windows rebuild focused on addons that ship in that release.
  const whichModules =
    process.platform === 'win32'
      ? '@github/keytar,@hurdlegroup/robotjs'
      : '@github/keytar,@hurdlegroup/robotjs,gl';

  console.log(`[rebuild-native] Electron version: ${electronVersion}`);
  console.log(`[rebuild-native] Module dir: ${moduleDir}`);
  console.log(`[rebuild-native] Modules: ${whichModules}`);

  const compilerPolicy = publicWindowsCompilerPolicy() || publicMacCompilerPolicy();
  if (process.platform === 'win32' && compilerPolicy) {
    // MSVC cannot create some object files under the deep pnpm release checkout.
    // Keep final binaries in node-gyp's build tree and isolate intermediates per rebuild.
    const intermediateRoot = fs.mkdtempSync(path.join(windowsIntermediateBase(), 'aglit-obj-'));
    process.once('exit', () => fs.rmSync(intermediateRoot, { recursive: true, force: true }));
    compilerPolicy.env.AglitNativeIntermediateRoot = intermediateRoot;
    compilerPolicy.env.ForceImportBeforeCppTargets = path.join(__dirname, 'windows-native-intermediates.props');
  }
  const maxAttempts = 5;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    console.log(`[rebuild-native] electron-rebuild attempt ${attempt}/${maxAttempts}...`);

    const res = runCapture({
      cwd: PROJECT_ROOT,
      // On Windows, electron-rebuild is a .cmd launcher. Passing it as an
      // argument to node with shell=true splits "C:\Program Files\nodejs" and
      // fails before the rebuild starts.
      command: electronRebuildBin(),
      args: [
        '--force',
        '--sequential',
        '--version',
        electronVersion,
        '--electron-prebuilt-dir',
        electronPrebuiltDir,
        '--module-dir',
        moduleDir,
        '--types',
        'prod,optional',
        '--only',
        whichModules,
      ],
      env: compilerPolicy?.env || process.env,
    });

    if (res.status === 0) {
      // Print nothing extra; keep logs readable.
      break;
    }

    const combined = `${res.stdout}\n${res.stderr}`;
    const last = tail(combined, 12_000);
    const looksLikeEperm =
      /\bEPERM\b/i.test(last) ||
      /operation not permitted, unlink/i.test(last) ||
      /libvips-cpp\.dll/i.test(last);

    if (!looksLikeEperm || attempt === maxAttempts) {
      console.error('[rebuild-native] electron-rebuild failed.');
      if (res.error) {
        console.error(`[rebuild-native] spawn error: ${res.error.message}`);
      }
      console.error(last);
      process.exit(res.status || 1);
    }

    // Transient file lock (often AV or indexing). Backoff and retry.
    const delayMs = 500 * attempt * attempt;
    console.warn(`[rebuild-native] Detected EPERM-style failure; retrying after ${delayMs}ms...`);
    sleep(delayMs);
  }

  // 2) Ensure sharp deps are sane AFTER rebuild.
  // Running this before electron-rebuild can transiently lock the sharp .node file on Windows.
  {
    const r = spawnSync(pnpmBin(), ['run', 'install:sharp'], {
      cwd: PROJECT_ROOT,
      stdio: 'inherit',
      env: process.env,
      shell: process.platform === 'win32',
    });
    if ((r.status ?? 1) !== 0) {
      process.exit(r.status ?? 1);
    }
  }

}

module.exports = { publicMacCompilerPolicy, publicWindowsCompilerPolicy, windowsIntermediateBase };
if (require.main === module) main();
