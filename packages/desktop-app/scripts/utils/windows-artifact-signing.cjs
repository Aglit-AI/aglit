'use strict';
// Azure Artifact Signing (formerly Trusted Signing) for Windows Desktop builds.
//
// Smart App Control and WDAC check every PE image Windows loads, not only the
// main exe, so a signed build signs every unsigned PE file it ships and then
// refuses to finish unless every PE file in the app tree has a valid signature.
// Vendor files that are already validly signed (node.exe, codex.exe,
// cloudflared.exe, Microsoft DLLs...) keep their original publisher.
//
// Only non-secret settings come from the environment. The service principal
// secret stays in the runner's Windows Credential Manager and is read by the
// signing PowerShell child only; it never enters Node, logs or the repository.
// Setup: docs/operations/windows-artifact-signing.md
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {execFileSync} = require('node:child_process');
const {createHash} = require('node:crypto');
const pe = require('./pe-authenticode.cjs');

const NAMES = Object.freeze({
  endpoint: 'AGLIT_WINDOWS_ARTIFACT_SIGNING_ENDPOINT',
  accountName: 'AGLIT_WINDOWS_ARTIFACT_SIGNING_ACCOUNT',
  certificateProfileName: 'AGLIT_WINDOWS_ARTIFACT_SIGNING_PROFILE',
  publisherSubject: 'AGLIT_WINDOWS_ARTIFACT_SIGNING_PUBLISHER',
  publisherProfileEku: 'AGLIT_WINDOWS_ARTIFACT_SIGNING_PROFILE_EKU',
  credentialTarget: 'AGLIT_WINDOWS_ARTIFACT_SIGNING_CREDENTIAL',
  azurePowerShellPrincipal: 'AGLIT_WINDOWS_ARTIFACT_SIGNING_AZURE_POWERSHELL_PRINCIPAL',
});
const ENVIRONMENT_NAMES = Object.freeze(Object.values(NAMES));
const DEFAULT_CREDENTIAL_TARGET = 'Aglit/AzureArtifactSigning';
// Get-AuthenticodeSignature quotes RDN values that contain commas:
// CN="Aglit AI, Inc.", O="Aglit AI, Inc.", ...
const AGLIT_PUBLISHER = /(?:^|,\s*)CN="?Aglit AI(?:[,"]|$)/;
// Artifact Signing leaf certificates are issued by Microsoft's ID Verified CS CAs.
const ARTIFACT_SIGNING_ISSUER = /(?:^|,\s*)CN="?Microsoft ID Verified CS /;
// Azure Public Trust profile 'allen-windows-public' during the publisher transition.
const TEMPORARY_DESKTOP_PROFILE_EKU = '1.3.6.1.4.1.311.97.671679781.663151708.525747025.49833456';
const ARTIFACT_SIGNING_PUBLIC_TRUST_EKU = '1.3.6.1.4.1.311.97.1.0';
const ARTIFACT_SIGNING_PROFILE_EKU = /^1\.3\.6\.1\.4\.1\.311\.97(?:\.(?:0|[1-9][0-9]{0,9})){4}$/;
const SCRIPT = path.join(__dirname, 'windows-artifact-signing.ps1');
const AZURE_POWERSHELL_TIMEOUT = /^Azure\.Identity\.(?:CredentialUnavailableException|AuthenticationFailedException): (?:AzurePowerShellCredential authentication failed: )?Azure PowerShell authentication timed out\.\r?$/m;
const fail = message => { throw Error('Windows Artifact Signing: ' + message); };

