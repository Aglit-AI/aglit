const { cpSync, rmSync, existsSync, statSync, readFileSync } = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const repoRoot = path.resolve(__dirname, '../../..');
const desktopDist = path.resolve(__dirname, '../../desktop-app/dist');
const targetDir = path.resolve(__dirname, '../chat-dist');
const shouldSkipBuild = process.env.AGLIT_SKIP_DESKTOP_CHAT_BUILD === '1';
const shouldForceBuild = process.env.AGLIT_FORCE_DESKTOP_CHAT_BUILD === '1';

function getFileMtime(filePath) {
  try {
    return statSync(filePath).mtimeMs;
  } catch {
    return 0;
  }
}

const desktopDistIndex = path.join(desktopDist, 'index.html');
const publicDistIndex = path.join(targetDir, 'index.html');
function readFileSafe(filePath) {
  try {
    return readFileSync(filePath);
  } catch {
    return null;
  }
}

function hasUsableDesktopBundle() {
  return existsSync(desktopDistIndex);
}

function bundlesMatch() {
  const desktopIndex = readFileSafe(desktopDistIndex);
  const publicIndex = readFileSafe(publicDistIndex);
  if (!desktopIndex || !publicIndex) {
    return false;
  }
  return Buffer.compare(desktopIndex, publicIndex) === 0;
}

const shouldBuildDesktopBundle =
  !shouldSkipBuild &&
  (shouldForceBuild || !hasUsableDesktopBundle());

if (shouldBuildDesktopBundle) {
  console.log('[copy-chat-dist] Building desktop chat bundle...');
  const buildResult = spawnSync('pnpm', ['--filter', '@aglit-ai/desktop-app', 'run', 'build:ui'], {
    cwd: repoRoot,
    stdio: 'inherit',
    env: process.env,
    shell: process.platform === 'win32',
  });

  if (buildResult.error) {
    console.error('[copy-chat-dist] Failed to start desktop chat build:', buildResult.error.message);
    process.exit(1);
  }

  if (buildResult.signal) {
    console.error('[copy-chat-dist] Desktop chat build terminated by signal:', buildResult.signal);
    process.exit(1);
  }

  if (buildResult.status !== 0) {
    console.error('[copy-chat-dist] Desktop chat build failed with exit code', buildResult.status);
    process.exit(buildResult.status ?? 1);
  }
} else if (shouldSkipBuild) {
  console.log('[copy-chat-dist] Skipping desktop chat build (AGLIT_SKIP_DESKTOP_CHAT_BUILD=1)');
} else if (hasUsableDesktopBundle()) {
  if (bundlesMatch()) {
    console.log('[copy-chat-dist] Using existing desktop bundle (already synced)');
  } else {
    console.log('[copy-chat-dist] Using existing desktop bundle');
  }
} else {
  console.error('[copy-chat-dist] Desktop dist not found at', desktopDist);
  console.error('[copy-chat-dist] Run the desktop UI build first or set AGLIT_FORCE_DESKTOP_CHAT_BUILD=1');
  process.exit(1);
}

if (!existsSync(desktopDist)) {
  console.error('[copy-chat-dist] Desktop dist not found at', desktopDist);
  process.exit(1);
}

rmSync(targetDir, { recursive: true, force: true });
cpSync(desktopDist, targetDir, { recursive: true });
console.log('[copy-chat-dist] Synced chat bundle to', targetDir);
