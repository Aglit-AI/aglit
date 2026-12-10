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
function patchStatusItems(source) {
  source = replaceOnce(source,
`        var treeLines = renderer.lines
        if let occlusionNote {`,
`        let statusBarStartIndex = renderer.lines.count
        if let statusBar = copyElement(appElement, attribute: "AXExtrasMenuBar"),
           !CFEqual(statusBar, rootElement)
        {
            var ownerPID: pid_t = 0
            if AXUIElementGetPid(statusBar, &ownerPID) == .success, ownerPID == app.pid {
                renderer.statusBarOwnerPID = ownerPID
                AXSnapshotReadCache.withSnapshot { renderer.render(statusBar) }
                renderer.statusBarOwnerPID = nil
            }
        }
        var treeLines = renderer.lines
        if treeLines.count > statusBarStartIndex {
            treeLines.insert("Status bar items (macOS tray):", at: statusBarStartIndex)
        }
        if let occlusionNote {`);
  source = replaceOnce(source, 'final class ElementRecord {',
    'final class ElementRecord {\n    var isStatusBarElement = false');
  source = replaceOnce(source, 'private func boolValue(of element: AXUIElement, attribute: String) -> Bool? {',
    'func boolValue(of element: AXUIElement, attribute: String) -> Bool? {');
  source = replaceOnce(source, 'private struct TreeRenderer {',
    'private struct TreeRenderer {\n    var statusBarOwnerPID: pid_t?');
  source = replaceOnce(source,
    '    mutating func render(_ root: AXUIElement, depth: Int = 0, ancestors: [AXUIElement] = []) {',
`    mutating func render(_ root: AXUIElement, depth: Int = 0, ancestors: [AXUIElement] = []) {
        if let statusBarOwnerPID {
            var elementPID: pid_t = 0
            guard AXUIElementGetPid(root, &elementPID) == .success, elementPID == statusBarOwnerPID else { return }
        }`);
  source = replaceOnce(source,
`        records[index] = record

        if let axIdentifier, let localFrame {`,
`        record.isStatusBarElement = statusBarOwnerPID != nil
        records[index] = record

        if let axIdentifier, let localFrame {`);
  return replaceOnce(source,
`        if hidesChildren {
            return
        }

        for child in childElements {`,
`        if statusBarOwnerPID != nil, role == kAXMenuBarItemRole as String {
            guard boolValue(of: root, attribute: kAXSelectedAttribute) == true else { return }
            for menu in copyArray(root, attribute: kAXChildrenAttribute) ?? [] where
                stringValue(of: menu, attribute: kAXRoleAttribute) == kAXMenuRole as String
            {
                render(menu, depth: depth + 1, ancestors: nextAncestors)
            }
            return
        }
        if hidesChildren {
            return
        }

        for child in childElements {`);
}
function patchStatusItemPress(source) {
  return replaceOnce(source,
`        if let elementIndex {
            let record = try lookupElement(snapshot: snapshot, index: elementIndex)
            guard let windowPoint = clickPoint(for: record, snapshot: snapshot) else {`,
`        if let elementIndex {
            let record = try lookupElement(snapshot: snapshot, index: elementIndex)
            if record.isStatusBarElement {
                var ownerPID: pid_t = 0
                guard clickMethod == .accessibility, button == .left, clickCount == 1,
                      let element = record.element,
                      AXUIElementGetPid(element, &ownerPID) == .success, ownerPID == snapshot.app.pid,
                      boolValue(of: element, attribute: kAXEnabledAttribute) != false,
                      record.rawActions.contains(kAXPressAction as String)
                else {
                    throw ComputerUseError.message("App-owned status elements require a single accessibility press on an enabled item")
                }
                try requireUsableComputerUseSession()
                let isMenuBarItem = record.role == kAXMenuBarItemRole as String
                let wasSelected = isMenuBarItem && boolValue(of: element, attribute: kAXSelectedAttribute) == true
                let result = AXUIElementPerformAction(element, kAXPressAction as CFString)
                let openedMenu = result == .cannotComplete && isMenuBarItem && !wasSelected
                    && boolValue(of: element, attribute: kAXSelectedAttribute) == true
                guard result == .success || openedMenu else {
                    throw ComputerUseError.message("Status item accessibility press returned \\(result.rawValue); read app state before deciding what to do next")
                }
                return try actionResult(for: query)
            }
            guard let windowPoint = clickPoint(for: record, snapshot: snapshot) else {`);
}
// Content digest of a prepared tree: relative paths, executable bits, link
// targets and file bytes. Comparing real contents keeps this receipt-free.
function treeDigest(root) {
  const hash = crypto.createHash('sha256');
  const walk = relative => {
    const entries = fs.readdirSync(path.join(root, relative), {withFileTypes:true})
      .map(entry => entry.name).sort();
    for (const name of entries) {
      const child = path.join(relative, name);
      const absolute = path.join(root, child);
      const stat = fs.lstatSync(absolute);
      if (stat.isSymbolicLink()) hash.update('L\0' + child + '\0' + fs.readlinkSync(absolute) + '\0');
      else if (stat.isDirectory()) { hash.update('D\0' + child + '\0'); walk(child); }
      else hash.update('F\0' + child + '\0' + (stat.mode & 0o111 ? 'x' : '-') + '\0')
        .update(crypto.createHash('sha256').update(fs.readFileSync(absolute)).digest());
    }
  };
  walk('');
  return hash.digest('hex');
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
    const snapshot = path.join(temporary, 'packages/OpenComputerUseKit/Sources/OpenComputerUseKit/AccessibilitySnapshot.swift');
    fs.writeFileSync(snapshot, patchStatusItems(fs.readFileSync(snapshot, 'utf8')));
    const service = path.join(temporary, 'packages/OpenComputerUseKit/Sources/OpenComputerUseKit/ComputerUseService.swift');
    fs.writeFileSync(service, patchStatusItemPress(fs.readFileSync(service, 'utf8')));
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
    // Keep an identical existing tree: replacing it gave every patched file a new
    // mtime, so SwiftPM recompiled the whole kit on every Desktop build.
    if (fs.existsSync(destination) && treeDigest(destination) === treeDigest(temporary)) return destination;
    fs.rmSync(destination, {recursive:true,force:true});
    fs.renameSync(temporary, destination);
  } finally { fs.rmSync(temporary, {recursive:true,force:true}); }
  return destination;
}
module.exports = {revision, archiveSHA256, patchPermissions, prepare};
