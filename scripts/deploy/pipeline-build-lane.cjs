'use strict';
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto'), os = require('node:os');
const { execFileSync } = require('node:child_process');
const { nativePackageManager } = require('./native-package-manager.cjs');
const { buildCacheEnvironment } = require('./pipeline-build-cache.cjs');
const { acquireStore, assertCapacity, assertFreeSpace } = require('./pipeline-package-store.cjs');
const {desktopPath,frozenToolchainPath}=require('./store-controller-toolchain.cjs');
const resources = { 'public-worker': 'public-api', testflight: 'mobile/ios', 'google-play': 'mobile/android', website: 'web/site', 'web-app': 'web/app', 'customer-download-mac':'customer-download/mac', 'customer-download-win':'customer-download/win' };
const downloadHost=job=>['customer-download-mac','customer-download-win'].includes(job.resourceId);
function pipelineRoot(config) {
  const root = config.releasePipelineDirectory || require('./pipeline-storage-paths.cjs').buildRoot();
  const sourceRoot = config.repo || config.operatorConfigRoot;
  if (typeof sourceRoot !== 'string' || !path.isAbsolute(sourceRoot) || !path.isAbsolute(root) || path.resolve(root) === path.parse(root).root || path.resolve(root) === path.resolve(sourceRoot)) throw Error('Invalid Pipeline release root');
  return path.resolve(root);
}
function lanePaths(config, job) {
  const id = job.deploymentTarget === 'host-controller' ? 'host-app' : job.resourceId;
  const target = id ? resources[id] || (/^[a-z][a-z0-9-]{0,63}$/.test(id) ? id : null) : 'desktop';
  if (!target) throw Error('Unknown Pipeline build target');
  if (!/^[a-f0-9]{40}$/.test(job.sha)) throw Error('Invalid Pipeline source revision');
  const root = pipelineRoot(config);
  // Keep pending-install custody away from older runners that do not invalidate
  // the new evidence file before they start writing dependencies.
  const abi = `${process.platform}-${process.arch}-node${process.versions.node.split('.')[0]}`;
  const dependencyProtocol = job.deploymentTarget === 'host-controller'||downloadHost(job) ? '-host-source-v4' : '';
  let preservedHostSource;

  // CreateProcess still rejects long executable paths even with NTFS long
  // paths enabled. Keep the supported Windows host source and its FULL-digest
  // dependency graph short without moving either outside native source custody.
  const shortWindowsHost = (job.deploymentTarget === 'host-controller'||downloadHost(job)) && process.platform === 'win32' && process.arch === 'x64' && process.versions.node.split('.')[0] === '24';
  const lane = shortWindowsHost ? path.join(root, downloadHost(job)?'u':'h') : path.join(root, target, abi + dependencyProtocol);
  // One source and dependency install per locked target/ABI. Old revision
  // directories remain untouched for their original recovery/retention owners.
  // The existing lane lock stays held until native children have settled.
  const revision = shortWindowsHost ? lane : path.join(lane, 'reusable-v1');
  return { root, lane, preservedHostSource, source: path.join(revision, shortWindowsHost ? 's' : 'source'), cache: path.join(revision, shortWindowsHost ? 'c' : 'cache'), store: path.join(root, 'shared', 'package-store') };
}
function resolveLanePaths(config, job) {
  const paths = lanePaths(config, job);
  let policy;
  try { policy = JSON.parse(git(config.repo, ['show', job.sha + ':scripts/deploy/pipeline-source-reuse-policy.json'])); } catch { /* Frozen sources before this protocol keep their original layout. */ }
  if (policy && Object.keys(policy).sort().join(',') === 'layout,version' && policy.version === 1 && policy.layout === 'reusable-v1') return paths;
  const sources = path.join(paths.lane, 'sources'), revision = path.join(sources, job.sha);
  // Older frozen adapters cannot admit the new provenance layout. Reuse their
  // existing source, but never grow an unbounded legacy pool while waiting for
  // a reviewed source revision containing the reusable protocol.
  if (!fs.existsSync(path.join(revision, 'source')) && fs.existsSync(sources) && fs.readdirSync(sources).length >= 2) throw Error('Historical Pipeline source pool is full; use a reviewed revision with the reusable source protocol');
  return { ...paths, source: path.join(revision, 'source'), cache: path.join(revision, 'cache') };
}

