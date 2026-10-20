'use strict';

// Consume the standard downloadable/updater ZIP. Never rebuild, patch or re-sign it.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');
const { createRequire } = require('node:module');

function assertNoPrivateAsarState(filename) {
  const asar = createRequire(path.resolve(__dirname, '../../packages/desktop-app/package.json'))('@electron/asar');
  const entries = asar.listPackage(filename);
  if (entries.length > 200000) throw new Error('Shared release ASAR inventory limit exceeded');
  const forbidden = new Set(['.git', '.codex', '.ssh', 'codex-home', 'codex-proxy-home',
    'auth.json', 'sdk-ipc.json', 'credentials.json', 'app-rsa-key.pem']);
  for (const entry of entries) {
    const normalized = entry.split(path.sep).join('/');
    const relative = normalized.startsWith('/') ? normalized.slice(1) : normalized;
    // ASAR uses the host path separator for header lookup. Normalize only for
    // policy matching; pass native separators back to its metadata/file API.
    const nativeRelative = relative.split('/').join(path.sep);
    const parts = normalized.split('/').filter(Boolean).map(part => part.toLowerCase());
    const leaf = parts.at(-1) || '';
    if (parts.some(part => forbidden.has(part) || part === '.env' || part.startsWith('.env.')) ||
        /\.(pfx|p12|keychain|keychain-db)$/.test(leaf)) {
      throw new Error('Private credential state in shared release ASAR; contents withheld');
    }
    if (['cookies', 'login data'].includes(leaf) && Number.isInteger(asar.statFile(filename, nativeRelative).size)) {
      throw new Error('Browser credential state in shared release ASAR; contents withheld');
    }
    if (/\.(pem|key)$/.test(leaf)) {
      const metadata = asar.statFile(filename, nativeRelative);
      if (metadata.link || !Number.isInteger(metadata.size) || metadata.size > 1024 * 1024) {
        throw new Error('Invalid or unbounded key resource in shared release ASAR');
      }
      if (/-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE KEY-----/.test(asar.extractFile(filename, nativeRelative).toString('utf8'))) {
        throw new Error('Private key in shared release ASAR; contents withheld');
      }
    }
  }
}

function command(program, args, options = {}) {
  const result = spawnSync(program, args, {
    encoding: 'utf8', timeout: 120000, maxBuffer: 1024 * 1024, ...options,
  });
  if (result.error || result.status !== 0) {
    throw new Error(`${program} failed: ${result.error?.message || result.stderr || 'nonzero exit'}`);
  }
  return result.stdout.trim();
}

function hashFile(filename) {
  const hash = crypto.createHash('sha256');
  const fd = fs.openSync(filename, 'r');
  const buffer = Buffer.alloc(128 * 1024);
  try {
    let count;
    while ((count = fs.readSync(fd, buffer, 0, buffer.length, null))) hash.update(buffer.subarray(0, count));
  } finally { fs.closeSync(fd); }
  return hash.digest('hex');
}

function validateSharedReleaseOptions(options) {
  if (!options || typeof options !== 'object' || Array.isArray(options) ||
      Object.keys(options).some(key => !['archive', 'sha256', 'source', 'platform', 'allowUnsignedWindows', 'allowUnnotarizedManagedMac'].includes(key)) ||
      (options.allowUnsignedWindows !== undefined && typeof options.allowUnsignedWindows !== 'boolean') ||
      (options.allowUnsignedWindows && options.platform !== 'win') ||
      (options.allowUnnotarizedManagedMac !== undefined && typeof options.allowUnnotarizedManagedMac !== 'boolean') ||
      (options.allowUnnotarizedManagedMac && options.platform !== 'mac') ||
      typeof options.archive !== 'string' || !path.isAbsolute(options.archive) ||
      !options.archive.toLowerCase().endsWith('.zip') ||
      typeof options.sha256 !== 'string' || typeof options.source !== 'string' ||
      !/^[a-f0-9]{64}$/.test(options.sha256 || '') ||
      !/^[a-f0-9]{40}$/.test(options.source || '') || !['mac', 'win'].includes(options.platform)) {
    throw new Error('Shared release requires an absolute ZIP path, reviewed SHA-256, source commit and mac/win platform');
  }
}

