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
    source: path.join(packageDir, 'scripts', 'install-podman.js'),
    target: path.join(runtimeScriptsDir, 'install-podman.js'),
  },
  {
    source: path.join(projectRoot, 'scripts', 'install-provider-modules.js'),
    target: path.join(runtimeScriptsDir, 'install-provider-modules.js'),
  },
  // API scripts
  {
    source: path.join(packageDir, 'api', 'scripts', 'whisper_transcribe.py'),
    target: path.join(runtimeScriptsDir, 'whisper_transcribe.py'),
  },
  // API standalone MCP server (built by build-mcp-stdio-server.js, no need to copy)
  // Root-level utilities that runtime code requires at execution time
  {
    source: path.join(projectRoot, 'scripts', 'install-python.js'),
    target: path.join(runtimeScriptsDir, 'install-python.js'),
  },
  {
    source: path.join(projectRoot, 'scripts', 'install-cloudflared.js'),
    target: path.join(runtimeScriptsDir, 'install-cloudflared.js'),
  },
  {
    source: path.join(projectRoot, 'scripts', 'install-ffmpeg.js'),
    target: path.join(runtimeScriptsDir, 'install-ffmpeg.js'),
  },
  {
    source: path.join(projectRoot, 'scripts', 'install-node-runtime.js'),
    target: path.join(runtimeScriptsDir, 'install-node-runtime.js'),
  },
  {
    source: path.join(projectRoot, 'scripts', 'install-mcp-server.js'),
    target: path.join(runtimeScriptsDir, 'install-mcp-server.js'),
  },
  {
    source: path.join(projectRoot, 'scripts', 'install-whisper.js'),
    target: path.join(runtimeScriptsDir, 'install-whisper.js'),
  },
  {
    source: path.join(
      projectRoot,
      'packages',
      'desktop-app',
      'api',
      'scripts',
      'setup-python-deps.js'
    ),
    target: path.join(runtimeScriptsDir, 'setup-python-deps.js'),
  },
  {
    source: path.join(packageDir, 'api', 'dist', 'runtime', 'cli-capture-helper.js'),
    target: path.join(runtimeScriptsDir, 'cli-capture-helper.js'),
  },
];

const runtimeHelperFiles = [
  {
    source: path.join(packageDir, 'api', 'dist', 'runtime', 'remote-tunnel-proxy.js'),
    target: path.join(packageDir, 'dist-electron', 'runtime', 'remote-tunnel-proxy.js'),
  },
  {
    source: path.join(packageDir, 'api', 'dist', 'runtime', 'remote-tunnel-proxy.js'),
    target: path.join(
      packageDir,
      'dist-electron',
      'desktop-app',
      'runtime',
      'remote-tunnel-proxy.js'
    ),
  },
  {
    source: path.join(packageDir, 'api', 'dist', 'runtime', 'remote-access-gateway.js'),
    target: path.join(packageDir, 'dist-electron', 'runtime', 'remote-access-gateway.js'),
  },
  {
    source: path.join(packageDir, 'api', 'dist', 'runtime', 'remote-access-gateway.js'),
    target: path.join(
      packageDir,
      'dist-electron',
      'desktop-app',
      'runtime',
      'remote-access-gateway.js'
    ),
  },
];

const directoriesToCopy = [
  {
    source: path.join(projectRoot, 'node_modules', '@ffmpeg-installer'),
    target: path.join(runtimeScriptsDir, 'node_modules', '@ffmpeg-installer'),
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

function safeRemoveDirectory(target) {
  if (!fs.existsSync(target)) {
    return;
  }

  try {
    fs.rmSync(target, { recursive: true, force: true });
    return;
  } catch (error) {
    if (error && error.code !== 'ENOTEMPTY') {
      throw error;
    }
  }

  // Fallback: manually clear contents before trying again. This handles macOS
  // directory handles that can temporarily report ENOTEMPTY even with force=true.
  for (const entry of fs.readdirSync(target)) {
    const entryPath = path.join(target, entry);
    fs.rmSync(entryPath, { recursive: true, force: true });
  }

  fs.rmSync(target, { recursive: true, force: true });
}

function copyDirectory(source, target) {
  // Remove target directory if it exists to avoid symlink issues
  safeRemoveDirectory(target);
  fs.cpSync(source, target, {
    recursive: true,
    force: true,
    errorOnExist: false,
    dereference: false,
  });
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

  for (const { source, target } of runtimeHelperFiles) {
    if (!fs.existsSync(source)) {
      console.warn(`[sync-runtime-scripts] Skipping missing runtime helper: ${source}`);
      continue;
    }

    ensureDir(path.dirname(target));
    copyFile(source, target);
  }

  for (const { source, target } of directoriesToCopy) {
    if (!fs.existsSync(source)) {
      console.warn(`[sync-runtime-scripts] Skipping missing directory: ${source}`);
      continue;
    }

    ensureDir(path.dirname(target));
    copyDirectory(source, target);
  }
}

if (require.main === module) {
  main();
}

module.exports = { main };
