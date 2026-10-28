'use strict';
const fs = require('node:fs'), path = require('node:path');
const { artifactRoot, buildWorkspace } = require('./pipeline-build-workspace.cjs');
const ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
function live(pid) {
  if (!Number.isSafeInteger(pid) || pid < 1) return true;
  try { process.kill(pid, 0); return true; } catch (error) { return error.code !== 'ESRCH'; }
}
function privateDirectory(root, target) {
  const relative = path.relative(root, target);
  if (relative.startsWith('..') || path.isAbsolute(relative)) throw Error('Artifact path escaped root');
  for (let current = target; ; current = path.dirname(current)) {
    if (fs.existsSync(current)) {
      const stat = fs.lstatSync(current);
      if (!stat.isDirectory() || stat.isSymbolicLink()) throw Error('Unsafe artifact directory');
    }
    if (current === root) break;
  }
}
function saveManifest(workspace, value) {
  const temporary = workspace.manifest + '.' + process.pid + '.tmp';
  fs.writeFileSync(temporary, JSON.stringify(value) + '\n', { mode: 0o600, flag: 'wx' });
  fs.renameSync(temporary, workspace.manifest);
}
function acquire(root) {
  const lock = path.join(root, '.retention-lock');
  if (fs.existsSync(lock)) {
    privateDirectory(root, lock);
    const file = path.join(lock, 'owner.json');
    if (fs.existsSync(file)) {
      const stat = fs.lstatSync(file);
      if (stat.isFile() && !stat.isSymbolicLink() && stat.size < 4096) {
        const owner = JSON.parse(fs.readFileSync(file, 'utf8'));
        if (!live(owner.pid) && fs.readdirSync(lock).length === 1) { fs.unlinkSync(file); fs.rmdirSync(lock); }
      }
    }
  }
  fs.mkdirSync(lock);
  fs.writeFileSync(path.join(lock, 'owner.json'), JSON.stringify({ pid: process.pid }), { mode: 0o600, flag: 'wx' });
  return () => { fs.unlinkSync(path.join(lock, 'owner.json')); fs.rmdirSync(lock); };
}
function pinRelease(config, releaseId, jobId, pid) {
  if (!ID.test(releaseId) || !ID.test(jobId) || !Number.isSafeInteger(pid) || pid < 1) throw Error('Invalid artifact pin');
  const root = artifactRoot(config); privateDirectory(root, root);
  const unlock = acquire(root);
  try {
    const uses = path.join(root, 'uses'); privateDirectory(root, uses);
    fs.mkdirSync(uses, { recursive: true, mode: 0o700 });
    fs.writeFileSync(path.join(uses, jobId + '.json'), JSON.stringify({ releaseId, pid }), { flag: 'wx', mode: 0o600 });
  } finally { unlock(); }
}
function collectArtifacts(config) {
  const root = artifactRoot(config);
  fs.mkdirSync(root, { recursive: true, mode: 0o700 }); privateDirectory(root, root);
  const unlock = acquire(root);
  const before = fs.statfsSync(root), rows = [], jobs = [];
  try {
    // Resource publication has independent settlement/quarantine and per-kind
    // retention. It must never replace the latest admitted desktop release.
    rows.push(...require('./pipeline-resource-lifecycle.cjs').collectResourcePayloads(config));
    const jobRoot = path.join(root, 'jobs'); privateDirectory(root, jobRoot);
    if (fs.existsSync(jobRoot)) for (const entry of fs.readdirSync(jobRoot, { withFileTypes: true })) {
      if (!entry.isDirectory() || !ID.test(entry.name)) continue;
      const workspace = buildWorkspace(config, entry.name); privateDirectory(root, workspace.root);
      if (fs.existsSync(path.join(workspace.root, 'resource-lifecycle.json'))) continue;
      try {
        const stat = fs.lstatSync(workspace.manifest);
        if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 65536) throw Error('Unbounded manifest');
        const manifest = JSON.parse(fs.readFileSync(workspace.manifest, 'utf8'));
        if (manifest.version !== 2 || manifest.jobId !== entry.name || manifest.outputs !== workspace.outputs ||
            !/^[a-f0-9]{40}$/.test(manifest.source) || !['preparing','admitted','failed'].includes(manifest.state) ||
            typeof manifest.finished !== 'boolean' || !Number.isSafeInteger(manifest.ownerPid) || manifest.ownerPid < 1 ||
            !Array.isArray(manifest.children) || manifest.children.some(pid => !Number.isSafeInteger(pid) || pid < 1)) throw Error('Unknown manifest');
        // A missing process is not a terminal operation receipt. Interrupted or
        // preparing work keeps its original payload until its owner reconciles it.
        jobs.push({ workspace, manifest, active: manifest.finished !== true });
      } catch { rows.push({ jobId: entry.name, action: 'preserved', reason: 'unknown-manifest' }); }
    }
    const latest = jobs.filter(j => j.manifest.state === 'admitted' && Number.isSafeInteger(j.manifest.admittedAt))
      .sort((a, b) => b.manifest.admittedAt - a.manifest.admittedAt)[0];
    const pins = new Set();
    for(const job of jobs.filter(j=>j.manifest.state==='admitted'&&j.manifest.finished===true&&Number.isSafeInteger(j.manifest.admittedAt)).sort((a,b)=>b.manifest.admittedAt-a.manifest.admittedAt).slice(0,2))pins.add(job.manifest.jobId);
    // A compiled release cannot replace the installer needed to enroll another
    // guest. Keep the newest two admitted native payloads for each platform even
    // when baselineRoot contains only an exported compatibility descriptor.
    const nativePlatforms = new Map();
    const admitted = jobs.filter(j => j.manifest.state === 'admitted' && j.manifest.finished === true && Number.isSafeInteger(j.manifest.admittedAt))
      .sort((a, b) => b.manifest.admittedAt - a.manifest.admittedAt);
    for (const job of admitted) {
      const payload = path.join(root, 'candidates', job.manifest.jobId, 'payload');
      const receipt = path.join(payload, 'receipt.json');
      if (!fs.existsSync(receipt)) continue;
      try {
        privateDirectory(root, payload);
        const fd = fs.openSync(receipt, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
        let value;
        try {
          const stat = fs.fstatSync(fd);
          if (!stat.isFile() || stat.size > 1048576) throw Error('Unbounded candidate receipt');
          value = JSON.parse(fs.readFileSync(fd, 'utf8'));
        } finally { fs.closeSync(fd); }
        if (![1, 2, 3].includes(value.version) || value.sha !== job.manifest.source ||
            !value.payloads || typeof value.payloads !== 'object' || Array.isArray(value.payloads) ||
            !Object.keys(value.payloads).length || Object.keys(value.payloads).some(p => !['mac', 'win', 'linux'].includes(p))) throw Error('Unknown candidate receipt');
        if (value.version === 3) {if(!ID.test(value.baselineReleaseId||''))throw Error('Unknown runtime baseline');pins.add(value.baselineReleaseId);continue;}
        const platforms = Object.keys(value.payloads);
        if (platforms.some(p => (nativePlatforms.get(p)||0)<2)) pins.add(job.manifest.jobId);
        for (const platform of platforms) nativePlatforms.set(platform,(nativePlatforms.get(platform)||0)+1);
      } catch {
        pins.add(job.manifest.jobId);
        rows.push({ jobId: job.manifest.jobId, action: 'preserved', reason: 'unknown-candidate-receipt' });
      }
    }
    // A newer code-only candidate must not collect its native compatibility
    // baseline. Operator configuration, not candidate input, owns this pin.
    const baseline = config.runtimeRelease?.baselineRoot;
    if (baseline !== undefined) {
      if (typeof baseline !== 'string' || !path.isAbsolute(baseline)) throw Error('Unknown native baseline path');
      const relative = path.relative(root, baseline), parts = relative.split(path.sep);
      if (!relative.startsWith('..') && !path.isAbsolute(relative) &&
          ['jobs', 'candidates', 'admitted-releases'].includes(parts[0]) && ID.test(parts[1] || '')) pins.add(parts[1]);
    }
    const uses = path.join(root, 'uses'); privateDirectory(root, uses);
    if (fs.existsSync(uses)) for (const name of fs.readdirSync(uses)) {
      // Unknown use markers block collection; a failed inventory is never an empty pin set.
      const file = path.join(uses, name), stat = fs.lstatSync(file);
      if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 4096) throw Error('Unknown artifact use marker');
      const use = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (!ID.test(use.releaseId)) throw Error('Unknown artifact release pin');
      if (live(use.pid)) pins.add(use.releaseId); else fs.unlinkSync(file);
    }
    for(const job of jobs)if(!job.active)rows.push(...require('./pipeline-host-retention.cjs').retireIntermediates(config,job.manifest));
    for (const job of jobs) {
      const { workspace, manifest } = job;
      if (job.active || job === latest || pins.has(manifest.jobId)) continue;
      // Host packaging can finish signing/notarization before cache or sealed
      // admission fails. Keep those original bytes for diagnosis; this generic
      // desktop collector has no proof that a failed host artifact is obsolete.
      if(manifest.buildMode==='host-controller'&&manifest.state!=='admitted'){
        rows.push({jobId:manifest.jobId,action:'preserved',reason:'host-artifact-admission-unconfirmed'});continue;
      }
      const targets = [workspace.outputs, path.join(root, 'candidates', manifest.jobId), path.join(root, 'admitted-releases', manifest.jobId)];
      // These are private payload directories from a validated runner manifest, never source.
      for (const target of targets) {
        privateDirectory(root, target);
        if (fs.existsSync(target)) { fs.rmSync(target, { recursive: true }); rows.push({ path: target, action: 'removed' }); }
      }
    }
    const cache = path.join(root, 'cache', '.deploy-state', 'committed-source'); privateDirectory(root, cache);
    const installs = [];
    if (fs.existsSync(cache)) for (const entry of fs.readdirSync(cache, { withFileTypes: true })) {
      if (!entry.isDirectory() || !entry.name.startsWith('cache-')) continue;
      const stage = path.join(cache, entry.name); privateDirectory(root, stage);
      try {
        const file = path.join(stage, 'committed-source-manifest.json'), stat = fs.lstatSync(file);
        if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 65536) continue;
        const manifest = JSON.parse(fs.readFileSync(file, 'utf8'));
        if (typeof manifest.sourceRoot !== 'string' || fs.realpathSync(manifest.sourceRoot) !== path.join(stage, 'source') ||
            !(manifest.dependenciesStatus === 'completed' || manifest.status === 'failed')) continue;
        installs.push({ stage, source: path.join(stage, 'source'), time: Date.parse(manifest.dependenciesCompletedAt) || 0 });
      } catch { rows.push({ path: stage, action: 'preserved', reason: 'unknown-dependency-owner' }); }
    }
    installs.sort((a, b) => b.time - a.time);
    for (const install of installs.slice(1)) {
      const lockPath = install.stage + '.lock';
      try { fs.mkdirSync(lockPath); } catch (error) { if (error.code === 'EEXIST') continue; throw error; }
      try {
        // Only installed dependency directories, not source or retained release artifacts.
        const targets = [path.join(install.source, 'node_modules'), path.join(install.stage, '.pnpm-install-store')];
        const packages = path.join(install.source, 'packages'); privateDirectory(root, packages);
        if (fs.existsSync(packages)) for (const entry of fs.readdirSync(packages, { withFileTypes: true })) {
          if (entry.isDirectory()) targets.push(path.join(packages, entry.name, 'node_modules'));
        }
        for (const target of targets) {
          privateDirectory(root, target);
          if (fs.existsSync(target)) { fs.rmSync(target, { recursive: true }); rows.push({ path: target, action: 'removed-dependencies' }); }
        }
      } finally { fs.rmdirSync(lockPath); }
    }
    const after = fs.statfsSync(root), result = { at: Date.now(), root, latestBuild: latest?.manifest.jobId || null,
      dependencyCache: installs[0]?.stage || null, beforeFreeBytes: before.bavail * before.bsize,
      afterFreeBytes: after.bavail * after.bsize, rows };
    fs.writeFileSync(path.join(root, 'retention.json'), JSON.stringify(result) + '\n', { mode: 0o600 });
    return result;
  } finally { unlock(); }
}
async function retireClosedFailedHostArtifacts(config, candidates, authorize, assertIdle) {
  const root=artifactRoot(config);privateDirectory(root,root);const unlock=acquire(root),rows=[];
  try {
    let inspected=0;
    for(const candidate of candidates){
      if(!candidate||!ID.test(candidate.jobId)||!/^[a-f0-9]{40}$/.test(candidate.sha)||!Number.isSafeInteger(candidate.updatedAt))throw Error('Invalid failed host retention candidate');
      const workspace=buildWorkspace(config,candidate.jobId);privateDirectory(root,workspace.root);
      if(!fs.existsSync(workspace.manifest))continue;
      const stat=fs.lstatSync(workspace.manifest);if(!stat.isFile()||stat.isSymbolicLink()||stat.nlink!==1||stat.size>65536)throw Error('Protected failed host manifest required');
      const manifest=JSON.parse(fs.readFileSync(workspace.manifest,'utf8'));
      if(!manifest.hostOutputPlan||![2,3].includes(manifest.hostOwnedOutputs?.version))continue;
      const prior=path.join(config.stateDirectory,'automatic-retention',candidate.jobId+'-host-intermediates.json');
      if(fs.existsSync(prior)){const st=fs.lstatSync(prior);if(!st.isFile()||st.isSymbolicLink()||st.nlink!==1||st.size>65536||(st.mode&0o077)||(process.getuid&&st.uid!==process.getuid()))throw Error('Protected prior host retention intent required');continue;}
      if(++inspected>4)break;
      if(manifest.version!==2||manifest.jobId!==candidate.jobId||manifest.source!==candidate.sha)throw Error('Failed host canonical/native owner mismatch');
      try{rows.push(...await require('./pipeline-host-retention.cjs').retireFailedIntermediates(config,manifest,()=>authorize(candidate),assertIdle));}
      catch(error){assertIdle();const causes={
        'Failed source revision changed':'source-revision-changed',
        'Failed generated outputs changed':'output-identity-changed',
        'Failed output volume changed':'output-volume-changed',
        'Native output volume identity unavailable':'output-volume-unconfirmed',
        'Closed failed native host owner required':'native-owner-unconfirmed',
        'Exact host build lane source required':'source-lane-unconfirmed',
        'Original host source owner changed':'source-owner-unconfirmed',
        'Failed host source has sealed admission':'sealed-source-admission',
      };rows.push({jobId:candidate.jobId,action:'preserved',reason:'failed-host-native-custody-unconfirmed',cause:Object.hasOwn(causes,error?.message)?causes[error.message]:'other-custody-check'});}
    }
    return rows;
  } finally {unlock();}
}
module.exports = { collectArtifacts, saveManifest, pinRelease, retireClosedFailedHostArtifacts };
if (require.main === module) {
  try {
    const config = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
    if (process.argv[3] === '--pin') {
      pinRelease(config, process.argv[4], process.argv[5], Number(process.argv[6]));
      process.exit(0);
    }
    const result = collectArtifacts(config);
    if (process.argv.includes('--admission')) {
      const minimum = config.minimumBuildFreeBytes ?? 50 * 1000 ** 3;
      if (!Number.isSafeInteger(minimum) || minimum < 0) throw Error('Invalid build free-space floor');
      if (result.afterFreeBytes < minimum) throw Error('Insufficient disk headroom after artifact retention');
    }
    console.log(JSON.stringify({ root: result.root, latestBuild: result.latestBuild, removed: result.rows.filter(r => r.action.startsWith('removed')).length, freeBytes: result.afterFreeBytes }));
  } catch (error) { console.error(error.message); process.exitCode = 1; }
}
