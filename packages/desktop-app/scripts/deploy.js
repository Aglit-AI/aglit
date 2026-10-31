#!/usr/bin/env node

/**
 * Deployment script for desktop app
 * Builds installers and creates draft GitHub releases
 */

const { execFileSync, execSync, spawn, spawnSync } = require('child_process');
const crypto = require('crypto');
const { Worker } = require('worker_threads');
const https = require('https');
const getAsar = () => require('@electron/asar');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { hasReleaseArtifacts } = require('../../../scripts/deploy/release-artifact-retention.cjs');
const { runDeployStartupCleanup } = require('../../../scripts/deploy/deploy-startup-cleanup.cjs');
const actionToolsArtifactCache = require('../../../scripts/deploy/action-tools-artifact-cache.cjs');
const { nativePackageManager } = require('../../../scripts/deploy/native-package-manager.cjs');
const {
  assertGeneratedOutputsExcludedFromGit,
  knownDeployDeveloperCaches,
} = require('./utils/generated-output-git-guard.cjs');
const { extensionRevisionCount, inspectPackagedExtension } = require('../../../scripts/deploy/managed-chrome-extension-version.cjs');
const { validateMainFile } = require('./validate-electron-main-bundle');
const { resolveManagedHostConcurrency } = require('./utils/managed-host-concurrency.cjs');
const {
  prepareManagedMacSigningKeychain,
  runSecurityTool,
} = require('./utils/managed-macos-signing-keychain');
const { withWorkspaceDistLock } = require('../../../scripts/build/workspace-dist-lock.cjs');
const {
  DEFAULT_PROVIDER_ENTRY_PACKAGES,
  collectProviderRuntimeDependencyClosure,
} = require('./utils/provider-runtime-deps');

function lowerDeployProcessPriority() {
  if (process.env.AGLIT_DEPLOY_LOWER_PRIORITY !== '1') {
    return;
  }
  try {
    const currentPriority = os.getPriority(process.pid);
    const deployPriority = Math.max(currentPriority, 10);
    if (currentPriority < deployPriority) {
      os.setPriority(process.pid, deployPriority);
    }
    console.log(`[Deploy] Running build/deploy process at nice +${deployPriority}.`);
  } catch (error) {
    console.warn(
      '[Deploy] Unable to lower build/deploy process priority:',
      error?.message || error
    );
  }
}

lowerDeployProcessPriority();

function enableLowResourceManagedFastDefaults({ managedRollout = false } = {}) {
  if (!managedRollout) {
    return;
  }
  // The live managed runtime and every tool/provider process it spawns must
  // outrank deployment work. Use the normal unprivileged priority for serving
  // generations and demote the deploy tree instead of relying on privileged
  // negative nice values that a managed runtime cannot reliably apply.
  process.env.AGLIT_MANAGED_GENERATION_NICE =
    process.env.AGLIT_MANAGED_GENERATION_NICE_OVERRIDE ||
    process.env.AGLIT_MANAGED_GENERATION_NICE ||
    '0';
  process.env.AGLIT_DEPLOY_LOWER_PRIORITY = process.env.AGLIT_DEPLOY_LOWER_PRIORITY || '1';
  // Keep managed canaries production-equivalent. The low-resource runner constrains esbuild's
  // Go worker count and lowers scheduling priority instead of changing the shipped asset shape.
  process.env.AGLIT_VITE_MINIFY = process.env.AGLIT_VITE_MINIFY || '1';
  process.env.AGLIT_VITE_REPORT_COMPRESSED_SIZE =
    process.env.AGLIT_VITE_REPORT_COMPRESSED_SIZE || '0';
  lowerDeployProcessPriority();

  // Keep deterministic low-impact build settings without a SIGSTOP governor. The serving runtime
  // is already protected by lower build priority and generation-aware handoff; repeatedly stopping
  // the build process can deadlock a healthy deploy and prolong dual-generation memory usage.
  process.env.NX_DAEMON = process.env.NX_DAEMON || 'false';
  process.env.AGLIT_VITE_MAX_PARALLEL_FILE_OPS =
    process.env.AGLIT_VITE_MAX_PARALLEL_FILE_OPS || '4';
  process.env.ROLLUP_MAX_PARALLEL_FILE_OPS =
    process.env.ROLLUP_MAX_PARALLEL_FILE_OPS || process.env.AGLIT_VITE_MAX_PARALLEL_FILE_OPS;
  process.env.AGLIT_RELEASE_UPLOAD_CONCURRENCY =
    process.env.AGLIT_RELEASE_UPLOAD_CONCURRENCY || '1';
  process.env.AGLIT_DEPLOY_NODE_OLD_SPACE_MB = process.env.AGLIT_DEPLOY_NODE_OLD_SPACE_MB || '2048';

  // A deploy must never suspend its process group. Besides making progress opaque, SIGSTOP can
  // strand a build while it owns the deploy lease and extend the period with two generations in
  // memory. Keep the bounded concurrency and nice priority controls, but ignore legacy governor
  // opt-ins so an inherited machine environment cannot bring them back.
  process.env.AGLIT_DEPLOY_CPU_GOVERNOR = '0';
  process.env.AGLIT_DEPLOY_HOST_PRESSURE_GUARD = '0';
  process.env.AGLIT_LOW_RESOURCE_THROTTLE = '0';
  log(
    `Managed fast deploy lean mode enabled (background priority, resource governor disabled, limited file/upload concurrency, managed generation nice ${process.env.AGLIT_MANAGED_GENERATION_NICE}).`
  );
}

function shouldLowerDeployCommandPriority() {
  return process.env.AGLIT_DEPLOY_LOWER_PRIORITY === '1' && process.platform !== 'win32';
}

function shellQuote(value) {
  return `'${String(value).replace(/'/g, `'\\''`)}'`;
}

function lowerPriorityCommand(command) {
  if (!shouldLowerDeployCommandPriority()) {
    return command;
  }

  if (process.env.AGLIT_DEPLOY_CPU_GOVERNOR === '1') {
    const governorScript = path.resolve(
      __dirname,
      '..',
      '..',
      '..',
      'scripts',
      'dev',
      'low-resource-run.js'
    );
    return `node ${shellQuote(governorScript)} -- sh -c ${shellQuote(command)}`;
  }

  if (process.platform === 'darwin') {
    // The deploy process is already demoted once by lowerDeployProcessPriority(), and the managed
    // lease keeps the whole process group at the intended absolute nice value. Descendants inherit
    // that priority. Wrapping every command in `taskpolicy -b nice -n 10` compounded nice +10 into
    // +20 and put filesystem work into Darwin background I/O: under a live desktop stream, a 47 MB
    // local copy fell below 100 KB/s and a four-second SWC build took several minutes. Keep the CPU
    // demotion, but do not starve the deploy's disk operations or add a second nice increment.
    return command;
  }
  return `sh -c ${shellQuote(command)}`;
}

function deployCommandEnv(env = process.env) {
  const nextEnv = { ...env };
  const oldSpaceMb = Number.parseInt(
    String(
      process.env.AGLIT_DEPLOY_NODE_OLD_SPACE_MB || nextEnv.AGLIT_DEPLOY_NODE_OLD_SPACE_MB || ''
    ),
    10
  );
  if (Number.isFinite(oldSpaceMb) && oldSpaceMb > 0) {
    const nodeOptions = String(nextEnv.NODE_OPTIONS || '');
    if (!nodeOptions.includes('--max-old-space-size=')) {
      nextEnv.NODE_OPTIONS = `${nodeOptions} --max-old-space-size=${oldSpaceMb}`.trim();
    }
  }
  if (process.env.AGLIT_DEPLOY_LOWER_PRIORITY !== '1') {
    return nextEnv;
  }
  return {
    ...nextEnv,
    NX_DAEMON: nextEnv.NX_DAEMON || 'false',
  };
}

function managedUiBuildEnv(env = process.env) {
  const nextEnv = {
    ...env,
    // UI bundling is the largest transient allocation in a managed rollout. Keep it below the
    // serving runtime and pause it when the stable supervisor stops answering instead of letting
    // Vite push every generation into swap and take MCP/task execution down with the deploy.
    AGLIT_LOW_RESOURCE_THROTTLE: '0',
    AGLIT_LOW_RESOURCE_MEMORY_GUARD: env.AGLIT_LOW_RESOURCE_MEMORY_GUARD || '1',
    AGLIT_LOW_RESOURCE_ALLOW_PRESSURE_BYPASS: env.AGLIT_LOW_RESOURCE_ALLOW_PRESSURE_BYPASS || '0',
    AGLIT_LOW_RESOURCE_HEALTH_URL:
      env.AGLIT_LOW_RESOURCE_HEALTH_URL || 'http://127.0.0.1:49118/health',
    AGLIT_LOW_RESOURCE_HEALTH_POLL_MS: env.AGLIT_LOW_RESOURCE_HEALTH_POLL_MS || '1000',
    AGLIT_LOW_RESOURCE_HEALTH_TIMEOUT_MS: env.AGLIT_LOW_RESOURCE_HEALTH_TIMEOUT_MS || '750',
    AGLIT_LOW_RESOURCE_MIN_AVAILABLE_MB: env.AGLIT_LOW_RESOURCE_MIN_AVAILABLE_MB || '2048',
    AGLIT_LOW_RESOURCE_HIGH_RUN_MS: env.AGLIT_LOW_RESOURCE_HIGH_RUN_MS || '500',
    AGLIT_LOW_RESOURCE_HIGH_PAUSE_MS: env.AGLIT_LOW_RESOURCE_HIGH_PAUSE_MS || '500',
    AGLIT_LOW_RESOURCE_EXTREME_RUN_MS: env.AGLIT_LOW_RESOURCE_EXTREME_RUN_MS || '200',
    AGLIT_LOW_RESOURCE_EXTREME_PAUSE_MS: env.AGLIT_LOW_RESOURCE_EXTREME_PAUSE_MS || '1000',
  };
  const nodeOptions = String(nextEnv.NODE_OPTIONS || '');
  const oldSpaceMb = Math.max(
    512,
    Number.parseInt(String(env.AGLIT_DEPLOY_UI_OLD_SPACE_MB || '4096'), 10) || 4096
  );
  const uiNodeOptions = nodeOptions.replace(/(?:^|\s)--max-old-space-size=\d+/g, ' ').trim();
  nextEnv.NODE_OPTIONS = `${uiNodeOptions} --max-old-space-size=${oldSpaceMb}`.trim();
  return nextEnv;
}

function runManagedUiBuild({ env, cwd, timeoutMs }) {
  // Nx restores the complete content-hashed UI bundle atomically on a cache hit. Calling the
  // package script directly made every UI deploy launch Vite even when the exact same UI inputs
  // had already been built. The deploy planner owns interface/workspace prerequisites, so do not
  // run the target dependency graph a second time here.
  run(
    'pnpm exec nx run @aglit-ai/desktop-app:build-ui --excludeTaskDependencies --outputStyle=static',
    {
      env: managedUiBuildEnv(env),
      cwd,
      timeoutMs,
    }
  );
  require('./validate-dist-assets').validatePreviewCaptureAssets(
    env?.AGLIT_VITE_BUILD_OUT_DIR || path.join(cwd, 'dist')
  );
}

function parseDeployNumber(value, fallback) {
  const parsed = Number.parseFloat(String(value ?? '').trim());
  return Number.isFinite(parsed) ? parsed : fallback;
}

function sleepSync(ms) {
  if (!Number.isFinite(ms) || ms <= 0) {
    return;
  }
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, Math.floor(ms));
}

function getHostPressureSnapshot() {
  const cpuCount = Math.max(1, os.cpus().length);
  return {
    loadRatio: os.loadavg()[0] / cpuCount,
  };
}

function waitForSafeHostPressure(commandLabel) {
  if (process.env.AGLIT_DEPLOY_HOST_PRESSURE_GUARD !== '1') {
    return;
  }

  const maxLoadRatio = parseDeployNumber(process.env.AGLIT_DEPLOY_HOST_PRESSURE_LOAD_RATIO, 0.75);
  const maxWaitMs = Math.max(
    0,
    Math.floor(parseDeployNumber(process.env.AGLIT_DEPLOY_HOST_PRESSURE_MAX_WAIT_MS, 8 * 60 * 1000))
  );
  const pollMs = Math.max(
    1000,
    Math.floor(parseDeployNumber(process.env.AGLIT_DEPLOY_HOST_PRESSURE_POLL_MS, 5000))
  );

  const startedAt = Date.now();
  let lastLogAt = 0;
  while (true) {
    const snapshot = getHostPressureSnapshot();
    const loadOk = snapshot.loadRatio <= maxLoadRatio;
    if (loadOk) {
      return;
    }

    const elapsedMs = Date.now() - startedAt;
    const reason = `load=${snapshot.loadRatio.toFixed(2)}x/${maxLoadRatio.toFixed(2)}x`;
    if (elapsedMs >= maxWaitMs) {
      throw new Error(
        `Refusing to start deploy command because host pressure stayed high for ${(
          elapsedMs / 1000
        ).toFixed(
          1
        )}s before ${commandLabel}: ${reason}. Wait for the machine to settle or set AGLIT_DEPLOY_HOST_PRESSURE_GUARD=0 for an intentional override.`
      );
    }

    if (Date.now() - lastLogAt > 30000) {
      warn(`Waiting before deploy command due to host pressure (${reason}): ${commandLabel}`);
      lastLogAt = Date.now();
    }
    sleepSync(Math.min(pollMs, maxWaitMs - elapsedMs));
  }
}

function terminateDeployChildren(signal = 'TERM') {
  if (process.platform === 'win32') {
    return;
  }
  try {
    spawnSync('pkill', [`-${signal}`, '-P', String(process.pid)], { stdio: 'ignore' });
  } catch {}
}

for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
  process.once(signal, () => {
    terminateDeployChildren(signal.replace(/^SIG/, ''));
    process.exit(128 + (os.constants.signals?.[signal] || 1));
  });
}

// Configuration
const DEFAULT_RELEASE_REPOS = {
  darwin: 'Aglit-AI/desktop-app-release',
  win32: 'Aglit-AI/desktop-app-release',
  linux: 'Aglit-AI/desktop-app-release',
};
const DEFAULT_RUNTIME_ASSET_REPOS = {
  darwin: 'Aglit-AI/desktop-app-release-mac-models',
  win32: 'Aglit-AI/desktop-app-release-win-models',
  linux: 'Aglit-AI/desktop-app-release-linux-models',
};
const DEFAULT_RUNTIME_ASSET_TAG = 'models';
const RUNTIME_ASSET_MANIFEST_NAME = 'runtime-assets-manifest.json';
const DEFAULT_RUNTIME_TOOL_REPOS = {
  darwin: 'Aglit-AI/desktop-app-release-mac-runtime',
  win32: 'Aglit-AI/desktop-app-release-win-runtime',
  linux: 'Aglit-AI/desktop-app-release-linux-runtime',
};
const DEFAULT_RUNTIME_TOOL_TAG = 'runtime';
const RUNTIME_TOOL_MANIFEST_NAME = 'runtime-tools-manifest.json';
const DEFAULT_RUNTIME_MODELS_ARCHIVE_NAME = 'dist-models.tar.gz';
const RUNTIME_TOOL_EXTRA_ENTRY_PACKAGES = [
  '@xenova/transformers',
  'onnxruntime-node',
  'onnxruntime-web',
];
const MANAGED_WINDOWS_ELECTRON_RUNTIME_ENTRY_PACKAGES = [
  '@aglit-ai/sdk',
  'ajv',
  'ajv-formats',
  'better-sqlite3',
  'cloudflared',
  'electron',
  'semver',
  'sharp',
  '@img/sharp-win32-x64',
  '@img/sharp-libvips-win32-x64',
  'ws',
];
const MANAGED_WINDOWS_REQUIRED_ELECTRON_RUNTIME_FILES = [
  path.join('better-sqlite3', 'package.json'),
  path.join('better-sqlite3', 'lib', 'index.js'),
  path.join('better-sqlite3', 'build', 'Release', 'better_sqlite3.node'),
  path.join('cloudflared', 'bin', 'cloudflared.exe'),
  path.join('sharp', 'package.json'),
  path.join('ws', 'package.json'),
  path.join('@img', 'sharp-win32-x64', 'package.json'),
  path.join('@img', 'sharp-libvips-win32-x64', 'package.json'),
];
const MANAGED_WINDOWS_REQUIRED_UNPACKED_ROOT_NODE_MODULE_FILES = [
  path.join('@aglit-ai', 'sdk', 'package.json'),
  path.join('@aglit-ai', 'types', 'package.json'),
  path.join('@openai', 'codex', 'package.json'),
  path.join('@openai', 'codex-win32-x64', 'package.json'),
  path.join('debug', 'package.json'),
  path.join('long', 'package.json'),
];
const MANAGED_WINDOWS_CODEX_NATIVE_BINARY_CANDIDATE_FILES = [
  path.join('@openai', 'codex-win32-x64', 'vendor', 'x86_64-pc-windows-msvc', 'bin', 'codex.exe'),
  path.join('@openai', 'codex-win32-x64', 'vendor', 'x86_64-pc-windows-msvc', 'codex', 'codex.exe'),
];
const MANAGED_WINDOWS_REQUIRED_UNPACKED_ROOT_FILES = ['package.json'];
const MANAGED_WINDOWS_CODEX_NATIVE_PACKAGE = '@openai/codex-win32-x64';
const MANAGED_WINDOWS_UNPACKED_ROOT_ENTRY_PACKAGES = [
  ...new Set([
    '@openai/codex',
    MANAGED_WINDOWS_CODEX_NATIVE_PACKAGE,
    '@aglit-ai/types',
    '@aglit-ai/sdk',
    'debug',
    'long',
  ]),
];
const MANAGED_WINDOWS_UNPACKED_ROOT_EXCLUDED_PACKAGES = new Set([
  '@hurdlegroup/robotjs',
  'better-sqlite3',
  'cloudflared',
  'electron',
  'fsevents',
  'node-pty', // Retired direct Electron PTY must not re-enter the root payload.
  'sharp',
]);
const MANAGED_WINDOWS_RUNTIME_REPAIR_PACKAGES = [
  'better-sqlite3',
  'cloudflared',
  'sharp',
  'ws',
  '@img/sharp-win32-x64',
  '@img/sharp-libvips-win32-x64',
];
const MANAGED_WINDOWS_HOST_NATIVE_RUNTIME_REPAIR_PACKAGES = new Set([
  'better-sqlite3',
  'cloudflared',
]);
const MANAGED_MAC_TARGET_ARCH = (process.env.AGLIT_MANAGED_MAC_ARCH || process.arch).trim();
const MANAGED_MAC_CODEX_NATIVE_ARCH =
  MANAGED_MAC_TARGET_ARCH === 'arm64' || MANAGED_MAC_TARGET_ARCH === 'aarch64' ? 'arm64' : 'x64';
const MANAGED_MAC_CODEX_NATIVE_PACKAGE = `@openai/codex-darwin-${MANAGED_MAC_CODEX_NATIVE_ARCH}`;
const MANAGED_MAC_CODEX_TARGET_TRIPLE =
  MANAGED_MAC_CODEX_NATIVE_ARCH === 'arm64' ? 'aarch64-apple-darwin' : 'x86_64-apple-darwin';
const MANAGED_MAC_CODEX_NATIVE_BINARY_CANDIDATE_FILES = [
  path.join(
    '@openai',
    `codex-darwin-${MANAGED_MAC_CODEX_NATIVE_ARCH}`,
    'vendor',
    MANAGED_MAC_CODEX_TARGET_TRIPLE,
    'bin',
    'codex'
  ),
  path.join(
    '@openai',
    `codex-darwin-${MANAGED_MAC_CODEX_NATIVE_ARCH}`,
    'vendor',
    MANAGED_MAC_CODEX_TARGET_TRIPLE,
    'codex',
    'codex'
  ),
];
const MANAGED_MAC_UNPACKED_ROOT_ENTRY_PACKAGES = [
  '@openai/codex',
  MANAGED_MAC_CODEX_NATIVE_PACKAGE,
  'undici',
  'ws',
];
const MANAGED_MAC_REQUIRED_UNPACKED_ROOT_FILES = [
  path.join('@openai', 'codex', 'package.json'),
  path.join('@openai', `codex-darwin-${MANAGED_MAC_CODEX_NATIVE_ARCH}`, 'package.json'),
  path.join('undici', 'package.json'),
  path.join('undici', 'index.js'),
  path.join('ws', 'package.json'),
  path.join('ws', 'index.js'),
];
const MANAGED_LINUX_TARGET_ARCH = (process.env.AGLIT_MANAGED_LINUX_ARCH || 'arm64').trim();
const MANAGED_LINUX_CODEX_NATIVE_PACKAGE = `@openai/codex-linux-${MANAGED_LINUX_TARGET_ARCH}`;
const MANAGED_LINUX_NODE_PTY_NATIVE_PACKAGE = `@lydell/node-pty-linux-${MANAGED_LINUX_TARGET_ARCH}`;
const MANAGED_LINUX_CODEX_TARGET_TRIPLE =
  MANAGED_LINUX_TARGET_ARCH === 'arm64'
    ? 'aarch64-unknown-linux-musl'
    : 'x86_64-unknown-linux-musl';
const MANAGED_LINUX_CODEX_NATIVE_BINARY_CANDIDATE_FILES = [
  path.join(
    '@openai',
    `codex-linux-${MANAGED_LINUX_TARGET_ARCH}`,
    'vendor',
    MANAGED_LINUX_CODEX_TARGET_TRIPLE,
    'bin',
    'codex'
  ),
  path.join(
    '@openai',
    `codex-linux-${MANAGED_LINUX_TARGET_ARCH}`,
    'vendor',
    MANAGED_LINUX_CODEX_TARGET_TRIPLE,
    'codex',
    'codex'
  ),
];
const MANAGED_LINUX_UNPACKED_ROOT_ENTRY_PACKAGES = [
  '@openai/codex',
  MANAGED_LINUX_CODEX_NATIVE_PACKAGE,
  MANAGED_LINUX_NODE_PTY_NATIVE_PACKAGE,
  // The Linux managed fast path runs API modules directly from app.asar.unpacked.
  // Keep pure JS dependencies used by dynamically-loaded first-party providers available there.
  'node-forge',
];
const MANAGED_LINUX_REQUIRED_UNPACKED_ROOT_FILES = [
  path.join('@openai', 'codex', 'package.json'),
  path.join('@openai', `codex-linux-${MANAGED_LINUX_TARGET_ARCH}`, 'package.json'),
  path.join('@lydell', `node-pty-linux-${MANAGED_LINUX_TARGET_ARCH}`, 'package.json'),
  path.join('@lydell', `node-pty-linux-${MANAGED_LINUX_TARGET_ARCH}`, 'pty.node'),
  path.join('node-forge', 'package.json'),
];

const resolveReleaseRepo = () => {
  const platform = process.platform;
  const platformOverride =
    (platform === 'darwin' && process.env.AGLIT_RELEASE_REPO_MAC) ||
    (platform === 'win32' && process.env.AGLIT_RELEASE_REPO_WIN) ||
    (platform === 'linux' && process.env.AGLIT_RELEASE_REPO_LINUX);

  return (
    platformOverride ||
    process.env.AGLIT_RELEASE_REPO ||
    process.env.RELEASE_REPO ||
    DEFAULT_RELEASE_REPOS[platform] ||
    'Aglit-AI/desktop-app-release'
  );
};

const RELEASE_REPO = resolveReleaseRepo();
const PACKAGE_JSON_PATH = path.join(__dirname, '..', 'package.json');
const DESKTOP_APP_DIR = path.resolve(__dirname, '..');
const REPO_ROOT = path.join(__dirname, '..', '..', '..');
const MANAGED_WINDOWS_LOCAL_RUNTIME_PACKAGE_DIRS = new Map([
  ['@aglit-ai/sdk', path.join(REPO_ROOT, 'packages', 'sdk')],
  ['@aglit-ai/types', path.join(REPO_ROOT, 'packages', 'types')],
]);
const MANAGED_DEVICE_REGISTRY_PATH = path.join(
  REPO_ROOT,
  'packages',
  'pipeline-app', 'data', 'managed-device-registry.json'
);
const MANAGED_DEVICE_REGISTRY_SYNC_SCRIPT_PATH = path.join(
  REPO_ROOT,
  'packages',
  'public-api',
  'scripts',
  'sync-managed-device-registry-to-kv.mjs'
);
const MODEL_COMPANY_ALLOWLIST_SYNC_SCRIPT_PATH = path.join(
  REPO_ROOT,
  'packages',
  'public-api',
  'scripts',
  'sync-model-company-allowlist-to-kv.mjs'
);
const REMOTE_MAC_DEPLOY_SCRIPT_PATH = path.join(
  REPO_ROOT,
  'scripts',
  'deploy',
  'deploy-remote-mac-app.sh'
);
const MANAGED_DESKTOP_STREAM_QA_SCRIPT_PATH = path.join(
  REPO_ROOT,
  'scripts',
  'qa',
  'verify-managed-desktop-streams.mjs'
);
const REMOTE_WINDOWS_DEPLOY_SCRIPT_PATH = path.join(
  REPO_ROOT,
  'scripts',
  'deploy',
  'deploy-remote-windows-app.sh'
);
const REMOTE_LINUX_DEPLOY_SCRIPT_PATH = path.join(
  REPO_ROOT,
  'scripts',
  'deploy',
  'deploy-remote-linux-app.sh'
);
const MANAGED_EMAIL_GROUP_CHECK_SCRIPT_PATH = path.join(
  REPO_ROOT,
  'scripts',
  'deploy',
  'check-managed-email-groups.mjs'
);
const GITHUB_RELEASE_ASSET_MAX_BYTES = 2 * 1024 * 1024 * 1024;
const DEFAULT_ASYNC_COMMAND_TIMEOUT_MS = 0;
const DEFAULT_MANAGED_UI_BUILD_TIMEOUT_MS = Math.max(
  0,
  Math.floor(parseDeployNumber(process.env.AGLIT_DEPLOY_MANAGED_UI_BUILD_TIMEOUT_MS, 0))
);
const DEFAULT_DEPLOY_PREFLIGHT_TIMEOUT_MS = 60 * 1000;
const DEFAULT_RELEASE_UPLOAD_TIMEOUT_MS = 60 * 60 * 1000;
const DEFAULT_DEPLOY_WORKSPACE_DIR = path.join(os.homedir(), '.aglit-ai', 'deploy', 'aglit-ai');
// Independent task checkouts must not share build state or release outputs.
// Keep one stable workspace per checkout so warm builds reuse their own cache.
const ISOLATED_BUILD_WORKSPACE = !normalizeOptionalString(process.env.AGLIT_DEPLOY_WORK_DIR) &&
  !normalizeOptionalString(process.env.AGLIT_RELEASE_DIR) &&
  (process.argv.includes('--build-only') || process.argv.includes('--local-only'));
const CHECKOUT_BUILD_WORKSPACE_DIR = path.join(DEFAULT_DEPLOY_WORKSPACE_DIR, 'build-workspaces',
  crypto.createHash('sha256').update(fs.realpathSync(REPO_ROOT)).digest('hex'));
const DEFAULT_COMMAND_WORKSPACE_DIR = ISOLATED_BUILD_WORKSPACE
  ? CHECKOUT_BUILD_WORKSPACE_DIR : DEFAULT_DEPLOY_WORKSPACE_DIR;
const REPO_GENERATED_ARTIFACT_DIRS = [
  path.join(REPO_ROOT, '.deploy-state'),
  path.join(REPO_ROOT, '.deploy-locks'),
  path.join(REPO_ROOT, '.deploy-logs'),
  path.join(REPO_ROOT, 'release'),
  path.join(REPO_ROOT, 'packages', 'public-api', 'remote-access-dist'),
  path.join(REPO_ROOT, '.wrangler'),
];

function canWriteWithinDir(baseDir) {
  const probeDir = path.join(
    baseDir,
    `.deploy-write-probe-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}`
  );
  try {
    fs.mkdirSync(probeDir, { recursive: true });
    fs.rmSync(probeDir, { recursive: true, force: true });
    return true;
  } catch {
    return false;
  }
}

function resolveDeployWorkspaceDir() {
  const override = normalizeOptionalString(process.env.AGLIT_DEPLOY_WORK_DIR);
  if (override) {
    const resolvedOverride = path.isAbsolute(override)
      ? override
      : path.resolve(REPO_ROOT, override);
    if (!canWriteWithinDir(resolvedOverride)) {
      throw new Error(
        `AGLIT_DEPLOY_WORK_DIR is not writable: ${resolvedOverride}. Set it to a writable path.`
      );
    }
    return resolvedOverride;
  }

  if (canWriteWithinDir(DEFAULT_COMMAND_WORKSPACE_DIR)) {
    return DEFAULT_COMMAND_WORKSPACE_DIR;
  }

  if (canWriteWithinDir(REPO_ROOT)) {
    console.warn(
      `Unable to use external deploy work dir ${DEFAULT_COMMAND_WORKSPACE_DIR}; falling back to repo root.`
    );
    return REPO_ROOT;
  }

  console.warn(
    `Unable to use external deploy work dir ${DEFAULT_COMMAND_WORKSPACE_DIR} or repo root; falling back to desktop package dir.`
  );
  return DESKTOP_APP_DIR;
}

function markNeverIndex(dir, { create = true } = {}) {
  try {
    if (!create && !fs.existsSync(dir)) {
      return;
    }
    if (create) {
      fs.mkdirSync(dir, { recursive: true });
    }
    fs.writeFileSync(
      path.join(dir, '.metadata_never_index'),
      'Aglit deploy/generated artifacts are intentionally excluded from Spotlight indexing.\n',
      'utf8'
    );
  } catch (error) {
    warn(`Unable to write Spotlight exclusion marker for ${dir}: ${error.message}`);
  }
}

function checkGeneratedOutputGitSafety() {
  const generatedRoots = [REPO_ROOT, DESKTOP_APP_DIR].includes(DEPLOY_WORKSPACE_DIR)
    ? [DEPLOY_STATE_DIR, DEPLOY_LOG_DIR, DEPLOY_LOCK_DIR, getReleaseDir()]
    : [DEPLOY_WORKSPACE_DIR];
  const snapshotChecks = [
    ...assertGeneratedOutputsExcludedFromGit(generatedRoots),
    ...assertGeneratedOutputsExcludedFromGit(knownDeployDeveloperCaches(os.homedir()), {
      category: 'developer-cache',
    }),
  ];
  for (const { output, gitRoot } of snapshotChecks) {
    log(`Generated deploy output is excluded from Git snapshots: ${output} (Git root ${gitRoot}).`);
  }
  return snapshotChecks;
}

function prepareDeployWorkspaceDirs() {
  checkGeneratedOutputGitSafety();
  markNeverIndex(DEPLOY_WORKSPACE_DIR);
  markNeverIndex(DEPLOY_LOCK_DIR);
  markNeverIndex(DEPLOY_STATE_DIR);
  markNeverIndex(DEPLOY_LOG_DIR);
  markNeverIndex(getReleaseDir());
  for (const dir of REPO_GENERATED_ARTIFACT_DIRS) {
    markNeverIndex(dir, { create: false });
  }
}

const DEPLOY_WORKSPACE_DIR = resolveDeployWorkspaceDir();
const DEPLOY_LOCK_DIR = path.join(DEPLOY_WORKSPACE_DIR, '.deploy-locks');
// Public-only recovery ships through the public-api lease below. It must not wait
// behind an unrelated managed desktop rollout that can spend minutes on guest handoff.
const DEPLOY_LOCK_FAMILY = process.argv.includes('--managed-public-api-only')
  ? 'public-api'
  : 'desktop-app';
const DEPLOY_LOCK_PATH = path.join(
  DEPLOY_LOCK_DIR,
  `${DEPLOY_LOCK_FAMILY}-deploy-${process.platform}.lock`
);
const SHARED_DEPLOY_LOCK_PATH = path.join(DEFAULT_DEPLOY_WORKSPACE_DIR, '.deploy-locks',
  `${DEPLOY_LOCK_FAMILY}-deploy-${process.platform}.lock`);
const CHECKOUT_BUILD_LOCK_PATH = path.join(CHECKOUT_BUILD_WORKSPACE_DIR, '.deploy-locks',
  `${DEPLOY_LOCK_FAMILY}-deploy-${process.platform}.lock`);
const DEPLOY_STATE_DIR = path.join(DEPLOY_WORKSPACE_DIR, '.deploy-state');
const SKIP_POSTDEPLOY_MARKER_PATH = path.join(DEPLOY_STATE_DIR, 'skip-postdeploy.json');
const NX_DESKTOP_PROJECT = '@aglit-ai/desktop-app';
const MANAGED_WORKSPACE_BUILD_PROJECTS = [
  '@aglit-ai/types',
  '@aglit-ai/crypto',
  '@aglit-ai/sdk',
  '@aglit-ai/public-api-client',
  '@aglit-ai/pipeline-app',
];
const MANAGED_NX_WORKSPACE_BUILD_RULES = [
  {
    project: '@aglit-ai/types',
    trackedPrefixes: ['packages/types/'],
    dependents: [],
    outputMarker: 'packages/types/dist/index.js',
  },
  {
    project: '@aglit-ai/crypto',
    trackedPrefixes: ['packages/crypto/'],
    dependents: [],
    outputMarker: 'packages/crypto/dist/esm/index.js',
  },
  {
    project: '@aglit-ai/sdk',
    trackedPrefixes: ['packages/sdk/'],
    dependents: [],
    // vite.config.ts imports the SDK while loading the desktop build configuration, so a clean
    // committed-source checkout must materialize its package entry before any UI build starts.
    outputMarker: 'packages/sdk/dist/index.js',
  },
  {
    project: '@aglit-ai/public-api-client',
    trackedPrefixes: ['packages/public-api-client/'],
    dependents: [],
    outputMarker: 'packages/public-api-client/dist/index.js',
  },
  {
    project: '@aglit-ai/pipeline-app',
    trackedPrefixes: ['packages/pipeline-app/workspaces/aglit/'],
    dependents: [],
    // Runtime deltas preserve the active generation's bundled workspace resources. Re-export
    // them only when their canonical source changes; a clean committed-source tree having no
    // gitignored dist directory is not itself a reason to rebuild every workspace.
    outputMarker: null,
  },
  {
    project: '@aglit-ai/pipeline-app',
    trackedPrefixes: ['packages/pipeline-app/workspaces/enterprise/'],
    dependents: [],
    outputMarker: null,
  },
];
const PUBLIC_API_REMOTE_ACCESS_DEPLOY_PREFIXES = [
  'packages/public-api/company-assets/',
  'packages/public-api/remote-access-dist/',
  'packages/public-api/scripts/copy-chat-dist.cjs',
  'packages/public-api/src/worker/remote-access-api-worker.ts',
  'packages/public-api/wrangler.toml',
];
const MANAGED_DESKTOP_TARGET_RULES = {
  'typecheck-ui': [
    'packages/runtime-ui/',
    'packages/desktop-app/src/',
    'packages/desktop-app/index.html',
    'packages/desktop-app/preview-capture.html',
    'packages/desktop-app/vite.config.',
    'packages/chrome-extension/',
  'packages/shared-ui/',
    'packages/public-api-client/',
    'packages/crypto/',
    'packages/types/',
  ],
  'build-ui': [
    'packages/runtime-ui/',
    'packages/desktop-app/src/',
    'packages/desktop-app/index.html',
    'packages/desktop-app/preview-capture.html',
    'packages/desktop-app/vite.config.',
    'packages/shared-ui/',
    'packages/public-api-client/',
    'packages/crypto/',
    'packages/types/',
  ],
  'typecheck-electron': [
    'packages/desktop-app/api/',
    'packages/desktop-app/electron/',
    'packages/desktop-app/tsconfig.electron.json',
    'packages/desktop-app/api/tsconfig.json',
    'packages/pipeline-app/workspaces/enterprise/',
    'packages/public-api-client/',
    'packages/crypto/',
    'packages/types/',
  ],
  'build-api': [
    'packages/desktop-app/api/',
    'packages/desktop-app/shared/',
    'packages/desktop-app/api/tsconfig.json',
    'packages/desktop-app/scripts/utils/desktop-managed-data.cjs',
    'packages/desktop-app/scripts/write-build-info.js',
    'packages/pipeline-app/workspaces/enterprise/',
    'packages/public-api-client/',
    'packages/crypto/',
    'packages/types/',
  ],
  'build-electron': [
    'packages/desktop-app/api/',
    'packages/desktop-app/electron/',
    'packages/desktop-app/shared/',
    'packages/desktop-app/tsconfig.electron.json',
    'packages/desktop-app/api/tsconfig.json',
    'packages/desktop-app/scripts/build-electron-main.js',
    'packages/desktop-app/scripts/utils/desktop-managed-data.cjs',
    'packages/desktop-app/scripts/write-build-info.js',
    'packages/pipeline-app/workspaces/enterprise/',
    'packages/public-api-client/',
    'packages/crypto/',
    'packages/types/',
  ],
  'prepare-runtime': [
    'packages/desktop-app/api/src/standalone/',
    'packages/desktop-app/scripts/bundle-node.js',
    'packages/desktop-app/scripts/build-mcp-stdio-server.js',
    'packages/desktop-app/scripts/sync-runtime-scripts.js',
    'packages/desktop-app/resources/',
  ],
  'build-screen-capture-helper': [
    'packages/desktop-app/native/screen-capture-helper/',
    'packages/desktop-app/scripts/build-screen-capture-helper.js',
  ],
  'build-windows-input-helper': [
    'packages/desktop-app/native/windows-input-helper/',
    'packages/desktop-app/scripts/build-windows-input-helper.js',
  ],
  'sync-interfaces': ['scripts/sync/', 'packages/desktop-app/api/src/'],
};
const MANAGED_FAST_PATH_ALLOWED_PREFIXES = [
  'packages/pipeline-app/workspaces/defaults/',
  'packages/root-workspace/',
  'scripts/tools/generate-action-tool-types.ts',
  'packages/runtime-ui/',
    'packages/desktop-app/src/',
  'packages/desktop-app/api/src/',
  'packages/desktop-app/api/',
  'packages/desktop-app/electron/',
  'packages/desktop-app/shared/',
  'packages/desktop-app/electron-bootstrap.js',
  'packages/desktop-app/index.html',
  'packages/desktop-app/vite.config.',
  'packages/desktop-app/scripts/build-api.js',
  'packages/desktop-app/scripts/build-electron-main.js',
  'packages/desktop-app/scripts/utils/desktop-managed-data.cjs',
  'packages/desktop-app/scripts/write-build-info.js',
  'packages/desktop-app/scripts/build-mcp-stdio-server.js',
  'packages/desktop-app/scripts/build-screen-capture-helper.js',
  'packages/desktop-app/native/screen-capture-helper/',
  'packages/desktop-app/scripts/build-windows-input-helper.js',
  'packages/desktop-app/native/windows-input-helper/',
  'packages/desktop-app/scripts/bundle-node.js',
  'packages/desktop-app/scripts/sync-runtime-scripts.js',
  'packages/desktop-app/scripts/sync-managed-unpacked-runtime.js',
  'packages/desktop-app/scripts/codex-io-readiness.js',
  'packages/desktop-app/scripts/deploy.js',
  'packages/shared-ui/',
  'packages/sdk/',
  'packages/public-api-client/',
  'packages/crypto/',
  'packages/types/',
  'packages/pipeline-app/workspaces/aglit/',
  'packages/pipeline-app/workspaces/enterprise/',
  'scripts/sync/',
];
const MANAGED_RUNTIME_ONLY_TRACKED_PREFIXES = [
  'scripts/sync/',
  'packages/pipeline-app/workspaces/defaults/',
  'packages/root-workspace/',
  'scripts/tools/generate-action-tool-types.ts',
  'packages/runtime-ui/',
    'packages/desktop-app/src/',
  'packages/desktop-app/api/',
  'packages/desktop-app/electron/',
  'packages/desktop-app/shared/',
  'packages/desktop-app/index.html',
  'packages/desktop-app/vite.config.',
  'packages/desktop-app/scripts/build-api.js',
  'packages/desktop-app/scripts/build-electron-main.js',
  'packages/desktop-app/scripts/utils/desktop-managed-data.cjs',
  'packages/desktop-app/scripts/write-build-info.js',
  'packages/desktop-app/scripts/build-mcp-stdio-server.js',
  'packages/desktop-app/scripts/build-screen-capture-helper.js',
  'packages/desktop-app/native/screen-capture-helper/',
  'packages/desktop-app/scripts/build-windows-input-helper.js',
  'packages/desktop-app/native/windows-input-helper/',
  'packages/desktop-app/scripts/bundle-node.js',
  'packages/desktop-app/scripts/sync-runtime-scripts.js',
  'packages/desktop-app/scripts/sync-managed-unpacked-runtime.js',
  'packages/desktop-app/scripts/sync-public-company-assets.js',
  'packages/desktop-app/scripts/codex-io-readiness.js',
  'packages/desktop-app/scripts/deploy.js',
  'packages/chrome-extension/',
  'scripts/deploy/deploy-remote-mac-app.sh',
  'scripts/deploy/deploy-remote-windows-app.sh',
  'scripts/deploy/deploy-remote-linux-app.sh',
  'packages/desktop-app/electron-bootstrap.js',
  'packages/shared-ui/',
  'packages/sdk/',
  'packages/pipeline-app/workspaces/aglit/',
  'packages/pipeline-app/workspaces/enterprise/',
  'packages/public-api-client/',
  'packages/crypto/',
  'packages/types/',
];
const MANAGED_FAST_PATH_BLOCKED_PREFIXES = [
  'packages/desktop-app/resources/',
  'packages/desktop-app/scripts/before-pack',
  'packages/desktop-app/scripts/after-pack',
  'packages/desktop-app/scripts/notarize',
  'packages/desktop-app/scripts/bundle-python',
  'packages/desktop-app/scripts/bundle-python-venvs',
  'packages/desktop-app/scripts/build:screen-capture-helper',
  'packages/desktop-app/scripts/build:camera-capture-helper',
  'packages/desktop-app/scripts/build:sdk-xpc-client',
  'packages/desktop-app/scripts/build:sdk-xpc-broker',
  'packages/desktop-app/electron-builder',
];
const MANAGED_FAST_WINDOWS_RESOURCES_DIR = path.join(
  DEPLOY_STATE_DIR,
  'managed-fast',
  'windows',
  'resources'
);
const MANAGED_FAST_WINDOWS_RUNTIME_ARCHIVE_PATH = path.join(
  DEPLOY_STATE_DIR,
  'managed-fast',
  'windows',
  'dist-electron-runtime.tar'
);
const MANAGED_FAST_WINDOWS_REPAIR_ARCHIVE_PATH = path.join(
  DEPLOY_STATE_DIR,
  'managed-fast',
  'windows',
  'root-node-modules-repair.tar'
);
const MANAGED_FAST_WINDOWS_REPAIR_STAGE_DIR = path.join(
  DEPLOY_STATE_DIR,
  'managed-fast',
  'windows',
  'root-node-modules-repair-stage'
);
const MANAGED_FAST_WINDOWS_RUNTIME_STAGE_DIR = path.join(
  DEPLOY_STATE_DIR,
  'managed-fast',
  'windows',
  'dist-electron-runtime-stage'
);
const MANAGED_FAST_LINUX_DELTA_ARCHIVE_PATH = path.join(
  DEPLOY_STATE_DIR,
  'managed-fast',
  'linux',
  'runtime-delta.tar.gz'
);
const MANAGED_FAST_LINUX_DELTA_STAGE_DIR = path.join(
  DEPLOY_STATE_DIR,
  'managed-fast',
  'linux',
  'runtime-delta-stage'
);
const MANAGED_FAST_PLATFORM_BUILD_ROOT = path.join(DEPLOY_STATE_DIR, 'managed-fast', 'builds');
const MANAGED_FAST_BUILD_STAMP_PATH = path.join(
  DEPLOY_STATE_DIR,
  'managed-fast',
  'build-artifacts.json'
);
const MANAGED_FAST_MAC_RUNTIME_APP_PATH = path.join(
  DEPLOY_STATE_DIR,
  'managed-fast',
  'mac-runtime-delta',
  'Aglit AI.app'
);
const MANAGED_MAC_TCC_SIGN_IDENTITY =
  process.env.AGLIT_MANAGED_MAC_SIGN_IDENTITY ||
  'Developer ID Application: Aglit AI, Inc. (8DVJD3J343)';

function resolveDeployLogDir() {
  const override = (process.env.AGLIT_DEPLOY_LOG_DIR || '').trim();
  if (override) {
    return path.isAbsolute(override) ? override : path.resolve(DEPLOY_WORKSPACE_DIR, override);
  }

  return process.platform === 'win32'
    ? path.join(process.env.APPDATA || os.homedir(), 'Aglit AI (Dev)', 'logs')
    : path.join(os.homedir(), 'Library', 'Logs', '@aglit-ai', 'desktop-app');
}

// Deploy log file path. Best-effort only: if we can't write to the OS log dir
// (common in sandboxed/CI environments), fall back to a repo-local path and
// never fail the deploy just because logging is unavailable.
let DEPLOY_LOG_DIR = resolveDeployLogDir();
let DEPLOY_LOG_PATH = path.join(DEPLOY_LOG_DIR, 'deploy.log');
let FILE_LOGGING_DISABLED = false;
let DEPLOY_LOCK_HELD = false;
let DEPLOY_LOCK_HEARTBEAT_TIMER = null;
let DEPLOY_LOCK_SIGNAL_HANDLERS_REGISTERED = false;
let DESKTOP_PACKAGE_JSON_CACHE = null;

function setFallbackDeployLogDir(reason) {
  // Keep it deterministic and inside the repo so it's writable in restricted environments.
  const fallbackDir = path.join(DEPLOY_WORKSPACE_DIR, '.deploy-logs');
  if (DEPLOY_LOG_DIR === fallbackDir) {
    return;
  }

  DEPLOY_LOG_DIR = fallbackDir;
  DEPLOY_LOG_PATH = path.join(DEPLOY_LOG_DIR, 'deploy.log');

  try {
    fs.mkdirSync(DEPLOY_LOG_DIR, { recursive: true });
    const timestamp = new Date().toISOString();
    fs.appendFileSync(
      DEPLOY_LOG_PATH,
      `[${timestamp}] [WARN] Falling back to repo-local deploy log dir (${reason}).\n`
    );
  } catch {
    FILE_LOGGING_DISABLED = true;
  }
}
let ACTIVE_RELEASE_DIR = null;
const MANAGED_MAC_BUNDLE_METADATA_NAME = 'managed-mac-bundle-metadata.json';

function resolveReleaseDir() {
  const override = (process.env.AGLIT_RELEASE_DIR || '').trim();
  if (!override) {
    return path.join(DEPLOY_WORKSPACE_DIR, 'release');
  }
  return path.isAbsolute(override) ? override : path.resolve(DEPLOY_WORKSPACE_DIR, override);
}

function getReleaseDir() {
  if (!ACTIVE_RELEASE_DIR) {
    ACTIVE_RELEASE_DIR = resolveReleaseDir();
  }
  return ACTIVE_RELEASE_DIR;
}

function getManagedMacBundleMetadataPath(releaseDir = getReleaseDir()) {
  return path.join(releaseDir, MANAGED_MAC_BUNDLE_METADATA_NAME);
}

function setReleaseDir(dir) {
  ACTIVE_RELEASE_DIR = dir;
  process.env.AGLIT_RELEASE_DIR = dir;
}

function isPositiveInteger(value) {
  return Number.isInteger(value) && value > 0;
}

function parseOptionalInt(value, fallback = 0) {
  const parsed = Number.parseInt(String(value || '').trim(), 10);
  if (!Number.isFinite(parsed) || parsed < 0) {
    return fallback;
  }
  return parsed;
}

function processExists(pid) {
  if (!isPositiveInteger(pid)) {
    return false;
  }
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // EPERM means the process exists but we cannot signal it.
    return error && error.code === 'EPERM';
  }
}

function readDeployLock(lockPath = DEPLOY_LOCK_PATH) {
  if (!fs.existsSync(lockPath)) {
    return null;
  }
  try {
    return JSON.parse(fs.readFileSync(lockPath, 'utf8'));
  } catch {
    return null;
  }
}

function writeDeployLock(lockData, { exclusive = false } = {}) {
  fs.mkdirSync(DEPLOY_LOCK_DIR, { recursive: true });
  fs.writeFileSync(DEPLOY_LOCK_PATH, JSON.stringify(lockData, null, 2) + '\n', {
    encoding: 'utf8', flag: exclusive ? 'wx' : 'w',
  });
}

function releaseDeployLock() {
  if (DEPLOY_LOCK_HEARTBEAT_TIMER) {
    clearInterval(DEPLOY_LOCK_HEARTBEAT_TIMER);
    DEPLOY_LOCK_HEARTBEAT_TIMER = null;
  }
  if (!DEPLOY_LOCK_HELD) {
    return;
  }

  try {
    const current = readDeployLock();
    if (!current || current.pid === process.pid) {
      fs.rmSync(DEPLOY_LOCK_PATH, { force: true });
    }
  } catch {}
  DEPLOY_LOCK_HELD = false;
}

function clearSkipPostdeployMarker() {
  try {
    fs.rmSync(SKIP_POSTDEPLOY_MARKER_PATH, { force: true });
  } catch {}
}

function writeSkipPostdeployMarker(reason = '') {
  try {
    fs.mkdirSync(DEPLOY_STATE_DIR, { recursive: true });
    fs.writeFileSync(
      SKIP_POSTDEPLOY_MARKER_PATH,
      JSON.stringify(
        {
          reason: normalizeOptionalString(reason) || 'runtime-assets-only',
          createdAt: new Date().toISOString(),
        },
        null,
        2
      ) + '\n',
      'utf8'
    );
  } catch {}
}

function startDeployLockHeartbeat() {
  if (!DEPLOY_LOCK_HELD || DEPLOY_LOCK_HEARTBEAT_TIMER) {
    return;
  }

  DEPLOY_LOCK_HEARTBEAT_TIMER = setInterval(() => {
    try {
      const current = readDeployLock();
      if (!current || current.pid !== process.pid) {
        return;
      }
      writeDeployLock({
        ...current,
        heartbeatAt: new Date().toISOString(),
      });
    } catch {}
  }, 15000);
}

function registerDeployLockSignalHandlers() {
  if (DEPLOY_LOCK_SIGNAL_HANDLERS_REGISTERED) {
    return;
  }
  DEPLOY_LOCK_SIGNAL_HANDLERS_REGISTERED = true;

  process.on('exit', () => {
    releaseDeployLock();
  });

  const terminate = signal => {
    error(`Received ${signal}. Releasing deploy lock and exiting.`);
    releaseDeployLock();
    process.exit(signal === 'SIGINT' ? 130 : 143);
  };

  process.on('SIGINT', () => terminate('SIGINT'));
  process.on('SIGTERM', () => terminate('SIGTERM'));
}

// This short synchronous guard serializes stale removal and exclusive creation
// among updated deploy entrypoints. Legacy versions do not honor it: one release
// owner remains required. An interrupted/unknown guard fails closed; age alone
// never authorizes removing it.
function tryAcquireDeployLock() {
  // Build and rollout check each other's same-checkout ownership under one
  // synchronous guard. Independent builds hold only their own workspace lock.
  const defaultWorkspace = !normalizeOptionalString(process.env.AGLIT_DEPLOY_WORK_DIR);
  const guardPath = `${defaultWorkspace ? SHARED_DEPLOY_LOCK_PATH : DEPLOY_LOCK_PATH}.acquire`;
  const guardOwnerPath = path.join(guardPath, `${process.pid}-${crypto.randomUUID()}.owner`);
  let wroteGuardOwner = false;
  fs.mkdirSync(DEPLOY_LOCK_DIR, { recursive: true });
  fs.mkdirSync(path.dirname(guardPath), { recursive: true });
  try {
    fs.mkdirSync(guardPath);
  } catch (guardError) {
    if (guardError?.code === 'EEXIST') return { waiting: 'initializing acquisition guard' };
    throw guardError;
  }
  try {
    fs.writeFileSync(guardOwnerPath, '', { flag: 'wx' });
    wroteGuardOwner = true;
    if (defaultWorkspace) {
      const otherPath = ISOLATED_BUILD_WORKSPACE ? SHARED_DEPLOY_LOCK_PATH : CHECKOUT_BUILD_LOCK_PATH;
      if (otherPath !== DEPLOY_LOCK_PATH) {
        const other = readDeployLock(otherPath);
        if (!other && fs.existsSync(otherPath)) return { waiting: 'unverified checkout build ownership' };
        if (other && (!isPositiveInteger(Number(other.pid)) || !normalizeOptionalString(other.token) ||
            !Number.isFinite(Date.parse(other.startedAt || '')))) {
          return { waiting: 'unverified checkout build ownership' };
        }
        if (other && processExists(Number(other.pid))) {
          const joinedParent = other.pid === process.ppid && other.token &&
            other.token === normalizeOptionalString(process.env.AGLIT_DEPLOY_LOCK_TOKEN);
          if (!joinedParent) {
            if (other.hostname !== os.hostname() || typeof other.cwd !== 'string' || !path.isAbsolute(other.cwd)) {
              return { waiting: 'unverified checkout build ownership' };
            }
            // Older records lack sourceRoot and their cwd may be outside the
            // checkout. Preserve that live owner until it settles.
            if (other.sourceRoot !== undefined &&
                (typeof other.sourceRoot !== 'string' || !path.isAbsolute(other.sourceRoot))) {
              return { waiting: 'unverified checkout build ownership' };
            }
            if (!ISOLATED_BUILD_WORKSPACE || other.sourceRoot === undefined ||
                fs.realpathSync(other.sourceRoot) === fs.realpathSync(REPO_ROOT)) {
              return { waiting: `live build in this checkout pid=${other.pid}` };
            }
          }
        }
      }
    }
    const existingLock = readDeployLock();
    if (!existingLock && fs.existsSync(DEPLOY_LOCK_PATH)) {
      return { waiting: 'initializing or unreadable deploy lock' };
    }
    if (existingLock) {
      const lockPid = Number(existingLock.pid);
      if (!isPositiveInteger(lockPid) || !normalizeOptionalString(existingLock.token) ||
          existingLock.hostname !== os.hostname() ||
          !Number.isFinite(Date.parse(existingLock.startedAt || ''))) {
        return { waiting: 'unverified deploy ownership' };
      }
      const inheritedLockToken = normalizeOptionalString(process.env.AGLIT_DEPLOY_LOCK_TOKEN);
      if (inheritedLockToken && existingLock.token === inheritedLockToken &&
          lockPid === process.ppid && processExists(lockPid)) {
        log(`Joined parent deploy lock owned by pid=${lockPid}.`);
        return { acquired: true };
      }
      // Heavy work can finish before external rollout polling. A stale heartbeat
      // never licenses stealing a live deployment, including explicit force flags.
      if (processExists(lockPid)) return { waiting: `live deploy owner pid=${lockPid}` };
      const currentLock = readDeployLock();
      if (!currentLock || currentLock.pid !== existingLock.pid ||
          currentLock.token !== existingLock.token ||
          currentLock.startedAt !== existingLock.startedAt ||
          processExists(Number(currentLock.pid))) {
        return { waiting: 'changed deploy ownership' };
      }
      log(`Removing dead-owner deploy lock: ${DEPLOY_LOCK_PATH}`);
      fs.unlinkSync(DEPLOY_LOCK_PATH);
    }
    const lockToken = crypto.randomUUID();
    try {
      writeDeployLock({
        pid: process.pid,
        token: lockToken,
        platform: process.platform,
        hostname: os.hostname(),
        cwd: process.cwd(),
        sourceRoot: fs.realpathSync(REPO_ROOT),
        command: process.argv.join(' '),
        startedAt: new Date().toISOString(),
        heartbeatAt: new Date().toISOString(),
      }, { exclusive: true });
    } catch (lockError) {
      if (lockError?.code === 'EEXIST') return { waiting: 'competing deploy ownership' };
      throw lockError;
    }
    process.env.AGLIT_DEPLOY_LOCK_TOKEN = lockToken;
    DEPLOY_LOCK_HELD = true;
    startDeployLockHeartbeat();
    log(`Acquired deploy lock: ${DEPLOY_LOCK_PATH}`);
    return { acquired: true };
  } finally {
    if (wroteGuardOwner) {
      try {
        // Only this unique owner's successful unlink licenses removing the empty
        // directory. An ENOENT loser must never remove a replacement guard.
        fs.unlinkSync(guardOwnerPath);
        fs.rmdirSync(guardPath);
      } catch {}
    }
  }
}

async function acquireDeployLock() {
  const configuredWaitMs = Number(process.env.AGLIT_DEPLOY_LOCK_WAIT_MS ?? 7200000);
  if (!Number.isSafeInteger(configuredWaitMs) || configuredWaitMs < 0 || configuredWaitMs > 7200000) {
    throw new Error('AGLIT_DEPLOY_LOCK_WAIT_MS must be an integer from 0 to 7200000.');
  }
  // This protects shared outputs or a live rollout, never independent builds.
  // Zero fails immediately when occupied. Signal handlers precede the wait.
  const deadline = Date.now() + configuredWaitMs;
  let reportedOwner = '';
  for (;;) {
    const result = tryAcquireDeployLock();
    if (result.acquired) return;
    if (Date.now() >= deadline) {
      throw new Error(`Timed out waiting for ${result.waiting}; existing ownership was preserved.`);
    }
    if (result.waiting !== reportedOwner) {
      log(`Waiting for ${result.waiting} (bounded wait ${configuredWaitMs}ms).`);
      reportedOwner = result.waiting;
    }
    await new Promise(resolve => setTimeout(resolve, Math.min(1000, Math.max(1, deadline - Date.now()))));
  }
}

// Ensure log directory exists
function ensureLogDir() {
  if (FILE_LOGGING_DISABLED) {
    return;
  }
  if (!fs.existsSync(DEPLOY_LOG_DIR)) {
    try {
      fs.mkdirSync(DEPLOY_LOG_DIR, { recursive: true });
    } catch (error) {
      setFallbackDeployLogDir(
        `cannot create log dir ${quote(DEPLOY_LOG_DIR)} (${error?.code || 'unknown'})`
      );
    }
  }
}

function logToFile(message) {
  if (FILE_LOGGING_DISABLED) {
    return;
  }

  ensureLogDir();
  const timestamp = new Date().toISOString();
  const logLine = `[${timestamp}] ${message}\n`;
  try {
    fs.appendFileSync(DEPLOY_LOG_PATH, logLine);
  } catch (error) {
    setFallbackDeployLogDir(
      `cannot append to ${quote(DEPLOY_LOG_PATH)} (${error?.code || 'unknown'})`
    );
    if (FILE_LOGGING_DISABLED) {
      return;
    }
    try {
      fs.appendFileSync(DEPLOY_LOG_PATH, logLine);
    } catch {
      FILE_LOGGING_DISABLED = true;
    }
  }
}

function timestamp() {
  return new Date().toISOString();
}

function logLine(message) {
  console.log(`[${timestamp()}] ${message}`);
}

function logRawToFile(message) {
  if (FILE_LOGGING_DISABLED) {
    return;
  }

  ensureLogDir();
  try {
    fs.appendFileSync(DEPLOY_LOG_PATH, message);
  } catch (error) {
    setFallbackDeployLogDir(
      `cannot append raw to ${quote(DEPLOY_LOG_PATH)} (${error?.code || 'unknown'})`
    );
    if (FILE_LOGGING_DISABLED) {
      return;
    }
    try {
      fs.appendFileSync(DEPLOY_LOG_PATH, message);
    } catch {
      FILE_LOGGING_DISABLED = true;
    }
  }
}

function log(message) {
  logLine(`🚀 [Deploy] ${message}`);
  logToFile(`[INFO] ${message}`);
}

function getPathSizeBytes(targetPath) {
  let total = 0;
  const stack = [targetPath];
  while (stack.length > 0) {
    const current = stack.pop();
    let stats;
    try {
      stats = fs.lstatSync(current);
    } catch {
      continue;
    }
    total += stats.size;
    if (!stats.isDirectory() || stats.isSymbolicLink()) {
      continue;
    }
    let entries;
    try {
      entries = fs.readdirSync(current, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      stack.push(path.join(current, entry.name));
    }
  }
  return total;
}

function formatByteCount(bytes) {
  const units = ['B', 'KB', 'MB', 'GB'];
  let value = Number.isFinite(bytes) ? Math.max(0, bytes) : 0;
  let unitIndex = 0;
  while (value >= 1024 && unitIndex < units.length - 1) {
    value /= 1024;
    unitIndex += 1;
  }
  return `${value.toFixed(value >= 10 || unitIndex === 0 ? 0 : 1)} ${units[unitIndex]}`;
}

function pruneStaleManagedDesktopBuildCaches() {
  const cacheRoot = path.join(DESKTOP_APP_DIR, '.cache');
  if (!fs.existsSync(cacheRoot)) {
    return;
  }
  let removed = 0;
  let reclaimedBytes = 0;
  for (const entry of fs.readdirSync(cacheRoot, { withFileTypes: true })) {
    if (!entry.isDirectory() || !entry.name.startsWith('dev-electron-dist-tmp-')) {
      continue;
    }
    const entryPath = path.join(cacheRoot, entry.name);
    const sizeBefore = getPathSizeBytes(entryPath);
    fs.rmSync(entryPath, { recursive: true, force: true });
    removed += 1;
    reclaimedBytes += sizeBefore;
  }
  if (removed > 0) {
    log(
      `Pruned ${removed} stale managed desktop temp build cache(s), reclaimed ${formatByteCount(
        reclaimedBytes
      )}.`
    );
  }
}

function quote(value) {
  return `"${String(value).replace(/"/g, '\\"')}"`;
}

function normalizeOptionalString(value) {
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
}

function resolveManagedMacSigningIdentity(keychainPath = null) {
  const configured = normalizeOptionalString(
    process.env.AGLIT_MANAGED_MAC_SIGN_IDENTITY || process.env.CSC_NAME
  );
  if (configured) {
    return configured.startsWith('Developer ID Application:')
      ? configured
      : `Developer ID Application: ${configured}`;
  }
  const output = runSecurityTool(
    ['find-identity', '-v', '-p', 'codesigning', ...(keychainPath ? [keychainPath] : [])],
    { allowFail: true }
  );
  if (!output) {
    return null;
  }
  const match = output.match(/"([^"]*Developer ID Application: Aglit AI, Inc\. \(8DVJD3J343\))"/);
  return match?.[1] || null;
}

function runManagedMacCodeSignProbe(identity, keychainPath) {
  const probeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-managed-sign-probe.'));
  const sourcePath = path.join(probeDir, 'probe.c');
  const binaryPath = path.join(probeDir, 'probe');
  try {
    fs.writeFileSync(sourcePath, 'int main(){return 0;}\n');
    const compileResult = spawnSync('/usr/bin/clang', [sourcePath, '-o', binaryPath], {
      cwd: DESKTOP_APP_DIR,
      encoding: 'utf8',
      timeout: 30_000,
    });
    if (compileResult.status !== 0) {
      return false;
    }
    const signResult = spawnSync(
      'codesign',
      [
        '--force',
        '--timestamp=none',
        ...(keychainPath ? ['--keychain', keychainPath] : []),
        '--sign',
        identity,
        binaryPath,
      ],
      {
        cwd: DESKTOP_APP_DIR,
        encoding: 'utf8',
        timeout: 60_000,
      }
    );
    return signResult.status === 0;
  } finally {
    fs.rmSync(probeDir, { recursive: true, force: true });
  }
}

function restartSecuritydForManagedMacSigning() {
  const result = spawnSync('sudo', ['-n', 'killall', 'securityd'], {
    cwd: DESKTOP_APP_DIR,
    encoding: 'utf8',
    timeout: 30_000,
  });
  if (result.status !== 0) {
    return false;
  }
  spawnSync('sleep', ['2'], { cwd: DESKTOP_APP_DIR, timeout: 5_000 });
  return true;
}

function ensureManagedMacCodeSignCanUsePrivateKey(identity, keychainPath) {
  if (runManagedMacCodeSignProbe(identity, keychainPath)) {
    return;
  }
  warn(
    'Managed macOS Developer ID signing probe failed; restarting securityd once and retrying keychain preparation.'
  );
  if (!restartSecuritydForManagedMacSigning()) {
    throw new Error(
      'Managed macOS Developer ID signing probe failed and securityd could not be restarted noninteractively.'
    );
  }
  prepareManagedMacSigningKeychain({ log, warn });
  if (!runManagedMacCodeSignProbe(identity, keychainPath)) {
    throw new Error(
      'Managed macOS Developer ID signing probe still failed after securityd restart.'
    );
  }
}

function ensureManagedMacSigningPrivateKeyReady() {
  const keychainPath = prepareManagedMacSigningKeychain({ log, warn });
  const identity = resolveManagedMacSigningIdentity(keychainPath);
  if (identity) {
    ensureManagedMacCodeSignCanUsePrivateKey(identity, keychainPath);
  }
  return { identity, keychainPath };
}

function readManagedMacBundleSignature(appPath) {
  const result = spawnSync('codesign', ['-dv', '--verbose=2', appPath], {
    cwd: DESKTOP_APP_DIR,
    encoding: 'utf8',
    timeout: 30_000,
  });
  if (result.status !== 0) {
    return null;
  }
  return `${result.stdout || ''}${result.stderr || ''}`;
}

function hasStableManagedMacTccSignature(appPath) {
  const signature = readManagedMacBundleSignature(appPath);
  if (
    !signature ||
    /Signature=adhoc/i.test(signature) ||
    !/TeamIdentifier=8DVJD3J343/.test(signature) ||
    !/Authority=Developer ID Application:/i.test(signature)
  ) {
    return false;
  }

  const verifyResult = spawnSync('codesign', ['--verify', '--deep', '--strict', appPath], {
    cwd: DESKTOP_APP_DIR,
    encoding: 'utf8',
    timeout: 120_000,
  });
  if (verifyResult.status !== 0) {
    warn(
      `Managed macOS bundle has stable signing metadata but failed verification; re-signing. ${
        (verifyResult.stderr || verifyResult.stdout || '').trim().split('\n')[0]
      }`
    );
    return false;
  }

  return true;
}

const FORBIDDEN_MANAGED_MACOS_EXECUTABLE_DIR_ENTRIES = ['.git', '.gitignore', '.codex-home'];

function removeForbiddenManagedMacExecutableDirEntries(appPath) {
  const macOsDir = path.join(appPath, 'Contents', 'MacOS');
  if (!fs.existsSync(macOsDir)) {
    return [];
  }
  const removed = [];
  for (const entry of FORBIDDEN_MANAGED_MACOS_EXECUTABLE_DIR_ENTRIES) {
    const target = path.join(macOsDir, entry);
    if (!fs.existsSync(target)) {
      continue;
    }
    fs.rmSync(target, { recursive: true, force: true });
    removed.push(target);
  }
  if (removed.length > 0) {
    warn(
      `Removed runtime dotfiles from managed macOS executable directory before signing:\n${removed
        .map(entry => `- ${entry}`)
        .join('\n')}`
    );
  }
  return removed;
}

function assertNoForbiddenManagedMacExecutableDirEntries(appPath) {
  const macOsDir = path.join(appPath, 'Contents', 'MacOS');
  const present = FORBIDDEN_MANAGED_MACOS_EXECUTABLE_DIR_ENTRIES.map(entry =>
    path.join(macOsDir, entry)
  ).filter(entryPath => fs.existsSync(entryPath));
  if (present.length > 0) {
    throw new Error(
      `Managed macOS app bundle contains runtime dotfiles under Contents/MacOS; refusing to deploy a TCC-poisoned bundle:\n${present
        .map(entry => `- ${entry}`)
        .join('\n')}`
    );
  }
}

function verifyManagedBundleIsolation(appPath, { stripSource = false } = {}) {
  const script = path.resolve(__dirname, '../../../scripts/deploy/managed-demo-isolation.py');
  const output = execFileSync(
    'python3',
    [script, stripSource ? '--strip-source' : '--bundle-only', appPath],
    { encoding: 'utf8', timeout: 120_000 }
  );
  const result = JSON.parse(output);
  if (result.bundleIsolationVerified !== true) {
    throw new Error('Managed payload contains first-party source or could not be audited.');
  }
  log(
    stripSource
      ? `Removed ${result.removedFiles} first-party source/map files from staged bundle before signing.`
      : 'Managed payload source isolation verified locally before upload.'
  );
  return result;
}

function signManagedMacBundleForTcc(appPath, { preferOuterOnly = false } = {}) {
  if (process.platform !== 'darwin') {
    throw new Error('Managed macOS bundle signing is only supported on macOS.');
  }
  verifyManagedBundleIsolation(appPath, { stripSource: true });
  removeForbiddenManagedMacExecutableDirEntries(appPath);
  assertNoForbiddenManagedMacExecutableDirEntries(appPath);
  if (!preferOuterOnly && hasStableManagedMacTccSignature(appPath)) {
    log('Managed macOS bundle already has stable Developer ID signing; skipping codesign.');
    return true;
  }
  if ((process.env.AGLIT_SKIP_MANAGED_BUNDLE_RESIGN || '').trim() === '1') {
    warn(
      'Skipping managed macOS bundle re-sign because AGLIT_SKIP_MANAGED_BUNDLE_RESIGN=1. Existing bundle signing will be reused.'
    );
    return false;
  }
  const codesignKeychain = prepareManagedMacSigningKeychain({ log, warn });
  const identity = resolveManagedMacSigningIdentity(codesignKeychain);
  if (!identity) {
    if ((process.env.AGLIT_MANAGED_MAC_ALLOW_ADHOC || '').trim() === '1') {
      warn(
        'No Developer ID signing identity found; falling back to guest ad-hoc signing because AGLIT_MANAGED_MAC_ALLOW_ADHOC=1.'
      );
      return false;
    }
    throw new Error(
      'Managed macOS rollouts require a Developer ID Application signing identity so ScreenCaptureKit TCC grants survive deploys. ' +
        'Set AGLIT_MANAGED_MAC_SIGN_IDENTITY or install the Aglit Developer ID certificate.'
    );
  }
  ensureManagedMacCodeSignCanUsePrivateKey(identity, codesignKeychain);
  const entitlementsPath = path.join(DESKTOP_APP_DIR, 'entitlements.mac.plist');

  // Clean extended attributes, quarantine flags, and permissions that frequently cause
  // "the code cannot be read by the verifier (file system permissions etc.)" during
  // the TCC-stability signing step on staged bundles from electron-builder fast packs.
  // Without this, managed deploys get stuck and never deliver new supervisor code
  // (which contains the aggressive old-TCC-grant prune) or run the sh seed that also cleans.
  log('Pre-cleaning staged bundle for TCC signing (xattr + perms)...');
  run(`xattr -cr ${quote(appPath)} || true`, { cwd: DESKTOP_APP_DIR });
  run(`chmod -R u+rwX ${quote(appPath)} || true`, { cwd: DESKTOP_APP_DIR });
  run(`find ${quote(appPath)} -type d -exec chmod 755 {} + 2>/dev/null || true`, {
    cwd: DESKTOP_APP_DIR,
  });
  run(`find ${quote(appPath)} -type f -exec chmod u+rw {} + 2>/dev/null || true`, {
    cwd: DESKTOP_APP_DIR,
  });

  const signBundle = ({ deep = false } = {}) => run(
    [
      'codesign',
      '--force',
      ...(deep ? ['--deep'] : []),
      '--options',
      'runtime',
      '--timestamp=none',
      '--entitlements',
      quote(entitlementsPath),
      ...(codesignKeychain && fs.existsSync(codesignKeychain)
        ? ['--keychain', quote(codesignKeychain)]
        : []),
      '--sign',
      quote(identity),
      quote(appPath),
    ].join(' '),
    { cwd: DESKTOP_APP_DIR, stdio: 'inherit' }
  );
  if (preferOuterOnly) {
    // Runtime overlays commonly change JS/resources while retaining valid nested
    // signatures. Bind native hashes first, then seal only the changed outer app.
    // Strict deep verification is still mandatory; any invalid nested code uses
    // the existing deep-signing path below before this payload can be accepted.
    refreshManagedMacNativeArtifactManifest(appPath);
    log('Trying outer-only seal for managed macOS runtime delta.');
    signBundle();
    const verification = spawnSync('codesign', ['--verify', '--deep', '--strict', appPath], {
      cwd: DESKTOP_APP_DIR, encoding: 'utf8', timeout: 120_000,
    });
    if (verification.status === 0) {
      assertNoForbiddenManagedMacExecutableDirEntries(appPath);
      const signature = readManagedMacBundleSignature(appPath) || '';
      if (/Signature=adhoc/i.test(signature) || !/TeamIdentifier=8DVJD3J343/.test(signature)
          || !/Authority=Developer ID Application:/i.test(signature)) {
        throw new Error('Managed runtime delta did not retain Developer ID signing.');
      }
      log('Outer-only runtime seal passed strict deep verification; nested native signatures preserved.');
      return true;
    }
    warn('Outer-only runtime seal did not pass strict deep verification; using full deep signing.');
  }
  log(`Signing managed macOS bundle with "${identity}" for stable TCC identity...`);
  signBundle({ deep: true });
  // Deep signing can change native helper bytes. Bind their final hashes before
  // sealing the outer resource closure again, without re-signing nested helpers.
  if (refreshManagedMacNativeArtifactManifest(appPath)) {
    signBundle();
  }
  run(`codesign --verify --deep --strict --verbose=2 ${quote(appPath)}`, {
    cwd: DESKTOP_APP_DIR,
    stdio: 'inherit',
  });
  assertNoForbiddenManagedMacExecutableDirEntries(appPath);
  const signature = readManagedMacBundleSignature(appPath) ?? '';
  if (/Signature=adhoc/i.test(signature) || !/TeamIdentifier=8DVJD3J343/.test(signature)) {
    throw new Error(`Managed macOS bundle did not retain Developer ID signing:\n${signature}`);
  }
  return true;
}

function refreshManagedMacNativeArtifactManifest(appPath) {
  // Deep signing may change helpers. Refresh an existing compatibility copy before
  // the final outer seal so guest reconstruction copies the exact signed bytes.
  const compatibilityBin = path.join(appPath, 'Contents', 'Resources', 'app.asar.unpacked', 'bin');
  const compatibilityUpdated = fs.existsSync(compatibilityBin)
    ? synchronizeManagedMacCompatibilityBin(appPath)
    : false;
  const nativeRoot = path.join(
    appPath,
    'Contents',
    'Resources',
    'app.asar.unpacked',
    'dist-electron',
    'desktop-app'
  );
  const buildInfoPath = path.join(nativeRoot, 'build-info.json');
  if (!fs.existsSync(buildInfoPath)) return compatibilityUpdated;
  const buildInfo = JSON.parse(fs.readFileSync(buildInfoPath, 'utf8'));
  const requiredPaths = [
    'bin/screen-capture-helper',
    'bin/screen-capture-helper.app/Contents/MacOS/screen-capture-helper',
  ];
  const files = Array.isArray(buildInfo.files) ? buildInfo.files : [];
  const nativeFiles = requiredPaths.map(relativePath => {
    const artifact = path.join(nativeRoot, relativePath);
    return {
      path: relativePath,
      sha256: computeFileSha256(artifact),
      bytes: fs.statSync(artifact).size,
    };
  });
  if (
    nativeFiles.every(actual => {
      const matching = files.filter(entry => entry.path === actual.path);
      return (
        matching.length === 1 &&
        matching[0].sha256 === actual.sha256 &&
        matching[0].bytes === actual.bytes
      );
    })
  )
    return compatibilityUpdated;
  buildInfo.files = [
    ...files.filter(entry => !requiredPaths.includes(entry.path)),
    ...nativeFiles,
  ].sort((left, right) => left.path.localeCompare(right.path));
  fs.writeFileSync(buildInfoPath, `${JSON.stringify(buildInfo, null, 2)}\n`, 'utf8');
  return true;
}

function ensureManagedMacPayloadSignedForTcc(payloadsByPlatform) {
  const macPayload = payloadsByPlatform?.mac;
  if (macPayload?.patchMode === 'unpacked-runtime-only') {
    return payloadsByPlatform;
  }
  const sourceApp = normalizeOptionalString(macPayload?.sourceApp);
  if (!sourceApp || !sourceApp.endsWith('.app') || !fs.existsSync(sourceApp)) {
    return payloadsByPlatform;
  }
  const sourceStats = fs.statSync(sourceApp);
  if (!sourceStats.isDirectory()) {
    return payloadsByPlatform;
  }

  const signedForStableTcc = signManagedMacBundleForTcc(sourceApp);
  if (!signedForStableTcc) {
    return payloadsByPlatform;
  }

  macPayload.extraArgs = Array.from(
    new Set([...(Array.isArray(macPayload.extraArgs) ? macPayload.extraArgs : []), '--no-sign'])
  );
  macPayload.signedForStableTcc = true;
  return payloadsByPlatform;
}

function readDesktopPackageJson() {
  if (DESKTOP_PACKAGE_JSON_CACHE) {
    return DESKTOP_PACKAGE_JSON_CACHE;
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(PACKAGE_JSON_PATH, 'utf8'));
    DESKTOP_PACKAGE_JSON_CACHE = parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    DESKTOP_PACKAGE_JSON_CACHE = {};
  }
  return DESKTOP_PACKAGE_JSON_CACHE;
}

function readRuntimeAssetConfig(platform = process.platform) {
  const pkg = readDesktopPackageJson();
  const raw = pkg && typeof pkg.runtimeAssets === 'object' ? pkg.runtimeAssets : null;
  if (!raw) {
    return { repo: null, tag: null, version: null };
  }
  const platformConfig =
    (raw && typeof raw[platform] === 'object' && raw[platform]) ||
    (raw && typeof raw.default === 'object' && raw.default) ||
    null;
  if (!platformConfig) {
    return { repo: null, tag: null, version: null };
  }
  return {
    repo: normalizeOptionalString(platformConfig.repo),
    tag: normalizeOptionalString(platformConfig.tag),
    version: normalizeOptionalString(platformConfig.version),
  };
}

function readRuntimeToolConfig(platform = process.platform) {
  const pkg = readDesktopPackageJson();
  const raw = pkg && typeof pkg.runtimeTools === 'object' ? pkg.runtimeTools : null;
  if (!raw) {
    return { repo: null, tag: null, version: null };
  }
  const platformConfig =
    (raw && typeof raw[platform] === 'object' && raw[platform]) ||
    (raw && typeof raw.default === 'object' && raw.default) ||
    null;
  if (!platformConfig) {
    return { repo: null, tag: null, version: null };
  }
  return {
    repo: normalizeOptionalString(platformConfig.repo),
    tag: normalizeOptionalString(platformConfig.tag),
    version: normalizeOptionalString(platformConfig.version),
  };
}

function normalizeVersionTag(value) {
  const normalized = normalizeOptionalString(value);
  if (!normalized) {
    return null;
  }
  return normalized.startsWith('v') ? normalized : `v${normalized}`;
}

function resolveRuntimeAssetReleaseRepo() {
  const platform = process.platform;
  const platformOverride =
    (platform === 'darwin' && process.env.AGLIT_RUNTIME_ASSET_REPO_MAC) ||
    (platform === 'win32' && process.env.AGLIT_RUNTIME_ASSET_REPO_WIN) ||
    (platform === 'linux' && process.env.AGLIT_RUNTIME_ASSET_REPO_LINUX);
  const runtimeOverride = normalizeOptionalString(
    platformOverride || process.env.AGLIT_RUNTIME_ASSET_REPO
  );
  if (runtimeOverride) {
    return runtimeOverride;
  }

  const configured = readRuntimeAssetConfig(platform).repo;
  if (configured) {
    return configured;
  }
  return DEFAULT_RUNTIME_ASSET_REPOS[platform] || RELEASE_REPO;
}

function resolveRuntimeAssetReleaseTag(version) {
  const explicitTag = normalizeOptionalString(
    process.env.AGLIT_MODEL_ASSET_TAG || process.env.AGLIT_RUNTIME_ASSET_TAG
  );
  if (explicitTag) {
    return explicitTag;
  }

  const configuredRuntimeAssets = readRuntimeAssetConfig(process.platform);
  const configuredTag = configuredRuntimeAssets.tag || configuredRuntimeAssets.version;
  if (configuredTag) {
    return configuredTag;
  }

  const versionTag = normalizeVersionTag(
    process.env.AGLIT_MODEL_ASSET_VERSION ||
      process.env.AGLIT_RUNTIME_ASSET_VERSION ||
      process.env.AGLIT_APP_VERSION
  );
  return versionTag || DEFAULT_RUNTIME_ASSET_TAG;
}

function resolveRuntimeAssetReleaseTarget(version) {
  return {
    repo: resolveRuntimeAssetReleaseRepo(),
    tagName: resolveRuntimeAssetReleaseTag(version),
  };
}

function resolveRuntimeToolReleaseRepo() {
  const platform = process.platform;
  const platformOverride =
    (platform === 'darwin' && process.env.AGLIT_RUNTIME_TOOLS_REPO_MAC) ||
    (platform === 'win32' && process.env.AGLIT_RUNTIME_TOOLS_REPO_WIN) ||
    (platform === 'linux' && process.env.AGLIT_RUNTIME_TOOLS_REPO_LINUX);
  const runtimeOverride = normalizeOptionalString(
    platformOverride || process.env.AGLIT_RUNTIME_TOOLS_REPO
  );
  if (runtimeOverride) {
    return runtimeOverride;
  }

  const configured = readRuntimeToolConfig(platform).repo;
  if (configured) {
    return configured;
  }
  return DEFAULT_RUNTIME_TOOL_REPOS[platform] || RELEASE_REPO;
}

function resolveRuntimeToolReleaseTag(version) {
  const explicitTag = normalizeOptionalString(
    process.env.AGLIT_RUNTIME_TOOLS_TAG || process.env.AGLIT_RUNTIME_TOOL_TAG
  );
  if (explicitTag) {
    return explicitTag;
  }

  const configuredRuntimeTools = readRuntimeToolConfig(process.platform);
  const configuredTag = configuredRuntimeTools.tag || configuredRuntimeTools.version;
  if (configuredTag) {
    return configuredTag;
  }

  const versionTag = normalizeVersionTag(
    process.env.AGLIT_RUNTIME_TOOLS_VERSION ||
      process.env.AGLIT_RUNTIME_TOOL_VERSION ||
      process.env.AGLIT_APP_VERSION
  );
  return versionTag || DEFAULT_RUNTIME_TOOL_TAG;
}

function resolveRuntimeToolReleaseTarget(version) {
  return {
    repo: resolveRuntimeToolReleaseRepo(),
    tagName: resolveRuntimeToolReleaseTag(version),
  };
}

function buildDesktopUpdateRepoDescription(repo) {
  const slug = normalizeOptionalString(repo) || 'desktop-app-release';
  const repoName = slug.split('/').pop() || slug;
  return `Public update artifacts for ${repoName.replace(/-/g, ' ')}`;
}

function collectDesktopUpdateRepos(version) {
  const repos = new Set([
    ...Object.values(DEFAULT_RUNTIME_ASSET_REPOS),
  ]);
  const runtimeAssetTarget = resolveRuntimeAssetReleaseTarget(version);
  if (runtimeAssetTarget.repo) {
    repos.add(runtimeAssetTarget.repo);
  }
  return [...repos].map(normalizeOptionalString).filter(Boolean);
}

function ensureGithubRepoPrivate(repo) {
  const slug = normalizeOptionalString(repo);
  if (slug === RELEASE_REPO || slug === 'Aglit-AI/desktop-app-release') throw new Error('Public installer repository cannot be used as a private runtime artifact repository');
  if (!slug) {
    return;
  }

  const editCommand = `gh repo edit ${quote(slug)} --visibility private`;
  if (tryRun(editCommand, { silent: true })) {
    log(`Ensured private desktop update repo: ${slug}`);
    return;
  }

  const viewCommand = `gh repo view ${quote(slug)} --json nameWithOwner`;
  if (tryRun(viewCommand, { silent: true })) {
    run(editCommand, { stdio: 'inherit' });
    log(`Ensured private desktop update repo: ${slug}`);
    return;
  }

  run(
    `gh repo create ${quote(slug)} --private --disable-issues --disable-wiki --description ${quote(
      buildDesktopUpdateRepoDescription(slug)
    )}`,
    { stdio: 'inherit' }
  );
  log(`Created private desktop update repo: ${slug}`);
}

function ensureDesktopUpdateReposPrivate(version) {
  const visibility = execFileSync('gh', ['repo','view',RELEASE_REPO,'--json','visibility','--jq','.visibility'], {encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim();
  if (visibility !== 'PUBLIC') throw new Error('Customer installers require an existing public GitHub release repository');
  const repos = collectDesktopUpdateRepos(version);
  for (const repo of repos) {
    ensureGithubRepoPrivate(repo);
  }
}

function tryRun(command, options = {}) {
  log(`Running (optional): ${command}`);
  try {
    const commandToRun = options.lowerPriority === false ? command : lowerPriorityCommand(command);
    const result = execSync(commandToRun, {
      stdio: options.stdio || 'pipe',
      cwd: options.cwd || process.cwd(),
      encoding: 'utf8',
      env: deployCommandEnv(options.env || process.env),
      maxBuffer: 50 * 1024 * 1024,
      timeout: options.timeoutMs || 0,
    });
    if (result) {
      if (!options.silent) {
        process.stdout.write(result);
      }
      logRawToFile(result);
    }
    return true;
  } catch (err) {
    if (err.stdout) {
      if (!options.silent) {
        process.stdout.write(err.stdout);
      }
      logRawToFile(err.stdout);
    }
    if (err.stderr) {
      if (!options.silent) {
        process.stderr.write(err.stderr);
      }
      logRawToFile(err.stderr);
    }
    log(`⚠️ Optional command failed: ${command}`);
    return false;
  }
}

function parseEnvFile(filePath) {
  const vars = {};
  if (fs.existsSync(filePath)) {
    const content = fs.readFileSync(filePath, 'utf8');
    content.split('\n').forEach(line => {
      const match = line.match(/^([^=:#]+)=(.*)$/);
      if (match) {
        const key = match[1].trim();
        let value = match[2].trim();
        if (
          (value.startsWith('"') && value.endsWith('"')) ||
          (value.startsWith("'") && value.endsWith("'"))
        ) {
          value = value.slice(1, -1);
        }
        vars[key] = value;
      }
    });
  }
  return vars;
}

// Load environment variables from .env.shared, .env.development or .env.production
function loadEnvFile() {
  // Frozen source archives contain code, not operator credentials. The outer
  // launcher passes its configuration directory through to the child instead
  // of duplicating secret files into each retained source/cache generation.
  const argv = process.argv.slice(2);
  const configIndexes = argv.flatMap((arg, index) => arg === '--deploy-config-root' ? [index] : []);
  const configuredRoot = configIndexes.length ? argv[configIndexes[0] + 1] : null;
  if (configIndexes.length > 1 || (configIndexes.length && (!configuredRoot || configuredRoot.startsWith('--')))) {
    throw new Error('--deploy-config-root requires one existing absolute directory');
  }
  const configRoot = configuredRoot || process.env.AGLIT_DEPLOY_CONFIG_ROOT || REPO_ROOT;
  if (!path.isAbsolute(configRoot) || !fs.statSync(configRoot).isDirectory()) {
    throw new Error('AGLIT_DEPLOY_CONFIG_ROOT must name an existing absolute directory');
  }
  const envPreset =
    (process.env.AGLIT_ENV_PRESET || process.env.ENV_PRESET || '').trim().toLowerCase() ||
    (argv.includes('--prod') || argv.includes('--production') ? 'production' : '') ||
    (argv.includes('--dev') || argv.includes('--development') ? 'development' : '') ||
    // Deploys should default to production credentials to avoid accidentally using dev creds.
    (process.env.NODE_ENV === 'development' ? 'development' : 'production');

  const envVars = {};
  const loadedFiles = [];

  // 1. Load .env.shared first (contains APPLE_TEAM_ID, CSC_NAME, etc.)
  const sharedPath = path.join(configRoot, '.env.shared');
  if (fs.existsSync(sharedPath)) {
    Object.assign(envVars, parseEnvFile(sharedPath));
    loadedFiles.push('.env.shared');
  }

  // 2. Load root env file (contains APPLE_ID, APPLE_APP_SPECIFIC_PASSWORD).
  // For production deploys, do NOT fall back to dev env files (that can silently ship wrong creds).
  const rootEnvName = envPreset === 'development' ? '.env.development' : '.env.production';
  const rootEnvPath = path.join(configRoot, rootEnvName);
  if (fs.existsSync(rootEnvPath)) {
    Object.assign(envVars, parseEnvFile(rootEnvPath));
    loadedFiles.push(`root ${rootEnvName}`);
  } else if (envPreset === 'production') {
    const rootDotEnvPath = path.join(configRoot, '.env');
    if (fs.existsSync(rootDotEnvPath)) {
      Object.assign(envVars, parseEnvFile(rootDotEnvPath));
      loadedFiles.push('root .env (fallback)');
      log(
        `⚠️  Missing ${rootEnvName} at repo root (${rootEnvPath}); falling back to root .env for deploy credentials.`
      );
    } else {
      error(
        `Missing required ${rootEnvName} at repo root (${rootEnvPath}) and no root .env fallback found.`
      );
      process.exit(1);
    }
  }

  // 3. Load root-local overrides. Managed desktop rollout needs operator-local
  // transport credentials, and process.env may already have been normalized by
  // the production deploy env above.
  const rootLocalEnvPath = path.join(configRoot, '.env.local');
  if (fs.existsSync(rootLocalEnvPath)) {
    Object.assign(envVars, parseEnvFile(rootLocalEnvPath));
    loadedFiles.push('root .env.local');
  }

  // 4. Load package-local .env.* (overrides)
  const localEnvName = envPreset === 'development' ? '.env.development' : '.env.production';
  const localEnvPath = path.join(__dirname, '..', localEnvName);
  if (fs.existsSync(localEnvPath)) {
    Object.assign(envVars, parseEnvFile(localEnvPath));
    loadedFiles.push(`local ${localEnvName}`);
  }

  if (envPreset === 'production') {
    const requiredAppleVars = ['APPLE_NOTARY_PROFILE'];
    const missingAppleVars = requiredAppleVars.filter(key => !envVars[key]);
    if (missingAppleVars.length > 0 || !envVars.CSC_NAME) {
      const devEnvPath = path.join(configRoot, '.env.development');
      if (fs.existsSync(devEnvPath)) {
        const devEnvVars = parseEnvFile(devEnvPath);
        const fallbackKeys = [
          'APPLE_NOTARY_PROFILE',
          'APPLE_TEAM_ID',
          'CSC_NAME',
        ];
        let usedFallback = false;
        for (const key of fallbackKeys) {
          if (!envVars[key] && devEnvVars[key]) {
            envVars[key] = devEnvVars[key];
            usedFallback = true;
          }
        }
        if (usedFallback) {
          loadedFiles.push('fallback root .env.development (Apple signing vars only)');
        }
      }
    }
  }

  if (loadedFiles.length > 0) {
    log(`Loaded environment from: ${loadedFiles.join(', ')}`);

    if (envVars.CSC_NAME && envVars.CSC_NAME.startsWith('Developer ID Application:')) {
      log('Using Developer ID Application identity from CSC_NAME');
      envVars.CSC_NAME = envVars.CSC_NAME.replace(/^Developer ID Application:\s*/i, '').trim();
      log('Stripped "Developer ID Application:" prefix for CSC_NAME');
    }

    // Apply all loaded variables to process.env
    for (const [key, value] of Object.entries(envVars)) {
      process.env[key] = value;
    }

    // Verify notarization credentials
    const signingVars = ['APPLE_NOTARY_PROFILE', 'CSC_NAME'];
    const setVars = signingVars.filter(v => envVars[v]);
    const missingVars = signingVars.filter(v => !envVars[v]);

    if (setVars.length > 0) {
      log(`Code signing variables set: ${setVars.join(', ')}`);
    }

    if (getMissingMacNotarizationEnvVars().length === 0) {
      log('✅ Notarization Keychain profile configured');
    } else {
      log(`⚠️  Missing notarization credentials: ${missingVars.join(', ')}`);
      logToFile(`[WARN] Notarization may be skipped due to missing credentials`);
    }
  } else {
    log('No .env files found - code signing may be disabled');
  }
  // Keep operator configuration outside frozen source archives, including existing identities.
  process.env.AGLIT_DEPLOY_CONFIG_ROOT = configRoot;
  if (!normalizeOptionalString(process.env.AGLIT_MANAGED_DEVICES_SECRETS_ROOT)) {
    process.env.AGLIT_MANAGED_DEVICES_SECRETS_ROOT = path.join(configRoot, 'packages', 'managed-devices', 'secrets');
  }
}

function error(message) {
  logLine(`❌ [Deploy] ${message}`);
  logToFile(`[ERROR] ${message}`);
}

function success(message) {
  logLine(`✅ [Deploy] ${message}`);
  logToFile(`[SUCCESS] ${message}`);
}

function warn(message) {
  logLine(`⚠️ [Deploy] ${message}`);
  logToFile(`[WARN] ${message}`);
}

function run(command, options = {}) {
  log(`Running: ${command}`);
  try {
    waitForSafeHostPressure(options.label || command);
    const result = execSync(lowerPriorityCommand(command), {
      stdio: options.stdio || 'pipe',
      cwd: options.cwd || process.cwd(),
      encoding: 'utf8',
      env: deployCommandEnv(options.env || process.env),
      maxBuffer: 50 * 1024 * 1024,
      timeout: options.timeoutMs || 0,
    });
    if (result) {
      if (!options.silent) {
        process.stdout.write(result);
      }
      logRawToFile(result);
    }
    return result;
  } catch (err) {
    if (err.stdout) {
      if (!options.silent) {
        process.stdout.write(err.stdout);
      }
      logRawToFile(err.stdout);
    }
    if (err.stderr) {
      if (!options.silent) {
        process.stderr.write(err.stderr);
      }
      logRawToFile(err.stderr);
    }
    error(`Command failed: ${command}`);
    error(err.message);
    process.exit(1);
  }
}

function terminateChildProcess(child) {
  if (!child || !isPositiveInteger(child.pid)) {
    return;
  }

  try {
    if (process.platform === 'win32') {
      execSync(`taskkill /PID ${child.pid} /T /F`, { stdio: 'ignore' });
      return;
    }
  } catch {}

  try {
    child.kill('SIGKILL');
  } catch {}
}

function resolveAsyncCommandTimeoutMs(options = {}) {
  if (typeof options.timeoutMs === 'number' && options.timeoutMs >= 0) {
    return options.timeoutMs;
  }
  return parseOptionalInt(
    process.env.AGLIT_DEPLOY_COMMAND_TIMEOUT_MS,
    DEFAULT_ASYNC_COMMAND_TIMEOUT_MS
  );
}

function runAsync(command, options = {}) {
  log(`Running: ${command}`);
  return new Promise((resolve, reject) => {
    try {
      waitForSafeHostPressure(options.label || command);
    } catch (error) {
      reject(error);
      return;
    }
    const child = spawn(lowerPriorityCommand(command), {
      shell: true,
      cwd: options.cwd || process.cwd(),
      env: deployCommandEnv(options.env || process.env),
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    let stdout = '';
    let stderr = '';
    let timedOut = false;
    const timeoutMs = resolveAsyncCommandTimeoutMs(options);
    const commandLabel = options.label || command;
    const commandStartMs = Date.now();
    let timeoutTimer = null;

    if (timeoutMs > 0) {
      timeoutTimer = setTimeout(() => {
        timedOut = true;
        const elapsedMs = Date.now() - commandStartMs;
        error(
          `Command timed out after ${(elapsedMs / 1000).toFixed(1)}s (limit ${(
            timeoutMs / 1000
          ).toFixed(1)}s): ${commandLabel}`
        );
        terminateChildProcess(child);
      }, timeoutMs);
    }

    child.stdout.on('data', chunk => {
      const text = chunk.toString();
      stdout += text;
      if (!options.silent) {
        process.stdout.write(text);
      }
      logRawToFile(text);
    });

    child.stderr.on('data', chunk => {
      const text = chunk.toString();
      stderr += text;
      if (!options.silent) {
        process.stderr.write(text);
      }
      logRawToFile(text);
    });

    child.on('error', err => {
      if (timeoutTimer) {
        clearTimeout(timeoutTimer);
      }
      error(`Command failed to start: ${command}`);
      error(err.message);
      reject(err);
    });

    child.on('close', code => {
      if (timeoutTimer) {
        clearTimeout(timeoutTimer);
      }
      if (timedOut) {
        reject(new Error(`Command timed out: ${commandLabel}`));
        return;
      }
      if (code === 0) {
        resolve(stdout);
        return;
      }
      error(`Command failed: ${command}`);
      if (stderr) {
        error(stderr.trim());
      }
      reject(new Error(`Command failed with exit code ${code}: ${command}`));
    });
  });
}

function parseUploadConcurrency() {
  const raw = Number.parseInt((process.env.AGLIT_RELEASE_UPLOAD_CONCURRENCY || '2').trim(), 10);
  if (!Number.isFinite(raw) || raw < 1) {
    return 2;
  }
  // Keep this bounded to avoid API throttling.
  return Math.min(raw, 4);
}

function parseReleaseUploadTimeoutMs() {
  const raw = parseOptionalInt(
    process.env.AGLIT_RELEASE_UPLOAD_TIMEOUT_MS,
    DEFAULT_RELEASE_UPLOAD_TIMEOUT_MS
  );
  if (!Number.isFinite(raw) || raw < 0) {
    return DEFAULT_RELEASE_UPLOAD_TIMEOUT_MS;
  }
  // Cap at 4 hours to avoid effectively infinite hangs.
  return Math.min(raw, 4 * 60 * 60 * 1000);
}

function getReleaseAssetNames(tagName, repo) {
  try {
    const raw = execSync(
      `gh release view ${quote(tagName)} --repo ${quote(repo)} --json assets --jq '.assets[].name'`,
      {
        stdio: 'pipe',
        cwd: process.cwd(),
        encoding: 'utf8',
        env: deployCommandEnv(process.env),
        maxBuffer: 50 * 1024 * 1024,
      }
    );
    return new Set(
      String(raw || '')
        .split('\n')
        .map(line => line.trim())
        .filter(Boolean)
    );
  } catch {
    return new Set();
  }
}

function getReleaseMetadata(tagName, repo) {
  try {
    const raw = execSync(
      `gh release view ${quote(tagName)} --repo ${quote(repo)} --json isDraft,url`,
      {
        stdio: 'pipe',
        cwd: process.cwd(),
        encoding: 'utf8',
        env: process.env,
        maxBuffer: 50 * 1024 * 1024,
      }
    );
    const parsed = JSON.parse(String(raw || '{}'));
    return {
      exists: true,
      isDraft: Boolean(parsed?.isDraft),
      url: normalizeOptionalString(parsed?.url) || null,
    };
  } catch {
    return {
      exists: false,
      isDraft: false,
      url: null,
    };
  }
}

function ensureReleaseExists({ tagName, repo, title, notesPath, draft = true }) {
  const metadata = getReleaseMetadata(tagName, repo);
  const commonArgs = `--repo ${quote(repo)} --title ${quote(title)} --notes-file ${quote(notesPath)}`;
  if (metadata.exists) {
    run(`gh release edit ${quote(tagName)} ${commonArgs}`, { stdio: 'inherit' });
    return metadata;
  }

  const draftFlag = draft ? '--draft' : '';
  run(`gh release create ${quote(tagName)} ${commonArgs} ${draftFlag}`, { stdio: 'inherit' });
  return {
    exists: false,
    isDraft: draft,
    url: `https://github.com/${repo}/releases/tag/${tagName}`,
  };
}

async function uploadAssetsInParallel(
  tagName,
  assetPaths,
  { concurrency, label, repo = RELEASE_REPO, clobber = true, skipExisting = false } = {}
) {
  if (!Array.isArray(assetPaths) || assetPaths.length === 0) {
    return;
  }

  let uploadablePaths = assetPaths.filter(assetPath => {
    try {
      if (!fs.existsSync(assetPath)) {
        log(`Skipping missing asset: ${assetPath}`);
        return false;
      }

      const { size } = fs.statSync(assetPath);
      if (size >= GITHUB_RELEASE_ASSET_MAX_BYTES) {
        const sizeMb = (size / (1024 * 1024)).toFixed(1);
        const limitMb = (GITHUB_RELEASE_ASSET_MAX_BYTES / (1024 * 1024)).toFixed(1);
        log(
          `Skipping oversized asset ${path.basename(assetPath)} (${sizeMb} MB >= ${limitMb} MB GitHub limit)`
        );
        return false;
      }
      return true;
    } catch (err) {
      log(`Skipping unreadable asset ${assetPath}: ${err.message}`);
      return false;
    }
  });

  if (skipExisting && uploadablePaths.length > 0) {
    const existingNames = getReleaseAssetNames(tagName, repo);
    uploadablePaths = uploadablePaths.filter(assetPath => {
      const name = path.basename(assetPath);
      if (existingNames.has(name)) {
        log(`Skipping existing ${label || 'asset'} ${name} in ${repo}/${tagName}`);
        return false;
      }
      return true;
    });
  }

  if (uploadablePaths.length === 0) {
    return;
  }

  const workerCount = Math.max(1, Math.min(concurrency || 2, uploadablePaths.length));
  const uploadTimeoutMs = parseReleaseUploadTimeoutMs();
  log(
    `Uploading ${uploadablePaths.length} asset(s) with concurrency=${workerCount}, timeout=${(
      uploadTimeoutMs / 1000
    ).toFixed(0)}s per asset`
  );
  let cursor = 0;
  const workers = Array.from({ length: workerCount }, async () => {
    while (cursor < uploadablePaths.length) {
      const index = cursor;
      cursor += 1;
      const assetPath = uploadablePaths[index];
      const name = path.basename(assetPath);
      if (label) {
        log(`Uploading ${label} ${name}...`);
      } else {
        log(`Uploading ${name}...`);
      }
      const clobberArg = clobber ? ' --clobber' : '';
      await runAsync(
        `gh release upload ${quote(tagName)} ${quote(assetPath)} --repo ${quote(repo)}${clobberArg}`,
        {
          stdio: 'inherit',
          timeoutMs: uploadTimeoutMs,
          label: `gh release upload ${name}`,
        }
      );
    }
  });
  await Promise.all(workers);
}

function removeReleaseDir(releaseDir) {
  if (!fs.existsSync(releaseDir)) {
    return;
  }

  const maxAttempts = process.platform === 'win32' ? 3 : 1;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      fs.rmSync(releaseDir, { recursive: true, force: true });
      return;
    } catch (err) {
      if (attempt === maxAttempts) {
        throw err;
      }
      const delayMs = 500 * attempt;
      const start = Date.now();
      while (Date.now() - start < delayMs) {
        // Busy wait for a short retry delay (no async in deploy script).
      }
    }
  }
  const isWindows = process.platform === 'win32';
  if (!isWindows) {
    return;
  }

  const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
  const fallbackDir = `${releaseDir}-stale-${timestamp}`;
  fs.renameSync(releaseDir, fallbackDir);
}

function getWindowsReleaseProcessRoots(releaseDir) {
  if (process.platform !== 'win32') {
    return [];
  }

  const roots = new Set();
  const addRoot = candidate => {
    if (!candidate) {
      return;
    }
    const normalized = path.resolve(candidate).toLowerCase().replace(/\//g, '\\');
    if (normalized) {
      roots.add(normalized);
    }
  };

  addRoot(releaseDir);
  addRoot(path.join(REPO_ROOT, 'release'));

  try {
    const repoEntries = fs.readdirSync(REPO_ROOT, { withFileTypes: true });
    for (const entry of repoEntries) {
      if (!entry.isDirectory()) {
        continue;
      }
      if (!entry.name.startsWith('release-staging-')) {
        continue;
      }
      addRoot(path.join(REPO_ROOT, entry.name));
    }
  } catch {}

  return Array.from(roots);
}

function stopWindowsReleaseAglitProcesses(releaseDir) {
  if (process.platform !== 'win32') {
    return;
  }

  const releaseRoots = getWindowsReleaseProcessRoots(releaseDir);
  if (releaseRoots.length === 0) {
    return;
  }

  const releaseRootList = releaseRoots.map(root => `'${root.replace(/'/g, "''")}'`).join(', ');

  try {
    const result = spawnSync(
      'powershell.exe',
      [
        '-NoProfile',
        '-ExecutionPolicy',
        'Bypass',
        '-Command',
        [
          `$releaseRoots = @(${releaseRootList})`,
          '$killed = @()',
          '$targets = Get-CimInstance Win32_Process -ErrorAction SilentlyContinue | Where-Object {',
          "  $name = if ($_.Name) { $_.Name } else { '' }",
          "  if ($name -notlike 'Aglit AI*.exe' -and $name -notlike 'Aglit.AI-*.exe') { return $false }",
          "  $exePath = if ($_.ExecutablePath) { $_.ExecutablePath.ToLowerInvariant().Replace('/', '\\') } else { '' }",
          "  $cmdLine = if ($_.CommandLine) { $_.CommandLine.ToLowerInvariant().Replace('/', '\\') } else { '' }",
          '  $matches = $false',
          '  foreach ($root in $releaseRoots) {',
          '    if (-not $root) { continue }',
          '    if (($exePath -and $exePath.Contains($root)) -or ($cmdLine -and $cmdLine.Contains($root))) {',
          '      $matches = $true',
          '      break',
          '    }',
          '  }',
          '  $matches',
          '}',
          'foreach ($target in $targets) {',
          '  try {',
          '    Stop-Process -Id $target.ProcessId -Force -ErrorAction Stop',
          "    $killed += ($target.Name + ':' + $target.ProcessId)",
          '  } catch {}',
          '}',
          '$killed -join ","',
        ].join('; '),
      ],
      {
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
        encoding: 'utf8',
      }
    );

    const killed = String(result.stdout || '')
      .split(',')
      .map(value => value.trim())
      .filter(Boolean);
    if (killed.length > 0) {
      log(`Stopped release-scoped app processes for Windows deploy cleanup: ${killed.join(', ')}`);
    }
  } catch (error) {
    log(`⚠️ Failed to stop release-scoped app processes: ${error?.message || String(error)}`);
  }
}

function runGit(command, { silent = true } = {}) {
  try {
    return execSync(command, {
      stdio: silent ? 'pipe' : 'inherit',
      cwd: REPO_ROOT,
      encoding: 'utf8',
      env: process.env,
    }).trim();
  } catch (err) {
    if (!silent) {
      error(`Git command failed: ${command}`);
    }
    throw err;
  }
}

function getCurrentBranch() {
  const sourceBranch = normalizeOptionalString(process.env.AGLIT_DEPLOY_SOURCE_BRANCH);
  if (sourceBranch) {
    return sourceBranch;
  }
  try {
    return runGit('git symbolic-ref --short HEAD');
  } catch {
    return 'master';
  }
}

function getCurrentCommitSha() {
  const sourceCommit = normalizeOptionalString(process.env.AGLIT_DEPLOY_SOURCE_COMMIT);
  if (sourceCommit) {
    return sourceCommit;
  }
  return runGit('git rev-parse HEAD');
}

function hasTrackedWorkingTreeChanges() {
  try {
    const status = runGit('git status --porcelain');
    if (!status.trim()) {
      return false;
    }
    return status
      .split('\n')
      .map(line => line.trim())
      .filter(Boolean)
      .some(line => !line.startsWith('??'));
  } catch {
    return true;
  }
}

function getTrackedWorkingTreeChanges({ repoRoot = REPO_ROOT } = {}) {
  try {
    const trackedChanges = execSync('git diff --name-only --diff-filter=ACDMRTUXB HEAD', {
      cwd: repoRoot,
      encoding: 'utf8',
    });
    const untrackedChanges = execSync('git ls-files --others --exclude-standard', {
      cwd: repoRoot,
      encoding: 'utf8',
    });
    return [...new Set(`${trackedChanges}\n${untrackedChanges}`.split('\n'))]
      .map(line => line.trim())
      .filter(Boolean)
      .sort();
  } catch {
    return null;
  }
}

function hasTrackedChangesUnder(prefixes) {
  const trackedChanges = getTrackedWorkingTreeChanges();
  if (!trackedChanges) {
    return true;
  }

  const normalizedPrefixes = prefixes
    .map(prefix => normalizeOptionalString(prefix))
    .filter(Boolean)
    .map(prefix => prefix.replace(/\/+$/, '') + '/');

  if (normalizedPrefixes.length === 0) {
    return false;
  }

  return trackedChanges.some(filePath =>
    normalizedPrefixes.some(prefix => filePath.startsWith(prefix))
  );
}

function shouldRunManagedDesktopTarget(target, changedFiles) {
  if (!Array.isArray(changedFiles)) {
    return true;
  }
  if (changedFiles.length === 0) {
    return false;
  }

  const rawPrefixes = MANAGED_DESKTOP_TARGET_RULES[target];
  if (!Array.isArray(rawPrefixes) || rawPrefixes.length === 0) {
    return true;
  }

  const normalizedPrefixes = rawPrefixes
    .map(prefix => normalizeOptionalString(prefix))
    .filter(Boolean);

  return changedFiles.some(filePath =>
    normalizedPrefixes.some(prefix => filePath.startsWith(prefix))
  );
}

function shouldIncludeManagedRendererDelta(changedFiles) {
  return process.env.AGLIT_MANAGED_FAST_INCLUDE_UI === '1' ||
    shouldRunManagedDesktopTarget('build-ui', changedFiles);
}

function getGitDiffFiles(baseRef, headRef = 'HEAD', { repoRoot = REPO_ROOT } = {}) {
  const normalizedBase = normalizeOptionalString(baseRef);
  const normalizedHead = normalizeOptionalString(headRef) || 'HEAD';
  if (!normalizedBase) {
    return null;
  }

  try {
    const output = execSync(
      `git diff --name-only --diff-filter=ACDMRTUXB ${quote(normalizedBase)}..${quote(normalizedHead)}`,
      {
        cwd: repoRoot,
        encoding: 'utf8',
      }
    );
    if (!output.trim()) {
      return [];
    }
    return output
      .split('\n')
      .map(line => line.trim())
      .filter(Boolean);
  } catch {
    warn(
      `Unable to calculate managed rollout changes for ${normalizedBase}..${normalizedHead}; forcing a full build.`
    );
    return null;
  }
}

function getManagedRolloutChangedFilesOverride() {
  const rawOverride = normalizeOptionalString(process.env.AGLIT_MANAGED_ROLLOUT_CHANGED_FILES);
  if (!rawOverride) {
    return null;
  }

  let parsedFiles = null;
  if (rawOverride.startsWith('[')) {
    try {
      const parsed = JSON.parse(rawOverride);
      if (Array.isArray(parsed)) {
        parsedFiles = parsed;
      }
    } catch {
      parsedFiles = null;
    }
  }

  const files = (parsedFiles || rawOverride.split(/[\n,]/))
    .map(filePath => normalizeOptionalString(filePath))
    .filter(Boolean);

  const uniqueFiles = [...new Set(files)];
  log(
    `Using managed rollout changed-file override (${uniqueFiles.length} file${
      uniqueFiles.length === 1 ? '' : 's'
    }).`
  );
  return uniqueFiles;
}

function getManagedRolloutChangedFiles({ previousCommitSha = null, repoRoot = REPO_ROOT } = {}) {
  const overrideFiles = getManagedRolloutChangedFilesOverride();
  if (overrideFiles) {
    return overrideFiles;
  }

  // Dirty files supplement the deployed baseline; they must never hide committed changes.
  // An unknown baseline requires a full build even when unrelated files are dirty.
  const previousSha = normalizeOptionalString(previousCommitSha);
  if (!previousSha) {
    return null;
  }
  const trackedChanges = getTrackedWorkingTreeChanges({ repoRoot });
  const committedChanges = getGitDiffFiles(previousSha, 'HEAD', { repoRoot });
  if (!trackedChanges || !committedChanges) {
    return null;
  }
  return [...new Set([...committedChanges, ...trackedChanges])].sort();
}

function isManagedFastRelevantFile(filePath) {
  const normalized = normalizeOptionalString(filePath);
  if (!normalized) {
    return false;
  }
  return (
    MANAGED_FAST_PATH_BLOCKED_PREFIXES.some(prefix => normalized.startsWith(prefix)) ||
    MANAGED_FAST_PATH_ALLOWED_PREFIXES.some(prefix => normalized.startsWith(prefix))
  );
}

function filterManagedFastRelevantChangedFiles(changedFiles) {
  if (!Array.isArray(changedFiles) || changedFiles.length === 0) {
    return changedFiles;
  }
  const filtered = changedFiles.filter(isManagedFastRelevantFile);
  return filtered;
}

function buildNxRunCommand({ project, target }) {
  return `pnpm exec nx run ${quote(`${project}:${target}`)} --outputStyle=stream`;
}

function runManagedWorkspacePackageBuilds({ projects, env = process.env }) {
  const selected = [...new Set(projects)];
  const filters = selected.map(project => `--filter ${quote(`${project}...`)}`).join(' ');
  // Generic build aliases also start Host/Public API apps and default-workspace
  // compilation. Prepare native contracts and managed workspaces explicitly;
  // root action-tool artifacts have their own packaging step below.
  run('pnpm --filter @aglit-ai/host-setup-shared run build:native', { env, cwd: REPO_ROOT });
  run(`pnpm ${filters} --filter ${quote('!@aglit-ai/host-setup-shared')} --filter ${quote('!@aglit-ai/pipeline-app')} --filter ${quote('!@aglit-ai/root-workspace')} --workspace-concurrency=1 run build`, { env, cwd: REPO_ROOT });
  if (selected.includes('@aglit-ai/pipeline-app')) {
    run('pnpm --filter @aglit-ai/pipeline-app run build:managed-workspaces', { env, cwd: REPO_ROOT });
  }
}

function runManagedWorkspaceBuilds({ files = null, env = process.env }) {
  if (!Array.isArray(files) || files.length === 0) {
    runManagedWorkspacePackageBuilds({ projects: MANAGED_WORKSPACE_BUILD_PROJECTS, env });
    return;
  }

  const selectedProjects = new Set();
  for (const rule of MANAGED_NX_WORKSPACE_BUILD_RULES) {
    const isChanged = files.some(filePath =>
      rule.trackedPrefixes.some(prefix => filePath.startsWith(prefix))
    );
    const outputMissing =
      typeof rule.outputMarker === 'string' &&
      !fs.existsSync(path.join(REPO_ROOT, rule.outputMarker));
    if (!isChanged && !outputMissing) {
      continue;
    }
    if (outputMissing) {
      log(`Building ${rule.project}; required managed output is missing: ${rule.outputMarker}`);
    }
    selectedProjects.add(rule.project);
    for (const dependent of rule.dependents) {
      selectedProjects.add(dependent);
    }
  }

  if (selectedProjects.size === 0) {
    log('Skipping managed workspace package builds; no tracked workspace package changes.');
    return;
  }

  runManagedWorkspacePackageBuilds({ projects: Array.from(selectedProjects), env });
}

function syncWithOrigin(branch) {
  log(`Syncing with origin/${branch}...`);
  const fetchOk = tryRun(`git fetch origin ${branch}`, { silent: true });
  if (!fetchOk) {
    log(`⚠️  Unable to fetch origin/${branch}. Continuing without sync.`);
    return;
  }

  try {
    const counts = runGit(`git rev-list --left-right --count origin/${branch}...HEAD`);
    const [behind, ahead] = counts.split(/\s+/).map(Number);
    if (Number.isFinite(behind) && behind > 0) {
      log(`Local ${branch} is behind origin/${branch} by ${behind} commit(s). Rebasing...`);
      run(`git pull --rebase origin ${branch}`);
    } else if (Number.isFinite(ahead) && ahead > 0) {
      log(`Local ${branch} is ahead of origin/${branch} by ${ahead} commit(s).`);
    } else {
      log(`Local ${branch} is up to date with origin/${branch}.`);
    }
  } catch (err) {
    log(`⚠️  Unable to compare with origin/${branch}. Continuing without sync.`);
  }
}

function collectVenvManifestPaths() {
  const venvRoot = path.join(__dirname, '..', 'resources', 'python-venvs');
  if (!fs.existsSync(venvRoot)) {
    return [];
  }
  const entries = fs.readdirSync(venvRoot, { withFileTypes: true });
  return entries
    .filter(entry => entry.isDirectory())
    .map(entry => path.join(venvRoot, entry.name, 'manifest.json'))
    .filter(manifestPath => fs.existsSync(manifestPath));
}

let cachedRuntimeModelsArchiveMapping = null;
let runtimeModelsArchiveCleanupRegistered = false;

function resolveRuntimeModelsArchiveName() {
  const override = normalizeOptionalString(process.env.AGLIT_RUNTIME_MODELS_ARCHIVE_NAME);
  if (override) {
    return override;
  }
  return DEFAULT_RUNTIME_MODELS_ARCHIVE_NAME;
}

function resolveRuntimeModelsSourceDir() {
  const candidates = [
    path.join(__dirname, '..', 'dist', 'models'),
    path.join(__dirname, '..', 'public', 'models'),
  ];
  for (const candidate of candidates) {
    try {
      if (!fs.existsSync(candidate)) {
        continue;
      }
      const entries = fs.readdirSync(candidate);
      if (entries.length > 0) {
        return candidate;
      }
    } catch {
      // continue
    }
  }
  return null;
}

function getRuntimeModelsArchiveMapping() {
  if (
    cachedRuntimeModelsArchiveMapping?.source &&
    fs.existsSync(cachedRuntimeModelsArchiveMapping.source)
  ) {
    return cachedRuntimeModelsArchiveMapping;
  }

  const sourceDir = resolveRuntimeModelsSourceDir();
  if (!sourceDir) {
    log('⚠️  dist/models not found; skipping runtime models archive staging.');
    return null;
  }

  const archiveName = resolveRuntimeModelsArchiveName();
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-runtime-models-'));
  const archivePath = path.join(tempRoot, archiveName);
  const tarExecutable = resolveTarExecutable();
  const result = spawnSync(tarExecutable, ['-czf', archivePath, '-C', sourceDir, '.'], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    env: process.env,
  });

  if (result.status !== 0 || !fs.existsSync(archivePath)) {
    warn(
      `Failed to stage runtime dist/models archive from ${sourceDir}: ${
        (result.stderr || result.stdout || '').trim() || 'tar failed'
      }`
    );
    try {
      fs.rmSync(tempRoot, { recursive: true, force: true });
    } catch {}
    return null;
  }

  if (!runtimeModelsArchiveCleanupRegistered) {
    runtimeModelsArchiveCleanupRegistered = true;
    process.once('exit', () => {
      try {
        if (cachedRuntimeModelsArchiveMapping?.source) {
          fs.rmSync(path.dirname(cachedRuntimeModelsArchiveMapping.source), {
            recursive: true,
            force: true,
          });
        }
      } catch {}
    });
  }

  cachedRuntimeModelsArchiveMapping = {
    source: archivePath,
    name: archiveName,
  };
  return cachedRuntimeModelsArchiveMapping;
}

function collectRuntimeAssetMappings() {
  const mappings = [];
  const venvRoot = path.join(__dirname, '..', 'resources', 'python-venvs', process.platform);
  const manifestPath = path.join(venvRoot, 'manifest.json');
  if (fs.existsSync(manifestPath)) {
    try {
      const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
      const bundles = Array.isArray(manifest.bundles) ? manifest.bundles : [];
      const missingArchives = bundles.filter(bundle => {
        const archiveName = typeof bundle?.archive === 'string' ? bundle.archive : '';
        return archiveName && !fs.existsSync(path.join(venvRoot, archiveName));
      });
      if (missingArchives.length > 0) {
        log(
          `Runtime venv archives missing from ${venvRoot}; regenerating ${missingArchives
            .map(bundle => bundle.archive)
            .join(', ')}`
        );
        run(`node scripts/bundle-python-venvs.js --platform ${quote(process.platform)}`, {
          cwd: DESKTOP_APP_DIR,
          stdio: 'inherit',
        });
      }
      for (const bundle of bundles) {
        const archiveName = typeof bundle?.archive === 'string' ? bundle.archive : '';
        const assetName = typeof bundle?.asset === 'string' ? bundle.asset : archiveName;
        if (
          ['stt.tar.gz', 'tts.tar.gz', 'home-assistant.tar.gz', 'vision.tar.gz'].includes(
            assetName
          ) ||
          ['home-assistant.tar.gz', 'vision.tar.gz'].includes(archiveName)
        ) {
          continue;
        }
        const sourcePath = path.join(venvRoot, bundle.archive);
        if (!fs.existsSync(sourcePath)) {
          continue;
        }
        mappings.push({
          source: sourcePath,
          name: assetName,
        });
      }
    } catch (error) {
      log(`⚠️  Failed to read venv manifest for runtime assets: ${error.message}`);
    }
  }

  const optionalRuntimeFiles = [];

  const mappedNames = new Set(mappings.map(item => item.name));
  for (const entry of optionalRuntimeFiles) {
    if (mappedNames.has(entry.name)) {
      continue;
    }
    const source = entry.candidates.find(candidate => {
      try {
        return fs.existsSync(candidate) && fs.statSync(candidate).size >= entry.minBytes;
      } catch {
        return false;
      }
    });
    if (!source) {
      continue;
    }
    mappings.push({ source, name: entry.name });
    mappedNames.add(entry.name);
  }

  const runtimeModelsArchive = getRuntimeModelsArchiveMapping();
  if (runtimeModelsArchive && !mappedNames.has(runtimeModelsArchive.name)) {
    mappings.push(runtimeModelsArchive);
    mappedNames.add(runtimeModelsArchive.name);
  }

  return mappings;
}

function stageRuntimeAssets(releaseDir, mappings) {
  if (mappings.length === 0) {
    return [];
  }
  const runtimeDir = path.join(releaseDir, 'runtime-assets');
  fs.mkdirSync(runtimeDir, { recursive: true });
  const staged = [];
  for (const mapping of mappings) {
    const targetPath = path.join(runtimeDir, mapping.name);
    try {
      if (fs.existsSync(targetPath)) {
        fs.unlinkSync(targetPath);
      }
      fs.linkSync(mapping.source, targetPath);
    } catch (error) {
      fs.copyFileSync(mapping.source, targetPath);
    }
    staged.push(targetPath);
  }
  return staged;
}

function computeFileSha256(filePath) {
  const hash = crypto.createHash('sha256');
  const fd = fs.openSync(filePath, 'r');
  try {
    const buffer = Buffer.alloc(1024 * 1024);
    while (true) {
      const bytesRead = fs.readSync(fd, buffer, 0, buffer.length, null);
      if (bytesRead <= 0) {
        break;
      }
      hash.update(bytesRead === buffer.length ? buffer : buffer.slice(0, bytesRead));
    }
  } finally {
    fs.closeSync(fd);
  }
  return hash.digest('hex');
}

function buildRuntimeAssetManifest(assetPaths) {
  const assets = assetPaths
    .map(assetPath => {
      const stat = fs.statSync(assetPath);
      return {
        name: path.basename(assetPath),
        size: stat.size,
        sha256: computeFileSha256(assetPath),
      };
    })
    .sort((a, b) => a.name.localeCompare(b.name));

  return {
    version: 1,
    generatedAt: new Date().toISOString(),
    assets,
  };
}

function writeRuntimeAssetManifest(releaseDir, manifest) {
  const runtimeDir = path.join(releaseDir, 'runtime-assets');
  fs.mkdirSync(runtimeDir, { recursive: true });
  const manifestPath = path.join(runtimeDir, RUNTIME_ASSET_MANIFEST_NAME);
  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n', 'utf8');
  return manifestPath;
}

function readRuntimeAssetManifestFromRelease(tagName, repo) {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-runtime-assets-'));
  const manifestPath = path.join(tempDir, RUNTIME_ASSET_MANIFEST_NAME);
  try {
    execSync(
      `gh release download ${quote(tagName)} --repo ${quote(repo)} --pattern ${quote(
        RUNTIME_ASSET_MANIFEST_NAME
      )} --dir ${quote(tempDir)} --clobber`,
      {
        stdio: 'pipe',
        cwd: process.cwd(),
        encoding: 'utf8',
        env: process.env,
        maxBuffer: 50 * 1024 * 1024,
      }
    );
    if (!fs.existsSync(manifestPath)) {
      return null;
    }
    return JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  } catch {
    return null;
  } finally {
    try {
      fs.rmSync(tempDir, { recursive: true, force: true });
    } catch {}
  }
}

function diffRuntimeAssetManifests(localManifest, remoteManifest) {
  const localAssets = Array.isArray(localManifest?.assets) ? localManifest.assets : [];
  const remoteAssets = Array.isArray(remoteManifest?.assets) ? remoteManifest.assets : [];
  const remoteByName = new Map();
  for (const entry of remoteAssets) {
    if (!entry || typeof entry.name !== 'string' || typeof entry.sha256 !== 'string') {
      continue;
    }
    remoteByName.set(entry.name, entry.sha256);
  }

  const changedNames = new Set();
  for (const entry of localAssets) {
    if (!entry || typeof entry.name !== 'string' || typeof entry.sha256 !== 'string') {
      continue;
    }
    if (remoteByName.get(entry.name) !== entry.sha256) {
      changedNames.add(entry.name);
    }
  }

  for (const remoteEntry of remoteAssets) {
    if (!remoteEntry || typeof remoteEntry.name !== 'string') {
      continue;
    }
    const stillPresent = localAssets.some(
      localEntry =>
        localEntry && typeof localEntry.name === 'string' && localEntry.name === remoteEntry.name
    );
    if (!stillPresent) {
      changedNames.add(remoteEntry.name);
    }
  }

  return {
    hasChanges: changedNames.size > 0,
    changedNames,
  };
}

function resolveTarExecutable() {
  if (process.platform !== 'win32') {
    return 'tar';
  }
  const systemRoot = process.env.SystemRoot || process.env.WINDIR || 'C:\\Windows';
  const candidates = [
    process.env.AGLIT_TAR_PATH,
    path.join(systemRoot, 'System32', 'tar.exe'),
    path.join(systemRoot, 'System32', 'bsdtar.exe'),
    'tar.exe',
    'tar',
  ].filter(Boolean);

  for (const candidate of candidates) {
    if (!candidate.includes('\\') && !candidate.includes('/')) {
      return candidate;
    }
    try {
      if (fs.existsSync(candidate)) {
        return candidate;
      }
    } catch {
      // Continue to next candidate.
    }
  }
  return 'tar';
}

function getRuntimeToolsArchiveName({
  targetPlatform = process.platform,
  targetArch = process.arch,
} = {}) {
  return `runtime-tools-${targetPlatform}-${targetArch}.tar.gz`;
}

function getPackageVersionFromRootNodeModules(packageName) {
  try {
    const packageJsonPath = path.join(
      REPO_ROOT,
      'node_modules',
      ...packageName.split('/'),
      'package.json'
    );
    if (!fs.existsSync(packageJsonPath)) {
      return null;
    }
    const parsed = JSON.parse(fs.readFileSync(packageJsonPath, 'utf8'));
    return typeof parsed.version === 'string' ? parsed.version : null;
  } catch {
    return null;
  }
}

function hashPathMetadata(rootPath) {
  const hash = crypto.createHash('sha256');

  const walk = (absolutePath, relativePath = '') => {
    const stat = fs.statSync(absolutePath);
    if (stat.isDirectory()) {
      hash.update(`d:${relativePath}\n`);
      const entries = fs.readdirSync(absolutePath).sort();
      for (const entry of entries) {
        const childAbs = path.join(absolutePath, entry);
        const childRel = relativePath ? path.join(relativePath, entry) : entry;
        walk(childAbs, childRel);
      }
      return;
    }
    hash.update(`f:${relativePath}:${stat.size}:${Math.round(stat.mtimeMs)}\n`);
  };

  walk(rootPath);
  return hash.digest('hex');
}

function resolveRuntimePythonStandaloneRoot() {
  return path.join(DESKTOP_APP_DIR, 'resources', 'python-standalone');
}

function resolveRuntimeVenvManifestPath() {
  return path.join(DESKTOP_APP_DIR, 'resources', 'python-venvs', process.platform, 'manifest.json');
}

function collectRuntimeToolDependencyState({
  targetPlatform = process.platform,
  targetArch = process.arch,
} = {}) {
  const rootNodeModules = path.join(REPO_ROOT, 'node_modules');
  const runtimeToolEntryPackages = Array.from(
    new Set([...DEFAULT_PROVIDER_ENTRY_PACKAGES, ...RUNTIME_TOOL_EXTRA_ENTRY_PACKAGES])
  );
  const providerClosure = collectProviderRuntimeDependencyClosure({
    nodeModulesRoot: rootNodeModules,
    entryPackages: runtimeToolEntryPackages,
  });

  const toleratedMissingProviderDeps = new Set(['is-stream']);
  const nonToleratedMissingDeps = providerClosure.missing.filter(
    depName => !toleratedMissingProviderDeps.has(depName)
  );
  if (nonToleratedMissingDeps.length > 0) {
    throw new Error(
      `Runtime tool dependency closure incomplete in root node_modules:\n${nonToleratedMissingDeps.join('\n')}`
    );
  }

  const packageVersions = providerClosure.packages
    .map(name => ({
      name,
      version: getPackageVersionFromRootNodeModules(name),
    }))
    .sort((a, b) => a.name.localeCompare(b.name));

  const pythonStandaloneRoot = resolveRuntimePythonStandaloneRoot();
  if (!fs.existsSync(pythonStandaloneRoot)) {
    throw new Error(`Runtime python-standalone not found: ${pythonStandaloneRoot}`);
  }
  const pythonStandaloneDigest = hashPathMetadata(pythonStandaloneRoot);

  const venvManifestPath = resolveRuntimeVenvManifestPath();
  if (!fs.existsSync(venvManifestPath)) {
    throw new Error(`Runtime python venv manifest missing: ${venvManifestPath}`);
  }
  const venvManifestRaw = fs.readFileSync(venvManifestPath, 'utf8');
  const venvManifestDigest = crypto.createHash('sha256').update(venvManifestRaw).digest('hex');

  const fingerprintPayload = JSON.stringify(
    {
      platform: targetPlatform,
      arch: targetArch,
      packageVersions,
      pythonStandaloneDigest,
      venvManifestDigest,
    },
    null,
    2
  );
  const fingerprint = crypto.createHash('sha256').update(fingerprintPayload).digest('hex');

  return {
    packages: providerClosure.packages,
    packageVersions,
    python: {
      standaloneRoot: pythonStandaloneRoot,
      standaloneDigest: pythonStandaloneDigest,
      venvManifestPath,
      venvManifestDigest,
    },
    fingerprint,
  };
}

function copyRuntimeToolPackageIntoStaging({ packageName, stagingNodeModulesRoot }) {
  const sourcePath = path.join(REPO_ROOT, 'node_modules', ...packageName.split('/'));
  const destinationPath = path.join(stagingNodeModulesRoot, ...packageName.split('/'));

  if (!fs.existsSync(sourcePath)) {
    throw new Error(`Missing runtime tool package in root node_modules: ${packageName}`);
  }

  fs.mkdirSync(path.dirname(destinationPath), { recursive: true });
  try {
    fs.cpSync(sourcePath, destinationPath, {
      recursive: true,
      dereference: true,
      force: true,
      errorOnExist: false,
    });
    return;
  } catch (error) {
    if (error?.code !== 'ENOENT') {
      throw error;
    }
  }

  fs.cpSync(sourcePath, destinationPath, {
    recursive: true,
    dereference: false,
    force: true,
    errorOnExist: false,
  });
}

function ensureStagedCloudflaredBinary({
  stagingNodeModulesRoot,
  targetPlatform = process.platform,
}) {
  if (targetPlatform === 'win32' && process.platform === 'win32' && process.arch === 'x64') {
    return require('./utils/windows-cloudflared-package.cjs').assertWindowsCloudflared(stagingNodeModulesRoot);
  }
  const cloudflaredRoot = path.join(stagingNodeModulesRoot, 'cloudflared');
  if (!fs.existsSync(cloudflaredRoot)) {
    throw new Error(`cloudflared package missing in runtime tool staging: ${cloudflaredRoot}`);
  }

  const requestedVersion = (process.env.CLOUDFLARED_VERSION || '').trim() || '2026.10.4';
  const binaryName = targetPlatform === 'win32' ? 'cloudflared.exe' : 'cloudflared';
  const binaryPath = path.join(cloudflaredRoot, 'bin', binaryName);
  if (fs.existsSync(binaryPath)) {
    const versionResult = spawnSync(binaryPath, ['--version'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    if (versionResult.status === 0 && versionResult.stdout.includes(`cloudflared version ${requestedVersion} `)) {
      return;
    }
    fs.rmSync(binaryPath, { force: true });
    log(`Replacing unusable cloudflared binary in runtime tool staging: ${binaryPath}`);
  }

  const installerCliPath = path.join(cloudflaredRoot, 'lib', 'cloudflared.js');
  if (!fs.existsSync(installerCliPath)) {
    throw new Error(`cloudflared installer missing at ${installerCliPath}`);
  }

  const installResult = spawnSync('node', [installerCliPath, 'bin', 'install', requestedVersion], {
    cwd: cloudflaredRoot,
    env: {
      ...process.env,
      CLOUDFLARED_BIN: binaryPath,
    },
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  if (installResult.status !== 0 || !fs.existsSync(binaryPath)) {
    throw new Error(
      `Failed to install cloudflared binary for runtime tools archive.\n` +
        `stdout:\n${(installResult.stdout || '').trim()}\n` +
        `stderr:\n${(installResult.stderr || '').trim()}`
    );
  }
  if (targetPlatform !== 'win32') {
    try {
      fs.chmodSync(binaryPath, 0o755);
    } catch {}
  }
}

function removeManagedBuildOutput(label, targetPath) {
  if (!fs.existsSync(targetPath)) {
    return;
  }
  fs.rmSync(targetPath, { recursive: true, force: true });
  log(`Removed stale ${label}: ${targetPath}`);
}

function copyRuntimePythonStandaloneIntoStaging({ standaloneRoot, stagingRoot }) {
  const destination = path.join(stagingRoot, 'python-standalone');
  fs.mkdirSync(path.dirname(destination), { recursive: true });
  fs.cpSync(standaloneRoot, destination, {
    recursive: true,
    dereference: true,
    force: true,
    errorOnExist: false,
  });
}

function copyRuntimeVenvManifestIntoStaging({ venvManifestPath, stagingRoot }) {
  const destination = path.join(stagingRoot, 'python-venvs', process.platform, 'manifest.json');
  fs.mkdirSync(path.dirname(destination), { recursive: true });
  fs.copyFileSync(venvManifestPath, destination);
}

function buildRuntimeToolManifest({ archivePath, fingerprint, packageVersions, runtimePython }) {
  const archiveName = path.basename(archivePath);
  const size = fs.statSync(archivePath).size;
  const sha256 = computeFileSha256(archivePath);
  return {
    version: 1,
    generatedAt: new Date().toISOString(),
    platform: process.platform,
    arch: process.arch,
    fingerprint,
    packageCount: packageVersions.length,
    packages: packageVersions,
    runtimePython:
      runtimePython && typeof runtimePython === 'object'
        ? {
            standaloneDigest: runtimePython.standaloneDigest,
            venvManifestDigest: runtimePython.venvManifestDigest,
          }
        : undefined,
    archive: {
      name: archiveName,
      size,
      sha256,
    },
    assets: [
      {
        name: archiveName,
        size,
        sha256,
      },
    ],
  };
}

function writeRuntimeToolManifest(releaseDir, manifest) {
  const runtimeDir = path.join(releaseDir, 'runtime-tools');
  fs.mkdirSync(runtimeDir, { recursive: true });
  const manifestPath = path.join(runtimeDir, RUNTIME_TOOL_MANIFEST_NAME);
  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n', 'utf8');
  return manifestPath;
}

function readRuntimeToolManifestFromRelease(tagName, repo) {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-runtime-tools-'));
  const manifestPath = path.join(tempDir, RUNTIME_TOOL_MANIFEST_NAME);
  try {
    execSync(
      `gh release download ${quote(tagName)} --repo ${quote(repo)} --pattern ${quote(
        RUNTIME_TOOL_MANIFEST_NAME
      )} --dir ${quote(tempDir)} --clobber`,
      {
        stdio: 'pipe',
        cwd: process.cwd(),
        encoding: 'utf8',
        env: process.env,
        maxBuffer: 50 * 1024 * 1024,
      }
    );
    if (!fs.existsSync(manifestPath)) {
      return null;
    }
    return JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  } catch {
    return null;
  } finally {
    try {
      fs.rmSync(tempDir, { recursive: true, force: true });
    } catch {}
  }
}

function stageRuntimeToolsBundle(
  releaseDir,
  { forceRebuild = false, targetPlatform = process.platform, targetArch = process.arch } = {}
) {
  const runtimeDir = path.join(releaseDir, 'runtime-tools');
  const archivePath = path.join(
    runtimeDir,
    getRuntimeToolsArchiveName({ targetPlatform, targetArch })
  );
  const manifestPath = path.join(runtimeDir, RUNTIME_TOOL_MANIFEST_NAME);
  const dependencyState = collectRuntimeToolDependencyState({ targetPlatform, targetArch });

  if (!forceRebuild && fs.existsSync(manifestPath) && fs.existsSync(archivePath)) {
    try {
      const existingManifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
      if (
        existingManifest &&
        typeof existingManifest === 'object' &&
        existingManifest.fingerprint === dependencyState.fingerprint
      ) {
        return {
          archivePath,
          manifestPath,
          manifest: existingManifest,
          fingerprint: dependencyState.fingerprint,
          packageCount: dependencyState.packages.length,
        };
      }
    } catch {
      // rebuild below
    }
  }

  fs.mkdirSync(runtimeDir, { recursive: true });
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-runtime-tools-stage-'));
  const stagingRoot = path.join(tempDir, 'runtime-tools');
  const stagingNodeModulesRoot = path.join(stagingRoot, 'node_modules');
  fs.mkdirSync(stagingNodeModulesRoot, { recursive: true });

  try {
    for (const packageName of dependencyState.packages) {
      copyRuntimeToolPackageIntoStaging({ packageName, stagingNodeModulesRoot });
    }
    ensureStagedCloudflaredBinary({ stagingNodeModulesRoot, targetPlatform });
    copyRuntimePythonStandaloneIntoStaging({
      standaloneRoot: dependencyState.python.standaloneRoot,
      stagingRoot,
    });
    copyRuntimeVenvManifestIntoStaging({
      venvManifestPath: dependencyState.python.venvManifestPath,
      stagingRoot,
    });

    const tarExecutable = resolveTarExecutable();
    const tarResult = spawnSync(tarExecutable, ['-czf', archivePath, '-C', stagingRoot, '.'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      env: process.env,
    });
    if (tarResult.status !== 0 || !fs.existsSync(archivePath)) {
      throw new Error(
        `Failed to build runtime tools archive.\n` +
          `stdout:\n${(tarResult.stdout || '').trim()}\n` +
          `stderr:\n${(tarResult.stderr || '').trim()}`
      );
    }

    const manifest = buildRuntimeToolManifest({
      archivePath,
      fingerprint: dependencyState.fingerprint,
      packageVersions: dependencyState.packageVersions,
      runtimePython: dependencyState.python,
    });
    fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n', 'utf8');

    return {
      archivePath,
      manifestPath,
      manifest,
      fingerprint: dependencyState.fingerprint,
      packageCount: dependencyState.packages.length,
    };
  } finally {
    try {
      fs.rmSync(tempDir, { recursive: true, force: true });
    } catch {}
  }
}

function assertRequiredRuntimeAssets(mappings) {
  return;
}

function ensureTag(tagName) {
  let tagExists = false;
  try {
    runGit(`git rev-parse ${tagName}`);
    tagExists = true;
  } catch {
    tagExists = false;
  }

  if (tagExists) {
    const tagCommit = runGit(`git rev-list -n 1 ${tagName}`);
    const headCommit = runGit('git rev-parse HEAD');
    if (tagCommit === headCommit) {
      log(`Tag ${tagName} already exists and points to HEAD. Skipping tag creation.`);
      return;
    }
    error(`Tag ${tagName} already exists and points to ${tagCommit}.`);
    error('Delete the tag or bump the version before deploying.');
    process.exit(1);
  }

  run(`git tag ${tagName}`);
}

function getCurrentVersion() {
  const packageJson = JSON.parse(fs.readFileSync(PACKAGE_JSON_PATH, 'utf8'));
  const version = process.env.AGLIT_PACKAGE_RELEASE_VERSION;
  if (!version) return packageJson.version;
  const source = getCurrentCommitSha();
  if (process.env.AGLIT_GITHUB_RELEASE !== '1' || process.env.AGLIT_GITHUB_RELEASE_PACKAGE !== 'desktop-app' ||
      version !== require('../../../scripts/deploy/package-release-version.cjs').packageVersion(REPO_ROOT, 'desktop-app', source, process.env.AGLIT_PACKAGE_CD_SOURCE_COMMIT === source)) throw new Error('Invalid helper-resolved desktop release version');
  return version;
}

function bumpVersion(type = 'patch') {
  log(`Bumping ${type} version...`);

  const packageJson = JSON.parse(fs.readFileSync(PACKAGE_JSON_PATH, 'utf8'));
  const currentVersion = packageJson.version;

  // Parse current version
  const [major, minor, patch] = currentVersion.split('.').map(Number);

  let newVersion;
  switch (type) {
    case 'major':
      newVersion = `${major + 1}.0.0`;
      break;
    case 'minor':
      newVersion = `${major}.${minor + 1}.0`;
      break;
    case 'patch':
    default:
      newVersion = `${major}.${minor}.${patch + 1}`;
      break;
  }

  // Update package.json
  packageJson.version = newVersion;
  fs.writeFileSync(PACKAGE_JSON_PATH, JSON.stringify(packageJson, null, 2) + '\n');

  log(`Version bumped: ${currentVersion} → ${newVersion}`);
  return newVersion;
}

async function runCheckAsync(name, command, options = {}) {
  return new Promise((resolve, reject) => {
    const startTime = Date.now();
    const isWindows = process.platform === 'win32';
    const child = require('child_process').spawn(
      isWindows ? 'cmd.exe' : 'sh',
      isWindows ? ['/d', '/s', '/c', command] : ['-c', lowerPriorityCommand(command)],
      {
        cwd: options.cwd || process.cwd(),
        env: process.env,
        stdio: ['ignore', 'pipe', 'pipe'],
      }
    );

    let stdout = '';
    let stderr = '';
    child.stdout.on('data', data => {
      stdout = (stdout + data.toString()).slice(-32_000);
    });
    child.stderr.on('data', data => {
      stderr += data.toString();
    });

    child.on('close', code => {
      const elapsed = ((Date.now() - startTime) / 1000).toFixed(1);
      if (code === 0) {
        resolve({ name, elapsed });
      } else {
        reject(new Error(`${name} failed (${elapsed}s):\n${stdout}\n${stderr}`));
      }
    });
  });
}

async function runChecks({ managedRollout = false, changedFiles = null } = {}) {
  log(`Running pre-build checks${managedRollout ? ' (managed rollout mode)' : ''}...`);

  // 0. Check for uncommitted changes that could cause staged/working mismatch
  log('Checking for clean working directory...');
  try {
    const status = runGit('git status --porcelain');
    if (status.trim().length > 0) {
      const lines = status.trim().split('\n');
      const modifiedFiles = lines.filter(l => !l.startsWith('??')); // Ignore untracked
      if (modifiedFiles.length > 0) {
        log('⚠️  Warning: You have uncommitted changes:');
        modifiedFiles.slice(0, 5).forEach(l => logLine(`    ${l}`));
        if (modifiedFiles.length > 5) {
          logLine(`    ... and ${modifiedFiles.length - 5} more`);
        }
        log('Commit only the files you own. Do not stash concurrent working-tree work.');
      }
    }
  } catch {
    // Ignore git errors - non-fatal check
  }

  // 0b. Ensure workspace packages that expose generated/dist types are built before running tsc.
  // A clean clone can otherwise fail TypeScript checks (missing dist/ and generated/ files).
  try {
    log('Building workspace dependencies required for type checks...');
    // Avoid running @aglit-ai/types prebuild branding generation during deploy checks (it can
    // rewrite tracked icon assets). We only need the generated TypeScript interfaces.
    run('pnpm --filter @aglit-ai/types run generate:interfaces', { cwd: REPO_ROOT });
    // Build dist/ outputs for packages that publish type entrypoints from dist. A committed-source
    // managed rollout starts without generated or ignored build artifacts, so its full-bundle
    // prechecks need the same prerequisites as a normal deploy. Runtime-only managed fast paths
    // skip runChecks entirely and remain lean.
    // Use `pnpm exec` to avoid triggering the types prebuild hook (branding assets).
    run('pnpm --filter @aglit-ai/types exec tsc', { cwd: REPO_ROOT });
    run('pnpm --filter @aglit-ai/sdk run build', { cwd: REPO_ROOT });
    run('pnpm --filter @aglit-ai/crypto run build', { cwd: REPO_ROOT });
    run('pnpm --filter @aglit-ai/public-api-client run build', { cwd: REPO_ROOT });
    run('pnpm --filter @aglit-ai/desktop-app run sync:interfaces', { cwd: REPO_ROOT });
    success('Workspace dependency builds completed');
  } catch (err) {
    error(`Workspace dependency build failed: ${err.message}`);
    process.exit(1);
  }

  // Fail fast on the first lint/type error to avoid wasting deploy time.
  log('Running lint and type checks (fail-fast)...');
  const desktopAppDir = path.join(__dirname, '..');
  const checks = managedRollout
    ? [
        {
          name: 'TypeScript (frontend)',
          command: buildNxRunCommand({
            project: NX_DESKTOP_PROJECT,
            target: 'typecheck-ui',
          }),
        },
        {
          name: 'TypeScript (electron/API)',
          command: buildNxRunCommand({
            project: NX_DESKTOP_PROJECT,
            target: 'typecheck-electron',
          }),
        },
      ]
    : [
        {
          name: 'TypeScript (frontend)',
          command: buildNxRunCommand({
            project: NX_DESKTOP_PROJECT,
            target: 'typecheck-ui',
          }),
        },
        {
          name: 'TypeScript (electron/API)',
          command: buildNxRunCommand({
            project: NX_DESKTOP_PROJECT,
            target: 'typecheck-electron',
          }),
        },
        {
          name: 'ESLint (frontend)',
          command: 'pnpm exec eslint src --ext .ts,.tsx,.js,.jsx --quiet',
        },
        {
          name: 'ESLint (API)',
          command:
            'pnpm exec eslint api/src --ext .ts --quiet --no-config-lookup --config api/eslint.config.mjs',
        },
      ];

  for (const check of checks) {
    if (
      managedRollout &&
      !shouldRunManagedDesktopTarget(
        check.name === 'TypeScript (frontend)' ? 'typecheck-ui' : 'typecheck-electron',
        changedFiles
      )
    ) {
      log(`Skipping ${check.name}; no relevant tracked changes for managed rollout.`);
      continue;
    }
    try {
      const { name, elapsed } = await runCheckAsync(check.name, check.command, {
        cwd: desktopAppDir,
      });
      success(`${name} passed (${elapsed}s)`);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      error(
        `Fail-fast precheck stop: ${check.name} failed; skipping remaining checks and packaging.`
      );
      error(message);
      process.exit(1);
    }
  }

  success('All pre-build checks passed');
}

function buildApp() {
  log('Building application...');

  // Clean dist folder first to prevent stale asset issues
  log('Cleaning dist folder...');
  run('pnpm run clean:dist');

  // Build desktop app
  run('pnpm run build:app');

  // Validate DI container to catch circular dependency issues
  log('Validating DI container...');
  run('pnpm run validate:di');

  // Validate dist assets match index.html references
  log('Validating dist assets...');
  run('pnpm run validate:dist');

  success('Application built and validated successfully');
}

function buildManagedMacBundleArtifacts({
  env,
  changedFiles = null,
  reuseManagedFastPathArtifacts = false,
}) {
  log('Building managed macOS app artifacts without rerunning full prebuild...');

  let cleanedDist = false;
  if (reuseManagedFastPathArtifacts) {
    log('Reusing managed fast-path dist/cache artifacts for macOS packaging.');
  } else {
    run('pnpm run clean:dist', { env, cwd: DESKTOP_APP_DIR });
    cleanedDist = true;
    run(`node -e "require('fs').rmSync('node_modules/.cache',{recursive:true,force:true})"`, {
      env,
      cwd: DESKTOP_APP_DIR,
    });
  }
  run('node scripts/ensure-sharp-deps.js', { env, cwd: DESKTOP_APP_DIR });
  run('pnpm run install:electron', { env, cwd: DESKTOP_APP_DIR });
  if (reuseManagedFastPathArtifacts) {
    log('Skipping managed workspace package rebuilds; fast-path artifacts are already prepared.');
  } else {
    runManagedWorkspaceBuilds({ files: changedFiles, env });
  }
  const skipManagedHelperCodesign = process.env.AGLIT_SKIP_MANAGED_HELPER_CODESIGN === '1';
  const managedMacSigning = skipManagedHelperCodesign
    ? { keychainPath: '' }
    : ensureManagedMacSigningPrivateKeyReady();

  const helperBuildEnv = {
    ...env,
    CSC_NAME: process.env.CSC_NAME,
    APPLE_ID: process.env.APPLE_ID,
    APPLE_APP_SPECIFIC_PASSWORD: process.env.APPLE_APP_SPECIFIC_PASSWORD,
    APPLE_TEAM_ID: process.env.APPLE_TEAM_ID,
    CSC_IDENTITY_AUTO_DISCOVERY: process.env.CSC_IDENTITY_AUTO_DISCOVERY,
    CSC_KEYCHAIN: managedMacSigning.keychainPath || process.env.CSC_KEYCHAIN,
  };
  if (!skipManagedHelperCodesign) {
    delete helperBuildEnv.SKIP_CODE_SIGNING;
  } else {
    helperBuildEnv.SKIP_CODE_SIGNING = '1';
  }
  delete helperBuildEnv.CSC_FOR_PULL_REQUEST;
  if (reuseManagedFastPathArtifacts) {
    log('Skipping helper rebuilds; fast-path helper artifacts are already prepared.');
  } else {
    run('pnpm run build:screen-capture-helper', { env: helperBuildEnv, cwd: DESKTOP_APP_DIR });
    run('pnpm run build:camera-capture-helper', { env, cwd: DESKTOP_APP_DIR });
    run('pnpm run build:windows-input-helper', { env, cwd: DESKTOP_APP_DIR });
    if (process.env.AGLIT_ENABLE_HOME_ASSISTANT_HELPER_BUILD === '1') {
      run('pnpm run build:home-assistant-helper', { env, cwd: DESKTOP_APP_DIR });
    } else {
      log('Skipping home-assistant-helper build (disabled by default)');
    }
    run('pnpm run build:sdk-xpc-client', { env, cwd: DESKTOP_APP_DIR });
    run('pnpm run build:sdk-xpc-broker', { env, cwd: DESKTOP_APP_DIR });
  }
  run('pnpm run patch:gradient-string', { env, cwd: DESKTOP_APP_DIR });
  if (reuseManagedFastPathArtifacts) {
    log('Skipping sync-interfaces; fast-path artifacts are already prepared.');
  } else if (shouldRunManagedDesktopTarget('sync-interfaces', changedFiles)) {
    run('pnpm run sync:interfaces', { env, cwd: DESKTOP_APP_DIR });
  } else {
    log('Skipping sync-interfaces; no relevant tracked changes for managed rollout.');
  }
  const distIndexHtml = path.join(DESKTOP_APP_DIR, 'dist', 'index.html');
  if (
    (!reuseManagedFastPathArtifacts && shouldRunManagedDesktopTarget('build-ui', changedFiles)) ||
    !fs.existsSync(distIndexHtml)
  ) {
    if (!fs.existsSync(distIndexHtml)) {
      log('Running build-ui because dist/index.html is missing after clean:dist.');
    }
    // build:ui runs export:defaults, which imports compiled workspace package entrypoints.
    // A committed-source tree excludes gitignored dist, so skip-if-unchanged workspace
    // pruning cannot leave enterprise-workspace without dist/src/index.js.
    const missingWorkspaceProjects = [
      {
        project: '@aglit-ai/pipeline-app',
        marker: path.join(REPO_ROOT, 'packages/pipeline-app/workspaces/aglit/dist/src/index.js'),
      },
      {
        project: '@aglit-ai/pipeline-app',
        marker: path.join(REPO_ROOT, 'packages/pipeline-app/workspaces/enterprise/dist/src/index.js'),
      },
    ]
      .filter(entry => !fs.existsSync(entry.marker))
      .map(entry => entry.project);
    if (missingWorkspaceProjects.length > 0) {
      log(
        `Materializing workspace packages required by build-ui because compiled output is missing: ${missingWorkspaceProjects.join(', ')}`
      );
      runManagedWorkspacePackageBuilds({ projects: missingWorkspaceProjects, env });
    }
    runManagedUiBuild({
      env,
      cwd: DESKTOP_APP_DIR,
      timeoutMs: DEFAULT_MANAGED_UI_BUILD_TIMEOUT_MS,
    });
  } else {
    log('Skipping build-ui; no relevant tracked changes for managed rollout.');
  }

  // Extra guard for the fragile managed fast-path "build because missing after clean" flow.
  // The electron-builder beforePack validation (and asset checks) are strict about the source dist/index.html.
  // If it's still missing, force one more build:ui so we don't abort packaging (which has been blocking
  // delivery of the TCC cleanup code to the guest, leaving dozens of old Aglit grants in the DB).
  if (!fs.existsSync(distIndexHtml)) {
    log(
      'dist/index.html still missing after the conditional build:ui; forcing another build:ui to unblock packaging...'
    );
    runManagedUiBuild({
      env,
      cwd: DESKTOP_APP_DIR,
      timeoutMs: DEFAULT_MANAGED_UI_BUILD_TIMEOUT_MS,
    });
  }
  if (!fs.existsSync(distIndexHtml)) {
    throw new Error(
      'dist/index.html is still missing after forced build:ui in managed fast-path packaging. Run pnpm run clean:dist && pnpm run build:ui locally and retry the deploy.'
    );
  }
  if (reuseManagedFastPathArtifacts) {
    log('Skipping build-api; fast-path API artifacts are already prepared.');
  } else if (shouldRunManagedDesktopTarget('build-api', changedFiles)) {
    // Packaged runtimes discard declarations; match the managed runtime-only build.
    run('pnpm run build:api:raw', {
      env: { ...env, AGLIT_SKIP_API_DECLARATIONS: '1' },
      cwd: DESKTOP_APP_DIR,
    });
  } else {
    log('Skipping build-api; no relevant tracked changes for managed rollout.');
  }
  let electronMainReady = false;
  try {
    validateMainFile(
      path.join(DESKTOP_APP_DIR, 'dist-electron', 'desktop-app', 'electron', 'main.js')
    );
    electronMainReady = true;
  } catch (error) {
    log(`Building Electron main because the existing output is invalid: ${error.message}`);
  }
  if (!electronMainReady || shouldRunManagedDesktopTarget('build-electron', changedFiles)) {
    run('pnpm run build:electron:raw', {
      env: { ...env, AGLIT_SKIP_ELECTRON_TYPE_CHECK: '1' },
      cwd: DESKTOP_APP_DIR,
    });
  } else {
    log('Skipping build-electron; no relevant tracked changes for managed rollout.');
  }
  run('pnpm run smart-rebuild', { env, cwd: DESKTOP_APP_DIR });
  const runtimeReady = [
    path.join(DESKTOP_APP_DIR, 'dist-electron', 'runtime', process.platform === 'win32' ? 'node.exe' : 'node'),
    path.join(DESKTOP_APP_DIR, 'dist-electron', 'desktop-app', 'scripts', 'install-ffmpeg.js'),
  ].every(file => {
    try { const stat = fs.statSync(file); return stat.isFile() && stat.size > 0; } catch { return false; }
  });
  if (cleanedDist || !runtimeReady || shouldRunManagedDesktopTarget('prepare-runtime', changedFiles)) {
    if (!runtimeReady) log('Preparing missing packaged Node/runtime resources before signing.');
    if (cleanedDist && !shouldRunManagedDesktopTarget('prepare-runtime', changedFiles)) {
      log('Running prepare-runtime because clean:dist removed packaged runtime assets.');
    }
    run('pnpm run prepare:runtime', { env, cwd: DESKTOP_APP_DIR });
  } else {
    // The changed-file delta does not prove the provenance of retained MCP output.
    // Rebundle its transitive source inputs before stamping or signing this generation.
    run('node scripts/build-mcp-stdio-server.js', { env, cwd: DESKTOP_APP_DIR });
  }
  run('node scripts/write-build-info.js', { env, cwd: DESKTOP_APP_DIR });
}

const FORBIDDEN_BUNDLED_CREDENTIAL_EXTENSIONS = [
  '.pem',
  '.key',
  '.p12',
  '.pfx',
  '.mobileprovision',
  '.cer',
  '.crt',
  '.csr',
];

// Specific credential file names we never want shipped inside app bundles or release zips.
// (Extensions alone don't catch JSON credentials like Google service account keys.)
const FORBIDDEN_BUNDLED_CREDENTIAL_FILENAMES = [
  'google-play-key.json',
  'credentials.json',
  'oauth-tokens.json',
  'auth.json',
  'sdk-ipc.json',
  'app-rsa-key.pem',
];

function listZipEntries(zipPath) {
  if (!fs.existsSync(zipPath)) {
    throw new Error('Release ZIP is missing');
  }

  try {
    // unzip -Z1 prints one entry per line and avoids fragile column parsing.
    const listing = execSync(`unzip -Z1 ${quote(zipPath)}`, {
      encoding: 'utf8',
      maxBuffer: 50 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    return listing
      .split(/\r?\n/)
      .map(line => line.trim())
      .filter(Boolean);
  } catch (err) {
    throw new Error(`Unable to inspect release ZIP: ${err.message}`);
  }
}

function looksLikeEnvFileName(fileName) {
  if (!fileName) {
    return false;
  }

  const base = (fileName.split('/').pop() || fileName).toLowerCase();
  return base === '.env' || base.startsWith('.env.');
}

function looksLikeForbiddenCredentialFileName(fileName) {
  if (!fileName) {
    return false;
  }
  const base = (fileName.split('/').pop() || fileName).toLowerCase();
  return FORBIDDEN_BUNDLED_CREDENTIAL_FILENAMES.includes(base);
}

function scanZipForLeakedEnvCredentials(zipPath) {
  const entries = listZipEntries(zipPath);
  if (entries.length === 0) {
    throw new Error('Release ZIP has no entries');
  }

  const findings = [];
  for (const entry of entries) {
    if (entry.endsWith('/')) {
      continue;
    }
    // Flag forbidden credential filenames (even if they're not .env*)
    if (looksLikeForbiddenCredentialFileName(entry)) {
      findings.push({ entry, forbiddenFileName: entry.split('/').pop() || entry });
      continue;
    }
    if (looksLikeEnvFileName(entry)) findings.push({ entry, forbiddenFileName: '.env' });
  }

  return { leaked: findings.length > 0, findings };
}

function assertNoBundledEnvFiles({ releaseDir, version }) {
  if (process.platform !== 'darwin') {
    return;
  }

  const arch = process.arch === 'arm64' ? 'arm64' : 'x64';
  const appResourcesDir = path.join(
    releaseDir,
    `mac-${arch}`,
    'Aglit AI.app',
    'Contents',
    'Resources'
  );
  // If resources cannot be inspected, packaging must not be reported as safe.
  const resourceEntries = fs.readdirSync(appResourcesDir, { withFileTypes: true });
  const diskEnvFiles = resourceEntries
    .filter(entry => entry.isFile() && looksLikeEnvFileName(entry.name))
    .map(entry => entry.name);
  if (diskEnvFiles.length > 0) {
    error(`Security check failed: bundled app contains forbidden env files: ${diskEnvFiles.join(', ')}`);
    error(`Bundle path: ${appResourcesDir}`);
    process.exit(1);
  }

  // Block obviously credential-like files from being shipped in app resources.
  {
    const forbiddenExtHits = resourceEntries
      .filter(entry => entry.isFile())
      .map(entry => entry.name)
      .filter(name => FORBIDDEN_BUNDLED_CREDENTIAL_EXTENSIONS.includes(path.extname(name).toLowerCase()));

    const forbiddenNameHits = resourceEntries
      .filter(entry => entry.isFile())
      .map(entry => entry.name)
      .filter(name => looksLikeForbiddenCredentialFileName(name));

    if (forbiddenExtHits.length > 0) {
      error(
        `Security check failed: bundled app contains forbidden credential files: ${forbiddenExtHits.join(
          ', '
        )}`
      );
      error(`Bundle path: ${appResourcesDir}`);
      process.exit(1);
    }

    if (forbiddenNameHits.length > 0) {
      error(
        `Security check failed: bundled app contains forbidden credential filenames: ${forbiddenNameHits.join(
          ', '
        )}`
      );
      error(`Bundle path: ${appResourcesDir}`);
      process.exit(1);
    }
  }

  if (!version || !fs.existsSync(releaseDir)) {
    return;
  }

  const zipArtifacts = fs
    .readdirSync(releaseDir)
    .filter(
      file =>
        file.includes(`-${version}-`) &&
        file.includes(`mac-${arch}`) &&
        file.toLowerCase().endsWith('.zip')
    );

  const zipLeaks = [];
  for (const file of zipArtifacts) {
    const artifactPath = path.join(releaseDir, file);
    const scan = scanZipForLeakedEnvCredentials(artifactPath);
    if (scan.leaked) {
      zipLeaks.push({ file, findings: scan.findings });
    }
  }

  if (zipLeaks.length > 0) {
    error(
      'Security check failed: one or more mac zip artifacts contain forbidden env/credential files.'
    );
    for (const leak of zipLeaks) {
      error(`  ${leak.file}`);
      for (const finding of leak.findings) {
        if (finding.forbiddenFileName) {
          error(
            `    - ${finding.entry}: forbidden credential filename (${finding.forbiddenFileName})`
          );
        } else {
          error(`    - ${finding.entry}: forbidden`);
        }
      }
    }
    process.exit(1);
  }

  success('Verified mac artifacts do not contain bundled env credentials');
}

async function streamFileIncludes(filePath, needle) {
  return new Promise(resolve => {
    if (!filePath || !needle) {
      resolve(false);
      return;
    }

    const needleBuf = Buffer.from(String(needle));
    const stream = fs.createReadStream(filePath, { highWaterMark: 1024 * 1024 });
    let carry = Buffer.alloc(0);

    const done = found => {
      try {
        stream.destroy();
      } catch {}
      resolve(found);
    };

    stream.on('data', chunk => {
      const buf = carry.length > 0 ? Buffer.concat([carry, chunk]) : chunk;
      if (buf.includes(needleBuf)) {
        done(true);
        return;
      }

      // Keep only a small tail to cover boundary matches.
      const keep = Math.max(needleBuf.length - 1, 0);
      carry = keep > 0 ? buf.subarray(buf.length - Math.min(keep, buf.length)) : Buffer.alloc(0);
    });

    stream.on('error', () => done(false));
    stream.on('end', () => done(false));
  });
}

async function assertNoPersonalIdentifiers({ releaseDir }) {
  if (process.platform !== 'darwin') {
    return;
  }

  const arch = process.arch === 'arm64' ? 'arm64' : 'x64';
  const resourcesDir = path.join(
    releaseDir,
    `mac-${arch}`,
    'Aglit AI.app',
    'Contents',
    'Resources'
  );
  const appAsarPath = path.join(resourcesDir, 'app.asar');

  // These should never appear in production artifacts.
  const needles = [
    '/Users/allen/',
    'Library/Application Support/Aglit AI (Dev)/agents/',
    'Library/Application Support/Aglit AI/agents/',
  ];

  if (!fs.existsSync(appAsarPath)) {
    log(`⚠️ Unable to run personal identifier scan: missing ${appAsarPath}`);
    return;
  }

  for (const needle of needles) {
    // Streaming scan avoids holding ~800MB in memory.
    // Note: this is a blunt safety net; it only checks app.asar, not unpacked resources.
    // (We already block bundled .env secrets separately.)
    // eslint-disable-next-line no-await-in-loop
    const found = await streamFileIncludes(appAsarPath, needle);
    if (found) {
      error(`Security check failed: packaged app.asar contains forbidden identifier: ${needle}`);
      process.exit(1);
    }
  }

  success('Verified app.asar does not contain forbidden personal identifiers');
}

function getManagedMacAppPath(releaseDir) {
  const arch = process.arch === 'arm64' ? 'arm64' : 'x64';
  return path.join(releaseDir, `mac-${arch}`, 'Aglit AI.app');
}

function readManagedMacBundleMetadata(releaseDir = getReleaseDir()) {
  const metadataPath = getManagedMacBundleMetadataPath(releaseDir);
  if (!fs.existsSync(metadataPath)) {
    return null;
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(metadataPath, 'utf8'));
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

// Bind cache/provenance records to both executable MCP files, not directory mtimes.
function getManagedMcpArtifactHashes(
  standaloneDir = path.join(DESKTOP_APP_DIR, 'dist-electron', 'desktop-app', 'standalone')
) {
  try {
    return ['mcp-stdio-server.js', 'mcp-stdio-server.bundle.js'].map(file => ({
      file,
      sha256: sha256Path(path.join(standaloneDir, file)),
    }));
  } catch {
    return null;
  }
}

function managedMcpArtifactsMatch(expected, standaloneDir) {
  const actual = getManagedMcpArtifactHashes(standaloneDir);
  return (
    Array.isArray(expected) &&
    actual !== null &&
    JSON.stringify(expected) === JSON.stringify(actual)
  );
}

function getManagedMacMcpDir(appPath) {
  return path.join(
    appPath,
    'Contents',
    'Resources',
    'app.asar.unpacked',
    'dist-electron',
    'desktop-app',
    'standalone'
  );
}

function writeManagedMacBundleMetadata({
  releaseDir,
  appPath,
  commitSha,
  version,
  checksCompletedAt,
}) {
  const metadataPath = getManagedMacBundleMetadataPath(releaseDir);
  const mcpArtifacts = getManagedMcpArtifactHashes();
  if (!managedMcpArtifactsMatch(mcpArtifacts, getManagedMacMcpDir(appPath))) {
    throw new Error('Packaged MCP artifacts do not match the freshly built source output.');
  }
  fs.writeFileSync(
    metadataPath,
    JSON.stringify(
      {
        appPath,
        commitSha,
        version,
        checksCompletedAt,
        mcpArtifacts,
        packagedAt: new Date().toISOString(),
      },
      null,
      2
    ) + '\n',
    'utf8'
  );
}

function tryReuseManagedMacBundle({ forceRebuild = false, allowDirtyWorkingTree = false } = {}) {
  if (forceRebuild) {
    return null;
  }

  let releaseDir = getReleaseDir();
  let appPath = getManagedMacAppPath(releaseDir);
  if (!fs.existsSync(appPath)) {
    const packageReleaseDir = path.join(DESKTOP_APP_DIR, 'release');
    const packageReleaseAppPath = getManagedMacAppPath(packageReleaseDir);
    if (fs.existsSync(packageReleaseAppPath)) {
      releaseDir = packageReleaseDir;
      appPath = packageReleaseAppPath;
      log('Reusing managed mac bundle from desktop package release directory.');
    }
  }
  if (!fs.existsSync(appPath)) {
    return null;
  }

  const metadata = readManagedMacBundleMetadata(releaseDir);
  if (
    !allowDirtyWorkingTree &&
    !managedMcpArtifactsMatch(metadata?.mcpArtifacts, getManagedMacMcpDir(appPath))
  ) {
    return null;
  }

  const currentCommitSha = getCurrentCommitSha();
  const metadataCommitSha = normalizeOptionalString(metadata?.commitSha);
  const metadataAppPath = normalizeOptionalString(metadata?.appPath);
  if ((!metadataCommitSha || metadataCommitSha !== currentCommitSha) && !allowDirtyWorkingTree) {
    return null;
  }
  if (metadataAppPath && path.resolve(metadataAppPath) !== path.resolve(appPath)) {
    return null;
  }
  if (!metadataCommitSha || metadataCommitSha !== currentCommitSha) {
    log(
      'Reusing existing managed mac bundle for fast patch despite stale/missing metadata; current build outputs will be patched into it.'
    );
  }

  if (!allowDirtyWorkingTree && hasTrackedWorkingTreeChanges()) {
    log('⚠️ Managed mac bundle reuse disabled because the working tree has tracked changes.');
    return null;
  }

  return {
    releaseDir,
    appPath,
    metadata: metadata ?? {},
  };
}

function isManagedMacBundleBootstrapCapable(appPath) {
  try {
    const resourcesDir = path.join(appPath, 'Contents', 'Resources');
    const appAsarPath = path.join(resourcesDir, 'app.asar');
    if (fs.existsSync(appAsarPath)) {
      const packageJson = JSON.parse(getAsar().extractFile(appAsarPath, 'package.json'));
      return normalizeOptionalString(packageJson?.main) === 'electron-bootstrap.js';
    }
    const appDirPackageJsonPath = path.join(resourcesDir, 'app', 'package.json');
    if (fs.existsSync(appDirPackageJsonPath)) {
      const packageJson = JSON.parse(fs.readFileSync(appDirPackageJsonPath, 'utf8'));
      return normalizeOptionalString(packageJson?.main) === 'electron-bootstrap.js';
    }
    return false;
  } catch (error) {
    log(`⚠️ Unable to inspect managed mac bootstrap entrypoint: ${error.message}`);
    return false;
  }
}

async function validateManagedMacBundle({ releaseDir }) {
  assertNoBundledEnvFiles({ releaseDir });
  await assertNoPersonalIdentifiers({ releaseDir });
  assertManagedMacBundleNativeIoStarts(getManagedMacAppPath(releaseDir));
  assertManagedMacBundleStorageWorkerStarts(getManagedMacAppPath(releaseDir));
  assertManagedMacBundleSdkLoads(getManagedMacAppPath(releaseDir));
  assertManagedMacBundleCodexStarts(getManagedMacAppPath(releaseDir));
}

function assertManagedMacBundleCodexStarts(appPath) {
  const resources = path.join(appPath, 'Contents', 'Resources');
  const root = path.join(resources, fs.existsSync(path.join(resources, 'app.asar'))
    ? 'app.asar.unpacked' : 'app');
  const probe = path.join(root, 'dist-electron', 'desktop-app', 'electron', 'codex-native-preflight.js');
  if (!fs.existsSync(probe)) throw new Error('Managed macOS bundle lacks the Codex native preflight');
  const result = spawnSync(path.join(appPath, 'Contents', 'MacOS', 'Aglit AI'), [probe, appPath], {
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
    encoding: 'utf8', timeout: 15_000, stdio: ['ignore', 'pipe', 'pipe'],
  });
  if (result.error || result.status !== 0) {
    throw new Error(`Managed macOS packaged Codex preflight failed: ${String(
      result.error?.message || result.stderr || result.stdout || result.signal || result.status
    ).trim()}`);
  }
  success('Managed macOS packaged Codex native launch check passed');
}

function assertManagedMacBundleSdkLoads(appPath) {
  const runtime = resolveManagedMacNodeRuntime(appPath);
  if (!runtime) throw new Error('Managed macOS bundle has no standalone Node runtime');
  const sdkPath = path.resolve(
    path.dirname(runtime.nodePath), '../../node_modules/@aglit-ai/sdk/dist/index.js'
  );
  const result = spawnSync(runtime.nodePath, [
    '-e',
    "const sdk = require(process.argv[1]); if (typeof sdk.executeTool !== 'function') throw new Error('Chat SDK executeTool is unavailable');",
    sdkPath,
  ], {
    encoding: 'utf8',
    timeout: 10000,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, NODE_PATH: '' },
  });
  if (result.status !== 0) {
    throw new Error(`Managed macOS packaged Chat SDK failed: ${String(result.stderr || result.error || result.status).trim()}`);
  }
  success('Managed macOS packaged Chat SDK load check passed');
}

function resolveManagedMacNodeRuntime(appPath) {
  const resourcesPath = path.join(appPath, 'Contents', 'Resources');
  const candidates = [
    {
      nodePath: path.join(resourcesPath, 'app.asar.unpacked', 'dist-electron', 'runtime', 'node'),
      modulesPath: path.join(resourcesPath, 'app.asar.unpacked', 'node_modules'),
    },
    {
      nodePath: path.join(resourcesPath, 'app', 'dist-electron', 'runtime', 'node'),
      modulesPath: path.join(resourcesPath, 'app', 'node_modules'),
    },
  ];
  return candidates.find(
    candidate => fs.existsSync(candidate.nodePath) && fs.existsSync(candidate.modulesPath)
  );
}

function assertManagedMacBundleNativeIoStarts(appPath) {
  const runtime = resolveManagedMacNodeRuntime(appPath);
  if (!runtime) throw new Error('Managed macOS bundle has no native I/O admission runtime');
  const source = fs.readFileSync(path.join(__dirname, 'codex-io-readiness.js'), 'utf8') +
    '\ncheckNativeIo(process.argv[1]).then(() => console.log("AGLIT_NATIVE_IO_READY")).catch(error => { console.error(error.message); process.exitCode = 1; });';
  const result = spawnSync(runtime.nodePath, ['-e', source, runtime.modulesPath], {
    encoding: 'utf8', timeout: 20000, stdio: ['ignore', 'pipe', 'pipe'],
  });
  if (result.status !== 0 || !String(result.stdout).includes('AGLIT_NATIVE_IO_READY')) {
    throw new Error(`Packaged native Codex I/O admission failed: ${String(result.stderr || result.error?.message || result.status).trim()}`);
  }
  success('Managed macOS packaged native Codex PTY check passed');
}

function assertManagedMacBundleStorageWorkerStarts(appPath) {
  const runtime = resolveManagedMacNodeRuntime(appPath);
  if (!runtime) throw new Error('Managed macOS bundle has no standalone Node runtime');
  const workerPath = path.join(
    path.dirname(runtime.nodePath),
    '..',
    'desktop-app',
    'api',
    'src',
    'services',
    'core',
    'sqlite-storage-worker.cjs'
  );
  const validationSource = [
    "const { Worker } = require('node:worker_threads');",
    "const worker = new Worker(process.argv[1], { workerData: { databasePath: ':memory:' } });",
    "const timer = setTimeout(() => { console.error('Packaged storage worker timed out'); process.exitCode = 1; void worker.terminate(); }, 5000);",
    "worker.on('error', error => { clearTimeout(timer); console.error(error.message); process.exitCode = 1; });",
    "worker.on('message', message => {",
    "  if (message.ready) worker.postMessage({ id: 1, operation: 'health' });",
    '  else if (message.id === 1) { clearTimeout(timer); process.exitCode = message.result === true ? 0 : 1; void worker.terminate(); }',
    '});',
  ].join('\n');
  const result = spawnSync(runtime.nodePath, ['-e', validationSource, workerPath], {
    encoding: 'utf8',
    timeout: 7000,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  if (result.status !== 0) {
    throw new Error(
      `Managed macOS packaged storage worker failed: ${String(result.stderr || result.error || result.status).trim()}`
    );
  }
  success('Managed macOS packaged storage worker health check passed');
}

function isManagedFastPathEligible(changedFiles) {
  if (!Array.isArray(changedFiles) || changedFiles.length === 0) {
    return false;
  }

  return changedFiles.every(filePath => {
    const normalized = normalizeOptionalString(filePath);
    if (!normalized) {
      return false;
    }
    if (MANAGED_FAST_PATH_BLOCKED_PREFIXES.some(prefix => normalized.startsWith(prefix))) {
      return false;
    }
    return MANAGED_FAST_PATH_ALLOWED_PREFIXES.some(prefix => normalized.startsWith(prefix));
  });
}

function buildManagedFastPathArtifacts({
  env,
  changedFiles = null,
  forceRebuild = false,
  preferUnpackedRuntimeOnly = false,
  skipInterfaceSync = false,
  preserveInstalledUi = false,
}) {
  const currentSignature = computeManagedFastBuildSignature({ changedFiles, skipInterfaceSync });
  const previousSignature = readManagedFastBuildSignature();
  const signatureMatches = Boolean(currentSignature) && previousSignature === currentSignature;
  if (
    signatureMatches &&
    canReuseManagedFastPathArtifacts({
      changedFiles,
      forceRebuild,
      skipInterfaceSync,
    })
  ) {
    log('Reusing fresh managed fast-path build artifacts; skipping rebuild.');
    return;
  }

  log('Building managed fast-path artifacts...');
  // A prior content stamp proves the baseline outputs were produced by this managed builder. The
  // changed-file set is intentionally a conservative superset (deployed baseline..HEAD plus dirty
  // tracked files), so it is safe to retain target-level pruning when the source signature changes.
  // Falling back to a complete rebuild on every signature change defeated the build graph and made
  // an API-only fast deploy rebuild the UI, Electron main, and workspace packages. Only an absent
  // baseline stamp or an explicit force rebuild requires rebuilding every target.
  const hasStampedBuildBaseline = Boolean(previousSignature);
  const useUnpackedRuntimeOnly =
    preferUnpackedRuntimeOnly && isManagedUnpackedRuntimeOnlyEligible(changedFiles);
  // A changed-file override describes the requested source delta, not the provenance of the
  // bundle that a managed guest currently has installed. Without a local managed-build stamp we
  // cannot prove that unchanged native/UI artifacts match the requested source commit, so pruning
  // build targets here can silently copy stale binaries into a full replacement generation.
  // Runtime-only deltas are different: they contain only the rebuilt API/runtime output and the
  // guest deliberately preserves UI, native helpers, and workspace assets from its active signed
  // generation. Keep those deltas scoped even in a fresh committed-source tree.
  // `--force-rebuild-managed` means "do not reuse a previously packaged payload". It must not
  // turn a proven runtime-only delta into a full UI/native/workspace rebuild. The guest preserves
  // those unchanged artifacts from its active signed generation, so only a cold full-bundle build
  // needs to discard the changed-file graph.
  const targetChangedFiles =
    !hasStampedBuildBaseline && !useUnpackedRuntimeOnly ? null : changedFiles;

  // Warm committed-source trees can reuse types/dist while ignored generated source
  // imports are absent. Electron bundles the source entry, so materialize those imports
  // from canonical schemas even when the workspace package build graph is unchanged.
  const generatedTypeSources = [
    'desktop-api-types.ts',
    'public-api-types.ts',
    'runtime-api-types.ts',
    'tool-builder-input.ts',
    'tool-ids.ts',
    'tool-schemas.ts',
    'docs-examples.ts',
  ];
  if (
    generatedTypeSources.some(
      filename => !fs.existsSync(path.join(REPO_ROOT, 'packages/types/src/generated', filename))
    )
  ) {
    run('pnpm --filter @aglit-ai/types run generate:interfaces', { env, cwd: REPO_ROOT });
  }

  if (
    !shouldRunManagedWorkspacePackageBuilds(targetChangedFiles, {
      // The API/runtime bundle imports generated workspace package outputs too. A cold committed-
      // source runtime delta cannot skip them merely because the installed guest preserves its UI
      // and native assets; doing so makes prepare:runtime fail on missing @aglit-ai/types output.
      requireOutputs: true,
    })
  ) {
    log(
      'Skipping managed workspace package builds for managed fast path; no workspace package changes.'
    );
  } else {
    run('pnpm --filter @aglit-ai/types run generate:public-api-types', {
      env,
      cwd: REPO_ROOT,
    });
    runManagedWorkspaceBuilds({ files: targetChangedFiles, env });
  }

  if (skipInterfaceSync) {
    log('Skipping sync-interfaces for managed fast path (--skip-checks runtime-only mode).');
  } else if (shouldRunManagedDesktopTarget('sync-interfaces', targetChangedFiles)) {
    run('pnpm run sync:interfaces', { env, cwd: DESKTOP_APP_DIR });
  } else {
    log('Skipping sync-interfaces for managed fast path; no relevant tracked changes.');
  }
  let cleanedDist = false;
  // A macOS runtime delta can layer fresh Vite assets into a staged clone of the installed signed
  // generation. Keep API-only deploys small by preserving the installed UI, but build renderer
  // assets when the changed-file graph says the UI is part of this rollout.
  const includeManagedRendererDelta =
    useUnpackedRuntimeOnly && shouldIncludeManagedRendererDelta(targetChangedFiles);
  const skipManagedUiBuild =
    !includeManagedRendererDelta &&
    ((useUnpackedRuntimeOnly && preserveInstalledUi) ||
      process.env.AGLIT_MANAGED_FAST_SKIP_UI_BUILD === '1');
  if (skipManagedUiBuild) {
    const existingUiIndex = path.join(DESKTOP_APP_DIR, 'dist', 'index.html');
    if (!fs.existsSync(existingUiIndex) && !useUnpackedRuntimeOnly) {
      throw new Error(
        'AGLIT_MANAGED_FAST_SKIP_UI_BUILD=1 requires an existing desktop dist/index.html.'
      );
    }
    log(
      useUnpackedRuntimeOnly && !fs.existsSync(existingUiIndex)
        ? 'Skipping build-ui for API/runtime-only managed delta; the guest preserves its active UI.'
        : 'Skipping build-ui for managed fast path by explicit API-only deploy override.'
    );
  } else if (includeManagedRendererDelta || shouldRunManagedDesktopTarget('build-ui', targetChangedFiles)) {
    run('pnpm run clean:dist', { env, cwd: DESKTOP_APP_DIR });
    cleanedDist = true;
    // build:ui synchronizes the canonical workspace defaults before Vite starts.
    // A committed-source deploy intentionally excludes gitignored dist trees, and
    // clean:dist removes any stale local copies, so both workspace packages must
    // be materialized even when the requested delta only touched UI or tool schema.
    runManagedWorkspacePackageBuilds({
      projects: ['@aglit-ai/pipeline-app'],
      env,
    });
    runManagedUiBuild({
      env,
      cwd: DESKTOP_APP_DIR,
      timeoutMs: DEFAULT_MANAGED_UI_BUILD_TIMEOUT_MS,
    });
  } else {
    log('Skipping build-ui for managed fast path; no relevant tracked changes.');
  }
  if (shouldRunManagedDesktopTarget('build-api', targetChangedFiles)) {
    removeManagedBuildOutput(
      'managed API build output',
      path.join(DESKTOP_APP_DIR, 'dist-electron', 'desktop-app', 'api')
    );
    removeManagedBuildOutput('desktop API dist output', path.join(DESKTOP_APP_DIR, 'api', 'dist'));
    run(
      'pnpm run build:api:raw',
      {
        env: { ...env, AGLIT_SKIP_API_DECLARATIONS: '1', AGLIT_BUILD_API_DIRECT_TO_DIST_ELECTRON: '1' },
        cwd: DESKTOP_APP_DIR,
      }
    );
  } else {
    log('Skipping build-api for managed fast path; no relevant tracked changes.');
  }
  const runtimeOnlyElectronInputsChanged =
    Array.isArray(targetChangedFiles) &&
    targetChangedFiles.some(filePath =>
      [
        'packages/desktop-app/api/',
        'packages/desktop-app/electron/',
        'packages/desktop-app/electron-bootstrap.js',
        'packages/desktop-app/shared/',
        'packages/desktop-app/tsconfig.electron.json',
        'packages/desktop-app/scripts/build-electron-main.js',
        'packages/desktop-app/scripts/utils/desktop-managed-data.cjs',
        'packages/pipeline-app/workspaces/enterprise/',
        'packages/public-api-client/',
        'packages/crypto/',
        'packages/types/',
      ].some(prefix => filePath.startsWith(prefix))
    );
  // Electron main esbuild-bundles `api/src/**`. A runtime-only API delta that skips
  // this step leaves packaged click/window code on the previous electron/main.js.
  const shouldBuildElectron =
    shouldRunManagedDesktopTarget('build-electron', targetChangedFiles) ||
    (useUnpackedRuntimeOnly &&
      (runtimeOnlyElectronInputsChanged ||
        shouldRunManagedDesktopTarget('build-api', targetChangedFiles)));
  if (shouldBuildElectron) {
    removeManagedBuildOutput(
      'managed Electron build output',
      path.join(DESKTOP_APP_DIR, 'dist-electron', 'desktop-app', 'electron')
    );
    run('pnpm run build:electron:raw', {
      env: { ...env, AGLIT_SKIP_ELECTRON_TYPE_CHECK: '1' },
      cwd: DESKTOP_APP_DIR,
    });
  } else {
    log(
      useUnpackedRuntimeOnly
        ? 'Skipping build-electron for runtime-only API delta; Electron main inputs are unchanged.'
        : 'Skipping build-electron for managed fast path; no relevant tracked changes.'
    );
  }

  log(
    'Skipping smart-rebuild for managed fast path; JS/runtime delta mode reuses the baseline native bundle.'
  );

  if (shouldRunManagedDesktopTarget('build-screen-capture-helper', targetChangedFiles)) {
    log('Building screen capture helper for managed fast path because its native sources changed.');
    const skipManagedHelperCodesign = process.env.AGLIT_SKIP_MANAGED_HELPER_CODESIGN === '1';
    const managedMacSigning = skipManagedHelperCodesign
      ? { keychainPath: '' }
      : ensureManagedMacSigningPrivateKeyReady();
    const helperBuildEnv = {
      ...env,
      CSC_NAME: process.env.CSC_NAME,
      APPLE_ID: process.env.APPLE_ID,
      APPLE_APP_SPECIFIC_PASSWORD: process.env.APPLE_APP_SPECIFIC_PASSWORD,
      APPLE_TEAM_ID: process.env.APPLE_TEAM_ID,
      CSC_IDENTITY_AUTO_DISCOVERY: process.env.CSC_IDENTITY_AUTO_DISCOVERY,
      CSC_KEYCHAIN: managedMacSigning.keychainPath || process.env.CSC_KEYCHAIN,
    };
    if (!skipManagedHelperCodesign) {
      delete helperBuildEnv.SKIP_CODE_SIGNING;
    } else {
      helperBuildEnv.SKIP_CODE_SIGNING = '1';
    }
    delete helperBuildEnv.CSC_FOR_PULL_REQUEST;
    run('pnpm run build:screen-capture-helper', { env: helperBuildEnv, cwd: DESKTOP_APP_DIR });
  } else {
    log('Skipping screen capture helper build; native helper inputs did not change.');
  }

  if (shouldRunManagedDesktopTarget('build-windows-input-helper', targetChangedFiles)) {
    log('Building Windows input helper for managed fast path because its native sources changed.');
    run('pnpm run build:windows-input-helper', { env, cwd: DESKTOP_APP_DIR });
  } else {
    log('Skipping Windows input helper build; native helper inputs did not change.');
  }

  const packagedRuntimeMissing =
    useUnpackedRuntimeOnly &&
    (!fs.existsSync(path.join(DESKTOP_APP_DIR, 'dist-electron', 'runtime', 'node')) ||
      !fs.existsSync(
        path.join(
          DESKTOP_APP_DIR,
          'dist-electron',
          'desktop-app',
          'standalone',
          'mcp-stdio-server.js'
        )
      ));
  if (
    cleanedDist ||
    packagedRuntimeMissing ||
    shouldRunManagedDesktopTarget('prepare-runtime', targetChangedFiles)
  ) {
    if (packagedRuntimeMissing) {
      log('Building required packaged runtime for self-contained runtime-only delta.');
    } else if (
      cleanedDist &&
      !shouldRunManagedDesktopTarget('prepare-runtime', targetChangedFiles)
    ) {
      log(
        'Running prepare-runtime for managed fast path because clean:dist removed packaged runtime assets.'
      );
    }
    run('pnpm run prepare:runtime', { env, cwd: DESKTOP_APP_DIR });
  } else {
    // MCP imports API, SDK and schema code beyond the prepare-runtime path allowlist.
    // A retained launcher is not evidence that its adjacent bundle matches this source.
    run('node scripts/build-mcp-stdio-server.js', { env, cwd: DESKTOP_APP_DIR });
  }

  run('node scripts/write-build-info.js', { env, cwd: DESKTOP_APP_DIR });
  writeManagedFastBuildSignature({ changedFiles, skipInterfaceSync });
}

function isManagedUnpackedRuntimeOnlyEligible(changedFiles) {
  if (!Array.isArray(changedFiles)) {
    return true;
  }
  if (changedFiles.length === 0) {
    return true;
  }
  return isManagedFastPathEligible(changedFiles);
}

function createTarArchive({ sourceDir, archivePath, gzip = false }) {
  fs.mkdirSync(path.dirname(archivePath), { recursive: true });
  fs.rmSync(archivePath, { force: true });
  const tarExecutable = resolveTarExecutable();
  const tarArgs = [
    '--no-xattrs',
    '--exclude',
    '.DS_Store',
    '--exclude',
    '._*',
    gzip ? '-czf' : '-cf',
    archivePath,
    '-C',
    sourceDir,
    '.',
  ];
  const tarResult = spawnSync(tarExecutable, tarArgs, {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    env: {
      ...process.env,
      COPYFILE_DISABLE: '1',
    },
  });
  if (tarResult.status !== 0 || !fs.existsSync(archivePath)) {
    throw new Error(
      `Failed to build ${gzip ? 'compressed ' : ''}tar archive: ${archivePath}\n` +
        `stdout:\n${(tarResult.stdout || '').trim()}\n` +
        `stderr:\n${(tarResult.stderr || '').trim()}`
    );
  }
}

function resolveCloudflareApiToken() {
  return require('../../../scripts/deploy/cloudflare-deploy-auth.cjs').resolveCloudflareDeployToken();
}

function shouldRunManagedWorkspacePackageBuilds(changedFiles, { requireOutputs = true } = {}) {
  if (!Array.isArray(changedFiles)) {
    return true;
  }
  if (
    requireOutputs &&
    MANAGED_NX_WORKSPACE_BUILD_RULES.some(
      rule =>
        typeof rule.outputMarker === 'string' &&
        !fs.existsSync(path.join(REPO_ROOT, rule.outputMarker))
    )
  ) {
    return true;
  }
  if (changedFiles.length === 0) {
    return false;
  }
  return MANAGED_NX_WORKSPACE_BUILD_RULES.some(rule => {
    return changedFiles.some(filePath =>
      rule.trackedPrefixes.some(prefix => filePath.startsWith(prefix))
    );
  });
}

function shouldDeployPublicApiRemoteAccessBundleForManagedRollout(changedFiles) {
  if (!Array.isArray(changedFiles)) {
    return true;
  }
  if (changedFiles.length === 0) {
    return false;
  }

  if (
    shouldRunManagedDesktopTarget('build-ui', changedFiles) ||
    shouldRunManagedWorkspacePackageBuilds(changedFiles)
  ) {
    return true;
  }

  return changedFiles.some(filePath =>
    PUBLIC_API_REMOTE_ACCESS_DEPLOY_PREFIXES.some(prefix => filePath.startsWith(prefix))
  );
}

function canDeployOnlyPublicApiMainWorker(changedFiles) {
  if (!Array.isArray(changedFiles) || changedFiles.length === 0) {
    return false;
  }
  const publicApiChanges = changedFiles.filter(filePath =>
    filePath.startsWith('packages/public-api/')
  );
  if (publicApiChanges.length === 0) {
    // A desktop UI-only rollout changes assets served by the main worker only.
    return true;
  }
  return publicApiChanges.every(
    filePath =>
      filePath.startsWith('packages/public-api/remote-access-dist/') ||
      filePath.startsWith('packages/public-api/src/worker/remote-access/') ||
      filePath === 'packages/public-api/src/worker/remote-access-api-worker.ts' ||
      filePath.startsWith('packages/public-api/src/worker/__tests__/')
  );
}

function deployPublicApiRemoteAccessBundle({ isDryRun = false, changedFiles = null } = {}) {
  if (!isDryRun) process.env.CLOUDFLARE_API_TOKEN = resolveCloudflareApiToken();
  const mainWorkerOnly = canDeployOnlyPublicApiMainWorker(changedFiles);
  if (isDryRun) {
    log(
      mainWorkerOnly
        ? 'Would deploy only the changed public API worker; notification and subdomain workers are unchanged.'
        : 'Would deploy public API remote-access bundle so stable /devices/... aliases serve the rebuilt desktop UI.'
    );
    return;
  }

  log(
    'Deploying public API remote-access bundle so stable /devices/... aliases serve the rebuilt desktop UI...'
  );
  ensurePublicApiRemoteAccessBuildDependencies({ env: process.env });
  run('pnpm --filter @aglit-ai/public-api run deploy:production', {
    cwd: REPO_ROOT,
    // A committed-source rollout intentionally excludes gitignored Vite assets. Let the Public
    // API prepare step rebuild chat-dist so tracked HTML can never reference missing assets.
    // Public API uses its own lease family, so this nested worker deploy serializes with other
    // public-api deploys instead of waiting on unrelated desktop packaging.
    env: {
      ...process.env,
      ...(mainWorkerOnly ? { AGLIT_PUBLIC_API_MAIN_WORKER_ONLY: '1' } : {}),
    },
  });
}

function ensurePublicApiRemoteAccessBuildDependencies({ env = process.env } = {}) {
  // The workspace bootstrap below also builds the Pipeline UI, which imports
  // this compiled subpath before the Public API's own prerequisites run.
  const managementOutputs = ['index.js', 'index.d.ts'].map(name =>
    path.join(REPO_ROOT, 'packages', 'shared-ui', 'dist', 'management', name));
  if (managementOutputs.some(outputPath => !fs.existsSync(outputPath))) {
    run('pnpm --filter @aglit-ai/shared-ui run build:management', {
      cwd: REPO_ROOT,
      env,
    });
  }
  const requiredWorkspaceOutputs = [
    ...managementOutputs,
    path.join(REPO_ROOT, 'packages', 'crypto', 'dist', 'esm', 'index.js'),
    path.join(REPO_ROOT, 'packages', 'sdk', 'dist', 'index.js'),
    path.join(REPO_ROOT, 'packages', 'public-api-client', 'dist', 'index.js'),
    path.join(REPO_ROOT, 'packages', 'pipeline-app', 'workspaces', 'aglit', 'dist', 'defaults', 'metadata.json'),
    path.join(REPO_ROOT, 'packages', 'pipeline-app', 'workspaces', 'enterprise', 'dist', 'defaults', 'workspaces'),
  ];
  if (requiredWorkspaceOutputs.some(outputPath => !fs.existsSync(outputPath))) {
    log('Materializing workspace exports required by the Public API build...');
    runManagedWorkspacePackageBuilds({
      projects: [
        '@aglit-ai/crypto',
        '@aglit-ai/sdk',
        '@aglit-ai/public-api-client',
        '@aglit-ai/pipeline-app',
      ],
      env,
    });
  }
  for (const outputPath of requiredWorkspaceOutputs) {
    if (!fs.existsSync(outputPath)) {
      throw new Error(`Public API deploy prerequisite is missing after build: ${outputPath}`);
    }
  }
}

function getNewestMtimeMs(filePath) {
  const stat = fs.statSync(filePath);
  let newest = stat.mtimeMs;
  if (!stat.isDirectory()) {
    return newest;
  }

  for (const entry of fs.readdirSync(filePath, { withFileTypes: true })) {
    if (entry.name === '.DS_Store') {
      continue;
    }
    const childPath = path.join(filePath, entry.name);
    try {
      newest = Math.max(newest, getNewestMtimeMs(childPath));
    } catch {
      return Number.POSITIVE_INFINITY;
    }
  }
  return newest;
}

function resolveManagedFastBuildOutputMarkers({ changedFiles, skipInterfaceSync }) {
  const markers = [];
  if (shouldRunManagedWorkspacePackageBuilds(changedFiles)) {
    markers.push(
      path.join(REPO_ROOT, 'packages/types/src/generated/public-api-types.ts'),
      path.join(REPO_ROOT, 'packages/types/dist/generated/public-api-types.js')
    );
  }
  if (!skipInterfaceSync && shouldRunManagedDesktopTarget('sync-interfaces', changedFiles)) {
    markers.push(
      path.join(REPO_ROOT, 'packages/types/src/generated/runtime-api-types.ts'),
      path.join(REPO_ROOT, 'packages/types/dist/generated/runtime-api-types.js')
    );
  }
  if (shouldRunManagedDesktopTarget('build-ui', changedFiles)) {
    markers.push(path.join(DESKTOP_APP_DIR, 'dist/index.html'));
  }
  if (shouldRunManagedDesktopTarget('build-api', changedFiles)) {
    markers.push(path.join(DESKTOP_APP_DIR, 'dist-electron/desktop-app/api'));
  }
  if (shouldRunManagedDesktopTarget('build-electron', changedFiles)) {
    markers.push(path.join(DESKTOP_APP_DIR, 'dist-electron/desktop-app/electron'));
  }
  if (shouldRunManagedDesktopTarget('prepare-runtime', changedFiles)) {
    markers.push(path.join(DESKTOP_APP_DIR, 'dist-electron/runtime'));
  }
  return markers;
}

function computeManagedFastBuildSignature({
  changedFiles,
  skipInterfaceSync,
  repoRoot = REPO_ROOT,
}) {
  if (!Array.isArray(changedFiles)) {
    return null;
  }
  const hash = crypto.createHash('sha256');
  hash.update('managed-fast-build-v4\0');
  hash.update(`skipInterfaceSync=${skipInterfaceSync ? '1' : '0'}\0`);
  try {
    const pathspecs = MANAGED_FAST_PATH_ALLOWED_PREFIXES.map(prefix =>
      prefix.endsWith('.') ? `${prefix}*` : prefix
    );
    const eligibleFiles = execFileSync(
      'git',
      ['ls-files', '-z', '--cached', '--others', '--exclude-standard', '--', ...pathspecs],
      { cwd: repoRoot, maxBuffer: 64 * 1024 * 1024 }
    )
      .toString('utf8')
      .split('\0')
      .map(filePath => filePath.trim())
      .filter(Boolean)
      .filter(isManagedFastRelevantFile)
      .sort();

    for (const filePath of [...new Set(eligibleFiles)]) {
      const absolutePath = path.join(repoRoot, filePath);
      hash.update(`path=${filePath}\0`);
      if (!fs.existsSync(absolutePath)) {
        hash.update('deleted\0');
        continue;
      }
      const stat = fs.lstatSync(absolutePath);
      hash.update(`mode=${stat.mode}\0`);
      if (stat.isSymbolicLink()) {
        hash.update(`symlink=${fs.readlinkSync(absolutePath)}\0`);
      } else if (stat.isFile()) {
        hash.update(fs.readFileSync(absolutePath));
        hash.update('\0');
      }
    }
  } catch {
    return null;
  }
  return hash.digest('hex');
}

function readManagedFastBuildSignature() {
  try {
    const parsed = JSON.parse(fs.readFileSync(MANAGED_FAST_BUILD_STAMP_PATH, 'utf8'));
    return normalizeOptionalString(parsed?.signature);
  } catch {
    return null;
  }
}

function writeManagedFastBuildSignature({ changedFiles, skipInterfaceSync }) {
  const signature = computeManagedFastBuildSignature({ changedFiles, skipInterfaceSync });
  if (!signature) {
    return;
  }
  fs.mkdirSync(path.dirname(MANAGED_FAST_BUILD_STAMP_PATH), { recursive: true });
  const temporaryPath = `${MANAGED_FAST_BUILD_STAMP_PATH}.${process.pid}.tmp`;
  fs.writeFileSync(
    temporaryPath,
    JSON.stringify(
      {
        signature,
        mcpArtifacts: getManagedMcpArtifactHashes(),
        createdAt: new Date().toISOString(),
      },
      null,
      2
    ),
    'utf8'
  );
  fs.renameSync(temporaryPath, MANAGED_FAST_BUILD_STAMP_PATH);
}

function canReuseManagedFastPathArtifacts({ changedFiles, forceRebuild, skipInterfaceSync }) {
  if (forceRebuild) {
    return false;
  }
  try {
    const stamp = JSON.parse(fs.readFileSync(MANAGED_FAST_BUILD_STAMP_PATH, 'utf8'));
    if (!managedMcpArtifactsMatch(stamp.mcpArtifacts)) return false;
  } catch {
    return false;
  }

  const requiredMarkers = resolveManagedFastBuildOutputMarkers({
    changedFiles,
    skipInterfaceSync,
  });
  const baselineMarkers = [
    path.join(DESKTOP_APP_DIR, 'dist/index.html'),
    path.join(DESKTOP_APP_DIR, 'dist-electron/desktop-app/api'),
    path.join(DESKTOP_APP_DIR, 'dist-electron/desktop-app/electron'),
  ];
  const markers = [...new Set([...requiredMarkers, ...baselineMarkers])];
  if (markers.some(marker => !fs.existsSync(marker))) {
    return false;
  }

  if (process.env.AGLIT_MANAGED_FAST_REUSE_BUILD === '0') {
    return false;
  }
  if (!Array.isArray(changedFiles)) {
    return false;
  }

  const currentSignature = computeManagedFastBuildSignature({
    changedFiles,
    skipInterfaceSync,
  });
  if (!currentSignature || readManagedFastBuildSignature() !== currentSignature) {
    return false;
  }

  const sourceFiles = changedFiles
    .map(filePath => normalizeOptionalString(filePath))
    .filter(Boolean)
    .map(filePath => path.join(REPO_ROOT, filePath));
  if (sourceFiles.some(filePath => !fs.existsSync(filePath))) {
    return false;
  }
  if (sourceFiles.length === 0) {
    return true;
  }

  const newestSource = Math.max(...sourceFiles.map(filePath => getNewestMtimeMs(filePath)));
  const oldestOutput = Math.min(...markers.map(marker => getNewestMtimeMs(marker)));
  return oldestOutput >= newestSource;
}

function filterManagedRuntimeOnlyChangedFiles(changedFiles) {
  if (!Array.isArray(changedFiles) || changedFiles.length === 0) {
    return changedFiles;
  }

  return changedFiles.filter(filePath => {
    const normalized = normalizeOptionalString(filePath);
    if (!normalized) {
      return false;
    }
    return MANAGED_RUNTIME_ONLY_TRACKED_PREFIXES.some(prefix => normalized.startsWith(prefix));
  });
}

function syncManagedWorkspaceResources(
  resourcesDir,
  { changedFiles = null, preserveUnchanged = false } = {}
) {
  const workspaceResourcesDir = path.join(resourcesDir, 'workspaces');
  const workspaceSources = [
    {
      source: path.join(REPO_ROOT, 'packages', 'pipeline-app', 'workspaces', 'aglit', 'dist', 'defaults'),
      target: path.join(workspaceResourcesDir, 'aglit-workspace'),
      sourcePrefix: 'packages/pipeline-app/workspaces/aglit/',
      primary: true,
    },
    {
      source: path.join(
        REPO_ROOT,
        'packages',
        'pipeline-app', 'workspaces', 'enterprise',
        'dist',
        'defaults',
        'workspaces'
      ),
      target: workspaceResourcesDir,
      sourcePrefix: 'packages/pipeline-app/workspaces/enterprise/',
      primary: false,
    },
  ];

  let copiedPrimaryWorkspace = false;
  for (const { source, target, sourcePrefix, primary } of workspaceSources) {
    if (!fs.existsSync(source)) {
      const sourceChanged =
        Array.isArray(changedFiles) &&
        changedFiles.some(filePath => normalizeOptionalString(filePath)?.startsWith(sourcePrefix));
      if (preserveUnchanged && Array.isArray(changedFiles) && !sourceChanged) {
        log(`Preserving unchanged managed workspace resources from baseline: ${sourcePrefix}`);
        continue;
      }
      throw new Error(`Required managed workspace resource source is missing: ${source}`);
    }
    fs.mkdirSync(target, { recursive: true });
    fs.cpSync(source, target, {
      recursive: true,
      dereference: true,
      force: true,
      errorOnExist: false,
    });
    copiedPrimaryWorkspace ||= primary;
  }

  if (!copiedPrimaryWorkspace) {
    return;
  }

  const primaryAgentPath = path.join(
    workspaceResourcesDir,
    'aglit-workspace',
    'agents',
    'user-agents.json'
  );
  let primaryAgents;
  try {
    primaryAgents = JSON.parse(fs.readFileSync(primaryAgentPath, 'utf8'));
  } catch (error) {
    throw new Error(
      `Managed workspace payload is missing a readable primary agent manifest at ${primaryAgentPath}: ${error.message}`
    );
  }
  const agentRecords = Array.isArray(primaryAgents)
    ? primaryAgents
    : Array.isArray(primaryAgents?.agents)
      ? primaryAgents.agents
      : [];
  if (!agentRecords.some(agent => agent && agent.id === 'aglit-agle-agent')) {
    throw new Error(
      `Managed workspace payload does not contain the required aglit-agle-agent in ${primaryAgentPath}`
    );
  }
}

let managedActionToolsBuilt = false;
function syncManagedActionToolsDist() {
  if (managedActionToolsBuilt) return;
  // Root owns shared tool sources; the compiler preserves the installed artifact layout.
  run('pnpm --filter @aglit-ai/root-workspace run build:tools -- --preserve-source-runtimes', { cwd: REPO_ROOT });
  managedActionToolsBuilt = true;
}

function validateManagedActionToolsDist() {
  return;
}

function collectJavaScriptFiles(rootDir) {
  if (!fs.existsSync(rootDir)) {
    return [];
  }
  const files = [];
  const visit = current => {
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const entryPath = path.join(current, entry.name);
      if (entry.isDirectory()) {
        visit(entryPath);
        continue;
      }
      if (entry.isFile() && /\.(?:mjs|cjs|js)$/.test(entry.name)) {
        files.push(entryPath);
      }
    }
  };
  visit(rootDir);
  return files;
}

function validateManagedActionToolsResources(actionToolsResourcesDir) {
  const toolsDir = path.join(actionToolsResourcesDir, 'tools');
  const forbiddenRuntimeImports = [
    {
      packageName: '@aglit-ai/types',
      reason:
        'managed action-tools are packaged as a standalone resource tree and do not include @aglit-ai/types at runtime',
    },
  ];

  const offenders = [];
  for (const filePath of collectJavaScriptFiles(toolsDir)) {
    const source = fs.readFileSync(filePath, 'utf8');
    for (const { packageName, reason } of forbiddenRuntimeImports) {
      const escapedName = packageName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const importPattern = new RegExp(
        String.raw`(?:from\s+['"]${escapedName}(?:/[^'"]*)?['"]|import\(\s*['"]${escapedName}(?:/[^'"]*)?['"]\s*\)|require\(\s*['"]${escapedName}(?:/[^'"]*)?['"]\s*\))`
      );
      if (importPattern.test(source)) {
        offenders.push(`${path.relative(REPO_ROOT, filePath)} imports ${packageName}: ${reason}`);
      }
    }
  }

  if (offenders.length > 0) {
    throw new Error(
      `Managed action-tools contain unpackaged runtime imports:\n${offenders
        .map(offender => `- ${offender}`)
        .join('\n')}`
    );
  }
}

function syncManagedActionToolsResources(resourcesDir) {
  const actionToolsResourcesDir = path.join(resourcesDir, 'action-tools');
  const cacheRoot = path.join(DEPLOY_STATE_DIR, 'component-artifacts', 'action-tools');
  let key = null;
  try {
    key = actionToolsArtifactCache.artifactKey({
      gitRoot: process.env.AGLIT_DEPLOY_SOURCE_GIT_ROOT || REPO_ROOT,
      skipChecks: process.argv.includes('--skip-checks'),
    });
    if (actionToolsArtifactCache.restore({ cacheRoot, key,
      destination: actionToolsResourcesDir, validate: validateManagedActionToolsResources, log })) {
      return;
    }
  } catch (error) {
    log(`Action-tool component key unavailable; rebuilding: ${error.message}`);
  }
  syncManagedActionToolsDist();

  const toolsDist = path.join(REPO_ROOT, 'packages', 'pipeline-app', 'workspaces', 'defaults', 'dist', 'tools');
  const actionToolSources = [
    { source: toolsDist, target: path.join(actionToolsResourcesDir, 'tools') },
    {
      source: path.join(toolsDist, 'app-tools', 'tools'),
      target: path.join(actionToolsResourcesDir, 'app-tools'),
    },
    {
      source: path.join(toolsDist, 'device-tools', 'tools'),
      target: path.join(actionToolsResourcesDir, 'device-tools'),
    },
  ];

  fs.rmSync(actionToolsResourcesDir, { recursive: true, force: true });
  for (const { source, target } of actionToolSources) {
    if (!fs.existsSync(source)) {
      log(`Skipping managed action-tools resource sync; source missing: ${source}`);
      continue;
    }
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.cpSync(source, target, {
      recursive: true,
      dereference: true,
      force: true,
      errorOnExist: false,
    });
  }
  validateManagedActionToolsResources(actionToolsResourcesDir);
  actionToolsArtifactCache.publish({ cacheRoot, key, source: actionToolsResourcesDir, log });
}

function syncManagedWebAuthnResources(resourcesDir) {
  // The shared installer already admits these exact bytes before signing. A
  // rollout tooling checkout must never rewrite/re-version a signed app's copy.
  const target = path.join(resourcesDir, 'chrome-extension');
  const receipt = inspectPackagedExtension({ directory: target });
  log(`Preserved packaged shared Chrome extension ${receipt.version}.`);
}

function prepareManagedPlatformBuildSources(platform) {
  const platformBuildRoot = path.join(MANAGED_FAST_PLATFORM_BUILD_ROOT, platform);
  const distElectronTarget = path.join(platformBuildRoot, 'dist-electron');
  const distTarget = path.join(platformBuildRoot, 'dist');
  const localDistElectronDir = path.join(DESKTOP_APP_DIR, 'dist-electron');
  const localDistDir = path.join(DESKTOP_APP_DIR, 'dist');

  fs.rmSync(platformBuildRoot, { recursive: true, force: true });
  fs.mkdirSync(platformBuildRoot, { recursive: true });

  const platformDistElectronOverride =
    platform === 'win'
      ? normalizeOptionalString(process.env.AGLIT_MANAGED_WINDOWS_DIST_ELECTRON_DIR)
      : platform === 'linux'
        ? normalizeOptionalString(process.env.AGLIT_MANAGED_LINUX_DIST_ELECTRON_DIR)
        : '';
  const distElectronSource = platformDistElectronOverride
    ? path.resolve(REPO_ROOT, platformDistElectronOverride)
    : localDistElectronDir;
  if (!fs.existsSync(distElectronSource)) {
    throw new Error(`Managed ${platform} dist-electron source is missing: ${distElectronSource}`);
  }
  fs.cpSync(distElectronSource, distElectronTarget, { recursive: true });

  if ((platform === 'win' || platform === 'linux') && !platformDistElectronOverride) {
    const runtimeDir = path.join(distElectronTarget, 'runtime');
    fs.rmSync(runtimeDir, { recursive: true, force: true });
    pruneHostNativeManagedDesktopArtifacts(distElectronTarget, platform);
    log(
      `Prepared managed ${platform} build folder without host-native runtime/helpers: ${distElectronTarget}`
    );
  }

  if (
    platform === 'win' &&
    !fs.existsSync(path.join(distElectronTarget, 'desktop-app', 'native', 'WindowsInputHelper.exe'))
  ) {
    throw new Error('Managed Windows payload is missing WindowsInputHelper.exe after staging.');
  }

  if (fs.existsSync(localDistDir)) {
    fs.cpSync(localDistDir, distTarget, { recursive: true });
  }

  return {
    desktopElectronDist: distElectronTarget,
    desktopElectronAppDist: path.join(distElectronTarget, 'desktop-app'),
    desktopUiDist: distTarget,
  };
}

function pruneHostNativeManagedDesktopArtifacts(distElectronDir, platform) {
  if (platform === 'mac') {
    return;
  }

  const prunedPaths = [
    path.join(distElectronDir, 'desktop-app', 'bin'),
    path.join(
      distElectronDir,
      'desktop-app',
      'scripts',
      'vendor',
      '@ffmpeg-installer',
      'darwin-arm64'
    ),
    path.join(
      distElectronDir,
      'desktop-app',
      'scripts',
      'vendor',
      '@ffmpeg-installer',
      'darwin-x64'
    ),
  ];

  let removedAny = false;
  for (const artifactPath of prunedPaths) {
    if (!fs.existsSync(artifactPath)) {
      continue;
    }
    fs.rmSync(artifactPath, { recursive: true, force: true });
    removedAny = true;
  }

  if (removedAny) {
    log(
      `Omitted host-native desktop helper artifacts from managed ${platform} fast payload; VM preserves target-native helpers from its baseline.`
    );
  }
}

function collectFilesUnder(rootDir) {
  if (!fs.existsSync(rootDir)) {
    return [];
  }

  const files = [];
  const stack = [rootDir];
  while (stack.length > 0) {
    const current = stack.pop();
    let entries = [];
    try {
      entries = fs.readdirSync(current, { withFileTypes: true });
    } catch (error) {
      continue;
    }

    for (const entry of entries) {
      const absolutePath = path.join(current, entry.name);
      if (entry.isDirectory()) {
        stack.push(absolutePath);
      } else if (entry.isFile()) {
        files.push(absolutePath);
      }
    }
  }
  return files;
}

function isPotentialNativePayloadFile(filePath) {
  const normalizedPath = filePath.split(path.sep).join('/');
  const basename = path.basename(filePath);
  if (basename.endsWith('.node')) {
    return true;
  }
  if (normalizedPath.includes('/desktop-app/bin/')) {
    return true;
  }
  if (normalizedPath.includes('/scripts/vendor/@ffmpeg-installer/')) {
    return true;
  }
  if (['node', 'ffmpeg', 'codex', 'cloudflared'].includes(basename)) {
    return true;
  }

  try {
    return (fs.statSync(filePath).mode & 0o111) !== 0;
  } catch (error) {
    return false;
  }
}

function describeFileType(filePath) {
  const result = spawnSync('file', ['-b', filePath], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  if (result.status !== 0) {
    return '';
  }
  return String(result.stdout || '').trim();
}

function assertManagedLinuxPayloadHasNoNonLinuxNativeFiles(stageDir) {
  const offenders = [];
  for (const filePath of collectFilesUnder(stageDir)) {
    if (!isPotentialNativePayloadFile(filePath)) {
      continue;
    }

    const description = describeFileType(filePath);
    if (!description) {
      continue;
    }
    if (description.includes('Mach-O') || description.includes('PE32')) {
      offenders.push({
        relativePath: path.relative(stageDir, filePath),
        description,
      });
    }
  }

  if (offenders.length > 0) {
    throw new Error(
      [
        'Managed Linux fast payload contains non-Linux native binary artifacts:',
        ...offenders.map(offender => `  ${offender.relativePath}: ${offender.description}`),
        'Use a Linux-built baseline or platform-specific dist-electron override; do not ship host-native binaries in Linux deltas.',
      ].join('\n')
    );
  }
}

function assertManagedWindowsPayloadHasNoNonWindowsNativeFiles(stageDir) {
  const offenders = [];
  for (const filePath of collectFilesUnder(stageDir)) {
    if (!isPotentialNativePayloadFile(filePath)) {
      continue;
    }

    const description = describeFileType(filePath);
    if (!description) {
      continue;
    }
    if (description.includes('Mach-O') || description.includes('ELF ')) {
      offenders.push({
        relativePath: path.relative(stageDir, filePath),
        description,
      });
    }
  }

  if (offenders.length > 0) {
    throw new Error(
      [
        'Managed Windows fast payload contains non-Windows native binary artifacts:',
        ...offenders.map(offender => `  ${offender.relativePath}: ${offender.description}`),
        'Use a Windows-built baseline or preserve target-native runtime packages on the VM; do not ship host-native binaries in Windows deltas.',
      ].join('\n')
    );
  }
}

function copyManagedLinuxSourceToPlatformBuild(sourceApp) {
  const platformBuildRoot = path.join(MANAGED_FAST_PLATFORM_BUILD_ROOT, 'linux');
  const appsDir = path.join(platformBuildRoot, 'Apps');
  fs.rmSync(appsDir, { recursive: true, force: true });
  fs.mkdirSync(appsDir, { recursive: true });
  const target = path.join(appsDir, path.basename(sourceApp));
  fs.copyFileSync(sourceApp, target);
  fs.chmodSync(target, fs.statSync(sourceApp).mode | 0o755);
  return target;
}

function patchManagedResourcesTree({ resourcesDir, mode = 'full', buildSources = null }) {
  syncManagedWorkspaceResources(resourcesDir);

  const sourceDirs = buildSources || {
    desktopElectronAppDist: path.join(DESKTOP_APP_DIR, 'dist-electron', 'desktop-app'),
    desktopElectronDist: path.join(DESKTOP_APP_DIR, 'dist-electron'),
    desktopUiDist: path.join(DESKTOP_APP_DIR, 'dist'),
  };
  const { desktopElectronAppDist, desktopElectronDist, desktopUiDist } = sourceDirs;
  const plainAppDir = path.join(resourcesDir, 'app');
  if (mode === 'unpacked-runtime-only') {
    syncManagedActionToolsResources(resourcesDir);
    syncManagedWebAuthnResources(resourcesDir);

    if (fs.existsSync(path.join(plainAppDir, 'package.json'))) {
      const plainDistElectronDir = path.join(plainAppDir, 'dist-electron');
      const plainDistDir = path.join(plainAppDir, 'dist');
      fs.rmSync(plainDistElectronDir, { recursive: true, force: true });
      fs.mkdirSync(path.dirname(plainDistElectronDir), { recursive: true });
      fs.cpSync(desktopElectronDist, plainDistElectronDir, { recursive: true });
      if (fs.existsSync(desktopUiDist)) {
        fs.rmSync(plainDistDir, { recursive: true, force: true });
        fs.mkdirSync(path.dirname(plainDistDir), { recursive: true });
        fs.cpSync(desktopUiDist, plainDistDir, { recursive: true });
      }
      return;
    }
    const unpackedAppDir = path.join(resourcesDir, 'app.asar.unpacked');
    if (fs.existsSync(unpackedAppDir)) {
      const unpackedDistElectronDir = path.join(unpackedAppDir, 'dist-electron');
      const unpackedDistDir = path.join(unpackedAppDir, 'dist');
      fs.rmSync(unpackedDistElectronDir, { recursive: true, force: true });
      fs.mkdirSync(path.dirname(unpackedDistElectronDir), { recursive: true });
      fs.cpSync(desktopElectronDist, unpackedDistElectronDir, { recursive: true });
      if (fs.existsSync(desktopUiDist)) {
        fs.rmSync(unpackedDistDir, { recursive: true, force: true });
        fs.mkdirSync(path.dirname(unpackedDistDir), { recursive: true });
        fs.cpSync(desktopUiDist, unpackedDistDir, { recursive: true });
      }
      return;
    }
    const appPath = path.dirname(path.dirname(resourcesDir));
    const command = [
      'node',
      'scripts/sync-managed-unpacked-runtime.js',
      '--app',
      quote(appPath),
    ].join(' ');
    run(command, { cwd: DESKTOP_APP_DIR, stdio: 'inherit' });
    return;
  }

  syncManagedActionToolsResources(resourcesDir);
  syncManagedWebAuthnResources(resourcesDir);

  if (fs.existsSync(path.join(plainAppDir, 'package.json'))) {
    const plainDesktopElectronAppDist = path.join(plainAppDir, 'dist-electron', 'desktop-app');
    const plainDistElectronDir = path.join(plainAppDir, 'dist-electron');
    const plainDistDir = path.join(plainAppDir, 'dist');
    fs.rmSync(plainDesktopElectronAppDist, { recursive: true, force: true });
    fs.mkdirSync(path.dirname(plainDesktopElectronAppDist), { recursive: true });
    fs.cpSync(desktopElectronAppDist, plainDesktopElectronAppDist, { recursive: true });
    fs.rmSync(plainDistDir, { recursive: true, force: true });
    fs.mkdirSync(path.dirname(plainDistDir), { recursive: true });
    fs.cpSync(desktopUiDist, plainDistDir, { recursive: true });
    const plainRuntimeDir = path.join(plainDistElectronDir, 'runtime');
    const nextRuntimeDir = path.join(desktopElectronDist, 'runtime');
    if (fs.existsSync(nextRuntimeDir)) {
      fs.rmSync(plainRuntimeDir, { recursive: true, force: true });
      fs.mkdirSync(path.dirname(plainRuntimeDir), { recursive: true });
      fs.cpSync(nextRuntimeDir, plainRuntimeDir, { recursive: true });
    }
    return;
  }
  const command = [
    'node',
    'scripts/update-packaged-asar-from-dist.js',
    '--resources-dir',
    quote(resourcesDir),
    '--replace-archive',
    quote(`dist-electron/desktop-app=${desktopElectronAppDist}`),
    '--replace-archive',
    quote(`dist=${desktopUiDist}`),
    '--replace-unpacked',
    quote(`dist-electron=${desktopElectronDist}`),
  ].join(' ');
  run(command, { cwd: DESKTOP_APP_DIR, stdio: 'inherit' });
}

function resolveSignedManagedMacBaselineApp() {
  const reused = tryReuseManagedMacBundle({
    forceRebuild: false,
    allowDirtyWorkingTree: true,
  });
  if (reused?.appPath && fs.existsSync(reused.appPath)) {
    return reused.appPath;
  }
  const releaseApp = getManagedMacAppPath(getReleaseDir());
  return fs.existsSync(releaseApp) ? releaseApp : null;
}

function rewriteExternalResourceSymlinks(appPath) {
  const resourcesDir = path.join(appPath, 'Contents', 'Resources');
  if (!fs.existsSync(resourcesDir)) {
    return;
  }
  const resourcesRoot = fs.realpathSync(resourcesDir);
  const visit = dir => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const fullPath = path.join(dir, entry.name);
      if (entry.isSymbolicLink()) {
        let target;
        try {
          target = fs.readlinkSync(fullPath);
        } catch {
          continue;
        }
        const resolved = path.resolve(path.dirname(fullPath), target);
        if (resolved === resourcesRoot || resolved.startsWith(`${resourcesRoot}${path.sep}`)) {
          continue;
        }
        if (entry.name === 'Debug') {
          const releasePath = path.join(path.dirname(fullPath), 'Release');
          if (fs.existsSync(releasePath)) {
            fs.rmSync(fullPath, { force: true });
            fs.symlinkSync('Release', fullPath);
            continue;
          }
        }
        fs.rmSync(fullPath, { force: true });
        continue;
      }
      if (entry.isDirectory()) {
        visit(fullPath);
      }
    }
  };
  visit(resourcesDir);
}

function overlayManagedMacRuntimeResources(deltaApp, sealedApp) {
  const sourceResources = path.join(deltaApp, 'Contents', 'Resources');
  const targetResources = path.join(sealedApp, 'Contents', 'Resources');
  const replace = (source, target) => {
    fs.rmSync(target, { recursive: true, force: true });
    fs.cpSync(source, target, { recursive: true, verbatimSymlinks: true });
  };
  // A runtime delta supplies selected dependencies, not the complete ASAR-unpacked closure.
  // Replace supplied packages atomically while retaining the baseline's other dependencies.
  const overlayNodeModules = (source, target) => {
    fs.mkdirSync(target, { recursive: true });
    for (const entry of fs.readdirSync(source, { withFileTypes: true })) {
      const sourceEntry = path.join(source, entry.name);
      const targetEntry = path.join(target, entry.name);
      if (entry.name.startsWith('@') && entry.isDirectory()) {
        overlayNodeModules(sourceEntry, targetEntry);
      } else {
        replace(sourceEntry, targetEntry);
      }
    }
  };
  // Workspace permissions/prompts and extension versions still replace their complete subtree.
  for (const entry of fs.readdirSync(sourceResources)) {
    const source = path.join(sourceResources, entry);
    const target = path.join(targetResources, entry);
    if (entry === 'app.asar.unpacked') {
      fs.mkdirSync(target, { recursive: true });
      for (const runtimeEntry of fs.readdirSync(source)) {
        const sourceRuntime = path.join(source, runtimeEntry);
        const targetRuntime = path.join(target, runtimeEntry);
        if (runtimeEntry === 'node_modules') {
          overlayNodeModules(sourceRuntime, targetRuntime);
        } else {
          replace(sourceRuntime, targetRuntime);
        }
      }
    } else {
      replace(source, target);
    }
  }
}

function synchronizeManagedMacCompatibilityBin(appPath) {
  const unpacked = path.join(appPath, 'Contents', 'Resources', 'app.asar.unpacked');
  const canonical = path.join(unpacked, 'dist-electron', 'desktop-app', 'bin');
  if (!fs.existsSync(canonical)) return false;
  const compatibility = path.join(unpacked, 'bin');
  fs.rmSync(compatibility, { recursive: true, force: true });
  fs.cpSync(canonical, compatibility, { recursive: true, verbatimSymlinks: true });
  return true;
}

function sealManagedMacRuntimeDeltaOnDeployer(unpackedDeltaAppPath) {
  const baselineApp = resolveSignedManagedMacBaselineApp();
  if (!baselineApp || !fs.existsSync(unpackedDeltaAppPath)) {
    return null;
  }
  const sealedApp = path.join(path.dirname(unpackedDeltaAppPath), 'Aglit AI.sealed.app');
  if (path.resolve(baselineApp) === path.resolve(sealedApp)) {
    return null;
  }
  fs.rmSync(sealedApp, { recursive: true, force: true });
  const clone = spawnSync('cp', ['-cR', baselineApp, sealedApp], { encoding: 'utf8' });
  if (clone.status !== 0 || !fs.existsSync(sealedApp)) {
    fs.rmSync(sealedApp, { recursive: true, force: true });
    spawnSync('ditto', [baselineApp, sealedApp], { encoding: 'utf8' });
  }
  const sourceUnpacked = path.join(
    unpackedDeltaAppPath,
    'Contents',
    'Resources',
    'app.asar.unpacked'
  );
  if (!fs.existsSync(sealedApp) || !fs.existsSync(sourceUnpacked)) {
    fs.rmSync(sealedApp, { recursive: true, force: true });
    return null;
  }
  overlayManagedMacRuntimeResources(unpackedDeltaAppPath, sealedApp);
  rewriteExternalResourceSymlinks(sealedApp);
  // Older controllers attest helpers at this root. Include it before signing;
  // adding it only in the guest invalidates the deployer-sealed resource closure.
  synchronizeManagedMacCompatibilityBin(sealedApp);
  assertManagedMacBundleStorageWorkerStarts(sealedApp);
  if (!signManagedMacBundleForTcc(sealedApp, { preferOuterOnly: true })) {
    fs.rmSync(sealedApp, { recursive: true, force: true });
    return null;
  }
  assertManagedMacBundleCodexStarts(sealedApp);
  return sealedApp;
}

async function prepareManagedMacFastPayload({
  changedFiles = null,
  forceRebuild = false,
  preferUnpackedRuntimeOnly = false,
} = {}) {
  if (forceRebuild) {
    log('Force rebuild requested; packaging a fresh managed macOS full bundle.');
  }
  if (preferUnpackedRuntimeOnly) {
    const startedAt = Date.now();
    const resourcesDir = path.join(MANAGED_FAST_MAC_RUNTIME_APP_PATH, 'Contents', 'Resources');
    const unpackedDir = path.join(resourcesDir, 'app.asar.unpacked');
    fs.rmSync(MANAGED_FAST_MAC_RUNTIME_APP_PATH, { recursive: true, force: true });
    fs.mkdirSync(unpackedDir, { recursive: true });
    fs.cpSync(
      path.join(DESKTOP_APP_DIR, 'dist-electron'),
      path.join(unpackedDir, 'dist-electron'),
      {
        recursive: true,
      }
    );
    const includeRendererDelta = shouldIncludeManagedRendererDelta(changedFiles);
    const uiDist = path.join(DESKTOP_APP_DIR, 'dist');
    if (includeRendererDelta) {
      if (!fs.existsSync(path.join(uiDist, 'index.html'))) {
        throw new Error(
          `Managed macOS renderer delta is missing the built desktop dist: ${uiDist}`
        );
      }
      fs.cpSync(uiDist, path.join(unpackedDir, 'dist'), { recursive: true });
      log('Included desktop renderer assets in the managed macOS runtime delta.');
    }
    const stagedElectronDir = path.join(unpackedDir, 'dist-electron', 'desktop-app', 'electron');
    const sqliteRuntimeRelativeDir = path.join('desktop-app', 'api', 'src', 'services', 'core');
    const stagedSqliteRuntimeDir = path.join(
      unpackedDir,
      'dist-electron',
      sqliteRuntimeRelativeDir
    );
    const builtSqliteRuntimeDir = path.join(
      DESKTOP_APP_DIR,
      'dist-electron',
      sqliteRuntimeRelativeDir
    );
    const sqliteRuntimeFiles = [
      'sqlite-storage-worker.cjs',
      'sqlite-storage-request-scope.cjs',
      'sqlite-task-list-index.cjs',
      'sqlite-task-discovery-index.cjs',
      'sqlite-storage-revisions.cjs',
      'sqlite-email-routing-index.cjs',
      'sqlite-task-capacity-reader.cjs',
      'sqlite-storage-diagnostics.cjs',
    ];
    const hasSqliteRuntime = () =>
      sqliteRuntimeFiles.every(filename =>
        fs.existsSync(path.join(stagedSqliteRuntimeDir, filename))
      );
    let hasRuntimeEntrypoint = ['main.js', 'main.real.js'].some(entryName =>
      fs.existsSync(path.join(stagedElectronDir, entryName))
    );
    if (!hasRuntimeEntrypoint || !hasSqliteRuntime()) {
      log(
        'Managed macOS runtime delta is missing a required Electron entry or SQLite worker; building the required Electron runtime.'
      );
      run('pnpm run build:electron', {
        env: { ...process.env, AGLIT_SKIP_ELECTRON_TYPE_CHECK: '1' },
        cwd: DESKTOP_APP_DIR,
        stdio: 'inherit',
      });
      run('node scripts/write-build-info.js', { cwd: DESKTOP_APP_DIR, stdio: 'inherit' });
      const builtElectronDir = path.join(
        DESKTOP_APP_DIR,
        'dist-electron',
        'desktop-app',
        'electron'
      );
      fs.rmSync(stagedElectronDir, { recursive: true, force: true });
      fs.cpSync(builtElectronDir, stagedElectronDir, { recursive: true });
      fs.copyFileSync(
        path.join(DESKTOP_APP_DIR, 'dist-electron', 'desktop-app', 'build-info.json'),
        path.join(unpackedDir, 'dist-electron', 'desktop-app', 'build-info.json')
      );
      fs.mkdirSync(stagedSqliteRuntimeDir, { recursive: true });
      for (const filename of sqliteRuntimeFiles) {
        fs.copyFileSync(
          path.join(builtSqliteRuntimeDir, filename),
          path.join(stagedSqliteRuntimeDir, filename)
        );
      }
      hasRuntimeEntrypoint = ['main.js', 'main.real.js'].some(entryName =>
        fs.existsSync(path.join(stagedElectronDir, entryName))
      );
    }
    if (!hasRuntimeEntrypoint || !hasSqliteRuntime()) {
      log(
        '⚠️ Targeted Electron build did not produce the required runtime entrypoint and SQLite worker; rebuilding fully.'
      );
      fs.rmSync(MANAGED_FAST_MAC_RUNTIME_APP_PATH, { recursive: true, force: true });
      return prepareManagedMacFastPayload({
        changedFiles,
        forceRebuild: true,
        preferUnpackedRuntimeOnly: false,
      });
    }
    // SDK transport is part of every runtime candidate, even when the changed-file set
    // contains only Electron/API/UI code or comes from cached build outputs.
    stageManagedMacSdkRuntime(unpackedDir);
    stageManagedMacTypesRuntime(unpackedDir);
    // A runtime candidate must be self-describing at the native boundary. Carry unchanged signed
    // helpers from the packaged baseline instead of relying on guest-side inference/merging, then
    // bind build-info.json to the exact bytes in this payload.
    if (!shouldRunManagedDesktopTarget('build-screen-capture-helper', changedFiles)) {
      const payloadBinDir = path.join(unpackedDir, 'dist-electron', 'desktop-app', 'bin');
      const reusableBundle = tryReuseManagedMacBundle({ allowDirtyWorkingTree: true });
      const findSignedNativeHelperRuntimeRoot = appPath =>
        [
          path.join(appPath, 'Contents', 'Resources', 'app.asar.unpacked'),
          path.join(appPath, 'Contents', 'Resources', 'app'),
        ].find(candidate => {
          const helperBinary = path.join(
            candidate,
            'dist-electron',
            'desktop-app',
            'bin',
            'screen-capture-helper'
          );
          const helperApp = path.join(
            candidate,
            'dist-electron',
            'desktop-app',
            'bin',
            'screen-capture-helper.app'
          );
          return fs.existsSync(helperBinary) && hasStableManagedMacTccSignature(helperApp);
        });
      const reusableBundleRuntimeRoot = reusableBundle
        ? findSignedNativeHelperRuntimeRoot(reusableBundle.appPath)
        : null;
      // A public-API-only committed-source rollout has no packaged desktop bundle. Do not let it
      // poison the next runtime delta: when the deploy is running inside the managed Tart guest,
      // the canonical production install is the authoritative signed native-helper baseline.
      const tartGuestAgentPaths = [
        '/opt/homebrew/bin/tart-guest-agent',
        '/usr/local/bin/tart-guest-agent',
      ];
      const canonicalGuestAppPath = '/Applications/Aglit AI.app';
      const canonicalGuestRuntimeRoot = tartGuestAgentPaths.some(agentPath =>
        fs.existsSync(agentPath)
      )
        ? findSignedNativeHelperRuntimeRoot(canonicalGuestAppPath)
        : null;
      const baselineRuntimeRoot = reusableBundleRuntimeRoot ?? canonicalGuestRuntimeRoot;
      if (!reusableBundleRuntimeRoot && canonicalGuestRuntimeRoot) {
        log(
          'Using the managed guest canonical production install as the signed native-helper baseline.'
        );
      }
      if (!baselineRuntimeRoot) {
        throw new Error(
          'Managed macOS runtime delta requires a packaged native-helper baseline; refusing an incomplete candidate.'
        );
      }
      fs.mkdirSync(payloadBinDir, { recursive: true });
      for (const entryName of ['screen-capture-helper', 'screen-capture-helper.app']) {
        const sourcePath = path.join(
          baselineRuntimeRoot,
          'dist-electron',
          'desktop-app',
          'bin',
          entryName
        );
        const destinationPath = path.join(payloadBinDir, entryName);
        fs.rmSync(destinationPath, { recursive: true, force: true });
        fs.cpSync(sourcePath, destinationPath, { recursive: true });
      }
      const buildInfoPath = path.join(
        unpackedDir,
        'dist-electron',
        'desktop-app',
        'build-info.json'
      );
      const buildInfo = JSON.parse(fs.readFileSync(buildInfoPath, 'utf8'));
      const requiredNativeArtifacts = [
        path.join('bin', 'screen-capture-helper'),
        path.join('bin', 'screen-capture-helper.app', 'Contents', 'MacOS', 'screen-capture-helper'),
      ];
      const requiredSet = new Set(requiredNativeArtifacts);
      const files = Array.isArray(buildInfo.files)
        ? buildInfo.files.filter(entry => !requiredSet.has(entry?.path))
        : [];
      for (const relativePath of requiredNativeArtifacts) {
        const artifactPath = path.join(unpackedDir, 'dist-electron', 'desktop-app', relativePath);
        files.push({
          path: relativePath,
          sha256: computeFileSha256(artifactPath),
          bytes: fs.statSync(artifactPath).size,
        });
      }
      buildInfo.files = files.sort((left, right) => left.path.localeCompare(right.path));
      fs.writeFileSync(buildInfoPath, `${JSON.stringify(buildInfo, null, 2)}\n`, 'utf8');
    }
    // Runtime-only rollout must update provider binaries as well as bundled JS.
    copyManagedMacUnpackedRootNodeModules(unpackedDir);
    validateManagedMacUnpackedRootNodeModules(unpackedDir);
    syncManagedWorkspaceResources(resourcesDir, {
      changedFiles,
      preserveUnchanged: true,
    });
    syncManagedActionToolsResources(resourcesDir);
    syncManagedWebAuthnResources(resourcesDir);
    success(
      `Prepared managed macOS runtime delta in ${((Date.now() - startedAt) / 1000).toFixed(1)}s`
    );
    const sealedApp = sealManagedMacRuntimeDeltaOnDeployer(MANAGED_FAST_MAC_RUNTIME_APP_PATH);
    if (sealedApp) {
      log(
        'Sealed managed macOS runtime delta with Developer ID on the deployer; guests will not re-sign.'
      );
      return {
        sourceApp: sealedApp,
        mode: 'fast-patch',
        patchMode: 'unpacked-runtime-only',
        signedForStableTcc: true,
        extraArgs: ['--unpacked-runtime-only', '--no-sign'],
      };
    }
    return {
      sourceApp: MANAGED_FAST_MAC_RUNTIME_APP_PATH,
      mode: 'fast-patch',
      patchMode: 'unpacked-runtime-only',
      extraArgs: ['--unpacked-runtime-only', '--sign-identity', MANAGED_MAC_TCC_SIGN_IDENTITY],
    };
  } else {
    log('Packaging a coherent staged full bundle for managed macOS fast rollout.');
  }
  const startedAt = Date.now();
  const managedBundle = await packageManagedMacBundle({
    changedFiles,
    reuseManagedFastPathArtifacts: !forceRebuild,
  });
  success(
    `Prepared managed macOS staged full-bundle payload in ${((Date.now() - startedAt) / 1000).toFixed(1)}s`
  );

  return {
    sourceApp: managedBundle.appPath,
    mode: 'full',
    patchMode: 'full-bundle',
    extraArgs: managedBundle.signedForStableTcc ? ['--no-sign'] : [],
  };
}

function resolveManagedWindowsFastResourcesDir({ required = true } = {}) {
  const candidates = [
    MANAGED_FAST_WINDOWS_RESOURCES_DIR,
    path.join(getReleaseDir(), 'win-unpacked', 'resources'),
  ];
  const seededCandidate = candidates.find(candidate => {
    return (
      fs.existsSync(path.join(candidate, 'app.asar')) ||
      fs.existsSync(path.join(candidate, 'app', 'package.json'))
    );
  });
  if (!seededCandidate) {
    if (!required) {
      return null;
    }
    throw new Error(
      'Managed Windows fast path requires a seeded resources baseline at ' +
        `${MANAGED_FAST_WINDOWS_RESOURCES_DIR} or release/win-unpacked/resources.`
    );
  }

  if (path.resolve(seededCandidate) !== path.resolve(MANAGED_FAST_WINDOWS_RESOURCES_DIR)) {
    fs.rmSync(MANAGED_FAST_WINDOWS_RESOURCES_DIR, { recursive: true, force: true });
    fs.mkdirSync(path.dirname(MANAGED_FAST_WINDOWS_RESOURCES_DIR), { recursive: true });
    fs.cpSync(seededCandidate, MANAGED_FAST_WINDOWS_RESOURCES_DIR, { recursive: true });
  }

  return MANAGED_FAST_WINDOWS_RESOURCES_DIR;
}

function isManagedWindowsBundleBootstrapCapable(resourcesDir) {
  try {
    const appAsarPath = path.join(resourcesDir, 'app.asar');
    if (fs.existsSync(appAsarPath)) {
      const packageJson = JSON.parse(getAsar().extractFile(appAsarPath, 'package.json'));
      const mainEntry = normalizeOptionalString(packageJson?.main);
      return (
        mainEntry === 'electron-bootstrap.js' ||
        mainEntry.startsWith('../app.asar.unpacked/dist-electron/')
      );
    }
    const appDirPackageJsonPath = path.join(resourcesDir, 'app', 'package.json');
    if (fs.existsSync(appDirPackageJsonPath)) {
      const packageJson = JSON.parse(fs.readFileSync(appDirPackageJsonPath, 'utf8'));
      const mainEntry = normalizeOptionalString(packageJson?.main);
      return (
        mainEntry === 'electron-bootstrap.js' ||
        mainEntry.startsWith('../app.asar.unpacked/dist-electron/') ||
        mainEntry.startsWith('dist-electron/')
      );
    }
    return false;
  } catch (error) {
    log(`⚠️ Unable to inspect managed Windows bootstrap entrypoint: ${error.message}`);
    return false;
  }
}

async function ensureManagedWindowsBootstrapAsar(resourcesDir) {
  const appAsarPath = path.join(resourcesDir, 'app.asar');
  if (!fs.existsSync(appAsarPath)) {
    return false;
  }
  if (isManagedWindowsBundleBootstrapCapable(resourcesDir)) {
    return false;
  }

  const bootstrapSourcePath = path.join(DESKTOP_APP_DIR, 'electron-bootstrap.js');
  if (!fs.existsSync(bootstrapSourcePath)) {
    throw new Error(`Managed Windows bootstrap source is missing: ${bootstrapSourcePath}`);
  }

  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-managed-win-bootstrap-'));
  const packageDir = path.join(tempRoot, 'package');
  const nextAsarPath = path.join(tempRoot, 'app.asar');
  const backupPath = `${appAsarPath}.bak-pre-bootstrap`;
  try {
    log('Patching managed Windows seed app.asar to bootstrap from app.asar.unpacked...');
    fs.mkdirSync(packageDir, { recursive: true });
    const packageJson = JSON.parse(getAsar().extractFile(appAsarPath, 'package.json'));
    packageJson.main = 'electron-bootstrap.js';
    const packageJsonPath = path.join(packageDir, 'package.json');
    fs.writeFileSync(packageJsonPath, JSON.stringify(packageJson, null, 2) + '\n');
    fs.copyFileSync(bootstrapSourcePath, path.join(packageDir, 'electron-bootstrap.js'));
    const desktopUiDist = path.join(DESKTOP_APP_DIR, 'dist');
    if (fs.existsSync(desktopUiDist)) {
      fs.cpSync(desktopUiDist, path.join(packageDir, 'dist'), { recursive: true });
    }
    await getAsar().createPackage(packageDir, nextAsarPath);
    fs.rmSync(backupPath, { force: true });
    fs.renameSync(appAsarPath, backupPath);
    fs.renameSync(nextAsarPath, appAsarPath);
    log(`Patched managed Windows seed bootstrap asar: ${appAsarPath}`);
    return true;
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
}

function resolveInstalledPackageDirFromPaths(packageName, fromDirs) {
  for (const fromDir of fromDirs) {
    try {
      const packageJsonPath = require.resolve(`${packageName}/package.json`, {
        paths: [fromDir],
      });
      return path.dirname(packageJsonPath);
    } catch {
      const directPackageDir = path.join(fromDir, 'node_modules', ...packageName.split('/'));
      const directPackageJsonPath = path.join(directPackageDir, 'package.json');
      if (fs.existsSync(directPackageJsonPath)) {
        return directPackageDir;
      }

      try {
        const realFromDir = fs.realpathSync.native(fromDir);
        const realPackageDir = path.join(realFromDir, 'node_modules', ...packageName.split('/'));
        const realPackageJsonPath = path.join(realPackageDir, 'package.json');
        if (fs.existsSync(realPackageJsonPath)) {
          return realPackageDir;
        }
      } catch {
        // Try the next search root.
      }
    }
  }
  return null;
}

function resolveOptionalDependencySpecFromInstalledPackages(packageName, fromDirs) {
  const visitedPackageJsonPaths = new Set();
  const stack = [];

  for (const fromDir of fromDirs) {
    const nodeModulesRoot = path.join(fromDir, 'node_modules');
    if (fs.existsSync(nodeModulesRoot)) {
      stack.push(nodeModulesRoot);
    }
  }

  while (stack.length > 0) {
    const current = stack.pop();
    let entries;
    try {
      entries = fs.readdirSync(current, { withFileTypes: true });
    } catch {
      continue;
    }

    for (const entry of entries) {
      const entryPath = path.join(current, entry.name);
      if (!entry.isDirectory()) {
        continue;
      }
      if (entry.name.startsWith('.')) {
        continue;
      }
      if (entry.name.startsWith('@')) {
        stack.push(entryPath);
        continue;
      }

      const packageJsonPath = path.join(entryPath, 'package.json');
      if (visitedPackageJsonPaths.has(packageJsonPath) || !fs.existsSync(packageJsonPath)) {
        continue;
      }
      visitedPackageJsonPaths.add(packageJsonPath);
      try {
        const parsed = JSON.parse(fs.readFileSync(packageJsonPath, 'utf8'));
        const optionalDeps =
          parsed.optionalDependencies && typeof parsed.optionalDependencies === 'object'
            ? parsed.optionalDependencies
            : null;
        const spec = optionalDeps?.[packageName];
        if (typeof spec === 'string' && spec.trim()) {
          return spec.trim();
        }
      } catch {
        // Try the next installed package.
      }
    }
  }

  return null;
}

function materializeNpmPackageFromSpec({ packageName, spec, tempRoots }) {
  const npmTarget = (() => {
    if (spec.startsWith('npm:')) {
      return spec.slice('npm:'.length);
    }
    if (
      spec.startsWith('file:') ||
      spec.startsWith('link:') ||
      spec.startsWith('workspace:') ||
      spec.startsWith('git+') ||
      spec.includes('://') ||
      spec === packageName ||
      spec.startsWith(`${packageName}@`)
    ) {
      return spec;
    }
    return `${packageName}@${spec}`;
  })();
  if (!npmTarget) {
    throw new Error(`Cannot materialize ${packageName}: empty npm spec`);
  }

  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-runtime-package-'));
  tempRoots.push(tempRoot);
  const npm = nativePackageManager('npm');
  const packResult = spawnSync(npm.executable, [...npm.args, 'pack', npmTarget, '--pack-destination', tempRoot], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  if (packResult.status !== 0) {
    throw new Error(
      `Failed to download runtime package ${packageName} (${npmTarget}):\n${packResult.error?.message || packResult.stderr || packResult.stdout}`
    );
  }

  const tarballName = packResult.stdout
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(Boolean)
    .pop();
  if (!tarballName) {
    throw new Error(`npm pack did not report a tarball for ${packageName} (${npmTarget})`);
  }

  const tarballPath = path.isAbsolute(tarballName) ? tarballName : path.join(tempRoot, tarballName);
  if (!fs.existsSync(tarballPath)) {
    throw new Error(`Downloaded runtime package tarball not found: ${tarballPath}`);
  }

  const extractDir = path.join(tempRoot, 'package');
  fs.mkdirSync(extractDir, { recursive: true });
  const tarResult = spawnSync(
    resolveTarExecutable(),
    ['-xzf', tarballPath, '-C', extractDir, '--strip-components', '1'],
    {
      cwd: REPO_ROOT,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    }
  );
  if (tarResult.status !== 0) {
    throw new Error(
      `Failed to extract runtime package ${packageName} (${npmTarget}):\n${tarResult.stderr || tarResult.stdout}`
    );
  }
  return extractDir;
}

function resolveRuntimePackageSourceDir({ packageName, searchRoots, tempRoots }) {
  // Package-local node_modules may outlive a hoisted dependency upgrade. Choose a
  // source satisfying the app manifest, rather than accepting the first stale copy.
  const manifest = readPackageJsonFromDir(DESKTOP_APP_DIR);
  let requiredSpec =
    manifest?.dependencies?.[packageName] || manifest?.optionalDependencies?.[packageName];
  let downloadSpec;
  if (packageName.startsWith('@openai/codex-')) {
    const codexSource = resolveRuntimePackageSourceDir({
      packageName: '@openai/codex',
      searchRoots,
      tempRoots,
    });
    downloadSpec =
      codexSource && readPackageJsonFromDir(codexSource)?.optionalDependencies?.[packageName];
    requiredSpec =
      typeof downloadSpec === 'string'
        ? downloadSpec.slice(downloadSpec.lastIndexOf('@') + 1)
        : undefined;
  }
  const semver = require('semver');
  const range = typeof requiredSpec === 'string' ? semver.validRange(requiredSpec) : null;
  for (const root of searchRoots) {
    const installed = resolveInstalledPackageDirFromPaths(packageName, [root]);
    if (
      installed &&
      (!range || semver.satisfies(readPackageJsonFromDir(installed)?.version || '', range))
    ) {
      return installed;
    }
  }
  const spec =
    downloadSpec ||
    (range
      ? requiredSpec
      : resolveOptionalDependencySpecFromInstalledPackages(packageName, searchRoots));
  if (!spec) return null;
  log(`Downloading required runtime package ${packageName} (${spec})...`);
  const source = materializeNpmPackageFromSpec({ packageName, spec, tempRoots });
  if (range && !semver.satisfies(readPackageJsonFromDir(source)?.version || '', range)) {
    throw new Error(
      `Runtime package ${packageName} does not satisfy app requirement ${requiredSpec}.`
    );
  }
  return source;
}

function copyPackageToNodeModules({ packageName, sourceDir, nodeModulesRoot, filter = undefined }) {
  const targetDir = path.join(nodeModulesRoot, ...packageName.split('/'));
  fs.rmSync(targetDir, { recursive: true, force: true });
  fs.mkdirSync(path.dirname(targetDir), { recursive: true });
  fs.cpSync(sourceDir, targetDir, {
    recursive: true,
    dereference: true,
    force: true,
    errorOnExist: false,
    filter,
  });
}

function readPackageJsonFromDir(packageDir) {
  try {
    return JSON.parse(fs.readFileSync(path.join(packageDir, 'package.json'), 'utf8'));
  } catch {
    return null;
  }
}

function packageJsonAllowsTarget(value, targetValue) {
  if (!Array.isArray(value) || value.length === 0) {
    return true;
  }
  const entries = value.map(entry => normalizeOptionalString(entry)).filter(Boolean);
  if (entries.length === 0) {
    return true;
  }
  const denied = entries.some(entry => entry === `!${targetValue}`);
  if (denied) {
    return false;
  }
  const positiveEntries = entries.filter(entry => !entry.startsWith('!'));
  return positiveEntries.length === 0 || positiveEntries.includes(targetValue);
}

function isPackageCompatibleWithTarget(packageDir, { targetPlatform, targetArch }) {
  const packageJson = readPackageJsonFromDir(packageDir);
  if (!packageJson) {
    return true;
  }
  return (
    packageJsonAllowsTarget(packageJson.os, targetPlatform) &&
    packageJsonAllowsTarget(packageJson.cpu, targetArch)
  );
}

function copyManagedWindowsElectronRuntimeNodeModules(runtimeRootDir) {
  const nodeModulesRoot = path.join(runtimeRootDir, 'node_modules');
  const searchRoots = [DESKTOP_APP_DIR, REPO_ROOT];
  const tempRoots = [];
  const closure = collectProviderRuntimeDependencyClosure({
    nodeModulesRoot: path.join(DESKTOP_APP_DIR, 'node_modules'),
    entryPackages: MANAGED_WINDOWS_ELECTRON_RUNTIME_ENTRY_PACKAGES,
    targetPlatform: 'win32',
    targetArch: 'x64',
  });
  const packagesToCopy = Array.from(
    new Set([
      ...MANAGED_WINDOWS_ELECTRON_RUNTIME_ENTRY_PACKAGES,
      ...closure.packages,
      '@aglit-ai/types',
      'debug',
    ])
  );
  const installedPackages = new Map();
  const missingRequired = [];

  try {
    for (const packageName of packagesToCopy) {
      const sourceDir = resolveRuntimePackageSourceDir({
        packageName,
        searchRoots,
        tempRoots,
      });
      if (!sourceDir) {
        continue;
      }
      installedPackages.set(packageName, sourceDir);
    }

    for (const packageName of MANAGED_WINDOWS_ELECTRON_RUNTIME_ENTRY_PACKAGES) {
      if (!installedPackages.has(packageName)) {
        missingRequired.push(packageName);
      }
    }

    if (missingRequired.length > 0) {
      throw new Error(
        `Managed Windows runtime dependency copy missing required package(s): ${missingRequired.join(', ')}`
      );
    }

    fs.rmSync(nodeModulesRoot, { recursive: true, force: true });
    for (const [packageName, sourceDir] of Array.from(installedPackages.entries()).sort((a, b) =>
      a[0].localeCompare(b[0])
    )) {
      copyPackageToNodeModules({
        packageName,
        sourceDir,
        nodeModulesRoot,
      });
    }
    ensureStagedCloudflaredBinary({
      stagingNodeModulesRoot: nodeModulesRoot,
      targetPlatform: 'win32',
    });
    log(
      `Copied ${installedPackages.size} managed Windows Electron runtime package(s) into unpacked runtime node_modules.`
    );
  } finally {
    for (const tempRoot of tempRoots) {
      fs.rmSync(tempRoot, { recursive: true, force: true });
    }
  }
}

function validateManagedWindowsElectronRuntimeNodeModules(runtimeRootDir) {
  const nodeModulesRoot = path.join(runtimeRootDir, 'node_modules');
  const missing = MANAGED_WINDOWS_REQUIRED_ELECTRON_RUNTIME_FILES.filter(relativePath => {
    return !fs.existsSync(path.join(nodeModulesRoot, relativePath));
  });
  if (missing.length > 0) {
    throw new Error(
      `Managed Windows seeded runtime is missing required native package files:\n${missing.join('\n')}`
    );
  }
}

function copyManagedWindowsWorkspaceRuntimePackages(
  runtimeRootDir,
  { includeDependencies = true } = {}
) {
  const nodeModulesRoot = path.join(runtimeRootDir, 'node_modules');
  if (includeDependencies) {
    const closure = collectProviderRuntimeDependencyClosure({
      nodeModulesRoot: path.join(DESKTOP_APP_DIR, 'node_modules'),
      entryPackages: Array.from(MANAGED_WINDOWS_LOCAL_RUNTIME_PACKAGE_DIRS.keys()),
      targetPlatform: 'win32',
      targetArch: 'x64',
    });
    if (closure.missing.length > 0) {
      throw new Error(`Managed Windows SDK dependencies missing: ${closure.missing.join(', ')}`);
    }
    for (const dependency of closure.resolved) {
      if (MANAGED_WINDOWS_LOCAL_RUNTIME_PACKAGE_DIRS.has(dependency.name)) continue;
      copyPackageToNodeModules({
        packageName: dependency.name,
        sourceDir: dependency.packageDir,
        nodeModulesRoot,
      });
    }
  }
  const copiedPackages = [];
  for (const [packageName, sourceDir] of MANAGED_WINDOWS_LOCAL_RUNTIME_PACKAGE_DIRS.entries()) {
    const packageJsonPath = path.join(sourceDir, 'package.json');
    const distDir = path.join(sourceDir, 'dist');
    if (!fs.existsSync(packageJsonPath)) {
      throw new Error(
        `Managed Windows workspace runtime package is missing package.json: ${packageJsonPath}`
      );
    }
    if (!fs.existsSync(distDir)) {
      throw new Error(
        `Managed Windows workspace runtime package is missing dist output: ${distDir}`
      );
    }
    copyPackageToNodeModules({
      packageName,
      sourceDir,
      nodeModulesRoot,
    });
    // Workspace packages are copied from the macOS checkout, where their nested
    // node_modules may contain host-native optional dependencies (for example
    // @esbuild/darwin-arm64). The dependency closure above already stages the
    // target packages at the payload root, so nested build-host dependencies
    // must not ride along in a Windows runtime delta.
    fs.rmSync(path.join(nodeModulesRoot, packageName, 'node_modules'), {
      recursive: true,
      force: true,
    });
    copiedPackages.push(packageName);
  }
  // This portable SDK must load from the isolated payload, without build-host dependencies.
  execFileSync(
    process.execPath,
    [
      '-e',
      "const sdk = require(process.argv[1]); if (typeof sdk.createLocalHttpClient !== 'function') process.exit(1)",
      path.join(nodeModulesRoot, '@aglit-ai', 'sdk'),
    ],
    {
      cwd: runtimeRootDir,
      stdio: 'pipe',
      // A dependency-pruned delta is intentionally merged over the guest's
      // existing runtime. Validate the copied workspace package against the
      // deployer's complete dependency set without putting that unchanged
      // closure back into the transmitted archive.
      env: includeDependencies
        ? process.env
        : {
            ...process.env,
            NODE_PATH: [
              path.join(DESKTOP_APP_DIR, 'node_modules'),
              path.join(REPO_ROOT, 'node_modules'),
              normalizeOptionalString(process.env.NODE_PATH),
            ]
              .filter(Boolean)
              .join(path.delimiter),
          },
    }
  );
  if (copiedPackages.length > 0) {
    log(
      `Seeded ${copiedPackages.length} managed Windows workspace runtime package(s): ${copiedPackages.join(', ')}`
    );
  }
}

function copyManagedWindowsUnpackedRootNodeModules(unpackedRootDir) {
  const nodeModulesRoot = path.join(unpackedRootDir, 'node_modules');
  const searchRoots = [DESKTOP_APP_DIR, REPO_ROOT];
  const tempRoots = [];
  const closure = collectProviderRuntimeDependencyClosure({
    nodeModulesRoot: path.join(DESKTOP_APP_DIR, 'node_modules'),
    entryPackages: MANAGED_WINDOWS_UNPACKED_ROOT_ENTRY_PACKAGES,
    targetPlatform: 'win32',
    targetArch: 'x64',
  });
  const packagesToCopy = Array.from(
    new Set([...MANAGED_WINDOWS_UNPACKED_ROOT_ENTRY_PACKAGES, ...closure.packages])
  );
  const installedPackages = new Map();
  const missingRequired = [];

  try {
    fs.mkdirSync(unpackedRootDir, { recursive: true });
    fs.copyFileSync(
      path.join(DESKTOP_APP_DIR, 'package.json'),
      path.join(unpackedRootDir, 'package.json')
    );

    for (const packageName of packagesToCopy) {
      if (MANAGED_WINDOWS_UNPACKED_ROOT_EXCLUDED_PACKAGES.has(packageName)) {
        continue;
      }
      const sourceDir = resolveRuntimePackageSourceDir({
        packageName,
        searchRoots,
        tempRoots,
      });
      if (!sourceDir) {
        continue;
      }
      if (
        !isPackageCompatibleWithTarget(sourceDir, {
          targetPlatform: 'win32',
          targetArch: 'x64',
        })
      ) {
        continue;
      }
      installedPackages.set(packageName, sourceDir);
    }

    for (const packageName of MANAGED_WINDOWS_UNPACKED_ROOT_ENTRY_PACKAGES) {
      if (!installedPackages.has(packageName)) {
        missingRequired.push(packageName);
      }
    }

    if (missingRequired.length > 0) {
      throw new Error(
        `Managed Windows unpacked root dependency copy missing required package(s): ${missingRequired.join(', ')}`
      );
    }

    fs.rmSync(nodeModulesRoot, { recursive: true, force: true });
    for (const [packageName, sourceDir] of Array.from(installedPackages.entries()).sort((a, b) =>
      a[0].localeCompare(b[0])
    )) {
      copyPackageToNodeModules({
        packageName,
        sourceDir,
        nodeModulesRoot,
        filter: sourcePath => {
          const relativePath = path.relative(sourceDir, sourcePath).split(path.sep).join('/');
          return (
            !relativePath.startsWith('node_modules/fsevents/') &&
            relativePath !== 'node_modules/fsevents'
          );
        },
      });
    }
  } finally {
    for (const tempRoot of tempRoots) {
      fs.rmSync(tempRoot, { recursive: true, force: true });
    }
  }
  log(
    `Copied ${installedPackages.size} managed Windows unpacked root package(s) into app.asar.unpacked/node_modules.`
  );
}

// CLI upgrades are independent of Electron/native addon repair and must reach
// every target, including guests that missed an earlier dependency rollout.
function stageManagedWindowsCodexRuntime(unpackedRootDir) {
  const semver = require('semver');
  const nodeModulesRoot = path.join(unpackedRootDir, 'node_modules');
  const searchRoots = [DESKTOP_APP_DIR, REPO_ROOT];
  const tempRoots = [];
  try {
    fs.mkdirSync(unpackedRootDir, { recursive: true });
    fs.copyFileSync(
      path.join(DESKTOP_APP_DIR, 'package.json'),
      path.join(unpackedRootDir, 'package.json')
    );
    for (const packageName of ['@openai/codex', MANAGED_WINDOWS_CODEX_NATIVE_PACKAGE]) {
      const sourceDir = resolveRuntimePackageSourceDir({ packageName, searchRoots, tempRoots });
      if (
        !sourceDir ||
        !isPackageCompatibleWithTarget(sourceDir, { targetPlatform: 'win32', targetArch: 'x64' })
      ) {
        throw new Error(`Missing compatible managed Windows Codex package: ${packageName}`);
      }
      copyPackageToNodeModules({ packageName, sourceDir, nodeModulesRoot });
    }
    const cliRoot = path.join(nodeModulesRoot, '@openai', 'codex');
    const cli = JSON.parse(fs.readFileSync(path.join(cliRoot, 'package.json'), 'utf8'));
    const required = JSON.parse(fs.readFileSync(path.join(DESKTOP_APP_DIR, 'package.json'), 'utf8'))
      .dependencies['@openai/codex'];
    const native = JSON.parse(
      fs.readFileSync(
        path.join(nodeModulesRoot, MANAGED_WINDOWS_CODEX_NATIVE_PACKAGE, 'package.json'),
        'utf8'
      )
    );
    const nativeSpec = cli.optionalDependencies?.[MANAGED_WINDOWS_CODEX_NATIVE_PACKAGE];
    const nativeVersion = typeof nativeSpec === 'string' ? nativeSpec.split('@').pop() : null;
    if (
      !semver.satisfies(cli.version, required) ||
      native.version !== nativeVersion ||
      !fs.existsSync(path.join(cliRoot, 'bin', 'codex.js')) ||
      !hasAnyRelativePath(nodeModulesRoot, MANAGED_WINDOWS_CODEX_NATIVE_BINARY_CANDIDATE_FILES)
    ) {
      throw new Error(
        'Managed Windows Codex delta has mismatched versions or missing executables.'
      );
    }
    log(
      `Staged managed Windows Codex ${cli.version} and matching native package without Electron/native addon repair.`
    );
  } finally {
    for (const tempRoot of tempRoots) fs.rmSync(tempRoot, { recursive: true, force: true });
  }
}

function shouldIncludeManagedWindowsUnpackedRootNodeModules(changedFiles) {
  if (process.env.AGLIT_MANAGED_WINDOWS_SKIP_REPAIR_ARCHIVE === '1') {
    return false;
  }
  if (process.env.AGLIT_MANAGED_WINDOWS_INCLUDE_UNPACKED_ROOT_NODE_MODULES === '1') {
    return true;
  }
  if (!Array.isArray(changedFiles)) {
    return true;
  }
  return changedFiles.some(filePath => {
    const normalized = normalizeOptionalString(filePath);
    return (
      normalized === 'pnpm-lock.yaml' ||
      normalized === 'package.json' ||
      normalized === 'packages/desktop-app/package.json'
    );
  });
}

function shouldIncludeManagedWindowsWorkspaceRuntimePackages(changedFiles) {
  if (process.env.AGLIT_MANAGED_WINDOWS_INCLUDE_WORKSPACE_RUNTIME_PACKAGES === '1') {
    return true;
  }
  if (!Array.isArray(changedFiles)) {
    return true;
  }
  return changedFiles.some(filePath => {
    const normalized = normalizeOptionalString(filePath);
    return (
      normalized === 'pnpm-lock.yaml' ||
      normalized === 'package.json' ||
      normalized === 'packages/desktop-app/package.json' ||
      normalized.startsWith('packages/sdk/') ||
      normalized.startsWith('packages/types/')
    );
  });
}

function shouldIncludeManagedWindowsWorkspaceRuntimeDependencies(changedFiles) {
  if (!Array.isArray(changedFiles)) {
    return true;
  }
  return changedFiles.some(filePath => {
    const normalized = normalizeOptionalString(filePath);
    return (
      normalized === 'pnpm-lock.yaml' ||
      normalized === 'package.json' ||
      normalized === 'packages/desktop-app/package.json' ||
      normalized === 'packages/sdk/package.json' ||
      normalized === 'packages/types/package.json'
    );
  });
}

function copyManagedWindowsRuntimeRepairPackages(unpackedRootDir) {
  const nodeModulesRoot = path.join(unpackedRootDir, 'dist-electron', 'runtime', 'node_modules');
  const searchRoots = [DESKTOP_APP_DIR, REPO_ROOT];
  const tempRoots = [];
  const copiedPackages = [];

  try {
    fs.mkdirSync(nodeModulesRoot, { recursive: true });
    for (const packageName of MANAGED_WINDOWS_RUNTIME_REPAIR_PACKAGES) {
      if (
        process.platform !== 'win32' &&
        MANAGED_WINDOWS_HOST_NATIVE_RUNTIME_REPAIR_PACKAGES.has(packageName)
      ) {
        throw new Error(
          `Managed Windows runtime repair package ${packageName} must be staged on a Windows build host. ` +
            'Run the managed Windows deploy from a trusted Windows build machine so host-native binaries are win32-x64.'
        );
      }
      const sourceDir = resolveRuntimePackageSourceDir({
        packageName,
        searchRoots,
        tempRoots,
      });
      if (!sourceDir) {
        throw new Error(`Managed Windows runtime repair missing package: ${packageName}`);
      }
      copyPackageToNodeModules({
        packageName,
        sourceDir,
        nodeModulesRoot,
      });
      copiedPackages.push(packageName);
    }
  } finally {
    for (const tempRoot of tempRoots) {
      fs.rmSync(tempRoot, { recursive: true, force: true });
    }
  }

  log(`Prepared managed Windows runtime repair package(s): ${copiedPackages.join(', ')}`);
}

function createManagedWindowsRootNodeModulesRepairArchive({ changedFiles } = {}) {
  const includeRootNodeModules = shouldIncludeManagedWindowsUnpackedRootNodeModules(changedFiles);
  const includeRuntimeRepair = process.platform !== 'win32' && includeRootNodeModules;
  if (!includeRootNodeModules && !includeRuntimeRepair) {
    fs.rmSync(MANAGED_FAST_WINDOWS_REPAIR_ARCHIVE_PATH, { force: true });
    fs.rmSync(MANAGED_FAST_WINDOWS_REPAIR_STAGE_DIR, { recursive: true, force: true });
    return null;
  }
  if (includeRootNodeModules && !includeRuntimeRepair) {
    fs.rmSync(MANAGED_FAST_WINDOWS_REPAIR_ARCHIVE_PATH, { force: true });
    fs.rmSync(MANAGED_FAST_WINDOWS_REPAIR_STAGE_DIR, { recursive: true, force: true });
    return null;
  }
  fs.rmSync(MANAGED_FAST_WINDOWS_REPAIR_STAGE_DIR, { recursive: true, force: true });
  const unpackedRootDir = path.join(MANAGED_FAST_WINDOWS_REPAIR_STAGE_DIR, 'app.asar.unpacked');
  fs.mkdirSync(unpackedRootDir, { recursive: true });
  copyManagedWindowsUnpackedRootNodeModules(unpackedRootDir);
  if (includeRuntimeRepair) {
    copyManagedWindowsRuntimeRepairPackages(unpackedRootDir);
  }
  validateManagedWindowsUnpackedRootNodeModules(unpackedRootDir);
  assertManagedWindowsPayloadHasNoNonWindowsNativeFiles(MANAGED_FAST_WINDOWS_REPAIR_STAGE_DIR);
  createTarArchive({
    sourceDir: MANAGED_FAST_WINDOWS_REPAIR_STAGE_DIR,
    archivePath: MANAGED_FAST_WINDOWS_REPAIR_ARCHIVE_PATH,
    gzip: true,
  });
  log(`Prepared managed Windows repair payload: ${MANAGED_FAST_WINDOWS_REPAIR_ARCHIVE_PATH}`);
  return MANAGED_FAST_WINDOWS_REPAIR_ARCHIVE_PATH;
}

function validateManagedWindowsUnpackedRootNodeModules(unpackedRootDir) {
  const nodeModulesRoot = path.join(unpackedRootDir, 'node_modules');
  const missingRoot = MANAGED_WINDOWS_REQUIRED_UNPACKED_ROOT_FILES.filter(relativePath => {
    return !fs.existsSync(path.join(unpackedRootDir, relativePath));
  });
  const missingNodeModules = MANAGED_WINDOWS_REQUIRED_UNPACKED_ROOT_NODE_MODULE_FILES.filter(
    relativePath => {
      return !fs.existsSync(path.join(nodeModulesRoot, relativePath));
    }
  );
  const missing = [
    ...missingRoot,
    ...missingNodeModules.map(relativePath => path.join('node_modules', relativePath)),
  ];
  if (!hasAnyRelativePath(nodeModulesRoot, MANAGED_WINDOWS_CODEX_NATIVE_BINARY_CANDIDATE_FILES)) {
    missing.push(
      `node_modules/${MANAGED_WINDOWS_CODEX_NATIVE_BINARY_CANDIDATE_FILES.join(' or node_modules/')}`
    );
  }
  if (missing.length > 0) {
    throw new Error(
      `Managed Windows unpacked root node_modules is incomplete in the deployment payload:\n${missing.join('\n')}`
    );
  }
}

function validateManagedMacSdkPackage(sdkDir) {
  for (const relative of ['package.json', 'dist/index.js', 'dist/local-http-client.js']) {
    if (!fs.existsSync(path.join(sdkDir, relative))) {
      throw new Error(
        `Managed macOS payload SDK is incomplete: ${path.join(sdkDir, relative)}. Build @aglit-ai/sdk and prepare a fresh runtime delta.`
      );
    }
  }
  const probe = spawnSync(
    process.execPath,
    [
      '-e',
      'const sdk=require(process.argv[1]);process.exit(sdk.LOCAL_SDK_HTTP_PINNED_CONFIG_VERSION===1?0:42)',
      path.join(sdkDir, 'dist', 'index.js'),
    ],
    {
      timeout: 15000,
      killSignal: 'SIGKILL',
      stdio: 'pipe',
      env: {
        ...process.env,
        // The SDK entrypoint is an exact file; dependency lookup here uses the build's
        // installed packages. The candidate's own dependency closure is checked remotely.
        NODE_PATH: [
          path.join(REPO_ROOT, 'node_modules'),
          path.join(DESKTOP_APP_DIR, 'node_modules'),
        ].join(path.delimiter),
      },
    }
  );
  if (probe.status !== 0 || probe.error) {
    throw new Error(
      `Managed macOS payload SDK lacks pinned HTTP config support: ${sdkDir}. Build @aglit-ai/sdk and prepare a fresh runtime delta.`
    );
  }
  const hash = crypto.createHash('sha256');
  const visit = relative => {
    const absolute = path.join(sdkDir, relative);
    if (fs.statSync(absolute).isDirectory()) {
      for (const name of fs.readdirSync(absolute).sort()) visit(path.join(relative, name));
    } else {
      hash.update(relative);
      hash.update('\0');
      hash.update(fs.readFileSync(absolute));
      hash.update('\0');
    }
  };
  visit('package.json');
  visit('dist');
  return hash.digest('hex');
}

function stageManagedMacSdkRuntime(
  unpackedRootDir,
  sdkSourceDir = path.join(REPO_ROOT, 'packages', 'sdk')
) {
  const sourceFingerprint = validateManagedMacSdkPackage(sdkSourceDir);
  const target = path.join(unpackedRootDir, 'node_modules', '@aglit-ai', 'sdk');
  fs.rmSync(target, { recursive: true, force: true });
  fs.mkdirSync(target, { recursive: true });
  fs.copyFileSync(path.join(sdkSourceDir, 'package.json'), path.join(target, 'package.json'));
  fs.cpSync(path.join(sdkSourceDir, 'dist'), path.join(target, 'dist'), { recursive: true });
  if (validateManagedMacSdkPackage(target) !== sourceFingerprint) {
    throw new Error(
      'Managed macOS staged SDK changed during packaging; prepare a fresh runtime delta.'
    );
  }
}

function validatePreparedManagedMacSdkRuntime(
  unpackedRootDir,
  sdkSourceDir = path.join(REPO_ROOT, 'packages', 'sdk')
) {
  const target = path.join(unpackedRootDir, 'node_modules', '@aglit-ai', 'sdk');
  if (validateManagedMacSdkPackage(target) !== validateManagedMacSdkPackage(sdkSourceDir)) {
    throw new Error(
      'Prepared managed macOS runtime delta contains a stale SDK. Prepare a fresh runtime delta before retrying.'
    );
  }
}

function fingerprintManagedMacTypesPackage(packageDir) {
  for (const relative of ['package.json', 'dist/index.js', 'dist/employee-task-delegation.js', 'schema/runtime-api.openapi.yaml']) {
    if (!fs.existsSync(path.join(packageDir, relative))) {
      throw new Error(`Managed macOS types package is incomplete: ${path.join(packageDir, relative)}`);
    }
  }
  const hash = crypto.createHash('sha256');
  const visit = relative => {
    const absolute = path.join(packageDir, relative);
    if (fs.statSync(absolute).isDirectory()) {
      for (const name of fs.readdirSync(absolute).sort()) visit(path.join(relative, name));
    } else {
      hash.update(relative);
      hash.update('\0');
      hash.update(fs.readFileSync(absolute));
      hash.update('\0');
    }
  };
  for (const relative of ['package.json', 'dist', 'schema']) visit(relative);
  return hash.digest('hex');
}

function stageManagedMacTypesRuntime(unpackedRootDir, sourceDir = path.join(REPO_ROOT, 'packages', 'types')) {
  const sourceFingerprint = fingerprintManagedMacTypesPackage(sourceDir);
  const target = path.join(unpackedRootDir, 'node_modules', '@aglit-ai', 'types');
  fs.rmSync(target, { recursive: true, force: true });
  fs.mkdirSync(target, { recursive: true });
  fs.copyFileSync(path.join(sourceDir, 'package.json'), path.join(target, 'package.json'));
  for (const relative of ['dist', 'schema']) {
    fs.cpSync(path.join(sourceDir, relative), path.join(target, relative), { recursive: true });
  }
  if (fingerprintManagedMacTypesPackage(target) !== sourceFingerprint) {
    throw new Error('Managed macOS staged types changed during packaging; prepare a fresh runtime delta.');
  }
}

function validatePreparedManagedMacTypesRuntime(unpackedRootDir, sourceDir = path.join(REPO_ROOT, 'packages', 'types')) {
  const target = path.join(unpackedRootDir, 'node_modules', '@aglit-ai', 'types');
  if (fingerprintManagedMacTypesPackage(target) !== fingerprintManagedMacTypesPackage(sourceDir)) {
    throw new Error('Prepared managed macOS runtime delta contains stale types. Prepare a fresh runtime delta before retrying.');
  }
}

function copyManagedMacUnpackedRootNodeModules(unpackedRootDir) {
  const nodeModulesRoot = path.join(unpackedRootDir, 'node_modules');
  const searchRoots = [DESKTOP_APP_DIR, REPO_ROOT];
  const tempRoots = [];
  const installedPackages = new Map();
  const missingRequired = [];

  try {
    for (const packageName of MANAGED_MAC_UNPACKED_ROOT_ENTRY_PACKAGES) {
      const sourceDir = resolveRuntimePackageSourceDir({
        packageName,
        searchRoots,
        tempRoots,
      });
      if (!sourceDir) {
        missingRequired.push(packageName);
        continue;
      }
      installedPackages.set(packageName, sourceDir);
    }

    if (missingRequired.length > 0) {
      throw new Error(
        `Managed macOS unpacked root dependency copy missing required package(s): ${missingRequired.join(', ')}`
      );
    }

    for (const [packageName, sourceDir] of Array.from(installedPackages.entries()).sort((a, b) =>
      a[0].localeCompare(b[0])
    )) {
      copyPackageToNodeModules({
        packageName,
        sourceDir,
        nodeModulesRoot,
      });
    }
    log(
      `Copied ${installedPackages.size} managed macOS unpacked root package(s) into app.asar.unpacked/node_modules.`
    );
  } finally {
    for (const tempRoot of tempRoots) {
      fs.rmSync(tempRoot, { recursive: true, force: true });
    }
  }
}

function validateManagedMacUnpackedRootNodeModules(unpackedRootDir) {
  const nodeModulesRoot = path.join(unpackedRootDir, 'node_modules');
  const missing = MANAGED_MAC_REQUIRED_UNPACKED_ROOT_FILES.filter(relativePath => {
    return !fs.existsSync(path.join(nodeModulesRoot, relativePath));
  });
  if (!hasAnyRelativePath(nodeModulesRoot, MANAGED_MAC_CODEX_NATIVE_BINARY_CANDIDATE_FILES)) {
    missing.push(MANAGED_MAC_CODEX_NATIVE_BINARY_CANDIDATE_FILES.join(' or '));
  }
  if (missing.length > 0) {
    throw new Error(
      `Managed macOS unpacked root node_modules is incomplete in the deployment payload:\n${missing.join('\n')}`
    );
  }
  const codex = readPackageJsonFromDir(path.join(nodeModulesRoot, '@openai', 'codex'));
  const native = readPackageJsonFromDir(
    path.join(nodeModulesRoot, ...MANAGED_MAC_CODEX_NATIVE_PACKAGE.split('/'))
  );
  const requiredCodex = readPackageJsonFromDir(DESKTOP_APP_DIR)?.dependencies?.['@openai/codex'];
  const nativeSpec = codex?.optionalDependencies?.[MANAGED_MAC_CODEX_NATIVE_PACKAGE];
  const requiredNative =
    typeof nativeSpec === 'string' ? nativeSpec.slice(nativeSpec.lastIndexOf('@') + 1) : '';
  const semver = require('semver');
  if (!requiredCodex || !semver.satisfies(codex?.version || '', requiredCodex)) {
    throw new Error(
      `Managed macOS payload Codex ${codex?.version} does not satisfy ${requiredCodex}.`
    );
  }
  if (!requiredNative || !semver.satisfies(native?.version || '', requiredNative)) {
    throw new Error(
      `Managed macOS payload Codex native ${native?.version} does not satisfy ${requiredNative}.`
    );
  }
}

function copyManagedLinuxUnpackedRootNodeModules(unpackedRootDir) {
  const nodeModulesRoot = path.join(unpackedRootDir, 'node_modules');
  const searchRoots = [DESKTOP_APP_DIR, REPO_ROOT];
  const tempRoots = [];
  const installedPackages = new Map();
  const missingRequired = [];

  try {
    for (const packageName of MANAGED_LINUX_UNPACKED_ROOT_ENTRY_PACKAGES) {
      const sourceDir = resolveRuntimePackageSourceDir({
        packageName,
        searchRoots,
        tempRoots,
      });
      if (!sourceDir) {
        missingRequired.push(packageName);
        continue;
      }
      installedPackages.set(packageName, sourceDir);
    }

    if (missingRequired.length > 0) {
      throw new Error(
        `Managed Linux unpacked root dependency copy missing required package(s): ${missingRequired.join(', ')}`
      );
    }

    for (const [packageName, sourceDir] of Array.from(installedPackages.entries()).sort((a, b) =>
      a[0].localeCompare(b[0])
    )) {
      copyPackageToNodeModules({
        packageName,
        sourceDir,
        nodeModulesRoot,
      });
    }
    log(
      `Copied ${installedPackages.size} managed Linux unpacked root package(s) into app.asar.unpacked/node_modules.`
    );
  } finally {
    for (const tempRoot of tempRoots) {
      fs.rmSync(tempRoot, { recursive: true, force: true });
    }
  }
}

function validateManagedLinuxUnpackedRootNodeModules(unpackedRootDir) {
  const nodeModulesRoot = path.join(unpackedRootDir, 'node_modules');
  const missing = MANAGED_LINUX_REQUIRED_UNPACKED_ROOT_FILES.filter(relativePath => {
    return !fs.existsSync(path.join(nodeModulesRoot, relativePath));
  });
  if (!hasAnyRelativePath(nodeModulesRoot, MANAGED_LINUX_CODEX_NATIVE_BINARY_CANDIDATE_FILES)) {
    missing.push(MANAGED_LINUX_CODEX_NATIVE_BINARY_CANDIDATE_FILES.join(' or '));
  }
  if (missing.length > 0) {
    throw new Error(
      `Managed Linux unpacked root node_modules is incomplete in the deployment payload:\n${missing.join('\n')}`
    );
  }
}

function hasAnyRelativePath(rootDir, relativePaths) {
  return relativePaths.some(relativePath => fs.existsSync(path.join(rootDir, relativePath)));
}

function writeManagedWindowsPayloadManifest({
  stageDir,
  patchMode,
  completeWindowsRuntime,
  requiresExistingWindowsRuntime,
}) {
  const manifestPath = path.join(stageDir, 'managed-windows-payload.json');
  fs.writeFileSync(
    manifestPath,
    JSON.stringify(
      {
        version: 1,
        platform: 'win32',
        arch: 'x64',
        patchMode,
        createdAt: new Date().toISOString(),
        createdOnPlatform: process.platform,
        completeWindowsRuntime,
        requiresExistingWindowsRuntime,
        requiredElectronRuntimeFiles: MANAGED_WINDOWS_REQUIRED_ELECTRON_RUNTIME_FILES,
        requiredUnpackedRootFiles: [
          ...MANAGED_WINDOWS_REQUIRED_UNPACKED_ROOT_FILES,
          ...MANAGED_WINDOWS_REQUIRED_UNPACKED_ROOT_NODE_MODULE_FILES.map(relativePath =>
            path.join('node_modules', relativePath)
          ),
        ],
      },
      null,
      2
    ) + '\n'
  );
}

function installManagedWindowsBootstrapOverride(distElectronDir) {
  const bootstrapSourcePath = path.join(DESKTOP_APP_DIR, 'electron-bootstrap.js');
  const overridePath = path.join(distElectronDir, 'desktop-app', 'electron', 'main.real.js');
  if (!fs.existsSync(bootstrapSourcePath)) {
    throw new Error(`Managed Windows bootstrap override source is missing: ${bootstrapSourcePath}`);
  }
  fs.mkdirSync(path.dirname(overridePath), { recursive: true });
  fs.copyFileSync(bootstrapSourcePath, overridePath);
}

function pruneManagedWindowsRuntimeFromFastPayload(distElectronDir) {
  const runtimeDir = path.join(distElectronDir, 'runtime');
  if (!fs.existsSync(runtimeDir)) {
    return;
  }
  fs.rmSync(runtimeDir, { recursive: true, force: true });
  log(
    'Omitted bundled Windows runtime directory from fast payload; VM preserves existing native runtime.'
  );
}

async function prepareManagedWindowsFastPayload({
  changedFiles = null,
  preferUnpackedRuntimeOnly = false,
} = {}) {
  const startedAt = Date.now();
  // Every clean committed-source checkout lacks the ignored helper binary, even
  // when its source did not change. Build it before staging any Windows payload.
  run('pnpm run build:windows-input-helper -- --required', {
    cwd: DESKTOP_APP_DIR,
  });
  const unpackedRuntimeOnlyEligible = isManagedUnpackedRuntimeOnlyEligible(changedFiles);
  const patchMode =
    preferUnpackedRuntimeOnly && unpackedRuntimeOnlyEligible ? 'unpacked-runtime-only' : 'full';
  const resourcesDir = resolveManagedWindowsFastResourcesDir({
    required: patchMode !== 'unpacked-runtime-only',
  });

  let bootstrapCapable = false;
  if (resourcesDir) {
    await ensureManagedWindowsBootstrapAsar(resourcesDir);
    bootstrapCapable = isManagedWindowsBundleBootstrapCapable(resourcesDir);
  }

  if (patchMode === 'unpacked-runtime-only') {
    if (!resourcesDir) {
      log(
        'Managed Windows fast path found no local resources baseline; preparing runtime-only payload for a target with an existing managed Windows baseline.'
      );
    } else if (!bootstrapCapable) {
      log(
        '⚠️ Managed Windows seed bundle is not marked bootstrap-capable locally; proceeding with runtime-only payload for the managed VM baseline.'
      );
    }
    const archivePath = MANAGED_FAST_WINDOWS_RUNTIME_ARCHIVE_PATH;
    const stageDir = MANAGED_FAST_WINDOWS_RUNTIME_STAGE_DIR;
    fs.rmSync(stageDir, { recursive: true, force: true });
    const seededRuntimeRoot = resourcesDir
      ? fs.existsSync(path.join(resourcesDir, 'app.asar.unpacked'))
        ? path.join(resourcesDir, 'app.asar.unpacked')
        : path.join(resourcesDir, 'app')
      : null;
    const unpackedRootDir = path.join(stageDir, 'app.asar.unpacked');
    const distElectronDir = path.join(stageDir, 'dist-electron');
    const buildSources = prepareManagedPlatformBuildSources('win');
    const localDistElectronDir = buildSources.desktopElectronDist;
    const seededRuntimeDir = seededRuntimeRoot
      ? path.join(seededRuntimeRoot, 'dist-electron', 'runtime')
      : null;
    const includeWorkspaceRuntimePackages =
      process.platform === 'win32' ||
      shouldIncludeManagedWindowsWorkspaceRuntimePackages(changedFiles);
    const includeWorkspaceRuntimeDependencies =
      process.platform === 'win32' ||
      shouldIncludeManagedWindowsWorkspaceRuntimeDependencies(changedFiles);
    fs.mkdirSync(stageDir, { recursive: true });
    fs.mkdirSync(unpackedRootDir, { recursive: true });
    if (shouldRunManagedDesktopTarget('build-ui', changedFiles)) {
      if (!fs.existsSync(buildSources.desktopUiDist)) {
        throw new Error(
          `Managed Windows UI delta is missing the built desktop dist: ${buildSources.desktopUiDist}`
        );
      }
      fs.cpSync(buildSources.desktopUiDist, path.join(unpackedRootDir, 'dist'), {
        recursive: true,
      });
      log('Included desktop UI dist in the managed Windows runtime-only payload.');
    }
    syncManagedWorkspaceResources(stageDir, {
      changedFiles,
      preserveUnchanged: true,
    });
    syncManagedActionToolsResources(stageDir);
    syncManagedWebAuthnResources(stageDir);
    if (seededRuntimeRoot && !fs.existsSync(seededRuntimeRoot)) {
      throw new Error(`Managed Windows seed runtime root is missing: ${seededRuntimeRoot}`);
    }
    fs.cpSync(localDistElectronDir, distElectronDir, { recursive: true });
    installManagedWindowsBootstrapOverride(distElectronDir);
    if (seededRuntimeDir && fs.existsSync(seededRuntimeDir)) {
      if (process.platform === 'win32') {
        const stagedRuntimeDir = path.join(distElectronDir, 'runtime');
        fs.rmSync(stagedRuntimeDir, { recursive: true, force: true });
        fs.cpSync(seededRuntimeDir, stagedRuntimeDir, { recursive: true });
        copyManagedWindowsElectronRuntimeNodeModules(stagedRuntimeDir);
        copyManagedWindowsWorkspaceRuntimePackages(stagedRuntimeDir, {
          includeDependencies: includeWorkspaceRuntimeDependencies,
        });
        validateManagedWindowsElectronRuntimeNodeModules(stagedRuntimeDir);
      } else {
        log(
          'Preserving seeded Windows native runtime on the guest for managed fast payload on non-Windows build host.'
        );
        pruneManagedWindowsRuntimeFromFastPayload(distElectronDir);
        if (includeWorkspaceRuntimePackages) {
          copyManagedWindowsWorkspaceRuntimePackages(path.join(distElectronDir, 'runtime'), {
            includeDependencies: includeWorkspaceRuntimeDependencies,
          });
        }
      }
    } else {
      pruneManagedWindowsRuntimeFromFastPayload(distElectronDir);
      if (includeWorkspaceRuntimePackages) {
        copyManagedWindowsWorkspaceRuntimePackages(path.join(distElectronDir, 'runtime'), {
          includeDependencies: includeWorkspaceRuntimeDependencies,
        });
      }
    }
    const includeRootNodeModules = shouldIncludeManagedWindowsUnpackedRootNodeModules(changedFiles);
    if (includeRootNodeModules) {
      copyManagedWindowsUnpackedRootNodeModules(unpackedRootDir);
      validateManagedWindowsUnpackedRootNodeModules(unpackedRootDir);
    } else {
      stageManagedWindowsCodexRuntime(unpackedRootDir);
      log(
        'Preserved Windows Electron/native addon baseline while shipping the required Codex CLI delta.'
      );
    }
    // Preserve the target's known-good SDK/types packages for ordinary app/API
    // deltas. Copying them into both runtime roots adds roughly twelve thousand
    // unchanged files, which can make Windows Defender hold tar extraction for
    // more than an hour. Ship both copies only when those workspace packages or
    // their dependency manifests actually changed.
    if (includeWorkspaceRuntimePackages) {
      copyManagedWindowsWorkspaceRuntimePackages(unpackedRootDir, {
        includeDependencies: includeWorkspaceRuntimeDependencies,
      });
      if (!includeWorkspaceRuntimeDependencies) {
        log(
          'Omitted unchanged Windows SDK/types dependency closures from both fast-delta runtime roots.'
        );
      }
    } else {
      log(
        'Omitted unchanged Windows SDK/types workspace packages from both fast-delta runtime roots; VM preserves its existing copies.'
      );
    }
    writeManagedWindowsPayloadManifest({
      stageDir,
      patchMode,
      completeWindowsRuntime: process.platform === 'win32',
      requiresExistingWindowsRuntime: process.platform !== 'win32',
    });
    const repairArchivePath = createManagedWindowsRootNodeModulesRepairArchive({ changedFiles });
    assertManagedWindowsPayloadHasNoNonWindowsNativeFiles(stageDir);
    createTarArchive({ sourceDir: stageDir, archivePath, gzip: true });
    success(
      `Prepared managed Windows fast payload in ${((Date.now() - startedAt) / 1000).toFixed(1)}s (${patchMode})`
    );
    return {
      sourceApp: archivePath,
      mode: 'fast-patch',
      extraArgs: [
        '--unpacked-runtime-only',
        ...(repairArchivePath ? ['--repair-package-archive', repairArchivePath] : []),
      ],
    };
  }

  const buildSources = prepareManagedPlatformBuildSources('win');
  patchManagedResourcesTree({ resourcesDir, buildSources });
  const unpackedRootDir = path.join(resourcesDir, 'app.asar.unpacked');
  if (fs.existsSync(unpackedRootDir)) {
    copyManagedWindowsUnpackedRootNodeModules(unpackedRootDir);
    validateManagedWindowsUnpackedRootNodeModules(unpackedRootDir);
  }
  assertManagedWindowsPayloadHasNoNonWindowsNativeFiles(resourcesDir);
  const archivePath = path.join(DEPLOY_STATE_DIR, 'managed-fast-windows-resources.tar');
  createTarArchive({ sourceDir: resourcesDir, archivePath, gzip: true });
  success(
    `Prepared managed Windows fast payload in ${((Date.now() - startedAt) / 1000).toFixed(1)}s (${patchMode})`
  );
  return {
    sourceApp: archivePath,
    mode: 'fast-patch',
    extraArgs: [],
  };
}

function preparedManagedMacPayloadKey({ changedFiles, skipChecks, sourceCommit = null, includeUi = process.env.AGLIT_MANAGED_FAST_INCLUDE_UI === '1' }) {
  if ((!sourceCommit && process.env.AGLIT_DEPLOY_COMMITTED_SOURCE !== '1') || !Array.isArray(changedFiles)) return null;
  return crypto.createHash('sha256').update(JSON.stringify({
    schemaVersion: 1,
    sourceCommit: sourceCommit || getCurrentCommitSha(),
    skipChecks,
    includeUi,
  })).digest('hex');
}

function resolvePreparedManagedMacPayloadPlan({ receipt, sourceCommit, skipChecks, includeUiOverride, changedFilesOverride }) {
  if (!receipt || !Array.isArray(receipt.changedFiles) ||
      !receipt.changedFiles.every(file => typeof file === 'string' && file.length > 0 &&
        !path.isAbsolute(file) && !/^[a-z]:/i.test(file) && !file.includes('\\') &&
        !file.split('/').some(segment => !segment || segment === '.' || segment === '..')) ||
      typeof receipt.key !== 'string' || !/^[a-f0-9]{64}$/.test(receipt.key) ||
      typeof receipt.fingerprint !== 'string' || !/^[a-f0-9]{64}$/.test(receipt.fingerprint)) {
    throw new Error('Prepared runtime payload receipt has an invalid plan.');
  }
  let includeUi;
  if (receipt.schemaVersion === undefined) {
    // Older receipts encoded the UI plan in the key. Decode only the two valid
    // plans for this exact requested source/check mode; never guess from outputs.
    const matches = [false, true].filter(candidate => receipt.key === preparedManagedMacPayloadKey({
      changedFiles: receipt.changedFiles, sourceCommit, skipChecks, includeUi: candidate,
    }));
    if (matches.length !== 1) throw new Error('Prepared runtime payload source or check mode does not match.');
    includeUi = matches[0];
  } else {
    if (receipt.schemaVersion !== 2 || receipt.sourceCommit !== sourceCommit ||
        receipt.skipChecks !== skipChecks || typeof receipt.includeUi !== 'boolean') {
      throw new Error('Prepared runtime payload source, check mode or schema does not match.');
    }
    includeUi = receipt.includeUi;
  }
  if (includeUiOverride !== undefined && includeUiOverride !== '' &&
      (!['0', '1'].includes(includeUiOverride) || (includeUiOverride === '1') !== includeUi)) {
    throw new Error('Prepared runtime payload UI plan does not match the explicit requested plan.');
  }
  const key = preparedManagedMacPayloadKey({ changedFiles: receipt.changedFiles, sourceCommit, skipChecks, includeUi });
  if (key !== receipt.key || (changedFilesOverride !== null &&
      (!Array.isArray(changedFilesOverride) || !changedFilesOverride.every(file => receipt.changedFiles.includes(file))))) {
    throw new Error('Prepared runtime payload key or changed-file coverage does not match.');
  }
  return { key, includeUi, changedFiles: changedFilesOverride ?? [...receipt.changedFiles] };
}

function adoptPreparedManagedMacPayloadPlan({ skipChecks }) {
  const sourceCommit = execFileSync('git', ['rev-parse', '--verify',
    `${normalizeOptionalString(process.env.AGLIT_DEPLOY_SOURCE_REVISION) || getCurrentCommitSha()}^{commit}`],
  { cwd: REPO_ROOT, encoding: 'utf8' }).trim();
  const receiptPath = path.join(path.dirname(MANAGED_FAST_MAC_RUNTIME_APP_PATH), 'prepared-runtime-payload.json');
  const receipt = JSON.parse(fs.readFileSync(receiptPath, 'utf8'));
  const plan = resolvePreparedManagedMacPayloadPlan({
    receipt, sourceCommit, skipChecks,
    includeUiOverride: process.env.AGLIT_MANAGED_FAST_INCLUDE_UI,
    changedFilesOverride: getManagedRolloutChangedFilesOverride(),
  });
  process.env.AGLIT_MANAGED_FAST_INCLUDE_UI = plan.includeUi ? '1' : '0';
  process.env.AGLIT_MANAGED_ROLLOUT_CHANGED_FILES = JSON.stringify(plan.changedFiles);
  log(`Prepared runtime payload plan: source ${sourceCommit}, key ${plan.key}, include UI ${plan.includeUi}, ${plan.changedFiles.length} changed files. Artifact verification and promotion gates remain required.`);
}

function readVerifiedPreparedManagedMacPayload({ key, changedFiles, sourceCommit = getCurrentCommitSha() }) {
  if (!key) return null;
  const receiptPath = path.join(path.dirname(MANAGED_FAST_MAC_RUNTIME_APP_PATH), 'prepared-runtime-payload.json');
  const receipt = JSON.parse(fs.readFileSync(receiptPath, 'utf8'));
  if (receipt.key !== key || !Array.isArray(receipt.changedFiles) ||
      !Array.isArray(changedFiles) || !changedFiles.every(file => receipt.changedFiles.includes(file))) return null;
  const sealedApp = path.join(path.dirname(MANAGED_FAST_MAC_RUNTIME_APP_PATH), 'Aglit AI.sealed.app');
  const unpacked = path.join(sealedApp, 'Contents', 'Resources', 'app.asar.unpacked');
  const info = JSON.parse(fs.readFileSync(path.join(unpacked, 'dist-electron', 'desktop-app', 'build-info.json'), 'utf8'));
  if (!normalizeOptionalString(info.fingerprint) || info.fingerprint !== receipt.fingerprint ||
      info.gitCommit !== sourceCommit || info.dirty !== false) return null;
  // Verify the exact sealed artifact, not merely the existence of a previous stage.
  // A signed, committed-source payload is independent of the mutable source outputs
  // that a failed remote rollout's cleanup may already have retired.
  if (!hasStableManagedMacTccSignature(sealedApp)) return null;
  validateManagedMacSdkPackage(path.join(unpacked, 'node_modules', '@aglit-ai', 'sdk'));
  fingerprintManagedMacTypesPackage(path.join(unpacked, 'node_modules', '@aglit-ai', 'types'));
  return {
    sourceApp: sealedApp, mode: 'fast-patch', patchMode: 'unpacked-runtime-only',
    signedForStableTcc: true, extraArgs: ['--unpacked-runtime-only', '--no-sign'],
  };
}

function recordPreparedManagedMacPayload({ key, payload, changedFiles, skipChecks }) {
  if (!key || payload?.signedForStableTcc !== true || payload?.patchMode !== 'unpacked-runtime-only') return;
  const infoPath = path.join(payload.sourceApp, 'Contents', 'Resources', 'app.asar.unpacked',
    'dist-electron', 'desktop-app', 'build-info.json');
  const info = JSON.parse(fs.readFileSync(infoPath, 'utf8'));
  if (!normalizeOptionalString(info.fingerprint) || info.gitCommit !== getCurrentCommitSha() || info.dirty !== false) return;
  const receiptPath = path.join(path.dirname(MANAGED_FAST_MAC_RUNTIME_APP_PATH), 'prepared-runtime-payload.json');
  const temporary = `${receiptPath}.${process.pid}.tmp`;
  fs.writeFileSync(temporary, `${JSON.stringify({ schemaVersion: 2, sourceCommit: info.gitCommit, skipChecks, includeUi: process.env.AGLIT_MANAGED_FAST_INCLUDE_UI === '1', key, changedFiles: [...new Set(changedFiles)].sort(), fingerprint: info.fingerprint, createdAt: new Date().toISOString() })}\n`);
  fs.renameSync(temporary, receiptPath);
}

async function prepareManagedFastPayloads({
  hosts,
  changedFiles = null,
  forceRebuild = false,
  preferUnpackedRuntimeOnly = false,
  skipChecks = false,
} = {}) {
  // A deployer seal covers the whole bundle. Guest generations may carry an
  // unpacked renderer absent from the reusable native baseline, so API-only
  // omission cannot preserve an arbitrary guest UI under that new seal.
  if (preferUnpackedRuntimeOnly && hosts.some(host => host.platform === 'mac')) {
    process.env.AGLIT_MANAGED_FAST_INCLUDE_UI = '1';
    log('Including the renderer in the sealed macOS runtime closure.');
  }
  const releaseDir = getReleaseDir();
  const env = {
    ...process.env,
    NODE_ENV: 'production',
    AGLIT_RELEASE_DIR: releaseDir,
    APPLE_SKIP_NOTARIZE: '1',
    SKIP_CODE_SIGNING: '1',
    CSC_FOR_PULL_REQUEST: 'true',
    CSC_IDENTITY_AUTO_DISCOVERY: 'false',
  };
  delete env.CSC_NAME;
  delete env.APPLE_ID;
  delete env.APPLE_APP_SPECIFIC_PASSWORD;
  delete env.APPLE_TEAM_ID;
  const platforms = new Set(hosts.map(host => host.platform));
  const preparedKey = platforms.size === 1 && platforms.has('mac') && preferUnpackedRuntimeOnly
    ? preparedManagedMacPayloadKey({ changedFiles, skipChecks }) : null;
  if (preparedKey && process.env.AGLIT_DEPLOY_ALLOW_PREPARED_REUSE === '1') {
    try {
      const prepared = readVerifiedPreparedManagedMacPayload({ key: preparedKey, changedFiles });
      if (prepared) {
        log('Reusing verified sealed runtime payload for the same committed source and covered delta; skipping local build, staging and signing.');
        return { mac: prepared };
      }
    } catch (error) {
      log(`Prepared runtime payload unavailable; continuing with normal build: ${error.message}`);
    }
  }
  const buildStartMs = Date.now();
  buildManagedFastPathArtifacts({
    env,
    changedFiles,
    forceRebuild,
    preferUnpackedRuntimeOnly,
    skipInterfaceSync: preferUnpackedRuntimeOnly && skipChecks,
    preserveInstalledUi:
      process.env.AGLIT_MANAGED_FAST_INCLUDE_UI === '1'
        ? false
        : platforms.size === 1 && platforms.has('mac'),
  });
  log(`Managed fast-path build completed in ${((Date.now() - buildStartMs) / 1000).toFixed(1)}s`);

  const payloads = {};
  if (platforms.has('mac')) {
    payloads.mac = await prepareManagedMacFastPayload({
      changedFiles,
      forceRebuild,
      preferUnpackedRuntimeOnly,
    });
    try {
      recordPreparedManagedMacPayload({ key: preparedKey, payload: payloads.mac, changedFiles, skipChecks });
    } catch (error) {
      log(`Prepared runtime payload receipt deferred: ${error.message}`);
    }
  }
  if (platforms.has('win')) {
    payloads.win = await prepareManagedWindowsFastPayload({
      changedFiles,
      preferUnpackedRuntimeOnly,
    });
  }
  if (platforms.has('linux') && preferUnpackedRuntimeOnly) {
    payloads.linux = prepareManagedLinuxFastPayload();
  }
  return payloads;
}

function reusePreparedManagedFastPayloads({ hosts, changedFiles, skipChecks, preferUnpackedRuntimeOnly = false } = {}) {
  if (!preferUnpackedRuntimeOnly || hosts.some(host => host.platform !== 'mac')) {
    throw new Error('--reuse-managed-fast-payload requires macOS --managed-unpacked-runtime-only targets.');
  }
  // Adapter-only execution deliberately separates deploy tooling from the app revision.
  // Pin the requested app revision; never infer its identity from mutable build outputs.
  const sourceCommit = execFileSync('git', ['rev-parse', '--verify',
    `${normalizeOptionalString(process.env.AGLIT_DEPLOY_SOURCE_REVISION) || getCurrentCommitSha()}^{commit}`],
  { cwd: REPO_ROOT, encoding: 'utf8' }).trim();
  const key = preparedManagedMacPayloadKey({ changedFiles, skipChecks, sourceCommit });
  const payload = readVerifiedPreparedManagedMacPayload({ key, changedFiles, sourceCommit });
  if (!payload) {
    throw new Error('No verified sealed payload covers the requested app revision, check mode and delta. Prepare it with the normal managed build first; adapter-only execution never compiles or falls back to an unsigned payload.');
  }
  assertManagedMacBundleCodexStarts(payload.sourceApp);
  log(`Reusing verified sealed managed macOS payload for app revision ${sourceCommit}; deploy tooling remains ${getCurrentCommitSha()}.`);
  return { mac: payload };
}

function prepareManagedLinuxFastPayload() {
  const startedAt = Date.now();
  const buildSources = prepareManagedPlatformBuildSources('linux');
  const stageDir = MANAGED_FAST_LINUX_DELTA_STAGE_DIR;
  const resourcesDir = path.join(stageDir, 'resources');
  const unpackedDir = path.join(resourcesDir, 'app.asar.unpacked');
  fs.rmSync(stageDir, { recursive: true, force: true });
  fs.mkdirSync(unpackedDir, { recursive: true });
  fs.cpSync(buildSources.desktopElectronDist, path.join(unpackedDir, 'dist-electron'), {
    recursive: true,
  });
  if (fs.existsSync(buildSources.desktopUiDist)) {
    fs.cpSync(buildSources.desktopUiDist, path.join(unpackedDir, 'dist'), { recursive: true });
  }
  copyManagedLinuxUnpackedRootNodeModules(unpackedDir);
  validateManagedLinuxUnpackedRootNodeModules(unpackedDir);
  syncManagedWorkspaceResources(resourcesDir);
  syncManagedActionToolsResources(resourcesDir);
  syncManagedWebAuthnResources(resourcesDir);
  assertManagedLinuxPayloadHasNoNonLinuxNativeFiles(stageDir);
  createTarArchive({
    sourceDir: stageDir,
    archivePath: MANAGED_FAST_LINUX_DELTA_ARCHIVE_PATH,
    gzip: true,
  });
  success(
    `Prepared managed Linux fast payload in ${((Date.now() - startedAt) / 1000).toFixed(1)}s (unpacked-runtime-only)`
  );
  return {
    sourceApp: MANAGED_FAST_LINUX_DELTA_ARCHIVE_PATH,
    mode: 'fast-patch',
    extraArgs: ['--unpacked-runtime-only'],
  };
}

function readManagedDeviceRegistry() {
  if (!fs.existsSync(MANAGED_DEVICE_REGISTRY_PATH)) {
    throw new Error(`Managed device registry not found: ${MANAGED_DEVICE_REGISTRY_PATH}`);
  }

  const raw = JSON.parse(fs.readFileSync(MANAGED_DEVICE_REGISTRY_PATH, 'utf8'));
  if (!Array.isArray(raw)) {
    throw new Error(`Managed device registry is not an array: ${MANAGED_DEVICE_REGISTRY_PATH}`);
  }
  return raw;
}

function normalizeTags(rawTags) {
  if (!Array.isArray(rawTags)) {
    return [];
  }
  return rawTags.map(entry => normalizeOptionalString(entry)).filter(Boolean);
}

function resolveManagedLinuxSourceApp() {
  const explicitPath = normalizeOptionalString(process.env.AGLIT_MANAGED_LINUX_SOURCE_APP);
  if (explicitPath) {
    const resolved = path.isAbsolute(explicitPath)
      ? explicitPath
      : path.resolve(REPO_ROOT, explicitPath);
    if (!fs.existsSync(resolved) || !fs.statSync(resolved).isFile()) {
      throw new Error(`AGLIT_MANAGED_LINUX_SOURCE_APP does not exist: ${resolved}`);
    }
    return resolved;
  }

  const releaseDir = getReleaseDir();
  const candidateDirs = [
    releaseDir,
    path.join(releaseDir, 'linux-arm64'),
    path.join(releaseDir, 'linux-x64'),
  ];
  const candidates = [];
  for (const dir of candidateDirs) {
    if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) {
      continue;
    }
    for (const entry of fs.readdirSync(dir)) {
      if (/\.AppImage$/i.test(entry) && /linux/i.test(entry)) {
        const candidate = path.join(dir, entry);
        candidates.push({
          path: candidate,
          mtimeMs: fs.statSync(candidate).mtimeMs,
        });
      }
    }
  }

  candidates.sort((a, b) => b.mtimeMs - a.mtimeMs);
  const selected = candidates[0]?.path || '';
  if (!selected) {
    throw new Error(
      'Managed Linux rollout requires a Linux AppImage. Set AGLIT_MANAGED_LINUX_SOURCE_APP ' +
        'or build/copy one into the desktop release directory.'
    );
  }
  return selected;
}

function addManagedLinuxPayloadIfNeeded({ payloadsByPlatform, rolloutHosts }) {
  if (!rolloutHosts.some(host => host.platform === 'linux')) {
    return payloadsByPlatform;
  }
  if (payloadsByPlatform?.linux) {
    return payloadsByPlatform;
  }
  const sourceApp = resolveManagedLinuxSourceApp();
  return {
    ...payloadsByPlatform,
    linux: {
      sourceApp: copyManagedLinuxSourceToPlatformBuild(sourceApp),
      mode: 'full',
      extraArgs: [],
    },
  };
}

function toManagedRolloutHosts(entry) {
  if (!entry || typeof entry !== 'object') {
    return [];
  }

  return toManagedRolloutHostsFromFlatDevice(entry);
}

function toManagedRolloutHostsFromFlatDevice(entry) {
  const platform = entry.platform;
  const dns = normalizeOptionalString(entry.dns);
  const rolloutHostDns = normalizeOptionalString(entry.rolloutHostDns) || dns;
  const vmName = normalizeOptionalString(entry.vmName);
  const runtimeTarget = normalizeOptionalString(entry.runtimeTarget) === 'host' ? 'host' : 'vm';
  if (
    !['mac', 'win', 'linux'].includes(platform) ||
    entry.rolloutEnabled !== true ||
    !dns ||
    (runtimeTarget !== 'host' && !vmName)
  ) {
    return [];
  }

  const deviceId = normalizeOptionalString(entry.deviceId) || '';
  const deviceName =
    normalizeOptionalString(entry.deviceName) || deviceId || vmName || 'Managed VM';

  return [
    {
      hostId: rolloutHostDns,
      deviceName,
      tags: normalizeTags(entry.tags),
      platform,
      runtimeTarget,
      endpoint: rolloutHostDns,
      user:
        platform === 'mac' && rolloutHostDns.startsWith('allens-')
          ? 'allen'
          : platform === 'win' && rolloutHostDns.startsWith('allens-windows.')
            ? 'shiki'
            : 'aglit',
      devices: [
        {
          deviceId,
          deviceName,
          productionDeployment: entry.productionDeployment === true,
          tags: normalizeTags(entry.tags),
          runtimeTarget,
          vmName,
          workspaces: Array.isArray(entry.workspaces) ? entry.workspaces : [],
        },
      ],
    },
  ];
}

function resolveManagedRolloutHosts({
  managedHostId = null,
  managedDeviceId = null,
  managedDeviceIds = [],
  managedTags = [],
  managedOs = null,
  managedAll = false,
} = {}) {
  const registry = readManagedDeviceRegistry();
  let rolloutHosts = registry.flatMap(toManagedRolloutHosts).filter(Boolean);

  if (managedOs) {
    rolloutHosts = rolloutHosts.filter(host => host.platform === managedOs);
  }

  if (rolloutHosts.length === 0) {
    throw new Error(`No desktop rollout hosts are enabled in ${MANAGED_DEVICE_REGISTRY_PATH}.`);
  }

  const deviceIds = [
    ...new Set(
      [...(Array.isArray(managedDeviceIds) ? managedDeviceIds : []), managedDeviceId]
        .map(value => normalizeOptionalString(value))
        .filter(Boolean)
    ),
  ];
  if (deviceIds.length > 0) {
    return deviceIds.map(deviceId => {
      const host = rolloutHosts.find(entry =>
        entry.devices.some(device => device.deviceId === deviceId)
      );
      if (!host) {
        throw new Error(`Managed device not enabled for rollout: ${deviceId}`);
      }
      return {
        ...host,
        targetDeviceId: deviceId,
      };
    });
  }

  if (Array.isArray(managedTags) && managedTags.length > 0) {
    const normalizedTags = managedTags.map(tag => normalizeOptionalString(tag)).filter(Boolean);
    const matchingTargets = rolloutHosts.flatMap(host => {
      const taggedDevices = host.devices.filter(device =>
        normalizedTags.every(tag => device.tags.includes(tag))
      );
      if (taggedDevices.length > 0) {
        return taggedDevices.map(device => ({
          ...host,
          targetDeviceId: device.deviceId,
        }));
      }
      if (normalizedTags.every(tag => host.tags.includes(tag))) {
        return host.devices.map(device => ({
          ...host,
          targetDeviceId: device.deviceId,
        }));
      }
      return [];
    });
    if (matchingTargets.length === 0) {
      throw new Error(
        `Managed rollout tags not found${managedOs ? ` for os ${managedOs}` : ''}: ${normalizedTags.join(', ')}`
      );
    }
    return matchingTargets;
  }

  if (managedHostId) {
    const host = rolloutHosts.find(
      entry => entry.hostId === managedHostId || entry.endpoint === managedHostId
    );
    if (!host) {
      throw new Error(`Managed rollout host not found: ${managedHostId}`);
    }
    return [
      {
        ...host,
        targetDeviceId: host.devices[0]?.deviceId || null,
      },
    ];
  }

  if (!managedAll && rolloutHosts.length === 1) {
    return [
      {
        ...rolloutHosts[0],
        targetDeviceId: rolloutHosts[0].devices[0]?.deviceId || null,
      },
    ];
  }

  return rolloutHosts.map(host => ({
    ...host,
    targetDeviceId: host.devices[0]?.deviceId || null,
  }));
}

function preflightManagedRolloutTransports({ hosts }) {
  const remoteMacHosts = new Map();
  for (const host of hosts) {
    if (host.platform !== 'mac') {
      continue;
    }
    const endpoint = normalizeOptionalString(host.endpoint);
    if (!endpoint) {
      throw new Error('Managed macOS rollout target is missing its transport endpoint.');
    }
    const user = normalizeOptionalString(host.user) || 'aglit';
    remoteMacHosts.set(`${user}@${endpoint}`, host);
  }
  if (remoteMacHosts.size === 0) {
    return;
  }

  const connectTimeoutSeconds = Math.max(
    1,
    Math.floor(parseDeployNumber(process.env.AGLIT_MANAGED_HOST_SSH_CONNECT_TIMEOUT_SECONDS, 8))
  );
  const attempts = Math.max(
    1,
    Math.floor(parseDeployNumber(process.env.AGLIT_MANAGED_HOST_PREFLIGHT_ATTEMPTS, 3))
  );
  const retryDelayMs = Math.max(
    0,
    Math.floor(parseDeployNumber(process.env.AGLIT_MANAGED_HOST_PREFLIGHT_RETRY_DELAY_MS, 3000))
  );

  for (const [target] of remoteMacHosts) {
    let lastError = '';
    let reachable = false;
    for (let attempt = 1; attempt <= attempts; attempt += 1) {
      const result = spawnSync(
        'ssh',
        [
          ...(process.env.AGLIT_MANAGED_SSH_JUMP_HOST
            ? ['-J', process.env.AGLIT_MANAGED_SSH_JUMP_HOST]
            : []),
          '-o',
          'BatchMode=yes',
          '-o',
          `ConnectTimeout=${connectTimeoutSeconds}`,
          '-o',
          'ConnectionAttempts=1',
          '-o',
          'ServerAliveInterval=15',
          '-o',
          'ServerAliveCountMax=2',
          target,
          'true',
        ],
        {
          cwd: REPO_ROOT,
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'pipe'],
          timeout: (connectTimeoutSeconds + 3) * 1000,
        }
      );
      if (result.status === 0) {
        reachable = true;
        break;
      }
      lastError = normalizeOptionalString(result.stderr) || result.error?.message || 'SSH failed';
      if (attempt < attempts && retryDelayMs > 0) {
        warn(
          `Managed host transport preflight ${attempt}/${attempts} failed for ${target}; retrying in ${retryDelayMs}ms.`
        );
        sleepSync(retryDelayMs);
      }
    }
    if (!reachable) {
      throw new Error(
        `Managed host transport is unreachable before build: ${target}. ` +
          `No bundle was built or promoted. Last SSH error: ${lastError}`
      );
    }
    success(`Managed host transport preflight passed: ${target}`);
  }
}

function runManagedEmailGroupSanityCheck({
  managedHostId = null,
  managedDeviceId = null,
  managedTags = [],
  managedOs = null,
  skip = false,
} = {}) {
  if (skip) {
    log('Skipping managed email group sanity check (--skip-managed-email-group-check).');
    return;
  }
  if (process.env.AGLIT_SKIP_MANAGED_EMAIL_GROUP_CHECK === '1') {
    log('Skipping managed email group sanity check (AGLIT_SKIP_MANAGED_EMAIL_GROUP_CHECK=1).');
    return;
  }
  if (!fs.existsSync(MANAGED_EMAIL_GROUP_CHECK_SCRIPT_PATH)) {
    warn(
      `Skipping managed email group sanity check; script not found: ${MANAGED_EMAIL_GROUP_CHECK_SCRIPT_PATH}`
    );
    return;
  }

  const commandArgs = [MANAGED_EMAIL_GROUP_CHECK_SCRIPT_PATH];
  if (managedHostId) {
    commandArgs.push('--managed-host', managedHostId);
  }
  if (managedDeviceId) {
    commandArgs.push('--managed-device', managedDeviceId);
  }
  if (Array.isArray(managedTags) && managedTags.length > 0) {
    commandArgs.push('--tags', managedTags.join(','));
  }
  if (managedOs) {
    commandArgs.push('--os', managedOs);
  }
  if (process.env.AGLIT_MANAGED_EMAIL_GROUP_STRICT === '1') {
    commandArgs.push('--strict-auth');
  }

  log('Running managed primary assistant email group sanity check...');
  const result = spawnSync(process.execPath, commandArgs, {
    cwd: REPO_ROOT,
    env: process.env,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const stdout = (result.stdout || '').trim();
  const stderr = (result.stderr || '').trim();
  if (stdout) {
    stdout.split('\n').forEach(line => logLine(line));
  }
  if (stderr) {
    stderr.split('\n').forEach(line => logLine(line));
  }
  if (result.status !== 0) {
    error('Managed email group sanity check failed; aborting managed deploy.');
    process.exit(result.status || 1);
  }
  success('Managed email group sanity check completed');
}

async function packageInstallers({ noSign = false, version = '', standardArchiveOnly = false, managedVmShell = false } = {}) {
  const githubRelease = process.env.AGLIT_GITHUB_RELEASE === '1' && process.env.AGLIT_GITHUB_RELEASE_PACKAGE === 'desktop-app';
  // Determine target based on platform
  const platform = process.platform;
  if (platform === 'win32' && process.arch === 'x64') {
    await require('./utils/windows-cloudflared-package.cjs').prepareWindowsCloudflared({ projectRoot: REPO_ROOT, packageNodeModules: path.join(DESKTOP_APP_DIR, 'node_modules') });
  }
  const targets =
    platform === 'darwin' ? ['--mac'] : platform === 'win32' ? ['--win'] : ['--linux'];
  if (standardArchiveOnly) {
    if (!['darwin', 'win32'].includes(platform)) {
      throw new Error('Standard archive packaging requires a native Mac or Windows builder');
    }
    targets.push('zip');
  }
  // Public assets are uploaded only by the admitted publisher after inspection.
  if (githubRelease) targets.push('--publish', 'never');
  const platformName = platform === 'darwin' ? 'Mac' : platform === 'win32' ? 'Windows' : 'Linux';

  log(
    `Packaging installers for ${platformName}${noSign ? ' (signing/notarization skipped)' : ''}...`
  );
  const packageStartMs = Date.now();
  log(`⏱️ Packaging start: ${new Date(packageStartMs).toISOString()}`);

  // Clean release directory
  let releaseDir = getReleaseDir();
  if (process.platform === 'win32') {
    // Best-effort: stop stale unpacked/release-staging app instances that can lock artifacts
    // and later block in-app updater handoff.
    stopWindowsReleaseAglitProcesses(releaseDir);
  }
  try {
    removeReleaseDir(releaseDir);
  } catch (err) {
    if (process.platform !== 'win32') {
      error(`Unable to clean release directory: ${releaseDir}`);
      error('Close any process using files in the release folder and retry.');
      process.exit(1);
    }

    const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
    const fallbackDir = `${releaseDir}-staging-${timestamp}`;
    log(`⚠️ Unable to clean release dir; using fallback output: ${fallbackDir}`);
    setReleaseDir(fallbackDir);
    releaseDir = fallbackDir;
    fs.mkdirSync(releaseDir, { recursive: true });
  }

  // Compiler timing records are written before electron-builder recreates output.
  fs.mkdirSync(releaseDir, { recursive: true, mode: 0o700 });

  const env = { ...process.env };
  if (managedVmShell) env.APPLE_SKIP_NOTARIZE = '1';
  else if (githubRelease && !noSign) delete env.APPLE_SKIP_NOTARIZE;
  if (noSign) {
    env.APPLE_SKIP_NOTARIZE = '1';
    env.SKIP_CODE_SIGNING = '1';
    env.CSC_FOR_PULL_REQUEST = 'true';
    env.CSC_IDENTITY_AUTO_DISCOVERY = 'false';
  }

  if (platform === 'darwin' && !noSign) {
    // Ship runtime Python through the runtime asset channels instead of embedding the venv
    // archives inside the notarized .app bundle. Apple scans nested archives,
    // which makes notarization fail on bundled native Python extensions.
    env.AGLIT_BUNDLE_RUNTIME_PYTHON = '0';
    if (githubRelease) {
      // Public prebuild signs native helpers before electron-builder runs. Give
      // those children the same existing keychain as the final bundle signer.
      const keychainPath = prepareManagedMacSigningKeychain({ log, warn });
      if (keychainPath) env.CSC_KEYCHAIN = keychainPath;
    }
  }

  if (platform === 'darwin' && !noSign && !managedVmShell) {
    assertMacNotarizationCredentials();
  }

  const packageScript = standardArchiveOnly && process.env.AGLIT_PIPELINE_BUILD_LANE ? 'package:pipeline' : 'package';
  run(`pnpm run ${packageScript} ${targets.join(' ')}`, { env, cwd: DESKTOP_APP_DIR, stdio: 'inherit' });

  if (platform === 'darwin' && version) {
    assertNoBundledEnvFiles({ releaseDir, version });
    await assertNoPersonalIdentifiers({ releaseDir });
  }

  // Ensure Windows differential update artifacts exist (blockmaps).
  if (platform === 'win32' && !standardArchiveOnly) {
    // Public releases select only their closed installer asset, never builder scratch executables.
    const installerNames = githubRelease
      ? require('../../../scripts/deploy/github-package-contract.cjs')
        .assetNames(version, 'win', 'desktop-app').filter(name => name.endsWith('.exe'))
      : undefined;
    ensureWindowsBlockmaps(releaseDir, { installerNames });
    validateWindowsReleaseArtifacts(releaseDir, {
      requireUpdaterManifest: !githubRelease,
      installerNames,
    });
  }
  if (platform === 'darwin') {
    if (!standardArchiveOnly) validateMacReleaseArtifacts(releaseDir, version, { requireUpdaterManifest: !githubRelease });
    if (!noSign) {
      verifyMacCodeSigning(releaseDir);
      if (!managedVmShell) verifyMacNotarization(releaseDir);
      if (githubRelease && !managedVmShell && !standardArchiveOnly) {
        const arch = process.arch === 'arm64' ? 'arm64' : 'x64';
        await require('./notarize').notarizeDmg(path.join(releaseDir, `Aglit.AI-${version}-mac-${arch}.dmg`));
      }
    }
  }

  success('Installers packaged successfully');
  const packageEndMs = Date.now();
  log(
    `⏱️ Packaging end: ${new Date(packageEndMs).toISOString()} (${(
      (packageEndMs - packageStartMs) /
      1000
    ).toFixed(1)}s)`
  );

  // Timing breakdown (macOS only) using artifact mtimes
  if (platform === 'darwin') {
    try {
      const version = getCurrentVersion();
      const arch = process.arch === 'arm64' ? 'arm64' : 'x64';
      const appBundlePath = path.join(releaseDir, `mac-${arch}`, 'Aglit AI.app');
      const dmgPath = path.join(releaseDir, `Aglit.AI-${version}-mac-${arch}.dmg`);
      const dmgBlockmapPath = path.join(releaseDir, `Aglit.AI-${version}-mac-${arch}.dmg.blockmap`);
      const zipPath = path.join(releaseDir, `Aglit.AI-${version}-mac-${arch}.zip`);
      const zipBlockmapPath = path.join(releaseDir, `Aglit.AI-${version}-mac-${arch}.zip.blockmap`);

      const toIso = ms => new Date(ms).toISOString();
      const formatDur = ms => `${(ms / 1000).toFixed(1)}s`;
      const statMtime = filePath =>
        fs.existsSync(filePath) ? fs.statSync(filePath).mtimeMs : null;

      const appMtime = statMtime(appBundlePath);
      const dmgMtime = statMtime(dmgPath);
      const dmgBlockMtime = statMtime(dmgBlockmapPath);
      const zipMtime = statMtime(zipPath);
      const zipBlockMtime = statMtime(zipBlockmapPath);

      log('📊 Packaging timing breakdown (from file mtimes):');
      if (appMtime) {
        logLine(
          `  🧱 App bundle ready: ${toIso(appMtime)} (+${formatDur(appMtime - packageStartMs)})`
        );
      } else {
        logLine(`  🧱 App bundle ready: not found at ${appBundlePath}`);
      }

      if (appMtime && dmgMtime) {
        logLine(`  🔏 Signing + notarization window: ${formatDur(dmgMtime - appMtime)}`);
      }

      if (dmgMtime) {
        logLine(`  💿 DMG created: ${toIso(dmgMtime)}`);
      }
      if (dmgMtime && dmgBlockMtime) {
        logLine(`  🧱 DMG blockmap: ${formatDur(dmgBlockMtime - dmgMtime)}`);
      }

      if (zipMtime) {
        logLine(`  📦 ZIP created: ${toIso(zipMtime)}`);
      }
      if (dmgBlockMtime && zipMtime) {
        logLine(`  📦 ZIP build duration: ${formatDur(zipMtime - dmgBlockMtime)}`);
      }
      if (zipMtime && zipBlockMtime) {
        logLine(`  🧱 ZIP blockmap: ${formatDur(zipBlockMtime - zipMtime)}`);
      }
    } catch (err) {
      log(`⚠️  Unable to compute packaging timing breakdown: ${err.message}`);
    }
  }

  // List created files
  if (fs.existsSync(releaseDir)) {
    const files = fs.readdirSync(releaseDir);
    log('Created installer files:');
    files.forEach(file => {
      logLine(`  📦 ${file}`);
    });
  }
}

async function packageManagedMacBundle({
  changedFiles = null,
  managedPlainFiles = false,
  reuseManagedFastPathArtifacts = false,
} = {}) {
  if (process.platform !== 'darwin') {
    throw new Error('Managed rollout packaging is currently supported only on macOS.');
  }

  const releaseDir = getReleaseDir();
  removeReleaseDir(releaseDir);

  const env = {
    ...process.env,
    NODE_ENV: 'production',
    AGLIT_RELEASE_DIR: releaseDir,
    APPLE_SKIP_NOTARIZE: '1',
    SKIP_CODE_SIGNING: '1',
    CSC_FOR_PULL_REQUEST: 'true',
    CSC_IDENTITY_AUTO_DISCOVERY: 'false',
    AGLIT_FAST_PACK: '1',
  };
  if (managedPlainFiles) {
    env.AGLIT_MANAGED_PLAIN_FILES = '1';
  } else {
    // Managed immutable generations require a real Electron application archive.
    // An inherited plain-file setting must not change that launch contract.
    delete env.AGLIT_MANAGED_PLAIN_FILES;
  }
  delete env.CSC_NAME;
  delete env.APPLE_ID;
  delete env.APPLE_APP_SPECIFIC_PASSWORD;
  delete env.APPLE_TEAM_ID;

  log('Packaging managed macOS bundle (dir target only, legacy release flow disabled)...');
  const packageStartMs = Date.now();
  buildManagedMacBundleArtifacts({ env, changedFiles, reuseManagedFastPathArtifacts });
  syncManagedActionToolsDist();
  withWorkspaceDistLock('managed mac package action-tools read', () => {
    const desktopDistSnapshot = path.join(DESKTOP_APP_DIR, '.desktop-dist-snapshot');
    fs.rmSync(desktopDistSnapshot, { recursive: true, force: true });
    try {
      fs.cpSync(path.join(DESKTOP_APP_DIR, 'dist'), desktopDistSnapshot, {
        recursive: true,
        dereference: true,
      });
      env.AGLIT_DESKTOP_DIST_SOURCE = desktopDistSnapshot;
      log(`Using desktop UI dist snapshot for packaging: ${desktopDistSnapshot}`);
      run(
        'node scripts/run-electron-builder-with-retry.js --config electron-builder.config.cjs --mac --dir',
        {
          env,
          stdio: 'inherit',
          cwd: DESKTOP_APP_DIR,
        }
      );
    } finally {
      fs.rmSync(desktopDistSnapshot, { recursive: true, force: true });
    }
  });

  const appPath = getManagedMacAppPath(releaseDir);
  if (!fs.existsSync(appPath)) {
    throw new Error(`Managed rollout bundle missing: ${appPath}`);
  }

  verifyManagedBundleIsolation(appPath, { stripSource: true });
  await validateManagedMacBundle({ releaseDir });
  writeManagedMacBundleMetadata({
    releaseDir,
    appPath,
    commitSha: getCurrentCommitSha(),
    version: getCurrentVersion(),
    checksCompletedAt: new Date().toISOString(),
  });
  const signedForStableTcc = signManagedMacBundleForTcc(appPath);
  success(
    `Managed macOS bundle packaged successfully in ${((Date.now() - packageStartMs) / 1000).toFixed(
      1
    )}s`
  );

  return {
    releaseDir,
    appPath,
    signedForStableTcc,
  };
}

function buildManagedDeployCommand({
  host,
  sourceApp,
  mode = 'full',
  extraArgs = [],
  deployScriptPathOverride = null,
}) {
  const deployScriptPath =
    deployScriptPathOverride ||
    (host.platform === 'mac'
      ? REMOTE_MAC_DEPLOY_SCRIPT_PATH
      : host.platform === 'win'
        ? REMOTE_WINDOWS_DEPLOY_SCRIPT_PATH
        : host.platform === 'linux'
          ? REMOTE_LINUX_DEPLOY_SCRIPT_PATH
          : null);
  if (!deployScriptPath) {
    throw new Error(`Unsupported managed rollout platform: ${host.platform}`);
  }

  const parts =
    host.platform === 'win' ? ['bash', quote(deployScriptPath)] : [quote(deployScriptPath)];
  if (host.targetDeviceId) {
    parts.push('--device-id', quote(host.targetDeviceId));
  } else if (host.hostId) {
    parts.push('--host-id', quote(host.hostId));
  } else {
    throw new Error(`Managed rollout host is missing both targetDeviceId and hostId.`);
  }
  const usesUnpackedRuntimeDelta =
    Array.isArray(extraArgs) && extraArgs.includes('--unpacked-runtime-only');
  if (host.platform === 'mac' && mode === 'fast-patch' && !usesUnpackedRuntimeDelta) {
    throw new Error(
      'Unsafe macOS managed fast-patch deploy is disabled. Package a staged full app bundle instead.'
    );
  }
  if (host.platform === 'linux' && mode === 'fast-patch' && usesUnpackedRuntimeDelta) {
    parts.push('--delta-archive', quote(sourceApp));
  } else {
    parts.push('--source-app', quote(sourceApp));
  }
  if (Array.isArray(extraArgs) && extraArgs.length > 0) {
    parts.push(...extraArgs.map(quote));
  }

  return parts.join(' ');
}

function sleepMs(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function managedHealthUrl(deviceId) {
  return `https://${deviceId}-api.aglit.ai/remote-access/api/health`;
}

function readLocalDesktopBuildInfo() {
  const buildInfoPath = path.join(
    DESKTOP_APP_DIR,
    'dist-electron',
    'desktop-app',
    'build-info.json'
  );
  if (!fs.existsSync(buildInfoPath)) {
    return null;
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(buildInfoPath, 'utf8'));
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

function fetchManagedHealth(deviceId, timeoutMs = 12_000, expectedBuildFingerprint = null) {
  const url = managedHealthUrl(deviceId);
  const startedAt = performance.now();
  const transport = {
    probeId: crypto.randomUUID(),
    startedAt: new Date().toISOString(),
    lookupAddress: null,
    lookupFamily: null,
    remoteAddress: null,
    remotePort: null,
    tlsProtocol: null,
    cfRay: null,
    responseRequestId: null,
    socketTimeoutObserved: false,
    errorSyscall: null,
  };
  let phase = 'request';
  const timings = {};
  const reached = name => {
    phase = name;
    timings[name] = Math.round(performance.now() - startedAt);
  };
  const diagnostics = () => ({
    phase,
    elapsedMs: Math.round(performance.now() - startedAt),
    timings,
    transport: { ...transport, finishedAt: new Date().toISOString() },
  });
  return new Promise(resolve => {
    const request = https.get(
      url,
      {
        // Each availability probe owns its connection. Reusing an idle global-agent socket
        // can time out even while a concurrent fresh request reaches the healthy device.
        agent: false,
        timeout: timeoutMs,
        headers: {
          accept: 'application/json',
          'user-agent': 'aglit-managed-rollout-health-watch/1.0',
          'x-request-id': transport.probeId,
        },
      },
      response => {
        reached('response');
        transport.cfRay = response.headers['cf-ray'] || null;
        transport.responseRequestId = response.headers['x-request-id'] || null;
        let body = '';
        response.setEncoding('utf8');
        response.on('data', chunk => {
          body += chunk;
          if (body.length > 4096) {
            request.destroy(new Error('health response exceeded 4KB'));
          }
        });
        response.on('end', () => {
          reached('complete');
          let parsed = null;
          try {
            parsed = body ? JSON.parse(body) : null;
          } catch {}
          const actualBuildFingerprint =
            parsed && typeof parsed === 'object' ? parsed?.buildInfo?.fingerprint || null : null;
          // The stable supervisor health contract may intentionally omit generation buildInfo;
          // exact bundle identity is already verified by the supervised promote/canary path.
          // Compare fingerprints when the endpoint exposes one, but keep this final watch focused
          // on post-rollout availability instead of failing a healthy controller for absent metadata.
          const buildMatches =
            !expectedBuildFingerprint ||
            !actualBuildFingerprint ||
            actualBuildFingerprint === expectedBuildFingerprint;
          const controllerAvailable =
            response.statusCode === 200 &&
            (parsed?.status === 'ok' || parsed?.status === 'degraded');
          resolve({
            ok: controllerAvailable && buildMatches,
            statusCode: response.statusCode,
            body: parsed || body.slice(0, 300),
            expectedBuildFingerprint,
            actualBuildFingerprint,
            buildMatches,
            url,
            ...diagnostics(),
          });
        });
      }
    );
    request.on('socket', socket => {
      reached('socket');
      socket.once('lookup', (error, address, family) => {
        if (!error) {
          transport.lookupAddress = address;
          transport.lookupFamily = family;
        }
        reached('dns');
      });
      socket.once('connect', () => {
        transport.remoteAddress = socket.remoteAddress || null;
        transport.remotePort = socket.remotePort || null;
        reached('tcp');
      });
      socket.once('secureConnect', () => {
        transport.tlsProtocol = socket.getProtocol?.() || null;
        reached('tls');
      });
    });
    request.on('timeout', () => {
      transport.socketTimeoutObserved = true;
      request.destroy(new Error(`health check timed out after ${timeoutMs}ms`));
    });
    request.on('error', error => {
      transport.errorSyscall = typeof error?.syscall === 'string' ? error.syscall : null;
      resolve({
        ok: false,
        statusCode: 0,
        error: error instanceof Error ? error.message : String(error),
        errorCode: typeof error?.code === 'string' ? error.code : null,
        url,
        ...diagnostics(),
      });
    });
  });
}

function getManagedHealthWatchTargets(hosts) {
  const targetsByDeviceId = new Map();
  for (const host of hosts || []) {
    const devices = Array.isArray(host.devices) ? host.devices : [];
    const selectedDevices = host.targetDeviceId
      ? devices.filter(device => device.deviceId === host.targetDeviceId)
      : devices;
    for (const device of selectedDevices) {
      if (!device?.deviceId) continue;
      targetsByDeviceId.set(device.deviceId, {
        deviceId: device.deviceId,
        deviceName: device.deviceName || host.deviceName || device.deviceId,
        platform: host.platform || 'unknown',
        hostId: host.hostId || host.endpoint || '',
      });
    }
  }
  return [...targetsByDeviceId.values()];
}

function isExpectedManagedCutoverHealthBlip(record) {
  const generationError =
    record?.generationHealth && typeof record.generationHealth === 'object'
      ? String(record.generationHealth.error || '')
      : '';
  const combinedError = `${record?.error || ''} ${generationError}`;
  if (!/operation was aborted/i.test(combinedError)) {
    return false;
  }
  return Number(record?.statusCode) === 200;
}

function isManagedRecoveryGenerationId(generationId) {
  const value = normalizeOptionalString(generationId);
  return Boolean(value && value.endsWith('-recovery'));
}

function readManagedLiveGenerationId(healthBody) {
  if (!healthBody || typeof healthBody !== 'object') {
    return null;
  }
  const generationHealth =
    healthBody.generationHealth && typeof healthBody.generationHealth === 'object'
      ? healthBody.generationHealth
      : {};
  return (
    normalizeOptionalString(healthBody.activeGenerationId) ||
    normalizeOptionalString(generationHealth.mainGenerationId) ||
    normalizeOptionalString(generationHealth.remoteGenerationId) ||
    null
  );
}

function formatManagedLiveGenerationTable(rows) {
  const widthFor = key =>
    Math.max(key.length, ...rows.map(row => String(row[key] ?? '').length), 4);
  const columns = [
    ['device', widthFor('device')],
    ['platform', widthFor('platform')],
    ['generation', widthFor('generation')],
    ['verdict', widthFor('verdict')],
  ];
  const line = columns.map(([, width]) => '-'.repeat(width)).join('  ');
  const header = columns.map(([key, width]) => key.padEnd(width)).join('  ');
  const body = rows
    .map(row => columns.map(([key, width]) => String(row[key] ?? '').padEnd(width)).join('  '))
    .join('\n');
  return `${header}\n${line}\n${body}`;
}

async function verifyManagedRolloutLiveGenerations({
  hosts,
  attempts = Number.parseInt(process.env.AGLIT_MANAGED_LIVE_GENERATION_ATTEMPTS || '6', 10),
  intervalMs = Number.parseInt(process.env.AGLIT_MANAGED_LIVE_GENERATION_INTERVAL_MS || '8000', 10),
} = {}) {
  const targets = getManagedHealthWatchTargets(hosts);
  if (targets.length === 0) {
    throw new Error('Managed rollout live generation check has no device IDs to verify.');
  }
  const totalAttempts = Number.isFinite(attempts) && attempts > 0 ? attempts : 6;
  const waitMs = Number.isFinite(intervalMs) && intervalMs >= 1000 ? intervalMs : 8000;
  let lastRows = [];

  log(
    `Verifying live generations for ${targets.length} managed device(s); recovery generations are not a successful cutover.`
  );

  for (let attempt = 1; attempt <= totalAttempts; attempt += 1) {
    const results = await Promise.all(
      targets.map(async target => {
        const health = await fetchManagedHealth(target.deviceId, 12_000, null);
        const generationId = readManagedLiveGenerationId(health.body);
        const recovery = isManagedRecoveryGenerationId(generationId);
        const controllerOk = health.statusCode === 200 && health.body?.status === 'ok';
        const ok = Boolean(controllerOk && generationId && !recovery);
        let reason = 'ok';
        if (!controllerOk) {
          reason = health.error || `health ${health.statusCode || 'error'}`;
        } else if (!generationId) {
          reason = 'missing activeGenerationId';
        } else if (recovery) {
          reason = 'recovery generation is still active';
        }
        return {
          device: target.deviceName,
          deviceId: target.deviceId,
          platform: target.platform,
          generation: generationId || 'none',
          verdict: ok ? 'PASS' : `FAIL ${reason}`,
          ok,
        };
      })
    );
    lastRows = results;
    const table = formatManagedLiveGenerationTable(results);
    if (results.every(row => row.ok)) {
      success(`Managed live generation check passed:\n${table}`);
      return results;
    }
    warn(`Managed live generation check attempt ${attempt}/${totalAttempts}:\n${table}`);
    if (attempt < totalAttempts) {
      await sleepMs(waitMs);
    }
  }

  const failed = lastRows.filter(row => !row.ok);
  throw new Error(
    `Managed rollout did not cut over ${failed.length} device(s). ` +
      `Recovery or missing generations are deploy failures, not success.\n` +
      formatManagedLiveGenerationTable(lastRows)
  );
}

async function watchManagedDeviceHealth({
  hosts,
  label = 'managed devices',
  attempts = Number.parseInt(process.env.AGLIT_MANAGED_HEALTH_WATCH_ATTEMPTS || '5', 10),
  intervalMs = Number.parseInt(process.env.AGLIT_MANAGED_HEALTH_WATCH_INTERVAL_MS || '15000', 10),
} = {}) {
  const targets = getManagedHealthWatchTargets(hosts);
  if (targets.length === 0) {
    log(`Skipping ${label} health watch; no device IDs were resolved.`);
    return [];
  }

  const totalAttempts = Number.isFinite(attempts) && attempts > 0 ? attempts : 5;
  const waitMs = Number.isFinite(intervalMs) && intervalMs >= 1000 ? intervalMs : 15_000;
  const healthy = new Set();
  const lastResults = new Map();
  const expectedBuildInfo = readLocalDesktopBuildInfo();
  const expectedBuildFingerprint = normalizeOptionalString(expectedBuildInfo?.fingerprint);
  if (expectedBuildFingerprint) {
    log(`Expecting managed health build fingerprint ${expectedBuildFingerprint.slice(0, 12)}...`);
  } else {
    warn('No local desktop build-info.json found; managed health watch will only check readiness.');
  }

  log(`Watching ${targets.length} ${label} health endpoint(s) for ${totalAttempts} attempt(s)...`);
  for (let attempt = 1; attempt <= totalAttempts; attempt += 1) {
    const pending = targets.filter(target => !healthy.has(target.deviceId));
    const results = await Promise.all(
      pending.map(async target => ({
        target,
        result: await fetchManagedHealth(target.deviceId, 12_000, expectedBuildFingerprint),
      }))
    );
    for (const { target, result } of results) {
      lastResults.set(target.deviceId, result);
      if (result.ok) {
        healthy.add(target.deviceId);
        success(
          `Health OK: ${target.deviceName} [${target.platform}] ${target.deviceId} (${result.url})`
        );
      } else {
        const buildNote =
          expectedBuildFingerprint && result.actualBuildFingerprint !== expectedBuildFingerprint
            ? ` build=${result.actualBuildFingerprint ? result.actualBuildFingerprint.slice(0, 12) : 'missing'} expected=${expectedBuildFingerprint.slice(0, 12)}`
            : '';
        warn(
          `Health pending: ${target.deviceName} [${target.platform}] ${target.deviceId} ` +
            `status=${result.statusCode || 'error'}${buildNote} ${result.error || ''}`
        );
      }
    }
    if (healthy.size === targets.length) {
      return targets;
    }
    if (attempt < totalAttempts) {
      await sleepMs(waitMs);
    }
  }

  const failed = targets.filter(target => !healthy.has(target.deviceId));
  const details = failed
    .map(target => {
      const result = lastResults.get(target.deviceId) || {};
      return `- ${target.deviceName} [${target.platform}] ${target.deviceId}: ${result.statusCode || 'error'} ${
        result.error ||
        (result.expectedBuildFingerprint && !result.buildMatches
          ? `build fingerprint mismatch actual=${result.actualBuildFingerprint || 'missing'} expected=${result.expectedBuildFingerprint}`
          : JSON.stringify(result.body || '').slice(0, 200))
      }`;
    })
    .join('\n');
  throw new Error(`Managed health watch failed for ${failed.length} device(s):\n${details}`);
}

async function startManagedDeviceHealthSampler({
  hosts,
  label = 'managed devices',
  intervalMs = Number.parseInt(
    process.env.AGLIT_MANAGED_CONTINUOUS_HEALTH_INTERVAL_MS || '5000',
    10
  ),
  outputPath = normalizeOptionalString(process.env.AGLIT_MANAGED_HEALTH_SAMPLE_LOG),
  runInWorker = true,
} = {}) {
  if (runInWorker) {
    const worker = new Worker(path.join(__dirname, 'managed-health-sampler-worker.cjs'), {
      workerData: { hosts, label, intervalMs, outputPath },
    });
    const nextMessage = () =>
      new Promise((resolve, reject) => {
        const cleanup = () => {
          worker.off('message', onMessage);
          worker.off('error', onError);
          worker.off('exit', onExit);
        };
        const onMessage = value => {
          cleanup();
          value.error ? reject(new Error(value.error)) : resolve(value);
        };
        const onError = error => {
          cleanup();
          reject(error);
        };
        const onExit = code => {
          cleanup();
          reject(new Error(`Health monitor exited before returning evidence (${code})`));
        };
        worker.once('message', onMessage);
        worker.once('error', onError);
        worker.once('exit', onExit);
      });
    let ready;
    try {
      ready = await nextMessage();
    } catch (error) {
      await worker.terminate();
      throw error;
    }
    if (ready.skipped) {
      await worker.terminate();
      return null;
    }
    return {
      outputPath: ready.outputPath,
      async stop(options = {}) {
        const response = nextMessage();
        worker.postMessage(options);
        try {
          return (await response).result;
        } finally {
          await worker.terminate();
        }
      },
    };
  }
  const targets = getManagedHealthWatchTargets(hosts);
  if (targets.length === 0) {
    log(`Skipping continuous ${label} health sampling; no device IDs were resolved.`);
    return null;
  }
  const waitMs = Number.isFinite(intervalMs) && intervalMs >= 1000 ? intervalMs : 5000;
  const sampleLogPath =
    outputPath ||
    path.join(
      os.tmpdir(),
      'aglit-managed-rollout-health',
      `${new Date().toISOString().replace(/[:.]/g, '-')}-${process.pid}.ndjson`
    );
  fs.mkdirSync(path.dirname(sampleLogPath), { recursive: true });
  const samples = [];
  const failures = [];
  const baselineHealthyDeviceIds = new Set();
  let stopped = false;
  let timer = null;
  let inFlight = Promise.resolve();

  const sample = async () => {
    const timestamp = new Date().toISOString();
    const results = await Promise.all(
      targets.map(async target => ({
        target,
        result: await fetchManagedHealth(target.deviceId, 12_000, null),
      }))
    );
    for (const { target, result } of results) {
      const controllerAvailable = result.statusCode === 200 && result.body?.status === 'ok';
      const baselineWasHealthy = baselineHealthyDeviceIds.has(target.deviceId);
      if (controllerAvailable) {
        baselineHealthyDeviceIds.add(target.deviceId);
      }
      const record = {
        timestamp,
        deviceId: target.deviceId,
        deviceName: target.deviceName,
        platform: target.platform,
        ok: controllerAvailable,
        statusCode: result.statusCode || 0,
        healthStatus: result.body?.status || null,
        generationHealth: result.body?.generationHealth || null,
        buildFingerprint: result.actualBuildFingerprint || null,
        error: result.error || null,
        errorCode: result.errorCode || null,
        phase: result.phase,
        elapsedMs: result.elapsedMs,
        timings: result.timings,
        transport: result.transport,
        url: result.url,
      };
      samples.push(record);
      if (!record.ok && baselineWasHealthy && !isExpectedManagedCutoverHealthBlip(record)) {
        failures.push(record);
      }
      fs.appendFileSync(sampleLogPath, `${JSON.stringify(record)}\n`, 'utf8');
    }
  };

  const schedule = () => {
    if (stopped) return;
    timer = setTimeout(() => {
      inFlight = sample()
        .catch(error => {
          const record = {
            timestamp: new Date().toISOString(),
            ok: false,
            error: error instanceof Error ? error.message : String(error),
          };
          samples.push(record);
          failures.push(record);
          fs.appendFileSync(sampleLogPath, `${JSON.stringify(record)}\n`, 'utf8');
        })
        .finally(schedule);
    }, waitMs);
    timer.unref?.();
  };

  log(
    `Continuously sampling ${targets.length} ${label} stable health endpoint(s) every ${waitMs}ms; evidence: ${sampleLogPath}`
  );
  // Capture the baseline before synchronous packaging can block the event loop.
  // Otherwise every initial request times out and an interrupted device can be
  // misclassified as never having been healthy before this deployment.
  inFlight = sample();
  await inFlight;
  schedule();
  return {
    outputPath: sampleLogPath,
    async stop({ failOnOutage = true, maintenancePlatforms = [] } = {}) {
      stopped = true;
      if (timer) clearTimeout(timer);
      await inFlight;
      log(
        `Continuous ${label} health sampling captured ${samples.length} sample(s) with ${failures.length} failure(s): ${sampleLogPath}`
      );
      const unapprovedFailures = failures.filter(
        record => !maintenancePlatforms.includes(record.platform)
      );
      if (failOnOutage && unapprovedFailures.length > 0) {
        const first = unapprovedFailures[0];
        throw new Error(
          `Continuous managed health sampling observed ${failures.length} outage sample(s); ` +
            `first=${first.timestamp} device=${first.deviceId || 'unknown'} status=${first.statusCode || 'error'} ` +
            `details=${first.error || 'unhealthy response'} evidence=${sampleLogPath}`
        );
      }
      return { samples, failures, outputPath: sampleLogPath };
    },
  };
}

function getManagedUserCanaryTargets(hosts) {
  return getManagedHealthWatchTargets(hosts).flatMap(target => {
    const sourceHost = hosts.find(host =>
      (host.devices || []).some(device => device.deviceId === target.deviceId)
    );
    const sourceDevice = sourceHost?.devices?.find(device => device.deviceId === target.deviceId);
    const workspaceIds = (sourceDevice?.workspaces || [])
      .map(workspace => normalizeOptionalString(workspace?.workspaceId))
      .filter(Boolean);
    return [
      {
        ...target,
        hostUser: sourceHost?.user || 'aglit',
        hostId: sourceHost?.hostId || sourceHost?.endpoint || target.hostId || '',
        vmName: sourceDevice?.vmName || '',
        workspaceIds,
      },
    ];
  });
}

function shouldRunManagedUserCanary(hosts) {
  if (process.env.AGLIT_MANAGED_ROLLOUT_SKIP_USER_CANARY === '1') {
    return false;
  }
  if (process.env.AGLIT_MANAGED_ROLLOUT_REQUIRE_USER_CANARY === '1') {
    return true;
  }
  return (hosts || []).some(host =>
    (host.devices || []).some(device => (device.tags || []).includes('canary'))
  );
}

async function rollbackManagedMacCanaryTargets(targets) {
  const macTargets = targets.filter(
    target => target.platform === 'mac' && target.hostId && target.vmName
  );
  for (const target of macTargets) {
    const remote = `${target.hostUser || 'aglit'}@${target.hostId}`;
    const rollbackScript = `
import json
import os
import sys
import urllib.request

remote_port = 49118
sdk_config_path = (os.environ.get("AGLIT_API_SDK_IPC_CONFIG_PATH") or os.environ.get("AGLIT_SDK_IPC_CONFIG_PATH") or os.path.join(os.environ.get("AGLIT_SDK_IPC_DIR") or os.path.expanduser("~/Library/Application Support/Aglit AI/ipc"), "sdk-ipc.json"))
with open(sdk_config_path, "r", encoding="utf-8") as sdk_config:
    sdk_token = str((json.load(sdk_config) or {}).get("token") or "").strip()
if not sdk_token:
    raise RuntimeError("SDK credential unavailable; refusing rollback")
sdk_headers = {"x-aglit-sdk-authorization": sdk_token}

def read_json(url):
    request = urllib.request.Request(url, headers=sdk_headers)
    with urllib.request.urlopen(request, timeout=15) as response:
        return json.loads(response.read().decode())

def post_json(url, payload):
    body = json.dumps(payload).encode("utf-8")
    request = urllib.request.Request(
        url,
        data=body,
        headers={"Content-Type": "application/json", "Accept": "application/json", **sdk_headers},
        method="POST",
    )
    with urllib.request.urlopen(request, timeout=90) as response:
        return json.loads(response.read().decode())

status = read_json(f"http://127.0.0.1:{remote_port}/__aglit/deploy/status")
supervisor = status.get("supervisor") or {}
active_id = supervisor.get("activeGenerationId")
generations = supervisor.get("generations") or {}
candidates = [
    generation
    for generation in generations.values()
    if isinstance(generation, dict)
    and generation.get("id")
    and generation.get("id") != active_id
    and generation.get("status") not in ("failed", "stopped")
]
candidates.sort(
    key=lambda generation: str(
        generation.get("promotedAt")
        or generation.get("startedAt")
        or generation.get("createdAt")
        or ""
    ),
    reverse=True,
)
last_error = None
for generation in candidates:
    try:
        result = post_json(
            f"http://127.0.0.1:{remote_port}/__aglit/deploy/rollback",
            {"generationId": generation["id"], "expectedActiveGenerationId": active_id},
        )
        print(json.dumps({"rolledBackTo": generation["id"], "result": result}))
        raise SystemExit(0)
    except Exception as error:
        last_error = error
        continue
raise SystemExit(f"No healthy rollback generation found for active={active_id}: {last_error}")
`.trim();
    const command = [
      'ssh',
      quote(remote),
      quote(
        `/opt/homebrew/bin/tart exec ${quote(target.vmName)} python3 - <<'PY'\n${rollbackScript}\nPY`
      ),
    ].join(' ');
    warn(
      `Managed user canary failed; rolling back ${target.deviceName} (${target.deviceId}) on ${target.hostId}...`
    );
    await runAsync(command, {
      cwd: REPO_ROOT,
      label: `rollback managed canary target ${target.deviceId}`,
    });
  }
}

async function runManagedUserCanary({ hosts }) {
  if (!shouldRunManagedUserCanary(hosts)) {
    log(
      'Skipping managed user-facing canary; set AGLIT_MANAGED_ROLLOUT_REQUIRE_USER_CANARY=1 to force it.'
    );
    return;
  }
  warn(
    'Skipping managed user-facing stream/message canary because the old QA script launches an isolated browser. Use the existing Chrome/browser-extension validation path instead.'
  );
}

function ensureNoPhysicalMacInstallForManagedRollout({ sourceApps = [] } = {}) {
  if (process.platform !== 'darwin') {
    return;
  }

  const tartGuestAgentPaths = [
    '/opt/homebrew/bin/tart-guest-agent',
    '/usr/local/bin/tart-guest-agent',
  ];
  if (tartGuestAgentPaths.some(agentPath => fs.existsSync(agentPath))) {
    log(
      'Skipping physical Mac host app cleanup because the Tart guest agent is installed in this guest.'
    );
    return;
  }
  const tartGuestProbe = spawnSync('pgrep', ['-f', '[t]art-guest-agent'], { stdio: 'ignore' });
  if (tartGuestProbe.status === 0) {
    log(
      'Skipping physical Mac host app cleanup because this deploy command is running inside a Tart guest.'
    );
    return;
  }

  const physicalAppPaths = [
    '/Applications/Aglit AI.app',
    path.join(os.homedir(), 'Applications', 'Aglit AI.app'),
  ];
  const sourceSet = new Set(sourceApps.filter(Boolean).map(appPath => path.resolve(appPath)));
  for (const appPath of physicalAppPaths) {
    if (sourceSet.has(path.resolve(appPath))) {
      throw new Error(
        `Managed rollout source app cannot be a physical host install: ${appPath}. Package into release/mac-arm64 and deploy that artifact to the managed guests.`
      );
    }
  }

  log('Ensuring physical Mac host has no runnable Aglit AI install before managed rollout...');
  for (const appPath of physicalAppPaths) {
    spawnSync('pkill', ['-f', path.join(appPath, 'Contents/MacOS/Aglit AI')], {
      stdio: 'ignore',
    });
    spawnSync(
      'pkill',
      ['-f', path.join(appPath, 'Contents/Resources/app.asar.unpacked/node_modules/cloudflared')],
      { stdio: 'ignore' }
    );
    fs.rmSync(appPath, { recursive: true, force: true });
  }

  // Do not touch the managed LaunchAgent here. Managed rollout may run from a
  // managed guest; stopping this service before deploy verification leaves the
  // device offline if any later deploy step fails.

  for (const appPath of physicalAppPaths) {
    if (fs.existsSync(appPath)) {
      throw new Error(`Physical host app install still exists after cleanup: ${appPath}`);
    }
  }
}

async function deployManagedHosts({
  hosts,
  payloadsByPlatform,
  isDryRun = false,
  consolidateSharedHosts = false,
  sharedInstallerArtifact = false,
}) {
  const results = [];
  if (!isDryRun && !sharedInstallerArtifact) {
    ensureNoPhysicalMacInstallForManagedRollout({
      sourceApps: Object.values(payloadsByPlatform || {}).map(payload => payload?.sourceApp),
    });
  }
  const deployOneHost = async host => {
    const label = `${host.hostId || host.endpoint} (${host.deviceName})`;
    const payload = payloadsByPlatform?.[host.platform];
    if (!payload?.sourceApp) {
      throw new Error(`Managed rollout payload missing for platform: ${host.platform}`);
    }
    let deployScriptSnapshotPath = null;
    let deployScriptPathOverride = null;
    if (!isDryRun && host.platform === 'mac') {
      // Bash reads large sourced scripts incrementally. A task editing the shared checkout during
      // rollout can otherwise splice two revisions together and produce a late syntax error after
      // the guest has already promoted. Execute an immutable per-rollout snapshot instead.
      deployScriptSnapshotPath = path.join(
        path.dirname(REMOTE_MAC_DEPLOY_SCRIPT_PATH),
        `.deploy-remote-mac-app-${process.pid}-${Date.now()}.sh`
      );
      deployScriptPathOverride = deployScriptSnapshotPath;
      fs.copyFileSync(REMOTE_MAC_DEPLOY_SCRIPT_PATH, deployScriptPathOverride);
      fs.chmodSync(deployScriptPathOverride, 0o755);
    }
    const command = buildManagedDeployCommand({
      host,
      sourceApp: payload.sourceApp,
      mode: payload.mode || 'full',
      extraArgs: payload.extraArgs || [],
      deployScriptPathOverride,
    });
    if (isDryRun) {
      log(`DRY RUN managed rollout target: ${label}`);
      log(`DRY RUN command: ${command}`);
      return { hostId: host.hostId, elapsedMs: 0, dryRun: true };
    }

    log(`Starting managed rollout for ${label}...`);
    const startedAt = Date.now();
    try {
      await runAsync(command, {
        cwd: REPO_ROOT,
        label: `managed rollout for ${label}`,
      });
    } finally {
      if (deployScriptSnapshotPath) {
        fs.rmSync(deployScriptSnapshotPath, { force: true });
      }
    }
    const elapsedMs = Date.now() - startedAt;
    success(`Managed rollout succeeded for ${label} in ${(elapsedMs / 1000).toFixed(1)}s`);
    return {
      hostId: host.hostId,
      endpoint: host.endpoint,
      targetDeviceId: host.targetDeviceId,
      elapsedMs,
    };
  };

  if (isDryRun) {
    for (const host of hosts) {
      results.push(await deployOneHost(host));
    }
    return results;
  }

  // Registry targets may share one physical transport host (for example a host runtime plus a
  // guest VM). Those targets share a deploy lock and staging cache, so serialize them within one
  // host queue while allowing queues for distinct hosts to progress independently.
  const hostQueuesByKey = new Map();
  hosts.forEach((host, index) => {
    const hostKey = `${host.platform}:${host.hostId || host.endpoint}`;
    const queue = hostQueuesByKey.get(hostKey) || [];
    queue.push({ host, index });
    hostQueuesByKey.set(hostKey, queue);
  });
  const hostQueues = [...hostQueuesByKey.values()];
  const concurrency = resolveManagedHostConcurrency(
    hostQueues.length,
    process.env.AGLIT_MANAGED_HOST_CONCURRENCY
  );
  log(
    `Deploying ${hosts.length} managed target(s) across ${hostQueues.length} host(s) with bounded parallelism (host-level concurrency=${concurrency})`
  );
  let cursor = 0;
  const failures = [];
  const attempt = async (host, targets) => {
    try {
      const result = await deployOneHost(host);
      for (const target of targets) {
        results[target.index] = { ...result, targetDeviceId: target.host.targetDeviceId };
      }
    } catch (err) {
      failures.push({ hostId: host.hostId, deviceName: host.deviceName, error: err });
      warn(
        `Managed rollout failed for ${host.deviceName}; continuing remaining targets: ${err.message}`
      );
    }
  };
  const workers = Array.from({ length: concurrency }, async () => {
    while (cursor < hostQueues.length) {
      const hostQueue = hostQueues[cursor++];
      if (consolidateSharedHosts && hostQueue.length > 1) {
        await attempt(
          {
            ...hostQueue[0].host,
            targetDeviceId: null,
            deviceName: hostQueue.map(target => target.host.deviceName).join(', '),
          },
          hostQueue
        );
        continue;
      }
      for (const target of hostQueue) {
        await attempt(target.host, [target]);
      }
    }
  });
  await Promise.all(workers);
  if (failures.length > 0) {
    throw new AggregateError(
      failures.map(failure => failure.error),
      `Managed rollout failed for ${failures.map(failure => failure.deviceName).join(', ')}; other targets were allowed to finish.`
    );
  }
  return results;
}

function managedDeviceKvSyncArgs(script, { isDryRun = false, deviceId = null } = {}) {
  return [
    'pnpm',
    '--filter',
    '@aglit-ai/public-api',
    'exec',
    'node',
    script,
    ...(deviceId ? ['--device-id', deviceId] : []),
    ...(isDryRun ? ['--dry-run'] : []),
  ];
}

function syncManagedDeviceRegistryToKv({ isDryRun = false, deviceId = null } = {}) {
  if (!isDryRun) process.env.CLOUDFLARE_API_TOKEN = resolveCloudflareApiToken();
  if (!fs.existsSync(MANAGED_DEVICE_REGISTRY_SYNC_SCRIPT_PATH)) {
    throw new Error(
      `Managed device registry sync script not found: ${MANAGED_DEVICE_REGISTRY_SYNC_SCRIPT_PATH}`
    );
  }
  const command = managedDeviceKvSyncArgs('scripts/sync-managed-device-registry-to-kv.mjs', {
    isDryRun,
    deviceId,
  })
    .map(quote)
    .join(' ');
  log(`Syncing managed device registry to KV${isDryRun ? ' (dry run)' : ''}...`);
  run(command, { stdio: 'inherit', cwd: REPO_ROOT });
}

function syncModelCompanyAllowlistToKv({ isDryRun = false, deviceId = null } = {}) {
  if (!isDryRun) process.env.CLOUDFLARE_API_TOKEN = resolveCloudflareApiToken();
  if (!fs.existsSync(MODEL_COMPANY_ALLOWLIST_SYNC_SCRIPT_PATH)) {
    throw new Error(
      `Model company allowlist sync script not found: ${MODEL_COMPANY_ALLOWLIST_SYNC_SCRIPT_PATH}`
    );
  }
  const command = managedDeviceKvSyncArgs('scripts/sync-model-company-allowlist-to-kv.mjs', {
    isDryRun,
    deviceId,
  })
    .map(quote)
    .join(' ');
  log(`Syncing model proxy allowlist to KV${isDryRun ? ' (dry run)' : ''}...`);
  run(command, { stdio: 'inherit', cwd: REPO_ROOT });
}

function toFileUrlPath(targetPath) {
  const { pathToFileURL } = require('url');
  return pathToFileURL(path.resolve(targetPath)).toString();
}

async function runPackagedSmokeTests({ version }) {
  const releaseDir = getReleaseDir();
  const runtimeAssetsDir = path.join(releaseDir, 'runtime-assets');
  // Smoke tests run before GitHub release upload. Stage runtime assets locally first
  // so prod-deps can extract bundled venv archives from file:// paths instead of
  // probing unpublished release URLs.
  if (fs.existsSync(runtimeAssetsDir)) {
    fs.rmSync(runtimeAssetsDir, { recursive: true, force: true });
  }
  const runtimeMappings = collectRuntimeAssetMappings();
  const stagedRuntimeAssets = stageRuntimeAssets(releaseDir, runtimeMappings);
  if (stagedRuntimeAssets.length > 0) {
    log(`Staged ${stagedRuntimeAssets.length} runtime assets for smoke tests: ${runtimeAssetsDir}`);
  }
  const runtimeAssetBaseUrl = fs.existsSync(runtimeAssetsDir)
    ? toFileUrlPath(runtimeAssetsDir)
    : '';

  const env = { ...process.env };
  // Allow smoke canary app launches to run alongside an already-open prod app.
  env.AGLIT_ALLOW_MULTIPLE_INSTANCES = (process.env.AGLIT_ALLOW_MULTIPLE_INSTANCES || '1').trim();
  if (runtimeAssetBaseUrl) {
    env.AGLIT_RUNTIME_ASSET_BASE_URL = runtimeAssetBaseUrl;
  }

  if (process.platform === 'darwin') {
    const arch = process.arch === 'arm64' ? 'arm64' : 'x64';
    const appPath = path.join(releaseDir, `mac-${arch}`, 'Aglit AI.app');
    const resourcesRoot = path.join(appPath, 'Contents', 'Resources');
    const execPath = path.join(appPath, 'Contents', 'MacOS', 'Aglit AI');

    if (!fs.existsSync(resourcesRoot)) {
      error(`Smoke tests: packaged resources missing at ${resourcesRoot}`);
      process.exit(1);
    }
    if (!fs.existsSync(execPath)) {
      error(`Smoke tests: packaged app executable missing at ${execPath}`);
      process.exit(1);
    }

    env.AGLIT_SMOKE_APP_RESOURCES_ROOT = resourcesRoot;
    env.AGLIT_SMOKE_APP_EXEC_PATH = execPath;
  } else if (process.platform === 'win32') {
    // Prefer the unpacked build directory that electron-builder uses to construct installers.
    const unpackedDir = path.join(releaseDir, 'win-unpacked');
    const resourcesRoot = path.join(unpackedDir, 'resources');
    const execPath = path.join(unpackedDir, 'Aglit AI.exe');

    if (!fs.existsSync(resourcesRoot) || !fs.existsSync(execPath)) {
      error(`Smoke tests: expected win-unpacked artifacts missing at ${unpackedDir}`);
      error(
        'Ensure electron-builder produced win-unpacked; if not, build a dir target before deploy.'
      );
      process.exit(1);
    }

    env.AGLIT_SMOKE_APP_RESOURCES_ROOT = resourcesRoot;
    env.AGLIT_SMOKE_APP_EXEC_PATH = execPath;
  } else {
    // Linux support can vary by target output; best-effort using linux-unpacked if present.
    const unpackedDir = path.join(releaseDir, 'linux-unpacked');
    const resourcesRoot = path.join(unpackedDir, 'resources');
    if (!fs.existsSync(resourcesRoot)) {
      error(`Smoke tests: expected linux-unpacked resources missing at ${resourcesRoot}`);
      process.exit(1);
    }
    env.AGLIT_SMOKE_APP_RESOURCES_ROOT = resourcesRoot;
  }

  log('Running packaged production smoke tests (prod-deps + prod-canary)...');
  try {
    run('pnpm run smoke:prod-release', { env, stdio: 'inherit' });
    success('Packaged production smoke tests passed');
  } finally {
    if (process.platform === 'win32') {
      // Smoke runs launch unpacked app binaries; ensure they never linger into normal
      // installed-app update flows.
      stopWindowsReleaseAglitProcesses(releaseDir);
    }
  }
}

function resolveAppBuilderPath() {
  const appBuilderPath = path.join(
    REPO_ROOT,
    'node_modules',
    'app-builder-bin',
    'win',
    'x64',
    'app-builder.exe'
  );
  return fs.existsSync(appBuilderPath) ? appBuilderPath : null;
}

function ensureWindowsBlockmaps(releaseDir, { installerNames } = {}) {
  if (process.platform !== 'win32') {
    return;
  }

  if (!fs.existsSync(releaseDir)) {
    error(`Release directory not found: ${releaseDir}`);
    process.exit(1);
  }

  const exeFiles = installerNames ?? fs.readdirSync(releaseDir)
    .filter(file => file.toLowerCase().endsWith('.exe'));

  if (exeFiles.length === 0) {
    error(`No Windows installer .exe found in ${releaseDir}`);
    process.exit(1);
  }

  for (const exeFile of exeFiles) {
    const exePath = path.join(releaseDir, exeFile);
    const blockmapPath = `${exePath}.blockmap`;
    if (installerNames && !isRegularNonemptyReleaseFile(exePath)) {
      error(`Missing or invalid Windows installer ${exeFile}`);
      process.exit(1);
    }
    if (fs.existsSync(blockmapPath)) {
      continue;
    }
    // Current electron-builder writes its own blockmap without app-builder-bin.
    // The legacy generator is needed only when that artifact is actually absent.
    const appBuilderPath = resolveAppBuilderPath();
    if (!appBuilderPath) {
      error('Missing app-builder binary for the missing installer blockmap.');
      process.exit(1);
    }
    log(`Generating blockmap for ${exeFile}...`);
    run(`"${appBuilderPath}" blockmap --input "${exePath}" --output "${blockmapPath}"`, {
      stdio: 'inherit',
    });
  }
}

function isRegularNonemptyReleaseFile(file) {
  try {
    const info = fs.lstatSync(file);
    return info.isFile() && !info.isSymbolicLink() && info.size > 0;
  } catch {
    return false;
  }
}

function validateWindowsReleaseArtifacts(releaseDir, { requireUpdaterManifest = true, installerNames } = {}) {
  if (process.platform !== 'win32') {
    return;
  }

  const latestPath = path.join(releaseDir, 'latest.yml');
  if (requireUpdaterManifest && !fs.existsSync(latestPath)) {
    error(`Missing latest.yml in release directory: ${releaseDir}`);
    process.exit(1);
  }

  const exeFiles = installerNames ?? fs.readdirSync(releaseDir)
    .filter(file => file.toLowerCase().endsWith('.exe'));
  for (const exeFile of exeFiles) {
    const installerPath = path.join(releaseDir, exeFile);
    const blockmapPath = `${installerPath}.blockmap`;
    if (installerNames && !isRegularNonemptyReleaseFile(installerPath)) {
      error(`Missing or invalid Windows installer ${exeFile}`);
      process.exit(1);
    }
    if (!fs.existsSync(blockmapPath) || installerNames && !isRegularNonemptyReleaseFile(blockmapPath)) {
      error(`Missing blockmap for ${exeFile}. Expected ${blockmapPath}`);
      process.exit(1);
    }
  }
}

function validateMacReleaseArtifacts(releaseDir, version, { requireUpdaterManifest = true } = {}) {
  if (process.platform !== 'darwin') {
    return;
  }

  const arch = process.arch === 'arm64' ? 'arm64' : 'x64';
  const zipName = `Aglit.AI-${version}-mac-${arch}.zip`;
  const requiredFiles = [zipName, `${zipName}.blockmap`];
  // The admitted GitHub publisher derives YAML from the actual inspected hashes.
  if (requireUpdaterManifest) requiredFiles.push('latest-mac.yml');

  for (const fileName of requiredFiles) {
    const filePath = path.join(releaseDir, fileName);
    if (!fs.existsSync(filePath)) {
      error(`Missing macOS updater artifact: ${filePath}`);
      process.exit(1);
    }
  }
}

function getMissingMacNotarizationEnvVars(env = process.env) {
  return /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(env.APPLE_NOTARY_PROFILE || '') ? [] : ['APPLE_NOTARY_PROFILE'];
}

function assertMacNotarizationCredentials() {
  if (process.platform !== 'darwin') {
    return;
  }

  const missingVars = getMissingMacNotarizationEnvVars();
  if (missingVars.length === 0) {
    return;
  }

  throw new Error(
    `macOS release packaging requires notarization credentials. Missing: ${missingVars.join(', ')}`
  );
}

function verifyMacCodeSigning(releaseDir) {
  const arch = process.arch === 'arm64' ? 'arm64' : 'x64';
  const appPath = path.join(releaseDir, `mac-${arch}`, 'Aglit AI.app');
  if (!fs.existsSync(appPath)) {
    error(`Mac app bundle not found for signature verification: ${appPath}`);
    process.exit(1);
  }

  const args = ['--display', '--verbose=5', appPath];
  const result = spawnSync('codesign', args, {
    encoding: 'utf8',
    cwd: process.cwd(),
    env: process.env,
    maxBuffer: 4 * 1024 * 1024,
  });

  const output = `${result.stdout || ''}${result.stderr || ''}`;
  if (result.status !== 0) {
    error('Failed to run codesign verification on packaged app.');
    if (output) {
      log(output.trim());
    }
    process.exit(1);
  }

  if (/Signature=adhoc/i.test(output)) {
    error('Packaged mac app is ad-hoc signed. This build must be rejected.');
    process.exit(1);
  }

  if (/TeamIdentifier=not set/.test(output)) {
    error('Packaged mac app has no TeamIdentifier. This build must be rejected.');
    process.exit(1);
  }

  if (!/TeamIdentifier=/.test(output)) {
    error('Packaged mac app is missing signature metadata. This build must be rejected.');
    process.exit(1);
  }
}

function verifyMacNotarization(releaseDir) {
  const arch = process.arch === 'arm64' ? 'arm64' : 'x64';
  const appPath = path.join(releaseDir, `mac-${arch}`, 'Aglit AI.app');
  if (!fs.existsSync(appPath)) {
    error(`Mac app bundle not found for notarization verification: ${appPath}`);
    process.exit(1);
  }

  const staplerResult = spawnSync('xcrun', ['stapler', 'validate', appPath], {
    encoding: 'utf8',
    cwd: process.cwd(),
    env: process.env,
    maxBuffer: 4 * 1024 * 1024,
  });
  const staplerOutput = `${staplerResult.stdout || ''}${staplerResult.stderr || ''}`.trim();
  if (staplerResult.status !== 0) {
    error('Packaged mac app failed notarization staple validation.');
    if (staplerOutput) {
      log(staplerOutput);
    }
    process.exit(1);
  }

  const spctlResult = spawnSync(
    '/usr/sbin/spctl',
    ['--assess', '--type', 'execute', '--verbose=4', appPath],
    {
      encoding: 'utf8',
      cwd: process.cwd(),
      env: process.env,
      maxBuffer: 4 * 1024 * 1024,
    }
  );
  const spctlOutput = `${spctlResult.stdout || ''}${spctlResult.stderr || ''}`.trim();
  if (spctlResult.status !== 0) {
    error('Packaged mac app failed Gatekeeper assessment.');
    if (spctlOutput) {
      log(spctlOutput);
    }
    process.exit(1);
  }

  if (/Unnotarized Developer ID/i.test(spctlOutput)) {
    error('Packaged mac app is signed but not notarized.');
    log(spctlOutput);
    process.exit(1);
  }
}

function assertMacReleasePublishReady(repo = RELEASE_REPO) {
  if (process.platform !== 'darwin' || repo !== RELEASE_REPO) {
    return;
  }

  const missingVars = getMissingMacNotarizationEnvVars();
  if (missingVars.length > 0) {
    throw new Error(
      `Refusing to publish macOS release without notarization credentials. Missing: ${missingVars.join(
        ', '
      )}`
    );
  }

  const releaseDir = getReleaseDir();
  verifyMacCodeSigning(releaseDir);
  verifyMacNotarization(releaseDir);
}

function generateReleaseNotes(version, { required = false } = {}) {
  log('Generating release notes...');
  let previousTag = null;
  try {
    previousTag = runGit('git describe --abbrev=0 --tags');
    log(`Previous tag detected: ${previousTag}`);
  } catch {
    log('No previous tag found; generating initial release notes');
  }

  const logRange = previousTag ? `${previousTag}..HEAD` : '';
  let rawCommits = '';
  try {
    const logCommand = logRange
      ? `git log ${logRange} --pretty=format:%s --no-merges`
      : 'git log --pretty=format:%s --no-merges';
    rawCommits = runGit(logCommand);
  } catch {
    rawCommits = '';
  }

  const commitLines = rawCommits
    .split('\n')
    .map(line => line.trim())
    .filter(Boolean);

  const sections = {
    Features: [],
    Fixes: [],
    Improvements: [],
    Documentation: [],
    Maintenance: [],
    Other: [],
  };

  const prefixMap = {
    feat: 'Features',
    feature: 'Features',
    fix: 'Fixes',
    hotfix: 'Fixes',
    perf: 'Improvements',
    refactor: 'Improvements',
    improvement: 'Improvements',
    docs: 'Documentation',
    doc: 'Documentation',
    chore: 'Maintenance',
    build: 'Maintenance',
    ci: 'Maintenance',
    test: 'Maintenance',
  };

  commitLines.forEach(line => {
    const match = line.match(/^([a-zA-Z]+)(\([^)]+\))?:\s*(.+)$/);
    const prefix = match ? match[1].toLowerCase() : null;
    const message = match ? match[3].trim() : line;
    const section = prefixMap[prefix] || 'Other';
    sections[section].push(message);
  });

  const orderedSections = [
    'Features',
    'Fixes',
    'Improvements',
    'Documentation',
    'Maintenance',
    'Other',
  ];

  const commitSha = runGit('git rev-parse --short HEAD');
  const compareLink =
    previousTag && commitSha
      ? `https://github.com/Aglit-AI/aglit-ai/compare/${previousTag}...${commitSha}`
      : null;

  let notes = '';
  if (required) {
    notes += '<!-- REQUIRED_UPDATE -->\n';
  }
  notes += `## Desktop App ${version}\n\n`;
  if (previousTag && compareLink) {
    notes += `Changes since [${previousTag}](${compareLink})\n\n`;
  }

  const hasCommits = commitLines.length > 0;
  if (!hasCommits) {
    notes += '_No code changes since the previous release._\n\n';
  } else {
    orderedSections.forEach(section => {
      const items = sections[section];
      if (!items.length) {
        return;
      }
      notes += `### ${section}\n`;
      items.forEach(item => {
        notes += `- ${item}\n`;
      });
      notes += '\n';
    });
  }

  notes += '### Build Info\n';
  notes += `- Source commit: ${commitSha}\n`;
  notes += `- Build date: ${new Date().toISOString()}\n`;

  const releaseDir = getReleaseDir();
  fs.mkdirSync(releaseDir, { recursive: true });
  const notesPath = path.join(releaseDir, 'release-notes.md');
  fs.writeFileSync(notesPath, notes.trim() + '\n', 'utf8');

  log(`Release notes written to ${notesPath}`);
  return { notesPath, previousTag, compareLink };
}

async function createGitHubRelease() {
  throw new Error('Direct installer uploads are disabled. Use pnpm --filter @aglit-ai/desktop-app release:github --platform mac|win, optionally with --release-dir <absolute-directory>. This target inspects the actual payload before upload and publishes through the release workflow.');
}

function commitAndPush(version) {
  log('Committing version bump...');

  // Commit the version bump
  const manifestPaths = collectVenvManifestPaths();
  const packageRoot = path.join(__dirname, '..');
  const packageJsonRel = path.relative(process.cwd(), path.join(packageRoot, 'package.json'));
  run(`git add ${quote(packageJsonRel)}`);

  for (const manifestPath of manifestPaths) {
    const relPath = path.relative(process.cwd(), manifestPath);
    // Manifest files may live under ignored directories; force-add them when present.
    tryRun(`git add -f ${quote(relPath)}`, { silent: true });
  }
  run(`git commit -m "chore: bump version to ${version} [skip ci]"`);

  // Create and push tag
  const branch = getCurrentBranch();
  const tagName = `v${version}`;
  ensureTag(tagName);
  run(`git push origin ${branch}`);
  run(`git push origin ${tagName}`);

  success('Version committed and pushed');
}

function publishGitHubRelease(tagName, repo = RELEASE_REPO) {
  if (['Aglit-AI/desktop-app-release', 'Aglit-AI/desktop-app-release-mac', 'Aglit-AI/desktop-app-release-win', 'Aglit-AI/desktop-app-release-linux'].includes(repo))
    throw new Error('Installer publication requires the package GitHub release workflow');
  if (!tagName) {
    throw new Error('Missing release tag name for publish step');
  }
  assertMacReleasePublishReady(repo);
  run(`gh release edit ${quote(tagName)} --draft=false --repo ${quote(repo)}`, {
    stdio: 'inherit',
  });
  success(`GitHub release created: https://github.com/${repo}/releases/tag/${tagName}`);
}

function generateRuntimeAssetReleaseNotes(version) {
  const releaseDir = getReleaseDir();
  fs.mkdirSync(releaseDir, { recursive: true });
  const notesPath = path.join(releaseDir, 'runtime-assets-release-notes.md');
  const notes = [
    `## Desktop Runtime Assets (${process.platform})`,
    '',
    `- Version reference: ${version || 'unknown'}`,
    `- Build date: ${new Date().toISOString()}`,
    '',
    'Runtime model/dependency archives used by packaged desktop builds.',
  ].join('\n');
  fs.writeFileSync(notesPath, `${notes}\n`, 'utf8');
  return notesPath;
}

async function uploadRuntimeAssetsRelease({ version, publish = true } = {}) {
  const releaseDir = getReleaseDir();
  fs.mkdirSync(releaseDir, { recursive: true });
  ensureDesktopUpdateReposPrivate(version);
  const runtimeMappings = collectRuntimeAssetMappings();
  if (runtimeMappings.length === 0) {
    throw new Error('No runtime assets were discovered for upload.');
  }

  assertRequiredRuntimeAssets(runtimeMappings);
  const stagedRuntimeAssets = stageRuntimeAssets(releaseDir, runtimeMappings);
  const localRuntimeManifest = buildRuntimeAssetManifest(stagedRuntimeAssets);
  const localRuntimeManifestPath = writeRuntimeAssetManifest(releaseDir, localRuntimeManifest);
  const runtimeTarget = resolveRuntimeAssetReleaseTarget(version);
  const runtimeReleaseName = `Desktop Runtime Assets ${runtimeTarget.tagName}`;
  const notesPath = generateRuntimeAssetReleaseNotes(version);

  const runtimeReleaseMetadata = ensureReleaseExists({
    tagName: runtimeTarget.tagName,
    repo: runtimeTarget.repo,
    title: runtimeReleaseName,
    notesPath,
    draft: true,
  });

  let uploadPaths = [...stagedRuntimeAssets, localRuntimeManifestPath];
  if (runtimeReleaseMetadata.exists) {
    const remoteRuntimeManifest = readRuntimeAssetManifestFromRelease(
      runtimeTarget.tagName,
      runtimeTarget.repo
    );
    const runtimeDiff = diffRuntimeAssetManifests(localRuntimeManifest, remoteRuntimeManifest);
    if (!runtimeDiff.hasChanges) {
      log(
        `Runtime assets unchanged in ${runtimeTarget.repo}/${runtimeTarget.tagName}; skipping upload.`
      );
      uploadPaths = [];
    } else {
      uploadPaths = stagedRuntimeAssets.filter(assetPath =>
        runtimeDiff.changedNames.has(path.basename(assetPath))
      );
      uploadPaths.push(localRuntimeManifestPath);
      log(`Runtime assets changed (${uploadPaths.length - 1} file(s)); uploading updates.`);
    }
  }

  if (uploadPaths.length > 0) {
    await uploadAssetsInParallel(runtimeTarget.tagName, uploadPaths, {
      concurrency: parseUploadConcurrency(),
      label: 'runtime asset',
      repo: runtimeTarget.repo,
      clobber: true,
    });
  }

  if (publish && runtimeReleaseMetadata.isDraft) {
    publishGitHubRelease(runtimeTarget.tagName, runtimeTarget.repo);
  }

  return {
    version,
    tagName: runtimeTarget.tagName,
    repo: runtimeTarget.repo,
    uploadedCount: uploadPaths.length,
    published: publish,
    url: `https://github.com/${runtimeTarget.repo}/releases/tag/${runtimeTarget.tagName}`,
  };
}

function generateRuntimeToolReleaseNotes(version) {
  const releaseDir = getReleaseDir();
  fs.mkdirSync(releaseDir, { recursive: true });
  const notesPath = path.join(releaseDir, 'runtime-tools-release-notes.md');
  const notes = [
    `## Desktop Runtime Tools (${process.platform}/${process.arch})`,
    '',
    `- Version reference: ${version || 'unknown'}`,
    `- Build date: ${new Date().toISOString()}`,
    '',
    'Provider CLI, cloudflared, python-standalone, and venv manifest dependencies used by desktop app at startup.',
  ].join('\n');
  fs.writeFileSync(notesPath, `${notes}\n`, 'utf8');
  return notesPath;
}

async function uploadRuntimeToolsRelease({ version, publish = true } = {}) {
  const releaseDir = getReleaseDir();
  fs.mkdirSync(releaseDir, { recursive: true });
  const runtimeToolBundle = stageRuntimeToolsBundle(releaseDir, { forceRebuild: true });
  const runtimeToolTarget = resolveRuntimeToolReleaseTarget(version);
  const runtimeToolReleaseName = `Desktop Runtime Tools ${runtimeToolTarget.tagName}`;
  const notesPath = generateRuntimeToolReleaseNotes(version);

  const runtimeToolReleaseMetadata = ensureReleaseExists({
    tagName: runtimeToolTarget.tagName,
    repo: runtimeToolTarget.repo,
    title: runtimeToolReleaseName,
    notesPath,
    draft: true,
  });

  let uploadPaths = [runtimeToolBundle.archivePath, runtimeToolBundle.manifestPath];
  if (runtimeToolReleaseMetadata.exists) {
    const remoteRuntimeToolManifest = readRuntimeToolManifestFromRelease(
      runtimeToolTarget.tagName,
      runtimeToolTarget.repo
    );
    const localFingerprint = normalizeOptionalString(runtimeToolBundle.manifest?.fingerprint);
    const remoteFingerprint = normalizeOptionalString(remoteRuntimeToolManifest?.fingerprint);
    if (localFingerprint && remoteFingerprint && localFingerprint === remoteFingerprint) {
      log(
        `Runtime tools unchanged in ${runtimeToolTarget.repo}/${runtimeToolTarget.tagName}; skipping upload.`
      );
      uploadPaths = [];
    } else {
      log(`Runtime tools changed; uploading updates.`);
    }
  }

  if (uploadPaths.length > 0) {
    await uploadAssetsInParallel(runtimeToolTarget.tagName, uploadPaths, {
      concurrency: parseUploadConcurrency(),
      label: 'runtime tool',
      repo: runtimeToolTarget.repo,
      clobber: true,
    });
  }

  if (publish && runtimeToolReleaseMetadata.isDraft) {
    publishGitHubRelease(runtimeToolTarget.tagName, runtimeToolTarget.repo);
  }

  return {
    version,
    tagName: runtimeToolTarget.tagName,
    repo: runtimeToolTarget.repo,
    uploadedCount: uploadPaths.length,
    published: publish,
    url: `https://github.com/${runtimeToolTarget.repo}/releases/tag/${runtimeToolTarget.tagName}`,
  };
}

function showHelp() {
  console.log(`
🚀 Desktop App Deployment

Usage: pnpm run deploy [version-type] [options]
  --deploy-config-root <absolute-path>  Existing operator env and managed identity configuration
  --reuse-managed-fast-payload          Verify and reuse the recorded source/check/UI/delta plan

Version Types:
  patch (default) - Increment patch version (0.1.0 → 0.1.1)
  minor           - Increment minor version (0.1.0 → 0.2.0)
  major           - Increment major version (0.1.0 → 1.0.0)

		Options:
		  --dry-run, -n   - Show what would happen without making changes
		  --build-only    - Build + package locally; skip GitHub release and git pushes
		  --runtime-assets-only, --models-only
		                  - Upload runtime/model assets only (skip app packaging + notarization + git)
		  --sign          - With --build-only, force codesign + notarization (slower)
		  --no-sign       - Skip codesign + notarization (fast local build)
		  --force-unlock  - Deprecated/ignored; verified dead owners are reclaimed, live/unknown owners preserved
		  --skip-checks   - Skip pre-build type/lint checks
		  --security-scan - Scan existing local release artifacts for leaked credentials (no build/publish)
		  --no-bump       - Keep current package.json version (no version bump commit)
		  --no-pull       - Skip syncing with origin before deploying
		  --skip-startup-cleanup - Skip early deploy-source cleanup and worktree inventory
		  AGLIT_DEPLOY_LOCK_WAIT_MS - Lock wait in milliseconds, integer 0..7200000 (default 7200000; 0 fails if occupied)
		  --required      - Mark this release as a required update (blocks app until installed)
		  --managed-rollout
		                  - Fast mac-only managed rollout. Legacy GitHub release flow is skipped.
		  --managed-host <magicDnsName>
		                  - Restrict managed rollout to one Tailscale MagicDNS host; upload once and fan out to enabled guest VMs
		  --managed-device <deviceId>
		                  - Resolve the owning host for one managed device, then fan out to enabled guest VMs
		  --tags <tag[,tag...]>
		                  - Target managed rollout entries tagged with the given labels (for example: canary)
		  --os <mac|win|linux>
		                  - Restrict managed rollout targets to one platform
		  --managed-all   - Roll out to all enabled managed mac hosts
		  --force-rebuild-managed
		                  - Ignore any reusable managed bundle for the current commit and rebuild locally
		  --managed-unpacked-runtime-only
		                  - Legacy source-build option; Mac/Windows device installation now requires --managed-release-archive
		  --managed-full-bundle
		                  - Legacy build option; shared release archives always stage a coherent full bundle
		  --managed-release-archive <absolute.zip>
		                  - Consume the standard release ZIP without a managed-only build or re-signing
		                  - Managed Mac guests verify Developer ID/hardened runtime without Apple notarization
		  --managed-release-sha256 <sha256> --managed-release-source <commit>
		                  - Required reviewed hash/source; requires --os mac|win and explicit --managed-device targets
		                  - With --build-only: validate locally without changing any device
		  --managed-release-allow-unsigned-windows
		                  - Explicitly retain unsigned Windows releases; invalid signatures still fail
		  --allow-active-work-promotion
		                  - Managed macOS maintenance only: explicitly interrupt active/stale runtime work during promotion
		  --allow-disruptive-linux-cutover
		                  - Managed Linux bootstrap/maintenance only: permit legacy app/tunnel restart cutover
		  --allow-disruptive-windows-cutover
		                  - Managed Windows bootstrap/maintenance only: permit legacy app/tunnel restart cutover
		  --skip-public-api-remote-access-deploy
		                  - Managed rollout only: do not deploy the public API remote-access bundle for stable /devices/... aliases
		  --skip-managed-email-group-check
		                  - Skip Google Group sanity checks for primary-assistant email triggers
		  --watch-canary-health
		                  - After managed rollout, poll stable public health aliases for selected managed devices
		  (Windows) Signing defaults to off. Set AGLIT_FORCE_WIN_SIGN=1 to enable.

	Examples:
	  pnpm run deploy                    # Patch version bump
	  pnpm run deploy minor              # Minor version bump
	  pnpm run deploy major              # Major version bump
	  pnpm run deploy --security-scan    # Validate local release artifacts only
	  pnpm run deploy --dry-run          # Test without changes
	  pnpm run deploy minor --dry-run    # Test minor bump
	  pnpm run deploy --required         # Required update release
	  pnpm run deploy --models-only      # Publish runtime/model assets only
	  pnpm run deploy --managed-rollout  # Fast managed rollout to enabled mac hosts

This command will:
1. Run lint and type checks (unless --skip-checks is set)
2. Either:
   - legacy mode: bump version, package installers, publish GitHub releases, push git tags
   - managed mode: do the same release publish flow, then deploy that packaged mac app to managed guest VMs
Full app installers publish through the qualified GitHub release path.
3. Validate packaged artifacts for leaked credentials and personal identifiers

	Requirements:
	- GitHub CLI (gh) must be installed and authenticated for legacy release mode
	- Must be run from the desktop-app package directory
	`);
}

function sha256Path(filePath) {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

function extractCommittedSource(sourceCommit, sourceRoot) {
  return new Promise((resolve, reject) => {
    // Deployment builds never consume repository documentation. Some documentation trees contain
    // gigabytes of E2E screenshots, so archiving the whole commit adds minutes of disk I/O and can
    // exhaust a canary host before compilation even starts. Build the archive from its top-level
    // entries while omitting only explicitly non-runtime trees; this preserves every package and
    // root build/config file without maintaining a fragile package allowlist.
    const excludedTopLevelEntries = new Set(['docs', 'test-coverage-reports']);
    const committedTopLevelEntries = execFileSync('git', ['ls-tree', '--name-only', sourceCommit], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
    })
      .split(/\r?\n/u)
      .map(entry => entry.trim())
      .filter(entry => entry && !excludedTopLevelEntries.has(entry));
    const profile = JSON.parse(execFileSync('git', ['show', `${sourceCommit}:scripts/dev/task-worktree-profile.json`], {
      cwd: REPO_ROOT, encoding: 'utf8', maxBuffer: 65536,
    }));
    if (profile.version !== 1 || !Array.isArray(profile.alwaysExcludes) || !Array.isArray(profile.mediaExcludes) ||
        ![...profile.alwaysExcludes, ...profile.mediaExcludes].every(value => typeof value === 'string' && value.length <= 4096 && !/[\r\n\0]/.test(value))) {
      throw new Error('Committed task source exclusion profile is invalid.');
    }
    const exclusions = [...new Set([...profile.alwaysExcludes, ...profile.mediaExcludes]
      .flatMap(pattern => pattern.startsWith('**/') ? [pattern, pattern.slice(3)] : [pattern]))];
    const archive = spawn(
      'git',
      ['archive', '--format=tar', sourceCommit, '--', ...committedTopLevelEntries],
      {
        cwd: REPO_ROOT,
        stdio: ['ignore', 'pipe', 'pipe'],
      }
    );
    const extract = spawn('tar', [...exclusions.flatMap(pattern => ['--exclude', pattern]), '-xf', '-', '-C', sourceRoot], {
      stdio: ['pipe', 'inherit', 'pipe'],
    });
    let archiveExitCode = null;
    let extractExitCode = null;
    let archiveStderr = '';
    let extractStderr = '';
    let settled = false;

    archive.stderr.on('data', chunk => {
      archiveStderr = (archiveStderr + chunk.toString()).slice(0, 16384);
    });
    extract.stderr.on('data', chunk => {
      extractStderr = (extractStderr + chunk.toString()).slice(0, 16384);
    });
    extract.stdin.on('error', error => {
      if (error?.code !== 'EPIPE' && !settled) {
        settled = true;
        archive.kill('SIGTERM');
        reject(error);
      }
    });
    archive.on('error', error => {
      if (!settled) {
        settled = true;
        extract.kill('SIGTERM');
        reject(error);
      }
    });
    extract.on('error', error => {
      if (!settled) {
        settled = true;
        archive.kill('SIGTERM');
        reject(error);
      }
    });

    const finish = () => {
      if (settled || archiveExitCode === null || extractExitCode === null) {
        return;
      }
      settled = true;
      if (archiveExitCode === 0 && extractExitCode === 0) {
        resolve();
        return;
      }
      reject(
        new Error(
          `Committed source extraction failed (git archive ${archiveExitCode}, tar ${extractExitCode}). ` +
            `${archiveStderr.trim()} ${extractStderr.trim()}`.trim()
        )
      );
    };

    archive.on('close', code => {
      archiveExitCode = code;
      finish();
    });
    extract.on('close', code => {
      extractExitCode = code;
      finish();
    });
    archive.stdout.pipe(extract.stdin);
  });
}

const COMMITTED_SOURCE_CACHE_SCHEMA_VERSION = 2;
const COMMITTED_SOURCE_CACHE_LOCK_STALE_MS = 30 * 60 * 1000;
const COMMITTED_SOURCE_CACHE_LOCK_WAIT_MS = 10 * 60 * 1000;
// A prepared entry is currently about 5-6 GiB. Retaining three can consume the
// entire free-space reserve on managed VMs before the isolated guest stage is
// created. One completed tree is sufficient for exact-lock dependency reuse;
// the active stage is retained separately below while its rollout is running.
const COMMITTED_SOURCE_CACHE_ENTRIES_TO_KEEP = 1;

async function acquireNativeRecoveryDependencyStore(sourceCommit) {
  const authorizationFile = process.env.AGLIT_PIPELINE_NATIVE_RECOVERY_AUTHORIZATION;
  if (!authorizationFile) return null;
  const { authorizeNativeRecovery } = require('../../../scripts/deploy/pipeline-release-authorize.cjs');
  const { read } = require('../../../scripts/deploy/pipeline-native-recovery-store.cjs');
  const authorization = await authorizeNativeRecovery();
  const binding = JSON.parse(read(authorizationFile, 32768));
  if (authorization.sourceSha !== sourceCommit || binding.configPath !== process.env.AGLIT_PIPELINE_RUNNER_CONFIG) {
    throw new Error('Original native dependency-store authorization required');
  }
  const config = JSON.parse(read(binding.configPath));
  const root = require('../../../scripts/deploy/pipeline-build-lane.cjs').pipelineRoot(config);
  const stat = fs.lstatSync(root);
  if (!stat.isDirectory() || stat.isSymbolicLink() || fs.realpathSync(root) !== root ||
      (stat.mode & 0o077) || process.getuid && stat.uid !== process.getuid()) {
    throw new Error('Original private Pipeline package-store root required');
  }
  const store = path.join(root, 'shared', 'package-store');
  assertGeneratedOutputsExcludedFromGit([store]);
  const { acquireStore, assertCapacity } = require('../../../scripts/deploy/pipeline-package-store.cjs');
  const authorize = async () => {
    const current = await authorizeNativeRecovery();
    if (current.jobId !== authorization.jobId || current.sourceSha !== sourceCommit) {
      throw new Error('Original native dependency-store owner changed');
    }
  };
  const close = await acquireStore({ store, jobId: authorization.jobId, authorize });
  try { await assertCapacity(store); await authorize(); return { store, close }; }
  catch (error) { close(); throw error; }
}

function findReusableCommittedSourceDependencies({
  committedSourceRoot,
  sourceLockfileSha256,
  excludedStageRoot,
  dependencyScope = 'desktop',
}) {
  if (!fs.existsSync(committedSourceRoot)) {
    return null;
  }
  const candidates = fs
    .readdirSync(committedSourceRoot, { withFileTypes: true })
    .filter(entry => entry.isDirectory() && entry.name.startsWith('cache-'))
    .map(entry => {
      const stageRoot = path.join(committedSourceRoot, entry.name);
      const manifest = readCommittedSourceManifest(
        path.join(stageRoot, 'committed-source-manifest.json')
      );
      return {
        stageRoot,
        manifest,
        completed: manifest?.status === 'completed' || manifest?.dependenciesStatus === 'completed',
        buildOutputsCompleted: manifest?.status === 'completed',
        mtimeMs: fs.statSync(stageRoot).mtimeMs,
      };
    })
    .filter(({ stageRoot, manifest }) => {
      if (stageRoot === excludedStageRoot || !manifest) {
        return false;
      }
      const candidateSourceRoot = manifest.sourceRoot;
      return (
        manifest.schemaVersion === COMMITTED_SOURCE_CACHE_SCHEMA_VERSION &&
        (manifest.dependencyScope || 'desktop') === dependencyScope &&
        (manifest.status === 'completed' ||
          manifest.status === 'preparing' ||
          manifest.dependenciesStatus === 'completed') &&
        !fs.existsSync(`${stageRoot}.lock`) &&
        manifest.sourceLockfileSha256 === sourceLockfileSha256 &&
        typeof candidateSourceRoot === 'string' &&
        fs.existsSync(path.join(candidateSourceRoot, 'node_modules')) &&
        fs.existsSync(path.join(candidateSourceRoot, 'pnpm-lock.yaml')) &&
        sha256Path(path.join(candidateSourceRoot, 'pnpm-lock.yaml')) === sourceLockfileSha256
      );
    })
    .sort(
      (left, right) =>
        Number(right.completed) - Number(left.completed) || right.mtimeMs - left.mtimeMs
    );
  const candidate = candidates[0];
  return candidate
    ? {
        sourceRoot: candidate.manifest.sourceRoot,
        completed: candidate.completed,
        buildOutputsCompleted: candidate.buildOutputsCompleted,
      }
    : null;
}

function seedCommittedSourceDependencies({ sourceRoot, reusableSourceRoot }) {
  if (!reusableSourceRoot || process.platform !== 'darwin') {
    return 0;
  }
  const find = spawnSync(
    'find',
    [reusableSourceRoot, '-type', 'd', '-name', 'node_modules', '-prune', '-print0'],
    { encoding: 'buffer', maxBuffer: 64 * 1024 * 1024 }
  );
  if (find.status !== 0) {
    warn(`Unable to enumerate reusable committed-source dependencies; pnpm will install normally.`);
    return 0;
  }
  const reusableRoots = find.stdout
    .toString('utf8')
    .split('\0')
    .filter(Boolean)
    .sort((left, right) => left.length - right.length);
  let seeded = 0;
  for (const reusableNodeModules of reusableRoots) {
    const relativePath = path.relative(reusableSourceRoot, reusableNodeModules);
    const destination = path.join(sourceRoot, relativePath);
    if (fs.existsSync(destination)) {
      continue;
    }
    fs.mkdirSync(path.dirname(destination), { recursive: true });
    try {
      // A completed cache is no longer serving a build once the global heavy-deploy lease admits
      // this rollout. Transfer ownership of its dependency trees with same-volume renames instead
      // of clone-copying millions of pnpm entries. Even APFS clone copies must enumerate every
      // inode, which drove fseventsd above two cores and made the interactive VM unusable.
      fs.renameSync(reusableNodeModules, destination);
    } catch (error) {
      warn(
        `Unable to transfer reusable dependency tree ${relativePath}; pnpm will repair it normally. ${
          error instanceof Error ? error.message : String(error)
        }`
      );
      fs.rmSync(destination, { recursive: true, force: true });
      continue;
    }
    seeded += 1;
  }
  return seeded;
}

const COMMITTED_SOURCE_REUSABLE_BUILD_OUTPUTS = [
  'packages/types/dist',
  'packages/crypto/dist',
  'packages/sdk/dist',
  'packages/public-api-client/dist',
  'packages/pipeline-app/workspaces/aglit/dist',
  'packages/pipeline-app/workspaces/enterprise/dist',
  'packages/desktop-app/dist',
  'packages/desktop-app/api/dist',
  'packages/desktop-app/dist-electron',
];

function seedCommittedSourceBuildOutputs({ sourceRoot, reusableSourceRoot }) {
  if (!reusableSourceRoot || process.platform !== 'darwin') {
    return 0;
  }
  let seeded = 0;
  for (const relativePath of COMMITTED_SOURCE_REUSABLE_BUILD_OUTPUTS) {
    const reusableOutput = path.join(reusableSourceRoot, relativePath);
    const destination = path.join(sourceRoot, relativePath);
    if (!fs.existsSync(reusableOutput) || fs.existsSync(destination)) {
      continue;
    }
    fs.mkdirSync(path.dirname(destination), { recursive: true });
    const clone = spawnSync('cp', ['-cR', reusableOutput, destination], {
      stdio: 'ignore',
    });
    if (clone.status !== 0) {
      warn(`Unable to clone reusable build output ${relativePath}; it will be rebuilt.`);
      fs.rmSync(destination, { recursive: true, force: true });
      continue;
    }
    seeded += 1;
  }
  return seeded;
}

function readCommittedSourceManifest(manifestPath) {
  try {
    return JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  } catch {
    return null;
  }
}

function findLatestCompletedCommittedSourceCommit(committedSourceRoot, sourceCommit) {
  if (!fs.existsSync(committedSourceRoot)) {
    return null;
  }
  const candidates = fs
    .readdirSync(committedSourceRoot, { withFileTypes: true })
    .filter(entry => entry.isDirectory() && entry.name.startsWith('cache-'))
    .map(entry =>
      readCommittedSourceManifest(
        path.join(committedSourceRoot, entry.name, 'committed-source-manifest.json')
      )
    )
    .filter(
      manifest =>
        manifest?.status === 'completed' &&
        manifest.runtimeBuildCompleted === true &&
        typeof manifest.sourceCommit === 'string' &&
        manifest.sourceCommit.trim().length > 0
    )
    .sort(
      (left, right) =>
        Date.parse(right.completedAt || right.createdAt || '') -
        Date.parse(left.completedAt || left.createdAt || '')
    );

  for (const manifest of candidates) {
    const candidate = manifest.sourceCommit.trim();
    if (candidate === sourceCommit) {
      return candidate;
    }
    const ancestorCheck = spawnSync(
      'git',
      ['merge-base', '--is-ancestor', candidate, sourceCommit],
      { cwd: REPO_ROOT, stdio: 'ignore' }
    );
    if (ancestorCheck.status === 0) {
      return candidate;
    }
  }
  return null;
}

function isCommittedSourceCacheValid({
  manifest,
  sourceRoot,
  provenanceHash,
  sourceCommit,
  sourceTree,
  sourceLockfileSha256,
  orchestratorCommit,
  orchestratorDeployScriptSha256,
  orchestratorBuildInfoScriptSha256,
  orchestratorRemoteMacDeployScriptSha256,
}) {
  if (
    !manifest ||
    manifest.schemaVersion !== COMMITTED_SOURCE_CACHE_SCHEMA_VERSION ||
    manifest.status !== 'completed' ||
    manifest.cacheProvenanceHash !== provenanceHash ||
    manifest.sourceCommit !== sourceCommit ||
    manifest.sourceTree !== sourceTree ||
    manifest.sourceLockfileSha256 !== sourceLockfileSha256 ||
    manifest.orchestratorCommit !== orchestratorCommit ||
    manifest.toolingOverlay?.deployScript?.orchestratorSha256 !== orchestratorDeployScriptSha256 ||
    manifest.toolingOverlay?.buildInfoScript?.orchestratorSha256 !==
      orchestratorBuildInfoScriptSha256 ||
    manifest.toolingOverlay?.remoteMacDeployScript?.orchestratorSha256 !==
      orchestratorRemoteMacDeployScriptSha256
  ) {
    return false;
  }
  const lockfilePath = path.join(sourceRoot, 'pnpm-lock.yaml');
  const deployScriptPath = path.join(sourceRoot, 'packages', 'desktop-app', 'scripts', 'deploy.js');
  const buildInfoScriptPath = path.join(
    sourceRoot,
    'packages',
    'desktop-app',
    'scripts',
    'write-build-info.js'
  );
  const remoteMacDeployScriptPath = path.join(
    sourceRoot,
    'scripts',
    'deploy',
    'deploy-remote-mac-app.sh'
  );
  return (
    fs.existsSync(path.join(sourceRoot, 'node_modules')) &&
    fs.existsSync(lockfilePath) &&
    fs.existsSync(deployScriptPath) &&
    fs.existsSync(buildInfoScriptPath) &&
    fs.existsSync(remoteMacDeployScriptPath) &&
    sha256Path(lockfilePath) === sourceLockfileSha256 &&
    sha256Path(deployScriptPath) === orchestratorDeployScriptSha256 &&
    sha256Path(buildInfoScriptPath) === orchestratorBuildInfoScriptSha256 &&
    sha256Path(remoteMacDeployScriptPath) === orchestratorRemoteMacDeployScriptSha256
  );
}

function isCommittedSourceCacheResumable({
  manifest,
  sourceRoot,
  provenanceHash,
  sourceCommit,
  sourceTree,
  sourceLockfileSha256,
  orchestratorCommit,
  orchestratorDeployScriptSha256,
  orchestratorBuildInfoScriptSha256,
  orchestratorRemoteMacDeployScriptSha256,
}) {
  if (
    !manifest ||
    manifest.schemaVersion !== COMMITTED_SOURCE_CACHE_SCHEMA_VERSION ||
    !(
      manifest.status === 'preparing' ||
      (manifest.status === 'failed' && manifest.dependenciesStatus === 'completed')
    ) ||
    manifest.cacheProvenanceHash !== provenanceHash ||
    manifest.sourceCommit !== sourceCommit ||
    manifest.sourceTree !== sourceTree ||
    manifest.sourceLockfileSha256 !== sourceLockfileSha256 ||
    manifest.orchestratorCommit !== orchestratorCommit ||
    manifest.toolingOverlay?.deployScript?.orchestratorSha256 !== orchestratorDeployScriptSha256 ||
    manifest.toolingOverlay?.buildInfoScript?.orchestratorSha256 !==
      orchestratorBuildInfoScriptSha256 ||
    manifest.toolingOverlay?.remoteMacDeployScript?.orchestratorSha256 !==
      orchestratorRemoteMacDeployScriptSha256
  ) {
    return false;
  }
  const lockfilePath = path.join(sourceRoot, 'pnpm-lock.yaml');
  const deployScriptPath = path.join(sourceRoot, 'packages', 'desktop-app', 'scripts', 'deploy.js');
  const buildInfoScriptPath = path.join(
    sourceRoot,
    'packages',
    'desktop-app',
    'scripts',
    'write-build-info.js'
  );
  const remoteMacDeployScriptPath = path.join(
    sourceRoot,
    'scripts',
    'deploy',
    'deploy-remote-mac-app.sh'
  );
  return (
    fs.existsSync(sourceRoot) &&
    fs.existsSync(lockfilePath) &&
    fs.existsSync(deployScriptPath) &&
    fs.existsSync(buildInfoScriptPath) &&
    fs.existsSync(remoteMacDeployScriptPath) &&
    sha256Path(lockfilePath) === sourceLockfileSha256 &&
    sha256Path(deployScriptPath) === orchestratorDeployScriptSha256 &&
    sha256Path(buildInfoScriptPath) === orchestratorBuildInfoScriptSha256 &&
    sha256Path(remoteMacDeployScriptPath) === orchestratorRemoteMacDeployScriptSha256
  );
}

async function acquireCommittedSourceCacheLock(lockPath) {
  const deadline = Date.now() + COMMITTED_SOURCE_CACHE_LOCK_WAIT_MS;
  while (true) {
    try {
      fs.mkdirSync(lockPath);
      fs.writeFileSync(
        path.join(lockPath, 'owner.json'),
        `${JSON.stringify({ pid: process.pid, createdAt: new Date().toISOString() }, null, 2)}\n`,
        'utf8'
      );
      return () => fs.rmSync(lockPath, { recursive: true, force: true });
    } catch (error) {
      if (error?.code !== 'EEXIST') {
        throw error;
      }
      let lockOwnerPid = null;
      try {
        const lockOwner = JSON.parse(fs.readFileSync(path.join(lockPath, 'owner.json'), 'utf8'));
        lockOwnerPid = Number(lockOwner?.pid);
      } catch {
        // A competing process may still be writing its owner record.
      }
      if (isPositiveInteger(lockOwnerPid) && !processExists(lockOwnerPid)) {
        fs.rmSync(lockPath, { recursive: true, force: true });
        continue;
      }
      let lockAgeMs = Number.POSITIVE_INFINITY;
      try {
        lockAgeMs = Date.now() - fs.statSync(lockPath).mtimeMs;
      } catch {
        // The competing process may have released the lock between checks.
      }
      if (lockAgeMs >= COMMITTED_SOURCE_CACHE_LOCK_STALE_MS) {
        fs.rmSync(lockPath, { recursive: true, force: true });
        continue;
      }
      if (Date.now() >= deadline) {
        throw new Error(`Timed out waiting for committed-source cache lock ${lockPath}.`);
      }
      await new Promise(resolve => setTimeout(resolve, 250));
    }
  }
}

function isCommittedSourceCacheInUse(stageRoot) {
  const lockPath = `${stageRoot}.lock`;
  if (!fs.existsSync(lockPath)) return false;
  try {
    const owner = JSON.parse(fs.readFileSync(path.join(lockPath, 'owner.json'), 'utf8'));
    const pid = Number(owner?.pid);
    // Preserve initializing or unrecognized locks and every live process.
    if (!isPositiveInteger(pid) || processExists(pid)) return true;
    fs.rmSync(lockPath, { recursive: true, force: true });
    return false;
  } catch {
    return fs.existsSync(lockPath);
  }
}

function pruneCommittedSourcePayloads(committedSourceRoot, activeStageId) {
  if (!fs.existsSync(committedSourceRoot)) {
    return;
  }
  const stages = fs
    .readdirSync(committedSourceRoot, { withFileTypes: true })
    .filter(entry => entry.isDirectory() && !entry.name.endsWith('.lock'))
    .map(entry => {
      const stageRoot = path.join(committedSourceRoot, entry.name);
      return {
        entry,
        stageRoot,
        manifest: readCommittedSourceManifest(
          path.join(stageRoot, 'committed-source-manifest.json')
        ),
        mtimeMs: fs.statSync(stageRoot).mtimeMs,
      };
    })
    .sort((left, right) => right.mtimeMs - left.mtimeMs);
  const retainedSources = new Set();
  const reusableStages = stages
    .filter(
      ({ entry, stageRoot, manifest }) =>
        entry.name.startsWith('cache-') &&
        (manifest?.status === 'completed' || manifest?.dependenciesStatus === 'completed') &&
        fs.existsSync(path.join(stageRoot, 'source', 'node_modules')) &&
        // Live stages are protected separately and do not consume this slot.
        // Check release artifacts only under the claimed stage lock below: a
        // dependency tree can contain hundreds of thousands of filesystem entries.
        !isCommittedSourceCacheInUse(stageRoot)
    )
    .sort(
      // A newer completed install remains reusable after a later build failure.
      // Preferring an older successful rollout here discarded the fresh lockfile's
      // dependencies at the next startup and forced another cold download/install.
      (left, right) =>
        Number(right.entry.name === activeStageId) - Number(left.entry.name === activeStageId) ||
        right.mtimeMs - left.mtimeMs
    );
  for (const { entry } of reusableStages.slice(0, COMMITTED_SOURCE_CACHE_ENTRIES_TO_KEEP)) {
    retainedSources.add(entry.name);
  }
  let removed = 0;
  for (const { entry, stageRoot, manifest } of stages) {
    // Unknown or interrupted owners are not evidence of disposable payloads.
    // Preserve the explicitly selected stage even if its lock is temporarily absent.
    if (entry.name === activeStageId || retainedSources.has(entry.name) ||
        !['completed', 'failed'].includes(manifest?.status)) continue;
    // The retained dependency stage is not a deletion candidate. Avoid walking
    // its entire installed tree merely to decide to preserve it again.
    // Claim the same lock as installers before touching payloads. A check alone
    // races another deploy acquiring the stage between the check and deletion.
    if (isCommittedSourceCacheInUse(stageRoot)) continue;
    const lockPath = `${stageRoot}.lock`;
    try {
      fs.mkdirSync(lockPath);
      fs.writeFileSync(
        path.join(lockPath, 'owner.json'),
        JSON.stringify({ pid: process.pid, createdAt: new Date().toISOString() })
      );
    } catch (error) {
      if (error.code === 'EEXIST') continue;
      throw error;
    }
    try {
      if (hasReleaseArtifacts(stageRoot)) continue;
      const removalPaths = [
        path.join(stageRoot, 'source.tar'),
        path.join(stageRoot, '.pnpm-install-store'),
        // Cache hits predate the archive exclusions; strip their unused assets too.
        path.join(stageRoot, 'source', 'docs'),
        path.join(stageRoot, 'source', 'test-coverage-reports'),
      ];
      if (!retainedSources.has(entry.name)) removalPaths.push(path.join(stageRoot, 'source'));
      for (const child of fs.readdirSync(stageRoot)) {
        if (child.startsWith('.source-prune-')) removalPaths.push(path.join(stageRoot, child));
      }
      for (const target of removalPaths) {
        if (!fs.existsSync(target)) continue;
        fs.rmSync(target, { recursive: true, force: true });
        removed += 1;
      }
    } finally {
      fs.rmSync(lockPath, { recursive: true, force: true });
    }
  }
  if (removed) log(`Removed ${removed} stale committed-source payload(s) before continuing.`);
}

function canRetireCommittedSourceDependencies(stageRoot, manifest) {
  // This narrow maintenance mode admits only the original native pipeline
  // package graph. Source exports and every non-dependency payload remain.
  const sourceRoot = path.join(stageRoot, 'source');
  const modules = path.join(sourceRoot, 'node_modules');
  const uid = process.getuid?.();
  try {
    if (process.platform !== 'darwin' || !Number.isInteger(uid) || manifest?.schemaVersion !== 2 ||
        !/^[a-f0-9]{40}$/.test(manifest.sourceCommit || '') ||
        !/^[a-f0-9]{64}$/.test(manifest.cacheProvenanceHash || '') ||
        path.basename(stageRoot) !== `cache-${manifest.sourceCommit.slice(0, 12)}-${manifest.cacheProvenanceHash.slice(0, 16)}` ||
        manifest.sourceRoot !== sourceRoot || fs.realpathSync(sourceRoot) !== sourceRoot ||
        fs.realpathSync(modules) !== modules) return false;
    const graph = fs.lstatSync(modules);
    if (!graph.isDirectory() || graph.uid !== uid || graph.mode & 0o022) return false;
    const readOwned = (file, maximum) => {
      const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
      try {
        const before = fs.fstatSync(fd);
        if (!before.isFile() || before.uid !== uid || before.nlink !== 1 || before.mode & 0o022 ||
            before.size <= 0 || before.size > maximum) throw Error('Unknown native dependency input');
        const bytes = fs.readFileSync(fd), after = fs.fstatSync(fd);
        if (bytes.length !== before.size || after.ino !== before.ino || after.size !== before.size ||
            after.mtimeMs !== before.mtimeMs || after.ctimeMs !== before.ctimeMs) throw Error('Dependency input changed');
        return bytes;
      } finally { fs.closeSync(fd); }
    };
    const metadata = JSON.parse(readOwned(path.join(modules, '.modules.yaml'), 4 * 1024 ** 2).toString('utf8'));
    if (!/^pnpm@(?:11|12)\.\d+\.\d+$/.test(metadata.packageManager || '') ||
        !path.isAbsolute(metadata.storeDir || '') || path.basename(metadata.storeDir) !== 'v11') return false;
    const privateStore = metadata.storeDir === path.join(stageRoot, '.pnpm-install-store', 'v11');
    if (privateStore) {
      // Original pnpm11 exports used a stage-local disposable install store.
      // Its later removal does not turn the terminal dependency graph into source.
      if (!/^pnpm@11\.\d+\.\d+$/.test(metadata.packageManager) ||
          metadata.nodeLinker !== 'hoisted' || metadata.virtualStoreDir !== '.pnpm' ||
          manifest.dependenciesStatus !== 'completed') return false;
      for (const location of [path.dirname(metadata.storeDir), metadata.storeDir]) {
        try {
          const store = fs.lstatSync(location);
          if (!store.isDirectory() || store.uid !== uid || store.mode & 0o022 ||
              fs.realpathSync(location) !== location) return false;
        } catch (error) { if (error.code !== 'ENOENT') return false; }
      }
    } else {
      if (path.basename(path.dirname(metadata.storeDir)) !== 'package-store' ||
          fs.realpathSync(metadata.storeDir) !== metadata.storeDir) return false;
      const store = fs.statSync(metadata.storeDir);
      if (!store.isDirectory() || store.uid !== uid || store.mode & 0o022) return false;
    }
    if (!/^[a-f0-9]{64}$/.test(manifest.sourceLockfileSha256 || '') ||
        crypto.createHash('sha256').update(readOwned(path.join(sourceRoot, 'pnpm-lock.yaml'), 32 * 1024 ** 2)).digest('hex') !== manifest.sourceLockfileSha256) return false;
    return true;
  } catch { return false; }
}

function committedSourceNativeReferencesClosed(stageRoot) {
  // A stopped installer lock is insufficient: preserve any native source cwd,
  // process argument, open file or mapping. Never print process/file inventories.
  if (process.platform !== 'darwin') return false;
  try {
    const snapshot = spawnSync('/bin/ps', ['-axo', 'pid=,ppid=,command='], {
      timeout: 10000, maxBuffer: 8 * 1024 ** 2, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
    });
    if (snapshot.error || snapshot.status !== 0 || snapshot.stderr || !snapshot.stdout) return false;
    const rows = new Map();
    for (const line of snapshot.stdout.trim().split('\n')) {
      const match = /^\s*(\d+)\s+(\d+)\s+(.+)$/.exec(line);
      if (!match) return false;
      rows.set(Number(match[1]), { parent: Number(match[2]), command: match[3] });
    }
    const ancestors = new Set([process.pid]);
    let parent = process.ppid;
    while (parent > 0 && !ancestors.has(parent)) {
      const row = rows.get(parent);
      if (!row) return false;
      ancestors.add(parent); parent = row.parent;
    }
    for (const [pid, row] of rows) if (!ancestors.has(pid) && row.command.includes(stageRoot)) return false;
    const native = spawnSync('/usr/sbin/lsof', ['-nP', '-Fpn'], {
      timeout: 45000, maxBuffer: 64 * 1024 ** 2, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
    });
    if (native.error || native.status !== 0 || native.stderr || !native.stdout) return false;
    let pid;
    for (const line of native.stdout.split('\n')) {
      if (/^p\d+$/.test(line)) pid = Number(line.slice(1));
      else if (line.startsWith('n')) {
        const name = line.slice(1);
        if (!ancestors.has(pid) && (name === stageRoot || name.startsWith(stageRoot + '/'))) return false;
      }
    }
    return true;
  } catch { return false; }
}

function pruneCommittedSourceCacheForDiskPressure(committedSourceRoot, completedEntriesToKeep = 1, { dependenciesOnly = false } = {}) {
  if (!fs.existsSync(committedSourceRoot)) {
    return { removed: 0, retained: 0, skippedLocked: 0, retainedArtifacts: 0, skippedUnsettled: 0 };
  }
  const keepCount = Math.max(0, Number.parseInt(String(completedEntriesToKeep), 10) || 0);
  const stages = fs
    .readdirSync(committedSourceRoot, { withFileTypes: true })
    .filter(entry => entry.isDirectory() && entry.name.startsWith('cache-') && !entry.name.endsWith('.lock'))
    .map(entry => {
      const stageRoot = path.join(committedSourceRoot, entry.name);
      return {
        stageRoot,
        manifest: readCommittedSourceManifest(
          path.join(stageRoot, 'committed-source-manifest.json')
        ),
        mtimeMs: fs.statSync(stageRoot).mtimeMs,
      };
    })
    .sort(
      (left, right) =>
        Number(right.manifest?.status === 'completed') -
          Number(left.manifest?.status === 'completed') || right.mtimeMs - left.mtimeMs
    );
  let retained = 0;
  let removed = 0;
  let skippedLocked = 0;
  let retainedArtifacts = 0;
  let skippedUnsettled = 0;
  for (const { stageRoot } of stages) {
    if (isCommittedSourceCacheInUse(stageRoot)) {
      skippedLocked += 1;
      continue;
    }
    const lockPath = `${stageRoot}.lock`;
    try {
      fs.mkdirSync(lockPath);
      fs.writeFileSync(
        path.join(lockPath, 'owner.json'),
        JSON.stringify({ pid: process.pid, createdAt: new Date().toISOString() })
      );
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      skippedLocked += 1;
      continue;
    }
    try {
      // Dependencies can finish before a build or publication settles. Refresh
      // the manifest under the installer lock; an old pre-lock sample cannot
      // authorize removing an interrupted or unrecognized owner's source.
      const currentManifest = readCommittedSourceManifest(
        path.join(stageRoot, 'committed-source-manifest.json')
      );
      if (!['completed', 'failed'].includes(currentManifest?.status)) {
        skippedUnsettled += 1;
        continue;
      }
      const sourceRoot = path.join(stageRoot, 'source');
      if (dependenciesOnly && !canRetireCommittedSourceDependencies(stageRoot, currentManifest)) {
        skippedUnsettled += 1;
        continue;
      }
      if (hasReleaseArtifacts(stageRoot)) { retainedArtifacts += 1; continue; }
      if (dependenciesOnly && !committedSourceNativeReferencesClosed(stageRoot)) {
        skippedUnsettled += 1;
        continue;
      }
      for (const unused of dependenciesOnly ? [] : [
        '.pnpm-install-store',
        'source.tar',
        'source/docs',
        'source/test-coverage-reports',
      ]) {
        fs.rmSync(path.join(stageRoot, unused), { recursive: true, force: true });
      }
      const retainCompleted =
        (currentManifest?.status === 'completed' || currentManifest?.dependenciesStatus === 'completed') &&
        fs.existsSync(path.join(sourceRoot, 'node_modules')) &&
        retained < keepCount;
      if (retainCompleted) {
        retained += 1;
        continue;
      }
      const payload = dependenciesOnly ? path.join(sourceRoot, 'node_modules') : sourceRoot;
      if (fs.existsSync(payload)) {
        // Refresh custody immediately before unlinking this exact closed graph.
        if (dependenciesOnly && (!canRetireCommittedSourceDependencies(stageRoot, currentManifest) ||
            !committedSourceNativeReferencesClosed(stageRoot))) {
          skippedUnsettled += 1;
          continue;
        }
        if (dependenciesOnly) {
          // Detach first so an interrupted unlink can never leave a partial
          // graph advertised at node_modules. Existing stale-source cleanup
          // already owns the .source-prune-* lifecycle after interruption.
          const id = crypto.randomUUID();
          const detached = path.join(stageRoot, `.source-prune-dependencies-${id}`);
          const before = fs.lstatSync(payload);
          const intent = { kind: 'committed-source-dependency-retirement-v1', sourceCommit: currentManifest.sourceCommit,
            sourceLockfileSha256: currentManifest.sourceLockfileSha256, sourceRoot, payload, detached,
            originalGraphInode: String(before.ino), originalGraphDevice: String(before.dev), ownerPid: process.pid };
          fs.writeFileSync(path.join(stageRoot, `dependency-retirement-${id}.intent.json`), JSON.stringify(intent), { flag: 'wx', mode: 0o600 });
          fs.renameSync(payload, detached);
          const moved = fs.lstatSync(detached);
          if (!moved.isDirectory() || moved.isSymbolicLink() || moved.ino !== before.ino || moved.dev !== before.dev) {
            throw Error('Detached dependency custody changed; preserve and inspect');
          }
          fs.rmSync(detached, { recursive: true, force: true });
          fs.writeFileSync(path.join(stageRoot, `dependency-retirement-${id}.completed.json`), JSON.stringify({ ...intent, completedAt: new Date().toISOString() }), { flag: 'wx', mode: 0o600 });
        } else fs.rmSync(payload, { recursive: true, force: true });
        removed += 1;
      }
      if (!dependenciesOnly) fs.rmSync(path.join(stageRoot, 'source.tar'), { force: true });
    } finally {
      fs.rmSync(lockPath, { recursive: true, force: true });
    }
  }
  return { removed, retained, skippedLocked, retainedArtifacts, skippedUnsettled };
}

// Mac capture and retention helpers must match the overlaid shell driver tooling revision.
// Refresh these on cache hits too, so a removed/stale helper cannot survive validation.
function materializeCommittedDeploySupport({ repoRoot, revision, sourceRoot }) {
  return [
    'packages/desktop-app/scripts/utils/generated-output-git-guard.cjs',
    'scripts/deploy/managed-macos-tcc.py',
    'scripts/deploy/managed-chrome-extension-version.cjs',
    'scripts/deploy/shared-chrome-extension-packaging.schema.json',
    'scripts/deploy/release-artifact-retention.cjs',
    ...(spawnSync('git', ['cat-file', '-e', `${revision}:scripts/deploy/deploy-startup-cleanup.cjs`], { cwd: repoRoot, stdio: 'ignore' }).status === 0
      ? ['scripts/deploy/deploy-startup-cleanup.cjs'] : []),
    ...(spawnSync('git', ['cat-file', '-e', `${revision}:scripts/deploy/action-tools-artifact-cache.cjs`], { cwd: repoRoot, stdio: 'ignore' }).status === 0
      ? ['scripts/deploy/action-tools-artifact-cache.cjs'] : []),
    ...(spawnSync('git', ['cat-file', '-e', `${revision}:scripts/deploy/native-package-manager.cjs`], { cwd: repoRoot, stdio: 'ignore' }).status === 0
      ? ['scripts/deploy/native-package-manager.cjs'] : []),
    ...(spawnSync('git', ['cat-file', '-e', `${revision}:scripts/deploy/managed-mac-component-fingerprint.py`], { cwd: repoRoot, stdio: 'ignore' }).status === 0
      ? ['scripts/deploy/managed-mac-component-fingerprint.py'] : []),
    'scripts/deploy/managed-macos-deploy-retention.py',
    ...(spawnSync('git', ['cat-file', '-e', `${revision}:scripts/deploy/managed-private-workspace.py`], { cwd: repoRoot, stdio: 'ignore' }).status === 0
      ? ['scripts/deploy/managed-private-workspace.py', 'scripts/deploy/asar-closed-inventory.py'] : []),
    'scripts/deploy/clone-controller-app.py',
    'scripts/deploy/managed-production-access.cjs',
    'scripts/deploy/cloudflare-deploy-auth.cjs',
    'scripts/deploy/managed-demo-isolation.py',
    'scripts/deploy/managed-demo-model-provider.py',
  ].map(repoPath => {
    const content = execFileSync('git', ['show', `${revision}:${repoPath}`], {
      cwd: repoRoot,
      maxBuffer: 4 * 1024 * 1024,
    });
    const target = path.join(sourceRoot, repoPath);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, content, { mode: 0o755 });
    return { path: repoPath, sha256: crypto.createHash('sha256').update(content).digest('hex') };
  });
}

function readCommittedDeployTooling({ repoRoot, sourceCommit }) {
  const revision = execFileSync('git', ['rev-parse', '--verify', sourceCommit + '^{commit}'], {
    cwd: repoRoot, encoding: 'utf8',
  }).trim();
  const read = repoPath => execFileSync('git', ['show', revision + ':' + repoPath], {
    cwd: repoRoot, maxBuffer: 64 * 1024 * 1024,
  });
  return {
    revision,
    deployScript: read('packages/desktop-app/scripts/deploy.js'),
    buildInfoScript: read('packages/desktop-app/scripts/write-build-info.js'),
    remoteMacDeployScript: read('scripts/deploy/deploy-remote-mac-app.sh'),
  };
}

async function runManagedRolloutFromCommittedSource({ args, managedBundleMetadata }) {
  const publicApiOnly = args.includes('--managed-public-api-only');
  // Keep old full-copy imports out of the shared-store clone cache. The scope
  // already participates in the source fingerprint and dependency donor filter.
  const nativeSharedStoreClone = process.platform === 'darwin' && publicApiOnly &&
    Boolean(process.env.AGLIT_PIPELINE_NATIVE_RECOVERY_AUTHORIZATION);
  const dependencyScope = publicApiOnly
    ? nativeSharedStoreClone
      ? 'public-api-renderer-scriptless-native-clone-v2'
      : 'public-api-renderer-scriptless-v1'
    : 'desktop';
  const launcherCommit = runGit('git rev-parse HEAD');
  const requestedSourceCommit =
    normalizeOptionalString(process.env.AGLIT_DEPLOY_SOURCE_REVISION) || getCurrentCommitSha();
  const sourceCommit = execFileSync(
    'git',
    ['rev-parse', '--verify', `${requestedSourceCommit}^{commit}`],
    { cwd: REPO_ROOT, encoding: 'utf8' }
  ).trim();
  // Public API publication never packages the desktop extension. Desktop builds
  // still verify its complete history before any dependency installation.
  const managedExtensionRevisionCount = publicApiOnly
    ? null
    : extensionRevisionCount(REPO_ROOT, sourceCommit);
  const sourceBranch = getCurrentBranch();
  const committedSourceRoot = path.join(DEPLOY_STATE_DIR, 'committed-source');
  const requestedBaseCommit = normalizeOptionalString(process.env.AGLIT_DEPLOY_BASE_REVISION);
  const latestCompletedSourceCommit = findLatestCompletedCommittedSourceCommit(
    committedSourceRoot,
    sourceCommit
  );
  const packagedBundleCommit = normalizeOptionalString(managedBundleMetadata?.commitSha);
  const packagedBundlePath = normalizeOptionalString(managedBundleMetadata?.appPath);
  const hasReusablePackagedBundleForSource =
    packagedBundleCommit === sourceCommit &&
    Boolean(packagedBundlePath) &&
    fs.existsSync(packagedBundlePath);
  const baseCommit =
    requestedBaseCommit ||
    (hasReusablePackagedBundleForSource ? sourceCommit : null) ||
    latestCompletedSourceCommit ||
    packagedBundleCommit;
  if (
    !requestedBaseCommit &&
    !hasReusablePackagedBundleForSource &&
    latestCompletedSourceCommit &&
    latestCompletedSourceCommit !== packagedBundleCommit
  ) {
    log(
      `Using last successful committed-source rollout ${latestCompletedSourceCommit} as the managed delta base.`
    );
  }
  const changedFilesOverride = getManagedRolloutChangedFilesOverride();
  const changedFiles =
    changedFilesOverride ??
    (baseCommit
      ? getGitDiffFiles(baseCommit, sourceCommit)
      : getGitDiffFiles(`${sourceCommit}^`, sourceCommit));
  const sourceTree = runGit(`git rev-parse ${quote(`${sourceCommit}^{tree}`)}`);
  const sourceLockfile = execFileSync('git', ['show', `${sourceCommit}:pnpm-lock.yaml`], {
    cwd: REPO_ROOT,
    maxBuffer: 64 * 1024 * 1024,
  });
  const sourceLockfileSha256 = crypto.createHash('sha256').update(sourceLockfile).digest('hex');
  const deployScriptRepoPath = 'packages/desktop-app/scripts/deploy.js';
  const buildInfoScriptRepoPath = 'packages/desktop-app/scripts/write-build-info.js';
  const remoteMacDeployScriptRepoPath = 'scripts/deploy/deploy-remote-mac-app.sh';
  // Caller, adapters, and support helpers must share the release's contracts.
  // The launcher's checkout can be older than an explicitly requested release.
  const tooling = readCommittedDeployTooling({ repoRoot: REPO_ROOT, sourceCommit });
  const orchestratorCommit = tooling.revision;
  const orchestratorDeployScript = tooling.deployScript;
  const orchestratorBuildInfoScript = tooling.buildInfoScript;
  const orchestratorRemoteMacDeployScript = tooling.remoteMacDeployScript;
  const orchestratorDeployScriptSha256 = crypto
    .createHash('sha256')
    .update(orchestratorDeployScript)
    .digest('hex');
  const orchestratorBuildInfoScriptSha256 = crypto
    .createHash('sha256')
    .update(orchestratorBuildInfoScript)
    .digest('hex');
  const orchestratorRemoteMacDeployScriptSha256 = crypto
    .createHash('sha256')
    .update(orchestratorRemoteMacDeployScript)
    .digest('hex');
  const provenanceHash = crypto
    .createHash('sha256')
    .update(
      JSON.stringify({
        schemaVersion: COMMITTED_SOURCE_CACHE_SCHEMA_VERSION,
        dependencyScope,
        sourceCommit,
        sourceTree,
        sourceLockfileSha256,
        orchestratorCommit,
        orchestratorDeployScriptSha256,
        orchestratorBuildInfoScriptSha256,
        orchestratorRemoteMacDeployScriptSha256,
      })
    )
    .digest('hex');
  const stageId = `cache-${sourceCommit.slice(0, 12)}-${provenanceHash.slice(0, 16)}`;
  const stageRoot = path.join(committedSourceRoot, stageId);
  const sourceRoot = path.join(stageRoot, 'source');
  const manifestPath = path.join(stageRoot, 'committed-source-manifest.json');
  const sourceDeployScript = path.join(
    sourceRoot,
    'packages',
    'desktop-app',
    'scripts',
    'deploy.js'
  );
  const sourceBuildInfoScript = path.join(
    sourceRoot,
    'packages',
    'desktop-app',
    'scripts',
    'write-build-info.js'
  );
  const sourceRemoteMacDeployScript = path.join(
    sourceRoot,
    'scripts',
    'deploy',
    'deploy-remote-mac-app.sh'
  );
  fs.mkdirSync(committedSourceRoot, { recursive: true });
  const releaseCacheLock = await acquireCommittedSourceCacheLock(`${stageRoot}.lock`);
  try {
    let manifest = readCommittedSourceManifest(manifestPath);
    const cacheHit = isCommittedSourceCacheValid({
      manifest,
      sourceRoot,
      provenanceHash,
      sourceCommit,
      sourceTree,
      sourceLockfileSha256,
      orchestratorCommit,
      orchestratorDeployScriptSha256,
      orchestratorBuildInfoScriptSha256,
      orchestratorRemoteMacDeployScriptSha256,
    });
    const resumableCache =
      !cacheHit &&
      isCommittedSourceCacheResumable({
        manifest,
        sourceRoot,
        provenanceHash,
        sourceCommit,
        sourceTree,
        sourceLockfileSha256,
        orchestratorCommit,
        orchestratorDeployScriptSha256,
        orchestratorBuildInfoScriptSha256,
        orchestratorRemoteMacDeployScriptSha256,
      });
    let archivedDeployScriptSha256 = manifest?.toolingOverlay?.deployScript?.archivedSha256;
    let archivedBuildInfoScriptSha256 = manifest?.toolingOverlay?.buildInfoScript?.archivedSha256;
    let archivedRemoteMacDeployScriptSha256 =
      manifest?.toolingOverlay?.remoteMacDeployScript?.archivedSha256;
    let reusedDependencyTree = cacheHit;

    if (!cacheHit && !resumableCache) {
      fs.rmSync(sourceRoot, { recursive: true, force: true });
      fs.mkdirSync(sourceRoot, { recursive: true });
      await extractCommittedSource(sourceCommit, sourceRoot);
      const reusableDependencies = findReusableCommittedSourceDependencies({
        committedSourceRoot,
        sourceLockfileSha256,
        excludedStageRoot: stageRoot,
        dependencyScope,
      });
      const seededDependencyTrees = seedCommittedSourceDependencies({
        sourceRoot,
        reusableSourceRoot: reusableDependencies?.sourceRoot,
      });
      const seededBuildOutputs = seedCommittedSourceBuildOutputs({
        sourceRoot,
        reusableSourceRoot: reusableDependencies?.buildOutputsCompleted
          ? reusableDependencies.sourceRoot
          : null,
      });
      reusedDependencyTree =
        reusableDependencies?.completed === true &&
        seededDependencyTrees > 0 &&
        fs.existsSync(path.join(sourceRoot, 'node_modules'));
      if (seededDependencyTrees > 0) {
        log(
          `Seeded ${seededDependencyTrees} isolated dependency trees from a ${
            reusableDependencies?.completed ? 'completed' : 'recoverable interrupted'
          } committed-source cache with the same lockfile.`
        );
      }
      if (seededBuildOutputs > 0) {
        log(
          `Seeded ${seededBuildOutputs} managed build output trees from the reusable committed-source cache.`
        );
      }
      archivedDeployScriptSha256 = sha256Path(sourceDeployScript);
      archivedBuildInfoScriptSha256 = sha256Path(sourceBuildInfoScript);
      archivedRemoteMacDeployScriptSha256 = sha256Path(sourceRemoteMacDeployScript);
      fs.writeFileSync(sourceDeployScript, orchestratorDeployScript);
      fs.writeFileSync(sourceBuildInfoScript, orchestratorBuildInfoScript);
      fs.writeFileSync(sourceRemoteMacDeployScript, orchestratorRemoteMacDeployScript, {
        mode: 0o755,
      });
      fs.chmodSync(sourceRemoteMacDeployScript, 0o755);
    } else if (resumableCache) {
      log('Resuming the interrupted committed-source dependency install in place.');
      reusedDependencyTree =
        manifest?.dependenciesStatus === 'completed' &&
        fs.existsSync(path.join(sourceRoot, 'node_modules'));
    }

    const remoteMacSupportScripts = materializeCommittedDeploySupport({
      repoRoot: REPO_ROOT,
      revision: orchestratorCommit,
      sourceRoot,
    });
    manifest = {
      schemaVersion: COMMITTED_SOURCE_CACHE_SCHEMA_VERSION,
      dependencyScope,
      status: 'preparing',
      dependenciesStatus:
        cacheHit || (resumableCache && manifest?.dependenciesStatus === 'completed')
          ? 'completed'
          : 'preparing',
      createdAt: new Date().toISOString(),
      cacheProvenanceHash: provenanceHash,
      sourceCommit,
      sourceTree,
      sourceLockfileSha256,
      sourceBranch,
      baseCommit,
      changedFiles,
      sourceRoot,
      launcherCommit,
      orchestratorCommit,
      toolingOverlay: {
        remoteMacSupportScripts,
        deployScript: {
          archivedSha256: archivedDeployScriptSha256,
          orchestratorSha256: crypto
            .createHash('sha256')
            .update(orchestratorDeployScript)
            .digest('hex'),
        },
        buildInfoScript: {
          archivedSha256: archivedBuildInfoScriptSha256,
          orchestratorSha256: crypto
            .createHash('sha256')
            .update(orchestratorBuildInfoScript)
            .digest('hex'),
        },
        remoteMacDeployScript: {
          archivedSha256: archivedRemoteMacDeployScriptSha256,
          orchestratorSha256: orchestratorRemoteMacDeployScriptSha256,
        },
      },
    };
    fs.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
    fs.copyFileSync(manifestPath, path.join(sourceRoot, '.aglit-deploy-source.json'));

    log(`Materialized committed deploy source ${sourceCommit} at ${sourceRoot}.`);
    log(`Committed-source manifest: ${manifestPath}`);
    const pnpm = nativePackageManager('pnpm');
    const canUseScopedRuntimeOnlyBuild =
      args.includes('--managed-unpacked-runtime-only') &&
      isManagedUnpackedRuntimeOnlyEligible(changedFiles);
    // This checkout only builds the managed bundle for the current macOS host. A completed
    // dependency tree with the exact same lockfile is valid for every committed-source revision,
    // not only a runtime-only delta: the cloned pnpm links are relative to the isolated source
    // root, while source files and workspace package contents remain in that new root. Re-running
    // pnpm against that clone made pnpm 11 fetch incompatible optional binaries for every OS/CPU,
    // briefly consumed several GiB of RAM, and could exhaust disk during an otherwise small deploy.
    // A same-lockfile cache may have been installed with an older, narrower filter.
    // The default exporters and demo specialization need their own workspace links;
    // a root node_modules tree alone does not prove that this build closure is installed.
    if (reusedDependencyTree) {
      const defaultExporterRoots = [require('../../../scripts/deploy/pipeline-package-root.cjs').pipelinePackageRoot(sourceRoot)];
      reusedDependencyTree = defaultExporterRoots.every(packageRoot => {
        const definition = JSON.parse(fs.readFileSync(path.join(packageRoot, 'package.json'), 'utf8'));
        return Object.entries(definition.dependencies || {}).every(([name, version]) =>
          !String(version).startsWith('workspace:') ||
          fs.existsSync(path.join(packageRoot, 'node_modules', name)));
      });
      if (!reusedDependencyTree) {
        log('Repairing incomplete cached workspace dependency links before the committed-source build.');
      }
    }

    // A genuinely cold lockfile still performs one normal frozen, platform-fenced install.
    const installPlatformArgs = ['--os', process.platform, '--cpu', process.arch];
    if (reusedDependencyTree) {
      log('Reusing completed same-lockfile dependencies for the committed source.');
    } else {
      log(`Installing committed-source dependencies for ${process.platform}-${process.arch}.`);
      // Reuse the protected CAS under its original store lease. Native Mac
      // clones retain separate writable inodes without another private payload.
      const persistentStore = publicApiOnly ? await acquireNativeRecoveryDependencyStore(sourceCommit) : null;
      const installStoreRoot = persistentStore?.store || path.join(stageRoot, '.pnpm-install-store');
      if (!persistentStore) fs.rmSync(installStoreRoot, { recursive: true, force: true });
      try {
        execFileSync(
          pnpm.executable,
          [
            ...pnpm.args,
            'install',
            '--prefer-offline',
            '--frozen-lockfile',
            // Public API publication builds the shared renderer from this package,
            // but must not run its native/Electron install lifecycle.
            ...(publicApiOnly ? ['--ignore-scripts'] : []),
            ...(persistentStore ? [
              nativeSharedStoreClone ? '--config.package-import-method=clone' : '--package-import-method=copy',
              '--verify-store-integrity=true',
            ] : []),
            '--filter',
            '@aglit-ai/desktop-app...',
            '--filter',
            '@aglit-ai/public-api...',
            // These default exporters are build prerequisites rather than desktop runtime
            // dependencies, so include their workspace dependency closures explicitly.
            '--filter',
            '@aglit-ai/pipeline-app...',
            ...installPlatformArgs,
            '--store-dir',
            installStoreRoot,
            '--network-concurrency',
            '4',
          ],
          {
            cwd: sourceRoot,
            env: { ...deployCommandEnv(process.env), CI: 'true' },
            stdio: 'inherit',
          }
        );
      } finally {
        if (persistentStore) persistentStore.close();
        else fs.rmSync(installStoreRoot, { recursive: true, force: true });
      }
    }
    manifest.dependenciesStatus = 'completed';
    manifest.dependenciesCompletedAt = new Date().toISOString();
    fs.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');

    const needsFullCommittedSourceBuild =
      !publicApiOnly &&
      !changedFilesOverride &&
      !hasReusablePackagedBundleForSource &&
      !canUseScopedRuntimeOnlyBuild &&
      !args.includes('--force-rebuild-managed');
    // Older frozen deploy scripts do not parse launcher-only configuration flags.
    // Their existing environment selector carries the normalized operator root.
    const sourceArgs = args.filter((arg, index) =>
      arg !== '--deploy-config-root' && args[index - 1] !== '--deploy-config-root');
    const innerArgs = needsFullCommittedSourceBuild
      ? [...sourceArgs, '--force-rebuild-managed']
      : sourceArgs;
    const childEnv = {
      ...process.env,
      AGLIT_DEPLOY_WORK_DIR: DEPLOY_WORKSPACE_DIR,
      NX_CACHE_DIRECTORY: process.env.NX_CACHE_DIRECTORY || path.join(committedSourceRoot, 'nx-cache', process.platform + '-' + process.arch),
      AGLIT_DEPLOY_COMMITTED_SOURCE: '1',
      AGLIT_DEPLOY_CONFIG_ROOT: process.env.AGLIT_DEPLOY_CONFIG_ROOT || REPO_ROOT,
      // Internal cold-build fallback may add --force-rebuild-managed, but only
      // an explicit request from the outer caller disables exact-artifact reuse.
      AGLIT_DEPLOY_ALLOW_PREPARED_REUSE: args.includes('--force-rebuild-managed') ? '0' : '1',
      AGLIT_DEPLOY_SOURCE_COMMIT: sourceCommit,
      ...(!publicApiOnly
        ? { AGLIT_MANAGED_EXTENSION_REVISION_COUNT: managedExtensionRevisionCount }
        : {}),
      AGLIT_DEPLOY_SOURCE_BRANCH: sourceBranch,
      AGLIT_DEPLOY_SOURCE_MANIFEST: manifestPath,
      AGLIT_DEPLOY_SOURCE_GIT_ROOT: REPO_ROOT,
      AGLIT_MANAGED_FAST_REUSE_BUILD: '0',
      ...(Array.isArray(changedFiles)
        ? { AGLIT_MANAGED_ROLLOUT_CHANGED_FILES: JSON.stringify(changedFiles) }
        : {}),
    };
    if (publicApiOnly) {
      delete childEnv.AGLIT_MANAGED_EXTENSION_REVISION_COUNT;
    }
    const managedDevicesSecretsRoot = path.join(
      REPO_ROOT,
      'packages',
      'managed-devices',
      'secrets'
    );
    if (!normalizeOptionalString(childEnv.AGLIT_MANAGED_DEVICES_SECRETS_ROOT)) {
      childEnv.AGLIT_MANAGED_DEVICES_SECRETS_ROOT = managedDevicesSecretsRoot;
    }
    const child = spawnSync(process.execPath, [sourceDeployScript, ...innerArgs], {
      cwd: path.dirname(path.dirname(sourceDeployScript)),
      env: childEnv,
      stdio: 'inherit',
    });
    manifest.completedAt = new Date().toISOString();
    manifest.status = child.status === 0 ? 'completed' : 'failed';
    // Publishing web assets proves no API/Electron build provenance. Retain a prior runtime
    // proof for this exact cache, but never promote a public-only or dry-run cache into one.
    manifest.runtimeBuildCompleted =
      child.status === 0 &&
      (manifest.runtimeBuildCompleted === true ||
        !args.some(arg =>
          [
            '--managed-public-api-only',
            '--dry-run',
            '-n',
            '--scan-only',
            '--runtime-assets-only',
            '--models-only',
            '--runtime-tools-only',
          ].includes(arg)
        ));
    manifest.exitCode = child.status;
    fs.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
    if (child.error) {
      throw child.error;
    }
    if (child.status !== 0) {
      throw new Error(`Committed-source managed rollout exited with status ${child.status}.`);
    }
  } finally {
    releaseCacheLock();
    pruneCommittedSourcePayloads(committedSourceRoot, stageId);
  }
}

async function deploySharedInstallerArchive(args) {
  const valueFlags = new Set(['--managed-release-archive', '--managed-release-sha256', '--managed-release-source', '--managed-device', '--os']);
  const switches = new Set(['--managed-rollout', '--dry-run', '--build-only', '--local-only', '--no-pull', '--managed-release-allow-unsigned-windows','--managed-release-signed-mac-vm','--recover-idle-bootstrap']);
  const values = new Map();
  for (let index = 0; index < args.length; index += 1) {
    const flag = args[index];
    if (switches.has(flag)) continue;
    if (!valueFlags.has(flag)) throw new Error(`Unsupported shared release option: ${flag}`);
    const value = args[++index];
    if (!value || value.startsWith('--')) throw new Error(`${flag} requires a value`);
    const entries = values.get(flag) || [];
    if (entries.length && flag !== '--managed-device') throw new Error(`Duplicate shared release option: ${flag}`);
    entries.push(value);
    values.set(flag, entries);
  }
  const managedDeviceIds = values.get('--managed-device') || [];
  if (!args.includes('--managed-rollout') || !managedDeviceIds.length || new Set(managedDeviceIds).size !== managedDeviceIds.length) {
    throw new Error('Shared installer rollout requires explicit unique --managed-device targets and --managed-rollout');
  }
  const options = {
    archive: values.get('--managed-release-archive')?.[0],
    sha256: values.get('--managed-release-sha256')?.[0],
    source: values.get('--managed-release-source')?.[0],
    platform: values.get('--os')?.[0],
    allowUnsignedWindows: args.includes('--managed-release-allow-unsigned-windows'),
    // This entry requires explicit registry-resolved original guest targets below.
    // Public archive admission retains its notarization requirement.
    allowUnnotarizedManagedMac: values.get('--os')?.[0] === 'mac',
  };
  const { validateSharedReleaseOptions, prepareSharedReleasePayload } = require('../../../scripts/deploy/shared-release-payload.cjs');
  validateSharedReleaseOptions(options);
  if (args.includes('--managed-release-signed-mac-vm') && options.platform !== 'mac') throw new Error('Signed Mac VM admission requires --os mac');
  if (args.includes('--recover-idle-bootstrap') && (options.platform !== 'mac' || managedDeviceIds.length !== 1)) throw new Error('Idle bootstrap recovery requires one explicit managed Mac guest');
  // This artifact-only path returns before loadEnvFile(). Keep enrolled device
  // identities in the operator checkout, never in the frozen release snapshot.
  if (!normalizeOptionalString(process.env.AGLIT_MANAGED_DEVICES_SECRETS_ROOT)) {
    const configRoot = process.env.AGLIT_DEPLOY_CONFIG_ROOT || REPO_ROOT;
    if (!path.isAbsolute(configRoot) || !fs.existsSync(configRoot) || !fs.statSync(configRoot).isDirectory()) {
      throw new Error('Shared release requires an existing absolute operator configuration root');
    }
    const roots = ['packages/pipeline-app/secrets', 'packages/pipeline/secrets', 'packages/managed-devices/secrets']
      .map(relative => path.join(configRoot, relative))
      .filter(candidate => fs.existsSync(candidate) && fs.statSync(candidate).isDirectory());
    if (roots.length !== 1) {
      throw new Error('Shared release requires one existing managed device secret store in the operator configuration root');
    }
    process.env.AGLIT_MANAGED_DEVICES_SECRETS_ROOT = roots[0];
  }
  const hosts = resolveManagedRolloutHosts({ managedDeviceIds, managedDeviceId: managedDeviceIds[0], managedOs: options.platform });
  if (hosts.length !== managedDeviceIds.length || hosts.some(host => host.platform !== options.platform || !managedDeviceIds.includes(host.targetDeviceId))) {
    throw new Error('Shared release targets must resolve exactly to the requested assigned devices and platform');
  }
  if (args.includes('--dry-run')) {
    log(`Would verify shared release ZIP ${options.sha256} from source ${options.source} and deploy to ${managedDeviceIds.join(', ')} without building, signing or publishing.`);
    return;
  }
  const validationOnly = args.includes('--build-only') || args.includes('--local-only');
  const toolingChanges = validationOnly ? [] : getTrackedWorkingTreeChanges();
  if (!validationOnly && (!toolingChanges || toolingChanges.length)) {
    throw new Error('Shared installer rollout requires clean committed deployment tooling');
  }
  let prepared;
  prepareDeployWorkspaceDirs();
  try {
    registerDeployLockSignalHandlers();
    await acquireDeployLock();
    prepared = prepareSharedReleasePayload(options);
    const payloadsByPlatform = { [options.platform]: prepared.payload };
    if (args.includes('--recover-idle-bootstrap')) prepared.payload.extraArgs = [...(prepared.payload.extraArgs || []), '--recover-idle-bootstrap'];
    if (options.platform === 'mac') verifyManagedBundleIsolation(prepared.payload.sourceApp);
    if (validationOnly) {
      success('Shared installer archive and packaged source verified; no device was changed.');
      return;
    }
    preflightManagedRolloutTransports({ hosts });
    // Use the existing identity, immutable-generation promotion, active-work guard
    // and readiness lifecycle. Do not change the artifact or any physical-host app.
    releaseLocalHeavyDeployLease();
    await deployManagedHosts({ hosts, payloadsByPlatform, sharedInstallerArtifact: true });
    success(`Shared installer release deployed to ${managedDeviceIds.join(', ')}.`);
  } finally {
    prepared?.dispose();
    releaseDeployLock();
  }
}

async function main() {
  const args = process.argv.slice(2);
  if (await require('../../../scripts/deploy/pipeline-native-cache-adoption.cjs').runCachedNative(args)) return;

  // The shared release route is artifact-only. Dispatch before all legacy source
  // build, version bump, signer, public API and registry publication operations.
  if (args.includes('--managed-release-archive') && !args.includes('--help') && !args.includes('-h')) {
    await deploySharedInstallerArchive(args);
    return;
  }
  if (args.includes('--recover-idle-bootstrap')) throw new Error('--recover-idle-bootstrap requires the reviewed shared installer archive path');

  // Explicit maintenance entrypoint: no source extraction, compilation, signing,
  // publication or managed-device operations may precede this return.
  if (args.includes('--cleanup-only') && !args.includes('--help') && !args.includes('-h')) {
    prepareDeployWorkspaceDirs();
    try {
      registerDeployLockSignalHandlers();
      await acquireDeployLock();
      runDeployStartupCleanup({
        args, repoRoot: REPO_ROOT, stateDir: DEPLOY_STATE_DIR,
        pruneSources: pruneCommittedSourcePayloads, log,
      });
    } finally { releaseDeployLock(); }
    return;
  }

  if (args.includes('--check-generated-output-git-safety')) {
    checkGeneratedOutputGitSafety();
    success('Generated deploy output Git snapshot safety check passed.');
    return;
  }

  if (args.includes('--prune-committed-source-cache')) {
    const dependenciesOnly = args.includes('--committed-source-dependencies-only');
    if (dependenciesOnly) {
      // Use the original machine lease, not an independent worktree budget.
      const ownerPath = path.join(os.homedir(), '.aglit-ai', 'deploy', 'aglit-ai', '.deploy-locks', 'build.lease', 'owner.json');
      const ownerStat = fs.lstatSync(ownerPath);
      if (!ownerStat.isFile() || ownerStat.isSymbolicLink() || ownerStat.uid !== process.getuid?.() ||
          ownerStat.nlink !== 1 || ownerStat.mode & 0o022 || ownerStat.size > 16384 ||
          fs.realpathSync(ownerPath) !== ownerPath) throw Error('Original machine maintenance lease required');
      const owner = readCommittedSourceManifest(ownerPath);
      const leasePid = Number(process.env.AGLIT_HEAVY_DEPLOY_LEASE_OWNER_PID);
      if (!isPositiveInteger(leasePid) || owner?.pid !== leasePid || owner.family !== 'build') {
        throw Error('Run dependency maintenance under with-heavy-deploy-lease.js');
      }
      let ancestor = process.ppid;
      for (let depth = 0; ancestor > 0 && ancestor !== leasePid && depth < 32; depth += 1) {
        const parent = spawnSync('/bin/ps', ['-p', String(ancestor), '-o', 'ppid='], {
          timeout: 1000, maxBuffer: 4096, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
        });
        if (parent.error || parent.status !== 0 || parent.stderr || !/^\s*\d+\s*$/.test(parent.stdout)) break;
        ancestor = Number(parent.stdout.trim());
      }
      if (ancestor !== leasePid || !processExists(leasePid)) throw Error('Native maintenance lease ancestry changed');
    }
    const keepIndex = args.indexOf('--keep-completed-committed-source-cache');
    const keepCount = keepIndex >= 0 ? args[keepIndex + 1] : 1;
    const result = pruneCommittedSourceCacheForDiskPressure(
      path.join(DEPLOY_STATE_DIR, 'committed-source'),
      keepCount,
      { dependenciesOnly }
    );
    success(
      `Pruned ${result.removed} committed-source payload(s); retained ${result.retained} completed payload(s); skipped ${result.skippedLocked} locked payload(s); protected ${result.retainedArtifacts} release artifact stage(s); preserved ${result.skippedUnsettled} unsettled or unadmitted stage(s).`
    );
    return;
  }

  if (args.includes('--help') || args.includes('-h')) {
    showHelp();
    return;
  }

  const securityScanOnly = args.includes('--security-scan');
  const isDryRun = args.includes('--dry-run') || args.includes('-n');
  const buildOnly = args.includes('--build-only') || args.includes('--local-only');
  const pipelineArchiveBuild = args.includes('--pipeline-standard-archive');
  const pipelineManagedShell=args.includes('--pipeline-managed-shell');
  if(pipelineManagedShell&&(!pipelineArchiveBuild||!buildOnly||!args.includes('--managed-rollout')))throw Error('Managed shell requires an isolated Pipeline archive build');
  const pipelineReusePayload = args.includes('--pipeline-reuse-payload');
  const pipelineCandidateDir = normalizeOptionalString(process.env.AGLIT_PIPELINE_CANDIDATE_DIR);
  if (pipelineReusePayload && (!args.includes('--managed-rollout') || buildOnly || !pipelineCandidateDir)) throw new Error('Pipeline reuse requires managed rollout and a sealed candidate directory');
  const runtimeAssetsOnly =
    args.includes('--runtime-assets-only') || args.includes('--models-only');
  const runtimeToolsOnly = args.includes('--runtime-tools-only');
  const managedRollout = args.includes('--managed-rollout');
  const managedPublicApiOnly = args.includes('--managed-public-api-only');
  const managedAll = args.includes('--managed-all');
  const managedHostIndex = args.indexOf('--managed-host');
  const managedHostId =
    managedHostIndex >= 0 ? normalizeOptionalString(args[managedHostIndex + 1]) : null;
  const managedDeviceIds = [];
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] !== '--managed-device') continue;
    const deviceId = normalizeOptionalString(args[i + 1]);
    if (!deviceId || deviceId.startsWith('--')) {
      throw new Error('--managed-device requires an explicit device ID');
    }
    managedDeviceIds.push(deviceId);
  }
  const managedDeviceId = managedDeviceIds[0] || null;
  const managedTagsIndex = args.indexOf('--tags');
  const managedTags =
    managedTagsIndex >= 0
      ? String(args[managedTagsIndex + 1] || '')
          .split(',')
          .map(value => normalizeOptionalString(value))
          .filter(Boolean)
      : [];
  const managedOsIndex = args.indexOf('--os');
  const managedOs = managedOsIndex >= 0 ? normalizeOptionalString(args[managedOsIndex + 1]) : null;
  // Mac/Windows device installation consumes the public release artifact. Keep
  // source builds and public-API maintenance separate from device installation.
  if (managedRollout && !managedPublicApiOnly && !buildOnly && managedOs !== 'linux') {
    throw new Error('Managed Mac/Windows installation requires --managed-release-archive, --managed-release-sha256, --managed-release-source, --os and explicit --managed-device targets. Managed-only source/delta installation is retired.');
  }
  const forceRebuildManaged = args.includes('--force-rebuild-managed');
  const managedUnpackedRuntimeOnly = args.includes('--managed-unpacked-runtime-only');
  const reuseManagedFastPayload = args.includes('--reuse-managed-fast-payload');
  const managedFullBundle = args.includes('--managed-full-bundle');
  const allowManagedMacActiveWorkPromotion = args.includes('--allow-active-work-promotion');
  const allowManagedLinuxDisruptiveCutover = args.includes('--allow-disruptive-linux-cutover');
  const allowManagedWindowsDisruptiveCutover = args.includes('--allow-disruptive-windows-cutover');
  const skipPublicApiRemoteAccessDeploy =
    args.includes('--skip-public-api-remote-access-deploy') ||
    (process.env.AGLIT_SKIP_PUBLIC_API_REMOTE_ACCESS_DEPLOY || '').trim() === '1';
  const skipManagedEmailGroupCheck = args.includes('--skip-managed-email-group-check');
  // Temporarily disabled: rollout health probes are telemetry-only and must not gate deploys.
  const watchCanaryHealth = false;
  if (runtimeToolsOnly) {
    error(
      '--runtime-tools-only is disabled. Runtime tools are bundled in the main desktop app artifact.'
    );
    process.exit(1);
  }
  let noSign = args.includes('--no-sign');
  const isRequired = args.includes('--required');
  const noBump = args.includes('--no-bump');
  const noPull = args.includes('--no-pull');
  const skipChecks = args.includes('--skip-checks');
  if (reuseManagedFastPayload && (!managedRollout || !managedUnpackedRuntimeOnly
      || managedFullBundle || forceRebuildManaged)) {
    error('Adapter-only payload reuse requires --managed-rollout --managed-unpacked-runtime-only and cannot request full-bundle preparation or a rebuild.');
    process.exit(1);
  }
  const forceSignInBuildOnly =
    args.includes('--sign') || (process.env.AGLIT_BUILD_ONLY_SIGN || '').trim() === '1';

  enableLowResourceManagedFastDefaults({
    managedRollout,
    managedUnpackedRuntimeOnly,
    skipChecks,
  });

  if (
    (managedHostId || managedDeviceId || managedTags.length > 0 || managedOs || managedAll) &&
    !managedRollout
  ) {
    error(
      '--managed-host, --managed-device, --tags, --os, and --managed-all require --managed-rollout.'
    );
    process.exit(1);
  }
  if (managedUnpackedRuntimeOnly && !managedRollout) {
    error('--managed-unpacked-runtime-only requires --managed-rollout.');
    process.exit(1);
  }
  if (managedPublicApiOnly && !managedRollout) {
    error('--managed-public-api-only requires --managed-rollout.');
    process.exit(1);
  }
  if (managedPublicApiOnly && skipPublicApiRemoteAccessDeploy) {
    error(
      '--managed-public-api-only cannot be combined with --skip-public-api-remote-access-deploy.'
    );
    process.exit(1);
  }
  if (managedFullBundle && !managedRollout) {
    error('--managed-full-bundle requires --managed-rollout.');
    process.exit(1);
  }
  if (managedFullBundle && managedUnpackedRuntimeOnly) {
    error('Use only one of --managed-full-bundle or --managed-unpacked-runtime-only.');
    process.exit(1);
  }
  if (
    [managedHostId, managedDeviceId, managedTags.length > 0 ? 'tags' : null].filter(Boolean)
      .length > 1
  ) {
    error('Use only one of --managed-host, --managed-device, or --tags.');
    process.exit(1);
  }
  if (managedOs && !['mac', 'win', 'linux'].includes(managedOs)) {
    error('--os must be one of: mac, win, linux');
    process.exit(1);
  }

  if (pipelineArchiveBuild) {
    const nativePlatform = process.platform === 'darwin' && process.arch === 'arm64' ? 'mac'
      : process.platform === 'win32' && process.arch === 'x64' ? 'win' : null;
    if (pipelineCandidateDir && (path.basename(pipelineCandidateDir) !== 'payload' ||
        path.basename(path.dirname(path.dirname(pipelineCandidateDir))) !== 'candidates')) {
      throw new Error('Pipeline archive output must use the canonical candidate layout');
    }
    if (!nativePlatform || isDryRun || !managedRollout || !buildOnly || !noBump || !pipelineCandidateDir || managedOs !== nativePlatform ||
        managedUnpackedRuntimeOnly || managedFullBundle || pipelineReusePayload || reuseManagedFastPayload ||
        (nativePlatform === 'mac' && (!forceSignInBuildOnly || noSign))) {
      throw new Error('Pipeline standard archive Build requires its native platform, frozen candidate, --no-bump and signed Mac packaging');
    }
  }

  // Build-only is a local validation mode. Default to skipping codesign/notarization
  // unless the caller explicitly opts in via --sign or AGLIT_BUILD_ONLY_SIGN=1.
  if (buildOnly && !forceSignInBuildOnly) {
    noSign = true;
  }

  // Scan-only mode: never builds, bumps, tags, publishes, or touches git state.
  // Intended to validate existing local artifacts in ./release.
  if (securityScanOnly) {
    if (!fs.existsSync(PACKAGE_JSON_PATH)) {
      error('Run this script from the desktop-app package directory');
      process.exit(1);
    }
    prepareDeployWorkspaceDirs();

    const version = getCurrentVersion();
    const releaseDir = getReleaseDir();
    log('Security scan mode enabled (--security-scan).');
    log(`Scanning local artifacts: releaseDir=${releaseDir} version=${version}`);
    assertNoBundledEnvFiles({ releaseDir, version });
    await assertNoPersonalIdentifiers({ releaseDir });
    success('Security scan passed.');
    return;
  }

  const forceWindowsSign = (process.env.AGLIT_FORCE_WIN_SIGN || '').trim() === '1';
  if (process.platform === 'win32' && !noSign && !forceWindowsSign) {
    noSign = true;
    log('Windows deploy defaults to no-sign. Set AGLIT_FORCE_WIN_SIGN=1 to enable signing.');
  }

  if (noSign) {
    process.env.SKIP_CODE_SIGNING = '1';
  }

  loadEnvFile();
  if (pipelineArchiveBuild && process.platform === 'darwin' && !noSign && !pipelineManagedShell) {
    assertMacNotarizationCredentials();
  }
  if (reuseManagedFastPayload) adoptPreparedManagedMacPayloadPlan({ skipChecks });
  const positionalArgs = [];
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (!arg || arg === '--') {
      continue;
    }
    if (
      arg === '--deploy-config-root' ||
      arg === '--managed-host' ||
      arg === '--managed-device' ||
      arg === '--tags' ||
      arg === '--os'
    ) {
      index += 1;
      continue;
    }
    if (!arg.startsWith('--') && !arg.startsWith('-')) {
      positionalArgs.push(arg);
    }
  }
  const versionType = positionalArgs[0] || 'patch';

  // Validate version type
  if (!['patch', 'minor', 'major'].includes(versionType)) {
    error(`Invalid version type: ${versionType}`);
    error('Valid types: patch, minor, major');
    process.exit(1);
  }

  log('Starting deployment...');
  log(`Version bump type: ${versionType}`);
  if (runtimeAssetsOnly) {
    log(
      '📦 RUNTIME-ASSETS-ONLY MODE - Will upload runtime/model assets only; skipping app packaging/notarization and git pushes'
    );
  }
  if (noBump) {
    log('Keeping current version (--no-bump)');
  }
  if (noSign) {
    log('Skipping signing & notarization (--no-sign)');
  }
  if (isRequired) {
    log('Marking release as REQUIRED update');
  }
  if (isDryRun) {
    log('🧪 DRY RUN MODE - No files will be modified or pushed');
  }
  if (buildOnly) {
    log('🏗️  BUILD-ONLY MODE - Will build/package locally; skipping GitHub release and git pushes');
  }
  if (managedRollout) {
    log(
      '⚡ MANAGED ROLLOUT MODE - Packaging/reusing the managed mac app bundle and deploying it directly to managed hosts'
    );
    if (forceRebuildManaged) {
      log('Managed rollout will rebuild the local managed mac bundle instead of reusing it');
    }
  }

  // Check if we're in the right directory
  if (!fs.existsSync(PACKAGE_JSON_PATH)) {
    error('Run this script from the desktop-app package directory');
    process.exit(1);
  }
  prepareDeployWorkspaceDirs();

  const requiresGitHubCliAuth =
    !isDryRun &&
    !managedRollout &&
    (!buildOnly || runtimeAssetsOnly) &&
    !managedUnpackedRuntimeOnly;
  if (requiresGitHubCliAuth) {
    // Check if gh CLI is available
    try {
      run('gh --version', { silent: true, timeoutMs: DEFAULT_DEPLOY_PREFLIGHT_TIMEOUT_MS });
    } catch (err) {
      error('GitHub CLI (gh) is required. Install it from: https://cli.github.com/');
      process.exit(1);
    }
    try {
      run('gh auth status -h github.com', {
        silent: true,
        timeoutMs: DEFAULT_DEPLOY_PREFLIGHT_TIMEOUT_MS,
      });
    } catch (err) {
      error('GitHub CLI is not authenticated. Run: gh auth login');
      process.exit(1);
    }
  }

  try {
    registerDeployLockSignalHandlers();
    await acquireDeployLock();
    runDeployStartupCleanup({
      args, repoRoot: REPO_ROOT, stateDir: DEPLOY_STATE_DIR,
      pruneSources: pruneCommittedSourcePayloads, log,
    });
    clearSkipPostdeployMarker();

    if (!runtimeAssetsOnly) {
      const branch = getCurrentBranch();
      if (!noPull) {
        syncWithOrigin(branch);
      } else {
        log('Skipping git sync (--no-pull).');
      }
    } else {
      log('Skipping git sync in runtime-only mode.');
    }

    if (managedRollout) {
      if (!supportsManagedDeploymentEntry({ platform: process.platform, buildOnly, managedOs })) {
        error('Managed rollout requires macOS; native Windows supports --build-only --os win.');
        process.exit(1);
      }
      if (!managedPublicApiOnly && !isDryRun && !args.includes('--skip-startup-cleanup')) {
        pruneStaleManagedDesktopBuildCaches();
      }
    }

    // 1. Run lint and type checks first (fail fast before packaging)
    let managedBundleMetadata = null;
    let precomputedReusableManagedBundle = null;
    if (managedRollout) {
      if (!managedPublicApiOnly) {
        managedBundleMetadata = readManagedMacBundleMetadata(getReleaseDir());
      }
      if (
        process.env.AGLIT_DEPLOY_COMMITTED_SOURCE !== '1' &&
        !reuseManagedFastPayload
      ) {
        if (pipelineArchiveBuild) {
          const { assertDeployerDiskCapacity } = await import('../../../scripts/deploy/managed-deployer-disk-budget.mjs');
          // Preserve the canonical full native-build budget before a cold install.
          for (const root of [DEPLOY_STATE_DIR, path.dirname(path.resolve(pipelineCandidateDir))]) {
            const disk = fs.statfsSync(root);
            assertDeployerDiskCapacity(disk.bavail * disk.bsize, {});
          }
        }
        await runManagedRolloutFromCommittedSource({ args, managedBundleMetadata });
        return;
      }
      if (managedPublicApiOnly) {
        deployPublicApiRemoteAccessBundle({ isDryRun });
        success('Managed Public API recovery deploy complete; managed guest rollout was skipped.');
        return;
      }
      precomputedReusableManagedBundle = tryReuseManagedMacBundle({
        forceRebuild: forceRebuildManaged,
        allowDirtyWorkingTree: true,
      });
    }
    let managedRolloutChangedFiles = managedRollout
      ? getManagedRolloutChangedFiles({
          previousCommitSha: managedBundleMetadata?.commitSha,
        })
      : null;
    if (managedRollout) {
      const originalChangedCount = Array.isArray(managedRolloutChangedFiles)
        ? managedRolloutChangedFiles.length
        : 0;
      managedRolloutChangedFiles = filterManagedFastRelevantChangedFiles(
        managedRolloutChangedFiles
      );
      const managedRelevantCount = Array.isArray(managedRolloutChangedFiles)
        ? managedRolloutChangedFiles.length
        : 0;
      if (originalChangedCount > managedRelevantCount) {
        log(
          `Ignoring ${
            originalChangedCount - managedRelevantCount
          } dirty file(s) unrelated to managed desktop rollout.`
        );
      }
    }
    if (managedRollout && managedUnpackedRuntimeOnly) {
      managedRolloutChangedFiles = filterManagedRuntimeOnlyChangedFiles(managedRolloutChangedFiles);
    }
    if (managedRollout && forceRebuildManaged && !managedUnpackedRuntimeOnly) {
      log('Force rebuild requested; rebuilding all managed macOS bundle artifacts.');
      managedRolloutChangedFiles = null;
    }
    const canSkipManagedChecksForReusedBundle =
      managedRollout &&
      precomputedReusableManagedBundle &&
      (!Array.isArray(managedRolloutChangedFiles) || managedRolloutChangedFiles.length === 0);
    const canSkipManagedChecksForRuntimeOnlyFastPath =
      managedRollout &&
      managedUnpackedRuntimeOnly &&
      isManagedFastPathEligible(managedRolloutChangedFiles) &&
      isManagedUnpackedRuntimeOnlyEligible(managedRolloutChangedFiles);

    if (skipChecks) {
      log('Skipping pre-build checks (--skip-checks).');
    } else if (managedRollout && reuseManagedFastPayload) {
      log('Adapter-only deployment requires a verified payload receipt matching the requested check mode; no source checks will run.');
    } else if (canSkipManagedChecksForReusedBundle) {
      log(
        'Skipping managed rollout checks; reusing existing managed bundle for the current commit.'
      );
    } else if (canSkipManagedChecksForRuntimeOnlyFastPath) {
      log(
        'Skipping managed rollout prechecks for unpacked-runtime-only fast path; relying on targeted runtime rebuild failures instead.'
      );
    } else {
      await runChecks({ managedRollout, changedFiles: managedRolloutChangedFiles });
    }

    if (pipelineArchiveBuild) {
      if (process.env.AGLIT_DEPLOY_COMMITTED_SOURCE !== '1' || !process.env.AGLIT_DEPLOY_SOURCE_MANIFEST) {
        throw new Error('Pipeline archive production requires the committed-source build boundary');
      }
      const releaseDir = getReleaseDir();
      const candidatePayload = path.resolve(pipelineCandidateDir);
      const candidateJobRoot = path.dirname(candidatePayload);
      const releaseId = path.basename(candidateJobRoot);
      const stateDirectory = path.dirname(path.dirname(candidateJobRoot));
      const expectedCandidatePayload = path.join(stateDirectory, 'candidates', releaseId, 'payload');
      const { buildWorkspace } = require('../../../scripts/deploy/pipeline-build-workspace.cjs');
      // Retention may move candidates and jobs together beneath an artifact root.
      // Keep the legacy job root valid, but never infer an arbitrary output path.
      const relocatedRoot = path.join(stateDirectory, 'jobs', releaseId);
      const relocatedOutputs = path.join(relocatedRoot, 'outputs');
      const legacyBase = path.join(path.dirname(stateDirectory), 'builds', 'pipeline');
      const build = path.resolve(releaseDir) === relocatedOutputs
        ? { root: relocatedRoot, outputs: relocatedOutputs, manifest: path.join(relocatedRoot, 'build.json') }
        : buildWorkspace({ stateDirectory, buildDirectory: legacyBase, artifactDirectory: legacyBase }, releaseId);
      if (candidatePayload !== expectedCandidatePayload || path.resolve(releaseDir) !== build.outputs) {
        throw new Error('Pipeline installer output must use its isolated build workspace');
      }
      // The runner creates a private per-job workspace and records the expected output
      // directory before starting this child. Reject path aliases and replaced roots so
      // installer packaging cannot write through a symlink or into a shared release dir.
      const candidateRootStat = fs.lstatSync(candidateJobRoot);
      const buildRootStat = fs.lstatSync(build.root);
      const buildManifestStat = fs.lstatSync(build.manifest);
      const buildManifest = JSON.parse(fs.readFileSync(build.manifest, 'utf8'));
      let candidatePayloadIsSafe = true;
      try {
        const payloadStat = fs.lstatSync(candidatePayload);
        candidatePayloadIsSafe = payloadStat.isDirectory() && !payloadStat.isSymbolicLink() &&
          fs.realpathSync(candidatePayload) === candidatePayload;
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
      }
      let buildOutputIsSafe = true;
      try {
        const outputStat = fs.lstatSync(build.outputs);
        buildOutputIsSafe = outputStat.isDirectory() && !outputStat.isSymbolicLink() &&
          fs.realpathSync(build.outputs) === build.outputs;
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
      }
      if (!candidateRootStat.isDirectory() || candidateRootStat.isSymbolicLink() ||
          fs.realpathSync(candidateJobRoot) !== candidateJobRoot ||
          !buildRootStat.isDirectory() || buildRootStat.isSymbolicLink() ||
          fs.realpathSync(build.root) !== build.root ||
          !buildManifestStat.isFile() || buildManifestStat.isSymbolicLink() ||
          buildManifest.jobId !== releaseId || buildManifest.source !== process.env.AGLIT_DEPLOY_SOURCE_COMMIT ||
          buildManifest.outputs !== build.outputs || buildManifest.state !== 'preparing' ||
          (pipelineManagedShell && (buildManifest.buildMode!=='managed-shell'||!process.env.AGLIT_RUNTIME_RELEASE_PUBLIC_KEY||noSign&&process.platform==='darwin')) ||
          !candidatePayloadIsSafe || !buildOutputIsSafe) {
        throw new Error('Pipeline installer output workspace failed its private-path check');
      }
      const version = getCurrentVersion();
      await packageInstallers({ noSign, version, standardArchiveOnly: true, managedVmShell:pipelineManagedShell });
      const stem = `Aglit.AI-${version}-${managedOs}-${process.arch}.zip`;
      const archive = path.join(releaseDir, stem);
      if (!fs.existsSync(archive)) throw new Error('Standard installer ZIP is missing: ' + stem);
      const { writeArchiveCandidate, readArchiveCandidate } = require('../../../scripts/deploy/pipeline-archive-candidate.cjs');
      writeArchiveCandidate(pipelineCandidateDir, process.env.AGLIT_DEPLOY_SOURCE_COMMIT, { [managedOs]: archive });
      if (!skipChecks) await runPackagedSmokeTests({ version });
      // The sealed ZIP is the artifact. Free only this build's isolated unpacked
      // output before native admission extracts it again for verification.
      const unpacked = path.join(releaseDir, managedOs === 'mac' ? `mac-${process.arch}` : 'win-unpacked');
      if (fs.existsSync(unpacked)) {
        if (fs.lstatSync(unpacked).isSymbolicLink()) throw new Error('Unexpected pipeline unpacked output link');
        fs.rmSync(unpacked, { recursive: true });
      }
      // Admission shares the frozen build's exact dependency closure (including ASAR).
      // The outer source worktree deliberately has no second dependency installation.
      const sealed = readArchiveCandidate(pipelineCandidateDir, process.env.AGLIT_DEPLOY_SOURCE_COMMIT, managedOs);
      const candidateRoot = path.dirname(path.resolve(pipelineCandidateDir));
      require('../../../scripts/deploy/pipeline-release-admission.cjs').admitRelease({
        stateDirectory: path.dirname(path.dirname(candidateRoot)),
        releaseId: path.basename(candidateRoot), platform: managedOs,
        archive: sealed.archive, sha256: sealed.sha256,
        ...(managedOs === 'win' && noSign ? { allowUnsignedWindows: true } : {}),
        ...(managedOs === 'mac' && pipelineManagedShell ? { allowUnnotarizedManagedMac: true } : {}),
      });
      success(`Pipeline standard archive built, sealed and admitted: ${archive}`);
      return;
    }

    if (managedRollout) {
      const rolloutHosts = resolveManagedRolloutHosts({
        managedHostId,
        managedDeviceId,
        managedDeviceIds,
        managedTags,
        managedOs,
        managedAll,
      });
      // Verify the immutable payload before selecting artifact-only preflight.
      // This path cannot compile, install or fall back to an unsigned payload.
      const verifiedReusedFastPayloads = reuseManagedFastPayload && !isDryRun
        ? reusePreparedManagedFastPayloads({
            hosts: rolloutHosts,
            changedFiles: managedRolloutChangedFiles,
            skipChecks,
            preferUnpackedRuntimeOnly: managedUnpackedRuntimeOnly,
          })
        : null;
      if (!isDryRun && !buildOnly) {
        preflightManagedRolloutTransports({ hosts: rolloutHosts });
        for (const host of rolloutHosts.filter(entry => entry.platform === 'mac')) {
          const targetId = host.targetDeviceId || host.devices[0]?.deviceId;
          if (!targetId) throw new Error('Managed Mac rollout target has no device ID.');
          const preflight = spawnSync(
            process.execPath,
            [
              path.join(REPO_ROOT, 'scripts/deploy/prepare-managed-mac-deployer.mjs'),
              ...(host.targetDeviceId
                ? ['--device-id', host.targetDeviceId]
                : ['--host-id', host.hostId || host.dns]),
              '--no-install',
              ...((verifiedReusedFastPayloads || pipelineReusePayload) ? ['--sealed-payload-only'] : ['--require-signing']),
              ...(managedUnpackedRuntimeOnly &&
              (reuseManagedFastPayload || pipelineReusePayload ||
                (Array.isArray(managedRolloutChangedFiles) &&
                  isManagedUnpackedRuntimeOnlyEligible(managedRolloutChangedFiles)))
                ? ['--runtime-delta']
                : []),
              ...(managedFullBundle ? ['--require-pnpm12'] : []),
            ],
            {
              cwd: REPO_ROOT,
              encoding: 'utf8',
              stdio: ['ignore', 'pipe', 'pipe'],
              timeout: 360_000,
            }
          );
          if (preflight.status !== 0) {
            throw new Error(
              `Managed Mac deployer preflight failed for ${targetId}: ${String(preflight.stderr || preflight.error?.message || 'unknown error').trim()}`
            );
          }
          log(preflight.stdout.trim());
        }
      }
      const continuousHealthSampler = !buildOnly && watchCanaryHealth
        ? await startManagedDeviceHealthSampler({
            hosts: rolloutHosts,
            label: managedTags.includes('canary') ? 'canary managed device' : 'managed device',
          })
        : null;
      runManagedEmailGroupSanityCheck({
        managedHostId,
        managedDeviceId,
        managedTags,
        managedOs,
        skip: skipManagedEmailGroupCheck || buildOnly,
      });

      const useManagedFastPath =
        !managedFullBundle &&
        ((rolloutHosts.some(host => host.platform !== 'linux') &&
          isManagedFastPathEligible(managedRolloutChangedFiles)) ||
          (managedUnpackedRuntimeOnly &&
            rolloutHosts.every(
              host =>
                host.platform === 'mac' || host.platform === 'win' || host.platform === 'linux'
            )));

      if (isDryRun) {
        if (reuseManagedFastPayload) {
          if (!managedUnpackedRuntimeOnly || rolloutHosts.some(host => host.platform !== 'mac')) {
            throw new Error('--reuse-managed-fast-payload requires macOS --managed-unpacked-runtime-only targets.');
          }
          log('Would verify the sealed payload for the recorded source/check/UI/delta plan and deploy it without building or signing.');
        } else if (useManagedFastPath) {
          if (rolloutHosts.some(host => host.platform === 'mac')) {
            log('Would build managed fast-path artifacts and prepare runtime delta payloads');
          } else {
            log('Would build managed fast-path artifacts and prepare reusable managed payloads');
          }
        } else if (!rolloutHosts.some(host => host.platform === 'mac')) {
          log('Would verify configured complete native bundles for the requested platforms');
        } else {
          log('Would package or reuse the managed macOS app bundle (--mac --dir)');
        }
        log(`Would deploy the managed bundle to ${rolloutHosts.length} managed host(s)`);
        if (
          !reuseManagedFastPayload &&
          !skipPublicApiRemoteAccessDeploy &&
          shouldDeployPublicApiRemoteAccessBundleForManagedRollout(managedRolloutChangedFiles)
        ) {
          deployPublicApiRemoteAccessBundle({
            isDryRun: true,
            changedFiles: managedRolloutChangedFiles,
          });
        }
        log('Would sync managed device registry to KV');
        log('Would sync model proxy allowlist to KV');
        success('Dry run completed - no changes made');
        return;
      }

      let payloadsByPlatform;
      if (pipelineReusePayload) {
        payloadsByPlatform = require('../../../scripts/deploy/pipeline-artifacts.cjs').readCandidate(
          pipelineCandidateDir, normalizeOptionalString(process.env.AGLIT_DEPLOY_SOURCE_REVISION) || getCurrentCommitSha(),
          [...new Set(rolloutHosts.map(host => host.platform))]);
      } else if (useManagedFastPath) {
        if (rolloutHosts.some(host => host.platform === 'mac')) {
          success(
            'Using managed fast-path rollout (deployer-signed runtime delta; guests do not need the Developer ID key)'
          );
        } else {
          success('Using managed fast-path rollout (delta patch mode)');
        }
        payloadsByPlatform = verifiedReusedFastPayloads
          ? verifiedReusedFastPayloads
          : await prepareManagedFastPayloads({
              hosts: rolloutHosts,
              changedFiles: managedRolloutChangedFiles,
              forceRebuild: forceRebuildManaged,
              preferUnpackedRuntimeOnly: managedUnpackedRuntimeOnly,
              skipChecks,
            });
      } else {
        const windowsFullPayload = rolloutHosts.some(host => host.platform === 'win')
          ? require('../../../scripts/deploy/managed-windows-full-bundle.cjs').prepareManagedWindowsFullBundle(
              normalizeOptionalString(process.env.AGLIT_MANAGED_WINDOWS_FULL_APP_PATH) ||
                path.join(getReleaseDir(), 'win-unpacked'),
              normalizeOptionalString(process.env.AGLIT_DEPLOY_SOURCE_REVISION) || getCurrentCommitSha()
            )
          : null;
        if (!rolloutHosts.some(host => host.platform === 'mac')) {
          payloadsByPlatform = {};
        } else {
          const reusedBundle =
            precomputedReusableManagedBundle ??
            tryReuseManagedMacBundle({
              forceRebuild: forceRebuildManaged,
              allowDirtyWorkingTree: true,
            });
          if (
            reusedBundle &&
            (!Array.isArray(managedRolloutChangedFiles) || managedRolloutChangedFiles.length === 0)
          ) {
            success(
              `Reusing managed macOS bundle for commit ${
                normalizeOptionalString(reusedBundle.metadata?.commitSha) || getCurrentCommitSha()
              }`
            );
          }
          // A full-bundle rollout may reuse an artifact only when no tracked app inputs changed.
          // Reusing a stale signed bundle here previously logged that current outputs would be
          // patched even though this branch never called patchManagedResourcesTree.
          const canReuseBundleWithoutPatch =
            reusedBundle &&
            Array.isArray(managedRolloutChangedFiles) &&
            managedRolloutChangedFiles.length === 0 &&
            managedMcpArtifactsMatch(
              reusedBundle.metadata?.mcpArtifacts,
              getManagedMacMcpDir(reusedBundle.appPath)
            );
          const managedBundle = canReuseBundleWithoutPatch
            ? reusedBundle
            : await packageManagedMacBundle({ changedFiles: managedRolloutChangedFiles });

          payloadsByPlatform = {
            mac: {
              sourceApp: managedBundle.appPath,
              mode: 'full',
              extraArgs: managedBundle.signedForStableTcc ? ['--no-sign'] : [],
            },
          };
        }
        if (windowsFullPayload) payloadsByPlatform.win = windowsFullPayload;
      }
      payloadsByPlatform = addManagedLinuxPayloadIfNeeded({
        payloadsByPlatform,
        rolloutHosts,
      });
      payloadsByPlatform = ensureManagedMacPayloadSignedForTcc(payloadsByPlatform);
      if (allowManagedMacActiveWorkPromotion && payloadsByPlatform.mac) {
        payloadsByPlatform.mac.extraArgs = Array.from(
          new Set([
            ...(Array.isArray(payloadsByPlatform.mac.extraArgs)
              ? payloadsByPlatform.mac.extraArgs
              : []),
            '--allow-active-work-promotion',
          ])
        );
      }
      if (allowManagedLinuxDisruptiveCutover && payloadsByPlatform.linux) {
        payloadsByPlatform.linux.extraArgs = Array.from(
          new Set([
            ...(Array.isArray(payloadsByPlatform.linux.extraArgs)
              ? payloadsByPlatform.linux.extraArgs
              : []),
            '--allow-disruptive-cutover',
          ])
        );
      }
      if (allowManagedWindowsDisruptiveCutover && payloadsByPlatform.win) {
        payloadsByPlatform.win.extraArgs = Array.from(
          new Set([
            ...(Array.isArray(payloadsByPlatform.win.extraArgs)
              ? payloadsByPlatform.win.extraArgs
              : []),
            '--allow-disruptive-cutover',
          ])
        );
      }

      if (buildOnly) {
        if (pipelineCandidateDir) {
          // A sealed Mac bundle must arrive intact. Overlaying its runtime onto
          // another generation leaves baseline-dependent files under its seal.
          const candidatePayloads = { ...payloadsByPlatform };
          if (candidatePayloads.mac) {
            if (candidatePayloads.mac.signedForStableTcc !== true) {
              throw new Error('Pipeline Mac candidate requires a signed complete bundle');
            }
            candidatePayloads.mac = {
              ...candidatePayloads.mac,
              mode: 'full',
              extraArgs: ['--no-sign'],
            };
          }
          require('../../../scripts/deploy/pipeline-artifacts.cjs').writeCandidate(
            pipelineCandidateDir, normalizeOptionalString(process.env.AGLIT_DEPLOY_SOURCE_REVISION) || getCurrentCommitSha(), candidatePayloads);
        }
        const buildPaths = Object.entries(payloadsByPlatform)
          .map(([platform, payload]) => `${platform}: ${payload.sourceApp}`)
          .join(', ');
        success(`Managed build-only complete! Payloads: ${buildPaths}`);
        await continuousHealthSampler?.stop({
          maintenancePlatforms: [
            ...(allowManagedMacActiveWorkPromotion ? ['mac'] : []),
            ...(allowManagedWindowsDisruptiveCutover ? ['win'] : []),
            ...(allowManagedLinuxDisruptiveCutover ? ['linux'] : []),
          ],
        });
        return;
      }

      if (payloadsByPlatform.mac?.sourceApp) {
        verifyManagedBundleIsolation(payloadsByPlatform.mac.sourceApp);
      }

      if (
        !reuseManagedFastPayload &&
        !skipPublicApiRemoteAccessDeploy &&
        shouldDeployPublicApiRemoteAccessBundleForManagedRollout(managedRolloutChangedFiles)
      ) {
        // A committed-source deploy excludes gitignored package outputs. Validate and materialize
        // the Public API's generated workspace dependency before touching a managed host so a
        // missing dist tree cannot turn a successful desktop promotion into a failed rollout.
        ensurePublicApiRemoteAccessBuildDependencies({ env: process.env });
      }

      // The desktop deploy lock still protects the shared signed payload through promotion.
      // Network transfer and guest health waits do not consume the local build CPU budget.
      releaseLocalHeavyDeployLease();
      const rolloutResults = await deployManagedHosts({
        hosts: rolloutHosts,
        payloadsByPlatform,
        isDryRun: false,
        consolidateSharedHosts: managedAll,
      });
      const managedRegistryChanged =
        Array.isArray(managedRolloutChangedFiles) &&
        managedRolloutChangedFiles.includes(
          'packages/pipeline-app/data/managed-device-registry.json'
        );
      const generatedWorkspacesChanged =
        Array.isArray(managedRolloutChangedFiles) &&
        managedRolloutChangedFiles.includes(
          'packages/pipeline-app/data/generated-enterprise-workspaces.json'
        );
      const shouldSyncManagedRegistry = !pipelineReusePayload && (!skipChecks || managedRegistryChanged);
      const shouldSyncModelAllowlist =
        !pipelineReusePayload && (!skipChecks || managedRegistryChanged || generatedWorkspacesChanged);
      if (shouldSyncManagedRegistry) {
        if (skipChecks && managedRegistryChanged) {
          log(
            'Running managed device registry KV sync because managed-device-registry.json changed.'
          );
        }
        for (const deviceId of managedDeviceIds.length ? managedDeviceIds : [null]) {
          syncManagedDeviceRegistryToKv({ isDryRun: false, deviceId });
        }
      } else {
        log('Skipping managed device registry KV sync; registry input did not change.');
      }
      if (shouldSyncModelAllowlist) {
        if (skipChecks && (managedRegistryChanged || generatedWorkspacesChanged)) {
          log('Running model proxy allowlist KV sync because allowlist inputs changed.');
        }
        for (const deviceId of managedDeviceIds.length ? managedDeviceIds : [null]) {
          syncModelCompanyAllowlistToKv({ isDryRun: false, deviceId });
        }
      } else {
        log('Skipping model proxy allowlist KV sync; allowlist inputs did not change.');
      }
      if (
        !reuseManagedFastPayload &&
        !skipPublicApiRemoteAccessDeploy &&
        shouldDeployPublicApiRemoteAccessBundleForManagedRollout(managedRolloutChangedFiles)
      ) {
        deployPublicApiRemoteAccessBundle({
          isDryRun: false,
          changedFiles: managedRolloutChangedFiles,
        });
      } else if (reuseManagedFastPayload) {
        log('Skipping public API remote-access bundle deploy during adapter-only payload retry.');
      } else if (skipPublicApiRemoteAccessDeploy) {
        log(
          'Skipping public API remote-access bundle deploy (--skip-public-api-remote-access-deploy).'
        );
      } else {
        log(
          'Skipping public API remote-access bundle deploy; frontend bundle inputs did not change.'
        );
      }
      await continuousHealthSampler?.stop({
        maintenancePlatforms: [
          ...(allowManagedMacActiveWorkPromotion ? ['mac'] : []),
          ...(allowManagedWindowsDisruptiveCutover ? ['win'] : []),
          ...(allowManagedLinuxDisruptiveCutover ? ['linux'] : []),
        ],
      });
      if (watchCanaryHealth) {
        await watchManagedDeviceHealth({
          hosts: rolloutHosts,
          label: managedTags.includes('canary') ? 'canary managed device' : 'managed device',
        });
      }
      await runManagedUserCanary({ hosts: rolloutHosts });
      const liveGenerationRows = watchCanaryHealth
        ? await verifyManagedRolloutLiveGenerations({ hosts: rolloutHosts })
        : rolloutResults.map(result => ({
            device: result.deviceName || result.hostName || 'managed device',
            platform: result.platform || 'mac',
            generation: 'unchecked',
            verdict: 'SKIPPED',
          }));
      const totalElapsedMs = rolloutResults.reduce(
        (sum, result) => sum + (result.elapsedMs || 0),
        0
      );
      success(
        `Managed rollout complete for ${rolloutResults.length} host(s) in ${(
          totalElapsedMs / 1000
        ).toFixed(1)}s total. Live generations:\n${formatManagedLiveGenerationTable(
          liveGenerationRows
        )}`
      );
      return;
    }

    // 2. Bump version
    const currentVersion = getCurrentVersion();
    const newVersion = noBump ? currentVersion : bumpVersion(versionType);
    const allowVersionReuse = (process.env.AGLIT_ALLOW_VERSION_REUSE || '').trim() === '1';
    if (!buildOnly && noBump && !allowVersionReuse) {
      const tagName = `v${newVersion}`;
      const releaseExists = tryRun(`gh release view ${tagName} --repo ${RELEASE_REPO}`, {
        silent: true,
      });
      if (releaseExists) {
        error(`Release ${tagName} already exists in ${RELEASE_REPO}.`);
        error(
          'Reusing a version can cause differential update checksum mismatches due to cached assets.'
        );
        error('Bump the version, or set AGLIT_ALLOW_VERSION_REUSE=1 to override.');
        process.exit(1);
      }
    }

    if (runtimeAssetsOnly) {
      if (isDryRun) {
        log(`Would upload runtime/model assets only for version reference ${currentVersion}.`);
        log('Would skip app packaging, notarization, installer release creation, and git pushes.');
      } else {
        const runtimeResult = await uploadRuntimeAssetsRelease({
          version: currentVersion,
          publish: true,
        });
        writeSkipPostdeployMarker('runtime-assets-only');
        success(
          `Runtime assets deploy complete (${runtimeResult.uploadedCount} uploaded): ${runtimeResult.url}`
        );
      }

      if (!noBump) {
        const packageJson = JSON.parse(fs.readFileSync(PACKAGE_JSON_PATH, 'utf8'));
        packageJson.version = currentVersion;
        fs.writeFileSync(PACKAGE_JSON_PATH, JSON.stringify(packageJson, null, 2) + '\n');
      }
      if (isDryRun) {
        success('Dry run completed - no changes made');
      }
      return;
    }

    if (isDryRun) {
      log('Would run pre-build checks:');
      log('  - ESLint on frontend (src/)');
      log('  - ESLint on API (api/src/)');
      log('  - TypeScript check on frontend');
      log('  - TypeScript check on electron/API');
      log(
        noBump
          ? `Would keep version at ${currentVersion}`
          : `Would bump version: ${currentVersion} → ${newVersion}`
      );
      log('Would build application');
      log(`Would package installers for current platform${noSign ? ' (signing skipped)' : ''}`);
      log(`Would create GitHub release: v${newVersion}`);
      log('Would commit and push changes');

      if (!noBump) {
        const packageJson = JSON.parse(fs.readFileSync(PACKAGE_JSON_PATH, 'utf8'));
        packageJson.version = currentVersion;
        fs.writeFileSync(PACKAGE_JSON_PATH, JSON.stringify(packageJson, null, 2) + '\n');
      }

      success('Dry run completed - no changes made');
      return;
    }

    // 3. Package installers (this also builds the app via pnpm run package)
    await packageInstallers({ noSign, version: newVersion });

    if (buildOnly) {
      // Explicit --skip-checks also skips removed automated smoke tooling.
      // Native archive, signing, notarization and security checks ran during packaging.
      if (!skipChecks) await runPackagedSmokeTests({ version: newVersion });
      const releaseDir = getReleaseDir();
      success(`Build-only complete! Packaged version ${newVersion}.`);
      success(`Local artifacts: ${releaseDir}`);
      return;
    }

    const { notesPath } = generateReleaseNotes(newVersion, { required: isRequired });

    // 4. Run packaged smoke checks and release asset uploads concurrently.
    // Final publish is gated on both succeeding.
    log('Running packaged smoke tests and release asset uploads in parallel...');
    const smokePromise = skipChecks ? Promise.resolve() : runPackagedSmokeTests({ version: newVersion });
    const releaseUploadPromise = createGitHubRelease(newVersion, notesPath, { publish: false });

    const [smokeResult, releaseUploadResult] = await Promise.allSettled([
      smokePromise,
      releaseUploadPromise,
    ]);

    const parallelErrors = [];
    if (smokeResult.status === 'rejected') {
      parallelErrors.push(
        `packaged smoke tests failed: ${smokeResult.reason?.message || String(smokeResult.reason)}`
      );
    }
    if (releaseUploadResult.status === 'rejected') {
      parallelErrors.push(
        `release asset upload failed: ${
          releaseUploadResult.reason?.message || String(releaseUploadResult.reason)
        }`
      );
    }
    if (parallelErrors.length > 0) {
      throw new Error(parallelErrors.join(' | '));
    }

    publishGitHubRelease(releaseUploadResult.value.tagName, releaseUploadResult.value.repo);
    for (const deferred of releaseUploadResult.value.deferredPublishes || []) {
      if (!deferred || !deferred.tagName || !deferred.repo) {
        continue;
      }
      if (
        deferred.tagName === releaseUploadResult.value.tagName &&
        deferred.repo === releaseUploadResult.value.repo
      ) {
        continue;
      }
      publishGitHubRelease(deferred.tagName, deferred.repo);
    }

    // 5. Commit and push
    if (noBump) {
      log('Committing version bump skipped (--no-bump). Tagging current commit only...');
      run(`git tag v${newVersion}`);
      run(`git push origin v${newVersion}`);
    } else {
      commitAndPush(newVersion);
    }

    success(`Deployment complete! Version ${newVersion} released.`);
    success(`View release: ${releaseUploadResult.value.url}`);
  } catch (err) {
    error(`Deployment failed: ${err.message}`);
    process.exit(1);
  } finally {
    releaseDeployLock();
  }
}

if (require.main === module) {
  main();
}

function releaseLocalHeavyDeployLease(env = process.env) {
  const signalPath = String(env.AGLIT_HEAVY_DEPLOY_RELEASE_SIGNAL_PATH || '').trim();
  if (!signalPath) return false;
  fs.writeFileSync(signalPath, 'desktop-local-build-complete\n');
  log('Released local heavy-deploy CPU lease before managed host uploads.');
  return true;
}

// Producing a Windows payload on its native trusted builder has no live rollout side effects.
function supportsManagedDeploymentEntry({ platform, buildOnly, managedOs }) {
  return platform === 'darwin' || (platform === 'win32' && buildOnly === true && managedOs === 'win');
}

module.exports = {
  deploySharedInstallerArchive,
  assertManagedMacBundleCodexStarts,
  supportsManagedDeploymentEntry,
  prepareManagedWindowsFastPayload,
  findLatestCompletedCommittedSourceCommit,
  managedDeviceKvSyncArgs,
  releaseLocalHeavyDeployLease,
  stageManagedWindowsCodexRuntime,
  overlayManagedMacRuntimeResources,
  synchronizeManagedMacCompatibilityBin,
  signManagedMacBundleForTcc,
  verifyManagedBundleIsolation,
  main,
  runChecks,
  bumpVersion,
  buildApp,
  packageInstallers,
  packageManagedMacBundle,
  createGitHubRelease,
  generateReleaseNotes,
  getTrackedWorkingTreeChanges,
  getManagedRolloutChangedFiles,
  computeManagedFastBuildSignature,
  canDeployOnlyPublicApiMainWorker,
  materializeCommittedDeploySupport,
  readCommittedDeployTooling,
  pruneCommittedSourcePayloads,
  isCommittedSourceCacheResumable,
  pruneCommittedSourceCacheForDiskPressure,
  copyManagedMacUnpackedRootNodeModules,
  validateManagedMacUnpackedRootNodeModules,
  stageManagedMacSdkRuntime,
  validatePreparedManagedMacSdkRuntime,
  stageManagedMacTypesRuntime,
  validatePreparedManagedMacTypesRuntime,
  shouldRunManagedDesktopTarget,
  shouldIncludeManagedRendererDelta,
  startManagedDeviceHealthSampler,
};
