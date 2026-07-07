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

function runNodeScript(...args) {
  const result = spawnSync(process.execPath, args, {
    cwd: repoRoot,
    stdio: 'inherit',
    shell: false,
  });
  if (result.status !== 0) {
    const reason = result.error?.message || `status ${result.status}`;
    throw new Error(`${args.join(' ')} failed with ${reason}`);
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

function ensureDefaultWorkspaceDistEntrypoint() {
  const entrypoint = path.join(
    repoRoot,
    'packages',
    'default-workspace',
    'dist',
    'src',
    'index.js'
  );
  if (fs.existsSync(entrypoint)) {
    return;
  }
  runNodeScript('--experimental-strip-types', 'scripts/sync/sync-action-tools.ts');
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
  if (!args.skipExport) {
    fixWorkspaceEsmImports('default-workspace');
    ensureDefaultWorkspaceDistEntrypoint();
    fixWorkspaceEsmImports('aglit-workspace');
    fixWorkspaceEsmImports('enterprise-workspace');
    runPnpmScript('@aglit-ai/aglit-workspace', 'export:defaults');
    runPnpmScript('@aglit-ai/enterprise-workspace', 'export:defaults');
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
