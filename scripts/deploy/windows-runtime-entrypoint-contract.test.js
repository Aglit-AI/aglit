const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');

const installerPath = path.join(__dirname, 'install-managed-windows-app.ps1');
const installer = fs.readFileSync(installerPath, 'utf8');
const hostRunner = fs.readFileSync(
  path.join(__dirname, 'run-managed-windows-install-host.ps1'),
  'utf8'
);

test('Windows install ownership is checked before copying and held for the full guest install', () => {
  const discovery = installer.slice(
    installer.indexOf('$guestStateJson = Invoke-GuestCommandWithRetry'),
    installer.indexOf('$copyMethod = Copy-AppArtifactToGuest')
  );
  assert.ok(discovery.includes('installLockAvailable = $installLockAvailable'));
  assert.ok(
    discovery.includes(
      "throw 'Another managed Windows install owns the guest install lock; refusing before artifact copy.'"
    )
  );
  const guestInstall = installer.slice(installer.indexOf('$guestInstallScriptBlock = {'));
  assert.ok(
    guestInstall.indexOf('[System.IO.FileShare]::None') <
      guestInstall.indexOf('function Stop-ManagedAglitRuntime')
  );
  assert.ok(
    guestInstall.includes(
      'if ($null -ne $resourcesInstallLock) { $resourcesInstallLock.Dispose() }'
    )
  );
});

test('Windows host timeouts reap only the matching managed guest installer', () => {
  const cleanup = hostRunner.slice(
    hostRunner.indexOf('function Stop-TimedOutGuestManagedInstaller'),
    hostRunner.indexOf('$argList = @(')
  );
  assert.ok(cleanup.includes("$_.Name -in @('powershell.exe', 'pwsh.exe')"));
  assert.ok(cleanup.includes("[string]$_.CommandLine -match 'ManagedStaging'"));
  assert.ok(cleanup.includes("[string]$_.CommandLine -match '\\.installer\\.ps1'"));
  assert.ok(cleanup.includes("[string]$_.CommandLine -match '\\.install-payload\\.json'"));
  assert.ok(cleanup.includes('$_.CreationDate.ToUniversalTime() -ge $earliest'));
  assert.ok(cleanup.includes('& taskkill.exe /PID $_.ProcessId /T /F'));
  assert.doesNotMatch(cleanup, /Aglit AI|chrome|cloudflared|node\.exe/);
  const timeoutBranch = hostRunner.slice(
    hostRunner.indexOf('if (-not $installProcess.WaitForExit')
  );
  assert.ok(timeoutBranch.includes('Stop-TimedOutGuestManagedInstaller'));
  assert.ok(timeoutBranch.includes('if ($exitCode -ne 0)'));
});

test('Windows stale generation retirement does not block the delta critical path', () => {
  assert.ok(
    installer.includes('$stagedResourcesDir = "$liveResourcesDir.managed-stage-$transactionId"')
  );
  const retirement = installer.slice(
    installer.indexOf('function Start-ManagedDirectoryRetirement'),
    installer.indexOf('function Move-ManagedDirectoryReplacingTarget')
  );
  assert.ok(retirement.includes("Start-Process -FilePath 'cmd.exe'"));
  assert.ok(retirement.includes('ProcessPriorityClass]::BelowNormal'));
  const staging = installer.slice(
    installer.indexOf('  # All destructive legacy payload helpers'),
    installer.indexOf("Add-GuestTiming -Name 'apply-root-package-repair-before-delta-assert'")
  );
  assert.ok(staging.includes('$managedDirectoriesToRetire.Add($_.FullName)'));
  assert.ok(staging.includes('Remove-DirectoryRobust -Path $abandonedResourcesStagePath'));
  assert.ok(staging.includes("$_.Name -like ($resourcesLeafName + '.managed-stage-*')"));
  assert.ok(staging.includes("$_.Name -notlike ($resourcesLeafName + '.managed-stage-*')"));
  assert.doesNotMatch(staging, /Remove-DirectoryRobust -Path \$previousResourcesDir/);
  const healthGate = installer.indexOf("Add-GuestTiming -Name 'wait-health-endpoint'");
  const retireCall = installer.indexOf('Start-ManagedDirectoryRetirement -Paths $retirementPaths');
  assert.ok(retireCall > healthGate);
  assert.ok(retirement.includes("$retirementCommands -join ' & '"));
});

