'use strict';
// Mobile preparations are disposable build state. Each pool holds the build in
// progress plus the newest completed builds kept for rollback. One rule decides
// what stays: an output is retained while the process that owns it is alive, or
// while it is one of the newest completed builds. Everything else is removed.
const fs = require('node:fs'), path = require('node:path'), os = require('node:os');
const crypto = require('node:crypto'), cp = require('node:child_process');

const KINDS = ['development-ios', 'development-android', 'staging-ios', 'staging-android'];
const PIPELINE_KINDS = ['staging-ios', 'staging-android'];
// The current build and the one before it, for rollback.
const RETAINED_COMPLETED_BUILDS = 2;
// Retained builds plus the one being built.
const POOL_CAPACITY = RETAINED_COMPLETED_BUILDS + 1;
const ACTIVE = new Set(['preparing', 'prepared']);

const hash = bytes => crypto.createHash('sha256').update(bytes).digest('hex');

// A pid can be reused. The owner is alive only if a process with that pid exists
// and started no later than the record that names it was written.
function ownerAlive(r) {
  if (!Number.isSafeInteger(r.ownerPid) || r.ownerPid < 2 || !Number.isFinite(r.createdAt)) return false;
  const ps = cp.spawnSync('/bin/ps', ['-o', 'lstart=', '-p', String(r.ownerPid)], {encoding: 'utf8', env: {...process.env, LC_ALL: 'C'}});
  if (ps.error) throw ps.error;
  if (ps.status !== 0 || !ps.stdout.trim()) return false;
  const started = Date.parse(ps.stdout.trim());
  if (!Number.isFinite(started)) throw Error('Unreadable process start time for pid ' + r.ownerPid);
  return started <= r.createdAt;
}

