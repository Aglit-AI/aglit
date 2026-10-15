'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');
const { stageRuntimeCandidate, readRuntimeCandidate } = require('./runtime-release-storage.cjs');
const { resumePending, retainPending } = require('./runtime-pending-archive.cjs');
const { sourceChangesSupportRuntimeRelease } = require('../../packages/desktop-app/scripts/utils/runtime-source-compatibility.cjs');
const sha = bytes => crypto.createHash('sha256').update(bytes).digest('hex');

function publisherOptions(config, repository) {
  if (typeof config.githubExecutable !== 'string' || !path.isAbsolute(config.githubExecutable)) throw Error('Runtime publishing requires the configured absolute GitHub CLI');
  const repo = new URL(repository).pathname.slice(1).replace(/\.git$/, '');
  if (!/^[A-Za-z0-9_-]+\/[A-Za-z0-9_.-]+$/.test(repo)) throw Error('Invalid compiled-release repository');
  let writable = false;
  try {
    writable = execFileSync(config.githubExecutable, ['api', 'repos/' + repo, '--jq', '.permissions.push'], {
      encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 20000, maxBuffer: 65536,
      env: { ...process.env, GH_PROMPT_DISABLED: '1' },
    }).trim() === 'true';
  } catch { /* No credential or API error content enters build logs. */ }
  if (!writable) throw Error('Configured GitHub publisher cannot write the compiled-release repository');
  return { askpass: path.join(__dirname, 'runtime-release-askpass.cjs'), githubExecutable: config.githubExecutable };
}

