#!/usr/bin/env node

/**
 * Run electron-builder with retry handling for transient macOS DMG failures.
 *
 * Some macOS builds fail with:
 *   hdiutil: resize: failed. Resource temporarily unavailable (35)
 *
 * This wrapper retries that specific transient failure automatically.
 */

const { spawn, spawnSync } = require('child_process');
const { rmSync } = require('fs');
const path = require('path');

const maxRetries = Number(process.env.AGLIT_ELECTRON_BUILDER_RETRIES || '3');
const retryDelayMs = Number(process.env.AGLIT_ELECTRON_BUILDER_RETRY_DELAY_MS || '15000');
const isWindows = process.platform === 'win32';
const pnpmCmd = isWindows ? 'pnpm.cmd' : 'pnpm';
const builderArgs = process.argv.slice(2);
const captureLimitBytes = Number(
  process.env.AGLIT_ELECTRON_BUILDER_CAPTURE_BYTES || String(2 * 1024 * 1024)
);

function appendWithLimit(current, chunk) {
  const combined = `${current}${chunk}`;
  if (combined.length <= captureLimitBytes) {
    return combined;
  }
  return combined.slice(combined.length - captureLimitBytes);
}

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function cleanPackagedAppDirectory() {
  const releaseRoot = process.env.AGLIT_RELEASE_DIR
    ? path.resolve(__dirname, '..', '..', '..', process.env.AGLIT_RELEASE_DIR)
    : path.resolve(__dirname, '..', '..', '..', 'release');
  const arch = builderArgs.includes('--x64') ? 'x64' : process.arch;
  const appDirectory = builderArgs.includes('--mac')
    ? path.join(releaseRoot, arch === 'arm64' ? 'mac-arm64' : 'mac')
    : builderArgs.includes('--win')
      ? path.join(releaseRoot, 'win-unpacked')
      : null;

  if (!appDirectory) {
    return;
  }

  rmSync(appDirectory, { recursive: true, force: true });
  console.log(`[builder-retry] Cleaned generated app directory: ${appDirectory}`);
}

function isTransientBuilderError(output) {
  if (!output) {
    return false;
  }
  const normalized = String(output);
  return (
    /hdiutil:\s+(resize|create|convert|attach|detach):\s+failed\..*(Resource temporarily unavailable\s+\(35\)|resource busy|device busy|Operation timed out|temporarily unavailable)/i.test(
      normalized
    ) ||
    /Resource temporarily unavailable\s+\(35\)/i.test(normalized) ||
    /The timestamp service is not available\./i.test(normalized)
  );
}

function cleanupTransientDmgState() {
  if (process.platform !== 'darwin') {
    return;
  }

  try {
    const info = spawnSync('hdiutil', ['info'], { encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 });
    const text = `${info.stdout || ''}\n${info.stderr || ''}`;
    const lines = text.split('\n');
    const toDetach = [];

    let currentDevice = null;
    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line) continue;
      const deviceMatch = line.match(/^\/dev\/disk\S+/);
      if (deviceMatch) {
        currentDevice = deviceMatch[0];
        continue;
      }
      if (!currentDevice) continue;
      const imagePathMatch = line.match(/^image-path:\s+(.+)$/i);
      if (!imagePathMatch) continue;

      const imagePath = imagePathMatch[1].trim();
      if (/\/T\/t-[^/]+\/\d+\.dmg$/i.test(imagePath) || /Aglit AI/i.test(imagePath)) {
        toDetach.push(currentDevice);
      }
      currentDevice = null;
    }

    if (toDetach.length > 0) {
      for (const device of new Set(toDetach)) {
        console.warn(`[builder-retry] Detaching stale disk image device: ${device}`);
        spawnSync('hdiutil', ['detach', '-force', device], {
          encoding: 'utf8',
          stdio: 'ignore',
        });
      }
    }
  } catch (error) {
    console.warn(
      `[builder-retry] Failed to clean up stale disk images: ${error instanceof Error ? error.message : error}`
    );
  }
}

function runAttempt() {
  return new Promise(resolve => {
    const windowsCommand = `pnpm exec electron-builder ${builderArgs.map(quoteForCmd).join(' ')}`;
    const spawnCommand = isWindows ? 'cmd.exe' : pnpmCmd;
    const spawnArgs = isWindows
      ? ['/d', '/s', '/c', windowsCommand]
      : ['exec', 'electron-builder', ...builderArgs];
    const child = spawn(spawnCommand, spawnArgs, {
      stdio: ['ignore', 'pipe', 'pipe'],
      env: process.env,
    });

    let captured = '';

    child.stdout.on('data', chunk => {
      const text = chunk.toString();
      process.stdout.write(text);
      captured = appendWithLimit(captured, text);
    });

    child.stderr.on('data', chunk => {
      const text = chunk.toString();
      process.stderr.write(text);
      captured = appendWithLimit(captured, text);
    });

    child.on('error', error => {
      const message = error instanceof Error ? error.message : String(error);
      captured = appendWithLimit(captured, `\n${message}\n`);
      resolve({ code: 1, output: captured });
    });

    child.on('close', code => {
      resolve({ code: code ?? 1, output: captured });
    });
  });
}

function quoteForCmd(arg) {
  const value = String(arg);
  if (!/[\s"]/g.test(value)) {
    return value;
  }
  return `"${value.replace(/"/g, '\\"')}"`;
}

async function main() {
  cleanPackagedAppDirectory();

  for (let attempt = 1; attempt <= maxRetries; attempt += 1) {
    const start = Date.now();
    console.log(
      `[builder-retry] Attempt ${attempt}/${maxRetries}: pnpm exec electron-builder ${builderArgs.join(' ')}`
    );

    const result = await runAttempt();
    const elapsedSeconds = ((Date.now() - start) / 1000).toFixed(1);
    console.log(
      `[builder-retry] Attempt ${attempt} finished in ${elapsedSeconds}s (exit=${result.code})`
    );

    if (result.code === 0) {
      process.exit(0);
    }

    const canRetry = attempt < maxRetries && isTransientBuilderError(result.output);
    if (!canRetry) {
      process.exit(result.code || 1);
    }

    cleanupTransientDmgState();
    const delay = retryDelayMs * attempt;
    console.warn(
      `[builder-retry] Transient electron-builder failure detected. Retrying in ${Math.round(delay / 1000)}s...`
    );
    await sleep(delay);
  }

  process.exit(1);
}

main().catch(error => {
  console.error(`[builder-retry] Unhandled error: ${error instanceof Error ? error.stack : error}`);
  process.exit(1);
});