function createLifecycle(options = {}) {
  const pipeline = fs.realpathSync(options.pipelineRoot || path.join(os.homedir(), '.aglit-ai/pipelines'));
  const uid = process.getuid?.();
  const state = path.join(pipeline, 'cache/mobile-preparations');
  fs.mkdirSync(state, {recursive: true, mode: 0o700});

  function ownedDirectory(p) {
    const s = fs.lstatSync(p);
    if (s.isSymbolicLink() || !s.isDirectory() || (uid !== undefined && s.uid !== uid) || fs.realpathSync(p) !== p) {
      throw Error('Original owned preparation directory required: ' + p);
    }
  }
  ownedDirectory(state);
  function destination(output, allowMissingParents = false) {
    if (!path.isAbsolute(output) || path.resolve(output) !== output || !output.startsWith(pipeline + path.sep) ||
        output.startsWith(state + path.sep)) throw Error('Canonical generated output below Pipeline required');
    let parent = path.dirname(output);
    // Device cleanup can retire an entire generation before its catalog record.
    while (allowMissingParents && !fs.lstatSync(parent, {throwIfNoEntry: false})) parent = path.dirname(parent);
    if (!fs.lstatSync(parent).isDirectory() || fs.realpathSync(parent) !== parent) {
      throw Error('Canonical generated output below Pipeline required');
    }
  }
  function catalog(kind) {
    if (!KINDS.includes(kind)) throw Error('Closed preparation kind required');
    const dir = path.join(state, kind);
    fs.mkdirSync(dir, {recursive: true, mode: 0o700});
    ownedDirectory(dir);
    return dir;
  }
  const recordFile = (dir, output) => path.join(dir, hash(Buffer.from(output)) + '.json');
  const read = file => JSON.parse(fs.readFileSync(file, 'utf8'));
  function write(file, value) {
    const temp = file + '.' + process.pid + '.tmp';
    fs.writeFileSync(temp, JSON.stringify(value) + '\n', {flag: 'wx', mode: 0o600});
    fs.renameSync(temp, file);
  }
  function records(dir, kind) {
    return fs.readdirSync(dir).filter(n => /^[a-f0-9]{64}\.json$/.test(n)).map(n => {
      const file = path.join(dir, n), r = read(file);
      if (r.kind !== 'aglit-mobile-preparation-v1' || r.pool !== kind || recordFile(dir, r.output) !== file) {
        throw Error('Unknown preparation record ' + file);
      }
      destination(r.output, true);
      return {file, r};
    });
  }

  // The catalog lock names its owner, so a lock left by an exited process is
  // reclaimed by the same liveness rule as the outputs it protects.
  function locked(kind, fn) {
    const dir = catalog(kind), lock = path.join(dir, '.catalog-lock');
    const owner = JSON.stringify({ownerPid: process.pid, createdAt: Date.now()});
    // Write the owner first, then link it into place: the lock never exists without its owner.
    const temp = lock + '.' + process.pid + '.' + crypto.randomUUID();
    fs.writeFileSync(temp, owner, {flag: 'wx', mode: 0o600});
    try {
      for (;;) {
        try { fs.linkSync(temp, lock); break; }
        catch (error) {
          if (error.code !== 'EEXIST') throw error;
          let held;
          try { held = fs.readFileSync(lock, 'utf8'); } catch (readError) { if (readError.code === 'ENOENT') continue; throw readError; }
          const holder = JSON.parse(held);
          if (ownerAlive(holder)) throw Error('Mobile preparation catalog ' + kind + ' is locked by live process ' + holder.ownerPid);
          // Move the lock aside and confirm it is the one judged dead before deleting it.
          const reclaimed = temp + '.reclaimed';
          try { fs.renameSync(lock, reclaimed); } catch (renameError) { if (renameError.code === 'ENOENT') continue; throw renameError; }
          const moved = fs.readFileSync(reclaimed, 'utf8');
          if (moved !== held) { fs.linkSync(reclaimed, lock); fs.unlinkSync(reclaimed); continue; }
          fs.unlinkSync(reclaimed);
          console.error('Reclaimed mobile preparation lock left by exited process ' + holder.ownerPid);
        }
      }
    } finally { fs.unlinkSync(temp); }
    try { return fn(dir); }
    finally { if (fs.readFileSync(lock, 'utf8') === owner) fs.unlinkSync(lock); }
  }

  function remove(output) {
    if (!fs.existsSync(output)) return;
    destination(output);
    ownedDirectory(output);
    fs.rmSync(output, {recursive: true});
  }

  // Apply the rule to one pool. Returns the outputs it removed.
  function retire(dir, kind) {
    const rows = records(dir, kind);
    const live = new Set(rows.filter(({r}) => ACTIVE.has(r.status) && ownerAlive(r)).map(({r}) => r.output));
    const kept = new Set(rows.filter(({r}) => r.status === 'complete' && fs.existsSync(r.output))
      .sort((a, b) => b.r.completedAt - a.r.completedAt).slice(0, RETAINED_COMPLETED_BUILDS).map(({r}) => r.output));
    const removed = [];
    for (const {file, r} of rows) {
      if (live.has(r.output)) continue;
      if (kept.has(r.output)) {
        // A completed Staging build keeps its signed products; its frozen source is spent.
        if (PIPELINE_KINDS.includes(kind) && !ownerAlive(r)) remove(path.join(r.output, 'source'));
        continue;
      }
      if (fs.existsSync(r.output)) removed.push(r.output);
      remove(r.output);
      fs.unlinkSync(file);
    }
    // A Pipeline slot folder without a record has no owner and nothing to keep.
    if (PIPELINE_KINDS.includes(kind)) {
      const parent = path.join(pipeline, 'mobile-' + kind);
      if (fs.existsSync(parent)) for (const name of fs.readdirSync(parent)) {
        const output = path.join(parent, name);
        if (!/^slot-\d+$/.test(name) || fs.existsSync(recordFile(dir, output))) continue;
        remove(output);
        removed.push(output);
      }
    }
    return {removed, retained: live.size + kept.size};
  }

  function begin(output, kind) {
    destination(output);
    return locked(kind, dir => {
      const {retained} = retire(dir, kind);
      if (retained >= POOL_CAPACITY) throw Error('Mobile preparation pool ' + kind + ' is full: ' + retained + ' builds are in progress or kept for rollback');
      if (fs.existsSync(output)) throw Error('Existing preparation must be reused or retired, never overwritten: ' + output);
      const run = process.env.AGLIT_PIPELINE_RUN_ID;
      const r = {kind: 'aglit-mobile-preparation-v1', pool: kind, output, status: 'preparing', createdAt: Date.now(), ownerPid: process.pid, ...(run ? {pipelineRun: run} : {})};
      const file = recordFile(dir, output);
      write(file, r);
      return {file, r};
    });
  }
  function mark(handle, status) {
    return locked(handle.r.pool, () => {
      const r = read(handle.file);
      if (r.ownerPid !== process.pid || r.status !== 'preparing') throw Error('Original preparation owner required');
      write(handle.file, {...r, status});
    });
  }
  async function withPreparation(output, kind, fn) {
    const handle = begin(output, kind);
    try { const value = await fn(); mark(handle, 'prepared'); return value; }
    catch (error) { try { mark(handle, 'preparation-failed'); } catch {} throw error; }
  }
  function complete(output) {
    destination(output);
    for (const kind of KINDS) {
      const dir = catalog(kind), file = recordFile(dir, output);
      if (!fs.existsSync(file)) continue;
      return locked(kind, () => {
        const r = read(file);
        if (r.output !== output || !['prepared', 'complete'].includes(r.status)) throw Error('Original prepared input required');
        // Completion order decides rollback retention, so it must be strictly increasing.
        const completedAt = Math.max(Date.now(), ...records(dir, kind).map(x => (x.r.completedAt || 0) + 1));
        write(file, {...r, status: 'complete', completedAt});
        return {retired: retire(dir, kind).removed, boundedPool: kind};
      });
    }
    return {legacyOutputPreserved: true};
  }
  // A consumer that fails after preparation releases its output for the next build.
  function failConsumer(output, kind) {
    destination(output);
    return locked(kind, dir => {
      const file = recordFile(dir, output);
      if (!fs.existsSync(file)) return {preserved: true};
      const r = read(file);
      if (r.output !== output || r.ownerPid !== process.pid || r.status !== 'prepared') return {preserved: true};
      write(file, {...r, status: 'consumer-failed'});
      return {consumerFailureRecorded: true};
    });
  }
  function pipelineOutput(kind) {
    if (!PIPELINE_KINDS.includes(kind)) throw Error('Staging Pipeline pool required');
    const parent = path.join(pipeline, 'mobile-' + kind);
    fs.mkdirSync(parent, {recursive: true, mode: 0o700});
    ownedDirectory(parent);
    return locked(kind, dir => {
      retire(dir, kind);
      for (let i = 0; i < POOL_CAPACITY; i++) {
        const output = path.join(parent, 'slot-' + i);
        if (!fs.existsSync(output) && !fs.existsSync(recordFile(dir, output))) return output;
      }
      throw Error('All ' + POOL_CAPACITY + ' mobile preparation slots for ' + kind + ' are in progress or kept for rollback');
    });
  }
  return {withPreparation, complete, begin, failConsumer, pipelineOutput, retire: kind => locked(kind, dir => retire(dir, kind).removed)};
}

