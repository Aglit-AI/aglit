'use strict';

const fs = require('node:fs');
const path = require('node:path');
const cp = require('node:child_process');
const crypto = require('node:crypto');
const windowsCustody = process.platform === 'win32'
  ? require('../../../scripts/deploy/customer-controller-windows-custody.cjs') : null;

function privateDirectory(file) {
  if (windowsCustody) { windowsCustody.admitWindowsDirectory(file, true); return; }
  const stat = fs.lstatSync(file);
  if (!stat.isDirectory() || stat.isSymbolicLink() || stat.uid !== process.getuid() ||
      (stat.mode & 0o077) || fs.realpathSync(file) !== file)
    throw Error('Private development build directory required');
}

function ensurePrivateDirectory(file) {
  if (windowsCustody) {
    if (!fs.existsSync(file)) {
      if (!fs.existsSync(path.dirname(file))) ensurePrivateDirectory(path.dirname(file));
      windowsCustody.createPrivateWindowsDirectory(file);
    }
  } else fs.mkdirSync(file, { recursive: true, mode: 0o700 });
  privateDirectory(file);
}

function manifestBytes(file) {
  if (windowsCustody) return windowsCustody.heldPrivateWindowsBytes(file, 4 * 1024 ** 2);
  const before = fs.lstatSync(file, { bigint: true });
  const stamp = stat => [stat.dev, stat.ino, stat.uid, stat.gid, stat.mode, stat.nlink,
    stat.size, stat.mtimeNs, stat.ctimeNs].join(':');
  if (!before.isFile() || before.isSymbolicLink() || before.uid !== BigInt(process.getuid()) ||
      (before.mode & 0o077n) || before.nlink !== 1n || before.size < 1n ||
      before.size > 4n * 1024n ** 2n || fs.realpathSync(file) !== file)
    throw Error('Private development source manifest required');
  const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  try {
    if (stamp(fs.fstatSync(fd, { bigint: true })) !== stamp(before))
      throw Error('Source manifest changed');
    const bytes = fs.readFileSync(fd);
    if (stamp(fs.fstatSync(fd, { bigint: true })) !== stamp(before) ||
        stamp(fs.lstatSync(file, { bigint: true })) !== stamp(before))
      throw Error('Source manifest changed');
    return bytes;
  } finally {
    fs.closeSync(fd);
  }
}

// Darwin's killpg1 excludes zombies and returns EPERM when a retained group
// has no signal-eligible members. EPERM alone is never proof of closure.
function darwinGroupHasNoLiveMembers(group) {
  if (process.platform !== 'darwin' || !Number.isSafeInteger(group) || group < 2) return false;
  const result = cp.spawnSync('/bin/ps', ['-g', String(group), '-o', 'pid=,pgid=,uid=,stat='], {
    encoding: 'utf8', timeout: 1000, maxBuffer: 64 * 1024,
    env: { ...process.env, LC_ALL: 'C' },
  });
  if (result.error || result.signal || ![0, 1].includes(result.status) || result.stderr.trim()) return false;
  const rows = result.stdout.trim().split('\n').filter(Boolean);
  if (!rows.length) return result.status === 1;
  if (result.status !== 0 || rows.length > 2048) return false;
  return rows.every(row => {
    const fields = /^\s*([1-9][0-9]*)\s+([1-9][0-9]*)\s+([0-9]+)\s+(\S+)\s*$/.exec(row);
    return fields && Number.isSafeInteger(Number(fields[1])) &&
      Number(fields[2]) === group && Number(fields[3]) === process.getuid() && /^Z/.test(fields[4]);
  });
}

