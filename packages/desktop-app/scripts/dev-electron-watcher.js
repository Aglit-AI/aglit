const { spawn, execFile } = require('child_process');
const path = require('path');
const readline = require('readline');
const { randomUUID } = require('crypto');
const fs = require('fs');
const { fingerprintDevelopmentGeneration } = require('./development-generation-fingerprint.cjs');

// Keep the running API available while compiling its replacement. Nodemon's
// kill-before-exec lifecycle cannot provide this guarantee for bundled Electron.
function runDevElectronWatcher(env, { strict = false, guestAdapter = null, fileWatcher = null } = {}) {
  const chokidar = fileWatcher ?? require('chokidar');
  if (!chokidar || typeof chokidar.watch !== 'function') throw Error('Prepared development file watcher required');
  const cwd = path.resolve(__dirname, '..');
  const config = require('../nodemon.json');
  if(guestAdapter&&['prepareBuild','stageGeneration','activateGeneration','close'].some(name=>typeof guestAdapter[name]!=='function'))throw Error('Original Desktop guest handoff adapter required');
  const childEnv = { ...config.env, ...env, ...(guestAdapter?{NODE_ENV:'development',AGLIT_LOCAL_GUEST:'1',AGLIT_API_SDK_USE_XPC:'0',AGLIT_SKIP_ELECTRON_TYPE_CHECK:strict?'0':'1'}:{}) };
  let guestActivated=false,buildSession=null;
  const guestBuildRoot=guestAdapter?path.join(cwd,'dist-dev-electron','guest-generations',randomUUID()):null;
  const prebuiltEntry=childEnv.AGLIT_DEV_PREBUILT_ENTRY;
  if(prebuiltEntry&&!guestAdapter){
    const expected=path.join(cwd,'dist-dev-electron','host-builds');
    const relative=path.relative(expected,prebuiltEntry).split(path.sep);
    if(childEnv.AGLIT_LOCAL_GUEST!=='1'||relative.length!==4||! /^[a-f0-9]{64}$/.test(relative[0])||relative.slice(1).join('/')!=='desktop-app/electron/main.js'||fs.realpathSync(prebuiltEntry)!==prebuiltEntry)throw Error('Original host-compiled development entry required');
  }
  const delay = Number(config.delay) || 1500;
  let launcher = null;
  let selectedFingerprint = null;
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
  let activeRebuild=null;
  function rebuild(){if(activeRebuild)return activeRebuild;const value=rebuildOnce();activeRebuild=value;void value.then(()=>{if(activeRebuild===value)activeRebuild=null},()=>{if(activeRebuild===value)activeRebuild=null});return value}
  async function rebuildOnce() {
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
      AGLIT_ELECTRON_DIST_DIR: guestAdapter ? path.join(guestBuildRoot,randomUUID()) : prebuiltEntry ? path.resolve(path.dirname(prebuiltEntry),'../..') : path.resolve(
        cwd,
        childEnv.AGLIT_ELECTRON_DIST_DIR || 'dist-dev-electron',
        'generations',
        randomUUID()
      ),
    };
    let submitted = false;
    log(
      guestAdapter ? (guestActivated?'Building guest Desktop replacement; current guest runtime remains available.':'Building initial guest Desktop JavaScript.') : launcher ? 'Building replacement; current Electron remains available.' : 'Building Electron.'
    );
    try {
      if(guestAdapter){
        if(buildSession&&changedFiles.some(file=>file.replace(/\\/g,'/').startsWith('scripts/'))){await buildSession.close();buildSession=null}
        const snapshot=await guestAdapter.prepareBuild({changedFiles});
        if(closing)return;
        buildSession??=require('./development-build-session.cjs').createDevelopmentBuildSession({cwd,env:childEnv});
        const built=await buildSession.build({directory:buildEnv.AGLIT_ELECTRON_DIST_DIR,sourceManifest:snapshot.sourceManifest});
        log(`Desktop JavaScript compiled in ${built.elapsedMs} ms (builder generation ${built.sequence}, source ${built.sourceCommit}, manifest ${built.sourceManifestSha256}).`);
        if(closing||pending&&guestActivated)return;
        // The guest transport owns admission and readiness acknowledgements.
        // Neither a copied payload nor a written descriptor proves activation.
        submitted=true;const initial=!guestActivated;
        const staged=await guestAdapter.stageGeneration({directory:buildEnv.AGLIT_ELECTRON_DIST_DIR,sourceManifest:snapshot.sourceManifest,initial});
        let waitingForDrain=false;
        while(!closing){
          try{await guestAdapter.activateGeneration(staged,{initial});guestActivated=true;break}
          catch(error){if(error.message!=='Two runtime generations remain live; wait for draining work')throw error;
            if(pending)return;if(!waitingForDrain)log('Guest session owners are still draining; retaining the same compiled candidate.');waitingForDrain=true;
            await new Promise(resolve=>setTimeout(resolve,2000));}
        }
        if(!closing){
          // Readiness acknowledges the Host's independent immutable shared
          // copy. The physical compiler no longer owns any live runtime bytes.
          fs.rmSync(buildEnv.AGLIT_ELECTRON_DIST_DIR,{recursive:true,force:true});
          log('Guest Desktop generation ready; original session owners retain their drain guards.');
        }return;
      }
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
      let candidateFingerprint = null;
      if (!prebuiltEntry) {
        try {
          candidateFingerprint = fingerprintDevelopmentGeneration(buildEnv.AGLIT_ELECTRON_DIST_DIR);
        } catch (error) {
          log(`Generation comparison unavailable; retaining normal readiness checks. ${error.message}`);
        }
        // rs is an explicit recovery request and must still replace the runtime.
        if (launcher && candidateFingerprint && candidateFingerprint === selectedFingerprint &&
            !changedFiles.includes('manual rs')) {
          log('Runtime output unchanged; keeping the current generation and all session owners.');
          return;
        }
      }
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
            selectedFingerprint = candidateFingerprint;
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
          selectedFingerprint = null;
          log(`Launcher exited ${code ?? signal}; waiting for an edit or rs.`);
        }
      });
      await awaitSupervisor(child);
      selectedFingerprint = candidateFingerprint;
      log('Development supervisor ready.');
    } catch (error) {
      if(error.code==='AGLIT_DEV_COMPILER_UNSETTLED')submitted=true; // Preserve the still-owned output.
      if (!closing) log(`Build or readiness failed; existing runtime retained. ${error.message}`);
    } finally {
      if (!submitted && (!prebuiltEntry||guestAdapter)) {
        try {
          fs.rmSync(buildEnv.AGLIT_ELECTRON_DIST_DIR, { recursive: true, force: true });
        } catch (error) {
          log(`Could not remove unused build: ${error.message}`);
        }
      }
      if (!guestAdapter && !prebuiltEntry && ['darwin', 'win32'].includes(process.platform) && !closing && !cleaner) {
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
  // The physical compiler consumes SDK source and copies the live JSON schemas.
  // Their existing dist watchers do not observe edits to those inputs.
  if(guestAdapter)roots.push('../sdk/src','../types/schema');
  const declaredRoots = roots.map(root => path.resolve(cwd, root));
  const isDeclaredPath = file => {
    const absolute = path.resolve(cwd, file);
    return declaredRoots.some(root => {
      const relative = path.relative(root, absolute);
      return relative === '' || (!path.isAbsolute(relative) && relative !== '..' && !relative.startsWith('..' + path.sep));
    });
  };
  if (typeof path.matchesGlob !== 'function')
    throw new Error('Electron development requires Node.js 22.5+ (path.matchesGlob).');
  const ignores = [...config.ignore, 'dist-dev-electron/**/*', '**/_electron-tmp-*/**/*'].flatMap(
    pattern => [pattern, ...(pattern.endsWith('/**/*') ? [pattern.slice(0, -5)] : [])]
  );
  const watcher = chokidar.watch(prebuiltEntry&&!guestAdapter || env.AGLIT_DEV_AUTO_RESTART === '0' ? [] : roots, {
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
    if (isDeclaredPath(file) && ['add', 'change', 'unlink'].includes(event) && extensions.has(path.extname(file).slice(1)))
      schedule(file);
  });
  watcher.on('error', error => log(`Watch error: ${error.message}`));
  const input = guestAdapter?null:readline.createInterface({ input: process.stdin });
  input?.on('line', line => {
    if (line.trim() === 'rs') schedule();
  });
  let shutdownPromise;
  function shutdown(){
    if(shutdownPromise)return shutdownPromise;
    closing=true;clearTimeout(timer);input?.close();
    shutdownPromise=(async()=>{
      await watcher.close();
      const closed=await Promise.allSettled([stop(builder),stop(launcher),stop(cleaner),buildSession?.close(),guestAdapter?.close()]);
      await activeRebuild?.catch(()=>{});
      const failed=closed.find(value=>value.status==='rejected');if(failed)throw failed.reason;
    })().finally(()=>{
      process.off('SIGINT',onSignal);process.off('SIGTERM',onSignal);
    });return shutdownPromise;
  }
  function onSignal(){void shutdown().then(()=>process.exit(0),error=>{console.error(error.message);process.exitCode=1})}
  // A Host-owned watcher returns a close handle; the Host owns its own signals.
  if(!guestAdapter){process.on('SIGINT',onSignal);process.on('SIGTERM',onSignal)}
  log(
    `Serial build-before-restart enabled; automatic changes ${env.AGLIT_DEV_AUTO_RESTART === '0' ? 'deferred (type rs)' : 'debounced'}.`
  );
  void rebuild();
  return Object.freeze({close:shutdown,rebuild:()=>schedule()});
}

module.exports = { runDevElectronWatcher };
