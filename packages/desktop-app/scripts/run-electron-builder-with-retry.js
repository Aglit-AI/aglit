#!/usr/bin/env node

/**
 * Run electron-builder with retry handling for transient packaging failures.
 *
 * Some macOS builds fail with:
 *   hdiutil: resize: failed. Resource temporarily unavailable (35)
 *
 * Windows release builds package the app once, then build NSIS and ZIP in
 * separate processes. NSIS can transiently fail while spawning its generated
 * uninstaller; retrying that target against the packaged app avoids repeating
 * the expensive dependency collection and ASAR build.
 */

const fs = require('fs');
const path = require('path');
const { spawn, spawnSync } = require('child_process');

const maxRetries = Number(process.env.AGLIT_ELECTRON_BUILDER_RETRIES || '3');
const retryDelayMs = Number(process.env.AGLIT_ELECTRON_BUILDER_RETRY_DELAY_MS || '15000');
const isWindows = process.platform === 'win32';
const builderArgs = process.argv.slice(2);
if(process.env.AGLIT_DESKTOP_ENVIRONMENT){
  require('../shared/desktop-environment.cjs').descriptor(process.env.AGLIT_DESKTOP_ENVIRONMENT);
  const selected=builderArgs.indexOf('--config');
  if(selected<0||!['electron-builder.config.cjs','electron-builder.environment.config.cjs'].includes(builderArgs[selected+1]))throw Error('Exact scoped Desktop builder configuration required');
  builderArgs[selected+1]='electron-builder.environment.config.cjs';
}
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

function isTransientBuilderError(output, retryUnknownNsisSpawn = false) {
  if (!output) {
    return false;
  }
  const normalized = String(output);
  return (
    /hdiutil:\s+(resize|create|convert|attach|detach):\s+failed\..*(Resource temporarily unavailable\s+\(35\)|resource busy|device busy|Operation timed out|temporarily unavailable)/i.test(
      normalized
    ) ||
    /Resource temporarily unavailable\s+\(35\)/i.test(normalized) ||
    /The timestamp service is not available\./i.test(normalized) ||
    /A timestamp was expected but was not found\./i.test(normalized) ||
    (isWindows && retryUnknownNsisSpawn && /spawn UNKNOWN/i.test(normalized)) ||
    (isWindows &&
      (retryUnknownNsisSpawn || builderArgs.some((arg, index) => arg === '--publish' && builderArgs[index + 1] === 'never')) &&
      /Error: read ENOTCONN/.test(normalized) &&
      normalized.includes('ChildProcess.spawn') &&
      normalized.includes('NsisTarget.executeMakensis'))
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

function windowsBuilderEnvironment() {
  const pin = require('../../../package.json').packageManager;
  const match = /^pnpm@(\d+\.\d+\.\d+)$/.exec(pin);
  if (!match) throw Error('Expected an exact pnpm version in the workspace manifest');
  const version = match[1];
  const originalPath = process.env.PATH || '';
  const roots = [process.env.PNPM_HOME, process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'pnpm')];
  const candidates = roots.filter(Boolean).map(root => path.join(root, '.tools', 'pnpm', version, 'bin'));
  // Electron Builder resolves pnpm independently for its dependency collector.
  // Include existing system-wide installations when the pin is already on PATH.
  for (const directory of [...new Set(candidates), null]) {
    if (directory && !fs.existsSync(path.join(directory, 'pnpm.cmd'))) continue;
    const env = { ...process.env };
    for (const key of Object.keys(env)) if (key.toUpperCase() === 'PATH') delete env[key];
    env.PATH = directory ? directory + path.delimiter + originalPath : originalPath;
    const probe = spawnSync('cmd.exe', ['/d', '/c', 'pnpm --version'], {
      env: { ...env, npm_config_manage_package_manager_versions: 'false' },
      encoding: 'utf8', timeout: 20000, windowsHide: true,
    });
    if (probe.status === 0 && probe.stdout.trim() === version) return env;
  }
  throw Error('Windows Electron packaging requires the workspace package manager ' + pin);
}

function runAttempt(args) {
  return new Promise(resolve => {
    const env = isWindows ? windowsBuilderEnvironment() : process.env;
    let spawnCommand = isWindows ? process.execPath : 'pnpm';
    let spawnArgs = isWindows
      ? [require.resolve('electron-builder/cli.js'), ...args]
      : ['exec', 'electron-builder', ...args];
    let ownedGroup = false;
    if (process.platform === 'darwin' && process.env.AGLIT_PACKAGE_OUTPUT_OPERATION !== undefined) {
      const lifecycle = require('../../../scripts/deploy/package-output-lifecycle.cjs');
      if (lifecycle.fromEnvironment()) {
        // pnpm 12 exec starts a new process group. Run the same frozen CLI
        // inside a recorded guardian so signing/timing keep native custody.
        const owned = lifecycle.groupCommand(
          process.execPath,
          [require.resolve('electron-builder/cli.js'), ...args],
          'finite'
        );
        spawnCommand = owned.command;
        spawnArgs = owned.args;
        ownedGroup = true;
      }
    }
    const child = spawn(spawnCommand, spawnArgs, {
      stdio: ['ignore', 'pipe', 'pipe'],
      env,
      detached: ownedGroup,
    });

    const watchdog = ownedGroup && child.pid
      ? spawn(process.execPath, [
          require.resolve('../../../scripts/dev/process-owner-watchdog.js'),
          String(process.pid), String(child.pid),
        ], { stdio: 'ignore', detached: true })
      : null;
    let watchdogFailed = false;
    const watchdogClosed = watchdog
      ? new Promise(resolve => {
          watchdog.once('close', (code, signal) => {
            if (code !== 0 || signal !== null) {
              watchdogFailed = true;
              child.kill('SIGTERM');
            }
            resolve();
          });
          watchdog.once('error', () => {
            watchdogFailed = true;
            child.kill('SIGTERM');
            resolve();
          });
        })
      : Promise.resolve();
    let interruptedSignal = null;
    const handlers = ownedGroup ? new Map(['SIGINT', 'SIGTERM'].map(signal => [signal, () => {
      interruptedSignal ??= signal;
      child.kill(signal);
    }])) : new Map();
    for (const [signal, handler] of handlers) process.on(signal, handler);
    const settle = async result => {
      await watchdogClosed;
      for (const [signal, handler] of handlers) process.off(signal, handler);
      resolve(interruptedSignal
        ? { code: interruptedSignal === 'SIGINT' ? 130 : 143, output: result.output, retryAllowed: false }
        : watchdogFailed
          ? { code: 1, output: appendWithLimit(result.output, '\nOriginal package owner watchdog failed.\n'), retryAllowed: false }
          : result);
    };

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
      void settle({ code: 1, output: captured });
    });

    child.on('close', code => {
      void settle({ code: code ?? 1, output: captured });
    });
  });
}

