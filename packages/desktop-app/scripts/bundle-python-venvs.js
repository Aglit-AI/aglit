#!/usr/bin/env node
/**
 * Bundle Python virtual environments for distribution with the app.
 *
 * This script:
 * 1. Downloads standalone Python (python-build-standalone) if not present
 * 2. Fixes venv symlinks to use bundled Python instead of system Python
 * 3. Compresses specified venvs into tar.gz archives
 * 4. Places them in resources/python-venvs/<platform>/ for Electron to bundle
 * 5. Skips platform-specific venvs (e.g., kokoro-tts only on Windows)
 * 6. Expects source venvs under python-venvs/<platform>/
 *
 * Usage:
 *   node scripts/bundle-python-venvs.js [--platform darwin|win32|linux]
 *
 * The bundled venvs are extracted at first run if not already present.
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawnSync, spawn } = require('child_process');
const os = require('os');
const { bundlePython } = require('./bundle-python');
const { path7za } = require('7zip-bin');

const ROOT = path.resolve(__dirname, '..');
const VENV_BASE = path.join(ROOT, 'python-venvs');
const BUNDLE_ROOT = path.join(ROOT, 'resources', 'python-venvs');
const CACHE_VERSION = '4'; // Bump this to invalidate all caches (v4: fix BSD find -perm syntax)
const MIN_ARCHIVE_BYTES = 1024 * 1024; // Ignore obviously broken bundles (<1MB)
const REQUIRED_VENVS = new Set(['whisper']);
const ALLOW_STALE_VENV_ARCHIVES = process.env.AGLIT_ALLOW_STALE_VENV_ARCHIVES === '1';
const SKIP_VENV_IMPORT_CHECK = process.env.AGLIT_SKIP_VENV_IMPORT_CHECK === '1';
const BUNDLE_VISION_VENV = process.env.AGLIT_BUNDLE_VISION_VENV === '1';

const VENV_ASSET_OVERRIDES = {
  whisper: 'stt.tar.gz',
  'kokoro-tts': 'tts.tar.gz',
};

// Venvs to bundle per platform
// null = all platforms, array = specific platforms only
const VENV_CONFIGS = {
  whisper: { platforms: null, description: 'Speech-to-text (STT)' },
  vision: { platforms: null, description: 'Screen understanding' },
  eventkit: { platforms: ['darwin'], description: 'Apple Calendar/Contacts' },
  'home-assistant': { platforms: null, description: 'Smart home' },
  'kokoro-tts': { platforms: ['win32'], description: 'Text-to-speech (Windows)' },
  // Optional venvs - not bundled by default
  // 'whisper-diarize-local': { platforms: null, description: 'Speaker diarization' },
};

function log(msg) {
  console.log(`[bundle-venvs] ${msg}`);
}

const venvLayoutErrors = [];

function getVenvPythonCandidates(venvPath, platform) {
  if (platform === 'win32') {
    return [path.join(venvPath, 'Scripts', 'python.exe')];
  }
  return [path.join(venvPath, 'bin', 'python3'), path.join(venvPath, 'bin', 'python')];
}

function validateVenvLayout(venvPath, platform) {
  const expectedCandidates = getVenvPythonCandidates(venvPath, platform);
  const hasExpected = expectedCandidates.some(candidate => fs.existsSync(candidate));
  if (hasExpected) {
    if (platform === 'win32') {
      const pythonExe = expectedCandidates.find(candidate => fs.existsSync(candidate));
      if (pythonExe) {
        const result = spawnSync(pythonExe, ['--version'], {
          encoding: 'utf8',
          windowsHide: true,
          timeout: 5000,
        });
        if (result.status !== 0) {
          return {
            ok: false,
            reason:
              result.error?.message ||
              result.stderr?.trim() ||
              'python.exe failed to run (invalid or incompatible)',
          };
        }
      }
    }
    return { ok: true };
  }

  const altPlatform = platform === 'win32' ? 'unix' : 'win32';
  const altCandidates = getVenvPythonCandidates(
    venvPath,
    platform === 'win32' ? 'darwin' : 'win32'
  );
  const hasAlt = altCandidates.some(candidate => fs.existsSync(candidate));
  if (hasAlt) {
    return {
      ok: false,
      reason: `venv appears to be ${altPlatform}-style (${altCandidates.join(', ')})`,
    };
  }

  return {
    ok: false,
    reason: `missing expected Python (${expectedCandidates.join(', ')})`,
  };
}

function recordVenvLayoutError(venvName, reason) {
  venvLayoutErrors.push(`${venvName}: ${reason}`);
  log(`❌ ${venvName}: ${reason}`);
}

function verifyWhisperImports(venvPath, platform) {
  if (SKIP_VENV_IMPORT_CHECK) {
    return { ok: true };
  }

  const pythonCandidates = getVenvPythonCandidates(venvPath, platform);
  const pythonBin = pythonCandidates.find(candidate => fs.existsSync(candidate));
  if (!pythonBin) {
    return {
      ok: false,
      reason: `whisper venv missing python binary (${pythonCandidates.join(', ')})`,
    };
  }

  const backendModule = platform === 'darwin' ? 'mlx_whisper' : 'whisper';
  const importProbeCommand =
    platform === 'win32'
      ? [
          'import importlib.util, sys',
          'import colorama, tqdm',
          "spec = importlib.util.find_spec('whisper')",
          "sys.exit(0 if (spec and hasattr(colorama, 'init')) else 1)",
        ].join('; ')
      : `import importlib.util, sys; sys.exit(0 if importlib.util.find_spec('${backendModule}') else 1)`;

  const result = spawnSync(pythonBin, ['-c', importProbeCommand], {
    encoding: 'utf8',
    timeout: 10000,
    windowsHide: true,
  });

  if (result.status !== 0) {
    const stderr = (result.stderr || '').trim();
    return {
      ok: false,
      reason: stderr || `${backendModule} not importable in whisper venv`,
    };
  }

  return { ok: true };
}

function getBundleDest(platform) {
  return path.join(BUNDLE_ROOT, platform);
}

function ensureBundleDestForPlatform(platform) {
  const bundleDest = getBundleDest(platform);
  const manifestPath = path.join(bundleDest, 'manifest.json');
  if (!fs.existsSync(manifestPath)) {
    return;
  }

  try {
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    if (manifest.platform && manifest.platform !== platform) {
      log(
        `🧹 Clearing stale venv bundles (manifest platform=${manifest.platform}, current=${platform})`
      );
      fs.rmSync(bundleDest, { recursive: true, force: true });
    }
  } catch (error) {
    log(`🧹 Clearing stale venv bundles (invalid manifest: ${error.message})`);
    fs.rmSync(bundleDest, { recursive: true, force: true });
  }
}

function getVenvSource(platform) {
  return path.join(VENV_BASE, platform);
}

/**
 * Compute a cache hash for a venv based on its contents.
 * Uses pyvenv.cfg content + list of packages in site-packages.
 */