/** Validate the non-secret Artifact Signing selection (also used by the native input contract). */
function parseSettings(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail('settings required');
  const {endpoint, accountName, certificateProfileName, publisherSubject, publisherProfileEku, credentialTarget, azurePowerShellPrincipal} = value;
  if (typeof endpoint !== 'string' || !/^https:\/\/[a-z0-9]+\.codesigning\.azure\.net\/?$/.test(endpoint)) fail('endpoint must be https://<region>.codesigning.azure.net/');
  if (typeof accountName !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9-]{1,62}[A-Za-z0-9]$/.test(accountName)) fail('account name required');
  if (typeof certificateProfileName !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9-]{1,98}[A-Za-z0-9]$/.test(certificateProfileName)) fail('certificate profile name required');
  if (publisherSubject !== undefined && (typeof publisherSubject !== 'string' || publisherSubject.length > 1024 ||
      /[\r\n\0]/.test(publisherSubject) || (!AGLIT_PUBLISHER.test(publisherSubject) && publisherProfileEku !== TEMPORARY_DESKTOP_PROFILE_EKU))) fail('publisher subject is not admitted for this profile');
  if (publisherProfileEku !== undefined && (typeof publisherProfileEku !== 'string' || !ARTIFACT_SIGNING_PROFILE_EKU.test(publisherProfileEku))) fail('invalid Public Trust certificate profile EKU');
  const guid = '[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}';
  if (azurePowerShellPrincipal !== undefined &&
      (credentialTarget !== undefined || typeof azurePowerShellPrincipal !== 'string' ||
        !new RegExp('^' + guid + '/' + guid + '$', 'i').test(azurePowerShellPrincipal)))
    fail('Azure PowerShell authentication requires a tenant/application pair and a single credential source');
  if (credentialTarget !== undefined &&
      (typeof credentialTarget !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/.test(credentialTarget))) fail('credential target name invalid');
  return Object.freeze({endpoint, accountName, certificateProfileName, publisherSubject, publisherProfileEku,
    ...(azurePowerShellPrincipal === undefined ? {credentialTarget: credentialTarget ?? DEFAULT_CREDENTIAL_TARGET} : {azurePowerShellPrincipal})});
}

/** Settings from the environment; null when Artifact Signing is not selected. */
function settings(env = process.env) {
  const set = name => typeof env[name] === 'string' && env[name] !== '';
  if (!ENVIRONMENT_NAMES.some(set)) return null;
  if (![NAMES.endpoint, NAMES.accountName, NAMES.certificateProfileName].every(set)) fail('endpoint, account and profile must all be set');
  return parseSettings(Object.fromEntries(Object.entries(NAMES).filter(([, name]) => set(name)).map(([key, name]) => [key, env[name]])));
}

function powershell() {
  return path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
}
function run(mode, files, value) {
  if (process.platform !== 'win32') fail('native Windows signer required');
  for (const file of files) if (!path.isAbsolute(file) || /[\r\n,]/.test(file)) fail('unsupported file path ' + JSON.stringify(file));
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-artifact-signing-'));
  const catalog = path.join(directory, 'files.txt');
  try {
    // SignTool requires extended-length paths past Windows MAX_PATH. Inspection
    // keeps the original paths so its results can still be compared exactly.
    const catalogPaths = mode === 'Sign' ? files.map(file => file.length >= 260 ? path.toNamespacedPath(file) : file) : files;
    fs.writeFileSync(catalog, catalogPaths.join('\r\n') + '\r\n', {mode: 0o600, flag: 'wx'});
    const args = ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', SCRIPT, '-Mode', mode, '-Catalog', catalog];
    if (mode === 'Sign') {
      args.push('-Endpoint', value.endpoint, '-Account', value.accountName, '-CertificateProfile', value.certificateProfileName);
      if (value.azurePowerShellPrincipal !== undefined) args.push('-AzurePowerShellPrincipal', value.azurePowerShellPrincipal);
      else args.push('-CredentialTarget', value.credentialTarget);
    }
    const options = {encoding: 'utf8', stdio: ['ignore', 'pipe', mode === 'Sign' ? 'pipe' : 'inherit'], windowsHide: true,
      maxBuffer: 64 * 1024 * 1024, timeout: Math.max(10 * 60 * 1000, files.length * 60 * 1000)};
    try {
      const output = execFileSync(powershell(), args, options);
      if (mode === 'Sign' && output) process.stdout.write(output);
      return output;
    } catch (error) {
      if (mode === 'Sign') {
        if (error.stdout) process.stdout.write(error.stdout);
        if (error.stderr) process.stderr.write(error.stderr);
        if (Number.isInteger(error.status)) console.error('[windows-artifact-signing] Signer exited with code ' + error.status + '.');
      }
      throw error;
    }
  } finally { fs.rmSync(directory, {recursive: true, force: true}); }
}
function inspect(files) {
  if (!files.length) return [];
  const rows = run('Inspect', files).split(/\r?\n/).filter(Boolean).map(line => JSON.parse(line));
  if (rows.length !== files.length || rows.some((row, index) => row.path !== files[index])) fail('incomplete signature inspection');
  return rows;
}
function matchesPublisher(row, value) {
  if (row.status !== 'Valid' || (value.publisherSubject !== undefined && row.subject !== value.publisherSubject)) return false;
  if (value.publisherProfileEku !== undefined &&
      (!row.timestamped || !row.microsoftRoot || !row.ekus.includes(ARTIFACT_SIGNING_PUBLIC_TRUST_EKU) ||
        !row.ekus.includes(value.publisherProfileEku))) return false;
  return value.publisherProfileEku === TEMPORARY_DESKTOP_PROFILE_EKU ||
    (AGLIT_PUBLISHER.test(row.subject || '') && ARTIFACT_SIGNING_ISSUER.test(row.issuer || ''));
}

