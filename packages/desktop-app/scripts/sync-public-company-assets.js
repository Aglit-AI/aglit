#!/usr/bin/env node

const fs = require('fs');
const path = require('path');

const desktopRoot = path.resolve(__dirname, '..');
const repoRoot = path.resolve(desktopRoot, '..', '..');
const sourceRoot = path.join(repoRoot, 'packages', 'public-api', 'company-assets');
const targetRoot = path.join(desktopRoot, 'public', 'remote-access', 'assets', 'company-assets');
const stagingRoot = path.join(
  desktopRoot,
  'public',
  'remote-access',
  'assets',
  `.company-assets-staging-${process.pid}`
);
const lockRoot = path.join(
  desktopRoot,
  'public',
  'remote-access',
  'assets',
  '.company-assets-lock'
);
const backupRoot = path.join(
  desktopRoot,
  'public',
  'remote-access',
  'assets',
  `.company-assets-backup-${process.pid}`
);
const generatedWorkspacesPath = path.join(
  repoRoot,
  'packages',
  'public-api',
  'src',
  'worker',
  'generated-enterprise-workspaces.json'
);
const enterpriseWorkspaceAssetsRoot = path.join(
  repoRoot,
  'packages',
  'enterprise-workspace',
  'dist',
  'defaults',
  'workspaces'
);
const standaloneWorkspaceRoots = {
  'aglit-workspace': path.join(repoRoot, 'packages', 'aglit-workspace', 'dist', 'defaults'),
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

  fs.mkdirSync(path.dirname(targetRoot), { recursive: true });
  if (fs.existsSync(targetRoot)) {
    fs.renameSync(targetRoot, backupRoot);
  }
  fs.renameSync(stagingRoot, targetRoot);
  fs.rmSync(backupRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

console.log(`[sync-public-company-assets] Synced ${sourceRoot} -> ${targetRoot}`);
