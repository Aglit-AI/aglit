#!/usr/bin/env node

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const extensionStateDir =
  process.env.AGLIT_SAFARI_EXTENSION_STATE_DIR ||
  path.join(
    process.env.HOME,
    'Library/Containers/com.apple.Safari/Data/Library/WebKit/WebExtensions/Default',
    'ai.agli.Aglit-Safari.Extension (8DVJD3J343)'
  );

const databasePath = path.join(extensionStateDir, 'RegisteredContentScripts.db');
const intervalMs = Number(process.env.AGLIT_SAFARI_DB_WATCH_MS || 250);

function ensureDatabase() {
  fs.mkdirSync(extensionStateDir, { recursive: true });
  if (!fs.existsSync(databasePath)) {
    spawnSync('sqlite3', [databasePath, 'VACUUM;'], { stdio: 'ignore' });
  }
}

ensureDatabase();
const timer = setInterval(ensureDatabase, intervalMs);

function shutdown() {
  clearInterval(timer);
  process.exit(0);
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

console.log(
  JSON.stringify({
    watching: true,
    databasePath,
    intervalMs,
  })
);