const signedHere = new Set();
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
function signFiles(files, value) {
  const unsigned = new Map();
  for (const file of new Set(files.map(file => path.resolve(file)))) {
    if (!pe.isPeFile(file)) fail('not a PE image: ' + file);
    const bytes = fs.readFileSync(file);
    if (pe.clearMissingCertificateTable(bytes)) fs.writeFileSync(file, bytes);
    if (pe.signatureSize(bytes) === 0) unsigned.set(file, digest(bytes));
  }
  const pending = [...unsigned.keys()];
  if (!pending.length) return [];
  let remaining = pending;
  for (let retry = 0; remaining.length; retry++) {
    try {
      run('Sign', remaining, value);
      break;
    } catch (error) {
      if (!Number.isInteger(error.status) || error.signal) throw error;
      const output = (error.stdout || '') + '\n' + (error.stderr || '');
      const retryable = retry < 2 && value.azurePowerShellPrincipal && error.status === 1 &&
        AZURE_POWERSHELL_TIMEOUT.test(output);
      if (!retryable && !/^Trusted Signing completed successfully\r?$/m.test(output)) throw error;
      // SignTool can finish before its wrapper exits or a later token request
      // fails. Validate each completed signature independently. Retry only
      // the original byte-identical inputs still reported as unsigned.
      remaining = inspect(remaining).filter(row => {
        if (row.status === 'NotSigned') {
          if (digest(fs.readFileSync(row.path)) !== unsigned.get(row.path)) fail('unsigned file changed after an Azure token timeout');
          return true;
        }
        if (!row.timestamped || !matchesPublisher(row, value)) fail('invalid signature after a signer exit');
        return false;
      }).map(row => row.path);
      if (remaining.length) {
        if (!retryable) throw error;
        console.log('[windows-artifact-signing] Azure PowerShell token timeout. Retrying ' + remaining.length + ' unsigned files.');
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 2000 * (retry + 1));
      } else {
        console.log('[windows-artifact-signing] Verified the complete signed catalog after the signer exited.');
      }
    }
  }
  const rows = inspect(pending);
  const wrong = rows.filter(row => !matchesPublisher(row, value));
  if (wrong.length) fail('unexpected signature after signing:\n' + wrong.map(row => `  ${row.status} ${row.subject || '-'} ${row.path}`).join('\n'));
  for (const file of pending) signedHere.add(file);
  return pending;
}

function walk(root) {
  const found = [];
  const visit = directory => {
    for (const entry of fs.readdirSync(directory, {withFileTypes: true})) {
      const file = path.join(directory, entry.name);
      if (entry.isSymbolicLink()) fail('links are not admitted in the signed tree: ' + file);
      if (entry.isDirectory()) visit(file);
      else if (entry.isFile() && pe.isPeFile(file)) found.push(file);
    }
  };
  visit(root);
  return found.sort();
}

