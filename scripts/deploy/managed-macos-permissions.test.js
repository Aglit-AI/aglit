const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const repoRoot = path.resolve(__dirname, '..', '..');
const bootstrapScript = fs.readFileSync(
  path.join(repoRoot, 'scripts/deploy/bootstrap-remote-mac-vm.sh'),
  'utf8'
);
const helperBuildScript = fs.readFileSync(
  path.join(repoRoot, 'packages/desktop-app/scripts/build-screen-capture-helper.js'),
  'utf8'
);
const macDeployScript = fs.readFileSync(
  path.join(repoRoot, 'scripts/deploy/deploy-remote-mac-app.sh'),
  'utf8'
);
const electronMain = fs.readFileSync(
  path.join(repoRoot, 'packages/desktop-app/electron/main.ts'),
  'utf8'
);
const generationSupervisor = fs.readFileSync(
  path.join(
    repoRoot,
    'packages/desktop-app/api/src/services/deploy/runtime-generation-supervisor.ts'
  ),
  'utf8'
);

test('permissions-only bootstrap seeds TCC before any VM sizing or restart work', () => {
  assert.match(bootstrapScript, /--permissions-only\)[\s\S]*PERMISSIONS_ONLY=1/);
  assert.match(
    bootstrapScript,
    /if permissions_only:[\s\S]*ensure_vm_running\(vm_name\)[\s\S]*seed_guest_permissions\(vm_name\)[\s\S]*continue[\s\S]*ensure_vm_display\(vm_name\)/
  );
});

test('managed VM bootstrap removes only dev Electron processes that collide with managed ports', () => {
  assert.match(bootstrapScript, /def stop_stale_dev_runtime_port_collisions\(vm_name\):/);
  assert.match(bootstrapScript, /Aglit AI \(Dev\)\.app\/Contents\/MacOS\/Electron/);
  assert.match(bootstrapScript, /port >= 49117 && port <= 49398/);
  assert.match(
    bootstrapScript,
    /ensure_vm_running\(vm_name\)[\s\S]*stop_stale_dev_runtime_port_collisions\(vm_name\)\s+sync_vm_guest_time\(vm_name\)/
  );
  assert.doesNotMatch(
    bootstrapScript.match(
      /def stop_stale_dev_runtime_port_collisions[\s\S]*?(?=\ndef assert_guest_display_capture_ready)/
    )?.[0] ?? '',
    /Google Chrome|pkill/
  );
});

