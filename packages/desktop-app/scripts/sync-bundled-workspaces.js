#!/usr/bin/env node

const { spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const desktopRoot = path.resolve(__dirname, '..');
const repoRoot = path.resolve(desktopRoot, '..', '..');

function parseArgs(argv) {
  const args = {
    appPath: '',
    skipExport: false,
    skipExportIfCurrent: false,
  };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--') {
      continue;
    }
    if (arg === '--app') {
      const appPathArg = argv[++index];
      args.appPath = path.isAbsolute(appPathArg) ? appPathArg : path.resolve(repoRoot, appPathArg);
      continue;
    }
    if (arg === '--skip-export') {
      args.skipExport = true;
      continue;
    }
    if (arg === '--skip-export-if-current') {
      args.skipExportIfCurrent = true;
      continue;
    }
    throw new Error(`Unknown argument: ${arg}`);
  }
  return args;
}

function runPnpmScript(filter, scriptName) {
  const pnpmBin = process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm';
  const result = spawnSync(pnpmBin, ['--filter', filter, 'run', scriptName], {
    cwd: repoRoot,
    stdio: 'inherit',
    shell: process.platform === 'win32',
  });
  if (result.status !== 0) {
    const reason = result.error?.message || `status ${result.status}`;
    throw new Error(`${filter} ${scriptName} failed with ${reason}`);
  }
}

function fixWorkspaceEsmImports(packageName) {
  const packageRoot = path.join(repoRoot, 'packages', packageName);
  const scriptPath = path.join(repoRoot, 'scripts', 'build', 'fix-esm-imports.js');
  const nodeBin = process.platform === 'win32' ? 'node' : process.execPath;
  const result = spawnSync(nodeBin, [scriptPath], {
    cwd: packageRoot,
    stdio: 'inherit',
    shell: false,
  });
  if (result.status !== 0) {
    const reason = result.error?.message || `status ${result.status}`;
    throw new Error(`${packageName} ESM import repair failed with ${reason}`);
  }
}

function safeStatMtimeMs(targetPath) {
  try {
    return fs.statSync(targetPath).mtimeMs;
  } catch {
    return 0;
  }
}

function newestMtimeMs(targetPath, options = {}) {
  const { ignoredDirectoryNames = new Set() } = options;
  let newest = 0;
  let entries;
  try {
    entries = fs.readdirSync(targetPath, { withFileTypes: true });
  } catch {
    return safeStatMtimeMs(targetPath);
  }

  newest = Math.max(newest, safeStatMtimeMs(targetPath));
  for (const entry of entries) {
    if (entry.name === 'node_modules' || entry.name === '.git' || ignoredDirectoryNames.has(entry.name)) {
      continue;
    }
    const entryPath = path.join(targetPath, entry.name);
    if (entry.isDirectory()) {
      newest = Math.max(newest, newestMtimeMs(entryPath, options));
      continue;
    }
    newest = Math.max(newest, safeStatMtimeMs(entryPath));
  }
  return newest;
}

function isExportCurrent(packageName) {
  const packageRoot = path.join(repoRoot, 'packages', packageName);
  const defaultsRoot = path.join(packageRoot, 'dist', 'defaults');
  const metadataPath = path.join(defaultsRoot, 'metadata.json');
  if (!fs.existsSync(metadataPath)) {
    return false;
  }

  const newestInput = Math.max(
    safeStatMtimeMs(path.join(packageRoot, 'package.json')),
    newestMtimeMs(path.join(packageRoot, 'src')),
    newestMtimeMs(path.join(packageRoot, 'scripts'), {
      ignoredDirectoryNames: new Set(['node_modules']),
    })
  );
  const newestOutput = newestMtimeMs(defaultsRoot);
  return newestOutput >= newestInput;
}

function exportWorkspaceDefaults(packageName, options = {}) {
  if (options.skipIfCurrent && isExportCurrent(packageName)) {
    console.log(`[sync-bundled-workspaces] ${packageName} defaults are current; skipping export`);
    return;
  }
  fixWorkspaceEsmImports(packageName);
  runPnpmScript(`@aglit-ai/${packageName}`, 'export:defaults');
}

function resetDirectory(targetDir) {
  fs.rmSync(targetDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  fs.mkdirSync(targetDir, { recursive: true });
}

function copyDirectory(sourceDir, targetDir) {
  if (!fs.existsSync(sourceDir)) {
    throw new Error(`Missing bundled workspace source: ${sourceDir}`);
  }
  fs.rmSync(targetDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  fs.mkdirSync(path.dirname(targetDir), { recursive: true });
  fs.cpSync(sourceDir, targetDir, { recursive: true });
}

function syncWorkspacesIntoApp(appPath) {
  const resourcesRoot = path.join(appPath, 'Contents', 'Resources');
  if (!fs.existsSync(resourcesRoot)) {
    throw new Error(`Missing app resources root: ${resourcesRoot}`);
  }

  const targetRoot = path.join(resourcesRoot, 'workspaces');
  const aglitDefaults = path.join(repoRoot, 'packages', 'aglit-workspace', 'dist', 'defaults');
  const enterpriseWorkspaces = path.join(
    repoRoot,
    'packages',
    'enterprise-workspace',
    'dist',
    'defaults',
    'workspaces'
  );

  resetDirectory(targetRoot);
  copyDirectory(aglitDefaults, path.join(targetRoot, 'aglit-workspace'));
  for (const entry of fs.readdirSync(enterpriseWorkspaces, { withFileTypes: true })) {
    if (!entry.isDirectory()) {
      continue;
    }
    copyDirectory(path.join(enterpriseWorkspaces, entry.name), path.join(targetRoot, entry.name));
  }

  return targetRoot;
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  if (process.env.AGLIT_SKIP_BUNDLED_WORKSPACE_EXPORT === '1') {
    args.skipExport = true;
    console.log(
      '[sync-bundled-workspaces] Reusing existing workspace exports for this incremental build'
    );
  }
  if (!args.skipExport) {
    exportWorkspaceDefaults('aglit-workspace', { skipIfCurrent: args.skipExportIfCurrent });
    exportWorkspaceDefaults('enterprise-workspace', { skipIfCurrent: args.skipExportIfCurrent });
  }

  if (args.appPath) {
    const targetRoot = syncWorkspacesIntoApp(args.appPath);
    console.log(`[sync-bundled-workspaces] Synced bundled workspaces into ${targetRoot}`);
    return;
  }

  console.log('[sync-bundled-workspaces] Refreshed workspace defaults');
}

try {
  main();
} catch (error) {
  console.error(error?.message || error);
  process.exit(1);
}
