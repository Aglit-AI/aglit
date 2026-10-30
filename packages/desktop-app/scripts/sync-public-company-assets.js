#!/usr/bin/env node

const fs = require('fs');
const crypto = require('crypto');
const os = require('os');
const path = require('path');

const desktopRoot = path.resolve(__dirname, '..');
const repoRoot = path.resolve(desktopRoot, '..', '..');
const sourceRoot = path.join(repoRoot, 'packages', 'public-api', 'company-assets');
const targetRoot = path.join(desktopRoot, 'public', 'remote-access', 'assets', 'company-assets');
// Public installer builds must start with an empty company-asset output.
// Existing output is not silently reused, copied, or deleted.
if (process.env.AGLIT_GITHUB_RELEASE === '1') {
  fs.mkdirSync(targetRoot, { recursive: true });
  if (fs.readdirSync(targetRoot).some(name => name !== '.keep'))
    throw new Error('GitHub packaging requires a clean company-asset output');
  process.exit(0);
}

const syncKey = crypto.createHash('sha256').update(repoRoot).digest('hex').slice(0, 12);
const temporaryRoot = path.join(os.tmpdir(), `aglit-company-assets-${syncKey}`);
const stagingRoot = path.join(temporaryRoot, `staging-${process.pid}`);
const lockRoot = path.join(temporaryRoot, 'lock');
const backupRoot = path.join(temporaryRoot, `backup-${process.pid}`);
const generatedWorkspacesPath = path.join(
  repoRoot,
  'packages',
  'pipeline-app', 'data', 'generated-enterprise-workspaces.json'
);
const enterpriseWorkspaceAssetsRoot = path.join(
  repoRoot,
  'packages',
  'pipeline-app', 'workspaces', 'enterprise',
  'dist',
  'defaults',
  'workspaces'
);
const standaloneWorkspaceRoots = {
  'aglit-workspace': path.join(repoRoot, 'packages', 'pipeline-app', 'workspaces', 'aglit', 'dist', 'defaults'),
};

if (!fs.existsSync(sourceRoot)) {
  throw new Error(`Missing public API company assets source: ${sourceRoot}`);
}

const resetDirectory = directoryPath => {
  fs.mkdirSync(directoryPath, { recursive: true });
  for (const entry of fs.readdirSync(directoryPath, { withFileTypes: true })) {
    fs.rmSync(path.join(directoryPath, entry.name), {
      recursive: true,
      force: true,
      maxRetries: 5,
      retryDelay: 50,
    });
  }
};

const listRelativeFiles = directoryPath => {
  if (!fs.existsSync(directoryPath)) {
    return [];
  }
  const files = [];
  const visit = (currentPath, relativeRoot) => {
    for (const entry of fs.readdirSync(currentPath, { withFileTypes: true })) {
      const relativePath = path.join(relativeRoot, entry.name);
      const absolutePath = path.join(currentPath, entry.name);
      if (entry.isDirectory()) {
        visit(absolutePath, relativePath);
      } else if (entry.isFile()) {
        files.push(relativePath);
      }
    }
  };
  visit(directoryPath, '');
  return files.sort();
};

const directoriesMatch = (leftRoot, rightRoot) => {
  const leftFiles = listRelativeFiles(leftRoot);
  const rightFiles = listRelativeFiles(rightRoot);
  if (leftFiles.length !== rightFiles.length) {
    return false;
  }
  for (let index = 0; index < leftFiles.length; index += 1) {
    if (leftFiles[index] !== rightFiles[index]) {
      return false;
    }
    const left = fs.readFileSync(path.join(leftRoot, leftFiles[index]));
    const right = fs.readFileSync(path.join(rightRoot, rightFiles[index]));
    if (!left.equals(right)) {
      return false;
    }
  }
  return true;
};

const sleep = ms => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

const withLock = callback => {
  const maxAttempts = 100;
  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    try {
      fs.mkdirSync(path.dirname(lockRoot), { recursive: true });
      fs.mkdirSync(lockRoot);
      try {
        return callback();
      } finally {
        fs.rmSync(lockRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
      }
    } catch (error) {
      if (error && typeof error === 'object' && error.code === 'EEXIST') {
        sleep(50);
        continue;
      }
      throw error;
    }
  }
  throw new Error(`Timed out waiting for company asset sync lock: ${lockRoot}`);
};

withLock(() => {
  fs.rmSync(stagingRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  fs.rmSync(backupRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  resetDirectory(stagingRoot);

  const copyCompanyAssetFiles = (sourceDir, destinationDir, options = {}) => {
    if (!fs.existsSync(sourceDir)) {
      return;
    }
    const { companyLogosOnly = false } = options;
    fs.mkdirSync(destinationDir, { recursive: true });
    for (const entry of fs.readdirSync(sourceDir, { withFileTypes: true })) {
      if (!entry.isFile()) {
        continue;
      }
      if (companyLogosOnly && !entry.name.startsWith('company-logo.')) {
        continue;
      }
      fs.cpSync(path.join(sourceDir, entry.name), path.join(destinationDir, entry.name));
    }
  };

  const copyWorkspaceCompanyAssets = (workspaceEntry, assetSourceDir) => {
    if (
      !workspaceEntry ||
      !Array.isArray(workspaceEntry.vanitySubdomains) ||
      workspaceEntry.vanitySubdomains.length === 0
    ) {
      return;
    }
    copyCompanyAssetFiles(
      assetSourceDir,
      path.join(stagingRoot, workspaceEntry.vanitySubdomains[0])
    );
  };

  const generatedWorkspaces = fs.existsSync(generatedWorkspacesPath)
    ? require(generatedWorkspacesPath)
    : { workspaces: [] };

  for (const workspaceEntry of generatedWorkspaces.workspaces || []) {
    const workspaceKey =
      typeof workspaceEntry.workspaceKey === 'string' ? workspaceEntry.workspaceKey.trim() : '';
    if (workspaceKey && standaloneWorkspaceRoots[workspaceKey]) {
      copyWorkspaceCompanyAssets(
        workspaceEntry,
        path.join(standaloneWorkspaceRoots[workspaceKey], 'assets')
      );
      continue;
    }
    if (workspaceKey) {
      copyWorkspaceCompanyAssets(
        workspaceEntry,
        path.join(enterpriseWorkspaceAssetsRoot, workspaceKey, 'assets')
      );
    }
  }

  for (const entry of fs.readdirSync(sourceRoot, { withFileTypes: true })) {
    if (!entry.isDirectory()) {
      continue;
    }
    copyCompanyAssetFiles(path.join(sourceRoot, entry.name), path.join(stagingRoot, entry.name), {
      companyLogosOnly: true,
    });
  }

  if (directoriesMatch(stagingRoot, targetRoot)) {
    fs.rmSync(stagingRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    console.log(`[sync-public-company-assets] Already current: ${targetRoot}`);
    return;
  }

  fs.mkdirSync(path.dirname(targetRoot), { recursive: true });
  if (fs.existsSync(targetRoot)) {
    fs.renameSync(targetRoot, backupRoot);
  }
  fs.renameSync(stagingRoot, targetRoot);
  fs.rmSync(backupRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  console.log(`[sync-public-company-assets] Updated ${sourceRoot} -> ${targetRoot}`);
});

fs.rmSync(temporaryRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
