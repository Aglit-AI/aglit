#!/usr/bin/env node
'use strict';
// Compile/package once, then publish those exact bytes through independent inspection.
const fs = require('node:fs');
const path = require('node:path');
// Scoped staging uses the same native build operation, source and custody.
const scopedStagingBuild = process.argv[2] === 'build-staging';
if(['build-staging','prepare-build-staging'].includes(process.argv[2])){
  if(process.env.AGLIT_DESKTOP_ENVIRONMENT&&process.env.AGLIT_DESKTOP_ENVIRONMENT!=='staging')throw Error('Scoped native build environment conflicts');
  process.env.AGLIT_DESKTOP_ENVIRONMENT='staging';
  process.argv[2]=process.argv[2].slice(0,-'-staging'.length);
}
const receiptCustody = require('../../../scripts/deploy/package-build-receipt.cjs');
const receiptFiles = require('../../../scripts/deploy/package-receipt-files.cjs');
const { execFileSync } = require('node:child_process');
const { packageVersion, continuousSource } = require('../../../scripts/deploy/package-release-version.cjs');
const root = path.resolve(__dirname, '../../..');
const state = receiptCustody.stateFile(root,'desktop-app');
const environment = receiptCustody.selectedEnvironment('desktop-app');
const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
const platform = process.platform === 'darwin' ? 'mac' : process.platform === 'win32' ? 'win' : null;
function isolatedStagingPublication() {
  return require('../../../scripts/deploy/pipeline-release-snapshot.cjs').publicationBindingFromEnvironment(process.env, root, platform);
}
const stagingIntent = environment?.environment === 'staging' || process.env.AGLIT_STAGING_QUALIFICATION_COMMIT !== undefined;
function verifyWindowsStagingRevision(staging) {
  if (platform === 'win' && staging) require('../../../scripts/deploy/managed-chrome-extension-version.cjs').verifyPackagingRevision(root);
}
function policy(value = platform === 'win' ? 'unsigned-user-accepted' : 'signed') {
  if (!['signed', 'unsigned-user-accepted', 'unsigned-build-only'].includes(value) || value !== 'signed' && platform !== 'win') throw Error('Unsigned policy is supported only for native Windows builds.');
  return value;
}
const assets = (directory, version) => receiptCustody.assets(directory, version, 'desktop-app', platform);
const PENDING_EXIT = 76;
const PENDING_MESSAGE = 'Desktop runtime uploads were accepted by npm. Waiting for public archive verification.';
// Allen, 2026-11-22: "After upload, they should be deleted." Once npm confirms a
// receipt's runtime for the channel that consumes it (Staging: the staging
// identity; Production: stable), delete that receipt's local package payload.
// npm keeps every published runtime, so rollback never needs local bytes. The
// emptied slot is removed later by package-output-allocation retireSuperseded.
const uploadedArtifacts = require('../../../scripts/deploy/delete-uploaded-artifacts.cjs');
const archiveSha256 = built => built.assets.find(asset => asset.name.endsWith('.zip'))?.sha256;
function deletePublishedPayload(built, upload) {
  try {
    const file=receiptCustody.stateFileFor(root,'desktop-app',built.source,built.aglitDesktopEnvironment),original=receiptFiles.read(file);
    if(!original||JSON.stringify(JSON.parse(original.bytes))!==JSON.stringify(built))throw Error('Original Desktop upload receipt changed');
    const payloads = fs.readdirSync(built.directory).filter(name => name !== uploadedArtifacts.RECEIPT);
    uploadedArtifacts.deleteUploadedArtifacts({directory: built.directory, payloads,
      upload: {...upload, registry: 'npm', package: 'desktop-app', platform: built.platform, version: built.version,
        sourceCommit: built.source, archiveSha256: archiveSha256(built), buildReceiptSha256: original.sha256,
        assets: built.assets, aglitDesktopEnvironment: built.aglitDesktopEnvironment}});
    receiptFiles.unchanged(file,original);
  } catch (error) { console.warn('Uploaded Desktop payload deletion deferred: ' + error.message); }
}
// A re-run after deletion is complete for the same receipt, source and channel.
function deletedAfterPublish(built, channel) {
  if (!uploadedArtifacts.deletedAfterUpload(built.directory)) return false;
  try {
    const {upload} = JSON.parse(fs.readFileSync(path.join(built.directory, uploadedArtifacts.RECEIPT), 'utf8'));
    return upload?.channel === channel && upload.sourceCommit === built.source && upload.archiveSha256 === archiveSha256(built);
  } catch { return false; }
}
// G5 groundwork (Allen approved incremental Production builds, 2026-12-17):
// one hash over every release input that can change native bytes, by the same
// conservative rule as the Mac application lane. Two builds with the same hash
// could reuse the last Production build's native parts and repack only
// app.asar. Logged only for now; every build is still a full build.
function nativeInputDigest(source) {
  const compatibility = require('./utils/runtime-source-compatibility.cjs');
  const releaseInput = compatibility.desktopReleaseInputs(root, source, platform);
  const listing = execFileSync('git', ['ls-tree', '-r', '-z', '--full-tree', source],
    {cwd: root, encoding: 'utf8', maxBuffer: 256 << 20, timeout: 60000, windowsHide: true});
  const hash = require('node:crypto').createHash('sha256');
  let files = 0;
  for (const entry of listing.split('\0')) {
    const tab = entry.indexOf('\t');
    if (tab < 0) continue;
    const name = entry.slice(tab + 1), blob = entry.slice(0, tab).split(' ')[2];
    if (!releaseInput(name) || !compatibility.changedSourceNeedsNativeRelease(name)) continue;
    hash.update(name + '\0' + blob + '\n');
    files++;
  }
  return {nativeInputsSha256: hash.digest('hex'), files};
}
function writePipelineResult(value, pending = false) {
  const file = process.env.AGLIT_PIPELINE_RESULT_FILE;
  if (file === undefined) return false;
  if (!path.isAbsolute(file) || process.env.AGLIT_PIPELINE_SOURCE_COMMIT !== value.sourceCommit ||
      process.env.AGLIT_PIPELINE_PENDING_RESULT_VERSION !== '1' || !/^[a-f0-9-]{36}$/.test(process.env.AGLIT_PIPELINE_RUN_ID || ''))
    throw Error('Bound native Desktop result context required');
  receiptFiles.directory(path.dirname(file), true);
  const previous = receiptFiles.read(file);
  const message = pending ? value.message : JSON.stringify(value);
  const bytes = JSON.stringify({version: 1, ...(pending ? {pending: true} : {}), message}) + '\n';
  if (previous) receiptFiles.replace(file, bytes, previous); else receiptFiles.exclusive(file, bytes);
  return true;
}
async function runStaging(verifyOnly) {
  if (!platform) throw Error('Native Windows or Mac staging runner required');
  const source = git('rev-parse', 'HEAD');
  const isolated = isolatedStagingPublication();
  if (isolated && (platform !== 'mac' || isolated.context.sourceCommit !== source))
    throw Error('Original isolated Mac Staging source required');
  if (!verifyOnly) verifyWindowsStagingRevision(true);
  // The native input decision is separate from Pipeline source authority. Never
  // fall back to the unsigned-user-accepted default when its selector is absent.
  if (platform === 'win') {
    const native = require('../../../scripts/deploy/package-cd-windows-native-input.cjs');
    const admission = await native.admit({sourceRoot: root, source, packageName: 'desktop-app'});
    if (!['unsigned-build-only', 'signed'].includes(admission.policy)) throw Error('Windows Staging build needs the Desktop native input of this runner at ~/.aglit-ai/pipelines/native-inputs/desktop-app/windows.json; the Staging runner writes it with its execution configuration');
    await admission.verify();
  }
  const defaultEnvironment = {...process.env};
  delete defaultEnvironment.AGLIT_DESKTOP_ENVIRONMENT;
  delete defaultEnvironment.AGLIT_CLI_ENVIRONMENT;
  const stagingEnvironment = {...defaultEnvironment, AGLIT_DESKTOP_ENVIRONMENT: 'staging'};
  // Mac: Staging uploads and closes on npm's acknowledgement; its Verify
  // workflow (staging-verify) publishes again, which reads every upload back,
  // recovers a lost one, checks the qualification and then deletes the payload.
  const acknowledgeOnly = platform === 'mac' && !verifyOnly;
  const command = verifyOnly && platform !== 'mac' ? ['verify-staging'] : ['deploy', '--channel', 'staging'];
  const file = receiptCustody.stateFileFor(root, 'desktop-app', source, require('../shared/desktop-environment.cjs').descriptor('staging'));
  async function confirm() {
    const held = receiptFiles.read(file);
    if (!held) throw Error('Original native staging receipt required');
    const built = JSON.parse(held.bytes);
    receiptCustody.validateBuild(built, 'desktop-app', platform);
    if (built.source !== source || built.aglitDesktopEnvironment?.environment !== 'staging') throw Error('Native staging receipt identity changed');
    const runtimeVersion = require('../../../scripts/deploy/npm-runtime-contract.cjs').stagingRuntimeVersion(built.version, platform, source, built.aglitDesktopEnvironment);
    const verified = await require('../../../scripts/deploy/npm-runtime-readiness.cjs').qualifiedVersion(platform, runtimeVersion);
    if (verified.sourceCommit !== source || verified.runtimeVersion !== runtimeVersion ||
        verified.aglitDesktopEnvironment?.environment !== 'staging' || verified.archiveSha256 !== archiveSha256(built))
      throw Error('Native staging qualification changed');
    receiptFiles.unchanged(file, held);
    const result = {kind: 'aglit-npm-staging-runtime-v1', sourceCommit: source, platform, runtimeVersion, archiveSha256: verified.archiveSha256};
    writePipelineResult(result); console.log(JSON.stringify(result));
    return {built, runtimeVersion};
  }
  if (!verifyOnly && !isolated) {
    const held = receiptFiles.read(file), prior = held && JSON.parse(held.bytes);
    if (prior && prior.source === source && deletedAfterPublish(prior, 'staging')) {
      console.log('Desktop staging runtime already published to npm; its local payload was deleted after upload.');
      await confirm();
      return;
    }
  }
  const authority = require('../../../scripts/deploy/pipeline-publication-source-admission.cjs');
  const admission = authority.hasPipelineContext()
    ? authority.supervisedStaging({root,packageName:'desktop-app',platform,source})
    : undefined;
  // The registered platform CLI pins the Staging identity for its own platform.
  // The Production step inspects and publishes its retained payload separately.
  // Older unscoped paired Windows runs still consume both identities.
  const pairedUnscopedWindows = platform === 'win' && admission?.pairedDesktop === true && !admission.branch;
  const environments = pairedUnscopedWindows ? [defaultEnvironment, stagingEnvironment] : [stagingEnvironment];
  if (environments.length > 1 && !verifyOnly) {
    // Stage both identities for the paired CLI concurrently. Registry writes stay
    // serial through the publisher's host lock; one identity's public readback
    // (7-10 min of npm propagation) overlaps the other identity's uploads.
    // Children report availability-pending by exit code so only this process
    // writes the bound Pipeline result. The staging channel never moves a production tag.
    if (git('rev-parse', 'HEAD') !== source) throw Error('Native staging source changed');
    const {spawn} = require('node:child_process');
    const exits = await Promise.all(environments.map(env => new Promise(resolve => {
      const child = spawn(process.execPath, [__filename, ...command], {cwd: path.join(root, 'packages/desktop-app'),
        env: {...env, AGLIT_NPM_RUNTIME_SERIAL_WRITES: '1', AGLIT_DESKTOP_STAGING_PENDING_EXIT: '1'}, stdio: 'inherit', windowsHide: true});
      child.on('error', error => resolve({error}));
      child.on('close', (code, signal) => resolve({code, signal}));
    })));
    if (git('rev-parse', 'HEAD') !== source) throw Error('Native staging source changed');
    const failed = exits.find(exit => exit.error || exit.signal || ![0, PENDING_EXIT].includes(exit.code));
    if (failed) throw failed.error || Error('Native staging publication failed (' + (failed.signal || 'exit ' + failed.code) + ')');
    if (exits.some(exit => exit.code === PENDING_EXIT)) {
      if (writePipelineResult({sourceCommit: source, message: PENDING_MESSAGE}, true)) return;
      throw Error('NPM_RUNTIME_ACCEPTED_AVAILABILITY_PENDING');
    }
  } else for (const env of environments) {
    if (git('rev-parse', 'HEAD') !== source) throw Error('Native staging source changed');
    // Stage each selected identity. The staging channel never moves a production tag.
    execFileSync(process.execPath, [__filename, ...command], {cwd: path.join(root, 'packages/desktop-app'),
      env: acknowledgeOnly ? {...env, AGLIT_NPM_RUNTIME_STAGING_ACKNOWLEDGED_ONLY: '1'}
        : verifyOnly && platform === 'mac' ? {...env, AGLIT_NPM_RUNTIME_STAGING_VERIFY: '1'} : env, stdio: 'inherit', windowsHide: true});
    const resultFile = process.env.AGLIT_PIPELINE_RESULT_FILE;
    if (resultFile && require('../../pipeline-app/src/device-pipeline-result.cjs').readCommandState(resultFile)?.pending) return;
  }
  if (acknowledgeOnly) {
    const held = receiptFiles.read(file);
    if (!held) throw Error('Original native staging receipt required');
    const built = JSON.parse(held.bytes);
    receiptCustody.validateBuild(built, 'desktop-app', platform);
    if (built.source !== source || built.aglitDesktopEnvironment?.environment !== 'staging') throw Error('Native staging receipt identity changed');
    const runtimeVersion = require('../../../scripts/deploy/npm-runtime-contract.cjs').stagingRuntimeVersion(built.version, platform, source, built.aglitDesktopEnvironment);
    const result = {kind: 'aglit-npm-staging-runtime-acknowledged-v1', sourceCommit: source, platform, runtimeVersion, archiveSha256: archiveSha256(built)};
    receiptFiles.unchanged(file, held);
    writePipelineResult(result); console.log(JSON.stringify(result));
    return;
  }
  const {built, runtimeVersion} = await confirm();
  // Staging is the only consumer of the staging identity's payload. The paired
  // production identity keeps its payload for the Production step. On the Mac
  // the Verify workflow deletes it, after its readback.
  if (!isolated && (!verifyOnly || platform === 'mac')) deletePublishedPayload(built, {channel: 'staging', runtimeVersion});
}
async function sealWindowsBuild(source, scope) {
  if (!process.env.AGLIT_PIPELINE_RESULT_FILE || process.env.AGLIT_PIPELINE_SOURCE_COMMIT !== source ||
      receiptCustody.sourceHead(root) !== source)
    throw Error('Original Desktop Pipeline build result context required for snapshot');
  const evidence = await require('../../../scripts/deploy/pipeline-release-snapshot.cjs').sealWindowsBuildEvidence({
    cacheDirectory: process.env.AGLIT_PIPELINE_CACHE_DIRECTORY, runId: process.env.AGLIT_PIPELINE_RUN_ID,
    sourceRoot: root, sourceCommit: source, platform, scope,
  });
  if (receiptCustody.sourceHead(root) !== source) throw Error('Desktop Pipeline build source changed while sealing');
  // Both identities retain their sealed evidence. Only the final seal reports
  // the paired result, so Windows never has to replace the stable child's file.
  if (scope === 'default' && process.env.AGLIT_DESKTOP_PAIRED_RESULT === 'staging') return;
  writePipelineResult(evidence);
}
// The shared build wrappers cap every compiler and file-work pool at one thread
// unless told otherwise. On a 20-thread Windows runner that left most of the
// computer idle for the whole build. Use half of the CPU that is idle now; the
// rest stays with the demo VM and the people using the computer.
async function useIdleCpu() {
  if (platform !== 'win' || process.env.AGLIT_PIPELINE_SOURCE_COMMIT === undefined || process.env.AGLIT_BUILD_MAX_PROCS) return;
  const os = require('node:os');
  const total = () => os.cpus().reduce((sum, {times}) => ({idle: sum.idle + times.idle,
    all: sum.all + times.user + times.nice + times.sys + times.irq + times.idle}), {idle: 0, all: 0});
  const before = total();
  await new Promise(resolve => setTimeout(resolve, 2000));
  const after = total(), threads = os.cpus().length;
  const idle = after.all > before.all ? (after.idle - before.idle) / (after.all - before.all) : 0;
  const workers = String(Math.max(1, Math.floor(threads * idle / 2)));
  Object.assign(process.env, {AGLIT_BUILD_MAX_PROCS: workers, GOMAXPROCS: workers, RAYON_NUM_THREADS: workers, UV_THREADPOOL_SIZE: workers});
  console.log(JSON.stringify({phase: 'desktop-build-workers', platform, threads, idlePercent: Math.round(idle * 100), workers: Number(workers)}));
}
async function main() {
  const [action, ...args] = process.argv.slice(2).filter(arg => arg !== '--');
  if (['prepare-build', 'build'].includes(action) && !args.includes('--help')) await useIdleCpu();
  if (action === 'prepare-build') {
    if (args.length) throw Error('Native build dependency preparation takes no arguments');
    verifyWindowsStagingRevision(stagingIntent);
    let selection;
    if (platform) {
      const source=receiptCustody.sourceHead(root),scopes=[environment];
      if (!environment && process.env.AGLIT_PIPELINE_SOURCE_COMMIT !== undefined) {
        if(process.env.AGLIT_PIPELINE_SOURCE_COMMIT!==source)throw Error('Desktop Pipeline build source changed');
        scopes.push(require('../shared/desktop-environment.cjs').descriptor('staging'));
      }
      const missing=[];
      for(const scope of scopes){
        const file=receiptCustody.stateFileFor(root,'desktop-app',source,scope),held=receiptFiles.read(file);
        if(!held){missing.push(scope);continue;}
        const built=JSON.parse(held.bytes);receiptCustody.validateBuild(built,'desktop-app',platform);
        if(built.source!==source||JSON.stringify(built.aglitDesktopEnvironment)!==JSON.stringify(scope)||
          built.version!==packageVersion(root,'desktop-app',source,built.continuous))
          throw Error('Original Desktop source candidate changed; preserve its accepted bytes');
        // Mac Verify deletes the staging payload after its npm readback; the
        // retained receipt then proves the published bytes, so a Build retry
        // needs only that receipt.
        const published=scope?.environment==='staging'&&deletedAfterPublish(built,'staging');
        if(!published&&JSON.stringify(built.assets)!==JSON.stringify(await receiptCustody.assets(built.directory,built.version,'desktop-app',platform,scope)))
          throw Error('Original Desktop source candidate changed; preserve its accepted bytes');
        receiptFiles.unchanged(file,held);
      }
      if(!missing.length)return; // Later build still verifies current Native input and its seal.
      selection=await receiptCustody.reserveSelectorBudget(root,'desktop-app',platform,missing[0],true,missing.slice(1));
    }
    let preparationFailure;
    try{return await require('../../../scripts/deploy/package-build-dependencies.cjs').ensurePackageDependencies(path.join(root, 'packages/desktop-app'));}
    catch(error){preparationFailure=error;throw error;}
    finally{try{selection?.close();}catch(error){if(!preparationFailure)throw error;}}
  }
  if (['staging', 'staging-verify'].includes(action)) {
    if (args.length) throw Error('Native staging takes no arguments');
    return runStaging(action === 'staging-verify');
  }
  if (action === 'build' && args[0] === '--application') {
    if (platform !== 'mac' || process.env.AGLIT_PIPELINE_SOURCE_COMMIT !== undefined)
      throw Error('Use the Mac publisher’s explicit application build command with an enrolled baseline');
    execFileSync(process.execPath, [path.join(__dirname, 'build-runtime-release.cjs'), ...args.slice(1)], {
      cwd: path.dirname(__dirname), stdio: 'inherit',
    });
    return;
  }
  if (args.includes('--help') || action === '--help') {
    console.log('build: automatically build a signed application archive on compatible enrolled Macs, or create native packages for installer and npm release builds; deploy: publish the inspected runtime to npm; verify-canary and verify-production: verify npm publication and actual cohort tools. build --application: compile a signed Mac application update against an enrolled native baseline. No GitHub release uploads. Builds and publication reuse the original native source, signing and custody guards.');
    return;
  }
  if (!platform || !['build', 'deploy', 'verify-canary', 'verify-production', 'verify-staging'].includes(action) || !(args.length===0 || args.length===2 && args[0]==='--channel')) throw Error('Use build, deploy, verify-canary or verify-production with optional --channel canary|stable|staging.');
  const verificationChannel=action==='verify-canary'?'canary':action==='verify-production'?'stable':action==='verify-staging'?'staging':null;
  const channel=args[1]??verificationChannel??'stable';
  if (!['canary','stable','staging'].includes(channel) || verificationChannel && channel!==verificationChannel) throw Error('Use the required verification channel.');
  const source = git('rev-parse', 'HEAD');
  const isolated = isolatedStagingPublication();
  if (isolated && (platform !== 'mac' || action !== 'deploy' || channel !== 'staging' || isolated.context.sourceCommit !== source))
    throw Error('Original isolated Mac Staging publication required');
  if (action === 'build' && !args.length && !environment && process.env.AGLIT_PIPELINE_SOURCE_COMMIT !== undefined) {
    if (process.env.AGLIT_PIPELINE_SOURCE_COMMIT !== source)
      throw Error('Desktop Pipeline build source changed');
    if (process.env.AGLIT_PIPELINE_RESOURCE_JOB_ID !== undefined)
      throw Error('Paired Desktop packaging requires the device Pipeline build lane');
    // The Build step makes every identity the lane releases (Allen, 2026-12-17:
    // "the build step should build things needed for staging and prod"): the
    // staging identity that Staging uploads, then the production identity that
    // Production promotes after approval. Each is its own child with its own
    // receipt (.deploy-state/desktop-app-<source>[-staging]-package.json) and
    // output folder, so Staging never reads production bytes. Both finish before
    // the Windows staging seal, so nothing writes after it.
    if (receiptCustody.sourceHead(root) !== source) throw Error('Desktop Pipeline build source changed');
    // A hotfix run (G1, Allen 2026-12-17) ships one Dev-verified commit straight
    // to Production: it builds only the production identity. The same commit's
    // normal run still builds and deploys Staging.
    const hotfix = process.env.AGLIT_PIPELINE_HOTFIX === '1';
    try {
      console.log(JSON.stringify({phase: 'desktop-native-inputs', platform, sourceCommit: source, hotfix, ...nativeInputDigest(source)}));
    } catch (error) { console.warn('Desktop native input hash unavailable: ' + String(error?.message || error).slice(0, 200)); }
    const children = hotfix ? [['build', '--channel', 'stable']] : [['build-staging'], ['build', '--channel', 'stable']];
    // A hotfix that ran first already shipped this commit's production identity
    // and deleted its payload after the npm upload; this run's Production finds
    // it published. Building it again would hold the runner for nothing.
    const productionShipped = () => {
      try {
        const held = receiptFiles.read(state);
        if (!held) return false;
        const built = JSON.parse(held.bytes);
        receiptCustody.validateBuild(built, 'desktop-app', platform);
        return built.source === source && deletedAfterPublish(built, 'stable');
      } catch { return false; }
    };
    // The production identity reuses what the staging identity of this same
    // commit just prepared on Windows: the installed dependencies, the compiled
    // shared packages and native helpers, and the VM inputs. Only a staging
    // build made by this command counts; a retained one may be from an earlier
    // checkout state.
    const stagingState = receiptCustody.stateFileFor(root, 'desktop-app', source, require('../shared/desktop-environment.cjs').descriptor('staging'));
    const stagingReceipt = () => { try { return receiptFiles.read(stagingState); } catch { return null; } };
    const retainedStaging = stagingReceipt()?.sha256;
    const preparedByStaging = child => {
      if (platform !== 'win' || hotfix || child[0] !== 'build') return {};
      const held = stagingReceipt();
      if (!held || held.sha256 === retainedStaging) return {};
      return { AGLIT_WINDOWS_DESKTOP_DEPENDENCIES_ROOT: root, AGLIT_WINDOWS_DESKTOP_PREBUILD_REUSE: source,
        AGLIT_DESKTOP_WINDOWS_VM_REUSE: path.join(path.dirname(JSON.parse(held.bytes).directory), 'desktop-openvmm') };
    };
    const reportStaging = !hotfix && platform === 'win' && process.env.AGLIT_PIPELINE_DESKTOP_RELEASE_SNAPSHOT === '1';
    for (const child of children) {
      if (!hotfix && child[0] === 'build' && productionShipped()) {
        console.log('Desktop production identity of ' + source.slice(0, 12) + ' already shipped to Production; not rebuilt.');
        continue;
      }
      const startedAtMs = Date.now();
      execFileSync(process.execPath, [__filename, ...child], {
        cwd: path.dirname(__dirname), stdio: 'inherit', windowsHide: true,
        env: { ...process.env, ...preparedByStaging(child), AGLIT_DESKTOP_PAIRED_RESULT: reportStaging ? 'staging' : undefined },
      });
      console.log(JSON.stringify({phase: 'desktop-build-child', platform, identity: child[0] === 'build-staging' ? 'staging' : 'production',
        startedAtMs, elapsedMs: Date.now() - startedAtMs}));
      if (receiptCustody.sourceHead(root) !== source) throw Error('Desktop Pipeline build source changed');
    }
    if (reportStaging) await sealWindowsBuild(source, 'staging');
    return;
  }
  if (action === 'build') {
    // Keep both Pipeline builds as named scripts. Inline assignments turn the
    // build into a generic shell command that cannot qualify for publication.
    if (platform === 'mac' && process.env.AGLIT_PIPELINE_SOURCE_COMMIT === source) {
      process.env.AGLIT_DESKTOP_MAC_VM_GUEST_MANIFEST = path.join(
        require('node:os').homedir(), '.aglit-ai', 'pipelines', 'operator-builds', 'desktop-mac-vm',
        'AglitVendorBootstrap.bundle', 'Contents', 'Resources', 'customer-vendor-bootstrap.json'
      );
    }
    const windowsProduction = platform === 'win' && !environment && args[1] === 'stable' &&
      process.env.AGLIT_PIPELINE_SOURCE_COMMIT !== undefined;
    if (windowsProduction && process.env.AGLIT_PIPELINE_SOURCE_COMMIT !== source)
      throw Error('Desktop Pipeline build source changed');
    const pairedRelease = require('../../../scripts/deploy/pipeline-publication-source-admission.cjs').hasPipelineContext() ||
      process.env.AGLIT_PACKAGE_CD_SOURCE_COMMIT !== undefined ||
      process.env.AGLIT_STAGING_QUALIFICATION_COMMIT !== undefined ||
      process.env.AGLIT_GITHUB_RELEASE === '1';
    if (platform === 'mac' && (!args.length || process.env.AGLIT_PIPELINE_SOURCE_COMMIT === source)) {
      const variant = environment?.environment ?? 'production';
      const {installedMacEligibility} = require('./utils/mac-application-eligibility.cjs');
      const eligibility = installedMacEligibility(root, source, variant);
      if (!pairedRelease && eligibility.decision === 'application-candidate') {
        receiptCustody.sourceHead(root);
        const {buildMacApplication} = require('./utils/build-mac-application.cjs');
        const result = await buildMacApplication({source, environment: variant, eligibility});
        if (result) {
          console.log(JSON.stringify({kind: 'mac-desktop-build-v1', mode: 'application', environment: variant, source, ...result}));
          return;
        }
        console.log('Compiled native compatibility changed. Building the full notarized Mac package.');
      } else {
        const {baselineRoot, baselineFingerprint, ...decision} = eligibility;
        console.log(JSON.stringify({kind: 'mac-application-update-eligibility-v1', environment: variant, source,
          ...decision, ...(pairedRelease ? {delivery: 'paired-npm-native-zip'} : {})}));
      }
    }
    verifyWindowsStagingRevision(stagingIntent || channel === 'staging');
    let nativeAdmission;
    if (platform === 'win' && (process.env.AGLIT_PACKAGE_CD_SOURCE_COMMIT !== undefined || process.env.AGLIT_PACKAGE_CD_NATIVE_BUILD_INPUT !== undefined)) {
      const native = require('../../../scripts/deploy/package-cd-windows-native-input.cjs');
      nativeAdmission = await native.admit({sourceRoot:root,source,packageName:'desktop-app'});
      const environment=native.environment(process.env,nativeAdmission);
      for(const key of Object.keys(process.env))if(!Object.hasOwn(environment,key))delete process.env[key];
      Object.assign(process.env,environment);
    }
    // Staging builds use only the runner's native input: unsigned-build-only by
    // default, or signed once that input selects Artifact Signing.
    if (platform === 'win' && scopedStagingBuild && !['unsigned-build-only', 'signed'].includes(nativeAdmission?.policy))
      throw Error('Windows Staging build needs the Desktop native input of this runner at ~/.aglit-ai/pipelines/native-inputs/desktop-app/windows.json; the Staging runner writes it with its execution configuration');
    const continuous = continuousSource(source);
    if (process.env.AGLIT_STAGING_QUALIFICATION_COMMIT === source && ['refs/heads/dev-swarm', 'refs/heads/master'].includes(process.env.AGLIT_STAGING_QUALIFICATION_REF)) {
      require('../../../scripts/deploy/npm-desktop-runtime-release.cjs').stagingSelection(source).assertUnchanged();
    }
    const version = packageVersion(root, 'desktop-app', source, continuous);
    const windowsSigningPolicy = policy(process.env.AGLIT_GITHUB_WINDOWS_SIGNING_POLICY);
    if (windowsSigningPolicy === 'unsigned-build-only' && !nativeAdmission) throw Error('Closed Windows local build inputs required');
    if (process.env.AGLIT_GITHUB_WINDOWS_SIGNING_POLICY === 'signed') delete process.env.AGLIT_GITHUB_WINDOWS_SIGNING_POLICY;
    {
      // Cache reuse belongs to the build command, regardless of its caller.
      const cachedReceipt = receiptFiles.read(state);
      if (cachedReceipt) {
        const cached = JSON.parse(cachedReceipt.bytes);
        // A receipt from an older asset contract (e.g. with the retired DMG) is a stale cache, not a reuse.
        let currentContract = true;
        try { receiptCustody.validateBuild(cached, 'desktop-app', platform); } catch { currentContract = false; }
        if (currentContract && cached.source === source && cached.version === version && cached.continuous === continuous &&
            cached.windowsSigningPolicy === windowsSigningPolicy &&
            JSON.stringify(cached.aglitDesktopEnvironment) === JSON.stringify(environment)) {
          receiptCustody.sourceHead(root);
          let reusable = false;
          // Staging deletes the staging identity's payload after its npm upload
          // is confirmed. That receipt still proves the published bytes, so a
          // re-run (urgent release, --rebuild) reuses it like prepare-build does;
          // later steps already accept it (runStaging, deploy and Verify).
          const published = environment?.environment === 'staging' && deletedAfterPublish(cached, 'staging');
          try {
            reusable = published || JSON.stringify(cached.assets) === JSON.stringify(await assets(cached.directory, version));
            if (reusable && nativeAdmission) {
              require('../../../scripts/deploy/package-cd-windows-native-input.cjs').verifyBuild({
                sourceRoot: root, source, packageName: 'desktop-app', buildReceiptPath: state, identity: nativeAdmission.identity
              });
            }
          } catch {
            reusable = false;
          }
          if (reusable) {
            await nativeAdmission?.verify();
            receiptFiles.unchanged(state, cachedReceipt);
            if (receiptCustody.sourceHead(root) !== source) throw Error('Native cache source changed');
            if (windowsProduction) await sealWindowsBuild(source, 'default');
            console.log(published ? `Reused published desktop-app ${version}; its Staging payload was deleted after the npm upload: ${cached.directory}`
              : `Reused verified desktop-app ${version}: ${cached.directory}`);
            return;
          }
        }
      }
    }
    const operation = await receiptCustody.begin({ packageName: 'desktop-app', platform, sourceRoot: root, source, version, stateFile: state,
      beforeAllocate: platform==='win'?()=>{
        require('../../../scripts/deploy/package-build-dependencies.cjs').ensurePackageDependencies(path.join(root,'packages/desktop-app'));
        process.env.AGLIT_WINDOWS_DESKTOP_DEPENDENCIES_ROOT=root;
      }:undefined,
    });
    try {
      await nativeAdmission?.verify();
      const packageBuild = require('../../../scripts/deploy/build-github-package.cjs');
      const directory = await packageBuild.build('desktop-app', platform, windowsSigningPolicy, operation.reservation);
      try {
        const phases = packageBuild.buildPhases(directory);
        if (phases) console.log(JSON.stringify({phase: 'desktop-build-phases', platform, identity: environment?.environment ?? 'production', ...phases}));
      } catch (error) { console.warn('Desktop build phase timings unavailable: ' + String(error?.message || error).slice(0, 200)); }
      const value = { source, version, platform, directory, continuous, ...(environment?{aglitDesktopEnvironment:environment}:{}), windowsSigningPolicy, assets: await assets(directory, version) };
      await operation.publish(value);
      if (nativeAdmission) {
        await nativeAdmission.verify();
        require('../../../scripts/deploy/package-cd-windows-native-input.cjs').sealBuild({sourceRoot:root,source,packageName:'desktop-app',buildReceiptPath:state,identity:nativeAdmission.identity});
      }
      await operation.finish(true);
      console.log(`Built desktop-app ${value.version}: ${directory}`);
    } catch (error) {
      try { await operation.finish(false); } catch { /* Preserve the original capsule and failure. */ }
      throw error;
    }
    if (windowsProduction) await sealWindowsBuild(source, 'default');
    return;
  }
  if (!fs.existsSync(state)) throw Error('Run pnpm run build first in this checkout.');
  const originalReceipt=receiptFiles.read(state);
  if(!originalReceipt)throw Error('Original native package receipt required');
  const built = JSON.parse(originalReceipt.bytes);
  if (built.source !== source || typeof built.continuous !== 'boolean' || built.version !== packageVersion(root, 'desktop-app', source, built.continuous) || built.platform !== platform || typeof built.directory !== 'string' || !path.isAbsolute(built.directory)) throw Error('This checkout\'s native package receipt is for another source, version or platform (a newer build replaced it); promote a newer qualified run; do not rebuild this published source version.');
  receiptCustody.validateBuild(built,'desktop-app',platform);
  if (!isolated && !verificationChannel && deletedAfterPublish(built, channel)) {
    receiptFiles.unchanged(state,originalReceipt);
    console.log('Desktop runtime already published to npm (' + channel + '); its local payload was deleted after upload.');
    return;
  }
  let windowsSigningPolicy = policy(built.windowsSigningPolicy);
  // Publication never rebuilds. A payload that retention retired or that changed
  // fails closed here; Production then needs a newer run.
  if (!isolated) {
    if (!fs.existsSync(built.directory)) throw Error('Native payload ' + built.version + ' (' + built.source.slice(0, 12) + ') was retired; promote a newer qualified run; do not rebuild this published source version.');
    if (JSON.stringify(built.assets) !== JSON.stringify(await assets(built.directory, built.version))) throw Error('Native payload ' + built.version + ' changed or was partly retired; promote a newer qualified run; do not rebuild this published source version.');
  }
  if (platform === 'win' && process.env.AGLIT_PACKAGE_CD_NATIVE_BUILD_INPUT !== undefined) {
    const native=require('../../../scripts/deploy/package-cd-windows-native-input.cjs');
    const admission=await native.admit({sourceRoot:root,source,packageName:'desktop-app'});
    native.verifyBuild({sourceRoot:root,source,packageName:'desktop-app',buildReceiptPath:state,identity:admission.identity});
  }
  let acceptance;
  try {
  if (windowsSigningPolicy === 'unsigned-build-only') {
    acceptance=await require('../../../scripts/deploy/package-windows-publication-acceptance.cjs').admit({packageName:'desktop-app',sourceRoot:root,source,version:built.version,channel,buildReceiptPath:state});
    windowsSigningPolicy=acceptance.policy;acceptance.verify();
  }
  receiptFiles.unchanged(state,originalReceipt);
  if (verificationChannel) {
    const verified=await require('../../../scripts/deploy/npm-desktop-runtime-release.cjs').verify(verificationChannel);
    receiptFiles.unchanged(state,originalReceipt);acceptance?.verify();
    if(verificationChannel==='canary')require('../../pipeline-app/src/pipeline-agent-candidate.cjs').writeCandidate({kind:'aglit-release-candidate-v1',sourceCommit:source,packagePath:'packages/desktop-app',platform,version:verified.version,build:verified.version,artifactSha256:verified.archiveSha256,channel:'canary'});
    return;
  }
  try {
    const published = await require('../../../scripts/deploy/npm-desktop-runtime-release.cjs').publish(channel);
    if (published?.acknowledged === true) {
      receiptFiles.unchanged(state,originalReceipt);acceptance?.verify();
      console.log('Desktop runtime uploads acknowledged by npm; the Staging Verify workflow reads them back.');
      return;
    }
  } catch (error) {
    if (channel !== 'staging' || error?.message !== 'NPM_RUNTIME_ACCEPTED_AVAILABILITY_PENDING') throw error;
    receiptFiles.unchanged(state,originalReceipt);acceptance?.verify();
    // A concurrent paired child leaves the bound result to its parent (runStaging).
    if (process.env.AGLIT_DESKTOP_STAGING_PENDING_EXIT === '1' && process.env.AGLIT_PIPELINE_RESULT_FILE !== undefined) { process.exitCode = PENDING_EXIT; return; }
    if (writePipelineResult({
      sourceCommit: source,
      message: PENDING_MESSAGE,
    }, true)) return;
    throw error;
  }
  receiptFiles.unchanged(state,originalReceipt);acceptance?.verify();
  console.log('Desktop runtime published to npm.');
  } finally { acceptance?.close(); }
  // Production (stable) is the last consumer of this receipt's payload. Staging
  // deletes the staging identity in runStaging; canary still precedes stable.
  if (channel === 'stable') deletePublishedPayload(built, {channel});
}
// An unresolved Promise does not keep Node alive. A Desktop command only
// succeeds after its native build or publication path actually settles.
let settled = false;
process.once('beforeExit', () => {
  if (settled || process.exitCode) return;
  console.error('Desktop package command ended before the operation completed.');
  process.exitCode = 1;
});

