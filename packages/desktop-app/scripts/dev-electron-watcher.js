const { spawn, execFile } = require('child_process');
const path = require('path');
const chokidar = require('chokidar');
const readline = require('readline');
const { randomUUID } = require('crypto');
const fs = require('fs');

// Keep the running API available while compiling its replacement. Nodemon's
// kill-before-exec lifecycle cannot provide this guarantee for bundled Electron.
function runDevElectronWatcher(env, { strict = false } = {}) {
  const cwd = path.resolve(__dirname, '..');
  const config = require('../nodemon.json');
  const childEnv = { ...config.env, ...env };
  const prebuiltEntry=childEnv.AGLIT_DEV_PREBUILT_ENTRY;
  if(prebuiltEntry){
    const expected=path.join(cwd,'dist-dev-electron','host-builds');
    const relative=path.relative(expected,prebuiltEntry).split(path.sep);
    if(childEnv.AGLIT_LOCAL_GUEST!=='1'||relative.length!==4||! /^[a-f0-9]{64}$/.test(relative[0])||relative.slice(1).join('/')!=='desktop-app/electron/main.js'||fs.realpathSync(prebuiltEntry)!==prebuiltEntry)throw Error('Original host-compiled development entry required');
  }
  const delay = Number(config.delay) || 1500;
  let launcher = null;
  let builder = null;
  let cleaner = null;
  let busy = false;
  let pending = false;
  const pendingFiles = new Set();
  let closing = false;
  let timer;
  const log = message =>
    console.log(`[dev-electron-watcher] ${new Date().toISOString()} ${message}`);
  const start = (args, runEnv = childEnv, ipc = false) =>
    spawn(process.execPath, args, {
      cwd,
      env: runEnv,
      stdio: ipc ? ['inherit', 'inherit', 'inherit', 'ipc'] : 'inherit',
      detached: process.platform !== 'win32',
      windowsHide: true,
    });
  const awaitSupervisor = (child, request) =>
    new Promise((resolve, reject) => {
      const cleanup = () => {
        clearTimeout(timeout);
        child.off('message', onMessage);
        child.off('exit', onExit);
        child.off('error', onError);
      };
      const onError = error => {
        cleanup();
        reject(error);
      };
      const onExit = () => onError(new Error('Development supervisor exited before readiness'));
      const onMessage = message => {
        if (
          request
            ? message?.type !== 'development-generation-result' || message.id !== request.id
            : message?.type !== 'development-supervisor-ready'
        )
          return;
        cleanup();
        if (message.success === false)
          reject(new Error(message.error || 'Candidate failed readiness'));
        else resolve();
      };
      const timeout = setTimeout(
        () =>
          onError(new Error('Development readiness response timed out; existing runtime retained')),
        26 * 60 * 1000
      );
      child.on('message', onMessage);
      child.once('exit', onExit);
      child.once('error', onError);
      if (request)
        child.send(request, error => {
          if (error) onError(error);
        });
    });
  const stop = child =>
    new Promise(resolve => {
      if (!child?.pid || child.exitCode !== null || child.signalCode !== null) return resolve();
      const killTree = signal => {
        if (process.platform === 'win32') {
          execFile('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true }, () => {});
        } else {
          try {
            process.kill(-child.pid, signal);
          } catch (error) {
            if (error.code !== 'ESRCH') console.warn(error);
          }
        }
      };
      const timeout = setTimeout(() => killTree('SIGKILL'), 10000);
      child.once('exit', () => {
        clearTimeout(timeout);
        resolve();
      });
      // Launcher forwards shutdown to Electron and releases its ownership lease.
      if (process.platform === 'win32') killTree('SIGTERM');
      else child.kill('SIGTERM');
    });
  const buildStep = (args, runEnv) =>
    new Promise((resolve, reject) => {
      const child = start(args, runEnv);
      builder = child;
      child.once('error', reject);
      child.once('exit', (code, signal) => {
        if (builder === child) builder = null;
        if (code === 0) resolve();
        else reject(new Error(`${args.join(' ')} exited ${code ?? signal}`));
      });
    });
  async function rebuild() {
    clearTimeout(timer);
    if (closing || busy) return;
    busy = true;
    pending = false;
    const changedFiles = [...pendingFiles];
    pendingFiles.clear();
    if (changedFiles.length) {
      log(
        `Coalesced ${changedFiles.length} changed paths: ${changedFiles.slice(0, 8).join(', ')}${changedFiles.length > 8 ? ', …' : ''}`
      );
    }
    // Build artifacts are immutable for the lifetime of their runtime generation.
    const buildEnv = {
      ...childEnv,
      AGLIT_ELECTRON_DIST_DIR: prebuiltEntry ? path.resolve(path.dirname(prebuiltEntry),'../..') : path.resolve(
        cwd,
        childEnv.AGLIT_ELECTRON_DIST_DIR || 'dist-dev-electron',
        'generations',
        randomUUID()
      ),
    };
    let submitted = false;
    log(
      launcher ? 'Building replacement; current Electron remains available.' : 'Building Electron.'
    );
    try {
      if (strict && !prebuiltEntry) {
        const tsc = require.resolve('typescript/bin/tsc');
        await buildStep(
          [tsc, '-p', './api/tsconfig.json', '--incremental', '--preserveWatchOutput'],
          buildEnv
        );
        if (closing) return;
        await buildStep(
          [tsc, '-p', '../types/tsconfig.json', '--incremental', '--preserveWatchOutput'],
          buildEnv
        );
      }
      for (const script of prebuiltEntry ? [] : [
        'build-electron-main.js',
        'build-mcp-stdio-server.js',
        'sync-runtime-scripts.js',
      ]) {
        if (closing) return;
        await buildStep([path.join(__dirname, script)], buildEnv);
      }
      if (!prebuiltEntry && process.platform === 'darwin' && buildEnv.AGLIT_API_SDK_USE_XPC !== '0') {
        if (closing) return;
        await buildStep([path.join(__dirname, 'build-sdk-ipc-client.js')], {
          ...buildEnv,
          AGLIT_DEV_BUILD: '0',
        });
      }
      const runtimeNode = process.platform === 'win32' ? 'node.exe' : 'node';
      const runtimeDirectory = path.join(buildEnv.AGLIT_ELECTRON_DIST_DIR, 'runtime');
      fs.mkdirSync(runtimeDirectory, { recursive: true });
      fs.copyFileSync(
        path.resolve(
          cwd,
          childEnv.AGLIT_ELECTRON_DIST_DIR || 'dist-dev-electron',
          'runtime',
          runtimeNode
        ),
        path.join(runtimeDirectory, runtimeNode),
        fs.constants.COPYFILE_FICLONE
      );
      if (closing) return;
      // If another edit arrived during compilation, finish compiling the batch
      // before disrupting an existing application. Initial startup must progress.
      if (pending && launcher) return;
      const entryPath = path.join(
        buildEnv.AGLIT_ELECTRON_DIST_DIR,
        'desktop-app',
        'electron',
        'main.js'
      );
      if (launcher) {
        log('Build succeeded; current runtime serves while candidate proves readiness.');
        submitted = true;
        const owner = launcher;
        let waitingForDrain = false;
        while (!closing && !pending && launcher === owner) {
          try {
            await awaitSupervisor(owner, {
              type: 'replace-development-generation',
              id: randomUUID(),
              entryPath,
            });
            log('Replacement ready; supervisor selected it and retained existing session owners.');
            return;
          } catch (error) {
            // This explicit capacity refusal happens before spawning a candidate.
            // Retry the same immutable build after normal draining, preserving
            // active provider work and the two-generation limit.
            if (error.message !== 'Two runtime generations remain live; wait for draining work')
              throw error;
            if (!waitingForDrain) log('Waiting for existing work to drain before selecting the compiled replacement.');
            waitingForDrain = true;
            await new Promise(resolve => setTimeout(resolve, 2000));
          }
        }
        return;
      }
      submitted = true;
      const child = start(
        [
          path.join(__dirname, 'launch-electron.js'),
          path.join(path.dirname(entryPath), 'runtime-supervisor.js'),
        ],
        buildEnv,
        true
      );
      launcher = child;
      child.once('error', error => log(`Launcher failed: ${error.message}`));
      child.once('exit', (code, signal) => {
        if (launcher === child) {
          launcher = null;
          log(`Launcher exited ${code ?? signal}; waiting for an edit or rs.`);
        }
      });
      await awaitSupervisor(child);
      log('Development supervisor ready.');
    } catch (error) {
      if (!closing) log(`Build or readiness failed; existing runtime retained. ${error.message}`);
    } finally {
      if (!submitted && !prebuiltEntry) {
        try {
          fs.rmSync(buildEnv.AGLIT_ELECTRON_DIST_DIR, { recursive: true, force: true });
        } catch (error) {
          log(`Could not remove unused build: ${error.message}`);
        }
      }
      if (!prebuiltEntry && ['darwin', 'win32'].includes(process.platform) && !closing && !cleaner) {
        const child = start([
          path.join(__dirname, 'prune-dev-generations.js'),
          '--apply',
          '--summary',
          '--root',
          path.dirname(buildEnv.AGLIT_ELECTRON_DIST_DIR),
        ]);
        cleaner = child;
        child.once('error', error => log(`Development build cleanup deferred: ${error.message}`));
        child.once('exit', () => {
          if (cleaner === child) cleaner = null;
        });
      }
      busy = false;
      if (pending && !closing) timer = setTimeout(rebuild, delay);
    }
  }
  function schedule(file = 'manual rs') {
    if (closing) return;
    pendingFiles.add(file);
    pending = true;
    clearTimeout(timer);
    if (!busy) timer = setTimeout(rebuild, delay);
  }
  // Chokidar 4+ watches literal paths only. Resolve configuration globs to
  // concrete roots and apply exclusions ourselves so package-local Chokidar
  // versions cannot silently omit entire API source trees.
  const roots = config.watch.map(pattern => pattern.replace(/\/\*\*\/\*$/, ''));
  if (typeof path.matchesGlob !== 'function')
    throw new Error('Electron development requires Node.js 22.5+ (path.matchesGlob).');
  const ignores = [...config.ignore, 'dist-dev-electron/**/*', '**/_electron-tmp-*/**/*'].flatMap(
    pattern => [pattern, ...(pattern.endsWith('/**/*') ? [pattern.slice(0, -5)] : [])]
  );
  const watcher = chokidar.watch(prebuiltEntry || env.AGLIT_DEV_AUTO_RESTART === '0' ? [] : roots, {
    cwd,
    ignored: file => {
      const relative = (path.isAbsolute(file) ? path.relative(cwd, file) : file)
        .replace(/\\/g, '/')
        .replace(/^\.\//, '');
      return ignores.some(pattern =>
        path.matchesGlob(pattern.includes('/') ? relative : path.posix.basename(relative), pattern)
      );
    },
    ignoreInitial: true,
    useFsEvents: false,
  });
  const extensions = new Set(config.ext.split(','));
  watcher.on('all', (event, file) => {
    if (['add', 'change', 'unlink'].includes(event) && extensions.has(path.extname(file).slice(1)))
      schedule(file);
  });
  watcher.on('error', error => log(`Watch error: ${error.message}`));
  const input = readline.createInterface({ input: process.stdin });
  input.on('line', line => {
    if (line.trim() === 'rs') schedule();
  });
  async function shutdown() {
    if (closing) return;
    closing = true;
    clearTimeout(timer);
    input.close();
    await watcher.close();
    await Promise.all([stop(builder), stop(launcher), stop(cleaner)]);
    process.exit(0);
  }
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
  log(
    `Serial build-before-restart enabled; automatic changes ${env.AGLIT_DEV_AUTO_RESTART === '0' ? 'deferred (type rs)' : 'debounced'}.`
  );
  rebuild();
}

module.exports = { runDevElectronWatcher };
