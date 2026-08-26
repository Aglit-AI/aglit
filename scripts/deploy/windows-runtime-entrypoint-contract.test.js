const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const assert = require('node:assert/strict');

const installerPath = path.join(__dirname, 'install-managed-windows-app.ps1');
const installer = fs.readFileSync(installerPath, 'utf8');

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
