const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { loadReleaseCredentials } = require('./release-credentials.cjs');

function normalizeOptionalString(value) {
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
}

function expandHomePath(value) {
  return String(value).replace(/^~(?=$|\/)/, process.env.HOME || '~');
}

function resolveManagedMacCodeSignKeychainPath(credentials) {
  const candidates = [
    process.env.CSC_KEYCHAIN,
    process.env.AGLIT_MANAGED_MAC_CODE_SIGN_KEYCHAIN,
    credentials.AGLIT_MANAGED_MAC_CODE_SIGN_KEYCHAIN,
    path.join(os.homedir(), 'Library', 'Keychains', 'aglit-signing.keychain-db'),
  ]
    .map(value => normalizeOptionalString(value))
    .filter(Boolean)
    .map(expandHomePath);

  return candidates.find(candidate => fs.existsSync(candidate)) || null;
}

function resolveManagedMacCodeSignKeychainPassword(credentials) {
  const explicitPassword = normalizeOptionalString(
    process.env.AGLIT_MANAGED_MAC_CODE_SIGN_KEYCHAIN_PASSWORD ||
      credentials.AGLIT_MANAGED_MAC_CODE_SIGN_KEYCHAIN_PASSWORD ||
      process.env.KEYCHAIN_PASSWORD ||
      process.env.ADMIN_PASSWORD
  );
  if (explicitPassword) {
    return explicitPassword;
  }
  return null;
}

function runSecurityTool(args, { allowFail = false } = {}) {
  const result = spawnSync('security', args, {
    cwd: path.resolve(__dirname, '../..'),
    encoding: 'utf8',
    timeout: 120_000,
  });
  if (result.status !== 0 && !allowFail) {
    const output = `${result.stdout || ''}${result.stderr || ''}`.trim();
    throw new Error(`security ${args[0]} failed${output ? `: ${output}` : ''}`);
  }
  if (result.status !== 0) {
    return null;
  }
  return `${result.stdout || ''}${result.stderr || ''}`;
}

function prepareManagedMacSigningKeychain({ log = console.log, warn = console.warn, requirePrivatePasswords = false } = {}) {
  const credentials = loadReleaseCredentials();
  if (requirePrivatePasswords && ['AGLIT_MANAGED_MAC_CODE_SIGN_KEYCHAIN_PASSWORD', 'AGLIT_MANAGED_MAC_LOGIN_KEYCHAIN_PASSWORD'].some(name => !normalizeOptionalString(credentials[name]))) {
    throw Error('Controller credential recovery requires both passwords in the original private release credential file; use the original GUI deployer session.');
  }
  const keychainPath = requirePrivatePasswords
    ? expandHomePath(credentials.AGLIT_MANAGED_MAC_CODE_SIGN_KEYCHAIN || path.join(os.homedir(), 'Library/Keychains/aglit-signing.keychain-db'))
    : resolveManagedMacCodeSignKeychainPath(credentials);
  if (requirePrivatePasswords && (keychainPath !== path.join(os.homedir(), 'Library/Keychains/aglit-signing.keychain-db') || !fs.existsSync(keychainPath))) throw Error('Original managed signing keychain unavailable; use the original GUI deployer session.');
  if (!keychainPath) {
    return null;
  }

  const password = requirePrivatePasswords ? credentials.AGLIT_MANAGED_MAC_CODE_SIGN_KEYCHAIN_PASSWORD : resolveManagedMacCodeSignKeychainPassword(credentials);
  if (!password) {
    log(`Using managed macOS signing keychain: ${keychainPath}`);
    log(
      'No managed macOS signing keychain password configured; assuming keychain is already unlocked.'
    );
    return keychainPath;
  }

  // Unlock both existing keychains through a short native-API process. The
  // credential stays on stdin; the original deploy process owns actual signing.
  const keychains = [{ path: keychainPath, password }];
  const loginKeychainPath = path.join(os.homedir(), 'Library', 'Keychains', 'login.keychain-db');
  if (requirePrivatePasswords && !fs.existsSync(loginKeychainPath)) throw Error('Original login keychain unavailable; use the original GUI deployer session.');
  if (path.basename(keychainPath) === 'aglit-signing.keychain-db' &&
      loginKeychainPath !== keychainPath && fs.existsSync(loginKeychainPath)) {
    keychains.unshift({
      path: loginKeychainPath,
      password: requirePrivatePasswords ? credentials.AGLIT_MANAGED_MAC_LOGIN_KEYCHAIN_PASSWORD : normalizeOptionalString(process.env.AGLIT_MANAGED_MAC_LOGIN_KEYCHAIN_PASSWORD) ||
        normalizeOptionalString(credentials.AGLIT_MANAGED_MAC_LOGIN_KEYCHAIN_PASSWORD) ||
        normalizeOptionalString(process.env.ADMIN_PASSWORD) ||
        normalizeOptionalString(process.env.KEYCHAIN_PASSWORD) || password,
    });
  }
  const unlock = spawnSync('/usr/bin/python3', [
    path.join(__dirname, 'managed-macos-unlock-keychains.py'),
  ], { input: JSON.stringify(keychains), encoding: 'utf8', timeout: 75_000 });
  if (unlock.error || unlock.status !== 0) {
    throw new Error('Managed macOS keychain unlock failed; existing signing access preserved.');
  }
  // Preserve the existing key-item ACLs and partition lists. Signing itself
  // remains the authority on whether the configured key permits this operation.
  log(`Managed macOS signing keychain unlocked: ${keychainPath}`);
  return keychainPath;
}

module.exports = { prepareManagedMacSigningKeychain, runSecurityTool };
