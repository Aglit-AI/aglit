const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const deployScript = fs.readFileSync(
  path.join(__dirname, 'deploy-remote-windows-app.sh'),
  'utf8'
);
const guestBootstrapScript = fs.readFileSync(
  path.join(__dirname, 'bootstrap-managed-windows-guest.ps1'),
  'utf8'
);
const guestInstallScript = fs.readFileSync(
  path.join(__dirname, 'install-managed-windows-app.ps1'),
  'utf8'
);
const managedDeviceRegistry = JSON.parse(
  fs.readFileSync(
    path.join(__dirname, '../../packages/public-api/src/worker/managed-device-registry.json'),
    'utf8'
  )
);

test('managed Windows VM deploy prefers a verified host public key over guest password fallback', () => {
  assert.match(
    deployScript,
    /if \[\[ "\$PASSWORD_SOURCE" == "guest-password-fallback" \]\] &&[\s\S]*?-o BatchMode=yes[\s\S]*?-o PreferredAuthentications=publickey[\s\S]*?-o PasswordAuthentication=no[\s\S]*?"\$SSH_HOST"[\s\S]*?AGLIT_PUBLICKEY_READY[\s\S]*?PASSWORD=""[\s\S]*?PASSWORD_SOURCE="verified-publickey"/
  );
  assert.match(
    deployScript,
    /if \[\[ -n "\$PASSWORD" \]\]; then[\s\S]*?SSH_CMD=\(sshpass[\s\S]*?else[\s\S]*?SSH_CMD=\(ssh /
  );
});

test('managed Windows deploy isolates file transfers and waits for the public tunnel', () => {
  assert.match(
    deployScript,
    /SCP_ARGS=\("\$\{SSH_BASE_ARGS\[@\]\}" -o ControlMaster=no -o ControlPath=none\)/
  );
  assert.match(
    deployScript,
    /wait_for_public_remote_access_health\(\)[\s\S]*?AGLIT_MANAGED_WINDOWS_PUBLIC_HEALTH_ATTEMPTS:-90[\s\S]*?public_remote_access_health_ready "\$device_id"/
  );
  assert.match(
    deployScript,
    /if ! wait_for_public_remote_access_health "\$MANAGED_DEVICE_ID" "\$GUEST_USER"; then/
  );
});

test('managed Windows guest takeover requires its connector and retires the physical runtime', () => {
  assert.match(
    deployScript,
    /capture_guest_cloudflared_process_count[\s\S]*?Get-Process -Name 'cloudflared'/
  );
  assert.doesNotMatch(
    deployScript,
    /continuing despite remote-user-access readiness timeout/
  );
  assert.match(
    deployScript,
    /disable_physical_host_runtime[\s\S]*?Aglit AI Eglit Startup[\s\S]*?Disable-ScheduledTask[\s\S]*?Stop-Process/
  );
  assert.match(
    deployScript,
    /EXPECTED_RUNTIME_USER[\s\S]*?reportedRuntimeUser[\s\S]*?runtimeUserOk/
  );
});

test('Eglit deploys into its managed Hyper-V guest on the Windows host', () => {
  const eglit = managedDeviceRegistry.find(device => device.deviceId === 'ecc0ab8810cb1ebf');
  assert.ok(eglit);
  assert.equal(eglit.runtimeTarget, 'vm');
  assert.equal(eglit.rolloutHostDns, 'allens-windows.tailnet.ts.net');
  assert.equal(eglit.vmName, 'Aglit-Windows-VM');
});

test('managed Windows deploy always installs the canonical repository extension', () => {
  assert.match(deployScript, /CHROME_EXTENSION_SOURCE="\$ROOT_DIR\/packages\/chrome-extension"/);
  assert.match(deployScript, /upload-canonical-chrome-extension/);
  assert.match(deployScript, /expectedChromeExtensionVersion/);
  assert.match(guestInstallScript, /aglit-managed-chrome-extension-\{0\}\.tar/);
  assert.match(
    guestInstallScript,
    /tar\.exe -cf \$hostChromeExtensionArchive -C \$ChromeExtensionSource \./
  );
  assert.match(
    guestInstallScript,
    /tar\.exe -xf \$chromeExtensionPath -C \$chromeExtensionExtractPath/
  );
  assert.match(guestInstallScript, /Canonical Chrome extension version mismatch/);
  assert.match(guestInstallScript, /install-canonical-chrome-extension/);
  assert.match(guestInstallScript, /Installed Chrome extension version mismatch/);
});

test('Miki deploys directly to its bootstrappable host without a base VM image', () => {
  const miki = managedDeviceRegistry.find(device => device.deviceId === '9ebc83c5d85d7b0e');
  assert.ok(miki);
  assert.equal(miki.runtimeTarget, 'host');
  assert.equal(miki.vmName, undefined);
  assert.equal(miki.rolloutEnabled, true);
});

test('Windows guest bootstrap starts the VM before using PowerShell Direct', () => {
  assert.match(
    guestBootstrapScript,
    /function Ensure-ManagedWindowsVmRunning[\s\S]*?Start-VM -Name \$VmName[\s\S]*?Heartbeat/
  );
  assert.ok(
    guestBootstrapScript.indexOf('Ensure-ManagedWindowsVmRunning -VmName $VmName') <
      guestBootstrapScript.indexOf('Resolve-WorkingGuestCredential -VmName $VmName')
  );
});