test('managed permission setup is canonical, signed, idempotent, and verified', () => {
  const permissionScript = fs.readFileSync(
    path.join(repoRoot, 'scripts/deploy/managed-macos-tcc.py'),
    'utf8'
  );
  assert.match(permissionScript, /APP_BUNDLE_ID = "ai\.aglit\.desktop"/);
  assert.match(permissionScript, /HELPER_BUNDLE_ID = "ai\.aglit\.desktop\.screen-capture-helper"/);
  assert.match(permissionScript, /"kTCCServiceScreenCapture"/);
  assert.match(permissionScript, /"kTCCServiceAudioCapture"/);
  assert.match(permissionScript, /"kTCCServiceAccessibility"/);
  assert.match(permissionScript, /"kTCCServicePostEvent"/);
  assert.match(permissionScript, /INPUT_CONTROL_CLIENT_IDS = CAPTURE_CLIENT_IDS/);
  assert.match(permissionScript, /grant_system_permissions\(system_tcc_db, grants\)/);
  assert.match(
    permissionScript,
    /values \(\?, \?, 0, 2, 3, 1, \?, NULL, 0, 'UNUSED'/
  );
  assert.match(permissionScript, /row\[1\] != 3/);
  assert.match(permissionScript, /Path\("\/Applications\/Aglit AI\.app"\)/);
  assert.match(permissionScript, /TeamIdentifier=/);
  assert.match(permissionScript, /bytes\(existing\[2\] or b""\) == csreq/);
  assert.match(permissionScript, /reloaded_user_tccd = permissions_changed and not args\.no_reload_tccd/);
  assert.match(permissionScript, /"\/usr\/bin\/pkill", "-TERM", "-u", str\(uid\), "-x", "tccd"/);
  assert.match(
    permissionScript,
    /"\/usr\/bin\/pgrep", "-u", str\(uid\), "-x", "universalAccessAuthWarn"/
  );
  assert.match(permissionScript, /os\.kill\(pid, 15\)/);
  assert.match(permissionScript, /os\.kill\(pid, 9\)/);
  assert.match(
    permissionScript,
    /verify_permissions\(tcc_db, verified_user_grants\)[\s\S]*dismiss_stale_permission_dialogs\(ignore_pids=permission_dialog_baseline\)/
  );
});

test('screen capture helper packaging reuses one stable signed app identity', () => {
  assert.match(helperBuildScript, /cachedSignedAppPath/);
  assert.match(helperBuildScript, /hasExpectedSignature\(appPath, identity\)/);
  assert.match(helperBuildScript, /copyAppBundle\(cachedSignedAppPath, outputAppPath\)/);
  assert.match(helperBuildScript, /copyAppBundle\(cachedSignedAppPath, devElectronOutputAppPath\)/);
});

test('managed LaunchAgent repair writes the canonical supervisor identity without bootout', () => {
  const repairBody = macDeployScript.match(
    /def repair_guest_managed_launch_agent_plist_if_needed[\s\S]*?(?=\ndef verify_guest_managed_capture_identity)/
  )?.[0];
  assert.ok(repairBody, 'missing managed LaunchAgent repair function');
  assert.match(repairBody, /canonical_app = os\.path\.join\(os\.sep, 'Applications', 'Aglit AI\.app'\)/);
  assert.match(repairBody, /'ProgramArguments': \[\s*expected_executable,/);
  assert.doesNotMatch(repairBody, /launchctl bootout|kickstart -k/);
});

test('managed app bundle copies preserve nested framework symlinks with ditto', () => {
  assert.match(
    generationSupervisor,
    /runProcess\('\/usr\/bin\/ditto', \[sourcePath, tempPath\]/
  );
  assert.doesNotMatch(macDeployScript, /\/bin\/cp -cR \{q\(target_app\)\} \{q\(stage_app_path\)\}/);
  assert.doesNotMatch(macDeployScript, /\/bin\/cp -cR \{q\(stage_app\)\} \{q\(target_app\)\}/);
});

test('managed screen permission requests never invoke interactive Electron permission UI', () => {
  const requestBody = electronMain.match(
    /const requestMacOSSetupPermission[\s\S]*?(?=\nconst requestStartupMacOSPermissions)/
  )?.[0];
  assert.ok(requestBody, 'missing macOS setup permission request handler');
  assert.match(
    requestBody,
    /if \(permission === 'screen-recording'\) \{\s*if \(process\.env\.AGLIT_MANAGED_DEVICE === '1'\) \{[\s\S]*?granted: true,[\s\S]*?openedSettings: false,[\s\S]*?status: 'granted'/
  );
  const managedGuardIndex = requestBody.indexOf("process.env.AGLIT_MANAGED_DEVICE === '1'");
  const interactiveRequestIndex = requestBody.indexOf(
    'PermissionManager.requestScreenRecordingPermission(systemPreferences)'
  );
  assert.ok(managedGuardIndex >= 0 && managedGuardIndex < interactiveRequestIndex);
});


test('normal deployment repairs privacy grants before capture readiness', () => {
  assert.match(macDeployScript, /SKIP_DESKTOP_CAPTURE_READY_GATE="\$\{AGLIT_DEPLOY_SKIP_DESKTOP_CAPTURE_READY_GATE:-0\}"/);
  const checks = [...macDeployScript.matchAll(/def verify_guest_managed_capture_identity[\s\S]*?(?=\ndef )/g)];
  assert.equal(checks.length, 2);
  for (const [body] of checks) assert.match(body, /args = \['--app', target_app, '--verify-only'\]/);
  assert.equal((macDeployScript.match(/ensure_guest_managed_permissions\(vm_name, remote_port\)/g) || []).length, 4);
  assert.match(macDeployScript, /'--grant-system-services'/);
  assert.match(macDeployScript, /status\.get\('systemGrants'\) != status\.get\('expectedSystemGrants'\)/);
});