function prepareSharedReleasePayload(options) {
  validateSharedReleaseOptions(options);
  const stat = fs.lstatSync(options.archive);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size < 1 || stat.size > 8 * 1024 ** 3) {
    throw new Error('Shared release ZIP must be a bounded regular file');
  }
  if (options.platform === 'mac' && (process.platform !== 'darwin' || process.arch !== 'arm64')) {
    throw new Error('Mac shared release validation requires a native Apple silicon builder');
  }
  // Windows ZIP bytes can be transported from macOS; the existing Windows full-bundle
  // verifier checks its native PE files and compiled manifest before any host is touched.
  const temporary = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'aglit-shared-release-'));
  const dispose = () => fs.rmSync(temporary, { recursive: true, force: true });
  try {
    const freeBytes = () => { const disk = fs.statfsSync(temporary); return disk.bavail * disk.bsize; };
    const reserveBytes = 2 * 1024 ** 3;
    if (freeBytes() < stat.size + reserveBytes) throw new Error('Insufficient disk headroom for shared release archive validation');
    const archive = path.join(temporary, 'release.zip');
    fs.copyFileSync(options.archive, archive, fs.constants.COPYFILE_EXCL);
    if (hashFile(archive) !== options.sha256) throw new Error('Shared release ZIP SHA-256 mismatch');
    const inspection = JSON.parse(command(process.env.AGLIT_RELEASE_PYTHON || (process.platform === 'win32' ? 'python' : 'python3'),
      [path.join(__dirname, 'inspect-shared-release-zip.py'), archive, options.platform]));
    if (!Number.isSafeInteger(inspection.expandedBytes) || inspection.expandedBytes < 1 ||
        freeBytes() < inspection.expandedBytes + reserveBytes) throw new Error('Insufficient disk headroom for expanded shared release validation');
    const extracted = path.join(temporary, 'app');
    fs.mkdirSync(extracted);
    if (process.platform === 'darwin') {
      command('/usr/bin/ditto', ['-x', '-k', archive, extracted], { timeout: 600000 });
    } else if (process.platform === 'win32') {
      command('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
        '$ErrorActionPreference="Stop"; Expand-Archive -LiteralPath $env:AGLIT_RELEASE_ARCHIVE -DestinationPath $env:AGLIT_RELEASE_DESTINATION'],
      { timeout: 600000, env: { ...process.env, AGLIT_RELEASE_ARCHIVE: archive, AGLIT_RELEASE_DESTINATION: extracted } });
    } else {
      throw new Error('Shared release extraction requires macOS or Windows');
    }
    if (options.platform === 'win') {
      assertNoPrivateAsarState(path.join(extracted, 'resources/app.asar'));
      const payload = require('./managed-windows-full-bundle.cjs').prepareManagedWindowsFullBundle(extracted, options.source,
        { sharedInstallerSha256: options.sha256, allowUnsignedWindows: options.allowUnsignedWindows === true });
      payload.extraArgs.push('--shared-installer-archive', archive);
      if (process.platform === 'win32') {
        command('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
          '$s=Get-AuthenticodeSignature -LiteralPath $env:AGLIT_RELEASE_EXECUTABLE; $unsigned=$env:AGLIT_RELEASE_ALLOW_UNSIGNED -eq "1" -and $s.Status -eq "NotSigned"; if(-not $unsigned -and ($s.Status -ne "Valid" -or $s.SignerCertificate.Subject -notmatch "(?:^|,\\s*)CN=Aglit AI(?:,|$)")){throw "Shared Windows app signature invalid"}'],
        { env: { ...process.env, AGLIT_RELEASE_EXECUTABLE: path.join(extracted, 'Aglit AI.exe'), AGLIT_RELEASE_ALLOW_UNSIGNED: options.allowUnsignedWindows === true ? '1' : '0' } });
      }
      return { payload, dispose };
    }
    const app = path.join(extracted, 'Aglit AI.app');
    assertNoPrivateAsarState(path.join(app, 'Contents/Resources/app.asar'));
    command('/usr/bin/codesign', ['--verify', '--deep', '--strict', app]);
    if(!options.allowUnnotarizedManagedMac)command('/usr/sbin/spctl', ['--assess', '--type', 'execute', app]);
    if(options.allowUnnotarizedManagedMac){
      const result=spawnSync('/usr/bin/codesign',['--display','--verbose=4',app],{encoding:'utf8',timeout:15000,maxBuffer:65536});
      const flags=[...(result.stderr||'').matchAll(/^CodeDirectory .*?flags=0x([a-f0-9]+)/gmi)];
      if(result.status!==0||!/^Authority=Developer ID Application:/m.test(result.stderr)||!/^TeamIdentifier=8DVJD3J343$/m.test(result.stderr)||flags.length!==1||!(parseInt(flags[0][1],16)&0x10000))throw Error('Signed managed Mac VM publisher or hardened runtime mismatch');
    }
    const plist = path.join(app, 'Contents', 'Info.plist');
    if (command('/usr/libexec/PlistBuddy', ['-c', 'Print :CFBundleIdentifier', plist]) !== 'ai.aglit.desktop') {
      throw new Error('Shared Mac app identity mismatch');
    }
    const build = JSON.parse(fs.readFileSync(path.join(app, 'Contents/Resources/app.asar.unpacked/dist-electron/desktop-app/build-info.json'), 'utf8'));
    if (build.gitCommit !== options.source || build.dirty !== false || !/^[a-f0-9]{64}$/.test(build.fingerprint || '')) {
      throw new Error('Shared Mac app must be a clean build of the reviewed source commit');
    }
    const nativeRoot = path.join(app, 'Contents/Resources/app.asar.unpacked/dist-electron/desktop-app');
    for (const relativePath of ['bin/screen-capture-helper', 'bin/screen-capture-helper.app/Contents/MacOS/screen-capture-helper']) {
      const entries = Array.isArray(build.files) ? build.files.filter(file => file.path === relativePath) : [];
      const filename = path.join(nativeRoot, relativePath);
      const stat = fs.lstatSync(filename);
      if (entries.length !== 1 || !stat.isFile() || stat.isSymbolicLink() ||
          entries[0].bytes !== stat.size || entries[0].sha256 !== hashFile(filename)) {
        throw new Error(`Shared Mac native provenance mismatch: ${relativePath}`);
      }
    }
    return { payload: { sourceApp: app, mode: 'full', extraArgs: ['--no-sign'] }, dispose };
  } catch (error) { dispose(); throw error; }
}

module.exports = { prepareSharedReleasePayload, validateSharedReleaseOptions };
