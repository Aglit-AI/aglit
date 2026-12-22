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
const crypto = require('node:crypto');
const {execFileSync, spawnSync} = require('node:child_process');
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
    const options = {encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'], windowsHide: true,
      maxBuffer: 64 * 1024 * 1024, timeout: Math.max(10 * 60 * 1000, files.length * 60 * 1000)};
    if (mode === 'Inspect') return execFileSync(powershell(), args, options);
    options.stdio[2] = 'pipe';
    const result = spawnSync(powershell(), args, options);
    if (result.stdout) process.stdout.write(result.stdout);
    if (result.stderr) process.stderr.write(result.stderr);
    if (result.error) throw result.error;
    if (result.status !== 0) {
      const error = new Error('Windows Artifact Signing exited with ' + (result.signal || result.status));
      const output = (result.stdout || '') + '\n' + (result.stderr || '');
      error.azurePowerShellAuthenticationTimedOut = /Azure PowerShell authentication timed out/i.test(output);
      error.signerReportedCompletion = !result.signal && Number.isInteger(result.status) &&
        /^Trusted Signing completed successfully\r?$/m.test(output);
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

function verifyPublisher(files, value) {
  const wrong = inspect(files).filter(row => !matchesPublisher(row, value));
  if (wrong.length) fail('unexpected signature after signing:\n' + wrong.map(row => `  ${row.status} ${row.subject || '-'} ${row.path}`).join('\n'));
}

// Most shipped PE files (Python, ffmpeg, native addons) are byte-identical in
// both Desktop identities and in every release. Keep each verified signed copy
// under the hash of its unsigned image. A copy is used only when it equals the
// file apart from the signature and Windows still reports our publisher and a
// timestamp, so the store itself is never trusted.
const SIGNED_COPY_DAYS = 30;
const SIGNED_COPY_MAX_BYTES = 128 * 1024 * 1024;
const signedCopyPath = (file, bytes, value) => path.join(os.homedir(), '.aglit-ai', 'pipelines', 'signed-files',
  crypto.createHash('sha256').update(JSON.stringify([value.accountName, value.certificateProfileName, value.publisherProfileEku ?? null, value.publisherSubject ?? null])).digest('hex').slice(0, 16),
  pe.unsignedImageSha256(bytes) + path.extname(file).toLowerCase());

/** Sign from earlier verified copies; returns the files that are now signed. */
function reuseSignedCopies(files, value) {
  const originals = new Map();
  const restore = file => { fs.writeFileSync(file, originals.get(file)); originals.delete(file); };
  try {
    for (const file of files) {
      const bytes = fs.readFileSync(file);
      if (bytes.length > SIGNED_COPY_MAX_BYTES) continue;
      const copy = signedCopyPath(file, bytes, value);
      if (!fs.existsSync(copy)) continue;
      const signed = fs.readFileSync(copy);
      let same = false;
      try { same = pe.isSignedCopyOf(signed, bytes); } catch { /* A damaged copy is signed again and replaced. */ }
      if (!same) continue;
      originals.set(file, bytes);
      fs.writeFileSync(file, signed);
      const now = new Date();
      fs.utimesSync(copy, now, now);
    }
    const candidates = [...originals.keys()];
    const rows = inspect(candidates);
    candidates.forEach((file, index) => { if (!rows[index].timestamped || !matchesPublisher(rows[index], value)) restore(file); });
    return new Set(originals.keys());
  } catch (error) {
    // Signing from scratch is always available, so start from the original bytes.
    for (const file of [...originals.keys()]) restore(file);
    console.warn('[windows-artifact-signing] Earlier signed copies not used: ' + String(error?.message || error).slice(0, 300));
    return new Set();
  }
}

/** Keep verified signed files for later builds and drop copies nobody used for 30 days. */
function keepSignedCopies(files, value) {
  try {
    let directory;
    for (const file of files) {
      const bytes = fs.readFileSync(file);
      if (bytes.length > SIGNED_COPY_MAX_BYTES) continue;
      const copy = signedCopyPath(file, bytes, value);
      directory = path.dirname(copy);
      fs.mkdirSync(directory, {recursive: true});
      const pending = copy + '.' + process.pid + '.tmp';
      fs.writeFileSync(pending, bytes);
      fs.renameSync(pending, copy);
    }
    if (!directory) return;
    const oldest = Date.now() - SIGNED_COPY_DAYS * 24 * 60 * 60 * 1000;
    for (const name of fs.readdirSync(directory)) {
      const copy = path.join(directory, name);
      if (/^[a-f0-9]{64}(?:\.[a-z0-9.]+)?$/.test(name) && fs.statSync(copy).mtimeMs < oldest) fs.rmSync(copy);
    }
  } catch (error) { console.warn('[windows-artifact-signing] Signed copies not kept: ' + String(error?.message || error).slice(0, 300)); }
}

const signedHere = new Set();
function signFiles(files, value) {
  const startedAt = Date.now();
  const pending = [...new Set(files.map(file => path.resolve(file)))].filter(file => {
    if (!pe.isPeFile(file)) fail('not a PE image: ' + file);
    const bytes = fs.readFileSync(file);
    if (pe.clearMissingCertificateTable(bytes)) fs.writeFileSync(file, bytes);
    return pe.signatureSize(bytes) === 0;
  });
  if (!pending.length) return [];
  const reused = reuseSignedCopies(pending, value);
  const fresh = pending.filter(file => !reused.has(file));
  let unsigned = fresh;
  for (let attempt = 1; unsigned.length > 0; attempt++) {
    try {
      run('Sign', unsigned, value);
      break;
    } catch (error) {
      // The wrapper can exit after SignTool writes its signature. Only the
      // complete catalog's native publisher and timestamp proof can recover it.
      if (error.signerReportedCompletion && inspect(unsigned).every(row => row.timestamped && matchesPublisher(row, value))) {
        console.warn('[windows-artifact-signing] Verified the complete signed catalog after the signer exited.');
        break;
      }
      if (!value.azurePowerShellPrincipal || !error.azurePowerShellAuthenticationTimedOut || attempt >= 3) throw error;
      // TrustedSigning signs a catalog in order. Keep signatures already
      // written and check every original file against the publisher below.
      unsigned = unsigned.filter(file => pe.signatureSize(fs.readFileSync(file)) === 0);
      if (unsigned.length) {
        console.warn('[windows-artifact-signing] Azure PowerShell authentication timed out. Retrying ' + unsigned.length + ' unsigned file(s).');
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 2500 * attempt);
      }
    }
  }
  verifyPublisher(fresh, value);
  keepSignedCopies(fresh, value);
  for (const file of pending) signedHere.add(file);
  console.log(`[windows-artifact-signing] signed ${fresh.length}, reused ${reused.size} verified signed copies in ${((Date.now() - startedAt) / 1000).toFixed(1)}s`);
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
  let finish = () => {};
  try { finish = require('../../../../scripts/deploy/build-stage.cjs').startStage('desktop-windows', 'sign-tree'); } catch { /* Timing never decides signing. */ }
  let status = 'failed';
  try { signTreeFiles(appOutDir, value); status = 'succeeded'; }
  finally { try { finish(status); } catch { /* Timing never decides signing. */ } }
}
function signTreeFiles(appOutDir, value) {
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

module.exports = {NAMES, ENVIRONMENT_NAMES, DEFAULT_CREDENTIAL_TARGET, AGLIT_PUBLISHER, parseSettings, settings, configure, signFiles, signTree, verifyPublisher};