async function directory(dir,authorize) {
  if(process.platform==='win32')return require('./pipeline-windows-private.cjs').ensurePrivateDirectory(dir,authorize);
  for (let p = dir; ; p = path.dirname(p)) {
    if (fs.existsSync(p)) { const s = fs.lstatSync(p); if (!s.isDirectory() || s.isSymbolicLink()) throw Error('Pipeline directory must not contain links'); }
    if (p === path.dirname(p)) break;
  }
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
}
function git(repo, args, env = process.env) {
  return execFileSync('git', ['-c', 'core.hooksPath=/dev/null', ...args], { cwd: repo, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 4 * 1024 * 1024 }).trim();
}
function legacySourceIdentity(config, source, sha) {
  const stamp = stat => [stat.dev,stat.ino,stat.uid,stat.mode].join(':');
  const sourceStat=fs.lstatSync(source), gitStat=fs.lstatSync(path.join(source,'.git'));
  if(!sourceStat.isDirectory()||sourceStat.isSymbolicLink()||!gitStat.isDirectory()||gitStat.isSymbolicLink()||fs.realpathSync(source)!==source||process.getuid&&(sourceStat.uid!==process.getuid()||gitStat.uid!==process.getuid()))throw Error('Original legacy host source required');
  const file=path.join(path.dirname(source),'source-owner.json'),st=fs.lstatSync(file);
  if(!st.isFile()||st.isSymbolicLink()||st.nlink!==1||st.size<1||st.size>16384||process.platform!=='win32'&&(st.mode&0o077)||process.getuid&&st.uid!==process.getuid()||fs.realpathSync(file)!==file)throw Error('Protected legacy host owner required');
  if(process.platform==='win32')require('./pipeline-windows-private.cjs').heldPrivateBytes(file,16384);
  const owner=JSON.parse(fs.readFileSync(file));
  if(!require('./pipeline-source-owner.cjs').sourceOwnerMatches(config,source,owner)||git(source,['rev-parse','HEAD'])!==sha)throw Error('Exact legacy host source owner changed');
  return {source:stamp(sourceStat),git:stamp(gitStat),owner:crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex')};
}

// Versioned in the requested Git source. Only original listener tooling opts in;
// build/package target lanes keep their existing source and dependency profiles.
function toolingSourceProfile(config, sha) {
  if (!/^[a-f0-9]{40}$/.test(sha)) throw Error('Exact tooling source revision required');
  const relative = 'scripts/deploy/pipeline-tooling-source-profile.json';
  const rows = git(config.repo, ['ls-tree', '--name-only', sha, '--', relative]);
  if (!rows) return undefined; // Frozen sources before this explicit protocol.
  if (rows !== relative) throw Error('Unknown tooling source profile path');
  const value = JSON.parse(git(config.repo, ['show', sha + ':' + relative]));
  const expected = {"version":1,"kind":"aglit-release-tooling-only-source-v1","packageSources":["/packages/public-api/src/worker/","/packages/public-api/infra/scripts/","/packages/pipeline-app/scripts/","/packages/pipeline-app/src/","/packages/pipeline-app/data/","/packages/types/src/","/packages/types/schema/","/packages/desktop-app/scripts/","/packages/desktop-app/api/src/services/deploy/","/packages/host-app/scripts/","/packages/host-setup-shared/","/packages/chrome-extension/managed-unpacked.cjs"],"generatedInputFiles":[]};
  if (JSON.stringify(value) !== JSON.stringify(expected)) throw Error('Unknown tooling source profile');
  return { ...value, sha, sha256:crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex') };
}
function assertToolingSourceProfile(source, profile) {
  const actual = toolingSourceProfile({ repo:source }, profile.sha);
  if (JSON.stringify(actual) !== JSON.stringify(profile) || git(source,['rev-parse','HEAD']) !== profile.sha) throw Error('Original tooling source profile changed');
  const relative='scripts/deploy/pipeline-tooling-source-profile.json';
  if (!fs.readFileSync(path.join(source,relative)).equals(execFileSync('git',['--no-optional-locks','-C',source,'show',profile.sha+':'+relative]))) throw Error('Materialized tooling profile changed');
  const rootProfile=JSON.parse(git(source,['show',profile.sha+':scripts/dev/task-worktree-profile.json']));
  const patterns=[...rootProfile.rootFiles.map(p=>'/'+p),...rootProfile.workspaceManifests.map(p=>'/'+p),...profile.packageSources,'/scripts/','/patches/','/skills/aglit-computer-cleanup/',...rootProfile.alwaysExcludes.map(p=>'!'+p),...rootProfile.mediaExcludes.map(p=>'!/'+p+'/')].join('\n')+'\n';
  const sparse=path.join(source,'.git/info/sparse-checkout');
  if (fs.readFileSync(sparse,'utf8') !== patterns || git(source,['config','--bool','core.sparseCheckout']) !== 'true' || git(source,['config','--bool','core.sparseCheckoutCone']) !== 'false') throw Error('Materialized tooling sparse profile changed');
  for (const relative of ['packages/root-workspace/src/tools/custom_web_google_sheets/action-schemas.generated.json','packages/root-workspace/src/tools/custom_web_google_docs/action-schemas.generated.json','packages/root-workspace/src/tools/custom_web_google_slides/action-schemas.generated.json','packages/root-workspace/src/tools/custom_web_google_sheets/spec.openapi.json','packages/root-workspace/src/tools/custom_web_google_docs/spec.openapi.json','packages/root-workspace/src/tools/custom_web_google_slides/spec.openapi.json','packages/root-workspace/src/tools/generated/action-tool-types.ts']) {
    try { fs.lstatSync(path.join(source,relative)); throw Error('Tooling-only source unexpectedly materialized generated workspace input'); } catch(error) { if(error.code!=='ENOENT') throw error; }
  }
  return {kind:profile.kind,version:profile.version,sha256:profile.sha256,requiredGeneratedInputs:0};
}
async function checkout(config, source, sha, run, { hostApp = false, modelProxy = false, preservedHostSource, mobilePreparation, publicWorker = false, desktopHistory = false, toolingProfile } = {}) {
  if (!/^[a-f0-9]{40}$/.test(sha)) throw Error('Invalid Pipeline source revision');
  const marker = path.join(path.dirname(source), 'source-owner.json');
  const repository = fs.realpathSync(config.repo);
  const commonDirectory = fs.realpathSync(git(config.repo, ['rev-parse', '--path-format=absolute', '--git-common-dir']));
  await directory(path.dirname(source));
  const fresh = !fs.existsSync(source);
  if(preservedHostSource&&(fresh||JSON.stringify(legacySourceIdentity(config,source,sha))!==JSON.stringify(preservedHostSource)))throw Error('Legacy host source changed before locked admission');
  if (fresh) {
    await directory(source);
    // A regular local clone owns its index/config; no Git worktree registration.
    // Git ignores local/shared clone optimization for a shallow source and
    // transfers its entire available history. Initialize an independent index
    // with an explicit alternate instead; merged history remains owned by the
    // durable integration repository, never by a disposable build checkout.
    if (/[\r\n]/.test(commonDirectory)) throw Error('Invalid shared Git object path');
    await run('git', ['init', '--', source], { capture: true });
    fs.writeFileSync(path.join(source, '.git', 'objects', 'info', 'alternates'), path.join(commonDirectory, 'objects') + '\n', { flag: 'wx', mode: 0o600 });
    const shallow = path.join(commonDirectory, 'shallow');
    if (fs.existsSync(shallow)) fs.copyFileSync(shallow, path.join(source, '.git', 'shallow'), fs.constants.COPYFILE_EXCL);
    // Missing promised blobs must come from GitHub: upload-pack on a local
    // shallow checkout cannot serve an unmaterialized blob by object ID.
    git(source, ['remote', 'add', 'origin', 'https://github.com/Aglit-AI/monorepo.git']);
    git(source, ['config', 'remote.origin.promisor', 'true']);
    git(source, ['config', 'remote.origin.partialclonefilter', 'blob:none']);
    fs.writeFileSync(marker, JSON.stringify({ version: 1, repository, commonDirectory }), { flag: 'wx', mode: 0o600 });
    git(source, ['config', 'core.hooksPath', '/dev/null']);
  } else {
    await directory(source);
    const owner = JSON.parse(fs.readFileSync(marker, 'utf8'));
    if (!require('./pipeline-source-owner.cjs').sourceOwnerMatches(config,source,owner) || !fs.lstatSync(path.join(source, '.git')).isDirectory()) throw Error('Unknown Pipeline source owner');
    // Preserve manually edited tracked files; never reset or stash another owner's work.
    if (git(source, ['status', '--porcelain', '--untracked-files=no'])) {
      if(!mobilePreparation)throw Error('Pipeline build source has authored edits; preserved for inspection');
      await require('./pipeline-generated-route-proof.cjs').restoreGeneratedRoute({root:source,sha,...mobilePreparation});
      if(git(source,['status','--porcelain','--untracked-files=no']))throw Error('Authored source edits preserved after route preparation');
    }
    // A previous frozen Worker built these exact generated paths before the
    // canonical ignore rules existed. Preserve their bytes while admitting the
    // next source; the preceding tracked/staged check still covers ALL paths.
    const untrackedStatus = ['status', '--porcelain', '--untracked-files=normal'];
    if (publicWorker) untrackedStatus.push('--', '.',
      ':(exclude,literal)packages/desktop-app/dist-remote-access',
      ':(exclude,literal)packages/public-api/remote-access-dist/.well-known',
      ':(exclude,literal)packages/public-api/remote-access-dist/_headers');
    if (git(source, untrackedStatus)) throw Error('Pipeline build source has authored edits; preserved for inspection');
  }
  let sourceEnvironment = process.env;
  const fetch = ['fetch','--no-tags','--no-auto-maintenance','--no-recurse-submodules'];
  try { git(source, ['rev-parse','--verify','HEAD']); fetch.push('--negotiation-tip=HEAD'); } catch { /* Fresh or interrupted initialization has no HEAD yet. */ }
  // Shared Chrome extension versions require the complete selected Git graph.
  // Keep sparse/blob filtering; acquire history once in this owned desktop lane,
  // before compiling or packaging, without inventing a revision-count receipt.
  if (desktopHistory && git(source, ['rev-parse','--is-shallow-repository']) === 'true') fetch.push('--unshallow');
  if (config.githubExecutable) {
    if (!path.isAbsolute(config.githubExecutable)) throw Error('Pipeline GitHub CLI must be absolute');
    const quote = value => "'" + value.replace(/'/g, "'\"'\"'") + "'";
    const shellPath = value => process.platform === 'win32' ? value.replace(/\\/g, '/') : value;
    const credentialCode=fs.readFileSync(path.join(__dirname,'pipeline-source-credential.cjs'));
    const credentialPath=path.join(path.dirname(source),'.source-credential-'+crypto.createHash('sha256').update(credentialCode).digest('hex').slice(0,20)+'.cjs');
    try{fs.writeFileSync(credentialPath,credentialCode,{flag:'wx',mode:0o600});}catch(error){
      if(error.code!=='EEXIST')throw error;
      const s=fs.lstatSync(credentialPath);
      if(!s.isFile()||s.isSymbolicLink()||process.platform!=='win32'&&(s.mode&0o077)||!fs.readFileSync(credentialPath).equals(credentialCode))throw Error('Unsafe Pipeline credential helper');
    }
    if(process.platform==='win32'&&!require('./pipeline-windows-private.cjs').heldPrivateBytes(credentialPath,65536).equals(credentialCode))throw Error('Unsafe native Pipeline credential helper');
    const helper = '!AGLIT_PIPELINE_SOURCE_GITHUB_EXECUTABLE='+quote(shellPath(config.githubExecutable))+' '+quote(shellPath(process.execPath))+' '+quote(shellPath(credentialPath));
    // The operator checkout is a partial clone. Preserve promisor semantics in
    // its independent build clone, or thin packs can reference absent blobs.
    // Only helper code/paths are persisted; credentials remain pipe-only.
    git(source,['config','--replace-all','credential.helper','']);
    git(source,['config','--add','credential.helper',helper]);
    // Repair legacy URL-scoped helpers, which can override the generic reset.
    git(source,['config','--replace-all','credential.https://github.com.helper','']);
    git(source,['config','--add','credential.https://github.com.helper',helper]);
    git(source,['config','credential.useHttpPath','true']);
    git(source,['config','remote.origin.url','https://github.com/Aglit-AI/monorepo.git']);
    git(source,['config','remote.origin.promisor','true']);
    git(source,['config','remote.origin.partialclonefilter','blob:none']);
    const env = { ...process.env, GIT_TERMINAL_PROMPT:'0', AGLIT_PIPELINE_SOURCE_GITHUB_EXECUTABLE:config.githubExecutable };
    sourceEnvironment = env;
    for (const key of Object.keys(env)) if (/^GIT_TRACE|^GIT_CURL_VERBOSE$/.test(key)) delete env[key];
    // Avoid local upload-pack compression over the operator's large task history.
    // The server-authorized exact commit is still verified after checkout.
    await run('git', ['-c','credential.helper=','-c','credential.helper='+helper,'-c','credential.useHttpPath=true',...fetch,'--filter=blob:none','--','https://github.com/Aglit-AI/monorepo.git',sha], { cwd:source, capture:true, env });
  } else await run('git', [...fetch, '--', config.repo, sha], { cwd:source, capture:true });
  if (desktopHistory && git(source, ['rev-parse','--is-shallow-repository']) !== 'false') throw Error('Complete desktop extension Git history required before compilation');
  if (git(source, ['rev-parse', '--verify', sha + '^{commit}']) !== sha) throw Error('Pipeline source revision unavailable');
  git(source, ['update-ref', 'refs/pipeline/source', sha]);
  const profile = JSON.parse(git(source, ['show', sha + ':scripts/dev/task-worktree-profile.json'], sourceEnvironment));
  // A new lane owns this narrower source profile. Never rewrite an older
  // revision's sparse index or uncertain package/dependency evidence.
  const pipelineManifests = git(source, ['ls-tree', '--name-only', sha, 'packages/pipeline-app/package.json', 'packages/pipeline/package.json']).split('\n').filter(Boolean);
  if (pipelineManifests.length !== 1) throw Error('One frozen Pipeline package required');
  const pipelineSourcePackage = path.posix.dirname(pipelineManifests[0]);
  if(toolingProfile && (hostApp||modelProxy||publicWorker||desktopHistory||JSON.stringify(toolingSourceProfile({repo:source},sha))!==JSON.stringify(toolingProfile))) throw Error('Original tooling-only checkout contract required');
  const packageSources = toolingProfile ? toolingProfile.packageSources : hostApp ? [
    '/packages/host-app/', '/packages/host-setup-shared/',
    '/packages/types/src/', '/packages/types/schema/',
    '/packages/chrome-extension/',
    '/packages/desktop-app/scripts/utils/build-info-fingerprint.js',
    '/packages/desktop-app/scripts/utils/build-info-fingerprint.d.ts',
    '/packages/desktop-app/scripts/utils/managed-macos-signing-keychain.js',
  ] : modelProxy ? ['/packages/model-proxy-service/'] : ['/packages/'];
  const patterns = [...profile.rootFiles.map(p => '/' + p), ...profile.workspaceManifests.map(p => '/' + p), ...packageSources, '/scripts/', '/patches/', '/skills/aglit-computer-cleanup/', ...(hostApp ? ['/assets/icons/icon.icns','/assets/icons/icon.ico'] : []), ...profile.alwaysExcludes.map(p => '!' + p), ...profile.mediaExcludes.map(p => '!/' + p + '/')];
  if(preservedHostSource){
    // A v2 lane keeps its original full package profile and index. Only a new
    // v3 source may acquire the narrower package closure.
    if(JSON.stringify(legacySourceIdentity(config,source,sha))!==JSON.stringify(preservedHostSource))throw Error('Original legacy host custody changed');
    const legacyPatterns=[...profile.rootFiles.map(p=>'/'+p),...profile.workspaceManifests.map(p=>'/'+p),'/packages/','/scripts/','/patches/','/skills/aglit-computer-cleanup/','/assets/icons/icon.icns','/assets/icons/icon.ico',...profile.alwaysExcludes.map(p=>'!'+p),...profile.mediaExcludes.map(p=>'!/'+p+'/')].join('\n')+'\n';
    const sparse=path.join(source,'.git/info/sparse-checkout'),st=fs.lstatSync(sparse);
    if(!st.isFile()||st.isSymbolicLink()||st.size>65536||fs.realpathSync(sparse)!==sparse||fs.readFileSync(sparse,'utf8')!==legacyPatterns||git(source,['config','--bool','core.sparseCheckout'])!=='true'||git(source,['config','--bool','core.sparseCheckoutCone'])!=='false')throw Error('Original legacy host sparse profile changed');
  }else execFileSync('git', ['-c', 'core.autocrlf=false', '-c', 'core.eol=lf', 'sparse-checkout', 'set', '--no-cone', '--stdin'], { cwd: source, env: sourceEnvironment, input: patterns.join('\n') + '\n', stdio: ['pipe', 'pipe', 'pipe'] });
  await run('git', ['-c', 'core.hooksPath=/dev/null', '-c', 'core.autocrlf=false', '-c', 'core.eol=lf', 'checkout', '--detach', sha], { cwd: source, env: sourceEnvironment, capture: true });
  if (git(source, ['rev-parse', 'HEAD']) !== sha) throw Error('Pipeline checkout revision mismatch');
}
async function acquireLane({ config, job, run, authorize, outputs, wait = true, readProjectionInputs }) {
  const paths = resolveLanePaths(config, job); await directory(paths.root,authorize);
  const rootStat = fs.lstatSync(paths.root);
  if (process.getuid && (rootStat.uid !== process.getuid() || (rootStat.mode & 0o077))) throw Error('Pipeline build root must be owner-private');
  // This task-owned boundary also excludes caches from enclosing home-directory
  // repositories without rewriting their ignore files or Git configuration.
  const ignore = path.join(paths.root, '.gitignore');
  if (!fs.existsSync(ignore)) fs.writeFileSync(ignore, '# Private Pipeline build areas and caches\n*\n', { flag: 'wx', mode: 0o600 });
  else if (!fs.lstatSync(ignore).isFile() || fs.lstatSync(ignore).isSymbolicLink()) throw Error('Unsafe Pipeline ignore boundary');
  require('../../packages/desktop-app/scripts/utils/generated-output-git-guard.cjs').assertGeneratedOutputsExcludedFromGit([paths.lane, paths.store]);
  await directory(paths.lane,authorize); await directory(paths.store,authorize); await directory(outputs,authorize);
  const lock = path.join(paths.lane, '.build-lock');
  const start = Date.now();
  for (;;) {
    await authorize();
    try { if(process.platform==='win32')require('./pipeline-windows-private.cjs').createExclusiveDirectory(lock);else fs.mkdirSync(lock, { mode: 0o700 }); break; }
    catch (e) {
      if (e.code !== 'EEXIST') throw e;
      if (!wait) throw Error('Pipeline build area is occupied; retry after its current job finishes');
      const ownerPath = path.join(lock, 'owner.json');
      if (fs.existsSync(ownerPath)) {
        const previous = JSON.parse(fs.readFileSync(ownerPath, 'utf8'));
        try { process.kill(previous.pid, 0); } catch (failure) { if (failure.code === 'ESRCH') throw Error('Interrupted Pipeline build lock preserved; reconcile its children before retry'); }
      }
      if (Date.now() - start > 7200000) throw Error('Pipeline build area is occupied');
      await new Promise(resolve => setTimeout(resolve, 1000));
    }
  }
  const owner = path.join(lock, 'owner.json');
  fs.writeFileSync(owner, JSON.stringify({ jobId: job.id, source: job.sha, pid: process.pid }), { flag: 'wx', mode: 0o600 });
  let closed = false;
  let projectionReader,projectionOwner;
  const close = () => { if (closed) return; projectionReader?.close(); closed = true; fs.unlinkSync(owner); fs.rmdirSync(lock); };
  try {
    assertFreeSpace(paths.store);
    await require('./pipeline-source-reuse.cjs').assertSourceReusable(config, paths.source, job.id, {job,authorize});
    await checkout(config, paths.source, job.sha, run, { hostApp: job.deploymentTarget === 'host-controller'||downloadHost(job), modelProxy: job.resourceId === 'model-proxy', publicWorker: job.resourceId === 'public-worker', desktopHistory: !job.resourceId && job.deploymentTarget !== 'host-controller' && job.buildMode !== 'managed-runtime', preservedHostSource: paths.preservedHostSource, ...(['testflight','google-play'].includes(job.resourceId)?{mobilePreparation:{lane:paths.lane,jobId:job.id,authorize}}:{}) });
    const env = { ...buildCacheEnvironment(paths.cache, paths.source, outputs),
      AGLIT_PIPELINE_BUILD_LANE: paths.lane, AGLIT_PIPELINE_SOURCE: paths.source,
      // The exclusive lane and shared-store transaction own mutable resources.
      // Never hold either while waiting for the unrelated finite-work queue.
      AGLIT_LOW_RESOURCE_ALLOW_CONCURRENT: '1',
      // Resolve the frozen repository pin without changing Corepack global defaults.
      COREPACK_DEFAULT_TO_LATEST: '0', COREPACK_ENABLE_DOWNLOAD_PROMPT: '0',
      pnpm_config_store_dir: paths.store, npm_config_store_dir: paths.store,
      pnpm_config_cache_dir: path.join(paths.root, 'shared', 'package-metadata'),
      NX_CACHE_DIRECTORY: path.join(paths.cache, 'nx'), NX_WORKSPACE_DATA_DIRECTORY: path.join(paths.cache, 'nx-workspace'),
      NODE_COMPILE_CACHE: path.join(paths.cache, 'node'), NX_SKIP_NX_CACHE: 'false' };
    return { ...paths, env, close, runnerDependencyRoot:config.runnerDependencyRoot||config.repo,
      bindProjection(directory){if(!projectionReader)projectionReader=require('./pipeline-host-projection-lifecycle.cjs').beginReader(paths.source,directory,'lane');},
      observeProjectionChild(child){projectionReader?.observe(child);},
      ownProjection(token){projectionOwner=token;},
      acknowledgeFailedProjection(completed){if(projectionOwner)require('./pipeline-host-projection-lifecycle.cjs').acknowledgeFailed(projectionOwner,completed);},
      async retireFailedProjection(){return projectionOwner&&readProjectionInputs?require('./pipeline-host-projection-lifecycle.cjs').retireOwned(projectionOwner,readProjectionInputs):{disposition:'preserved',reason:'original-projection-owner-unavailable'};} };
  } catch (e) { close(); throw e; }
}
async function installDependencies({ lane, job, run, log = console.log, runtime = false, deployment = false, authorize, stopped }) {
  const started = Date.now();
  // Cache reuse still writes native intermediates later. Never bypass the free
  // space reserve merely because dependency installation can be skipped.
  assertFreeSpace(lane.store);
  const packages = { testflight: 'mobile-app', 'google-play': 'mobile-app', website: 'web-app', 'web-app': 'web-app' };
  const packageName = job.deploymentTarget === 'host-controller'||downloadHost(job) ? 'host-app' : deployment ? 'desktop-app' : packages[job.resourceId] || (job.resourceId === 'public-worker' || !job.resourceId ? 'desktop-app' : job.resourceId);
  if (!/^[a-z][a-z0-9-]{0,63}$/.test(packageName)) throw Error('Invalid Pipeline package identity');
  // Legacy Worker publication still consumes desktop UI; scope that closure separately later.
  const pipelineName = path.basename(require('./pipeline-package-root.cjs').pipelinePackageRoot(lane.source));
  // Desktop publication uses the same pinned npm client as the CLI publisher.
  const desktopFilters = ['@aglit-ai/desktop-app...', '@aglit-ai/cli'];
  const filters = packageName === 'host-app' ? [frozenToolchainPath(lane.source,job.sha)===desktopPath?'@aglit-ai/desktop-store-controller...':'@aglit-ai/host-app...']
    : deployment ? desktopFilters
    : packageName === 'desktop-app'
      ? [...desktopFilters, '@aglit-ai/' + pipelineName + '...', '@aglit-ai/public-api...']
      : ['@aglit-ai/' + packageName + '...'];
  // Hoisted installs materialize unrelated workspace importers even when filtered.
  // The thin host compiler resolves its own pinned packages inside this lane.
  const nodeLinker = packageName === 'host-app' ? 'isolated' : undefined;
  // Sparse Git sources do not bound installed payload. Mac imports must share
  // extents while retaining isolated writable inodes, without copy fallback.
  const importer = require('./pipeline-pnpm-import.cjs');
  const packageImportMethod = importer.packageImportMethod(packageName);
  const nativeSharing = process.platform === 'darwin' && packageImportMethod === 'clone';
  const hostDependencies = packageName === 'host-app'
    ? require('./pipeline-host-dependencies.cjs').planHostDependencies(lane.source,job.sha,lane.runnerDependencyRoot,lane.lane,
      {desktopStore:frozenToolchainPath(lane.source,job.sha)===desktopPath}) : null;
  const pm = nativePackageManager('pnpm');
  const managerVersion = execFileSync(pm.executable, [...pm.args, '--version'], { cwd: lane.source, env: { ...process.env, ...lane.env, CI: 'true' }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 120000, maxBuffer: 4096 }).trim();
  const declaredManager = JSON.parse(fs.readFileSync(path.join(lane.source, 'package.json'), 'utf8')).packageManager;
  if (declaredManager !== undefined) {
    const pin = /^pnpm@([0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.-]+)?)(?:\+sha(?:224|256|384|512)\.[a-f0-9]+)?$/.exec(declaredManager);
    if (!pin || managerVersion !== pin[1]) throw Error('Pipeline package manager differs from the frozen repository pin');
  }
  const hash = crypto.createHash('sha256').update(JSON.stringify({ filters, runtime, ...(nativeSharing ? {nativeImportProtocol:importer.PROTOCOL} : {}), ...(packageImportMethod ? {packageImportMethod} : {}), platform: process.platform, arch: process.arch, node: process.versions.node, pnpm: managerVersion, ...(hostDependencies ? { nodeLinker, hostDependencyProtocol:hostDependencies.protocol, projection:hostDependencies.fingerprint } : {}) }));
  const files = ['package.json', 'pnpm-lock.yaml', 'pnpm-workspace.yaml', '.npmrc'];
  for (const entry of fs.readdirSync(path.join(lane.source, 'packages'), { withFileTypes: true })) if (entry.isDirectory()) files.push('packages/' + entry.name + '/package.json');
  for (const file of files.sort()) if (fs.existsSync(path.join(lane.source, file))) hash.update(file).update(fs.readFileSync(path.join(lane.source, file)));
  const fingerprint = hash.digest('hex'), receipt = path.join(path.dirname(lane.source), 'dependencies.json');
  let previous; try { previous = JSON.parse(fs.readFileSync(receipt, 'utf8')); } catch {}
  const modules = hostDependencies?.modules ?? path.join(lane.source, 'node_modules/.modules.yaml');
  if(hostDependencies&&fs.existsSync(hostDependencies.directory))lane.bindProjection?.(hostDependencies.directory);
  const modulesPresent = fs.existsSync(modules);
  let layoutMatches = !nodeLinker;
  if (nodeLinker && modulesPresent) {
    const stat = fs.lstatSync(modules);
    if (stat.isFile() && !stat.isSymbolicLink() && stat.size <= 4 * 1024 ** 2) {
      const metadata = fs.readFileSync(modules, 'utf8');
      if (metadata.trimStart().startsWith('{')) {
        // Native pnpm writes JSON to this YAML-compatible metadata file.
        try { layoutMatches = JSON.parse(metadata).nodeLinker === nodeLinker; } catch { layoutMatches = false; }
      } else {
        const layout = metadata.split(/\r?\n/).filter(line => line.startsWith('nodeLinker:'));
        layoutMatches = layout.length === 1 && layout[0] === 'nodeLinker: ' + nodeLinker;
      }
    }
  }
  if (previous?.fingerprint === fingerprint && modulesPresent && layoutMatches && !(nativeSharing && importer.nativeSharingPending(path.dirname(modules)))) {
    hostDependencies?.verify();hostDependencies?.verifyLink();
    log(JSON.stringify({ pipelineDependencies: { jobId: job.id, cacheHit: true, elapsedMs: Date.now() - started } })); return;
  }
  // Older runners recognize only dependencies.json and must never mistake a
  // completed-but-unadmitted install for a cache hit during listener handoff.
  const durableInstall = job.deploymentTarget === 'host-controller'||downloadHost(job);
  const pendingLane = durableInstall ? resolveLanePaths({ repo: lane.source, releasePipelineDirectory: lane.root }, job) : null;
  const pendingLaneName = process.platform === 'win32' && process.arch === 'x64' && process.versions.node.split('.')[0] === '24' ? (downloadHost(job)?'u':'h') : `${process.platform}-${process.arch}-node${process.versions.node.split('.')[0]}-host-source-v4`;
  if (durableInstall && (path.basename(lane.lane)!==pendingLaneName || lane.lane !== pendingLane.lane || lane.source !== pendingLane.source)) throw Error('Isolated pending-install protocol lane required');
  const pendingReceipt = path.join(path.dirname(lane.source), 'dependencies-pending-capacity.json');
  let pending, pendingStat;
  if (durableInstall) try { pendingStat = fs.lstatSync(pendingReceipt); } catch (error) { if (error.code !== 'ENOENT') throw error; }
  if (pendingStat) {
    const stat = pendingStat;
    if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || stat.size > 65536 || process.platform!=='win32'&&(stat.mode & 0o077) || process.getuid && stat.uid !== process.getuid()) throw Error('Protected pending dependency evidence required');
    pending = JSON.parse(process.platform==='win32'?require('./pipeline-windows-private.cjs').heldPrivateBytes(pendingReceipt,65536):fs.readFileSync(pendingReceipt, 'utf8'));
    if (!pending || Object.keys(pending).sort().join(',') !== 'completedAt,fingerprint,kind,source,version' || pending.kind !== 'aglit-pipeline-dependencies-pending-capacity-v1' || pending.version !== 1 || !/^[a-f0-9]{64}$/.test(pending.fingerprint) || !/^[a-f0-9]{40}$/.test(pending.source) || !Number.isSafeInteger(pending.completedAt) || pending.completedAt < 1) throw Error('Unknown pending dependency evidence preserved');
  }
  const pendingCapacity = pending?.fingerprint === fingerprint && pending.source === job.sha && modulesPresent && layoutMatches;
  const saveDependencies = (file, value) => {
    const temporary = file + '.' + process.pid + '.tmp';
    fs.writeFileSync(temporary, JSON.stringify(value), { flag: 'wx', mode: 0o600 }); fs.renameSync(temporary, file);
  };
  const admitDependencies = () => {
    saveDependencies(receipt, { version: 1, fingerprint, source: job.sha, completedAt: Date.now() });
    if (durableInstall) fs.rmSync(pendingReceipt, { force: true });
  };
  const close = await acquireStore({ store: lane.store, jobId: job.id, authorize, stopped });
  try {
    await assertCapacity(lane.store);
    if (nativeSharing && importer.nativeSharingPending(path.dirname(modules))) {
      // Resolve custody before pnpm can rewrite metadata or touch a staged file.
      // An unknown/changed stage must remain intact, even on an install retry.
      fs.rmSync(receipt, { force: true });
      hostDependencies?.verify();
      await importer.shareNativeDependencies({source:lane.source,modules:path.dirname(modules),store:lane.store,revision:job.sha,jobId:job.id,run,authorize,stopped});
      hostDependencies?.verify();
      await assertCapacity(lane.store);
    }
    if (pendingCapacity) {
      hostDependencies?.verify();hostDependencies?.verifyLink();
      // Supported idle pruning can restore capacity without rebuilding its store.
      // The full budget has just passed under the normal shared store lock.
      admitDependencies();
      log(JSON.stringify({ pipelineDependencies: { jobId: job.id, cacheHit: true, capacityRevalidated: true, elapsedMs: Date.now() - started } })); return;
    }
    fs.rmSync(receipt, { force: true });
    if (durableInstall) fs.rmSync(pendingReceipt, { force: true });
    hostDependencies?.prepare();
    if(hostDependencies)lane.bindProjection?.(hostDependencies.directory);
    const projectionOwner=hostDependencies?.owner();if(projectionOwner)lane.ownProjection?.(projectionOwner);
    const dependencyRun=process.platform==='win32'&&projectionOwner?(command,args,options)=>require('./pipeline-host-projection-lifecycle.cjs').runOwned(projectionOwner,command,args,{...options,run,log}):run;
    await dependencyRun(process.execPath, [hostDependencies ? path.join(lane.source,'scripts/dev/low-resource-run.js') : 'scripts/dev/low-resource-run.js', '--', pm.executable, ...pm.args, 'install', '--prefer-offline', '--frozen-lockfile', ...(nodeLinker ? ['--node-linker=' + nodeLinker] : []), ...(packageImportMethod ? [(nativeSharing ? '--config.package-import-method=' : '--package-import-method=') + packageImportMethod] : []), ...(runtime ? ['--ignore-scripts'] : []), '--store-dir', lane.store, '--os', process.platform, '--cpu', process.arch, '--network-concurrency', '4', ...(hostDependencies ? [] : filters.flatMap(filter => ['--filter', filter]))], { cwd: hostDependencies?.directory ?? lane.source, env: { ...lane.env, CI: 'true' }, timeout: 600000 });
    hostDependencies?.verify();hostDependencies?.link();
    // pnpm can report up-to-date after the import method changes. Repair old
    // byte-identical CAS copies in place before admitting the new fingerprint;
    // changing a receipt alone must never label a private graph as shared.
    if (nativeSharing) {
      await importer.shareNativeDependencies({source:lane.source,modules:path.dirname(modules),store:lane.store,revision:job.sha,jobId:job.id,run,authorize,stopped});
      hostDependencies?.verify();hostDependencies?.verifyLink();
    }
    // Record only successful native-child completion here. The normal cache
    // receipt is still withheld until the following full capacity gate passes.
    if (durableInstall) saveDependencies(pendingReceipt, { kind: 'aglit-pipeline-dependencies-pending-capacity-v1', version: 1, fingerprint, source: job.sha, completedAt: Date.now() });
    await assertCapacity(lane.store);
    admitDependencies();
  } finally { close(); }
  log(JSON.stringify({ pipelineDependencies: { jobId: job.id, cacheHit: false, elapsedMs: Date.now() - started } }));
}
module.exports = {toolingSourceProfile,assertToolingSourceProfile, pipelineRoot, lanePaths, resolveLanePaths, acquireLane, installDependencies, checkout };
