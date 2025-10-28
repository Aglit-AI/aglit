#!/usr/bin/env node

const fs = require('fs');
const path = require('path');

const packageDir = path.resolve(__dirname, '..');
const projectRoot = path.resolve(__dirname, '..', '..', '..');
const runtimeScriptsDir = path.join(packageDir, 'dist-electron', 'desktop-app', 'scripts');

const standaloneDir = path.join(packageDir, 'dist-electron', 'desktop-app', 'standalone');

const filesToCopy = [
  // Desktop app bundled helpers
  {
    source: path.join(packageDir, 'scripts', 'install-cli.js'),
    target: path.join(runtimeScriptsDir, 'install-cli.js'),
  },
  {
    source: path.join(packageDir, 'scripts', 'install-homebrew.js'),
    target: path.join(runtimeScriptsDir, 'install-homebrew.js'),
  },
  {
    source: path.join(packageDir, 'scripts', 'install-podman.js'),
    target: path.join(runtimeScriptsDir, 'install-podman.js'),
  },
  // API scripts
  {
    source: path.join(packageDir, 'api', 'scripts', 'whisper_transcribe.py'),
    target: path.join(runtimeScriptsDir, 'whisper_transcribe.py'),
  },
  // API standalone MCP server
  {
    source: path.join(packageDir, 'api', 'dist', 'standalone', 'mcp-stdio-server.js'),
    target: path.join(standaloneDir, 'mcp-stdio-server.js'),
  },
  // Root-level utilities that runtime code requires at execution time
  {
    source: path.join(projectRoot, 'scripts', 'install-cloudflared.js'),
    target: path.join(runtimeScriptsDir, 'install-cloudflared.js'),
  },
  {
    source: path.join(projectRoot, 'scripts', 'install-hammerspoon.js'),
    target: path.join(runtimeScriptsDir, 'install-hammerspoon.js'),
  },
  {
    source: path.join(projectRoot, 'scripts', 'install-python.js'),
    target: path.join(runtimeScriptsDir, 'install-python.js'),
  },
  {
    source: path.join(projectRoot, 'scripts', 'install-ffmpeg.js'),
    target: path.join(runtimeScriptsDir, 'install-ffmpeg.js'),
  },
  {
    source: path.join(projectRoot, 'scripts', 'install-whisper.js'),
    target: path.join(runtimeScriptsDir, 'install-whisper.js'),
  },
  {
    source: path.join(projectRoot, 'packages', 'desktop-app', 'api', 'scripts', 'setup-python-deps.js'),
    target: path.join(runtimeScriptsDir, 'setup-python-deps.js'),
  },
];

function ensureDir(dirPath) {
  if (!fs.existsSync(dirPath)) {
    fs.mkdirSync(dirPath, { recursive: true });
  }
}

function copyFile(source, target) {
  fs.copyFileSync(source, target);
}

function main() {
  ensureDir(runtimeScriptsDir);

  for (const { source, target } of filesToCopy) {
    if (!fs.existsSync(source)) {
      console.warn(`[sync-runtime-scripts] Skipping missing source: ${source}`);
      continue;
    }

    ensureDir(path.dirname(target));
    copyFile(source, target);
  }
}

if (require.main === module) {
  main();
}

module.exports = { main };
