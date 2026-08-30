#!/usr/bin/env node

const crypto = require('crypto');
const { execSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const packageDir = path.resolve(__dirname, '..');
const distDesktopDir = path.join(packageDir, 'dist-electron', 'desktop-app');
const distUiDir = path.join(packageDir, 'dist');
const outputPath = path.join(distDesktopDir, 'build-info.json');

const trackedSupervisorSourceFiles = [
  'api/src/services/deploy/managed-chrome-extension.ts',
  'api/src/services/deploy/runtime-drain-accounting.ts',
  'api/src/services/deploy/runtime-generation-supervisor.ts',
  'electron/runtime-supervisor.ts',
  'electron-bootstrap.js',
];

const publisherSourceRoots = [
  path.join(packageDir, 'electron'),
  path.join(packageDir, 'src', 'components', 'chat', 'live-stream'),
];

const trackedPublisherSourceFiles = publisherSourceRoots
  .flatMap(root =>
    fs.existsSync(root)
      ? fs
          .readdirSync(root)
          .filter(filename =>
            /(?:persistent-desktop-publisher|persistentCloudflareRealtimePublisher|cloudflareRealtime(?:Peer|Protocol|Publisher))/i.test(
              filename
            )
          )
          .map(filename => path.relative(packageDir, path.join(root, filename)))
      : []
  )
  .filter(relativePath => !/\.(?:test|spec)\.[cm]?[jt]sx?$/i.test(relativePath))
  .sort();

const trackedRuntimeRoots = ['api', 'electron'];

const trackedNativeArtifactFiles = [
  path.join('bin', 'screen-capture-helper'),
  path.join('bin', 'screen-capture-helper.app', 'Contents', 'MacOS', 'screen-capture-helper'),
];

const trackedUiRootFiles = [
  'index.html',
  'dialog-overlay.html',
  'interactive-learning.html',
  'screen-overlay.html',
  'session-overlay.html',
  'stream-dock.html',
];

const sha256 = data => crypto.createHash('sha256').update(data).digest('hex');

const supervisorFingerprint = sha256(
  JSON.stringify(
    trackedSupervisorSourceFiles.map(relativePath => {
      const bytes = fs.readFileSync(path.join(packageDir, relativePath));
      return [relativePath, sha256(bytes), bytes.length];
    })
  )
);

const publisherFingerprint =
  trackedPublisherSourceFiles.length > 0
    ? sha256(
        JSON.stringify(
          trackedPublisherSourceFiles.map(relativePath => {
            const bytes = fs.readFileSync(path.join(packageDir, relativePath));
            return [relativePath, sha256(bytes), bytes.length];
          })
        )
      )
    : null;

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
      } else if (entry.isFile()) {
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

const buildFiles = [...runtimeFiles, ...nativeArtifactFiles].sort((a, b) =>
  a.path.localeCompare(b.path)
);

const uiFiles = collectUiBuildFiles()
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

const uiBuild =
  uiFiles.length > 0
    ? {
        fingerprint: sha256(
          JSON.stringify(uiFiles.map(file => [file.path, file.sha256, file.bytes]))
        ),
        fileCount: uiFiles.length,
        bytes: uiFiles.reduce((total, file) => total + file.bytes, 0),
      }
    : null;

const fingerprintPayload = JSON.stringify({
  files: buildFiles.map(file => [file.path, file.sha256, file.bytes]),
  uiBuild,
});
const sourceCommit = String(process.env.AGLIT_DEPLOY_SOURCE_COMMIT || '').trim() || null;
const gitCommit = sourceCommit || tryExec('git rev-parse HEAD');
const dirty = sourceCommit ? false : Boolean(tryExec('git status --porcelain'));
const fingerprint = sha256(fingerprintPayload);
const buildId = fingerprint.slice(0, 12);

const info = {
  buildId,
  fingerprint,
  supervisorFingerprint,
  publisherFingerprint,
  createdAt: new Date().toISOString(),
  gitCommit,
  dirty,
  files: buildFiles,
  uiBuild,
};

fs.writeFileSync(outputPath, `${JSON.stringify(info, null, 2)}\n`, 'utf8');
console.log(`[write-build-info] ${buildId} ${outputPath}`);
