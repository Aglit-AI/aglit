const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const repoRoot = path.join(__dirname, '../..');
const read = relativePath => fs.readFileSync(path.join(repoRoot, relativePath), 'utf8');

test('Windows VM capture resolves and flattens the attached checkpoint chain', () => {
  const source = read('packages/vms/scripts/vm-images.mjs');
  const manifest = JSON.parse(read('packages/vms/vm-images.json'));
  const windowsImage = manifest.images.find(image => image.platform === 'win');

  assert.match(windowsImage.sourcePath, /\\captures\\.*\.capture\.vhdx$/i);
  assert.equal(windowsImage.restorePath, 'Projects\\aglit-vms\\windows\\WinDev2407Eval.vhdx');
  assert.match(source, /Get-VMHardDiskDrive -VMName/);
  assert.match(source, /Source VM .* must be Off before capture/);
  assert.match(
    source,
    /Convert-VHD -Path \$attachedPath -DestinationPath \$temporaryPath -VHDType Dynamic/
  );
  assert.match(source, /Capture path must not overwrite any disk in the active VM chain/);
  assert.match(source, /format = 'aglit-windows-vm-capture-v1'/);
  assert.match(source, /capture,\n\s+};/);
  assert.match(source, /reuseExisting: args\.resume === '1'/);
  assert.match(source, /partPrefix: `\$\{chunkPartPrefix\(image\)\}\/\$\{captureId\}`/);
  assert.match(source, /Windows capture identity does not match upload namespace/);
  assert.match(source, /reusePreparedCapture: args\['reuse-capture'\] === '1'/);
  assert.match(
    source,
    /Prepared Windows capture provenance does not match the current source VM disk chain/
  );
  assert.match(source, /runRemotePowerShell\(target, psScript\)/);
  assert.match(source, /Optimize-VHD -Path \$capturePath -Mode Full/);
});

test('Windows bootstrap and install fail closed on fleet readiness', () => {
  const bootstrap = read('scripts/deploy/bootstrap-managed-windows-guest.ps1');
  const install = read('scripts/deploy/install-managed-windows-app.ps1');

  assert.match(bootstrap, /TargetDisplayWidth = 1440/);
  assert.match(bootstrap, /TargetDisplayHeight = 900/);
  assert.match(bootstrap, /Set-VMVideo[\s\S]*?-ResolutionType Single/);
  assert.match(install, /ExpectedRuntimeUser = 'User'/);
  assert.match(install, /Managed Windows runtime identity is non-canonical/);
  assert.match(install, /chrome-extension-status/);
  assert.match(install, /\[bool\]\$browserReadiness\.connected/);
  assert.match(install, /required 1440x900/);
});

test('Windows workspace source deltas preserve unchanged dependency closures', () => {
  const deploy = read('packages/desktop-app/scripts/deploy.js');

  assert.match(
    deploy,
    /function shouldIncludeManagedWindowsWorkspaceRuntimeDependencies[\s\S]*?packages\/sdk\/package\.json[\s\S]*?packages\/types\/package\.json/
  );
  assert.match(
    deploy,
    /copyManagedWindowsWorkspaceRuntimePackages\(unpackedRootDir, \{[\s\S]*?includeDependencies: includeWorkspaceRuntimeDependencies/
  );
  assert.match(deploy, /Omitted unchanged Windows SDK\/types dependency closures/);
  assert.match(
    deploy,
    /env: includeDependencies[\s\S]*?NODE_PATH:[\s\S]*?path\.join\(DESKTOP_APP_DIR, 'node_modules'\)/
  );
});

test('interactive stream has one cursor owner and no Windows focus sleep', () => {
  const host = read('packages/desktop-app/src/components/chat/RemoteDesktopWebRtcHost.tsx');
  const windowsInput = read(
    'packages/desktop-app/api/src/services/tool/first-party-providers/desktop/platforms/windows/WindowsDesktopAutomation.ts'
  );

  assert.match(host, /return \/win\/i\.test\(platform\) \? 'never' : 'always'/);
  assert.match(host, /cursor: desktopCapture \? getDesktopCursorCaptureMode\(\) : 'never'/);
  assert.doesNotMatch(
    windowsInput.match(/function Set-AglitForegroundWindowAtPoint[\s\S]*?\n}/)?.[0] ?? '',
    /Start-Sleep/
  );
  assert.match(windowsInput, /const holdDuration = Math\.max\(8, Math\.round\(holdMs\)\)/);
});