function computeVenvHash(venvPath, platform) {
  const hash = crypto.createHash('sha256');
  hash.update(CACHE_VERSION);
  hash.update(platform);

  // Include pyvenv.cfg content (contains Python version info)
  const pyvenvCfg = path.join(venvPath, 'pyvenv.cfg');
  if (fs.existsSync(pyvenvCfg)) {
    hash.update(fs.readFileSync(pyvenvCfg, 'utf8'));
  }

  // Include list of installed packages (sorted for consistency)
  const libDir =
    platform === 'win32' ? path.join(venvPath, 'Lib', 'site-packages') : path.join(venvPath, 'lib');

  if (fs.existsSync(libDir)) {
    // For Unix, find the python3.x/site-packages directory
    let sitePackagesDir = libDir;
    if (platform !== 'win32') {
      const pythonDirs = fs.readdirSync(libDir).filter(d => d.startsWith('python'));
      if (pythonDirs.length > 0) {
        sitePackagesDir = path.join(libDir, pythonDirs[0], 'site-packages');
      }
    }

    if (fs.existsSync(sitePackagesDir)) {
      const packages = fs
        .readdirSync(sitePackagesDir)
        .filter(f => f.endsWith('.dist-info') || f.endsWith('.egg-info'))
        .sort();
      hash.update(packages.join('\n'));
    }
  }

  return hash.digest('hex').slice(0, 16);
}

/**
 * Check if a cached archive is valid for the given venv.
 */
function isCacheValid(venvPath, archivePath, platform) {
  const hashFile = archivePath + '.hash';

  if (!fs.existsSync(archivePath) || !fs.existsSync(hashFile)) {
    return false;
  }

  try {
    const stats = fs.statSync(archivePath);
    if (stats.size < MIN_ARCHIVE_BYTES) {
      return false;
    }
  } catch {
    return false;
  }

  const cachedHash = fs.readFileSync(hashFile, 'utf8').trim();
  const currentHash = computeVenvHash(venvPath, platform);

  return cachedHash === currentHash;
}

