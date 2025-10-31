const { cpSync, rmSync, existsSync } = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const repoRoot = path.resolve(__dirname, '../../..');
const desktopDist = path.resolve(__dirname, '../../desktop-app/dist');
const targetDir = path.resolve(__dirname, '../chat-dist');
const shouldSkipBuild = process.env.AGLIT_SKIP_DESKTOP_CHAT_BUILD === '1';

if (!shouldSkipBuild) {
  console.log('[copy-chat-dist] Building desktop chat bundle...');
  const buildResult = spawnSync('npm', ['run', 'build:ui', '--workspace', '@aglit-ai/desktop-app'], {
    cwd: repoRoot,
    stdio: 'inherit',
    env: process.env,
  });

  if (buildResult.status !== 0) {
    console.error('[copy-chat-dist] Desktop chat build failed');
    process.exit(buildResult.status ?? 1);
  }
} else {
  console.log('[copy-chat-dist] Skipping desktop chat build (AGLIT_SKIP_DESKTOP_CHAT_BUILD=1)');
}

if (!existsSync(desktopDist)) {
  console.error('[copy-chat-dist] Desktop dist not found at', desktopDist);
  process.exit(1);
}

rmSync(targetDir, { recursive: true, force: true });
cpSync(desktopDist, targetDir, { recursive: true });
console.log('[copy-chat-dist] Synced chat bundle to', targetDir);
