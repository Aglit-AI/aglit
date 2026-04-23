#!/usr/bin/env node

/**
 * Smoke test that local dev can reproduce the same dependency/runtime behavior as the
 * packaged desktop app, focused on Kokoro (Swift/MLX) + Gemini CLI.
 *
 * Run from repo root:
 *   pnpm --filter @aglit-ai/desktop-app run smoke:prod-deps
 */

const { execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const readline = require('readline');
const { spawn } = require('child_process');
const https = require('https');
const http = require('http');
const { fileURLToPath } = require('url');

const MAX_REDIRECTS = 5;

function fail(message) {
  console.error(`\n[smoke-prod-deps] FAIL: ${message}`);
  process.exit(1);
}

function ok(message) {
  console.log(`[smoke-prod-deps] OK: ${message}`);
}

function warn(message) {
  console.warn(`[smoke-prod-deps] WARN: ${message}`);
}

function fileExists(p) {
  try {
    return fs.existsSync(p);
  } catch {
    return false;
  }
}

function runNode({ nodePath, args, cwd }) {
  return execFileSync(nodePath, args, {
    cwd,
    env: process.env,
    stdio: ['ignore', 'pipe', 'pipe'],
    encoding: 'utf8',
  });
}

function runNodeWithEnv({ nodePath, args, cwd, env }) {
  return execFileSync(nodePath, args, {
    cwd,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
    encoding: 'utf8',
  });
}

function ensureDir(dirPath) {
  fs.mkdirSync(dirPath, { recursive: true });
}

function downloadFile(url, destination, depth = 0) {
  return new Promise(resolve => {
    if (url.startsWith('file://')) {
      try {
        const filePath = fileURLToPath(url);
        ensureDir(path.dirname(destination));
        fs.copyFileSync(filePath, destination);
        return resolve(true);
      } catch (error) {
        console.warn(`[smoke-prod-deps] file:// copy failed: ${error.message}`);
        return resolve(false);
      }
    }

    if (depth > MAX_REDIRECTS) {
      console.warn(`[smoke-prod-deps] download exceeded redirect limit for ${url}`);
      return resolve(false);
    }

    ensureDir(path.dirname(destination));
    const client = url.startsWith('https:') ? https : http;
    const request = client.get(url, response => {
      const status = response.statusCode || 0;
      if (status >= 300 && status < 400 && response.headers.location) {
        response.resume();
        const redirectUrl = new URL(response.headers.location, url).toString();
        return resolve(downloadFile(redirectUrl, destination, depth + 1));
      }

      if (status >= 400) {
        console.warn(`[smoke-prod-deps] download failed (${status}) for ${url}`);
        response.resume();
        return resolve(false);
      }

      const tempPath = `${destination}.download`;
      const file = fs.createWriteStream(tempPath);
      response.pipe(file);
      file.on('finish', () => {
        file.close(() => {
          fs.rename(tempPath, destination, err => {
            if (err) {
              console.warn(`[smoke-prod-deps] download finalize failed for ${url}: ${err.message}`);
              return resolve(false);
            }
            resolve(true);
          });
        });
      });
      file.on('error', err => {
        console.warn(`[smoke-prod-deps] download file write error for ${url}: ${err.message}`);
        response.destroy();
        try {
          fs.unlinkSync(tempPath);
        } catch {}
        resolve(false);
      });
      response.on('error', err => {
        console.warn(`[smoke-prod-deps] download stream error for ${url}: ${err.message}`);
        file.close(() => fs.unlink(tempPath, () => resolve(false)));
      });
    });

    request.on('error', err => {
      console.warn(`[smoke-prod-deps] download request error for ${url}: ${err.message}`);
      resolve(false);
    });
  });
}

async function waitForWhisperServerReady({ pythonPath, scriptPath, timeoutMs, cwd }) {
  return new Promise(resolve => {
    const env = {
      ...process.env,
      // Packaged venvs can hang while attempting to create bytecode cache directories.
      PYTHONDONTWRITEBYTECODE: process.env.PYTHONDONTWRITEBYTECODE || '1',
      AGLIT_STT_MODEL: process.env.AGLIT_STT_MODEL || 'small',
      AGLIT_STT_DEBUG: '',
      // Avoid forcing a Hugging Face model download during smoke tests; we only need to validate
      // that the server boots + speaks the JSON protocol.
      AGLIT_WHISPER_SKIP_PRELOAD: process.env.AGLIT_WHISPER_SKIP_PRELOAD || '1',
    };

    const child = spawn(pythonPath, [scriptPath], {
      env,
      cwd,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    const pingId = '__smoke_ping__';
    let sawReady = false;
    let sawFatal = false;
    let pingSent = false;
    let sawPong = false;
    let fatalError = '';
    let output = '';

    const handleProtocolLine = line => {
      const trimmed = String(line || '').trim();
      if (!trimmed) return;
      try {
        const obj = JSON.parse(trimmed);
        if (obj && obj.ready) {
          sawReady = true;
          if (!pingSent) {
            pingSent = true;
            try {
              child.stdin?.write(`${JSON.stringify({ id: pingId, cmd: 'ping' })}\n`);
            } catch (err) {
              const message = err instanceof Error ? err.message : String(err);
              clearTimeout(timer);
              done({
                ok: false,
                error: `failed to send ping after ready: ${message}${
                  output ? `; output=${output.slice(-2000)}` : ''
                }`,
              });
            }
          }
          return;
        }
        if (obj && obj.fatal) {
          sawFatal = true;
          fatalError = String(obj.error || 'fatal');
          clearTimeout(timer);
          done({ ok: false, error: fatalError });
          return;
        }
        if (obj && obj.id === pingId && obj.pong) {
          sawPong = true;
          clearTimeout(timer);
          done({ ok: true });
        }
      } catch {
        // ignore non-JSON protocol noise
      }
    };

    const parseBufferedSignals = text => {
      if (!text) return;
      for (const line of String(text).split(/\r?\n/)) {
        handleProtocolLine(line);
      }
    };

    const appendOutput = chunk => {
      const text = chunk.toString();
      output = `${output}${text}`;
      if (output.length > 8000) {
        output = output.slice(output.length - 8000);
      }
    };
    child.stdout?.on('data', appendOutput);
    child.stderr?.on('data', appendOutput);
    child.stdin?.on('error', err => {
      if (err && err.code === 'EPIPE') {
        return;
      }
    });

    let resolved = false;
    const done = result => {
      if (resolved) return;
      resolved = true;
      try {
        child.kill('SIGTERM');
      } catch {}
      resolve(result);
    };

    const timer = setTimeout(() => {
      done({
        ok: false,
        error: `timeout after ${timeoutMs}ms${output ? `; output=${output.slice(-2000)}` : ''}`,
      });
    }, timeoutMs);

    const rl = readline.createInterface({ input: child.stdout });
    rl.on('line', line => {
      handleProtocolLine(line);
    });

    child.on('error', err => {
      clearTimeout(timer);
      done({
        ok: false,
        error: `${err.message}${output ? `; output=${output.slice(-2000)}` : ''}`,
      });
    });

    child.on('exit', (code, signal) => {
      if (resolved) return;
      clearTimeout(timer);
      // Fallback: parse buffered output in case stdout emitted before readline subscription.
      parseBufferedSignals(output);
      if (resolved) {
        return;
      }
      if ((sawPong || sawReady) && code === 0 && !signal && !sawFatal) {
        done({ ok: true });
        return;
      }
      done({
        ok: false,
        error: `exited early (code=${code}, signal=${signal})${
          fatalError ? `; fatal=${fatalError}` : ''
        }${output ? `; output=${output.slice(-2000)}` : ''}`,
      });
    });
  });
}

async function waitForKokoroHelperReady({ helperPath, metalDir, modelDir, timeoutMs }) {
  return new Promise(resolve => {
    const env = {
      ...process.env,
      KOKORO_MODEL_PATH: modelDir,
      AGLIT_KOKORO_SWIFT_VERBOSE: '',
      AGLIT_KOKORO_SWIFT_LOG_PATH: path.resolve(process.cwd(), 'kokoro-tts-helper.smoke.log'),
    };

    const child = spawn(helperPath, [], {
      cwd: metalDir,
      env,
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    let resolved = false;
    const done = result => {
      if (resolved) return;
      resolved = true;
      try {
        child.kill('SIGTERM');
      } catch {}
      resolve(result);
    };

    const timer = setTimeout(() => {
      done({ ok: false, error: `timeout after ${timeoutMs}ms` });
    }, timeoutMs);

    const rl = readline.createInterface({ input: child.stdout });
    rl.on('line', line => {
      try {
        const obj = JSON.parse(line);
        if (obj && obj.ready) {
          clearTimeout(timer);
          done({ ok: true });
        } else if (obj && obj.error && obj.id === 'init') {
          clearTimeout(timer);
          done({ ok: false, error: String(obj.error) });
        }
      } catch {
        // ignore non-JSON
      }
    });

    child.on('error', err => {
      clearTimeout(timer);
      done({ ok: false, error: err.message });
    });

    child.on('exit', (code, signal) => {
      if (resolved) return;
      clearTimeout(timer);
      done({ ok: false, error: `exited early (code=${code}, signal=${signal})` });
    });
  });
}

function getVenvRootCandidates({ smokeUserData, extractVenvsModule }) {
  const candidates = [];
  const seen = new Set();

  const addCandidate = candidate => {
    if (!candidate || typeof candidate !== 'string') return;
    const resolved = path.resolve(candidate);
    if (seen.has(resolved)) return;
    seen.add(resolved);
    candidates.push(resolved);
  };

  if (extractVenvsModule && typeof extractVenvsModule.getVenvDestPath === 'function') {
    try {
      addCandidate(extractVenvsModule.getVenvDestPath());
    } catch {
      // ignore and continue with fallback candidates
    }
  }

  addCandidate(path.join(smokeUserData, 'python-venvs', process.platform));
  addCandidate(path.join(smokeUserData, 'python-venvs', 'prod', process.platform));
  addCandidate(path.join(smokeUserData, 'python-venvs', 'canary', process.platform));
  return candidates;
}

function getVenvPythonCandidates({ venvRootCandidates, venvName }) {
  const binDir = process.platform === 'win32' ? 'Scripts' : 'bin';
  const pythonBin = process.platform === 'win32' ? 'python.exe' : 'python3';
  return venvRootCandidates.map(root => path.join(root, venvName, binDir, pythonBin));
}

function resolveVenvPythonPath({ venvRootCandidates, venvName }) {
  const pythonCandidates = getVenvPythonCandidates({ venvRootCandidates, venvName });
  const existing = pythonCandidates.find(fileExists);
  return {
    pythonPath: existing || pythonCandidates[0],
    pythonCandidates,
  };
}

function runPythonImportProbe({ pythonPath, moduleName, bundledPythonHome, cwd }) {
  if (!fileExists(pythonPath)) {
    fail(`python executable missing at ${pythonPath}`);
  }
  const env = {
    ...process.env,
    // Keep import probes deterministic under packaged smoke environments.
    PYTHONDONTWRITEBYTECODE: process.env.PYTHONDONTWRITEBYTECODE || '1',
    ...(bundledPythonHome ? { PYTHONHOME: bundledPythonHome } : {}),
  };
  try {
    execFileSync(pythonPath, ['-c', `import encodings, ${moduleName}; print('ok')`], {
      env,
      cwd,
      stdio: ['ignore', 'pipe', 'pipe'],
      encoding: 'utf8',
    });
  } catch (error) {
    const detail =
      error && typeof error === 'object' && 'stderr' in error && error.stderr
        ? String(error.stderr).trim()
        : error instanceof Error
          ? error.message
          : String(error);
    fail(`${moduleName} import probe failed for ${pythonPath}: ${detail}`);
  }
}

async function waitForCloudflaredTunnelReady({ cloudflaredPath, timeoutMs }) {
  return new Promise(resolve => {
    const child = spawn(
      cloudflaredPath,
      ['tunnel', '--protocol', 'http2', '--url', 'http://127.0.0.1:65535'],
      {
        env: process.env,
        stdio: ['ignore', 'pipe', 'pipe'],
      }
    );

    let resolved = false;
    let output = '';
    let tunnelUrl = null;
    const maxOutputChars = 12000;
    const done = result => {
      if (resolved) return;
      resolved = true;
      clearTimeout(timer);
      try {
        child.kill('SIGTERM');
      } catch {}
      setTimeout(() => {
        try {
          child.kill('SIGKILL');
        } catch {}
        resolve({ ...result, output, tunnelUrl });
      }, 300);
    };

    const handleChunk = chunk => {
      const text = chunk.toString();
      output = `${output}${text}`;
      if (output.length > maxOutputChars) {
        output = output.slice(output.length - maxOutputChars);
      }

      const urlMatch = output.match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com/gi);
      if (urlMatch && urlMatch.length > 0) {
        tunnelUrl = urlMatch[urlMatch.length - 1];
        done({ ok: true });
        return;
      }

      if (
        /quick tunnel has been created/i.test(output) ||
        /registered tunnel connection/i.test(output)
      ) {
        done({ ok: true });
      }
    };

    child.stdout?.on('data', handleChunk);
    child.stderr?.on('data', handleChunk);

    child.on('error', err => {
      done({ ok: false, error: err.message });
    });

    child.on('exit', (code, signal) => {
      if (resolved) return;
      done({ ok: false, error: `exited early (code=${code}, signal=${signal})` });
    });

    const timer = setTimeout(() => {
      done({ ok: false, error: `timeout after ${timeoutMs}ms` });
    }, timeoutMs);
  });
}

function isCloudflaredQuickTunnelRateLimited(result) {
  const combined = `${result?.error || ''}\n${result?.output || ''}`.toLowerCase();
  return (
    combined.includes('429 too many requests') ||
    combined.includes('status_code="429 too many requests"') ||
    combined.includes('error unmarshaling quicktunnel response') ||
    (combined.includes('quick tunnel') && combined.includes('too many requests'))
  );
}

async function main() {
  const desktopAppDir = path.resolve(__dirname, '..');

  // 1) Resolve a packaged-like runtime root and run Gemini CLI via the bundled Node runtime.
  // In deploy validation we may point this at a real packaged app bundle (Contents/Resources).
  let runtimeRoot;
  let resourcesRoot;
  const overrideResourcesRoot = (process.env.AGLIT_SMOKE_APP_RESOURCES_ROOT || '').trim();
  if (overrideResourcesRoot) {
    resourcesRoot = path.resolve(overrideResourcesRoot);
    runtimeRoot = path.join(resourcesRoot, 'app.asar.unpacked');
  } else {
    const { prepareDevRuntimeEmulationRoot } = require('./prepare-dev-runtime-emulation');
    const runtime = prepareDevRuntimeEmulationRoot();
    runtimeRoot = runtime.runtimeRoot;
    resourcesRoot = runtime.resourcesRoot;
  }

  if (!fileExists(runtimeRoot)) {
    fail(`runtime root missing at ${runtimeRoot}`);
  }
  if (!fileExists(resourcesRoot)) {
    fail(`resources root missing at ${resourcesRoot}`);
  }

  const overrideSmokeUserData = (process.env.AGLIT_SMOKE_USER_DATA_PATH || '').trim();
  const smokeUserData = overrideSmokeUserData
    ? path.resolve(overrideSmokeUserData)
    : fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-smoke-userdata-'));
  ensureDir(smokeUserData);
  // Packaged builds must bundle action tools so p1_custom can invoke first-party web/app/device tools.
  // In dev-runtime-emulation we still load action tools directly from the workspace, so only enforce
  // this when validating a real packaged app bundle.
  if (overrideResourcesRoot) {
    const webToolsRoot = path.join(resourcesRoot, 'action-tools', 'tools');
    if (!fileExists(webToolsRoot)) {
      fail(`packaged action tools missing (expected directory ${webToolsRoot})`);
    }

    const entries = fs
      .readdirSync(webToolsRoot, { withFileTypes: true })
      .filter(entry => entry.isDirectory())
      .map(entry => entry.name);
    const hasAnyMetadata = entries.some(toolId =>
      fileExists(path.join(webToolsRoot, toolId, 'metadata.json'))
    );
    if (!hasAnyMetadata) {
      fail(
        `packaged action tools directory is empty or missing metadata.json under ${webToolsRoot}`
      );
    }
    ok('packaged action tools present (tools)');
  }

  const nodePath = path.join(
    runtimeRoot,
    'dist-electron',
    'runtime',
    process.platform === 'win32' ? 'node.exe' : 'node'
  );

  if (!fileExists(nodePath)) {
    fail(`bundled node runtime missing at ${nodePath}`);
  }

  const geminiCliCandidates = [
    path.join(runtimeRoot, 'node_modules', '@google', 'gemini-cli', 'dist', 'index.js'),
    path.join(runtimeRoot, 'node_modules', '@google', 'gemini-cli', 'bundle', 'gemini.js'),
  ];
  const geminiCli = geminiCliCandidates.find(candidate => fileExists(candidate));
  if (!fileExists(geminiCli)) {
    fail(`gemini cli missing at ${geminiCliCandidates.join(' or ')}`);
  }

  const version = runNode({ nodePath, args: [geminiCli, '--version'], cwd: runtimeRoot }).trim();
  if (!version) {
    fail('gemini --version returned empty output');
  }
  ok(`gemini --version => ${version}`);

  // 1b) Validate bundled cloudflared can launch a quick tunnel from packaged runtime.
  // Strict mode: bundled resources/runtime only (no userData/bin fallback install path).
  const cloudflaredBinaryName = process.platform === 'win32' ? 'cloudflared.exe' : 'cloudflared';
  const cloudflaredBinaryPath = path.join(
    runtimeRoot,
    'node_modules',
    'cloudflared',
    'bin',
    cloudflaredBinaryName
  );
  if (!fileExists(cloudflaredBinaryPath)) {
    fail(`bundled cloudflared binary missing at ${cloudflaredBinaryPath}`);
  }

  const pathManagerSource = path.resolve(__dirname, '..', 'api', 'src', 'utils', 'path-manager.ts');
  if (!fileExists(pathManagerSource)) {
    fail(`path-manager source missing at ${pathManagerSource}`);
  }
  const pathManagerText = fs.readFileSync(pathManagerSource, 'utf8');
  if (!pathManagerText.includes("node_modules', 'cloudflared', 'bin', name")) {
    fail('PathManager cloudflared candidates missing bundled runtime node_modules path');
  }
  if (pathManagerText.includes("path.join(userDataRoot, 'bin', name)")) {
    fail('PathManager still includes userData/bin cloudflared fallback');
  }

  const tunnelProviderSource = path.resolve(
    __dirname,
    '..',
    'api',
    'src',
    'services',
    'remote',
    'tunnel-providers',
    'try-cloudflare-tunnel-provider.ts'
  );
  if (!fileExists(tunnelProviderSource)) {
    fail(`try-cloudflare tunnel provider source missing at ${tunnelProviderSource}`);
  }
  const tunnelProviderText = fs.readFileSync(tunnelProviderSource, 'utf8');
  if (tunnelProviderText.includes('spawnSync(this.binaryName')) {
    fail('TryCloudflare provider still contains PATH fallback resolution');
  }
  if (tunnelProviderText.includes('install-cloudflared.js')) {
    fail('TryCloudflare provider still contains auto-install fallback');
  }

  let cloudflaredVersion = '';
  try {
    cloudflaredVersion = execFileSync(cloudflaredBinaryPath, ['--version'], {
      env: process.env,
      stdio: ['ignore', 'pipe', 'pipe'],
      encoding: 'utf8',
    })
      .split(/\r?\n/)
      .map(line => line.trim())
      .find(Boolean);
  } catch (error) {
    fail(`cloudflared --version failed: ${error instanceof Error ? error.message : String(error)}`);
  }

  if (!cloudflaredVersion) {
    fail('cloudflared --version returned empty output');
  }
  ok(`cloudflared --version => ${cloudflaredVersion}`);

  const cloudflaredStartResult = await waitForCloudflaredTunnelReady({
    cloudflaredPath: cloudflaredBinaryPath,
    timeoutMs: 45000,
  });
  if (!cloudflaredStartResult.ok) {
    if (isCloudflaredQuickTunnelRateLimited(cloudflaredStartResult)) {
      warn(
        `cloudflared quick tunnel smoke hit Cloudflare rate limiting; treating bundled binary launch as validated\n${
          cloudflaredStartResult.output || cloudflaredStartResult.error || '(no output)'
        }`
      );
    } else {
      fail(
        `cloudflared quick tunnel failed to start: ${cloudflaredStartResult.error}\n${cloudflaredStartResult.output || '(no output)'}`
      );
    }
  } else {
    ok(
      `cloudflared quick tunnel startup succeeded${cloudflaredStartResult.tunnelUrl ? ` (${cloudflaredStartResult.tunnelUrl})` : ''}`
    );
  }

  // 2) Verify gemini-cli-core is NOT patched to import mime/lite.js (breaks mime@4 exports).
  const fileUtils = path.join(
    runtimeRoot,
    'node_modules',
    '@google',
    'gemini-cli-core',
    'dist',
    'src',
    'utils',
    'fileUtils.js'
  );
  if (!fileExists(fileUtils)) {
    fail(`gemini-cli-core fileUtils missing at ${fileUtils}`);
  }
  const fileUtilsText = fs.readFileSync(fileUtils, 'utf8');
  if (fileUtilsText.includes('mime/lite.js')) {
    fail(`gemini-cli-core imports mime/lite.js (must be mime/lite): ${fileUtils}`);
  }
  ok('gemini-cli-core imports mime/lite (not mime/lite.js)');

  // Extra: ensure mime/lite resolves under gemini-cli-core dependency graph.
  const geminiCoreDir = path.join(runtimeRoot, 'node_modules', '@google', 'gemini-cli-core');
  try {
    runNode({
      nodePath,
      cwd: geminiCoreDir,
      args: [
        '--input-type=module',
        '-e',
        "import('mime/lite').then(()=>process.exit(0)).catch(()=>process.exit(1))",
      ],
    });
  } catch {
    fail('mime/lite failed to import from @google/gemini-cli-core context');
  }
  ok('mime/lite import works from @google/gemini-cli-core context');

  // 3) Validate bundled venv extraction + runtime probes (all OSes).
  process.env.AGLIT_USER_DATA_PATH = smokeUserData;
  process.env.AGLIT_AI_PATH = resourcesRoot;

  const extractScript = path.resolve(
    runtimeRoot,
    'dist-electron',
    'desktop-app',
    'scripts',
    'extract-bundled-venvs.js'
  );
  if (!fileExists(extractScript)) {
    fail(`extract-bundled-venvs missing at ${extractScript}`);
  }

  let extractVenvsModule = null;
  try {
    extractVenvsModule = require(extractScript);
    if (typeof extractVenvsModule.main !== 'function') {
      fail(`extract-bundled-venvs does not export main(): ${extractScript}`);
    }
    await extractVenvsModule.main();
    ok('bundled python venv extraction completed');
  } catch (error) {
    fail(`venv extraction failed: ${error && error.stack ? error.stack : String(error)}`);
  }

  const venvRootCandidates = getVenvRootCandidates({
    smokeUserData,
    extractVenvsModule,
  });
  if (venvRootCandidates.length === 0) {
    fail('unable to resolve extracted venv root candidates');
  }

  const bundledPythonHomeCandidate = path.join(resourcesRoot, 'python-standalone', 'python');
  const bundledPythonCheckBin =
    process.platform === 'win32' ? 'python.exe' : path.join('bin', 'python3.11');
  const bundledPythonHome = fileExists(path.join(bundledPythonHomeCandidate, bundledPythonCheckBin))
    ? bundledPythonHomeCandidate
    : '';
  if (bundledPythonHome) {
    // python-build-standalone needs PYTHONHOME so stdlib imports resolve reliably.
    process.env.PYTHONHOME = bundledPythonHome;
  }

  const whisperPythonResolution = resolveVenvPythonPath({
    venvRootCandidates,
    venvName: 'whisper',
  });
  const whisperPython = whisperPythonResolution.pythonPath;
  const whisperScript = path.resolve(
    runtimeRoot,
    'dist-electron',
    'desktop-app',
    'scripts',
    'whisper_server.py'
  );
  if (!fileExists(whisperPython)) {
    fail(
      `whisper python missing after extraction. Checked:\n${whisperPythonResolution.pythonCandidates.map(candidate => `  - ${candidate}`).join('\n')}`
    );
  }
  if (!fileExists(whisperScript)) {
    fail(`whisper_server.py missing at ${whisperScript}`);
  }
  const whisperModule = process.platform === 'darwin' ? 'mlx_whisper' : 'whisper';
  runPythonImportProbe({
    pythonPath: whisperPython,
    moduleName: whisperModule,
    bundledPythonHome,
    cwd: smokeUserData,
  });
  ok(`whisper python runtime import probe passed (${whisperModule})`);

  let whisperResult = { ok: false, error: 'not started' };
  const whisperAttempts = process.platform === 'win32' ? 3 : 2;
  for (let attempt = 1; attempt <= whisperAttempts; attempt += 1) {
    whisperResult = await waitForWhisperServerReady({
      pythonPath: whisperPython,
      scriptPath: whisperScript,
      timeoutMs: process.platform === 'win32' ? 240000 : 180000,
      cwd: smokeUserData,
    });
    if (whisperResult.ok) {
      break;
    }
    const transientEarlyExit =
      typeof whisperResult.error === 'string' &&
      whisperResult.error.includes('exited early (code=0');
    if (!transientEarlyExit || attempt === whisperAttempts) {
      break;
    }
    console.warn(
      `[smoke-prod-deps] whisper server exited early on attempt ${attempt}/${whisperAttempts}; retrying...`
    );
    await new Promise(resolve => setTimeout(resolve, 1000));
  }
  if (!whisperResult.ok) fail(`whisper server failed to become ready: ${whisperResult.error}`);
  ok('whisper server reached ready');

  if (process.platform !== 'darwin') {
    const kokoroPythonResolution = resolveVenvPythonPath({
      venvRootCandidates,
      venvName: 'kokoro-tts',
    });
    const kokoroPython = kokoroPythonResolution.pythonPath;
    if (!fileExists(kokoroPython)) {
      fail(
        `kokoro python missing after extraction. Checked:\n${kokoroPythonResolution.pythonCandidates.map(candidate => `  - ${candidate}`).join('\n')}`
      );
    }
    runPythonImportProbe({
      pythonPath: kokoroPython,
      moduleName: 'kokoro_onnx',
      bundledPythonHome,
      cwd: smokeUserData,
    });
    ok('kokoro python runtime import probe passed (kokoro_onnx)');
    console.log('[smoke-prod-deps] SKIP: kokoro helper check only runs on darwin');
  } else {
    // 3b) Kokoro helper artifacts exist and can reach ready.
    const helperPath = path.resolve(
      runtimeRoot,
      'dist-electron',
      'desktop-app',
      'bin',
      'kokoro-tts-helper'
    );
    const metalDir = path.resolve(
      runtimeRoot,
      'dist-electron',
      'desktop-app',
      'bin',
      'mlx-swift_Cmlx.bundle',
      'Contents',
      'Resources'
    );
    const metallib = path.join(metalDir, 'default.metallib');

    if (!fileExists(helperPath)) fail(`kokoro helper missing at ${helperPath}`);
    if (!fileExists(metallib)) fail(`kokoro metallib missing at ${metallib}`);
    ok('kokoro helper + metallib present');

    // SwiftPM resource bundles must be present next to the helper binary.
    // Without these, the helper may still work locally (due to an absolute fallback path baked
    // into the binary) but will crash on customer machines.
    const requiredBundles = [
      'KokoroSwift_KokoroSwift.bundle',
      'MisakiSwift_MisakiSwift.bundle',
      'ZIPFoundation_ZIPFoundation.bundle',
    ];
    for (const bundleName of requiredBundles) {
      const bundlePath = path.resolve(
        runtimeRoot,
        'dist-electron',
        'desktop-app',
        'bin',
        bundleName
      );
      if (!fileExists(bundlePath)) fail(`kokoro SwiftPM resource bundle missing at ${bundlePath}`);
    }
    ok('kokoro SwiftPM resource bundles present');

    // Seed Kokoro models into the isolated userData dir when runtime assets are available.
    // This keeps the smoke test deterministic and avoids relying on the developer machine state.
    const modelDir = path.join(smokeUserData, 'models', 'kokoro');
    ensureDir(modelDir);

    const runtimeAssetBaseUrl = (
      process.env.AGLIT_RUNTIME_ASSET_BASE_URL ||
      process.env.AGLIT_RUNTIME_ASSETS_URL ||
      ''
    ).trim();
    if (runtimeAssetBaseUrl) {
      const base = runtimeAssetBaseUrl.replace(/\/+$/, '');
      const modelUrl = `${base}/tts-model.safetensors`;
      const voicesUrl = `${base}/tts-voices.npz`;
      const modelDest = path.join(modelDir, 'kokoro-v1_0.safetensors');
      const voicesDest = path.join(modelDir, 'voices.npz');
      if (!fileExists(modelDest)) {
        const okDownload = await downloadFile(modelUrl, modelDest);
        if (!okDownload) fail(`failed to fetch kokoro model from ${modelUrl}`);
      }
      if (!fileExists(voicesDest)) {
        const okDownload = await downloadFile(voicesUrl, voicesDest);
        if (!okDownload) fail(`failed to fetch kokoro voices from ${voicesUrl}`);
      }
    }

    const modelFile = path.join(modelDir, 'kokoro-v1_0.safetensors');
    const voicesFile = path.join(modelDir, 'voices.npz');
    if (fileExists(modelFile) && fileExists(voicesFile)) {
      // Hide the SwiftPM build output bundles so this test can't accidentally pass by
      // loading from the developer machine's repo build artifacts.
      const moved = [];
      const hideBundlesIn = buildDir => {
        for (const bundleName of requiredBundles) {
          const p = path.join(buildDir, bundleName);
          if (!fileExists(p)) continue;
          const hidden = `${p}.smoke-hidden`;
          try {
            if (fileExists(hidden)) {
              // Best-effort cleanup from a previous failed run.
              fs.rmSync(hidden, { recursive: true, force: true });
            }
            fs.renameSync(p, hidden);
            moved.push({ from: hidden, to: p });
          } catch {
            // If we can't move it, just continue; the dist bundle checks above still guard packaging.
          }
        }
      };

      hideBundlesIn(
        path.resolve(desktopAppDir, 'native', 'kokoro-tts-helper', '.build', 'release')
      );
      hideBundlesIn(path.resolve(desktopAppDir, 'native', 'kokoro-tts-helper', '.build', 'debug'));

      try {
        const result = await waitForKokoroHelperReady({
          helperPath,
          metalDir,
          modelDir,
          timeoutMs: 60000,
        });
        if (!result.ok) fail(`kokoro helper failed to become ready: ${result.error}`);
        ok('kokoro helper reached ready (without repo build bundles)');
      } finally {
        for (const entry of moved.reverse()) {
          try {
            if (fileExists(entry.to)) {
              fs.rmSync(entry.to, { recursive: true, force: true });
            }
            fs.renameSync(entry.from, entry.to);
          } catch {
            // ignore
          }
        }
      }
    } else {
      console.log(
        '[smoke-prod-deps] SKIP: kokoro models not present in smoke userData; helper ready check skipped'
      );
      console.log(`[smoke-prod-deps] SKIP: expected ${modelFile} and ${voicesFile}`);
    }
  }

  console.log('\n[smoke-prod-deps] PASS');
}

main().catch(error => {
  fail(error && error.stack ? error.stack : String(error));
});