/**
 * Save cache hash for an archive.
 */
function saveCacheHash(venvPath, archivePath, platform) {
  const hashFile = archivePath + '.hash';
  const hash = computeVenvHash(venvPath, platform);
  fs.writeFileSync(hashFile, hash);
}

function computeFileSha256(filePath) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const stream = fs.createReadStream(filePath);

    stream.on('error', reject);
    stream.on('data', chunk => hash.update(chunk));
    stream.on('end', () => resolve(hash.digest('hex')));
  });
}

async function getArchiveSha256(archivePath) {
  const checksumPath = `${archivePath}.sha256`;
  const hasChecksum = fs.existsSync(checksumPath);

  if (hasChecksum) {
    try {
      const checksumStat = fs.statSync(checksumPath);
      const archiveStat = fs.statSync(archivePath);
      if (checksumStat.mtimeMs >= archiveStat.mtimeMs) {
        const existing = fs.readFileSync(checksumPath, 'utf8').trim().toLowerCase();
        if (/^[a-f0-9]{64}$/.test(existing)) {
          return existing;
        }
      }
    } catch {
      // Recompute if stale/invalid.
    }
  }

  const digest = (await computeFileSha256(archivePath)).toLowerCase();
  fs.writeFileSync(checksumPath, `${digest}\n`, 'utf8');
  return digest;
}

function copyDirectory(src, dest) {
  fs.rmSync(dest, { recursive: true, force: true });
  fs.mkdirSync(path.dirname(dest), { recursive: true });

  if (typeof fs.cpSync === 'function') {
    fs.cpSync(src, dest, { recursive: true, dereference: false, preserveTimestamps: true });
    return;
  }

  // Fallback for older Node versions
  const entries = fs.readdirSync(src, { withFileTypes: true });
  fs.mkdirSync(dest, { recursive: true });
  for (const entry of entries) {
    const srcPath = path.join(src, entry.name);
    const destPath = path.join(dest, entry.name);
    if (entry.isDirectory()) {
      copyDirectory(srcPath, destPath);
    } else if (entry.isSymbolicLink()) {
      const linkTarget = fs.readlinkSync(srcPath);
      fs.symlinkSync(linkTarget, destPath);
    } else {
      fs.copyFileSync(srcPath, destPath);
    }
  }
}

function runCommand(command, args, options = {}) {
  return new Promise(resolve => {
    const child = spawn(command, args, { ...options });
    let stdout = '';
    let stderr = '';

    if (child.stdout) {
      child.stdout.on('data', data => {
        stdout += data.toString();
      });
    }
    if (child.stderr) {
      child.stderr.on('data', data => {
        stderr += data.toString();
      });
    }

    child.on('error', error => {
      resolve({ ok: false, code: null, stdout, stderr, error });
    });

    child.on('close', code => {
      resolve({ ok: code === 0, code, stdout, stderr });
    });
  });
}

function resolve7za() {
  if (process.env.USE_SYSTEM_7ZA === 'true') {
    return '7za';
  }
  if (path7za && fs.existsSync(path7za)) {
    return path7za;
  }
  return '7za';
}

async function compressWithTar(tempDir, venvName, archivePath) {
  const result = await runCommand('tar', ['-czf', archivePath, '-C', tempDir, venvName], {
    cwd: tempDir,
  });
  if (!result.ok) {
    const msg = result.error ? result.error.message : result.stderr?.trim();
    if (msg) {
      log(`  ⚠️  tar failed: ${msg}`);
    }
  }
  return result.ok;
}

async function compressWith7zip(tempDir, venvName, archivePath) {
  const sevenZip = resolve7za();
  const tarPath = path.join(tempDir, `${venvName}.tar`);
  fs.rmSync(tarPath, { force: true });
  fs.rmSync(archivePath, { force: true });

  const tarResult = await runCommand(sevenZip, ['a', '-ttar', tarPath, venvName], {
    cwd: tempDir,
  });
  if (!tarResult.ok) {
    const msg = tarResult.error ? tarResult.error.message : tarResult.stderr?.trim();
    log(`  ❌  7zip tar failed: ${msg || 'unknown error'}`);
    return false;
  }

  const gzipResult = await runCommand(sevenZip, ['a', '-tgzip', archivePath, tarPath], {
    cwd: tempDir,
  });
  fs.rmSync(tarPath, { force: true });
  if (!gzipResult.ok) {
    const msg = gzipResult.error ? gzipResult.error.message : gzipResult.stderr?.trim();
    log(`  ❌  7zip gzip failed: ${msg || 'unknown error'}`);
    return false;
  }

  return true;
}

