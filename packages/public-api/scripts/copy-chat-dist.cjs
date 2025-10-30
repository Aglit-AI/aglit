const { cpSync, rmSync, existsSync } = require('fs');
const path = require('path');

const desktopDist = path.resolve(__dirname, '../../desktop-app/dist');
const targetDir = path.resolve(__dirname, '../chat-dist');

if (!existsSync(desktopDist)) {
  console.error('[copy-chat-dist] Desktop dist not found at', desktopDist);
  process.exit(1);
}

rmSync(targetDir, { recursive: true, force: true });
cpSync(desktopDist, targetDir, { recursive: true });
console.log('[copy-chat-dist] Synced chat bundle to', targetDir);