function createDevelopmentBuildSession({ cwd, env }) {
  if (env.NODE_ENV !== 'development') throw Error('Development builder cannot package releases');
  const base = path.join(cwd, 'dist-dev-electron', '.build-sessions');
  ensurePrivateDirectory(base);
  const scratch = windowsCustody
    ? path.join(base, 'session-' + crypto.randomUUID())
    : fs.mkdtempSync(path.join(base, 'session-'));
  if (windowsCustody) windowsCustody.createPrivateWindowsChild(base, scratch);
  else fs.chmodSync(scratch, 0o700);
  const log = path.join(scratch, 'build.log');
  const fd = fs.openSync(log, 'ax', 0o600);
  const child = cp.spawn(process.execPath, [__filename, scratch], {
    cwd,
    env: { ...env, NODE_ENV: 'development', AGLIT_DESKTOP_INCREMENTAL_BUILD: '1',
      AGLIT_DESKTOP_BUILD_WORKER: '1', AGLIT_ELECTRON_DIST_DIR: path.join(scratch, 'compiled') },
    stdio: ['ignore', fd, fd, 'ipc'],
    detached: process.platform !== 'win32',
  });
  fs.closeSync(fd);
  let pending = null, closing = false, closed = false, unsettled = false, closePromise;
  const ended = new Promise(resolve => child.once('close', (code, signal) => {
    closed = true;
    if (pending) {
      clearTimeout(pending.timer);
      pending.reject(Error('Development compiler exited; serving generation retained'));
      pending = null;
    }
    resolve({ code, signal });
  }));
  child.on('error', error => {
    unsettled = true;
    if (pending) {
      clearTimeout(pending.timer);
      pending.reject(error);
      pending = null;
    }
  });
  child.on('message', message => {
    if (!pending || message?.type !== 'development-build-result' || message.id !== pending.id) return;
    clearTimeout(pending.timer);
    const owner = pending;
    pending = null;
    if (message.success) owner.resolve(message);
    else owner.reject(Error('Development compilation failed; serving generation retained. Inspect ' + log));
  });

  return {
    async build({ directory, sourceManifest }) {
      if (closing || closed || pending || unsettled)
        throw Error('Development builder is unavailable or already compiling');
      const parent = path.dirname(directory);
      const relative = path.relative(path.join(cwd, 'dist-dev-electron'), parent);
      if (relative.startsWith('..') || path.isAbsolute(relative) ||
          !/^[a-f0-9-]{32,64}$/.test(path.basename(directory)))
        throw Error('Original development generation root required');
      ensurePrivateDirectory(parent);
      if (fs.existsSync(directory)) throw Error('Immutable development generation already exists');
      manifestBytes(sourceManifest);
      return new Promise((resolve, reject) => {
        const id = crypto.randomUUID();
        const timer = setTimeout(() => {
          if (pending?.id !== id) return;
          pending = null;
          unsettled = true;
          child.kill('SIGTERM');
          reject(Object.assign(Error('Development compilation timed out; compiler ownership remains held'),
            { code: 'AGLIT_DEV_COMPILER_UNSETTLED' }));
        }, 10 * 60 * 1000);
        pending = { id, resolve, reject, timer };
        child.send({ type: 'development-build', id, directory, sourceManifest }, error => {
          if (error && pending?.id === id) {
            clearTimeout(timer);
            pending = null;
            reject(error);
          }
        });
      });
    },
    close() {
      if (closePromise) return closePromise;
      closing = true;
      closePromise = (async () => {
        if (child.connected) child.send({ type: 'development-build-close' }, () => {});
        const timer = setTimeout(() => { if (!closed) child.kill('SIGTERM'); }, 5000);
        const kill = setTimeout(() => {
          if (!closed && process.platform !== 'win32') {
            try { process.kill(-child.pid, 'SIGKILL'); } catch {}
          }
        }, 15000);
        try {
          const result = await ended;
          if (result.code !== 0 || result.signal)
            throw Error('Development compiler closure is unconfirmed; its scratch files are preserved');
          if (process.platform !== 'win32') {
            let absent = false;
            for (let attempt = 0; attempt < 50; attempt++) {
              try { process.kill(-child.pid, 0); }
              catch (error) {
                if (error.code === 'ESRCH' ||
                    error.code === 'EPERM' && darwinGroupHasNoLiveMembers(child.pid)) {
                  absent = true;
                  break;
                }
                if (error.code !== 'EPERM' || process.platform !== 'darwin') throw error;
                // Live, foreign or unreadable members keep ownership held.
                // Retry briefly, then preserve the scratch tree below.
              }
              await new Promise(resolve => setTimeout(resolve, 100));
            }
            if (!absent)
              throw Error('Development compiler native children remain; scratch files are preserved');
          }
          fs.rmSync(scratch, { recursive: true });
          return result;
        } finally {
          clearTimeout(timer);
          clearTimeout(kill);
        }
      })();
      return closePromise;
    },
  };
}