function completeDevelopmentPreparation(output, appPath) {
  if (process.platform !== 'darwin') throw Error('Verify a signed development app on its macOS build host');
  const root = fs.realpathSync(output), app = fs.realpathSync(appPath);
  if (root !== output || !app.startsWith(root + path.sep) || !app.endsWith('.app')) throw Error('Original app inside its preparation output required');
  const file = path.join(root, 'development-client.json'), st = fs.lstatSync(file);
  if (!st.isFile() || st.isSymbolicLink() || st.size > 1024 ** 2 || st.uid !== process.getuid()) throw Error('Original development preparation required');
  const receipt = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (receipt.kind !== 'aglit-isolated-ios-development-client-v1' || receipt.bundleId !== 'ai.aglit.mobile.dev') throw Error('Separate native Dev identity required');
  const identity = require('../../../scripts/mobile/ios-scene-lifecycle.cjs').validateArchive({appPath: app, expectedBundleId: receipt.bundleId, expectedBuild: receipt.build, expectedVersion: receipt.version, kind: 'development'});
  cp.execFileSync('/usr/bin/codesign', ['--verify', '--deep', '--strict', app], {stdio: ['ignore', 'pipe', 'pipe'], timeout: 30000, maxBuffer: 1024 ** 2});
  return {identity, ...createLifecycle().complete(output)};
}
module.exports = {createLifecycle, completeDevelopmentPreparation};
if (require.main === module) {
  const [action, output, flag, app, ...extra] = process.argv.slice(2);
  if (action !== 'complete-development' || flag !== '--app' || !app || extra.length) throw Error('Usage: mobile-preparation-lifecycle.cjs complete-development OUTPUT --app SIGNED_APP');
  console.log(JSON.stringify(completeDevelopmentPreparation(output, app)));
}
