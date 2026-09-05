const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const repoRoot = path.resolve(__dirname, '..', '..');
const deployScript = fs.readFileSync(
  path.join(repoRoot, 'packages/desktop-app/scripts/deploy.js'),
  'utf8'
);
const lowResourceRunner = fs.readFileSync(
  path.join(repoRoot, 'scripts/dev/low-resource-run.js'),
  'utf8'
);
const heavyDeployLease = fs.readFileSync(
  path.join(repoRoot, 'scripts/deploy/with-heavy-deploy-lease.js'),
  'utf8'
);
const copyChatDist = fs.readFileSync(
  path.join(repoRoot, 'packages/public-api/scripts/copy-chat-dist.cjs'),
  'utf8'
);
const remoteMacDeploy = fs.readFileSync(
  path.join(repoRoot, 'scripts/deploy/deploy-remote-mac-app.sh'),
  'utf8'
);

test('managed mac runtime deltas carry the patched node-pty package', () => {
  assert.match(deployScript, /stagePatchedNodePtyRuntimeSources\(/);
  assert.match(deployScript, /const nodePtyPackagePath = resolveNodePtyPackagePath\(\)/);
  assert.doesNotMatch(deployScript, /path\.join\(DESKTOP_APP_DIR, 'node_modules', 'node-pty'\)/);
  assert.match(
    deployScript,
    /Managed macOS runtime delta is missing patched node-pty runtime output/
  );
  assert.match(
    remoteMacDeploy,
    /runtime_entries\.append\(os\.path\.join\('node_modules', 'node-pty'\)\)/
  );
  assert.match(
    remoteMacDeploy,
    /runtime_delta_entries\+?=\(node_modules\/node-pty\)/,
    'the guest-to-host delta transfer must include node-pty'
  );
  assert.match(
    remoteMacDeploy,
    /incoming_dir\/node_modules\/node-pty[\s\S]*?target_parent\/node_modules\/node-pty/,
    'the physical-host payload cache must replace node-pty before guest fanout'
  );
  const stagedNodePtyMoves = remoteMacDeploy.match(
    /mv "\$temp_unpack_root\/node_modules\/node-pty" "\$target_unpacked_parent\/node_modules\/node-pty"/g
  );
  assert.equal(
    stagedNodePtyMoves?.length,
    2,
    'both guest extraction implementations must replace the packaged node-pty directory'
  );
});

test('managed rollouts keep memory admission as an explicit opt-in guard', () => {
  assert.match(deployScript, /AGLIT_DEPLOY_GUARD_RESOURCES === '1'/);
  assert.match(deployScript, /AGLIT_DEPLOY_ALLOW_UNGUARDED_RESOURCES === '1'/);
  assert.match(deployScript, /AGLIT_LOW_RESOURCE_MEMORY_GUARD[\s\S]*?\|\| '1'/);
  assert.match(deployScript, /AGLIT_LOW_RESOURCE_MIN_AVAILABLE_MB[\s\S]*?\|\| '3072'/);
  assert.match(deployScript, /AGLIT_LOW_RESOURCE_MAX_SWAP_RATIO[\s\S]*?\|\| '0\.8'/);
  assert.match(lowResourceRunner, /evaluateMemoryPressure\(sampleMemoryPressure\(\)/);
  assert.match(lowResourceRunner, /process\.exit\(75\)/);
  assert.match(lowResourceRunner, /previousMemoryBlocked/);
  assert.match(
    lowResourceRunner,
    /if \(!shouldYield\) \{[\s\S]*?if \(childStopped\) \{[\s\S]*?signalChildGroup\('SIGCONT'\);[\s\S]*?childStopped = false;/
  );
});

test('resource-governed UI builds do not expire on wall-clock time', () => {
  assert.match(deployScript, /AGLIT_DEPLOY_MANAGED_UI_BUILD_TIMEOUT_MS, 0/);
});

test('managed deploy priority refresh is absolute instead of cumulative', () => {
  assert.match(
    heavyDeployLease,
    /spawnSync\('\/usr\/bin\/renice', \[String\(niceValue\), '-g', String\(rootPid\)\]/
  );
  assert.doesNotMatch(
    heavyDeployLease,
    /spawnSync\('\/usr\/bin\/renice', \['-n', String\(niceValue\)/
  );
  assert.doesNotMatch(heavyDeployLease, /os\.setPriority\(child\.pid, 10\)/);
});

test('continuous stable health sampling spans build and managed promotion', () => {
  const samplerStart = deployScript.indexOf('const continuousHealthSampler = watchCanaryHealth');
  const managedPromotion = deployScript.indexOf(
    'const rolloutResults = await deployManagedHosts',
    samplerStart
  );
  const samplerStop = deployScript.indexOf(
    'await continuousHealthSampler?.stop({ failOnOutage: true });',
    managedPromotion
  );
  assert.ok(samplerStart > 0, 'continuous sampler must start after rollout targets resolve');
  assert.ok(managedPromotion > samplerStart, 'sampler must start before managed promotion');
  assert.ok(samplerStop > managedPromotion, 'sampler must stop only after managed promotion');
  assert.match(deployScript, /fs\.appendFileSync\(sampleLogPath/);
  assert.match(deployScript, /timestamp,[\s\S]*?buildFingerprint/);
  assert.match(deployScript, /observed \$\{failures\.length\} unapproved outage sample/);
  assert.match(
    deployScript,
    /Ignoring \$\{failures\.length\} recovered \$\{label\} outage sample\(s\); controller is healthy after promotion\./
  );
});

test('managed fleet rollout parallelizes independent hosts by default with a serial override', () => {
  const concurrency = deployScript.match(
    /function parseManagedRolloutConcurrency[\s\S]*?(?=\nfunction sleepMs)/
  )?.[0];
  assert.ok(concurrency, 'managed rollout concurrency parser must exist');
  assert.match(concurrency, /Math\.min\(hostCount, 3\)/);
  assert.match(concurrency, /AGLIT_MANAGED_ROLLOUT_CONCURRENCY/);
  assert.match(concurrency, /return Math\.max\(1, Math\.min\(raw, hostCount\)\)/);
  assert.doesNotMatch(concurrency, /\|\| '1'/);
});

test('managed fleet rollout serializes targets that share one transport host', () => {
  const scheduler = deployScript.match(
    /const hostQueuesByKey = new Map\(\)[\s\S]*?await Promise\.all\(workers\)/
  )?.[0];
  assert.ok(scheduler, 'managed rollout host queue scheduler must exist');
  assert.match(scheduler, /host\.hostId \|\| host\.endpoint/);
  assert.match(scheduler, /parseManagedRolloutConcurrency\(hostQueues\.length\)/);
  assert.match(
    scheduler,
    /for \(const target of hostQueue\) \{[\s\S]*?await deployOneHost\(target\.host\)/
  );
});

test('full-fleet rollout uploads one bundle per shared physical host', () => {
  const deployment = deployScript.match(
    /async function deployManagedHosts[\s\S]*?(?=\nfunction syncManagedDeviceRegistryToKv)/
  )?.[0];
  assert.ok(deployment, 'managed host deployment function must exist');
  assert.match(deployment, /consolidateSharedHosts && hostQueue\.length > 1/);
  assert.match(deployment, /targetDeviceId: null/);
  assert.match(deployment, /const sharedResult = await deployOneHost/);
  assert.match(deployScript, /consolidateSharedHosts: managedAll/);
});

test('full mac fleet rollout uploads one private latest payload before parallel host queues', () => {
  const prepareIndex = deployScript.indexOf(
    'preparedManagedMacSecureArtifact = await prepareManagedMacSecureReleaseArtifact'
  );
  const deployIndex = deployScript.indexOf(
    'const rolloutResults = await deployManagedHosts',
    prepareIndex
  );
  const publishIndex = deployScript.indexOf(
    'publishManagedMacSecureReleasePointers(preparedManagedMacSecureArtifact)',
    deployIndex
  );
  assert.ok(prepareIndex > 0, 'private latest payload must be prepared');
  assert.ok(
    deployIndex > prepareIndex,
    'private payload upload must finish before host queues start'
  );
  assert.ok(publishIndex > deployIndex, 'latest updater pointers must wait for fleet promotion');
  assert.match(deployScript, /const assetName = 'latest\.zip'/);
  assert.match(
    deployScript,
    /payloadsByPlatform\.mac\.r2ArtifactDescriptor =\s*preparedManagedMacSecureArtifact\.descriptorPath/
  );
});

test('private latest payload replacement prunes stale multipart storage', () => {
  assert.match(deployScript, /previousMultipartManifest\?\.partKeys \|\| \[\]/);
  assert.match(deployScript, /if \(!currentPartKeys\.has\(stalePartKey\)\)/);
  assert.match(deployScript, /deleteR2ObjectIfPresent\(\{ bucket, key: stalePartKey \}\)/);
});

test('managed fleet retry reuses an exact signed bundle before a rollout is fully completed', () => {
  const handoff = deployScript.match(
    /async function runManagedRolloutFromCommittedSource[\s\S]*?(?=\nasync function main)/
  )?.[0];
  assert.ok(handoff, 'committed-source rollout handoff must exist');
  assert.match(handoff, /packagedBundleCommit === sourceCommit/);
  assert.match(handoff, /fs\.existsSync\(packagedBundlePath\)/);
  assert.match(
    handoff,
    /!hasReusablePackagedBundleForSource &&[\s\S]*?!canUseScopedRuntimeOnlyBuild/
  );
});

test('committed-source rollout overlays the matching managed mac launcher', () => {
  const handoff = deployScript.match(
    /async function runManagedRolloutFromCommittedSource[\s\S]*?(?=\nasync function main)/
  )?.[0];
  assert.ok(handoff, 'committed-source rollout handoff must exist');
  assert.match(handoff, /remoteMacDeployScriptRepoPath/);
  assert.match(handoff, /orchestratorRemoteMacDeployScriptSha256/);
  assert.match(handoff, /fs\.writeFileSync\(sourceRemoteMacDeployScript/);
  assert.match(handoff, /fs\.chmodSync\(sourceRemoteMacDeployScript, 0o755\)/);
});

test('committed-source public deploy rebuilds omitted chat assets under the parent lease', () => {
  const deployment = deployScript.match(
    /function deployPublicApiRemoteAccessBundle[\s\S]*?(?=\nfunction ensurePublicApiRemoteAccessBuildDependencies)/
  )?.[0];
  assert.ok(deployment, 'managed Public API deployment helper must exist');
  assert.match(
    deployment,
    /ensurePublicApiRemoteAccessBuildDependencies\(\{ env: process\.env \}\)/
  );
  assert.match(deployment, /pnpm --filter @aglit-ai\/public-api run deploy:production/);
  assert.match(deployment, /env: process\.env/);
  assert.doesNotMatch(deployment, /AGLIT_SKIP_DESKTOP_CHAT_BUILD/);
});

test('committed-source chat rebuild raises an inherited low Node heap cap', () => {
  assert.match(copyChatDist, /function ensureMinimumOldSpace\(nodeOptions, minimumMb\)/);
  assert.match(copyChatDist, /Math\.max\(minimumMb, configuredMb\)/);
  assert.match(
    copyChatDist,
    /NODE_OPTIONS: ensureMinimumOldSpace\(process\.env\.NODE_OPTIONS, minimumOldSpaceMb\)/
  );
  assert.doesNotMatch(copyChatDist, /process\.env\.NODE_OPTIONS \|\|\s*`--max-old-space-size=/);
});

test('committed-source dependency reuse prefers completed trees over interrupted caches', () => {
  const selection = deployScript.match(
    /function findReusableCommittedSourceDependencies[\s\S]*?(?=\nfunction seedCommittedSourceDependencies)/
  )?.[0];
  assert.ok(selection, 'committed-source dependency selection helper must exist');
  assert.match(selection, /manifest\?\.dependenciesStatus === 'completed'/);
  assert.match(
    selection,
    /Number\(right\.completed\) - Number\(left\.completed\) \|\| right\.mtimeMs - left\.mtimeMs/
  );
  assert.match(selection, /completed: candidate\.completed/);
  assert.match(selection, /buildOutputsCompleted: candidate\.buildOutputsCompleted/);
});

test('committed-source reuse seeds managed build outputs beside dependencies', () => {
  const seeding = deployScript.match(
    /const COMMITTED_SOURCE_REUSABLE_BUILD_OUTPUTS[\s\S]*?(?=\nfunction readCommittedSourceManifest)/
  )?.[0];
  assert.ok(seeding, 'committed-source build output seeding helper must exist');
  assert.match(seeding, /packages\/desktop-app\/dist-electron/);
  assert.match(seeding, /packages\/desktop-app\/dist/);
  assert.match(seeding, /packages\/types\/dist/);
  assert.match(seeding, /spawnSync\('cp', \['-cR'/);
  assert.match(deployScript, /seedCommittedSourceBuildOutputs\(\{/);
});

test('runtime-only managed deltas can skip UI in a clean committed-source checkout', () => {
  const build = deployScript.match(
    /function buildManagedFastPathArtifacts[\s\S]*?(?=\nfunction isManagedUnpackedRuntimeOnlyEligible)/
  )?.[0];
  assert.ok(build, 'managed fast-path builder must exist');
  assert.match(build, /!fs\.existsSync\(existingUiIndex\) && !useUnpackedRuntimeOnly/);
  assert.match(build, /the guest preserves its active UI/);
});

test('managed UI builds reuse the atomic Nx artifact cache without duplicate dependencies', () => {
  const runner = deployScript.match(
    /function runManagedUiBuild[\s\S]*?(?=\nfunction parseDeployNumber)/
  )?.[0];
  assert.ok(runner, 'managed UI build runner must exist');
  assert.match(runner, /nx run @aglit-ai\/desktop-app:build-ui/);
  assert.match(runner, /--excludeTaskDependencies/);
  assert.doesNotMatch(runner, /run\('pnpm run build:ui'/);

  const project = JSON.parse(
    fs.readFileSync(path.join(__dirname, '../../packages/desktop-app/project.json'), 'utf8')
  );
  const uiInputs = project.namedInputs.uiInputs;
  assert.ok(uiInputs.includes('sharedGlobals'));
  assert.ok(uiInputs.includes('{projectRoot}/*.html'));
  assert.ok(uiInputs.includes('{workspaceRoot}/packages/public-api/company-assets/**/*'));
  assert.ok(uiInputs.includes('{workspaceRoot}/packages/aglit-workspace/src/**/*'));
  assert.ok(uiInputs.includes('{workspaceRoot}/packages/enterprise-workspace/src/**/*'));
});

test('committed-source retention keeps one reusable tree beside the active rollout', () => {
  assert.match(deployScript, /const COMMITTED_SOURCE_CACHE_ENTRIES_TO_KEEP = 1;/);
  const pruning = deployScript.match(
    /function pruneCommittedSourcePayloads[\s\S]*?(?=\nfunction pruneCommittedSourceCacheForDiskPressure)/
  )?.[0];
  assert.ok(pruning, 'committed-source pruning helper must exist');
  assert.match(pruning, /new Set\(\[activeStageId\]\)/);
  assert.match(pruning, /entry\.name !== activeStageId/);
  assert.match(pruning, /source', 'node_modules'/);
  assert.match(pruning, /Number\(right\.manifest\?\.status === 'completed'\)/);
  assert.match(pruning, /slice\(0, COMMITTED_SOURCE_CACHE_ENTRIES_TO_KEEP\)/);
  assert.match(pruning, /retainedSources\.add\(entry\.name\)/);
});

test('managed public API recovery skips guest packaging after committed-source handoff', () => {
  assert.match(
    deployScript,
    /const managedPublicApiOnly = args\.includes\('--managed-public-api-only'\)/
  );
  assert.match(
    deployScript,
    /await runManagedRolloutFromCommittedSource\(\{ args, managedBundleMetadata \}\);[\s\S]*?if \(managedPublicApiOnly\) \{[\s\S]*?deployPublicApiRemoteAccessBundle\(\{ isDryRun \}\);[\s\S]*?return;[\s\S]*?tryReuseManagedMacBundle/
  );
});

test('public deploy materializes standalone and enterprise workspace exports', () => {
  const prerequisite = deployScript.match(
    /function ensurePublicApiRemoteAccessBuildDependencies[\s\S]*?(?=\nfunction getNewestMtimeMs)/
  )?.[0];
  assert.ok(prerequisite, 'Public API prerequisite helper must exist');
  assert.match(prerequisite, /@aglit-ai\/crypto/);
  assert.match(prerequisite, /packages', 'crypto', 'dist', 'esm', 'index\.js/);
  assert.match(prerequisite, /@aglit-ai\/sdk/);
  assert.match(prerequisite, /packages', 'sdk', 'dist', 'index\.js/);
  assert.match(prerequisite, /@aglit-ai\/public-api-client/);
  assert.match(prerequisite, /packages', 'public-api-client', 'dist', 'index\.js/);
  assert.match(prerequisite, /@aglit-ai\/aglit-workspace/);
  assert.match(prerequisite, /@aglit-ai\/enterprise-workspace/);
  assert.match(prerequisite, /metadata\.json/);
});
