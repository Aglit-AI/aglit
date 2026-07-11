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