async function compressArchive(tempDir, venvName, archivePath) {
  fs.rmSync(archivePath, { force: true });
  if (await compressWithTar(tempDir, venvName, archivePath)) {
    return true;
  }
  log('  🔁 Falling back to 7zip for tar.gz');
  return compressWith7zip(tempDir, venvName, archivePath);
}

/**
 * Fix Python symlinks in a venv to use the bundled Python.
 *
 * The bundled app structure will be:
 * - Resources/python-standalone/python/bin/python3.11
 * - Resources/python-venvs/<platform>/whisper/bin/python3 -> ../../python-standalone/python/bin/python3.11
 *
 * This function rewrites the symlinks to use relative paths to the bundled Python.
 */
function fixVenvPythonSymlinks(venvPath, platform) {
  const binDir = platform === 'win32' ? path.join(venvPath, 'Scripts') : path.join(venvPath, 'bin');

  if (!fs.existsSync(binDir)) {
    log(`  ⚠️  bin directory not found: ${binDir}`);
    return;
  }

  // Relative path from venv/bin to python-standalone/python/bin
  // From: Resources/python-venvs/<platform>/whisper/bin/
  // To:   Resources/python-standalone/python/bin/python3.11
  // Need: ../../../python-standalone/python/bin/python3.11
  // (3 levels up: bin -> whisper -> python-venvs -> Resources)
  const relativePythonPath =
    platform === 'win32'
      ? '..\\..\\..\\python-standalone\\python\\python.exe'
      : '../../../python-standalone/python/bin/python3.11';

  const pythonLinks =
    platform === 'win32' ? ['python.exe', 'python3.exe'] : ['python', 'python3', 'python3.11'];

  for (const linkName of pythonLinks) {
    const linkPath = path.join(binDir, linkName);

    // Check if it's a symlink
    try {
      const stats = fs.lstatSync(linkPath);
      if (stats.isSymbolicLink()) {
        const currentTarget = fs.readlinkSync(linkPath);

        // Skip if already pointing to bundled Python with CORRECT path
        // Must be exactly ../../../python-standalone/... (3 levels up)
        if (currentTarget === relativePythonPath) {
          continue;
        }

        // Remove old symlink and create new one
        fs.unlinkSync(linkPath);
        fs.symlinkSync(relativePythonPath, linkPath);
        log(`  🔗 Fixed symlink: ${linkName} -> ${relativePythonPath}`);
      }
    } catch (err) {
      // Not a symlink or doesn't exist, skip
      if (err.code !== 'ENOENT') {
        log(`  ⚠️  Could not fix ${linkName}: ${err.message}`);
      }
    }
  }
}

/**
 * Sign all Mach-O binaries in a directory for macOS notarization.
 * This must be done BEFORE compressing into tar.gz.
 */