test('Windows stale payload cleanup is deferred but abandoned resources stages are preflighted', () => {
  const discovery = installer.slice(
    installer.indexOf('$guestStateJson = Invoke-GuestCommandWithRetry'),
    installer.indexOf('$copyMethod = Copy-AppArtifactToGuest')
  );
  assert.ok(discovery.includes('staleManagedArtifactPaths = $staleManagedArtifactPaths'));
  assert.doesNotMatch(discovery, /\[System\.IO\.(?:Directory|File)\]::Delete/);
  assert.ok(installer.includes('staleManagedArtifactPaths = $guestStaleManagedArtifactPaths'));
  assert.ok(
    installer.includes('$staleManagedArtifactPaths = @($payload.staleManagedArtifactPaths')
  );
  const stageCleanup = installer.indexOf(
    'Remove-DirectoryRobust -Path $abandonedResourcesStagePath'
  );
  const stageCreation = installer.indexOf(
    'New-Item -ItemType Directory -Path $stagedResourcesDir -ErrorAction Stop'
  );
  assert.ok(stageCleanup > -1 && stageCleanup < stageCreation);
  assert.ok(
    installer.includes(
      'Removing abandoned Windows resources stage before deployment: $abandonedResourcesStagePath'
    )
  );
  const healthGate = installer.indexOf("Add-GuestTiming -Name 'wait-health-endpoint'");
  const combinedRetirement = installer.indexOf(
    '$retirementPaths = @(@($staleManagedArtifactPaths)'
  );
  assert.ok(combinedRetirement > healthGate);
});

test('Windows recovery timeouts admit bounded windows without silently shortening them', () => {
  const launcher = path.join(__dirname, 'deploy-remote-windows-app.sh');
  const run = (health, install) =>
    spawnSync('bash', [launcher, '--help'], {
      encoding: 'utf8',
      timeout: 5000,
      env: {
        ...process.env,
        AGLIT_MANAGED_WINDOWS_GUEST_HEALTH_WAIT_SECONDS: String(health),
        AGLIT_MANAGED_WINDOWS_INSTALL_TIMEOUT_SECONDS: String(install),
      },
    });
  for (const health of [5, 180, 900]) {
    const result = run(health, 5000);
    assert.equal(result.status, 0, result.stderr);
  }
  for (const health of [4, 901, 'invalid']) {
    const result = run(health, 2400);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /must be between 5 and 900/);
  }
  const tooShort = run(900, 4000);
  assert.equal(tooShort.status, 1);
  assert.match(tooShort.stderr, /at least 4800/);
  assert.doesNotMatch(installer, /guestHealthWaitSeconds = 300/);
  assert.match(installer, /\[ValidateRange\(5, 900\)\]/);
  assert.match(
    installer,
    /\$guestInstallTimeoutSeconds = \[Math\]::Max\(3600, \[Math\]::Max\(10, \$LaunchWaitSeconds\) \+ \(2 \* \$GuestHealthWaitSeconds\) \+ 1200\)/
  );
});

