const assert = require('node:assert/strict');
const { execFileSync, spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const repoRoot = path.resolve(__dirname, '..', '..');
const deployScript = fs.readFileSync(
  path.join(repoRoot, 'packages/desktop-app/scripts/deploy.js'),
  'utf8'
);
const macDeployScript = fs.readFileSync(
  path.join(repoRoot, 'scripts/deploy/deploy-remote-mac-app.sh'),
  'utf8'
);
const macBootstrapScript = fs.readFileSync(
  path.join(repoRoot, 'scripts/deploy/bootstrap-remote-mac-vm.sh'),
  'utf8'
);
const managedRegistry = require(
  path.join(repoRoot, 'packages/public-api/src/worker/managed-device-registry.json')
);
const lowResourceRunner = fs.readFileSync(
  path.join(repoRoot, 'scripts/dev/low-resource-run.js'),
  'utf8'
);
const heavyDeployLease = fs.readFileSync(
  path.join(repoRoot, 'scripts/deploy/with-heavy-deploy-lease.js'),
  'utf8'
);
const vmResourceGuardian = fs.readFileSync(
  path.join(repoRoot, 'scripts/dev/vm-resource-guardian.js'),
  'utf8'
);
const windowsInstallScript = fs.readFileSync(
  path.join(repoRoot, 'scripts/deploy/install-managed-windows-app.ps1'),
  'utf8'
);
const buildInfoScript = fs.readFileSync(
  path.join(repoRoot, 'packages/desktop-app/scripts/write-build-info.js'),
  'utf8'
);
const rootPackage = require(path.join(repoRoot, 'package.json'));
const desktopPackage = require(path.join(repoRoot, 'packages/desktop-app/package.json'));

const AGLE_DEVICE_ID = '6274c588cc041450';

test('fast canary aliases target only the Agle device ID', () => {
  for (const command of [
    rootPackage.scripts['deploy:desktop:managed:fast:canary'],
    desktopPackage.scripts['deploy:managed:fast:canary'],
  ]) {
    assert.match(command, new RegExp(`--managed-device ${AGLE_DEVICE_ID}(?:$|\\s)`));
    assert.doesNotMatch(command, /--tags\s+canary/);
  }
});

test('Agle bootstrap disables only the unused VM Wi-Fi daemon', () => {
  const agle = managedRegistry.find(device => device.deviceId === AGLE_DEVICE_ID);
  assert.equal(agle?.macosVmOptimizations?.disableWifiDaemon, true);

  const resourcePolicy = macBootstrapScript.match(
    /def apply_guest_macos_vm_optimizations[\s\S]*?(?=\ndef )/
  )?.[0];
  assert.ok(resourcePolicy, 'managed Mac bootstrap must define the VM resource policy');
  assert.match(resourcePolicy, /com\.apple\.airportd/);
  assert.match(resourcePolicy, /launchctl disable/);
  assert.doesNotMatch(resourcePolicy, /bluetoothd/);
  assert.doesNotMatch(resourcePolicy, /replayd/);
});

test('managed mac signing keeps normal I/O priority inside a bounded timeout', () => {
  assert.equal(
    (macDeployScript.match(/GUEST_SIGN_TIMEOUT_SECONDS(?:\s*=)?\s*600/g) || []).length,
    3
  );
  const signingBlocks = macDeployScript.match(
    /# Signing is I\/O-bound[\s\S]*?find \{q\(os\.path\.join\(stage_app, 'Contents', 'MacOS'\)\)/g
  );
  assert.equal(signingBlocks?.length, 2);
  for (const block of signingBlocks || []) {
    assert.doesNotMatch(block, /taskpolicy -b/);
  }
});

test('runtime-only managed rollouts retain native screen-capture helper changes', () => {
  const runtimeOnlyPrefixes = deployScript.slice(
    deployScript.indexOf('const MANAGED_RUNTIME_ONLY_TRACKED_PREFIXES = ['),
    deployScript.indexOf('const MANAGED_FAST_PATH_BLOCKED_PREFIXES = [')
  );
  assert.match(runtimeOnlyPrefixes, /packages\/desktop-app\/native\/screen-capture-helper\//);
  assert.match(
    runtimeOnlyPrefixes,
    /packages\/desktop-app\/scripts\/build-screen-capture-helper\.js/
  );
  assert.match(
    deployScript,
    /shouldRunManagedDesktopTarget\('build-screen-capture-helper', targetChangedFiles\)/
  );
});

test('managed mac staging yields CPU and I/O to the serving runtime', () => {
  const backgroundPolicies = macDeployScript.match(
    /\/usr\/sbin\/taskpolicy -b -p \$\$ >\/dev\/null 2>&1 \|\| true/g
  );
  assert.equal(backgroundPolicies?.length, 8);
  for (const marker of [
    'rm -rf {q(stage_app_path)}',
    'target_asar={q(target_asar)}',
    "find {q(os.path.join(stage_app, 'Contents', 'MacOS'))}",
    'for runtime_file in',
  ]) {
    const markerIndex = macDeployScript.indexOf(marker);
    assert.ok(markerIndex >= 0, `missing staging marker: ${marker}`);
    const policyIndex = macDeployScript.lastIndexOf('/usr/sbin/taskpolicy -b -p $$', markerIndex);
    assert.ok(
      policyIndex >= 0 && markerIndex - policyIndex < 300,
      `missing policy before ${marker}`
    );
  }
});

test('managed mac deploys preflight SSH before building and bound every host command', () => {
  const hostResolution = deployScript.indexOf('const rolloutHosts = resolveManagedRolloutHosts({');
  const transportPreflight = deployScript.indexOf(
    'preflightManagedRolloutTransports({ hosts: rolloutHosts })',
    hostResolution
  );
  const fastPayloadBuild = deployScript.indexOf(
    'payloadsByPlatform = await prepareManagedFastPayloads({',
    hostResolution
  );
  assert.ok(hostResolution >= 0);
  assert.ok(transportPreflight > hostResolution);
  assert.ok(transportPreflight < fastPayloadBuild);
  assert.match(deployScript, /Managed host transport is unreachable before build/);
  assert.match(macDeployScript, /SSH_BASE_ARGS=\(/);
  assert.match(macDeployScript, /ConnectTimeout=\$SSH_CONNECT_TIMEOUT_SECONDS/);
  assert.match(macDeployScript, /ConnectionAttempts=\$SSH_CONNECTION_ATTEMPTS/);
  assert.match(
    macDeployScript,
    /ssh "\$\{SSH_BASE_ARGS\[@\]\}" "\$TAILSCALE_HOST" "\$host_path_prefix \$command"/
  );
  assert.doesNotMatch(
    macDeployScript,
    /\n\s*ssh "\$TAILSCALE_HOST" "\$host_path_prefix \$command"/
  );
});

test('managed fast deploys use low priority and cannot enable the SIGSTOP guard', () => {
  assert.doesNotMatch(deployScript, /AGLIT_DEPLOY_GUARD_RESOURCES === '1'/);
  assert.match(deployScript, /AGLIT_DEPLOY_CPU_GOVERNOR = '0'/);
  assert.match(deployScript, /AGLIT_DEPLOY_HOST_PRESSURE_GUARD = '0'/);
  assert.match(deployScript, /AGLIT_LOW_RESOURCE_THROTTLE = '0'/);
  assert.match(lowResourceRunner, /const throttleEnabled = false/);
  assert.match(lowResourceRunner, /process\.kill\(-child\.pid, signal\)/);
  assert.match(lowResourceRunner, /exec \/usr\/bin\/taskpolicy -b \/usr\/bin\/nice -n/);
  assert.match(lowResourceRunner, /healthGuardArmed/);
  assert.match(deployScript, /AGLIT_LOW_RESOURCE_HEALTH_URL/);
  assert.match(
    lowResourceRunner,
    /GOMAXPROCS: process\.env\.AGLIT_LOW_RESOURCE_GO_MAX_PROCS \|\| process\.env\.GOMAXPROCS \|\| '1'/
  );
  assert.match(lowResourceRunner, /signalChildGroup\('SIGSTOP'\)/);
  assert.match(lowResourceRunner, /signalChildGroup\('SIGCONT'\)/);
  assert.match(lowResourceRunner, /const loadRatio = os\.loadavg\(\)\[0\] \/ cpuCount/);
  assert.match(deployScript, /AGLIT_DEPLOY_MANAGED_UI_BUILD_TIMEOUT_MS, 0/);
  assert.match(deployScript, /AGLIT_VITE_MINIFY = process\.env\.AGLIT_VITE_MINIFY \|\| '1'/);
  assert.match(
    deployScript,
    /AGLIT_VITE_MAX_PARALLEL_FILE_OPS\s*=\s*\n\s*process\.env\.AGLIT_VITE_MAX_PARALLEL_FILE_OPS \|\| '4'/
  );
  assert.doesNotMatch(macDeployScript, /validate_local_source_revision/);
  assert.doesNotMatch(macDeployScript, /AGLIT_MANAGED_MAC_ALLOW_STALE_SOURCE/);
  assert.doesNotMatch(macDeployScript, /source app commit .* does not match/);
  assert.match(
    deployScript,
    /AGLIT_DEPLOY_NODE_OLD_SPACE_MB\s*=\s*(?:\n\s*)?process\.env\.AGLIT_DEPLOY_NODE_OLD_SPACE_MB \|\| '2048'/
  );
  assert.match(
    deployScript,
    /AGLIT_DEPLOY_UI_OLD_SPACE_MB \|\| '4096'[\s\S]*nodeOptions\.replace\(\/\(\?:\^\|\\s\)--max-old-space-size=\\d\+\/g/
  );
  assert.match(deployScript, /AGLIT_DESKTOP_RELEASE_R2_UPLOAD_CONCURRENCY,\s*4\s*\)/);
  assert.match(
    deployScript,
    /if \(process\.platform === 'darwin'\) \{[\s\S]*?do not starve the deploy's disk operations[\s\S]*?return command;/
  );
  assert.match(vmResourceGuardian, /AGLIT_VM_GUARDIAN_MANAGED_DEPLOY_NICE \|\| '20'/);
  assert.match(vmResourceGuardian, /managedDeployPgids\.has\(proc\.pgid\)/);
  assert.match(
    heavyDeployLease,
    /spawnSync\('\/usr\/bin\/renice', \[String\(niceValue\), '-g', String\(rootPid\)\]/
  );
  assert.match(heavyDeployLease, /setInterval\([\s\S]*enforceManagedDeployProcessGroupPriority/);
  assert.match(heavyDeployLease, /const managedDeployNice = 10/);
  const releaseFunction = heavyDeployLease.slice(
    heavyDeployLease.indexOf('function release()'),
    heavyDeployLease.indexOf('function stopPriorityRefresh()')
  );
  assert.doesNotMatch(releaseFunction, /clearInterval\(priorityRefresh\)/);
  assert.match(
    heavyDeployLease,
    /child\.once\('exit',[\s\S]*?stopPriorityRefresh\(\)[\s\S]*?release\(\)/
  );
  assert.match(deployScript, /!fs\.existsSync\(existingUiIndex\) && !useUnpackedRuntimeOnly/);
  assert.match(deployScript, /the guest preserves UI assets from its canonical app/);
});

test('managed mac adapter retries reuse the verified prepared delta without rebuilding', () => {
  assert.match(
    deployScript,
    /const reuseManagedFastPayload = args\.includes\('--reuse-managed-fast-payload'\)/
  );
  assert.doesNotMatch(
    deployScript,
    /!reuseManagedFastPayload &&[\s\S]*?hasTrackedWorkingTreeChanges\(\)[\s\S]*?runManagedRolloutFromCommittedSource/
  );
  assert.match(
    deployScript,
    /!reuseManagedFastPayload &&[\s\S]*?committedSourceRequested[\s\S]*?runManagedRolloutFromCommittedSource/
  );
  assert.match(
    deployScript,
    /payloadsByPlatform = reuseManagedFastPayload[\s\S]*?reusePreparedManagedFastPayloads/
  );
  assert.match(
    deployScript,
    /Reusing prepared managed macOS runtime delta .* for adapter-only retry/
  );
  assert.match(
    deployScript,
    /!reuseManagedFastPayload &&[\s\S]*?shouldDeployPublicApiRemoteAccessBundleForManagedRollout/
  );
  assert.match(
    deployScript,
    /Skipping public API remote-access bundle deploy during adapter-only payload retry/
  );
  assert.match(deployScript, /TeamIdentifier=8DVJD3J343/);
});

test('managed guest deploys skip nested public-api Vite so the live origin is not starved', () => {
  assert.match(deployScript, /function isManagedGuestBuildHost\(\) \{/);
  assert.match(deployScript, /process\.env\.AGLIT_MANAGED_DEVICE === '1'/);
  assert.match(deployScript, /AGLIT_MANAGED_DEVICE_ID/);
  assert.match(deployScript, /\/Applications\/\.aglit-deploys\/generations/);
  assert.match(
    deployScript,
    /Skipping public API remote-access build on a managed guest; Vite\/worker compile saturates the live origin\./
  );
  assert.match(
    deployScript,
    /Skipping public API remote-access bundle deploy on a managed guest; a local Vite\/worker build saturates the capture origin and 5xxs live traffic\./
  );
});

test('managed mac guests persist a higher listen backlog than the Tart default', () => {
  assert.match(macBootstrapScript, /kern\.ipc\.somaxconn=1024/);
  assert.match(macBootstrapScript, /ai\.aglit\.sysctl\.plist/);
  assert.equal((macDeployScript.match(/kern\.ipc\.somaxconn=1024/g) || []).length, 2);
});

test('managed Mac guest payload transfer discovers Tart vmnet gateways and keeps stdin attached', () => {
  assert.match(macDeployScript, /def discover_host_vmnet_gateways\(/);
  assert.match(macDeployScript, /def discover_guest_default_gateway\(/);
  assert.match(macDeployScript, /def resolve_http_gateway_candidates\(/);
  assert.match(
    macDeployScript,
    /current\.startswith\('bridge'\) or current\.startswith\('vmenet'\)/
  );
  assert.match(
    macDeployScript,
    /HOST_FANOUT_HTTP_GATEWAY="\$\{AGLIT_MANAGED_MAC_HTTP_GATEWAY:-\}"/
  );
  assert.doesNotMatch(
    macDeployScript,
    /HOST_FANOUT_HTTP_GATEWAY="\$\{AGLIT_HOST_IOS_BRIDGE_BIND:-\}"/
  );
  assert.equal((macDeployScript.match(/tart,\s*'exec',\s*'-i',\s*vm_name/g) || []).length, 2);
  assert.equal((macDeployScript.match(/def tart_subcommand_target\(/g) || []).length, 2);
  assert.match(macDeployScript, /payload HTTP \$host_ip:\$http_port unreachable/);
  assert.match(macDeployScript, /guest payload HTTP candidates for \{vm_name\}/);
});

test('managed guest cache pruning removes abandoned canonical promotion bundles', () => {
  const abandonedIncomingPatterns = macDeployScript.match(
    /"\$deploy_root"\/deploy-\*\.canonical-incoming\.app/g
  );
  const abandonedTempPatterns = macDeployScript.match(
    /"\$deploy_root"\/\.deploy-\*\.canonical-incoming\.app\.\*\.tmp/g
  );
  assert.equal(abandonedIncomingPatterns?.length, 2);
  assert.equal(abandonedTempPatterns?.length, 2);
});

test('runtime-only mac staging uses an APFS clone instead of copying the full serving app', () => {
  const cloneStages = macDeployScript.match(
    /\/bin\/cp -cR \{q\(target_app\)\} \{q\(stage_app_path\)\}[\s\S]*?\/usr\/bin\/ditto \{q\(target_app\)\} \{q\(stage_app_path\)\}/g
  );
  assert.equal(cloneStages?.length, 2);
  const enabledStagePaths = macDeployScript.match(
    /use_asar_patch = False\s+if not use_asar_patch:[\s\S]*?sync_host_app_to_guest\(vm_name, stage_dir, http_port\)/g
  );
  assert.equal(enabledStagePaths?.length, 2);
});

test('runtime-only host payload does not require a redundant full app skeleton', () => {
  assert.match(
    macDeployScript,
    /Host payload cache contains a runtime delta only; the guest will clone its canonical app/
  );
  assert.match(macDeployScript, /AGLIT_MANAGED_HOST_TRANSFER_TIMEOUT_SECONDS:-300/);
  assert.match(macDeployScript, /run_host_transfer_ssh\(\)/);
  assert.doesNotMatch(macDeployScript, /\|\s*\\\n\s*ssh "\$TAILSCALE_HOST"/);
  assert.doesNotMatch(
    macDeployScript,
    /ERROR: Host payload cache is missing the full app skeleton required by an unpacked-runtime delta/
  );
  const runtimeDeltaArchiveShortCircuits = macDeployScript.match(
    /if delta_js_only or delta_unpacked_runtime_only:\s+[\s\S]*?return/g
  );
  assert.equal(runtimeDeltaArchiveShortCircuits?.length, 2);
  const missingBaselineGuards = macDeployScript.match(
    /if delta_unpacked_runtime_only:\s+raise RuntimeError\(\s+'managed macOS runtime-only deploy requires an existing canonical app '/g
  );
  assert.equal(missingBaselineGuards?.length, 2);
  const vanishedBaselineGuards = macDeployScript.match(
    /if delta_unpacked_runtime_only and not target_exists:\s+raise RuntimeError\(\s+'canonical app disappeared after runtime-only preflight/g
  );
  assert.equal(vanishedBaselineGuards?.length, 2);
});

test('managed iOS bridge follows the selected device bridge URL', () => {
  assert.match(macDeployScript, /new URL\(device\.bridgeUrl\)/);
  assert.match(macDeployScript, /AGLIT_HOST_IOS_BRIDGE_BIND="\$configured_ios_bridge_bind"/);
  assert.match(macDeployScript, /AGLIT_HOST_IOS_BRIDGE_PORT="\$configured_ios_bridge_port"/);
  assert.match(macDeployScript, /HOST_FANOUT_HTTP_GATEWAY="\$\{AGLIT_HOST_IOS_BRIDGE_BIND:-\}"/);
  const configuredGatewayCandidates = macDeployScript.match(
    /configured_http_gateway = os\.environ\.get\('HOST_FANOUT_HTTP_GATEWAY', ''\)\.strip\(\)/g
  );
  assert.equal(configuredGatewayCandidates?.length, 2);
  const registry = require(
    path.join(repoRoot, 'packages/public-api/src/worker/managed-device-registry.json')
  );
  const agle = registry.find(device => device.deviceId === AGLE_DEVICE_ID);
  assert.equal(agle?.iosDevices?.[0]?.bridgeUrl, 'http://192.168.2.1:51873');
});

test('full mac bundle host transfer is resumable and atomically promoted', () => {
  assert.match(macDeployScript, /incoming_name="\.\$source_name\.incoming"/);
  assert.match(macDeployScript, /archive_name="\.\$source_name\.bundle\.tar\.gz"/);
  assert.match(macDeployScript, /gzip -1n > "\$local_archive"/);
  assert.match(macDeployScript, /archive_sha256="\$\(shasum -a 256/);
  assert.match(macDeployScript, /--inplace --append --partial/);
  assert.match(macDeployScript, /AGLIT_MANAGED_HOST_TRANSFER_IO_TIMEOUT_SECONDS:-60/);
  assert.match(macDeployScript, /actual_hash=.*shasum -a 256/);
  assert.match(macDeployScript, /test .*actual_hash.*expected_hash/);
  assert.match(macDeployScript, /previous_extracted_hash=.*extracted_sha256_q/);
  assert.match(macDeployScript, /previous_transfer_hash=.*archive_sha256_q/);
  assert.match(macDeployScript, /remote_build_info_hash=.*shasum -a 256/);
  assert.match(macDeployScript, /codesign --verify --deep --strict \$host_payload_app_q/);
  assert.match(macDeployScript, /Reusing verified extracted \$reason from managed host cache/);
  assert.match(macDeployScript, /gunzip -c \\\"\\\$archive\\\" \| tar -xf -/);
  assert.match(macDeployScript, /mv \\\"\\\$incoming\\\" \\\"\\\$target\\\"/);
  assert.match(macDeployScript, /printf '%s\\\\n'.*expected_hash.*extracted_sha256_q/);
  assert.doesNotMatch(macDeployScript, /Copying \$reason to host staging area with tar stream/);
  assert.doesNotMatch(macDeployScript, /Reusing fingerprint-matched full bundle/);
  assert.doesNotMatch(macDeployScript, /AGLIT_MANAGED_MAC_REUSE_HOST_PAYLOAD_CACHE/);
});

test('managed LaunchAgent fallback probe is self-contained', () => {
  const fallbackProbes = macDeployScript.match(
    /def assert_guest_managed_launch_agent[\s\S]*?def install_guest_managed_launch_agent/g
  );
  assert.equal(fallbackProbes?.length, 2);
  for (const probe of fallbackProbes) {
    assert.doesNotMatch(probe, /prioritize_managed_app/);
  }
});

test('managed Mac bootstrap installs user-space python instead of the Xcode CLT stub', () => {
  const ensureScript = fs.readFileSync(
    path.join(repoRoot, 'scripts/deploy/ensure-managed-mac-host-python.sh'),
    'utf8'
  );
  const vmImagesScript = fs.readFileSync(
    path.join(repoRoot, 'packages/vms/scripts/vm-images.mjs'),
    'utf8'
  );
  assert.match(ensureScript, /python-build-standalone/);
  assert.match(ensureScript, /\.local\/opt\/python-3\.12/);
  assert.match(ensureScript, /xcode-select -p/);
  assert.match(macBootstrapScript, /ensure-managed-mac-host-python\.sh/);
  assert.match(macDeployScript, /ensure-managed-mac-host-python\.sh/);
  assert.match(macDeployScript, /No usable managed-host python3 found after bootstrap/);
  assert.doesNotMatch(macDeployScript, /else\n\s+printf "%s" \/usr\/bin\/python3/);
  assert.match(macDeployScript, /\$\{\{HOME\}\}\/\.local\/bin:\/opt\/homebrew\/bin/);
  assert.match(vmImagesScript, /ensureManagedMacHostPython/);
  assert.match(vmImagesScript, /PATH=\$HOME\/\.local\/bin:/);
  assert.match(macBootstrapScript, /require_restored_guest_vms/);
  assert.match(macDeployScript, /pnpm run bootstrap:managed-mac -- --target-host/);
});

test('managed Tart guests prefer a verified local host gateway over DERP', () => {
  assert.match(macDeployScript, /RUNNING_INSIDE_TART_GUEST.*== "1"/);
  assert.match(macDeployScript, /route -n get default/);
  assert.match(macDeployScript, /registry_host_keys=.*ssh-keyscan/);
  assert.match(macDeployScript, /gateway_host_keys=.*ssh-keyscan/);
  assert.match(macDeployScript, /registry_host_keys.*==.*gateway_host_keys/);
  assert.match(macDeployScript, /gateway_tailscale_dns/);
  assert.match(macDeployScript, /gateway_tailscale_dns.*==.*host_endpoint/);
  assert.match(macDeployScript, /Using verified Tart host gateway/);
  assert.match(macDeployScript, /export RSYNC_RSH=/);
});

test('full managed rollout never reuses a stale bundle when app inputs changed', () => {
  assert.match(
    deployScript,
    /const canReuseBundleWithoutPatch =[\s\S]*?managedRolloutChangedFiles\.length === 0/
  );
  assert.match(
    deployScript,
    /const managedBundle = canReuseBundleWithoutPatch[\s\S]*?packageManagedMacBundle/
  );
  assert.doesNotMatch(
    deployScript,
    /const managedBundle =\s*reusedBundle \?\?\s*\(await packageManagedMacBundle/
  );
});

test('pre-signed full mac bundles can bootstrap a legacy managed supervisor atomically', () => {
  const recoveryGuards = macDeployScript.match(
    /launch_agent\.returncode == 0 and \(delta_unpacked_runtime_only or not sign_staged_app\)/g
  );
  assert.equal(recoveryGuards?.length, 2);
  assert.match(macDeployScript, /'pre-signed full bundle'/);
  assert.match(
    macDeployScript,
    /recover_unhealthy_supervisor_with_staged_app\([\s\S]*?install_staged_app_for_supervised_promotion/
  );
  assert.match(macDeployScript, /restore_supervised_canonical_app/);
});

test('supervisor canonical staging uses APFS clone-copy with bundle-aware fallback', () => {
  const supervisorSource = fs.readFileSync(
    path.join(
      repoRoot,
      'packages/desktop-app/api/src/services/deploy/runtime-generation-supervisor.ts'
    ),
    'utf8'
  );
  assert.match(supervisorSource, /runProcess\(cpPath, \['-cR', sourcePath, tempPath\]/);
  assert.match(supervisorSource, /runProcess\('\/usr\/bin\/ditto', \[sourcePath, tempPath\]/);
  assert.doesNotMatch(supervisorSource, /--cloned/);
});

test('managed watchdog does not kill a LaunchAgent that launchd already scheduled to spawn', () => {
  const guardedStates = macDeployScript.match(/running\|xpcproxy\|"spawn scheduled"/g);
  assert.equal(guardedStates?.length, 2);
  assert.doesNotMatch(
    macDeployScript,
    /if \[ "\$service_state" != "running" \] && \[ "\$service_state" != "xpcproxy" \]/
  );
});

test('managed rollout never removes the packaged app from a Tart guest when process probing is restricted', () => {
  const deploySource = fs.readFileSync(
    path.join(repoRoot, 'packages/desktop-app/scripts/deploy.js'),
    'utf8'
  );
  const guestAgentGuard = deploySource.indexOf(
    'tartGuestAgentPaths.some(agentPath => fs.existsSync(agentPath))'
  );
  const physicalCleanup = deploySource.indexOf(
    'fs.rmSync(appPath, { recursive: true, force: true })'
  );
  assert.ok(guestAgentGuard >= 0, 'Tart guest agent file guard must exist');
  assert.ok(
    guestAgentGuard < physicalCleanup,
    'Tart guest detection must run before physical app cleanup'
  );
  const shellGuestGuard = macDeployScript.indexOf(
    '[[ -x /opt/homebrew/bin/tart-guest-agent || -x /usr/local/bin/tart-guest-agent ]]'
  );
  const shellPhysicalCleanup = macDeployScript.indexOf(
    'rm -rf "/Applications/Aglit AI.app" "$home_app"'
  );
  assert.ok(shellGuestGuard >= 0, 'shell deploy must detect Tart guest agent files');
  assert.ok(
    shellGuestGuard < shellPhysicalCleanup,
    'shell Tart guest detection must run before physical app cleanup'
  );
});

test('windows directory baselines are archived before host-to-guest transfer', () => {
  assert.match(
    windowsInstallScript,
    /if \(\$hostSourceIsDirectory\) \{[\s\S]*tar\.exe -cf \$generatedHostArchive -C \$HostSource \.[\s\S]*\$HostSource = \$generatedHostArchive[\s\S]*\$hostSourceIsDirectory = \$false/
  );
  assert.match(
    windowsInstallScript,
    /Copy-AppArtifactToGuest[\s\S]*finally \{[\s\S]*Remove-Item -LiteralPath \$generatedHostArchive/
  );
});

test('windows full baseline recovery repairs native runtime packages from a peer install', () => {
  assert.match(
    windowsInstallScript,
    /\$peerRuntimeRepairApplied = Repair-ManagedWindowsRuntimeBaselineFromPeerInstall[\s\S]*Copy-WindowsElectronRuntimePackagesToRootNodeModules[\s\S]*Ensure-WindowsElectronRuntimeNodeModules/
  );
  assert.match(
    windowsInstallScript,
    /\$sourcePackageJson = Join-Path \$sourceUnpackedRoot 'package\.json'[\s\S]*Copy-Item -LiteralPath \$sourcePackageJson -Destination \$targetPackageJson -Force/
  );
});

test('windows runtime mirror promotes the HTTP-capable workspace SDK into the unpacked root', () => {
  assert.match(
    windowsInstallScript,
    /\$runtimePackages = @\([\s\S]*'@aglit-ai\\sdk'[\s\S]*'@aglit-ai\\types'/
  );
  assert.match(
    windowsInstallScript,
    /\$localHttpClientPath = Join-Path \$targetNodeModules '@aglit-ai\\sdk\\dist\\local-http-client\.js'[\s\S]*throw "Managed Windows root SDK is missing localhost HTTP transport/
  );
});

test('mac runtime-only payload remains a delta and restores the Developer ID bundle seal', () => {
  assert.match(
    deployScript,
    /patchMode: 'unpacked-runtime-only',[\s\S]*extraArgs: \[[\s\S]*'--unpacked-runtime-only',[\s\S]*'--sign-identity',[\s\S]*MANAGED_MAC_TCC_SIGN_IDENTITY/
  );
  assert.match(
    deployScript,
    /if \(macPayload\?\.patchMode === 'unpacked-runtime-only'\) \{\s*return payloadsByPlatform;/
  );
  assert.doesNotMatch(
    deployScript,
    /Prepared managed macOS fast payload[\s\S]{0,300}\(patched full app\)/
  );
  assert.match(
    macDeployScript,
    /DELTA_UNPACKED_RUNTIME_ONLY[\s\S]*SIGN_STAGED_APP[\s\S]*Managed macOS runtime-only deploys must re-sign the staged bundle for stable TCC identity/
  );
  const runtimeDeltaSignCommands = macDeployScript.match(
    /codesign --force --keychain "\$signing_keychain" --sign \{q\(sign_identity\)\} \{q\(stage_app\)\}[\s\S]*?codesign --verify --deep --strict/g
  );
  assert.equal(runtimeDeltaSignCommands?.length, 2);
  assert.doesNotMatch(
    macDeployScript,
    /codesign --force --deep --sign \{q\(sign_identity\)\} \{q\(stage_app\)\}/
  );
  const executableDirCleanup = macDeployScript.match(
    /Contents', 'MacOS'\)\)\} -mindepth 1 -maxdepth 1 ! -name 'Aglit AI' -exec rm -rf/g
  );
  assert.equal(executableDirCleanup?.length, 2);
  const libvipsBackupCleanup = macDeployScript.match(
    /-name 'Frameworks\.libvips-bak-\*' -exec rm -rf/g
  );
  assert.equal(libvipsBackupCleanup?.length, 2);
  const keychainUnlocks = macDeployScript.match(
    /security unlock-keychain -p "\$\{\{AGLIT_MANAGED_SIGNING_KEYCHAIN_PASSWORD:-admin\}\}" "\$signing_keychain"/g
  );
  assert.equal(keychainUnlocks?.length, 2);
});

test('mac delta stages from a complete canonical bundle without stopping the live supervisor', () => {
  const stagedPatchDefinitions = macDeployScript.match(
    /def patch_guest_staged_app\(vm_name, app_path, http_port, deploy_id\):/g
  );
  assert.equal(stagedPatchDefinitions?.length, 2);
  const completeBundleStages = macDeployScript.match(
    /\/bin\/cp -cR \{q\(target_app\)\} \{q\(stage_app_path\)\}/g
  );
  assert.equal(completeBundleStages?.length, 2);
  const stagedPatchBodies = macDeployScript.match(
    /def patch_guest_staged_app[\s\S]*?(?=\ndef finalize_guest_asar_patch)/g
  );
  assert.equal(stagedPatchBodies?.length, 2);
  for (const body of stagedPatchBodies) {
    assert.doesNotMatch(body, /launchctl bootout|terminate_matching_processes/);
    assert.match(
      body,
      /cp -cR \"\$target_unpacked_subtree\" \"\$plain_runtime_parent\/dist-electron\" 2>\/dev\/null \|\| cp -R/
    );
  }
});

test('successful promotion restarts a changed supervisor so controller fixes go live', () => {
  assert.match(macDeployScript, /"promotionResponseRecovered": True/);
  assert.match(macDeployScript, /snapshot\.get\("activeGenerationId"\) == requested_id/);
  const prePromotionSupervisorVersionChecks = macDeployScript.match(
    /supervisor_fingerprint_changed = bool\(pre_promotion_handoff\.get\('updateRequired'\)\)/g
  );
  assert.equal(prePromotionSupervisorVersionChecks?.length, 2);
  const postPromotionSections = macDeployScript.match(
    /result = promote_supervised_generation\([\s\S]*?supervised_promote_attempted = False/g
  );
  assert.equal(postPromotionSections?.length, 2);
  for (const section of postPromotionSections) {
    assert.match(section, /preflight_managed_supervisor_handoff\(/);
    assert.match(
      section,
      /get\('activeGeneration'\)[\s\S]*get\('appPath'\)[\s\S]*or \(\(result or \{\}\)\.get\('generation'\)/
    );
    assert.match(
      section,
      /if not generation_app_path:[\s\S]*supervisor_status\(vm_name, supervisor_port\)[\s\S]*get\('generations'\)/
    );
    const changedSupervisorBranch = section.slice(
      section.indexOf("if handoff.get('updateRequired'):")
    );
    assert.match(
      changedSupervisorBranch,
      /set_managed_supervisor_app_path\(vm_name, generation_app_path\)/
    );
    assert.match(
      changedSupervisorBranch,
      /supervisor code changed; restarting the LaunchAgent so the promoted/
    );
    assert.match(changedSupervisorBranch, /restart_supervisor\(vm_name, supervisor_port\)/);
    assert.match(
      changedSupervisorBranch,
      /verify_managed_supervisor_handoff\(\s*vm_name,\s*supervisor_port,\s*generation_id,\s*candidate_fingerprint,/
    );
    assert.match(
      section,
      /else:[\s\S]*supervisor build is unchanged; preserving the current supervisor process/
    );
  }
  const bootstrapRecoverySections = macDeployScript.match(
    /if supervisor_lacks_safe_promotion:[\s\S]*?except Exception as handoff_error:[\s\S]*?safe-promotion supervisor bootstrap failed and was rolled back/g
  );
  assert.equal(bootstrapRecoverySections?.length, 2);
  for (const section of bootstrapRecoverySections) {
    assert.match(
      section,
      /except Exception as handoff_error:[\s\S]*set_managed_supervisor_app_path\(vm_name, previous_supervisor_app\)[\s\S]*reload_managed_supervisor_launch_agent\(vm_name\)[\s\S]*verify_managed_supervisor_handoff/
    );
  }
});

test('supervisor status falls back directly to Tart when guest SSH is saturated', () => {
  const statusDefinitions = macDeployScript.match(
    /def supervisor_status[\s\S]*?(?=\ndef supervisor_available)/g
  );
  assert.equal(statusDefinitions?.length, 2);
  for (const definition of statusDefinitions) {
    assert.match(definition, /allow_tart_fallback=True/);
    assert.doesNotMatch(definition, /allow_tart_fallback=False/);
  }

  const supervisorDefinitions = macDeployScript.match(
    /def supervisor_python[\s\S]*?(?=\ndef guest_deploy_lock_dir)/g
  );
  assert.equal(supervisorDefinitions?.length, 2);
  for (const definition of supervisorDefinitions) {
    assert.match(
      definition,
      /\[tart, 'exec', vm_name, 'python3', '-c', runner, encoded_script, \*argv\]/
    );
    assert.doesNotMatch(definition, /return tart_python\(/);
  }
});

test('unhealthy supervisor probes are concise and bounded before canonical recovery', () => {
  const availabilityDefinitions = macDeployScript.match(
    /def supervisor_available[\s\S]*?(?=\ndef assert_no_aglit_tcc_policy_rows)/g
  );
  assert.equal(availabilityDefinitions?.length, 2);
  for (const definition of availabilityDefinitions) {
    assert.match(definition, /max_attempts = 2 if wait_seconds is not None and wait_seconds <= 8/);
    assert.match(definition, /attempts >= max_attempts/);
    assert.match(definition, /time\.sleep\(min\(3, max\(0, deadline - time\.time\(\)\)\)\)/);
  }

  const supervisorDefinitions = macDeployScript.match(
    /def supervisor_python[\s\S]*?(?=\ndef guest_deploy_lock_dir)/g
  );
  assert.equal(supervisorDefinitions?.length, 2);
  for (const definition of supervisorDefinitions) {
    assert.match(definition, /probe_detail\[:300\]/);
    assert.doesNotMatch(definition, /direct supervisor ssh probe failed[^\n]*\{exc\}/);
  }
});

test('managed supervisor handoff falls back to Tart when guest SSH is saturated', () => {
  const operationDefinitions = [
    ...(macDeployScript.match(
      /def promote_supervised_generation[\s\S]*?(?=\ndef recovered_canonical_generation_is_ready)/g
    ) || []),
    ...(macDeployScript.match(
      /def preflight_managed_supervisor_handoff[\s\S]*?(?=\ndef reload_managed_supervisor_launch_agent)/g
    ) || []),
  ];
  assert.equal(operationDefinitions.length, 4);
  const operationSource = operationDefinitions.join('\n');
  assert.match(operationSource, /def promote_supervised_generation/);
  assert.match(operationSource, /def preflight_managed_supervisor_handoff/);
  for (const definition of operationDefinitions) {
    assert.match(definition, /allow_tart_fallback=True/);
    assert.doesNotMatch(definition, /allow_tart_fallback=False/);
  }
});

test('managed supervisor handoff verifies the exact healthy active generation', () => {
  const verifications = macDeployScript.match(
    /def verify_managed_supervisor_handoff[\s\S]*?(?=\ndef supervisor_supports_safe_promotion)/g
  );
  assert.equal(verifications?.length, 2);
  for (const verification of verifications) {
    assert.match(verification, /active_generation_id == expected_active_id/);
    assert.match(verification, /health\.get\('mainOk'\) is True/);
    assert.match(verification, /health\.get\('remoteOk'\) is True/);
    assert.match(verification, /reported_fingerprint == expected_fingerprint/);
    assert.doesNotMatch(verification, /\n\s+active_generation_id\n/);
  }
});

test('post-commit transport failure recovers only the requested promoted generation', () => {
  const recoveries = macDeployScript.match(
    /if supervised_promote_attempted:[\s\S]*?(?=\n\s+if recovered_canonical_generation_is_ready\()/g
  );
  assert.equal(recoveries?.length, 2);
  for (const recovery of recoveries) {
    assert.match(recovery, /verify_managed_supervisor_handoff\([\s\S]*requested_generation_id/);
    assert.match(recovery, /expected_promoted_supervisor_fingerprint/);
    assert.match(recovery, /supervisor_supports_safe_promotion/);
    assert.match(recovery, /wait_for_public_alias_health\([\s\S]*requested_generation_id/);
    assert.match(recovery, /results\.append\(/);
    assert.match(recovery, /continue/);
    assert.doesNotMatch(recovery, /stdout_text/);
  }
});

test('managed guest shell is SSH-first with Tart fallback', () => {
  const shellDefinitions = macDeployScript.match(
    /def tart_shell[\s\S]*?(?=\ndef guest_path_exists)/g
  );
  assert.equal(shellDefinitions?.length, 2);
  for (const definition of shellDefinitions) {
    assert.match(definition, /ssh_target = guest_supervisor_ssh_targets\.get/);
    assert.match(definition, /encoded_command = base64\.b64encode/);
    assert.match(definition, /subprocess\.run\(\[\"\/bin\/sh\", \"-lc\", command\]/);
    assert.match(definition, /falling back to tart exec/);
    assert.match(definition, /tart, 'ip', vm_name/);
    assert.match(definition, /\[tart, 'exec'\]/);
    assert.match(definition, /tart_exec_args.extend\(\[vm_name/);
  }
});

test('managed guest Python uses the SSH-first guest shell fallback', () => {
  const pythonDefinitions = macDeployScript.match(
    /def tart_python[\s\S]*?(?=\nguest_supervisor_ssh_targets)/g
  );
  assert.equal(pythonDefinitions?.length, 2);
  for (const definition of pythonDefinitions) {
    assert.match(definition, /managed_secrets=False/);
    assert.match(definition, /secret_env=None/);
    assert.match(definition, /'1' if managed_secrets or secret_env else '0'/);
    assert.match(definition, /managed_secret_preamble_bytes\(secret_env\)/);
    assert.match(definition, /return tart_shell\(/);
    assert.doesNotMatch(definition, /\[tart, 'exec', vm_name, 'python3'/);
  }
});

test('managed mac deploy transports all sensitive payloads outside argv', () => {
  const hostRuntimeCommand = macDeployScript.match(/host_env_cmd="\$\([\s\S]*?\n  \)"/)?.[0];
  const hostFanoutCommand = macDeployScript.match(/remote_env_cmd="\$\([\s\S]*?\n\)"/)?.[0];
  assert.ok(hostRuntimeCommand);
  assert.ok(hostFanoutCommand);
  for (const command of [hostRuntimeCommand, hostFanoutCommand]) {
    assert.doesNotMatch(command, /AGLIT_REMOTE_WORKER_IDENTITY_PUBLIC_KEY=%q/);
    assert.doesNotMatch(command, /AGLIT_CLOUDFLARE_TURN_KEY_ID=%q/);
    assert.doesNotMatch(command, /AGLIT_CLOUDFLARE_TURN_KEY_API_TOKEN=%q/);
    assert.doesNotMatch(command, /HOST_RUNTIME_TARGETS_B64=%q/);
    assert.doesNotMatch(command, /HOST_FANOUT_GUEST_TARGETS_B64=%q/);
    assert.match(command, /PYTHON_STDIN_ENV_BOOTSTRAP/);
  }

  assert.match(
    macDeployScript,
    /python3 -c "\$PYTHON_FD_ENV_BOOTSTRAP" 3< <\(HOST_RUNTIME_TARGETS_B64="\$HOST_TARGETS_B64" emit_managed_secret_env_preamble\)/
  );
  assert.match(
    macDeployScript,
    /python3 -c "\$PYTHON_FD_ENV_BOOTSTRAP" 3< <\(HOST_FANOUT_GUEST_TARGETS_B64="\$GUEST_TARGETS_B64" emit_managed_secret_env_preamble\)/
  );
  assert.match(
    macDeployScript,
    /emit_managed_secret_env_preamble[\s\S]*cat <<'PY'[\s\S]*ssh "\$TAILSCALE_HOST" "\$host_env_cmd"/
  );
  assert.match(
    macDeployScript,
    /HOST_FANOUT_GUEST_TARGETS_B64="\$GUEST_TARGETS_B64" emit_managed_secret_env_preamble[\s\S]*cat <<'PY'[\s\S]*ssh "\$TAILSCALE_HOST" "\$remote_env_cmd"/
  );

  const identitySeeders = macDeployScript.match(
    /def seed_guest_device_identity[\s\S]*?(?=\ndef seed_guest_managed_accounts)/g
  );
  const accountSeeders = macDeployScript.match(
    /def seed_guest_managed_accounts[\s\S]*?(?=\ndef remove_guest_duplicate_apps)/g
  );
  assert.equal(identitySeeders?.length, 2);
  assert.equal(accountSeeders?.length, 2);
  for (const seeder of identitySeeders) {
    assert.match(seeder, /secret_env=\{'AGLIT_MANAGED_DEVICE_PRIVATE_KEY_B64': private_key_b64\}/);
    assert.doesNotMatch(seeder, /\[app_support_name, private_key_b64\]/);
  }
  for (const seeder of accountSeeders) {
    assert.match(seeder, /secret_env=\{'AGLIT_MANAGED_ACCOUNT_CREDENTIALS_B64': accounts_b64\}/);
    assert.doesNotMatch(seeder, /\[app_support_name, device_id, accounts_b64\]/);
  }

  const guestInstallers = macDeployScript.match(
    /def install_guest_managed_launch_agent[\s\S]*?(?=\ndef stop_guest_processes)/g
  );
  assert.equal(guestInstallers?.length, 2);
  for (const installer of guestInstallers) {
    assert.match(installer, /IFS= read -r managed_secret_env_b64/);
    assert.match(installer, /input_bytes=managed_secret_preamble_bytes\(\)/);
    assert.doesNotMatch(
      installer,
      /q\(os\.environ\.get\('AGLIT_(?:REMOTE_WORKER_IDENTITY_PUBLIC_KEY|CLOUDFLARE_TURN_KEY_(?:ID|API_TOKEN))'/
    );
  }
});

test('managed deploy secret consumers keep sentinel values out of live argv', async () => {
  const workerSecret = 'worker-identity-argv-sentinel';
  const turnKeyId = 'turn-key-id-argv-sentinel';
  const turnToken = 'turn-token-argv-sentinel';
  const guestTargets = 'guest-targets-argv-sentinel';
  const deviceIdentity = 'device-identity-argv-sentinel';
  const accountCredentials = 'account-credentials-argv-sentinel';
  const sentinels = [
    workerSecret,
    turnKeyId,
    turnToken,
    guestTargets,
    deviceIdentity,
    accountCredentials,
  ];
  const preamble = Buffer.from(
    JSON.stringify({
      AGLIT_REMOTE_WORKER_IDENTITY_PUBLIC_KEY: workerSecret,
      AGLIT_CLOUDFLARE_TURN_KEY_ID: turnKeyId,
      AGLIT_CLOUDFLARE_TURN_KEY_API_TOKEN: turnToken,
      HOST_FANOUT_GUEST_TARGETS_B64: guestTargets,
      AGLIT_MANAGED_DEVICE_PRIVATE_KEY_B64: deviceIdentity,
      AGLIT_MANAGED_ACCOUNT_CREDENTIALS_B64: accountCredentials,
    })
  ).toString('base64');
  const source = [
    'import os,sys,time',
    'assert os.environ["AGLIT_REMOTE_WORKER_IDENTITY_PUBLIC_KEY"] == "worker-identity-argv-sentinel"',
    'assert os.environ["AGLIT_CLOUDFLARE_TURN_KEY_ID"] == "turn-key-id-argv-sentinel"',
    'assert os.environ["AGLIT_CLOUDFLARE_TURN_KEY_API_TOKEN"] == "turn-token-argv-sentinel"',
    'assert os.environ["HOST_FANOUT_GUEST_TARGETS_B64"] == "guest-targets-argv-sentinel"',
    'assert os.environ["AGLIT_MANAGED_DEVICE_PRIVATE_KEY_B64"] == "device-identity-argv-sentinel"',
    'assert os.environ["AGLIT_MANAGED_ACCOUNT_CREDENTIALS_B64"] == "account-credentials-argv-sentinel"',
    'print("READY", flush=True)',
    'time.sleep(30)',
  ].join(';');
  const fdBootstrap = macDeployScript.match(/^PYTHON_FD_ENV_BOOTSTRAP='([^']+)'$/m)?.[1];
  const stdinBootstrap = macDeployScript.match(/^PYTHON_STDIN_ENV_BOOTSTRAP='([^']+)'$/m)?.[1];
  assert.ok(fdBootstrap);
  assert.ok(stdinBootstrap);

  const waitForReady = child =>
    new Promise((resolve, reject) => {
      let stderr = '';
      child.stderr.on('data', chunk => {
        stderr += chunk.toString();
      });
      const timeout = setTimeout(
        () => reject(new Error(`secret consumer did not become ready: ${stderr}`)),
        5000
      );
      child.once('error', reject);
      child.once('exit', code => {
        if (code !== null && code !== 0) {
          clearTimeout(timeout);
          reject(new Error(`secret consumer exited ${code}: ${stderr}`));
        }
      });
      child.stdout.once('data', chunk => {
        clearTimeout(timeout);
        assert.match(chunk.toString(), /READY/);
        resolve();
      });
    });
  const assertArgvIsClean = child => {
    const command = execFileSync('ps', ['-ww', '-p', String(child.pid), '-o', 'command='], {
      encoding: 'utf8',
    });
    for (const sentinel of sentinels) {
      assert.doesNotMatch(command, new RegExp(sentinel));
    }
  };

  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-secret-argv-'));
  const secretPath = path.join(tempRoot, 'deploy-secrets');
  fs.writeFileSync(secretPath, `${preamble}\n`, { mode: 0o600 });
  const secretFd = fs.openSync(secretPath, 'r');
  const localConsumer = spawn('python3', ['-c', fdBootstrap], {
    stdio: ['pipe', 'pipe', 'pipe', secretFd],
  });
  localConsumer.stdin.end(source);
  try {
    await waitForReady(localConsumer);
    assertArgvIsClean(localConsumer);
  } finally {
    localConsumer.kill('SIGTERM');
    fs.closeSync(secretFd);
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }

  const remoteConsumer = spawn('python3', ['-c', stdinBootstrap], {
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  remoteConsumer.stdin.end(`${preamble}\n${source}`);
  try {
    await waitForReady(remoteConsumer);
    assertArgvIsClean(remoteConsumer);
  } finally {
    remoteConsumer.kill('SIGTERM');
  }
});

test('post-deploy guest verification uses SSH before Tart control transport', () => {
  const helper = macDeployScript.match(/run_managed_guest_shell\(\) \{[\s\S]*?\n\}/)?.[0];
  assert.ok(helper, 'managed guest shell helper must exist');
  assert.match(helper, /ssh -o BatchMode=yes/);
  assert.match(helper, /tart exec \$quoted_vm/);

  const verification = macDeployScript.match(
    /verify_managed_guest_anywhere_access\(\) \{[\s\S]*?\n\}/
  )?.[0];
  assert.ok(verification, 'managed guest Anywhere Access verification must exist');
  assert.match(verification, /run_managed_guest_shell "\$vm_name" "\$guest_dns"/);
  assert.doesNotMatch(verification, /run_host_shell .*tart exec/);
});

test('post-deploy readiness accepts healthy stable alias when guest shell is saturated', () => {
  const readiness = macDeployScript.match(
    /verify_managed_guest_anywhere_access\(\)[\s\S]*?(?=\nrun_host_shell ")/
  )?.[0];
  assert.ok(readiness);
  assert.match(readiness, /if check_external_alias; then/);
  assert.match(readiness, /guest-shell ownership probe was unavailable/);
  assert.ok(
    readiness.indexOf('if check_external_alias; then') > readiness.indexOf('if check_status; then')
  );
});

test('managed supervisor watchdog only restores LaunchAgent registration', () => {
  const watchdogDefinitions = macDeployScript.match(
    /cat > "\$watchdog_script" <<'WATCHDOG'[\s\S]*?\nWATCHDOG/g
  );
  assert.equal(watchdogDefinitions?.length, 2);
  for (const definition of watchdogDefinitions) {
    assert.match(definition, /launchctl enable/);
    assert.match(definition, /launchctl bootstrap/);
    assert.doesNotMatch(definition, /\/health|\/__aglit\/deploy\/status/);
    assert.doesNotMatch(definition, /curl|kickstart -k|failure_count/);
  }
});

test('managed supervisor never blocks its listener with periodic process-tree reprioritization', () => {
  const supervisorSource = fs.readFileSync(
    path.join(
      repoRoot,
      'packages/desktop-app/api/src/services/deploy/runtime-generation-supervisor.ts'
    ),
    'utf8'
  );
  assert.doesNotMatch(supervisorSource, /MANAGED_GENERATION_PRIORITY_REFRESH_MS/);
  assert.doesNotMatch(supervisorSource, /managedGenerationPriorityTimer/);
  assert.doesNotMatch(supervisorSource, /enforceManagedGenerationPriority/);
  assert.doesNotMatch(supervisorSource, /spawnSync\([^\n]*renice/);
});

test('successful managed promotion refreshes watchdog without restarting the supervisor', () => {
  const refreshCalls = macDeployScript.match(
    /install_guest_managed_launch_agent\([\s\S]*?preserve_running_supervisor=True,[\s\S]*?\)/g
  );
  assert.equal(refreshCalls?.length, 2);
  const preserveGuards = macDeployScript.match(
    /if \[ \{q\('1' if preserve_running_supervisor else '0'\)\} = "1" \]; then\n  exit 0\nfi/g
  );
  assert.equal(preserveGuards?.length, 2);
  const preservedSupervisorAssertions = macDeployScript.match(
    /if not preserve_running_supervisor:\n        assert_guest_managed_launch_agent\(vm_name\)/g
  );
  assert.equal(preservedSupervisorAssertions?.length, 2);
});

test('runtime-only rollout prunes only transient paths and refuses unsafe low-disk staging', () => {
  const pruneDefinitions = macDeployScript.match(
    /def prune_guest_deploy_cache[\s\S]*?(?=\ndef sync_host_app_to_guest)/g
  );
  assert.equal(pruneDefinitions?.length, 2);
  for (const definition of pruneDefinitions) {
    assert.doesNotMatch(definition, /if delta_unpacked_runtime_only:\s*(?:#[^\n]*\n\s*)+return/);
    assert.match(definition, /find "\$deploy_root" -maxdepth 1 -type d/);
    assert.doesNotMatch(definition, /generations_keep/);
    assert.doesNotMatch(definition, /find "\$deploy_root\/generations"/);
    assert.doesNotMatch(definition, /rm -rf "\$generation_dir"/);
  }
  const lowDiskRecovery = macDeployScript.match(
    /required_free_kib = \([\s\S]*?guest_runtime_delta_min_free_kib[\s\S]*?delta_unpacked_runtime_only[\s\S]*?guest_full_bundle_min_free_kib[\s\S]*?if free_kib < required_free_kib:\s*print\([\s\S]*?immutable generations are retained/g
  );
  assert.equal(lowDiskRecovery?.length, 2);
  const lowDiskGuards = macDeployScript.match(
    /if free_kib < required_free_kib:\s*raise RuntimeError\([\s\S]*?refusing to create a candidate stage/g
  );
  assert.equal(lowDiskGuards?.length, 2);
  assert.equal(
    macDeployScript.match(/guest_runtime_delta_min_free_kib = 4 \* 1024 \* 1024/g)?.length,
    2
  );
  assert.doesNotMatch(
    macDeployScript,
    /guest free space is low[\s\S]{0,200}continuing with supervised staged promotion/
  );
});

test('scheduled deploy cleanup never traverses immutable runtime generations', () => {
  const scheduledPruneDefinitions = macDeployScript.match(
    /def schedule_guest_deploy_cache_prune[\s\S]*?(?=\ndef sync_host_app_to_guest)/g
  );
  assert.equal(scheduledPruneDefinitions?.length, 2);
  for (const definition of scheduledPruneDefinitions) {
    assert.doesNotMatch(definition, /find "\$deploy_root\/generations"/);
    const pathGuard = definition.match(/path_is_running\(\) \{\{[\s\S]*?\n\}\}/)?.[0] || '';
    assert.match(pathGuard, /printf '%s' "\$1\/"/);
    assert.match(pathGuard, /pgrep -f "\$escaped_path"/);
    assert.doesNotMatch(pathGuard, /Aglit AI\.app\/Contents\/MacOS\/Aglit AI/);
  }
});

test('runtime-only desktop rollout preserves only a healthy source-matching host iOS bridge', () => {
  assert.match(
    macDeployScript,
    /bridge_runtime_fingerprint="\$\(cat "\$bridge" "\$watchdog" "\$reliability" "\$appium_client" "\$appium_backend" \| shasum -a 256/
  );
  assert.match(
    macDeployScript,
    /if \[\[ "\$DELTA_UNPACKED_RUNTIME_ONLY" == "1" \]\]; then[\s\S]*existing_bridge_url[\s\S]*installed_bridge_fingerprint_check[\s\S]*matches source fingerprint[\s\S]*preserving them during desktop runtime-only rollout/
  );
  assert.match(
    macDeployScript,
    /Host iOS bridge or tunneld is missing, unhealthy, or stale; continuing desktop runtime-only rollout without refreshing the physical-iPhone toolchain/
  );
  assert.match(
    macDeployScript,
    /local tunneld_check="nc -z '\$tunneld_host' '\$tunneld_port' >\/dev\/null 2>&1"/
  );
  assert.doesNotMatch(
    macDeployScript,
    /local tunneld_check="launchctl print 'system\/\$tunneld_label'/
  );
});

test('runtime-only rollout can recover a loaded but unhealthy canonical supervisor', () => {
  const preflights = macDeployScript.match(
    /def ensure_guest_managed_supervisor_preflight[\s\S]*?(?=\ndef repair_guest_managed_launch_agent)/g
  );
  assert.equal(preflights?.length, 2);
  for (const preflight of preflights) {
    assert.match(
      preflight,
      /launch_agent\.returncode == 0 and \(delta_unpacked_runtime_only or not sign_staged_app\)/
    );
    assert.match(preflight, /return False/);
  }
  const recoveries = macDeployScript.match(
    /def recover_unhealthy_supervisor_with_staged_app[\s\S]*?(?=\ndef install_staged_app_for_supervised_promotion)/g
  );
  assert.equal(recoveries?.length, 2);
  for (const recovery of recoveries) {
    assert.match(recovery, /install_staged_app_for_supervised_promotion/);
    assert.match(recovery, /launchctl bootstrap/);
    assert.match(recovery, /\/Applications\/\[A\]glit AI\.app/);
    assert.match(recovery, /\.aglit-deploys\/generations\/\.\*\/\[A\]glit AI\.app/);
    assert.doesNotMatch(recovery, /pkill -(?:TERM|KILL) -f '\/Applications\/Aglit AI\.app/);
    assert.match(recovery, /supervisor_available\(vm_name, remote_port, wait_seconds=120\)/);
  }
  const canonicalBundleInstalls = macDeployScript.match(
    /renameatx_np\([\s\S]*?os\.fsencode\(stage_app\)[\s\S]*?os\.fsencode\(target_app\)[\s\S]*?RENAME_SWAP[\s\S]*?os\.replace\(stage_app, backup_app\)/g
  );
  assert.equal(canonicalBundleInstalls?.length, 2);
  const postStageRecoveryChecks = macDeployScript.match(
    /if supervisor_recovery_required or not supervisor_available\(\s*vm_name, supervisor_port, wait_seconds=8\s*\):/g
  );
  assert.equal(postStageRecoveryChecks?.length, 2);
  const canonicalRecoveryBases = macDeployScript.match(
    /if supervisor_recovery_required:[\s\S]*?basing runtime delta recovery on the canonical signed app because/g
  );
  assert.equal(canonicalRecoveryBases?.length, 2);
  const promotedRecoveryCandidates = macDeployScript.match(
    /candidate_app_path = target_app if supervised_canonical_replaced else stage_app/g
  );
  assert.equal(promotedRecoveryCandidates?.length, 2);
  assert.doesNotMatch(
    macDeployScript,
    /preflight_managed_supervisor_handoff\(\s*vm_name, stage_app, supervisor_port/
  );
});

test('supervisor handoff preflight is deterministic and defers launch verification to canonical handoff', () => {
  const preflights = macDeployScript.match(
    /def preflight_managed_supervisor_handoff\(vm_name, candidate_app_path, remote_port, expected_active_id\):[\s\S]*?(?=\ndef reload_managed_supervisor_launch_agent)/g
  );
  assert.equal(preflights?.length, 2);
  for (const preflight of preflights) {
    assert.match(
      preflight,
      /current_build\['supervisorFingerprint'\] == candidate_build\['supervisorFingerprint'\]/
    );
    assert.match(preflight, /perform the one real launch from the canonical path/);
    assert.doesNotMatch(preflight, /managed-supervisor-candidate/);
    assert.doesNotMatch(preflight, /runtime-supervisor-standby/);
  }
});

test('managed mac rollout upgrades changed supervisor only to bootstrap safe promotion', () => {
  assert.match(macDeployScript, /capabilities\.get\('mcpCanaryVerifyTimeoutMs'\) or 0\) >= 120000/);
  assert.doesNotMatch(macDeployScript, /capabilities\.get\('preservesProviderOwnedRuntimeTrees'\)/);
  const fingerprintPreflights = macDeployScript.match(
    /pre_promotion_handoff = preflight_managed_supervisor_handoff\([\s\S]*?supervisor_fingerprint_changed = bool\(pre_promotion_handoff\.get\('updateRequired'\)\)/g
  );
  assert.equal(fingerprintPreflights?.length, 2);

  const guardedPromotions = macDeployScript.match(
    /if supervisor_lacks_safe_promotion:[\s\S]*?if not supervisor_fingerprint_changed:[\s\S]*?handoff_status = verify_managed_supervisor_handoff\([\s\S]*?if not supervisor_supports_safe_promotion\([\s\S]*?status=handoff_status[\s\S]*?\):/g
  );
  assert.equal(guardedPromotions?.length, 2);
  assert.doesNotMatch(
    macDeployScript,
    /if supervisor_fingerprint_changed or supervisor_lacks_safe_promotion:/
  );
  for (const promotion of guardedPromotions) {
    assert.match(promotion, /install_staged_app_for_supervised_promotion/);
    assert.match(promotion, /restore_supervised_canonical_app/);
    assert.match(promotion, /safe-promotion supervisor bootstrap failed and was rolled back/);
  }
  assert.match(
    macDeployScript,
    /def supervisor_supports_safe_promotion\(vm_name, remote_port, status=None\):/
  );
});

test('managed mac display preflight accepts only a fully healthy active publisher fallback', () => {
  const capturePreflights = macDeployScript.match(
    /def ensure_guest_display_capture_ready\(vm_name\):[\s\S]*?(?=\ndef tart_shell)/g
  );
  assert.equal(capturePreflights?.length, 2);
  for (const preflight of capturePreflights) {
    assert.match(
      preflight,
      /guest = next\(\(item for item in guest_targets if item\.get\('vmName'\) == vm_name\)/
    );
    assert.match(preflight, /guest\.get\('supervisorPort'\)/);
    assert.match(preflight, /active\.get\('desktopCaptureReady'\) is True/);
    assert.match(preflight, /publisher\.get\('alive'\) is True/);
    assert.match(preflight, /publisher\.get\('ready'\) is True/);
    assert.match(preflight, /health\.get\('mainOk'\) is True/);
    assert.match(preflight, /health\.get\('remoteOk'\) is True/);
    assert.match(preflight, /health\.get\('publicAliasOk'\) is True/);
    assert.match(preflight, /int\(health\.get\('publicAliasStatus'\) or 0\) == 200/);
    assert.match(preflight, /without restarting the Tart display surface/);
    const healthyPublisherSkip = preflight.indexOf('skipping command-line capture preflight');
    const commandLinePreflight = preflight.indexOf('assert_guest_display_capture_ready(vm_name)');
    assert.ok(healthyPublisherSkip >= 0);
    assert.ok(commandLinePreflight >= 0);
    assert.ok(healthyPublisherSkip < commandLinePreflight);
  }
});

test('managed mac Tart readiness bypasses guest SSH routing', () => {
  const readinessChecks = macDeployScript.match(
    /def ensure_vm_running\(vm_name\):[\s\S]*?(?=\ndef ensure_vm_display)/g
  );
  assert.equal(readinessChecks?.length, 2);
  for (const readiness of readinessChecks) {
    assert.match(readiness, /\[tart, 'exec', vm_name, '\/bin\/sh', '-lc', 'true'\]/);
    assert.match(readiness, /tart_shell\(vm_name, 'true'/);
    assert.match(readiness, /timeout=GUEST_METADATA_TIMEOUT_SECONDS/);
  }
});

test('managed mac canonical baseline probe retries transient guest shell failures', () => {
  const baselineProbes = macDeployScript.match(
    /def guest_target_app_exists\(vm_name, target_app\):[\s\S]*?(?=\ndef assert_guest_managed_launch_agent)/g
  );
  assert.equal(baselineProbes?.length, 2);
  for (const probe of baselineProbes) {
    assert.match(probe, /for attempt in range\(1, 4\):/);
    assert.match(probe, /timeout=15/);
    assert.match(probe, /if attempt < 3:/);
    assert.match(probe, /time\.sleep\(2\)/);
    assert.match(probe, /\[tart, 'exec', vm_name/);
    assert.match(probe, /read-only Tart fallback/);
    assert.match(probe, /after 3 direct attempts/);
  }
});

test('managed mac rollout skips a duplicate healthy build promotion', () => {
  const matchingBuildChecks = macDeployScript.match(
    /def matching_active_generation\(\):[\s\S]*?promotionSkippedMatchingBuild[\s\S]*?attempts = range\(1, 3\) if not success else \(\)/g
  );
  assert.equal(matchingBuildChecks?.length, 2);
  for (const check of matchingBuildChecks) {
    assert.match(check, /active\.get\("desktopCaptureReady"\) is not True/);
    assert.match(check, /main_health\.get\("generationId"\) != active_id/);
    assert.match(check, /remote_health\.get\("generationId"\) != active_id/);
    assert.match(check, /active_fingerprint != requested_fingerprint/);
  }

  const activeGenerationReuse = macDeployScript.match(
    /generation_id = \(result or \{\}\)\.get\('activeGenerationId'\) or generation_id/g
  );
  assert.equal(activeGenerationReuse?.length, 2);
});

test('uncertain canonical promotion verifies restarted supervisor before rollback', () => {
  const recoveryBranches = macDeployScript.match(
    /if supervised_promote_attempted:[\s\S]*?if recovered_canonical_generation_is_ready\([\s\S]*?if supervised_canonical_replaced:[\s\S]*?restore_supervised_canonical_app\(vm_name, target_app, backup_app\)/g
  );
  assert.equal(recoveryBranches?.length, 2);
  const boundedRecoveryWindows = macDeployScript.match(
    /def recovered_canonical_generation_is_ready\(vm_name, remote_port, target_app, staged_app, wait_seconds=180\):/g
  );
  assert.equal(boundedRecoveryWindows?.length, 2);
  for (const branch of recoveryBranches) {
    assert.ok(
      branch.indexOf('recovered_canonical_generation_is_ready') <
        branch.indexOf('restore_supervised_canonical_app'),
      'the new canonical build must be verified before any rollback restores the old app'
    );
  }
});

test('safe supervisor promotes the isolated stage without restarting the stable listener', () => {
  const zeroDowntimePromotions = macDeployScript.match(
    /promotion_app_path = stage_app[\s\S]*?if supervisor_lacks_safe_promotion:[\s\S]*?promotion_app_path = target_app[\s\S]*?supervised_promote_attempted = True[\s\S]*?result = promote_supervised_generation\(\s*vm_name,\s*promotion_app_path,/g
  );
  assert.equal(zeroDowntimePromotions?.length, 2);
  for (const promotion of zeroDowntimePromotions) {
    assert.match(promotion, /promotion_app_path = stage_app/);
    assert.doesNotMatch(
      promotion,
      /if supervisor_fingerprint_changed or supervisor_lacks_safe_promotion:/
    );
  }
  const generationPreservingHandoffPolicies = macDeployScript.match(
    /use the supervisor's durable\s+# generation-preserving restart contract to activate the new controller bytes\./g
  );
  assert.equal(generationPreservingHandoffPolicies?.length, 2);
});

test('canonical promotion never restarts an unchanged session-owning supervisor', () => {
  assert.doesNotMatch(macDeployScript, /relaunching from the canonical app/);
  const postPromotionSections = macDeployScript.match(
    /result = promote_supervised_generation\([\s\S]*?supervised_promote_attempted = False/g
  );
  assert.equal(postPromotionSections?.length, 2);
  for (const section of postPromotionSections) {
    const unchangedBranch = section.slice(section.lastIndexOf('else:'));
    assert.match(
      unchangedBranch,
      /supervisor build is unchanged; preserving the current supervisor process/
    );
    assert.doesNotMatch(unchangedBranch, /restart_supervisor\(vm_name, supervisor_port\)/);
  }
});

test('supervisor updates are keyed from the exact packaged process artifacts', () => {
  assert.match(
    buildInfoScript,
    /supervisorRuntimeFiles = \['electron\/main\.js', 'electron\/runtime-supervisor\.js'\]/
  );
  assert.match(
    buildInfoScript,
    /publisherRuntimeFiles = \[[\s\S]*persistent-desktop-publisher\.html[\s\S]*persistent-desktop-publisher-preload\.js[\s\S]*persistent-desktop-publisher-renderer\.js[\s\S]*\]/
  );
  assert.match(
    buildInfoScript,
    /const supervisorFingerprint = fingerprintRuntimeFiles\(supervisorRuntimeFiles\)/
  );
  assert.match(
    buildInfoScript,
    /const publisherFingerprint = fingerprintRuntimeFiles\(publisherRuntimeFiles\)/
  );
  assert.match(buildInfoScript, /if \(files\.length !== relativePaths\.length\) return null;/);
  assert.doesNotMatch(buildInfoScript, /trackedSupervisorSourceFiles/);
  assert.doesNotMatch(buildInfoScript, /trackedPublisherSourceFiles/);
  assert.match(buildInfoScript, /supervisorFingerprint,/);
  const identityReaders = macDeployScript.match(
    /parsed\.get\('supervisorFingerprint'\) or main_bundle\.get\('sha256'\)/g
  );
  assert.equal(identityReaders?.length, 4);
  assert.match(
    deployScript,
    /node scripts\/write-build-info\.js[\s\S]*prepareManagedMacFastPayload/
  );
});

test('managed build identity fingerprints the complete packaged API and Electron runtime', () => {
  assert.match(buildInfoScript, /const trackedRuntimeRoots = \['api', 'electron'\]/);
  assert.match(buildInfoScript, /const collectRuntimeBuildFiles = \(\) =>/);
  assert.match(buildInfoScript, /entry\.isDirectory\(\)/);
  assert.match(buildInfoScript, /const runtimeFiles = collectRuntimeBuildFiles\(\)/);
  assert.doesNotMatch(buildInfoScript, /const trackedRuntimeFiles = \[/);
});

test('managed runtime delta carries the standalone SQLite storage worker', () => {
  assert.match(deployScript, /sqlite-storage-worker\.cjs/);
  assert.match(
    deployScript,
    /fs\.copyFileSync\(builtSqliteStorageWorkerPath, stagedSqliteStorageWorkerPath\)/
  );
  assert.match(
    deployScript,
    /!hasRuntimeEntrypoint \|\| !fs\.existsSync\(stagedSqliteStorageWorkerPath\)/
  );
});

test('packaged Windows sqlite worker can resolve unpacked bindings next to better-sqlite3', () => {
  const electronBuilderConfig = fs.readFileSync(
    path.join(repoRoot, 'packages/desktop-app/electron-builder.config.cjs'),
    'utf8'
  );
  const sqliteWorker = fs.readFileSync(
    path.join(repoRoot, 'packages/desktop-app/api/src/services/core/sqlite-storage-worker.cjs'),
    'utf8'
  );
  assert.match(electronBuilderConfig, /node_modules\/bindings\/\*\*/);
  assert.match(electronBuilderConfig, /node_modules\/file-uri-to-path\/\*\*/);
  assert.match(sqliteWorker, /request === 'bindings'/);
  assert.match(sqliteWorker, /nativeBinding: lookup\.nativePath/);
});

test('managed runtime delta recovers its signed helper from the canonical guest install', () => {
  assert.match(deployScript, /const canonicalGuestAppPath = '\/Applications\/Aglit AI\.app'/);
  assert.match(deployScript, /tartGuestAgentPaths\.some\(agentPath =>/);
  assert.match(deployScript, /const findSignedNativeHelperRuntimeRoot = appPath =>/);
  assert.match(deployScript, /hasStableManagedMacTccSignature\(helperApp\)/);
  assert.match(
    deployScript,
    /const baselineRuntimeRoot = reusableBundleRuntimeRoot \?\? canonicalGuestRuntimeRoot/
  );
  assert.match(
    deployScript,
    /Using the managed guest canonical production install as the signed native-helper baseline/
  );
});

test('managed fast-build reuse fingerprints dirty and untracked working-tree inputs', () => {
  assert.match(deployScript, /git diff --name-only --diff-filter=ACDMRTUXB HEAD/);
  assert.match(deployScript, /git ls-files --others --exclude-standard/);
  assert.match(deployScript, /managed-fast-build-v4/);
  assert.match(
    deployScript,
    /\['ls-files', '-z', '--cached', '--others', '--exclude-standard', '--', \.\.\.pathspecs\]/
  );
  assert.match(deployScript, /hash\.update\(fs\.readFileSync\(absolutePath\)\)/);
  assert.match(deployScript, /hash\.update\('deleted\\0'\)/);
  assert.doesNotMatch(deployScript, /git ls-tree -r HEAD -- .*MANAGED_FAST_PATH_ALLOWED_PREFIXES/);
});

test('replacement supervisor restores the publisher from the active immutable generation', () => {
  const supervisorSource = fs.readFileSync(
    path.resolve(
      repoRoot,
      'packages/desktop-app/api/src/services/deploy/runtime-generation-supervisor.ts'
    ),
    'utf8'
  );
  assert.match(
    supervisorSource,
    /const activeOnStart = this\.getActiveGeneration\(\);[\s\S]*resolvePersistentPublisherRelease\([\s\S]*activeOnStart\?\.appPath \?\? this\.appPath[\s\S]*persistentPublisherLifecycle\.reconcile/
  );
});

test('managed mac rollout persists the public-worker trust grant on every guest repair', () => {
  assert.match(
    macDeployScript,
    /derive-remote-worker-public-key\.mjs[\s\S]*Managed deploy requires AGLIT_REMOTE_WORKER_IDENTITY_PUBLIC_KEY/
  );
  const repairDefinitions = macDeployScript.match(
    /def repair_guest_managed_launch_agent_plist_if_needed[\s\S]*?(?=\ndef )/g
  );
  assert.equal(repairDefinitions?.length, 2);
  for (const repair of repairDefinitions) {
    assert.match(repair, /expected_worker_public_key/);
    assert.match(
      repair,
      /env\.get\('AGLIT_REMOTE_WORKER_IDENTITY_PUBLIC_KEY'\) != expected_worker_public_key/
    );
    assert.match(repair, /'AGLIT_REMOTE_WORKER_IDENTITY_PUBLIC_KEY': expected_worker_public_key/);
  }
});

test('managed mac private R2 fan-out keeps credentials off argv and verifies every byte', () => {
  assert.match(macDeployScript, /--r2-artifact-descriptor/);
  assert.match(macDeployScript, /'CLOUDFLARE_API_TOKEN'/);
  assert.match(
    macDeployScript,
    /printf 'r2_token=%s\\n'[\s\S]*ssh "\$TAILSCALE_HOST" \/bin\/sh -s/
  );
  assert.match(
    macDeployScript,
    /printf 'header = "Authorization: Bearer %s"\\n' "\$r2_token" \|[\s\S]*\/usr\/bin\/curl --config -/
  );
  assert.doesNotMatch(macDeployScript, /curl[^\n]*-H "Authorization: Bearer \$r2_token"/);
  assert.match(macDeployScript, /\/usr\/bin\/openssl dgst -sha512 -binary/);
  assert.match(macDeployScript, /AGLIT_MANAGED_R2_DOWNLOAD_PYTHON_BEGIN/);
  assert.match(macDeployScript, /managed R2 part \{\} failed integrity verification/);
  assert.match(macDeployScript, /managed R2 latest payload failed final integrity verification/);
  assert.match(macDeployScript, /descriptor\['sha512'\]/);
  assert.doesNotMatch(
    deployScript.match(
      /function buildManagedDeployCommand[\s\S]*?(?=\nfunction parseManagedRolloutConcurrency)/
    )?.[0] || '',
    /CLOUDFLARE_API_TOKEN/
  );
});

test('managed mac host runtime disables the legacy production launch owner', () => {
  assert.equal(macDeployScript.match(/legacy_label = 'ai\.aglit\.desktop\.prod'/g)?.length, 2);
  assert.equal(
    macDeployScript.match(
      /run\(\['launchctl', 'disable', f'gui\/\{os\.getuid\(\)\}\/\{legacy_label\}'\]\)/g
    )?.length,
    2
  );
});

test('private R2 descriptor is metadata-only and restricted on local disk', () => {
  const prepare = deployScript.match(
    /async function prepareManagedMacSecureReleaseArtifact[\s\S]*?(?=\nfunction publishManagedMacSecureReleasePointers)/
  )?.[0];
  assert.ok(prepare, 'managed R2 artifact preparation must exist');
  assert.match(prepare, /format: 'aglit-managed-mac-r2-v1'/);
  assert.match(prepare, /mode: 0o600/);
  assert.doesNotMatch(prepare, /CLOUDFLARE_API_TOKEN/);
});

test('skipping the private R2 publish does not require Secret Manager access', () => {
  const managedPublish = deployScript.match(
    /const shouldPublishManagedMacSecureFeed =[\s\S]*?(?=\n\s*if \(\n\s*!skipPublicApiRemoteAccessDeploy)/
  )?.[0];
  assert.ok(managedPublish, 'managed secure-feed publish block must exist');
  assert.match(
    managedPublish,
    /const skipDesktopReleaseR2Publish =[\s\S]*?AGLIT_SKIP_DESKTOP_RELEASE_R2_PUBLISH/
  );
  assert.match(
    managedPublish,
    /if \(!skipDesktopReleaseR2Publish\) \{[\s\S]*?resolveCloudflareApiToken\(\)/
  );
});
