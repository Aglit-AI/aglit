#!/usr/bin/env node

const fs = require('fs');
const path = require('path');
const { resolveElectronDistDir } = require('./utils/electron-dist-paths');

const packageDir = path.resolve(__dirname, '..');
const projectRoot = path.resolve(__dirname, '..', '..', '..');
const distDir = resolveElectronDistDir({ packageDir });
const runtimeScriptsDir = path.join(distDir, 'desktop-app', 'scripts');

const filesToCopy = [
  // Desktop app bundled helpers
  {
    source: path.join(packageDir, 'scripts', 'install-podman.js'),
    target: path.join(runtimeScriptsDir, 'install-podman.js'),
  },
  // API scripts
  {
    source: path.join(packageDir, 'api', 'scripts', 'whisper_server.py'),
    target: path.join(runtimeScriptsDir, 'whisper_server.py'),
  },
  {
    source: path.join(packageDir, 'api', 'scripts', 'audio_preprocessing.py'),
    target: path.join(runtimeScriptsDir, 'audio_preprocessing.py'),
  },
  {
    source: path.join(packageDir, 'api', 'scripts', 'whisper_transcribe.py'),
    target: path.join(runtimeScriptsDir, 'whisper_transcribe.py'),
  },
  {
    source: path.join(packageDir, 'api', 'scripts', 'p1_music_ace_runner.py'),
    target: path.join(runtimeScriptsDir, 'p1_music_ace_runner.py'),
  },
  {
    source: path.join(packageDir, 'api', 'scripts', 'p1_music_ace_server.py'),
    target: path.join(runtimeScriptsDir, 'p1_music_ace_server.py'),
  },
  {
    source: path.join(packageDir, 'api', 'scripts', 'p1_music_mlx_runner.py'),
    target: path.join(runtimeScriptsDir, 'p1_music_mlx_runner.py'),
  },
  {
    source: path.join(packageDir, 'api', 'scripts', 'p1_music_mlx_server.py'),
    target: path.join(runtimeScriptsDir, 'p1_music_mlx_server.py'),
  },
  {
    source: path.join(packageDir, 'api', 'scripts', 'home_assistant_provision.py'),
    target: path.join(runtimeScriptsDir, 'home_assistant_provision.py'),
  },
  {
    source: path.join(packageDir, 'api', 'scripts', 'kokoro_server.py'),
    target: path.join(runtimeScriptsDir, 'kokoro_server.py'),
  },
  {
    source: path.join(packageDir, 'electron', 'splash.html'),
    target: path.join(distDir, 'desktop-app', 'electron', 'splash.html'),
  },
  // API standalone MCP server (built by build-mcp-stdio-server.js, no need to copy)
  // Root-level utilities that runtime code requires at execution time
  {
    source: path.join(projectRoot, 'scripts', 'install', 'install-python.js'),
    target: path.join(runtimeScriptsDir, 'install-python.js'),
  },
  {
    source: path.join(projectRoot, 'scripts', 'install', 'install-cloudflared.js'),
    target: path.join(runtimeScriptsDir, 'install-cloudflared.js'),
  },
  {
    source: path.join(projectRoot, 'scripts', 'install', 'install-ffmpeg.js'),
    target: path.join(runtimeScriptsDir, 'install-ffmpeg.js'),
  },
  {
    source: path.join(projectRoot, 'scripts', 'install', 'install-playwright-browsers.js'),
    target: path.join(runtimeScriptsDir, 'install-playwright-browsers.js'),
  },
  {
    source: path.join(packageDir, 'scripts', 'setup-vision-assets.js'),
    target: path.join(runtimeScriptsDir, 'setup-vision-assets.js'),
  },
  {
    source: path.join(packageDir, 'scripts', 'ensure-runtime-models.js'),
    target: path.join(runtimeScriptsDir, 'ensure-runtime-models.js'),
  },
  // {
  //   source: path.join(projectRoot, 'scripts', 'install-node-runtime.js'),
  //   target: path.join(runtimeScriptsDir, 'install-node-runtime.js'),
  // },
  {
    source: path.join(projectRoot, 'scripts', 'install', 'install-whisper.js'),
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
    source: path.join(packageDir, 'api', 'scripts', 'extract-bundled-venvs.js'),
    target: path.join(runtimeScriptsDir, 'extract-bundled-venvs.js'),
  },
];

const runtimeHelperFiles = [
  // Gateway proxy helpers removed - Cloudflare tunnel now points directly to Remote Access Server
];

const directoriesToCopy = [
  {
    source: path.join(projectRoot, 'node_modules', '@ffmpeg-installer'),
    // Runtime scripts treat vendor/ as an offline/packaged node_modules subset.
    target: path.join(runtimeScriptsDir, 'vendor', '@ffmpeg-installer'),
  },
  // MLX ACE-Step dev harness + runtime helpers (used by p1_music_mlx_runner.py).
  {
    source: path.join(packageDir, 'api', 'scripts', 'p1_music_mlx'),
    target: path.join(runtimeScriptsDir, 'p1_music_mlx'),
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
  try {
    fs.cpSync(source, target, {
      recursive: true,
      force: true,
      errorOnExist: false,
      dereference: false,
    });
  } catch (error) {
    if (error && error.code === 'ENOENT') {
      console.warn(
        `[sync-runtime-scripts] Skipping directory that disappeared during copy: ${source}`
      );
      return;
    }
    throw error;
  }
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