async function runWithRetries(args, { stage = 'builder', retryUnknownNsisSpawn = false } = {}) {
  for (let attempt = 1; attempt <= maxRetries; attempt += 1) {
    const start = Date.now();
    console.log(
      `[builder-retry] ${stage} attempt ${attempt}/${maxRetries}: electron-builder ${args.join(' ')}`
    );

    const result = await runAttempt(args);
    const elapsedSeconds = ((Date.now() - start) / 1000).toFixed(1);
    console.log(
      `[builder-retry] ${stage} attempt ${attempt} finished in ${elapsedSeconds}s (exit=${result.code})`
    );

    if (result.code === 0) {
      return 0;
    }

    const canRetry =
      result.retryAllowed !== false && attempt < maxRetries && isTransientBuilderError(result.output, retryUnknownNsisSpawn);
    if (!canRetry) {
      return result.code || 1;
    }

    cleanupTransientDmgState();
    const delay = retryDelayMs * attempt;
    console.warn(
      `[builder-retry] Transient electron-builder failure detected. Retrying in ${Math.round(delay / 1000)}s...`
    );
    await sleep(delay);
  }

  return 1;
}

async function main() {
  const isDefaultWindowsRelease =
    isWindows &&
    builderArgs.length === 2 &&
    builderArgs[0] === '--config' &&
    builderArgs[1] === 'electron-builder.config.cjs';

  if (isDefaultWindowsRelease) {
    const unpackedPath = path.resolve(__dirname, '..', '..', '..', 'release', 'win-unpacked');
    const stages = [
      { stage: 'windows-unpacked', args: [...builderArgs, '--win', '--dir'] },
      {
        stage: 'windows-nsis',
        args: [...builderArgs, '--prepackaged', unpackedPath, '--win', 'nsis'],
        retryUnknownNsisSpawn: true,
      },
      {
        stage: 'windows-zip',
        args: [...builderArgs, '--prepackaged', unpackedPath, '--win', 'zip'],
      },
    ];
    for (const stage of stages) {
      const resourcesPath = path.join(unpackedPath, 'resources');
      const packagedAppExists =
        fs.existsSync(path.join(resourcesPath, 'app.asar')) ||
        fs.existsSync(path.join(resourcesPath, 'app', 'package.json'));
      if (stage.stage !== 'windows-unpacked' && !packagedAppExists) {
        throw new Error(`Windows packaged app is missing: ${unpackedPath}`);
      }
      const code = await runWithRetries(stage.args, stage);
      if (code !== 0) {
        process.exit(code);
      }
    }
    process.exit(0);
  }

  process.exit(await runWithRetries(builderArgs));
}

main().catch(error => {
  console.error(`[builder-retry] Unhandled error: ${error instanceof Error ? error.stack : error}`);
  process.exit(1);
});
