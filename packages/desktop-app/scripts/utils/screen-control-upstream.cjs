'use strict';
// Open Computer Use 1.1.3 source, built into our permission-owner executable.
// The npm distribution remains immutable and is never re-signed or patched.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const {execFileSync} = require('node:child_process');
const revision = '24b8985c9d713947243846f52e0861d0412035b6';
const archiveSHA256 = '4f00eb9fc0b44895b3495d3d96bb38cd2aa7ec21b0b2cfae5ba631d7fe38c07a';
const digest = bytes => crypto.createHash('sha256').update(bytes).digest('hex');

function replaceOnce(source, before, after) {
  if (source.split(before).length !== 2) throw Error('Pinned Open Computer Use source patch no longer matches');
  return source.replace(before, after);
}
function patchPermissions(source) {
  source = replaceOnce(source,
`        let persisted = TCCAuthorizationStore.current
        let runtimeAccessibilityTrusted = AXIsProcessTrusted()
        let runtimeScreenCaptureGranted = CGPreflightScreenCaptureAccess()

        return PermissionDiagnostics(
            accessibilityTrusted: permissionGranted(
                persisted: persisted.accessibility,
                runtime: runtimeAccessibilityTrusted
            ),
            screenCaptureGranted: permissionGranted(
                persisted: persisted.screenRecording,
                runtime: runtimeScreenCaptureGranted
            )
        )`,
`        // Aglit: only the executing Screen Control process can attest its grants.
        // Never borrow a canonical upstream app's persisted TCC record.
        return PermissionDiagnostics(
            accessibilityTrusted: AXIsProcessTrusted(),
            screenCaptureGranted: CGPreflightScreenCaptureAccess()
        )`);
  source = replaceOnce(source,
`        let runningBundleURL = resolvedMainAppBundleURL()
        return preferredPermissionAppBundleURL(
            preferredInstalledBundleURL: preferredInstalledAppBundleURL(),
            runningBundleURL: runningBundleURL,
            fallbackDevelopmentBundleURL: fallbackDevelopmentAppBundleURL(),
            preferRunningBundle: runningBundleURL != nil
        )`,
`        return Bundle.main.bundleURL`);
  source = replaceOnce(source,
`        let runningBundleURL = resolvedMainAppBundleURL()
        let mainBundleIdentifier = resolvedBundleIdentifier(for: runningBundleURL) ?? Bundle.main.bundleIdentifier
        return permissionClients(
            primaryBundleURL: currentAppBundleURL(),
            runningBundleURL: runningBundleURL,
            mainBundleIdentifier: mainBundleIdentifier,
            includeCanonicalBundleIdentifier: !isDevelopmentBundleIdentifier(mainBundleIdentifier)
        )`,
`        guard let identifier = Bundle.main.bundleIdentifier else { return [] }
        return [PermissionClientRecord(identifier: identifier, type: 0)]`);
  return source;
}
function prepare(helperSourceDir) {
  const build = path.join(helperSourceDir, '.build');
  fs.mkdirSync(build, {recursive:true});
  const archive = path.join(build, 'open-computer-use-' + revision + '.tar.gz');
  if (!fs.existsSync(archive)) {
    const pending = archive + '.download';
    try {
      execFileSync('/usr/bin/curl', ['--fail','--location','--silent','--show-error','--max-time','120',
        'https://codeload.github.com/ifuryst/open-computer-use/tar.gz/' + revision, '-o', pending], {stdio:'inherit'});
      if (digest(fs.readFileSync(pending)) !== archiveSHA256) throw Error('Pinned upstream archive integrity failed');
      fs.renameSync(pending, archive);
    } finally { fs.rmSync(pending, {force:true}); }
  }
  if (digest(fs.readFileSync(archive)) !== archiveSHA256) throw Error('Pinned upstream archive integrity failed');
  const destination = path.join(build, 'open-computer-use');
  const temporary = fs.mkdtempSync(path.join(build, 'ocu-source-'));
  try {
    execFileSync('/usr/bin/tar', ['-xzf', archive, '--strip-components=1', '-C', temporary]);
    const permissions = path.join(temporary, 'packages/OpenComputerUseKit/Sources/OpenComputerUseKit/Permissions.swift');
    fs.writeFileSync(permissions, patchPermissions(fs.readFileSync(permissions, 'utf8')));
    const cursor = path.join(temporary, 'packages/OpenComputerUseKit/Sources/OpenComputerUseKit/SoftwareCursorGlyphRenderer.swift');
    let cursorSource = replaceOnce(fs.readFileSync(cursor, 'utf8'),
      '    let fileURL = URL(fileURLWithPath: #filePath).standardizedFileURL',
      '    #if AGLIT_PUBLIC_RELEASE\n    return nil\n    #else\n    let fileURL = URL(fileURLWithPath: #filePath).standardizedFileURL');
    cursorSource = replaceOnce(cursorSource, '    return NSImage(contentsOf: referenceURL)',
      '    return NSImage(contentsOf: referenceURL)\n    #endif');
    fs.writeFileSync(cursor, cursorSource);
    const manifest = path.join(temporary, 'Package.swift');
    fs.writeFileSync(manifest, replaceOnce(fs.readFileSync(manifest, 'utf8'),
      '.package(url: "https://github.com/SDWebImage/libwebp-Xcode.git", exact: "1.6.0")',
      '.package(url: "https://github.com/SDWebImage/libwebp-Xcode.git", revision: "2b5256c29ff4e20f2a0d5ee863b62b1a22144434")'));
    // Recreate from the verified archive; no mutable checkout or sidecar receipt is trusted.
    fs.rmSync(destination, {recursive:true,force:true});
    fs.renameSync(temporary, destination);
  } finally { fs.rmSync(temporary, {recursive:true,force:true}); }
  return destination;
}
module.exports = {revision, archiveSHA256, patchPermissions, prepare};