function runtimeConfig(config) {
  const value = config.runtimeRelease;
  if (value === undefined || value === null) return null;
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      Object.keys(value).some(key => !['baselineRoot', 'signingKeyPath', 'feedUrl', 'publisher'].includes(key)) ||
      !['baselineRoot', 'signingKeyPath'].every(key => typeof value[key] === 'string' && path.isAbsolute(value[key]))) {
    throw Error('Invalid runtime release runner configuration');
  }
  if(value.publisher!==undefined&&!['github-cli','external-operator'].includes(value.publisher))throw Error('Invalid runtime publisher mode');
  const { gitFeed } = require('../../packages/desktop-app/api/src/services/deploy/runtime-release-git.cjs');
  const feed = gitFeed(value.feedUrl);
  const stat = fs.lstatSync(value.signingKeyPath);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 16000 ||
      process.platform !== 'win32' && (stat.mode & 0o077)) throw Error('Runtime signing key must be owner-protected');
  const key = crypto.createPrivateKey(fs.readFileSync(value.signingKeyPath));
  if (key.asymmetricKeyType !== 'ed25519') throw Error('Runtime signing key must be Ed25519');
  const publicKey = crypto.createPublicKey(key).export({ type: 'spki', format: 'pem' });
  return { ...value, repository: feed.repository, publicKey, keyId: sha(crypto.createPublicKey(key).export({ type: 'spki', format: 'der' })) };
}
function eligibleSource(repo, source, settings) {
  const file = path.join(settings.baselineRoot, 'dist-electron/desktop-app/build-info.json');
  if (!fs.existsSync(file)) return false;
  const baseline = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (baseline.runtimeReleaseKeyId !== settings.keyId || baseline.runtimeReleaseFeedUrl !== settings.feedUrl ||
      baseline.runtimeMinified !== true || baseline.dirty !== false || !/^[a-f0-9]{40}$/.test(baseline.gitCommit || '')) return false;
  try {
    execFileSync('git', ['merge-base', '--is-ancestor', baseline.gitCommit, source], { cwd: repo, stdio: 'pipe' });
    const changed = execFileSync('git', ['diff', '--name-only', baseline.gitCommit, source], { cwd: repo, encoding: 'utf8' }).trim().split('\n').filter(Boolean);
    return sourceChangesSupportRuntimeRelease(changed);
  } catch { return false; }
}
async function executeRuntimeJob({ config, job, platform, devicePlatforms, candidate, run, authorize, deviceInventory, log = console.log }) {
  if (!['build', 'canary', 'promote'].includes(job.action)) return null;
  const startedAt=Date.now();
  const timing=(phase,phaseStartedAt,extra={})=>log(JSON.stringify({runtimeJobTiming:{jobId:job.id,source:job.sha,phase,elapsedMs:Date.now()-phaseStartedAt,...extra}}));
  const settings = runtimeConfig(config);
  if (job.action === 'build') {
    if (process.platform === 'win32' || !settings || !eligibleSource(config.repo, job.sha, settings)) {
      if(job.sourceBranch)throw Error('Runtime branch requires an enrolled compatible code-only baseline');
      return null;
    }
    if (!platform || job.deviceIds.some(id => devicePlatforms[id] !== platform)) throw Error('Runtime build requires its selected native platform');
    await authorize();
    const externalOperator=settings.publisher==='external-operator';
    const publisher = externalOperator ? undefined : publisherOptions(config, settings.repository);
    const c = await candidate(job);
    fs.mkdirSync(path.join(c.payload, platform), { recursive: true, mode: 0o700 });
    const archive = path.join(c.payload, platform, 'release.runtime.gz');
    const baseline=JSON.parse(fs.readFileSync(path.join(settings.baselineRoot,'dist-electron/desktop-app/build-info.json')));
    const sourceDigest=execFileSync('git',['rev-parse',job.sha+':packages/desktop-app'],{cwd:config.repo,encoding:'utf8'}).trim();
    const pending={stateDirectory:config.stateDirectory,publicKey:settings.publicKey,baseline,archive,
      identity:{source:job.sha,platform:process.platform,arch:process.arch,keyId:settings.keyId,feedUrl:settings.feedUrl,baselineFingerprint:baseline.fingerprint,sourceDigest}};
    const lookupStartedAt=Date.now();
    let provenance=await resumePending(pending);
    timing('archive-lookup',lookupStartedAt,{cacheHit:Boolean(provenance)});
    if(!provenance){
      // build:deps also compiles these workspaces; they are not desktop package dependencies.
      const pm=require('./native-package-manager.cjs').nativePackageManager('pnpm');
      const installStartedAt=Date.now();
      await run(process.execPath,['scripts/dev/low-resource-run.js','--',pm.executable,...pm.args,'install','--prefer-offline','--frozen-lockfile','--ignore-scripts',
        '--os',process.platform,'--cpu',process.arch,'--network-concurrency','4',
        '--filter','@aglit-ai/desktop-app...','--filter','@aglit-ai/aglit-workspace...',
        '--filter','@aglit-ai/enterprise-workspace...'],{cwd:c.source,timeout:240000,env:{CI:'true'}});
      timing('dependencies',installStartedAt);
      // Finite JS compilation uses the CPU queue, independent of an installer
      // holding its heavyweight signing/notarization lease. All outputs are local
      // to this candidate; device activation still uses the authorized job lease.
      const compilationStartedAt=Date.now();
      await run(process.execPath, ['scripts/dev/low-resource-run.js', '--', process.execPath, 'packages/desktop-app/scripts/build-runtime-release.cjs',
        '--baseline-root', settings.baselineRoot, '--signing-key', settings.signingKeyPath,
        '--output', archive, '--work-directory', path.join(c.workspace.outputs, 'runtime')], {
        cwd: c.source, env: { AGLIT_RUNTIME_RELEASE_PUBLIC_KEY: settings.publicKey,
          AGLIT_RUNTIME_RELEASE_FEED_URL: settings.feedUrl || '', AGLIT_DEPLOY_CONFIG_ROOT: config.operatorConfigRoot || config.repo },
      });
      timing('compile-and-sign',compilationStartedAt);
      await authorize();
      provenance=await retainPending({...pending,compiledByJobId:job.id});
    }
    log(JSON.stringify({runtimeCompilation:{source:job.sha,compiledByJobId:provenance.compiledByJobId,archiveSha256:provenance.archiveSha256,reused:provenance.compiledByJobId!==job.id}}));
    await authorize();
    const publicationStartedAt = Date.now();
    const pointer = await stageRuntimeCandidate({ archive, publicKey: settings.publicKey, feedUrl: settings.feedUrl, directory: c.workspace.outputs, publisher, externalOperator, authorize });
    log(JSON.stringify({runtimeCandidateStaged:{source:job.sha,commit:pointer.commit,elapsedMs:Date.now()-publicationStartedAt}}));
    timing('publish-and-verify',publicationStartedAt);
    if (pointer.source !== job.sha) throw Error('Runtime build source mismatch');
    const receipt = { version: 3, sha: job.sha, payloads: { [platform]: { mode: 'runtime', archive: platform + '/release.runtime.gz', pointer } } };
    fs.writeFileSync(c.receipt, JSON.stringify(receipt), { flag: 'wx', mode: 0o444 });
    const name = 'desktop-app';
    const digest = execFileSync('git', ['rev-parse', job.sha + ':packages/' + name], { cwd: config.repo, encoding: 'utf8' }).trim();
    timing('build-total',startedAt,{cacheHit:provenance.compiledByJobId!==job.id});
    return { build: { receiptDigest: sha(fs.readFileSync(c.receipt)), packages: [{ name, sourceDigest: digest }], modes: { [platform]: 'runtime' } }, results: [] };
  }
  const c = await candidate(job), receipt = JSON.parse(fs.readFileSync(c.receipt, 'utf8'));
  if (receipt.version !== 3) return null;
  if (!settings) throw Error('Runtime candidate verification key is not configured');
  const releases = await readRuntimeCandidate(c.payload, job.sha, job.receiptDigest, settings.publicKey);
  const results = [];
  for (const id of job.deviceIds) {
    await authorize();
    const platform = devicePlatforms[id];
    const release = releases[platform];
    if (!release || release.pointer.url !== settings.repository) throw Error('Runtime candidate target or origin mismatch');
    const startedAt = Date.now();
    results.push(await deviceInventory(id, { action: 'runtime-update', runtimeRelease: release.pointer, generationId: 'runtime-' + job.id }));
    log(JSON.stringify({runtimeActivation:{deviceId:id,source:release.pointer.source,commit:release.pointer.commit,elapsedMs:Date.now()-startedAt}}));
  }
  timing('activation-total',startedAt);
  return { results };
}
module.exports = { runtimeConfig, eligibleSource, executeRuntimeJob, publisherOptions };
