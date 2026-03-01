const { cpSync, rmSync, existsSync, statSync } = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const repoRoot = path.resolve(__dirname, '../../..');
const desktopDist = path.resolve(__dirname, '../../desktop-app/dist');
const targetDir = path.resolve(__dirname, '../chat-dist');
const shouldSkipBuild = process.env.AGLIT_SKIP_DESKTOP_CHAT_BUILD === '1';

function getFileMtime(filePath) {
  try {
    return statSync(filePath).mtimeMs;
  } catch {
    return 0;
  }
}

const desktopDistIndex = path.join(desktopDist, 'index.html');
const publicDistIndex = path.join(targetDir, 'index.html');
const desktopDistMtime = getFileMtime(desktopDistIndex);
const publicDistMtime = getFileMtime(publicDistIndex);

const hasFreshDesktopBuild = desktopDistMtime > publicDistMtime;

if (!shouldSkipBuild && !hasFreshDesktopBuild) {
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
} else {
  console.log('[copy-chat-dist] Using existing desktop bundle (already newer than deployed copy)');
}

if (!existsSync(desktopDist)) {
  console.error('[copy-chat-dist] Desktop dist not found at', desktopDist);
  process.exit(1);
}

rmSync(targetDir, { recursive: true, force: true });
cpSync(desktopDist, targetDir, { recursive: true });
console.log('[copy-chat-dist] Synced chat bundle to', targetDir);
