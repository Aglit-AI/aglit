#!/usr/bin/env node
'use strict';
// Compile with the existing native store tools; deployment only uploads that output.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const { execFileSync, spawnSync, spawn } = require('node:child_process');
const custody = require('./package-receipt-custody.cjs');
const retention = require('./package-native-output.cjs');
const {admittedMobileVersion,mobileVersion}=require('../../../scripts/deploy/mobile-release-version.cjs');
const {allocateMobileVersion}=require('../../../scripts/deploy/mobile-version-allocation.cjs');
const {ensurePackageDependencies}=require('../../../scripts/deploy/package-build-dependencies.cjs');
const {savedPackagePlatform}=require('./package-platform.cjs');
const root = path.resolve(__dirname, '../../..');
const pkg = path.resolve(__dirname, '..');
const git = (...args) => execFileSync('git', ['-c', 'core.fsmonitor=false', '-c', 'diff.autoRefreshIndex=false', ...args], { cwd: root, encoding: 'utf8', env: { ...process.env, GIT_OPTIONAL_LOCKS: '0', GIT_NO_LAZY_FETCH: '1' } }).trim();
async function run(platform, args, operation, source) {
  const script = path.join(__dirname, `deploy-${platform}.js`);
  const command = platform === 'android' && args.includes('--fresh-version-code')
    ? [path.join(root, 'scripts/deploy/with-heavy-deploy-lease.js'), '--label', 'android-package-build', '--', process.execPath, script, ...args]
    : [script, ...args];
  // Isolate the exact compiler/upload child group. Never signal it for retention;
  // a surviving group leaves its successful output protected from retention.
  await new Promise((resolve, reject) => {
    const isolated = process.platform === 'darwin';
    const watchdogPath = path.join(root, 'scripts/dev/process-owner-watchdog.js');
    if (isolated && !fs.existsSync(watchdogPath)) return reject(Error('Native package owner watchdog is unavailable'));
    const environment={...process.env};
    if(source===undefined)delete environment.AGLIT_MOBILE_PACKAGE_SOURCE_COMMIT;
    else environment.AGLIT_MOBILE_PACKAGE_SOURCE_COMMIT=source;
    const child = spawn(process.execPath, command, { cwd: pkg, stdio: 'inherit', env: environment, detached: isolated });
    let recorded = false, recordingError = null, watchdog = null;
    child.once('spawn', () => {
      try {
        operation?.nativeStarted(child.pid, isolated); recorded = true;
        if (isolated) {
          watchdog = spawn(process.execPath, [watchdogPath, String(process.pid), String(child.pid)], { stdio: 'ignore', detached: true });
          watchdog.once('error', error => {
            recordingError = error;
            try { process.kill(-child.pid, 'SIGTERM'); } catch {}
          });
          watchdog.unref();
        }
      }
      catch (error) {
        recordingError = error;
        // Stop only this newly owned child/group when durable custody failed.
        try { if (isolated) process.kill(-child.pid, 'SIGTERM'); else child.kill('SIGTERM'); } catch {}
      }
    });
    child.once('error', reject);
    child.once('close', async (code, signal) => {
      try {
        if (recordingError) throw recordingError;
        if (!recorded) throw Error('Native mobile child custody unavailable; preserve output');
        const groupClosed = operation ? operation.nativeExited(child.pid, Number.isInteger(code) ? code : null) : isolated && retention.groupAbsent(child.pid);
        if (groupClosed && watchdog?.pid && watchdog.exitCode === null && watchdog.signalCode === null) {
          watchdog.ref();
          await new Promise(resolve => { watchdog.once('close', resolve); watchdog.kill('SIGTERM'); });
        }
        // A late group keeps its existing parent-bound watchdog until the group
        // closes or this owner exits; it never becomes eligible for retention.

        if (platform === 'android' && args.includes('--package-production-receipt') && groupClosed && !signal && code === 76)
          throw Object.assign(Error('Google Play is reviewing an earlier release. Waiting to submit Android production.'), {code: 'PLAY_REVIEW_PENDING'});
        if (code !== 0 || signal) throw Error(`Mobile ${platform} command failed (${code ?? signal ?? 'unknown'})`);
        resolve();
      } catch (error) { reject(error); }
    });
  });
}
const digest = custody.digestArtifact;
async function main() {
  const args = process.argv.slice(2).filter(arg => arg !== '--');
  const action = args.shift();
  if (args.includes('--help') || action === '--help') {
    console.log('build [--ios|--android|--all]: local native build using authored marketing/native versions, without store allocation, Git version commits or selecting a release artifact. An admitted Package CD release build reserves a saved store-safe marketing version and fresh native number, then selects its exact artifact for deploy. Build and staging default to iOS on macOS and Android on other hosts. Production requires one exact-source saved release build; ambiguity requires --ios or --android. deploy:testflight and deploy:internal select iOS and Android explicitly. Explicit --all verifies both saved release artifacts before uploading either. Build never uploads; deploy never compiles or deploys public-api.');
    return;
  }
  if (!['build', 'deploy', 'testflight', 'internal', 'production'].includes(action)) throw Error('Unknown mobile package action.');
  const selectors = args.filter(arg => ['--ios', '--android', '--all'].includes(arg));
  if (selectors.length > 1 || args.some(arg => !selectors.includes(arg))) throw Error('Use one optional --ios, --android or --all selector.');
  const targets = selectors[0] === '--all' ? ['ios', 'android'] : [selectors[0]?.slice(2) || (action==='production'?await savedPackagePlatform(root):(process.platform === 'darwin' ? 'ios' : 'android'))];
  if (action === 'testflight' && targets.some(target => target !== 'ios') || action === 'internal' && targets.some(target => target !== 'android')) throw Error('TestFlight requires iOS; internal requires Android.');
  if (targets.includes('ios') && process.platform !== 'darwin') throw Error('iOS requires the native macOS builder.');
  if (action === 'build') execFileSync(process.execPath, [path.join(root, 'scripts/mobile/build-product-welcome.cjs'), '--check'], { cwd: root, stdio: 'inherit' });
  if (action === 'build' && !process.env.AGLIT_HEAVY_DEPLOY_LEASE_OWNER_PID) {
    const result = spawnSync(process.execPath, [path.join(root, 'scripts/deploy/with-heavy-deploy-lease.js'), '--label', 'mobile-package-build', '--', process.execPath, __filename, ...process.argv.slice(2)], { cwd: pkg, stdio: 'inherit', env: process.env });
    if (result.error || result.status !== 0) {
      const error = Error('Mobile package build admission failed (' + (result.status ?? 'start failure') + ')');
      if (!result.error && !result.signal && result.status === 75) error.exitCode = 75;
      throw error;
    }
    return;
  }
  const source = git('rev-parse', 'HEAD');
  if(git('status','--porcelain','--untracked-files=no'))throw Error('A committed source checkout is required.');
  const admitted=process.env.AGLIT_PACKAGE_CD_SOURCE_COMMIT;
  if(admitted!==undefined&&admitted!==source)throw Error('Mobile package release source differs');
  const releaseBuild=action==='build'&&admitted===source;
  const stateDir = path.join(root, '.deploy-state');
  if (releaseBuild && process.env.AGLIT_PIPELINE_RUN_ID && targets.length === 1) {
    const platform = targets[0];
    const previous = custody.read(path.join(stateDir, 'mobile-app-' + platform + '-package.json'));
    if (previous) {
      const built = JSON.parse(previous.bytes);
      custody.validateBuild(built);
      if (built.source === source && built.platform === platform &&
          built.version === admittedMobileVersion(root, source, platform) && fs.existsSync(built.artifact)) {
        if (await digest(built.artifact) !== built.sha256) throw Error('Original production package changed; preserve its receipt and artifact');
        console.log('Reusing verified production ' + platform + ' artifact for ' + source);
        return;
      }
    }
  }
  const versions=new Map();
  for(const platform of targets)versions.set(platform,action==='build'?(releaseBuild?await allocateMobileVersion(root,source,platform):mobileVersion(root,source)):admittedMobileVersion(root,source,platform));
  const unchangedSource = () => {
    if (git('rev-parse', 'HEAD') !== source || git('status', '--porcelain', '--untracked-files=no')) throw Error('Mobile package source changed; preserve original artifacts and receipts.');
  };
  const builds = new Map();
  if (action === 'build') {
    if (git('status', '--porcelain', '--untracked-files=no')) throw Error('A committed source checkout is required.');
    for (const platform of targets) {
      const version=versions.get(platform);
      if(process.env.AGLIT_PACKAGE_CD_SOURCE_COMMIT!==undefined){
        const previous=custody.read(path.join(stateDir,`mobile-app-${platform}-package.json`));
        if(previous){
          const built=JSON.parse(previous.bytes);custody.validateBuild(built);
          const compare=require('../../../scripts/deploy/ios-release-window.cjs').compareVersion;
          if(compare(version,built.version)<0)throw Error('Mobile marketing version is behind the retained package; preserve its original source policy');
        }
      }

    }
    // Metro consumes shared source exports, including generated runtime contracts.
    // Allocation preflight above can fail without preparing any dependencies.
    // Podfile.lock records external sources under the hoisted node_modules tree.
    ensurePackageDependencies(pkg, { nativeIos: targets.includes('ios') });
    require('../../../scripts/mobile/prepare-build-source.cjs').prepareBuildSource(root);
    if(!releaseBuild){
      for(const platform of targets){
        unchangedSource();
        await run(platform,platform==='ios'?['--build-only','--skip-version-bump','--skip-git']:['--android-only','--build-only','--no-bump','--skip-git','--skip-clean']);
        unchangedSource();
        console.log(`Built local mobile-app ${platform} with authored version ${versions.get(platform)}; selected release receipts are unchanged.`);
      }
      return;
    }
  }
  if (action !== 'build') {
    if (git('status', '--porcelain', '--untracked-files=no')) throw Error('A committed source checkout is required.');
    // Validate the entire selected batch before the first irreversible store upload.
    for (const platform of targets) {
      const version=versions.get(platform);
      const state = path.join(stateDir, `mobile-app-${platform}-package.json`);
      if (!fs.existsSync(state)) throw Error(`An admitted Package CD release build is required before deploying ${platform}; ordinary local builds do not select release artifacts.`);
      const built = JSON.parse(fs.readFileSync(state, 'utf8'));
      if (built.source !== source || built.version !== version || built.platform !== platform || !path.isAbsolute(built.artifact) || await digest(built.artifact) !== built.sha256) throw Error('Mobile source/version/artifact changed; preserve the original package and require a new admitted release build.');
      builds.set(platform, built);
    }
  }
  for (const platform of targets) {
    const version=versions.get(platform);
    const state = path.join(stateDir, `mobile-app-${platform}-package.json`);
    if (action === 'build') {
      if (git('status', '--porcelain', '--untracked-files=no')) throw Error('A committed source checkout is required.');
      const directory = path.join(os.homedir(), '.aglit-ai/pipelines/release-artifacts', platform, 'current');
      require('./release-output.cjs').replaceFixedReleaseOutput(directory);
      const artifact = path.join(directory, platform === 'ios' ? 'AglitAI.ipa' : 'app-release.aab');
      const operation = await custody.begin({ action, platform, sourceRoot: root, source, version, outputDirectory: directory, artifact, stateFile: state });
      try {
        if (platform === 'ios') {
          await run('ios', ['--build-only', '--skip-version-bump', '--fresh-build-number', '--skip-git', '--output-dir', directory], operation,source);
        } else {
          await run('android', ['--android-only', '--build-only', '--no-bump', '--fresh-version-code', '--skip-git', '--skip-clean'], operation,source);
          fs.mkdirSync(directory, { recursive: true });
          fs.copyFileSync(path.join(pkg, 'android/app/build/outputs/bundle/release/app-release.aab'), artifact, fs.constants.COPYFILE_EXCL);
          const identity=require('./android-package-identity.cjs').readAndroidIdentity(artifact);
          if(identity.version!==version)throw Error('Built AAB differs from its admitted marketing version');
        }
        const sha256 = await digest(artifact);
        unchangedSource();
        await operation.publish({ source, version, platform, directory, artifact, sha256 });
        unchangedSource();
        operation.finish(true);
      } catch (error) {
        try { operation.finish(false); } catch { console.error(`Preserve mobile package custody: ${operation.evidence}`); }
        throw error;
      }
      // Record copied-output custody only after this original build succeeds.
      // Deferred custody capture never changes the known successful outcome.
      if (platform === 'ios') {
        try { console.log(JSON.stringify(retention.sealCopiedArchive({ operation: operation.evidence }))); }
        catch (error) { console.error(`Copied iOS archive custody deferred; original output preserved: ${error.message}`); }
      } else if(process.platform==='darwin') {
        try { console.log(JSON.stringify(require('./android-copied-bundle-custody.cjs').seal({operation:operation.evidence}))); }
        catch { console.error('Original Android bundle custody deferred; completed output preserved.'); }
      }
      console.log(`Built mobile-app ${platform}: ${artifact}`);
      continue;
    }
    const built = builds.get(platform);
    // Read identity before upload cleanup can retire the original artifact.
    const identity=platform==='ios'?require('./deploy-ios.js').assertExportedIpaApnsEnvironment(built.artifact):require('./android-package-identity.cjs').readAndroidIdentity(built.artifact);
    if(identity.version!==version)throw Error('Native candidate marketing version differs');
    const operation = await custody.begin({ action, platform, sourceRoot: root, source, version, outputDirectory: built.directory, artifact: built.artifact, stateFile: state });
    try {
      if (platform === 'ios') await run('ios', ['--upload-only', '--skip-git', '--output-dir', built.directory, '--package-build-receipt', state, ...(action === 'testflight' ? ['--testflight-internal-only'] : []), ...(action === 'production' ? ['--submit-for-review', '--automatic-publication'] : ['--no-submit-for-review']), '--testflight'], operation,source);
      else await run('android', ['--android-only', '--submit-only', '--no-bump', '--skip-git', '--artifact', built.artifact, '--track', action === 'production' ? 'production' : 'internal', ...(action === 'production' ? ['--package-production-receipt', state, '--send-for-review', '--no-console-automation'] : [])], operation,source);
      unchangedSource();
      operation.finish(true);
    } catch (error) {
      if (error.code === 'PLAY_REVIEW_PENDING' && action === 'production' && targets.length === 1 && platform === 'android') {
        operation.finish(false);
        unchangedSource();
        const env = process.env, file = env.AGLIT_PIPELINE_RESULT_FILE;
        if (env.AGLIT_PIPELINE_PENDING_RESULT_VERSION !== '1' || env.AGLIT_PIPELINE_SOURCE_COMMIT !== source ||
            !/^[a-f0-9-]{36}$/.test(env.AGLIT_PIPELINE_RUN_ID || '') || !file || !path.isAbsolute(file)) throw error;
        const files = require('../../../scripts/deploy/package-receipt-files.cjs');
        files.directory(path.dirname(file), true);
        const bytes = JSON.stringify({version: 1, pending: true, message: error.message}) + '\n';
        const previous = files.read(file);
        if (previous) files.replace(file, bytes, previous);
        else files.exclusive(file, bytes);
        return;
      }
      try { operation.finish(false); } catch { console.error(`Preserve mobile package custody: ${operation.evidence}`); }
      throw error;
    }
    if(action==='testflight'||action==='internal')require('../../pipeline-app/src/pipeline-agent-candidate.cjs').writeCandidate({kind:'aglit-release-candidate-v1',sourceCommit:source,packagePath:'packages/mobile-app',platform,version:identity.version,build:String(identity.build),artifactSha256:built.sha256,channel:action});
  }
}
if (require.main === module) main().catch(error => {
  if (error.exitCode !== 75) console.error(error.message);
  process.exitCode = error.exitCode === 75 ? 75 : 1;
});
module.exports = { main };