function signBinariesInVenv(venvPath) {
  if (process.platform !== 'darwin') {
    return; // Only sign on macOS
  }

  // Skip signing if SKIP_CODE_SIGNING is set or no identity
  if (process.env.SKIP_CODE_SIGNING === '1') {
    log(`  ⏭️  Skipping binary signing (SKIP_CODE_SIGNING=1)`);
    return;
  }

  if (process.env.CSC_IDENTITY_AUTO_DISCOVERY === 'false') {
    log(`  ⏭️  Skipping binary signing (CSC_IDENTITY_AUTO_DISCOVERY=false)`);
    return;
  }

  // Always use the full Developer ID Application identity for notarization
  // CSC_NAME may be the short form which is ambiguous with Apple Distribution cert
  let identity = process.env.CSC_NAME || 'Aglit AI, Inc. (8DVJD3J343)';
  identity = identity.trim();
  if (
    (identity.startsWith('"') && identity.endsWith('"')) ||
    (identity.startsWith("'") && identity.endsWith("'"))
  ) {
    identity = identity.slice(1, -1).trim();
  }
  if (!identity.startsWith('Developer ID Application:')) {
    identity = `Developer ID Application: ${identity}`;
  }

  log(`  🔏 Signing native binaries in venv with identity: ${identity}`);

  // Find all potential Mach-O binaries using multiple approaches
  // 1. Files with .so or .dylib extensions
  // 2. Executable files
  // Note: Use -perm +111 on macOS (BSD find), not -perm /111 (GNU find)
  // Also check bin/ directories explicitly for executables like ninja
  const findResult = spawnSync(
    'find',
    [
      venvPath,
      '-type',
      'f',
      '(',
      '-name',
      '*.so',
      '-o',
      '-name',
      '*.dylib',
      '-o',
      '-perm',
      '+111', // BSD find syntax for "any execute bit set" (macOS)
      ')',
    ],
    { encoding: 'utf8', maxBuffer: 50 * 1024 * 1024 }
  );

  let candidates = [];
  if (findResult.status === 0 && findResult.stdout) {
    candidates = findResult.stdout.trim().split('\n').filter(Boolean);
  }

  // Also explicitly find files in bin/ directories (executables like ninja)
  const binFindResult = spawnSync('find', [venvPath, '-path', '*/bin/*', '-type', 'f'], {
    encoding: 'utf8',
    maxBuffer: 50 * 1024 * 1024,
  });
  if (binFindResult.status === 0 && binFindResult.stdout) {
    const binFiles = binFindResult.stdout.trim().split('\n').filter(Boolean);
    candidates = [...new Set([...candidates, ...binFiles])]; // Dedupe
  }

  if (candidates.length === 0) {
    log(`  ⚠️  No binary candidates found to sign`);
    return;
  }

  log(`  🔍 Found ${candidates.length} candidate files to check`);

  let signedCount = 0;
  let skippedCount = 0;
  let errorCount = 0;
  const errors = [];

  for (const filePath of candidates) {
    // Check if it's actually a Mach-O binary using the file command
    const fileResult = spawnSync('file', ['-b', filePath], { encoding: 'utf8' });
    const fileType = fileResult.stdout?.trim() || '';

    if (!fileType.includes('Mach-O')) {
      skippedCount++;
      continue;
    }

    // Sign with hardened runtime and timestamp
    const signResult = spawnSync(
      'codesign',
      [
        '--force',
        '--sign',
        identity,
        '--options',
        'runtime',
        '--timestamp',
        '--deep', // Sign nested code
        filePath,
      ],
      { encoding: 'utf8' }
    );

    if (signResult.status === 0) {
      signedCount++;
    } else {
      const errMsg = signResult.stderr?.trim() || '';
      // Don't count "already signed" as an error
      if (errMsg.includes('is already signed')) {
        signedCount++;
      } else {
        errorCount++;
        if (errors.length < 5) {
          errors.push(`${path.relative(venvPath, filePath)}: ${errMsg}`);
        }
      }
    }
  }

  if (errors.length > 0) {
    log(`  ⚠️  Some signing errors:`);
    for (const err of errors) {
      log(`      ${err}`);
    }
  }

  log(
    `  ✅ Signed ${signedCount} Mach-O binaries (${skippedCount} non-Mach-O, ${errorCount} errors)`
  );
}

function getPlatform() {
  const args = process.argv.slice(2);
  const platformIdx = args.indexOf('--platform');
  if (platformIdx !== -1 && args[platformIdx + 1]) {
    return args[platformIdx + 1];
  }
  return process.platform;
}

function shouldBundleVenv(venvName, platform) {
  if (venvName === 'vision' && !BUNDLE_VISION_VENV) {
    return false;
  }
  const config = VENV_CONFIGS[venvName];
  if (!config) return false;
  if (config.platforms === null) return true;
  return config.platforms.includes(platform);
}

