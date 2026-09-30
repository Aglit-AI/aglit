const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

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

function resolveManagedMacCodeSignKeychainPath() {
  const candidates = [
    process.env.CSC_KEYCHAIN,
    process.env.AGLIT_MANAGED_MAC_CODE_SIGN_KEYCHAIN,
    path.join(os.homedir(), 'Library', 'Keychains', 'aglit-signing.keychain-db'),
  ]
    .map(value => normalizeOptionalString(value))
    .filter(Boolean)
    .map(expandHomePath);

  return candidates.find(candidate => fs.existsSync(candidate)) || null;
}

function resolveManagedMacCodeSignKeychainPassword(keychainPath) {
  const explicitPassword = normalizeOptionalString(
    process.env.AGLIT_MANAGED_MAC_CODE_SIGN_KEYCHAIN_PASSWORD ||
      process.env.KEYCHAIN_PASSWORD ||
      process.env.ADMIN_PASSWORD
  );
  if (explicitPassword) {
    return explicitPassword;
  }
  return path.basename(keychainPath || '') === 'aglit-signing.keychain-db' ? 'admin' : null;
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

function prepareManagedMacSigningKeychain({ log = console.log, warn = console.warn } = {}) {
  const keychainPath = resolveManagedMacCodeSignKeychainPath();
  if (!keychainPath) {
    return null;
  }

  const password = resolveManagedMacCodeSignKeychainPassword(keychainPath);
  if (!password) {
    log(`Using managed macOS signing keychain: ${keychainPath}`);
    log(
      'No managed macOS signing keychain password configured; assuming keychain is already unlocked.'
    );
    return keychainPath;
  }

  // codesign can consult the login keychain during its integrity checks even
  // when the signing identity is explicitly scoped to the dedicated keychain.
  // A locked login keychain causes errSecInteractionNotAllowed over SSH.
  const loginKeychainPath = path.join(os.homedir(), 'Library', 'Keychains', 'login.keychain-db');
  if (
    path.basename(keychainPath) === 'aglit-signing.keychain-db' &&
    loginKeychainPath !== keychainPath &&
    fs.existsSync(loginKeychainPath)
  ) {
    const loginPassword =
      normalizeOptionalString(process.env.AGLIT_MANAGED_MAC_LOGIN_KEYCHAIN_PASSWORD) ||
      normalizeOptionalString(process.env.ADMIN_PASSWORD) ||
      normalizeOptionalString(process.env.KEYCHAIN_PASSWORD) ||
      password;
    const loginUnlock = runSecurityTool(
      ['unlock-keychain', '-p', loginPassword, loginKeychainPath],
      { allowFail: true }
    );
    if (loginUnlock === null) {
      warn(
        'Could not unlock the existing managed login keychain; codesign may require login-keychain access.'
      );
    }
  }

  runSecurityTool(['unlock-keychain', '-p', password, keychainPath]);
  const partitionListResult = runSecurityTool(
    [
      'set-key-partition-list',
      '-S',
      'apple-tool:,apple:,codesign:',
      '-s',
      '-k',
      password,
      keychainPath,
    ],
    { allowFail: true }
  );
  const privateKeyPartitionListResult = runSecurityTool(
    [
      'set-key-partition-list',
      '-t',
      'private',
      '-s',
      '-l',
      'Aglit AI',
      '-S',
      'apple-tool:,apple:,codesign:',
      '-k',
      password,
      keychainPath,
    ],
    { allowFail: true }
  );
  if (partitionListResult === null || privateKeyPartitionListResult === null) {
    warn(
      'Could not update every managed macOS signing key partition list; continuing because the key may already allow codesign access.'
    );
  }
  log(`Managed macOS signing keychain unlocked: ${keychainPath}`);
  return keychainPath;
}

module.exports = { prepareManagedMacSigningKeychain, runSecurityTool };