/**
 * afterSign: sign every PE file electron-builder left unsigned (Electron's
 * DLLs, Python, .pyd, .node addons, helpers copied after its own pass), then
 * require a valid signature on every PE file in the tree.
 */
async function signTree(appOutDir, value) {
  const files = walk(appOutDir);
  const signed = signFiles(files, value);
  const rows = inspect(files);
  const invalid = rows.filter(row => row.status !== 'Valid');
  const ownWrong = rows.filter(row => signedHere.has(path.resolve(row.path)) && !matchesPublisher(row, value));
  if (invalid.length || ownWrong.length) {
    fail('every shipped PE file must carry a valid signature:\n' +
      [...invalid, ...ownWrong].map(row => `  ${row.status} ${row.subject || '-'} ${path.relative(appOutDir, row.path)}`).join('\n'));
  }
  const vendors = new Map();
  for (const row of rows) if (!signedHere.has(path.resolve(row.path))) {
    const name = (row.subject || '').split(/,\s*(?=[A-Z]+=)/)[0];
    vendors.set(name, (vendors.get(name) || 0) + 1);
  }
  console.log(`[windows-artifact-signing] ${files.length} PE files valid: ${signedHere.size} release-signed (${signed.length} in the tree pass), ` +
    [...vendors].map(([name, count]) => `${count} ${name}`).join(', '));
}

/** Electron-builder custom signer: signs the files electron-builder itself signs (exe, installer, uninstaller). */
function signtoolHook(value) {
  return async configuration => { signFiles([configuration.path], value); };
}

/** Wire Artifact Signing into an electron-builder config. Returns false when not selected. */
function configure(config, packageDirectory, value = settings()) {
  if (!value) return false;
  if (process.platform !== 'win32' || process.arch !== 'x64') fail('native Windows x64 build required');
  const certificateSigners = ['CSC_LINK', 'WIN_CSC_LINK', 'CSC_KEY_PASSWORD', 'WIN_CSC_KEY_PASSWORD', 'WIN_CERT_SUBJECT', 'WIN_CERT_SHA1',
    'WIN_CERTIFICATE_SUBJECT', 'WIN_CERTIFICATE_SHA1', 'AGLIT_WIN_CERT_SUBJECT', 'AGLIT_WIN_CERT_SHA1'];
  const options = config.win?.signtoolOptions || {};
  if (certificateSigners.some(name => Boolean(process.env[name])) || options.certificateSubjectName || options.certificateSha1 ||
      options.certificateFile || options.sign || config.win?.azureSignOptions) fail('choose one Windows signer');
  if (process.env.SKIP_CODE_SIGNING === '1' || process.env.AGLIT_GITHUB_WINDOWS_SIGNING_POLICY) fail('signing is disabled for this build');
  config.forceCodeSigning = true;
  config.win = {...config.win, signAndEditExecutable: true, signtoolOptions: {
    ...(options.publisherName ? {publisherName: options.publisherName} : {}),
    signingHashAlgorithms: ['sha256'],
    sign: signtoolHook(value),
  }};
  const previous = config.afterSign;
  const loaded = previous === undefined ? null : typeof previous === 'function' ? previous : require(path.resolve(packageDirectory, previous));
  const callable = loaded === null ? async () => {} : typeof loaded === 'function' ? loaded : loaded.default;
  if (typeof callable !== 'function') fail('callable afterSign hook required');
  config.afterSign = async context => {
    await callable(context);
    if (context.electronPlatformName === 'win32') await signTree(context.appOutDir, value);
  };
  console.log(`[electron-builder] Windows Artifact Signing: ${value.accountName}/${value.certificateProfileName}`);
  return true;
}

module.exports = {NAMES, ENVIRONMENT_NAMES, DEFAULT_CREDENTIAL_TARGET, AGLIT_PUBLISHER, parseSettings, settings, configure, signFiles, signTree};
