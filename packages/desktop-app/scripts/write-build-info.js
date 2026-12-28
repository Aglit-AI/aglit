#!/usr/bin/env node

const crypto = require('crypto');
const { execSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const packageDir = path.resolve(__dirname, '..');
const { resolveElectronDistDir } = require('./utils/electron-dist-paths');
const { computeBuildIdentity } = require('./utils/build-info-fingerprint');
const distDesktopDir = path.join(resolveElectronDistDir({ packageDir }), 'desktop-app');
const distUiDir = process.env.AGLIT_VITE_BUILD_OUT_DIR
  ? path.resolve(process.env.AGLIT_VITE_BUILD_OUT_DIR) : path.join(packageDir, 'dist');
const outputPath = path.join(distDesktopDir, 'build-info.json');
const portableGitRoot = path.join(path.dirname(distDesktopDir), 'runtime', 'git');
const portableGitManifestPath = path.join(portableGitRoot, 'portable-git.json');
let runtimeGitManifestSha256;
if (fs.existsSync(portableGitManifestPath)) {
  const portable = require('../api/src/services/deploy/portable-runtime-git.cjs');
  runtimeGitManifestSha256 = portable.sha(portable.heldBytes(portableGitManifestPath, 512 * 1024));
  portable.verifyPortableGit(portableGitRoot, runtimeGitManifestSha256);
}
const runtimeReleaseKey = (process.env.AGLIT_RUNTIME_RELEASE_PUBLIC_KEY || '').trim();
const runtimeReleaseFeed = ''; // GitHub runtime pulls are retired.
if (runtimeReleaseKey) {
  require('../api/src/services/deploy/runtime-release.cjs').publicKey(runtimeReleaseKey);
}


// These are process identities, so derive them from the exact packaged bytes that execute.
// Hand-maintained source allowlists are unsafe here: a transitive input dependency can change
// without changing the allowlist, leaving the managed rollout running stale supervisor code.
// electron-bootstrap.js selects runtime-supervisor.js before application main.js.
// Hash that actual entrypoint so application-only changes can promote without
// restarting the stable listener, connector, and persistent publisher.
const supervisorRuntimeFiles = [
  'electron/runtime-supervisor.js',
  'electron/runtime-generation-supervisor.js',
  'electron/runtime-native-entry.js',
  // Public ZIP custody, native verification and extraction run off the listener.
  'electron/public-desktop-activation-worker.js',
  // Inlined root-workspace modules load these resources before the supervisor starts.
  'electron/skills/agent-configuration/SKILL.md',
  'electron/skills/employee-email-setup/SKILL.md',
  // FileStorageManager starts this worker separately from the bundled controller.
  'api/src/services/core/sqlite-storage-worker.cjs',
  'api/src/services/core/sqlite-task-admission-fence.cjs',
  'api/src/services/core/sqlite-storage-request-scope.cjs',
  'api/src/services/core/sqlite-task-list-index.cjs',
  'api/src/services/core/sqlite-task-queue.cjs',
  'api/src/services/core/sqlite-pending-requests.cjs',
  'api/src/services/core/sqlite-task-discovery-index.cjs',
  'api/src/services/core/sqlite-storage-revisions.cjs',
  'api/src/services/core/sqlite-session-lifecycle.cjs',
  'api/src/services/core/sqlite-chat-stars.cjs',
  'api/src/services/core/sqlite-task-capacity-reader.cjs',
  'api/src/services/core/sqlite-email-routing-index.cjs',
  'api/src/services/core/sqlite-storage-diagnostics.cjs',
];
const publisherRuntimeFiles = [
  'electron/persistent-desktop-publisher.html',
  'electron/persistent-desktop-publisher-preload.js',
  'electron/persistent-desktop-publisher-renderer.js',
];

const trackedRuntimeRoots = ['api', 'electron', 'standalone'];

const trackedNativeArtifactFiles = [
  path.join('native', 'WindowsInputHelper.exe'),
  path.join('bin', 'screen-capture-helper'),
  path.join('bin', 'screen-capture-helper.app', 'Contents', 'MacOS', 'screen-capture-helper'),
  path.join('bin', 'audio', 'AglitAudio.driver', 'Contents', 'MacOS', 'AglitAudio'),
  path.join('bin', 'audio', 'AglitAudio.driver', 'Contents', 'Info.plist'),
];

const { REQUIRED_HTML_ENTRIES: trackedUiRootFiles } = require('./validate-dist-assets.js');

const sha256 = data => crypto.createHash('sha256').update(data).digest('hex');

const tryExec = command => {
  try {
    return execSync(command, {
      cwd: path.resolve(packageDir, '..', '..'),
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch {
    return null;
  }
};

fs.mkdirSync(distDesktopDir, { recursive: true });

const collectUiBuildFiles = () => {
  const files = [];
  for (const relativePath of trackedUiRootFiles) {
    const absolutePath = path.join(distUiDir, relativePath);
    if (fs.existsSync(absolutePath)) {
      files.push({
        root: distUiDir,
        relativePath,
        buildInfoPath: `ui/${relativePath}`,
      });
    }
  }

  const assetsDir = path.join(distUiDir, 'assets');
  if (fs.existsSync(assetsDir)) {
    for (const filename of fs.readdirSync(assetsDir).sort()) {
      if (!/\.(?:js|css)$/i.test(filename)) {
        continue;
      }
      files.push({
        root: distUiDir,
        relativePath: path.join('assets', filename),
        buildInfoPath: `ui/assets/${filename}`,
      });
    }
  }

  return files;
};

const collectRuntimeBuildFiles = () => {
  const files = [];
  const visit = relativePath => {
    const absolutePath = path.join(distDesktopDir, relativePath);
    if (!fs.existsSync(absolutePath)) {
      return;
    }
    for (const entry of fs.readdirSync(absolutePath, { withFileTypes: true })) {
      const childPath = path.join(relativePath, entry.name);
      if (entry.isDirectory()) {
        visit(childPath);
      } else if (entry.isFile() && !/\.test\./.test(entry.name)) {
        // Match electron-builder's !**/*.test.* exclusion. Development fixtures
        // are not packaged runtime bytes and must not enter its build identity.
        files.push(childPath);
      }
    }
  };
  for (const root of trackedRuntimeRoots) {
    visit(root);
  }
  return files.sort();
};

const runtimeFiles = collectRuntimeBuildFiles()
  .map(relativePath => ({
    root: distDesktopDir,
    relativePath,
    buildInfoPath: relativePath,
  }))
  .map(entry => {
    const absolutePath = path.join(entry.root, entry.relativePath);
    if (!fs.existsSync(absolutePath)) {
      return null;
    }
    const bytes = fs.readFileSync(absolutePath);
    return {
      path: entry.buildInfoPath,
      sha256: sha256(bytes),
      bytes: bytes.length,
    };
  })
  .filter(Boolean)
  .sort((a, b) => a.path.localeCompare(b.path));

const nativeArtifactFiles = trackedNativeArtifactFiles
  .map(relativePath => {
    const absolutePath = path.join(distDesktopDir, relativePath);
    if (!fs.existsSync(absolutePath)) {
      return null;
    }
    const bytes = fs.readFileSync(absolutePath);
    return {
      path: relativePath,
      sha256: sha256(bytes),
      bytes: bytes.length,
    };
  })
  .filter(Boolean)
  .sort((a, b) => a.path.localeCompare(b.path));

// Build identities and the managed installer compare these paths with forward slashes.
// path.join emits backslashes on Windows; normalize before fingerprinting or lookup.
const collectedBuildFiles = [...runtimeFiles, ...nativeArtifactFiles]
  .map(file => ({ ...file, path: file.path.replace(/\\/g, '/') }))
  .sort((a, b) => a.path.localeCompare(b.path));

// A preserving controller revision changes one bundled service in an existing
// release payload. Keep the baseline manifest for all byte-for-byte retained
// artifacts (including platform-inactive native metadata), rather than making
// unrelated wrapper files part of this service-only upgrade.
const revisionBaselinePath = process.env.AGLIT_CONTROLLER_SERVICE_REVISION_BASELINE?.trim();
const revisionBaseline = revisionBaselinePath
  ? JSON.parse(fs.readFileSync(revisionBaselinePath, 'utf8'))
  : null;
const serviceArtifact = 'electron/runtime-generation-supervisor.js';
if (revisionBaseline) {
  if (!Array.isArray(revisionBaseline.files))
    throw new Error('Controller revision requires baseline files');
  for (const artifact of [...supervisorRuntimeFiles, ...publisherRuntimeFiles]) {
    const records = revisionBaseline.files.filter(file => file.path === artifact);
    if (records.length !== 1)
      throw new Error(`Controller baseline is missing exact artifact: ${artifact}`);
    if (
      artifact !== serviceArtifact &&
      sha256(fs.readFileSync(path.join(distDesktopDir, artifact))) !== records[0].sha256
    ) {
      throw new Error(`Controller revision cannot replace retained owner artifact: ${artifact}`);
    }
  }
}
const buildFiles = revisionBaseline
  ? revisionBaseline.files.map(file => {
      if (file.path !== serviceArtifact) return file;
      const bytes = fs.readFileSync(path.join(distDesktopDir, serviceArtifact));
      return { path: serviceArtifact, sha256: sha256(bytes), bytes: bytes.length };
    })
  : collectedBuildFiles;

const fingerprintRuntimeFiles = relativePaths => {
  const filesByPath = new Map(buildFiles.map(file => [file.path, file]));
  const files = relativePaths.map(relativePath => filesByPath.get(relativePath)).filter(Boolean);
  // build:api writes an intermediate manifest before build:electron has produced these files.
  // The final Electron build rewrites the manifest with the complete executable identity.
  if (files.length !== relativePaths.length) return null;
  return sha256(JSON.stringify(files.map(file => [file.path, file.sha256, file.bytes])));
};

const supervisorRuntimeFingerprint = fingerprintRuntimeFiles(supervisorRuntimeFiles);
const supervisorBootstrapPath = path.join(packageDir, 'electron-bootstrap.js');
const supervisorFingerprint =
  supervisorRuntimeFingerprint && fs.existsSync(supervisorBootstrapPath)
    ? sha256(
        JSON.stringify({
          bootstrap: sha256(fs.readFileSync(supervisorBootstrapPath)),
          runtime: supervisorRuntimeFingerprint,
        })
      )
    : null;
const publisherFingerprint = fingerprintRuntimeFiles(publisherRuntimeFiles);

const uiFiles = collectUiBuildFiles()
  .map(entry => {
    const absolutePath = path.join(entry.root, entry.relativePath);
    if (!fs.existsSync(absolutePath)) {
      return null;
    }
    const bytes = fs.readFileSync(absolutePath);
    return {
      path: entry.buildInfoPath.replace(/\\/g, '/'),
      sha256: sha256(bytes),
      bytes: bytes.length,
    };
  })
  .filter(Boolean)
  .sort((a, b) => a.path.localeCompare(b.path));

const uiBuild = revisionBaseline
  ? revisionBaseline.uiBuild
  : uiFiles.length > 0
    ? {
        fingerprint: sha256(
          JSON.stringify(uiFiles.map(file => [file.path, file.sha256, file.bytes]))
        ),
        fileCount: uiFiles.length,
        bytes: uiFiles.reduce((total, file) => total + file.bytes, 0),
      }
    : null;

const { fingerprint, buildId } = computeBuildIdentity({
  supervisorFingerprint,
  publisherFingerprint,
  files: buildFiles,
  uiBuild,
});
// Canonical committed-source and controller-revision callers validate this binding
// before invoking the writer. Ordinary worktrees must account for untracked inputs;
// a failed Git query cannot certify a clean build.
const sourceCommit = String(process.env.AGLIT_DEPLOY_SOURCE_COMMIT || '').trim() || null;
const gitCommit = sourceCommit || tryExec('git rev-parse HEAD');
const gitStatus = sourceCommit ? null : tryExec('git status --porcelain');
const dirty = sourceCommit ? false : !gitCommit || gitStatus !== '';

let version = require('../package.json').version;
if (process.env.AGLIT_PACKAGE_RELEASE_VERSION) {
  const root = path.resolve(packageDir, '../..');
  const expected = require('../../../scripts/deploy/package-release-version.cjs').packageVersion(root, 'desktop-app', gitCommit, require('../../../scripts/deploy/package-release-version.cjs').continuousSource(gitCommit));
  if (process.env.AGLIT_GITHUB_RELEASE !== '1' || process.env.AGLIT_GITHUB_RELEASE_PACKAGE !== 'desktop-app' || process.env.AGLIT_PACKAGE_RELEASE_VERSION !== expected) throw new Error('Invalid helper-resolved desktop build-info version');
  version = expected;
}
const info = {
  computerUseControlVersion: 1,
  windowsCliHandoffVersion: 1,
  computerUseEnvironmentVersion: 1,
  miniComputerBootstrapVersion: 1,
  version,
  buildId,
  fingerprint,
  supervisorFingerprint,
  publisherFingerprint,
  createdAt: new Date().toISOString(),
  gitCommit,
  dirty,
  ...(runtimeReleaseKey ? {
    runtimeReleaseKeyId: sha256(crypto.createPublicKey(runtimeReleaseKey)
      .export({ type: 'spki', format: 'der' })),
  } : {}),
  ...(runtimeReleaseFeed ? { runtimeReleaseFeedUrl: runtimeReleaseFeed } : {}),
  ...(runtimeGitManifestSha256 ? { runtimeGitManifestSha256 } : {}),
  ...(process.env.AGLIT_BUILD_RUNTIME_RELEASE === '1' ? { runtimeMinified: true } : {}),
  files: buildFiles,
  uiBuild,
};

fs.writeFileSync(outputPath, `${JSON.stringify(info, null, 2)}\n`, 'utf8');
console.log(`[write-build-info] ${buildId} ${outputPath}`);
