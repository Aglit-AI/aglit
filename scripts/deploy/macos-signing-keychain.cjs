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

function unlockExistingManagedKeychains(keychains) {
  const unlock = spawnSync('/usr/bin/python3', [
    path.join(__dirname, 'managed-macos-unlock-keychains.py'),
  ], { input: JSON.stringify(keychains), encoding: 'utf8', timeout: 75_000 });
  if (unlock.error || unlock.status !== 0) {
    throw new Error('Managed macOS keychain unlock failed; existing signing access preserved.');
  }
}

function unlockManagedMacLoginKeychain() {
  const credentials = loadReleaseCredentials();
  const password = credentials.AGLIT_MANAGED_MAC_LOGIN_KEYCHAIN_PASSWORD;
  const loginKeychainPath = path.join(os.homedir(), 'Library', 'Keychains', 'login.keychain-db');
  if (!normalizeOptionalString(password) || !fs.existsSync(loginKeychainPath)) throw Error('Controller credential recovery requires the login password in the original private release credential file and the original login keychain.');
  unlockExistingManagedKeychains([{ path: loginKeychainPath, password }]);
}

function prepareManagedMacSigningKeychain({ log = console.log, warn = console.warn } = {}) {
  const credentials = loadReleaseCredentials();
  const keychainPath = resolveManagedMacCodeSignKeychainPath(credentials);
  if (!keychainPath) {
    return null;
  }

  let password = resolveManagedMacCodeSignKeychainPassword(credentials);
  if (!password && keychainPath === path.join(os.homedir(), 'Library', 'Keychains', 'aglit-desktop-developer-id.keychain-db')) {
    const saved = require('../dev/deployer-secrets.cjs').readSecretJson('aglit-desktop-developer-id-signing-8DVJD3J343');
    if (saved.certificateSha1 !== '037d572d42c4c78722434cc7d3932889aae140b0' || typeof saved.pkcs12Password !== 'string' || !saved.pkcs12Password)
      throw Error('Original provisioned Desktop Developer ID credential required');
    password = require('node:crypto').createHmac('sha256', saved.pkcs12Password).update('aglit-desktop-release-keychain-v1').digest('base64url');
  }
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
  if (path.basename(keychainPath) === 'aglit-signing.keychain-db' &&
      loginKeychainPath !== keychainPath && fs.existsSync(loginKeychainPath)) {
    keychains.unshift({
      path: loginKeychainPath,
      password: normalizeOptionalString(process.env.AGLIT_MANAGED_MAC_LOGIN_KEYCHAIN_PASSWORD) ||
        normalizeOptionalString(credentials.AGLIT_MANAGED_MAC_LOGIN_KEYCHAIN_PASSWORD) ||
        normalizeOptionalString(process.env.ADMIN_PASSWORD) ||
        normalizeOptionalString(process.env.KEYCHAIN_PASSWORD) || password,
    });
  }
  unlockExistingManagedKeychains(keychains);
  // Preserve the existing key-item ACLs and partition lists. Signing itself
  // remains the authority on whether the configured key permits this operation.
  log(`Managed macOS signing keychain unlocked: ${keychainPath}`);
  return keychainPath;
}

module.exports = { prepareManagedMacSigningKeychain, unlockManagedMacLoginKeychain, runSecurityTool };