async function compressVenvAsync(venvName, platform) {
  const bundleDest = getBundleDest(platform);
  const venvPath = path.join(getVenvSource(platform), venvName);
  const archiveName = `${venvName}.tar.gz`;
  const archivePath = path.join(bundleDest, archiveName);

  const tryUseExistingArchive = reason => {
    if (!fs.existsSync(archivePath)) {
      return null;
    }
    const stats = fs.statSync(archivePath);
    if (stats.size < MIN_ARCHIVE_BYTES) {
      return null;
    }
    log(`⚠️  ${venvName} ${reason}; using existing archive ${archiveName}`);
    return { name: venvName, path: archivePath, size: stats.size };
  };

  if (!fs.existsSync(venvPath)) {
    const existingArchive = tryUseExistingArchive(`source missing (${venvPath})`);
    if (existingArchive) {
      if (REQUIRED_VENVS.has(venvName) && !ALLOW_STALE_VENV_ARCHIVES) {
        log(`⚠️  ${venvName} is required but source venv is missing; reusing cached archive`);
      }
      return existingArchive;
    }
    if (process.env.AGLIT_ALLOW_MISSING_VENVS === '1') {
      log(`⚠️  Skipping ${venvName} - not found at ${venvPath}`);
      return null;
    }
    if (!REQUIRED_VENVS.has(venvName)) {
      log(`⚠️  Skipping optional venv "${venvName}" - source missing and no cached archive`);
      return null;
    }
    throw new Error(`Missing required venv "${venvName}" at ${venvPath}`);
  }
  const layoutCheck = validateVenvLayout(venvPath, platform);
  if (!layoutCheck.ok) {
    const existingArchive = tryUseExistingArchive(`layout invalid (${layoutCheck.reason})`);
    if (existingArchive) {
      return existingArchive;
    }
    recordVenvLayoutError(venvName, layoutCheck.reason);
    if (REQUIRED_VENVS.has(venvName)) {
      throw new Error(`Required venv "${venvName}" has invalid layout: ${layoutCheck.reason}`);
    }
    return null;
  }
  if (venvName === 'whisper') {
    const whisperCheck = verifyWhisperImports(venvPath, platform);
    if (!whisperCheck.ok) {
      const existingArchive = tryUseExistingArchive(`import check failed (${whisperCheck.reason})`);
      if (existingArchive) {
        return existingArchive;
      }
      throw new Error(
        `Whisper venv failed dependency check: ${whisperCheck.reason}. ` +
          'Run scripts/setup-python-venvs.sh whisper to rebuild.'
      );
    }
  }

  // Runtime venv archives are downloaded and extracted outside the notarized app bundle.
  // Re-signing every Mach-O in these archives is expensive and unnecessary by default.
  // Opt in only when explicitly requested.
  const requiresSigning =
    process.platform === 'darwin' &&
    process.env.AGLIT_SIGN_RUNTIME_VENV_ARCHIVES === '1' &&
    process.env.SKIP_CODE_SIGNING !== '1' &&
    process.env.CSC_IDENTITY_AUTO_DISCOVERY !== 'false';

  // Check if cached archive is valid (hash-based)
  if (!requiresSigning && isCacheValid(venvPath, archivePath, platform)) {
    const archiveStat = fs.statSync(archivePath);
    const sizeMB = (archiveStat.size / 1024 / 1024).toFixed(1);
    log(`⚡ ${venvName}: ${sizeMB} MB (cached, unchanged)`);
    return { name: venvName, path: archivePath, size: archiveStat.size };
  }
  if (requiresSigning) {
    log(`🔏 ${venvName}: code signing required, rebuilding archive`);
  }

  log(`📦 Processing ${venvName}...`);
  const startTime = Date.now();

  // Create a temporary copy of the venv to avoid modifying the source
  // (source venvs use system Python for dev mode)
  const tempDir = path.join(bundleDest, '.temp');
  const tempVenvPath = path.join(tempDir, venvName);
  fs.mkdirSync(tempDir, { recursive: true });

  // Copy venv to temp location (cross-platform)
  copyDirectory(venvPath, tempVenvPath);

  // Fix Python symlinks to use bundled Python (in the temp copy)
  fixVenvPythonSymlinks(tempVenvPath, platform);

  // Sign native binaries only when explicitly requested.
  if (requiresSigning) {
    // Sign all native binaries BEFORE compressing (required only for signed archive workflows).
    signBinariesInVenv(tempVenvPath);
  }

  log(`  📦 Compressing ${venvName}...`);

  // Use tar with gzip compression - async version for parallelism
  // Compress from the temp directory (which has fixed symlinks)
  return new Promise(resolve => {
    compressArchive(tempDir, venvName, archivePath)
      .then(ok => {
        // Clean up temp copy
        try {
          fs.rmSync(tempVenvPath, { recursive: true, force: true });
        } catch {
          // Ignore cleanup errors
        }

        if (!ok || !fs.existsSync(archivePath)) {
          log(`❌ Failed to compress ${venvName}`);
          resolve(null);
          return;
        }

        const stats = fs.statSync(archivePath);
        if (stats.size < MIN_ARCHIVE_BYTES) {
          log(`❌ ${venvName} bundle too small (${stats.size} bytes)`);
          resolve(null);
          return;
        }

        const sizeMB = (stats.size / 1024 / 1024).toFixed(1);
        const elapsed = ((Date.now() - startTime) / 1000).toFixed(1);

        // Save cache hash for future runs
        saveCacheHash(venvPath, archivePath, platform);

        log(`✅ ${venvName}: ${sizeMB} MB (${elapsed}s)`);
        resolve({ name: venvName, path: archivePath, size: stats.size });
      })
      .catch(err => {
        try {
          fs.rmSync(tempVenvPath, { recursive: true, force: true });
        } catch {
          // Ignore cleanup errors
        }
        log(`❌ Failed to compress ${venvName}: ${err.message}`);
        resolve(null);
      });
  });
}

