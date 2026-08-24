#!/usr/bin/env node

/**
 * Smoke test that local dev can reproduce the same dependency/runtime behavior as the
 * packaged desktop app, focused on Gemini CLI + cloudflared runtime dependencies.
 *
 * Run from repo root:
 *   pnpm --filter @aglit-ai/desktop-app run smoke:prod-deps
 */

const { execFileSync, spawn } = require('child_process');
const fs = require('fs');
const path = require('path');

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

  // Sharp is loaded from the packaged-like runtime so this exercises the native @img binding
  // and libvips layout, not the workspace process that assembled the runtime.
  let sharpResult;
  try {
    sharpResult = JSON.parse(
      runNode({
        nodePath,
        cwd: runtimeRoot,
        args: [
          '-e',
          `const sharp=require('sharp');(async()=>{const source=Buffer.alloc(12*8*3,127);const png=await sharp(source,{raw:{width:12,height:8,channels:3}}).resize(6,4).png().toBuffer();const metadata=await sharp(png).metadata();process.stdout.write(JSON.stringify({version:sharp.versions.sharp,vips:sharp.versions.vips,width:metadata.width,height:metadata.height,format:metadata.format}))})().catch(error=>{console.error(error);process.exit(1)})`,
        ],
      })
    );
  } catch (error) {
    fail(
      `sharp native transform failed: ${error instanceof Error ? error.message : String(error)}`
    );
  }
  if (
    sharpResult.version !== '0.35.3' ||
    sharpResult.width !== 6 ||
    sharpResult.height !== 4 ||
    sharpResult.format !== 'png'
  ) {
    fail(`sharp native transform returned unexpected metadata: ${JSON.stringify(sharpResult)}`);
  }
  ok(`sharp ${sharpResult.version} native transform (libvips ${sharpResult.vips})`);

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

  console.log('\n[smoke-prod-deps] PASS');
}

main().catch(error => {
  fail(error && error.stack ? error.stack : String(error));
});