async function runWorker() {
  if (!process.send || process.env.NODE_ENV !== 'development' || process.env.AGLIT_DESKTOP_BUILD_WORKER !== '1')
    throw Error('Owned development builder IPC required');
  // Independent OS-held reader: a lost watcher cannot release source custody
  // while its original compiler worker is still consuming the checkout.
  const sourceLease = require('../../../scripts/dev/source-preparation.cjs').acquireSourcePreparationLease();
  const scratch = process.argv[2];
  privateDirectory(scratch);
  const compiled = path.join(scratch, 'compiled');
  ensurePrivateDirectory(compiled);
  ensurePrivateDirectory(path.join(compiled, 'desktop-app'));
  const main = require('./build-electron-main.js');
  const mcp = require('./build-mcp-stdio-server.js');
  const contexts = require('./development-esbuild-context.cjs');
  let running = null, closing = false, sequence = 0;
  const finish = async () => {
    if (closing) return;
    closing = true;
    await contexts.dispose();
    await running?.catch(() => {});
    require('esbuild').stop();
    sourceLease.close();
    process.exit(0);
  };
  process.once('SIGTERM', () => { void finish().catch(() => process.exit(1)); });
  process.once('disconnect', () => { void finish().catch(() => process.exit(1)); });
  process.on('message', message => {
    if (message?.type === 'development-build-close') {
      void finish().catch(() => process.exit(1));
      return;
    }
    if (message?.type !== 'development-build' || closing) return;
    if (running) {
      process.send({ type: 'development-build-result', id: message.id, success: false });
      return;
    }
    const started = performance.now();
    running = (async () => {
      const bytes = manifestBytes(message.sourceManifest);
      process.env.AGLIT_DEV_SOURCE_MANIFEST = message.sourceManifest;
      // This scratch tree is never a serving generation. Only its completed
      // copies are admitted, so compiler contexts can reuse stable output paths.
      const workerManifest = path.join(compiled, 'desktop-app/customer-development-worker.json');
      if (fs.existsSync(workerManifest)) fs.unlinkSync(workerManifest);
      await main.build();
      if (closing) throw Error('Development build closing');
      await mcp.build();
      if (closing) throw Error('Development build closing');
      const sync = require.resolve('./sync-runtime-scripts.js');
      delete require.cache[sync];
      fs.rmSync(path.join(compiled, 'desktop-app/scripts'), { recursive: true, force: true });
      require(sync).main();
      // Stamp these actual final bytes. Development source is allowed to be
      // dirty, but only a genuinely clean checkout can admit its Pipeline worker.
      // Renderer HMR is separate; never attribute an older package dist/ UI to
      // this API/Electron-only candidate. Its own UI output is absent.
      const identityEnv={...process.env,AGLIT_ELECTRON_DIST_DIR:compiled,AGLIT_VITE_BUILD_OUT_DIR:path.join(compiled,'ui')};
      delete identityEnv.AGLIT_DEPLOY_SOURCE_COMMIT;
      delete identityEnv.AGLIT_CONTROLLER_SERVICE_REVISION_BASELINE;
      for(const key of Object.keys(identityEnv))if(key.startsWith('GIT_'))delete identityEnv[key];
      cp.execFileSync(process.execPath,[path.join(__dirname,'write-build-info.js')],{
        cwd:path.resolve(__dirname,'..'),env:identityEnv,stdio:'inherit',timeout:30000,
      });
      if (!manifestBytes(message.sourceManifest).equals(bytes))
        throw Error('Development source snapshot changed during compilation');
      privateDirectory(path.dirname(message.directory));
      if (fs.existsSync(message.directory)) throw Error('Immutable candidate path became occupied');
      fs.cpSync(compiled, message.directory, {
        recursive: true, errorOnExist: true, force: false, mode: fs.constants.COPYFILE_FICLONE,
        filter: file => {
          const relative = path.relative(compiled, file).split(path.sep).join('/');
          if (/^(?:(?:runtime|node_modules)|desktop-app\/(?:bin|node_modules))(?:\/|$)/.test(relative))
            throw Error('Development candidates must reuse original guest native and dependency resources');
          return true;
        },
      });
      const elapsedMs = Math.round(performance.now() - started);
      sequence++;
      process.send({ type: 'development-build-result', id: message.id, success: true,
        directory: message.directory, elapsedMs, sequence,
        sourceCommit: JSON.parse(bytes).baseCommit,
        sourceManifestSha256: crypto.createHash('sha256').update(bytes).digest('hex') });
    })().catch(error => {
      console.error(error);
      if (!closing) process.send({ type: 'development-build-result', id: message.id, success: false });
    }).finally(() => { running = null; });
  });
}

if (require.main === module) runWorker().catch(error => { console.error(error); process.exit(1); });
module.exports = { createDevelopmentBuildSession };