// Exit 75 forwards the heavy lease's terminal waiting frame unchanged (see
// scripts/deploy/package-build-dependencies.cjs) so the Pipeline waits for disk.
main().catch(error => {
  // A disk refusal inside this process (npm runtime publication) prints the
  // lease's terminal waiting frame, so Pipelines waits instead of failing. A
  // child package command that already printed its frame exits 75 too: pass
  // that through (execFileSync reports it as status) rather than turning it into 1.
  if (error?.exitCode === 75 || error?.status === 75) {
    if (error.capacityReason) console.error(JSON.stringify(require('../../../scripts/deploy/heavy-deploy-lease-disk-admission.cjs').frame(error)));
    process.exitCode = 75; return;
  }
  // The storage budget retires old package payloads and leaves payload-retired.json in their place.
  const payload = error?.code === 'ENOENT' && typeof error.path === 'string' ? /^(.*[\\/]native-packages[\\/]github-build-[^\\/]+)(?:[\\/]|$)/.exec(error.path)?.[1] : undefined;
  if (payload) console.error('Package payload retired; rebuild this commit before promoting it (' + (require('node:fs').existsSync(require('node:path').join(payload, 'artifacts', 'payload-retired.json')) ? 'removed by the storage budget: ' : 'no longer on this computer: ') + payload + ').');
  if (typeof error?.custodyDetail === 'string') console.error(error.custodyDetail);
  console.error(error.message); if(error.code==='ETIMEDOUT'&&error.path==='git')console.error('Native build Git admission timed out: '+JSON.stringify(error.spawnargs)); process.exitCode = 1; }).finally(() => { settled = true; });