async function createManifest(bundles, platform) {
  const bundleEntries = [];
  for (const bundle of bundles) {
    const archiveName = path.basename(bundle.path);
    const assetName = VENV_ASSET_OVERRIDES[bundle.name] || archiveName;
    const sha256 = await getArchiveSha256(bundle.path);
    bundleEntries.push({
      name: bundle.name,
      archive: archiveName,
      asset: assetName,
      size: bundle.size,
      sha256,
    });
  }

  const manifestPath = path.join(getBundleDest(platform), 'manifest.json');
  const comparable = { version: 1, platform, bundles: bundleEntries };

  // Avoid dirtying the repo (and needless rebuilds) when nothing actually changed.
  // The manifest is packaged into the app and used for runtime downloads, so it
  // should only change when the bundle set / hashes change.
  try {
    if (fs.existsSync(manifestPath)) {
      const existing = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
      const existingComparable = {
        version: existing?.version ?? 1,
        platform: existing?.platform ?? platform,
        bundles: Array.isArray(existing?.bundles) ? existing.bundles : [],
      };

      if (JSON.stringify(existingComparable) === JSON.stringify(comparable)) {
        log(`📋 Manifest unchanged: ${manifestPath}`);
        return existing;
      }
    }
  } catch {
    // If the manifest is unreadable, overwrite it below.
  }

  const manifest = {
    ...comparable,
    createdAt: new Date().toISOString(),
  };

  fs.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
  log(`📋 Created manifest: ${manifestPath}`);
  return manifest;
}

async function main() {
  const platform = getPlatform();
  const bundleDest = getBundleDest(platform);
  log(`🎯 Bundling venvs for platform: ${platform}`);
  const venvSource = getVenvSource(platform);
  log(`📂 Venv source: ${venvSource}`);

  // Ensure destination directory exists
  ensureBundleDestForPlatform(platform);
  fs.mkdirSync(bundleDest, { recursive: true });

  // Bundle standalone Python first
  log(`🐍 Ensuring standalone Python is bundled...`);
  await bundlePython();

  // Determine which venvs to bundle
  const venvsToBunble = Object.keys(VENV_CONFIGS).filter(name => shouldBundleVenv(name, platform));

  log(`📦 Venvs to bundle: ${venvsToBunble.join(', ')}`);

  // Compress venvs in parallel for speed (pass platform for symlink fixing)
  log(`📦 Compressing ${venvsToBunble.length} venvs in parallel...`);
  const startTime = Date.now();
  const results = await Promise.all(venvsToBunble.map(name => compressVenvAsync(name, platform)));
  const bundles = results.filter(Boolean);
  const elapsed = ((Date.now() - startTime) / 1000).toFixed(1);
  log(`📦 All compressions complete in ${elapsed}s`);

  if (bundles.length === 0) {
    log('⚠️  No venvs bundled');
    return;
  }

  if (venvLayoutErrors.length > 0) {
    log('❌ Venv layout mismatch detected. Fix the source venvs and retry.');
    for (const error of venvLayoutErrors) {
      log(`   - ${error}`);
    }
    process.exit(1);
  }

  // Create manifest
  await createManifest(bundles, platform);

  // Summary
  const totalSize = bundles.reduce((sum, b) => sum + b.size, 0);
  const totalMB = (totalSize / 1024 / 1024).toFixed(1);
  log(`\n✅ Bundled ${bundles.length} venvs (${totalMB} MB total)`);
}

main().catch(err => {
  console.error('Bundle failed:', err);
  process.exit(1);
});
