const assert = require('node:assert/strict');
const fs = require('node:fs');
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

test('mac delta stages with APFS clone-on-write without stopping the live supervisor', () => {
  const stagedPatchDefinitions = macDeployScript.match(
    /def patch_guest_staged_app\(vm_name, app_path, http_port, deploy_id\):/g
  );
  assert.equal(stagedPatchDefinitions?.length, 2);
  const cloneFirstStages = macDeployScript.match(
    /if ! \/bin\/cp -cR \{q\(target_app\)\} \{q\(stage_app_path\)\}; then[\s\S]*?\/usr\/bin\/ditto \{q\(target_app\)\} \{q\(stage_app_path\)\}/g
  );
  assert.equal(cloneFirstStages?.length, 2);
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

test('successful promotion recovers state and updates the supervisor only when its code changed', () => {
  assert.match(macDeployScript, /"promotionResponseRecovered": True/);
  assert.match(macDeployScript, /snapshot\.get\("activeGenerationId"\) == requested_id/);
  const runtimeSupervisorGuards = macDeployScript.match(
    /if delta_unpacked_runtime_only:\s*raise RuntimeError\(\s*'runtime-only deploy requires a safe-promotion supervisor;/g
  );
  assert.equal(runtimeSupervisorGuards?.length, 2);
  const postPromotionSections = macDeployScript.match(
    /result = promote_supervised_generation\([\s\S]*?supervised_promote_attempted = False/g
  );
  assert.equal(postPromotionSections?.length, 2);
  for (const section of postPromotionSections) {
    assert.match(section, /preflight_managed_supervisor_handoff\(/);
    assert.match(section, /if handoff\.get\('updateRequired'\):[\s\S]*restart_supervisor\(/);
    assert.match(
      section,
      /else:[\s\S]*supervisor build is unchanged; preserving the current supervisor process/
    );
    assert.match(
      section,
      /except Exception as handoff_error:[\s\S]*set_managed_supervisor_app_path\(vm_name, previous_supervisor_app\)[\s\S]*reload_managed_supervisor_launch_agent\(vm_name\)[\s\S]*verify_managed_supervisor_handoff/
    );
  }
});

test('supervisor status falls back to Tart when guest SSH is saturated', () => {
  const statusDefinitions = macDeployScript.match(
    /def supervisor_status[\s\S]*?(?=\ndef supervisor_available)/g
  );
  assert.equal(statusDefinitions?.length, 2);
  for (const definition of statusDefinitions) {
    assert.match(definition, /allow_tart_fallback=True/);
    assert.doesNotMatch(definition, /allow_tart_fallback=False/);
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
    assert.match(definition, /\[tart, 'exec', vm_name/);
  }
});

test('managed guest Python uses the SSH-first guest shell fallback', () => {
  const pythonDefinitions = macDeployScript.match(
    /def tart_python[\s\S]*?(?=\nguest_supervisor_ssh_targets)/g
  );
  assert.equal(pythonDefinitions?.length, 2);
  for (const definition of pythonDefinitions) {
    assert.match(definition, /command = shlex\.join\(\['python3', '-c', runner, encoded_script, \*argv\]\)/);
    assert.match(definition, /return tart_shell\(vm_name, command, timeout=timeout\)/);
    assert.doesNotMatch(definition, /\[tart, 'exec', vm_name, 'python3'/);
  }
});

test('post-deploy guest verification uses SSH before Tart control transport', () => {
  const helper = macDeployScript.match(
    /run_managed_guest_shell\(\) \{[\s\S]*?\n\}/
  )?.[0];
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

test('runtime-only rollout skips recursive cache pruning on its critical path', () => {
  const pruneDefinitions = macDeployScript.match(
    /def prune_guest_deploy_cache[\s\S]*?(?=\ndef sync_host_app_to_guest)/g
  );
  assert.equal(pruneDefinitions?.length, 2);
  for (const definition of pruneDefinitions) {
    assert.match(definition, /if delta_unpacked_runtime_only:\s*(?:#[^\n]*\n\s*)+return/);
  }
});

test('runtime-only desktop rollout preserves an already healthy host iOS bridge', () => {
  assert.match(
    macDeployScript,
    /if \[\[ "\$DELTA_UNPACKED_RUNTIME_ONLY" == "1" \]\]; then[\s\S]*existing_bridge_url[\s\S]*preserving it during desktop runtime-only rollout/
  );
});

test('runtime-only rollout can recover a loaded but unhealthy canonical supervisor', () => {
  const preflights = macDeployScript.match(
    /def ensure_guest_managed_supervisor_preflight[\s\S]*?(?=\ndef repair_guest_managed_launch_agent)/g
  );
  assert.equal(preflights?.length, 2);
  for (const preflight of preflights) {
    assert.match(preflight, /delta_unpacked_runtime_only and launch_agent\.returncode == 0/);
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
    assert.doesNotMatch(recovery, /pkill -(?:TERM|KILL) -f '\/Applications\/Aglit AI\.app/);
    assert.match(recovery, /supervisor_available\(vm_name, remote_port, wait_seconds=120\)/);
  }
  const canonicalCloneInstalls = macDeployScript.match(
    /if ! \/bin\/cp -cR \{q\(stage_app\)\} \{q\(target_app\)\}; then[\s\S]*?\/usr\/bin\/ditto \{q\(stage_app\)\} \{q\(target_app\)\}/g
  );
  assert.equal(canonicalCloneInstalls?.length, 2);
  const postStageRecoveryChecks = macDeployScript.match(
    /if supervisor_recovery_required or not supervisor_available\(\s*vm_name, supervisor_port, wait_seconds=8\s*\):/g
  );
  assert.equal(postStageRecoveryChecks?.length, 2);
});

test('supervisor handoff preflights standby state and verifies capture-ready continuity', () => {
  const preflights = macDeployScript.match(
    /def preflight_managed_supervisor_handoff\(vm_name, candidate_app_path, remote_port, expected_active_id\):[\s\S]*?(?=\ndef reload_managed_supervisor_launch_agent)/g
  );
  assert.equal(preflights?.length, 2);
  for (const preflight of preflights) {
    assert.match(preflight, /import socket/);
    assert.match(preflight, /ai\.aglit\.desktop\.managed-supervisor-candidate/);
    assert.match(preflight, /--aglit-runtime-supervisor-standby/);
    assert.match(
      preflight,
      /current_build\['supervisorFingerprint'\] == candidate_build\['supervisorFingerprint'\]/
    );
    assert.match(preflight, /candidate_process\.get\('standby'\) is not True/);
    assert.match(preflight, /candidate_active\.get\('desktopCaptureReady'\) is not True/);
  }
});

test('supervisor updates are keyed independently from UI and API build fingerprints', () => {
  assert.match(
    buildInfoScript,
    /trackedSupervisorSourceFiles = \[[\s\S]*runtime-generation-supervisor\.ts[\s\S]*runtime-supervisor-launch\.ts[\s\S]*\]/
  );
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

test('replacement supervisor restores the publisher from the active immutable generation', () => {
  const supervisorSource = fs.readFileSync(
    path.resolve(repoRoot, 'packages/desktop-app/api/src/services/deploy/runtime-generation-supervisor.ts'),
    'utf8'
  );
  assert.match(
    supervisorSource,
    /const activeOnStart = this\.getActiveGeneration\(\);[\s\S]*resolvePersistentPublisherRelease\([\s\S]*activeOnStart\?\.appPath \?\? this\.appPath[\s\S]*persistentPublisherLifecycle\.reconcile/
  );
});