test('runtime-only Windows installs retain the existing Electron entrypoint', () => {
  assert.match(
    installer,
    /function Preserve-ExistingElectronEntrypoint[\s\S]*desktop-app\\electron\\main\.js/
  );
  assert.match(
    installer,
    /function Restore-PreservedElectronEntrypoint[\s\S]*if \(-not \(Test-Path -LiteralPath \$targetEntrypoint -PathType Leaf\)\)[\s\S]*Move-Item -LiteralPath \$PreservedEntrypoint -Destination \$targetEntrypoint -Force/
  );
  assert.match(
    installer,
    /function Install-ManagedDistElectronPayload[\s\S]*\$preservedEntrypoint = Preserve-ExistingElectronEntrypoint[\s\S]*finally \{[\s\S]*Restore-PreservedElectronEntrypoint -PreservedEntrypoint \$preservedEntrypoint/
  );
});

test('Windows runtime readiness requires PTY JavaScript and a matching native payload', () => {
  const readiness = installer.slice(
    installer.indexOf('  function Get-WindowsElectronRuntimeMissingChecks'),
    installer.indexOf('  function Test-WindowsElectronRuntimeNodeModules')
  );
  for (const required of ['node-pty\\lib\\index.js', 'node-pty\\lib\\windowsPtyAgent.js']) {
    assert.ok(readiness.includes(required), `Missing PTY JavaScript readiness gate: ${required}`);
  }
  assert.ok(readiness.includes('node-pty\\build\\Release\\conpty.node'));
  assert.ok(readiness.includes('node-pty\\prebuilds\\win32-$ptyArchitecture\\conpty.node'));
  assert.match(readiness, /\$missingChecks.Add\('node-pty\\conpty.node/);
});

test('Windows payload deletion is isolated until staged readiness succeeds', () => {
  const staging = installer.indexOf('  # All destructive legacy payload helpers');
  const redirect = installer.indexOf('$appResourcesDir = $stagedResourcesDir', staging);
  const apply = installer.indexOf(
    'Install-ManagedRootNodeModulesRepairPayload -RepairArchivePath $repairTempPath',
    staging
  );
  const validate = installer.indexOf("Add-GuestTiming -Name 'validate-installed-runtime'", apply);
  const publish = installer.indexOf(
    '[System.IO.Directory]::Move($liveResourcesDir, $previousResourcesDir)',
    validate
  );
  assert.ok(
    staging > 0 && redirect > staging && apply > redirect && validate > apply && publish > validate
  );
  const transaction = installer.slice(
    staging,
    installer.indexOf('Grant-RuntimeAppAccess -RootPath $appRoot', publish)
  );
  assert.ok(
    transaction.includes('[System.IO.Directory]::Move($previousResourcesDir, $liveResourcesDir)')
  );
  assert.ok(transaction.includes('$resourcesInstallLock.Dispose()'));
  assert.ok(installer.includes('[System.IO.FileShare]::None'));
  assert.doesNotMatch(
    transaction,
    /Remove-(?:Item|DirectoryRobust|ManagedPayloadTarget)[^\n]*\$(?:liveResourcesDir|previousResourcesDir)/
  );
});

test('Windows app quiescence waits for readiness and excludes shared tunnel processes', () => {
  const stopCalls = [...installer.matchAll(/^\s*Stop-ManagedAglitRuntime\s*$/gm)];
  assert.equal(stopCalls.length, 2);
  assert.ok(
    stopCalls[1].index > installer.indexOf("Add-GuestTiming -Name 'validate-installed-runtime'")
  );
  const stopFunction = installer.slice(
    installer.indexOf('function Stop-ManagedAglitRuntime'),
    installer.indexOf('$privacyPolicyKey =')
  );
  assert.ok(stopFunction.includes('$_.ExecutablePath.StartsWith('));
  assert.ok(stopFunction.includes("$_.Name -ine 'cloudflared.exe'"));
  assert.doesNotMatch(stopFunction, /\$_.CommandLine -like/);
});

test('staged Windows native PTY must emit output and exit before publication', () => {
  const gate = installer.indexOf(
    "Assert-ManagedWindowsNativePtyReadiness -RuntimeRoot (Join-Path $destUnpackedDistElectron 'runtime')"
  );
  assert.ok(
    gate > 0 && gate < installer.indexOf("Add-GuestTiming -Name 'validate-installed-runtime'")
  );
  const probe = installer.slice(
    installer.indexOf('  function Invoke-ManagedWindowsReadinessProbe'),
    installer.indexOf('  function Assert-ManagedWindowsRuntimeBaselineForDelta')
  );
  assert.ok(probe.includes('pty.spawn(process.execPath'));
  assert.ok(probe.includes("!output.includes('AGLIT_PTY_READY')"));
  assert.ok(probe.includes('$probe.WaitForExit(20000)'));
  assert.ok(probe.includes('taskkill.exe /PID $probe.Id /T /F'));
});

test('packaged SDK readiness requires authenticated tool discovery on the published endpoint', () => {
  const probe = installer.slice(
    installer.indexOf('  function Assert-ManagedWindowsSdkDiscoveryReadiness'),
    installer.indexOf('  function Assert-ManagedWindowsRuntimeBaselineForDelta')
  );
  assert.ok(probe.includes("client.GET('/user/tools')"));
  assert.ok(probe.includes("'ipc', 'sdk-ipc.json'"));
  assert.ok(probe.includes('new URL(String(input)).origin !== publishedUrl.origin'));
  assert.ok(probe.includes('!Array.isArray(result.data.tools)'));
  assert.ok(
    installer.indexOf("Add-GuestTiming -Name 'validate-authenticated-sdk-tool-discovery'") <
      installer.indexOf('Start-ManagedDirectoryRetirement -Paths $retirementPaths')
  );
});

test('post-publication failures restore resources and keep the original deployment failure', () => {
  const recovery = installer.slice(
    installer.indexOf('  function Restore-ManagedWindowsPublishedResources'),
    installer.indexOf('  function Install-ManagedFullResourcesPayload')
  );
  assert.ok(recovery.includes('Stop-ManagedAglitRuntime'));
  assert.ok(
    recovery.includes('[System.IO.Directory]::Move($LiveResourcesDir, $failedResourcesDir)')
  );
  assert.ok(
    recovery.includes('[System.IO.Directory]::Move($PreviousResourcesDir, $LiveResourcesDir)')
  );
  assert.ok(recovery.includes("Start-ScheduledTask -TaskName 'Aglit AI Prod Startup'"));
  assert.ok(
    installer.includes('if (-not $resourcesPublished) { $resourcesInstallLock.Dispose() }')
  );
  assert.ok(installer.includes('throw $originalInstallError'));
  assert.ok(installer.includes('resourceRecovery = $resourceRecovery'));
  assert.ok(installer.includes("throw 'Managed Windows app health did not become ready"));
});
