#!/usr/bin/env node

/**
 * Fast API build using swc for transpilation.
 * Type checking is done separately via tsc --noEmit.
 */

const { execSync } = require('child_process');
const path = require('path');
const fs = require('fs');

async function main() {

const packageDir = path.resolve(__dirname, '..');
const apiDir = path.join(packageDir, 'api');
const srcDir = path.join(apiDir, 'src');
const outDir = path.join(apiDir, 'dist');
const { resolveElectronDistDir } = require('./utils/electron-dist-paths');
const electronDistDir = resolveElectronDistDir({ packageDir });
const packagedApiOutDir = path.join(electronDistDir, 'desktop-app', 'api');
const buildApiDirectToDistElectron =
  (process.env.AGLIT_BUILD_API_DIRECT_TO_DIST_ELECTRON || '').trim() === '1';
const transpileOutDir = buildApiDirectToDistElectron ? packagedApiOutDir : outDir;
const pnpmHome = process.env.PNPM_HOME || path.join(process.env.HOME || '', 'Library', 'pnpm');
const commandEnv = {
  ...process.env,
  PATH: `${pnpmHome}:${process.env.PATH || ''}`,
  // One native compiler thread as well as one JS process. The outer resource
  // lease cannot constrain SWC's internal Rayon/piscina pools by itself.
  RAYON_NUM_THREADS: process.env.RAYON_NUM_THREADS || '1',
};

function shouldPrunePackagedApiFile(entryPath) {
  const normalizedPath = entryPath.split(path.sep).join('/');

  return (
    normalizedPath.includes('/__tests__/') ||
    normalizedPath.includes('/src/testing/') ||
    /\.(d\.ts|d\.ts\.map|js\.map)$/.test(normalizedPath) ||
    /\.(test|spec)\.(js|d\.ts|js\.map|d\.ts\.map)$/.test(normalizedPath) ||
    /\.e2e(\.test)?\.(js|d\.ts|js\.map|d\.ts\.map)$/.test(normalizedPath)
  );
}

function prunePackagedApiOutput(rootDir) {
  if (!fs.existsSync(rootDir)) {
    return;
  }

  const stack = [rootDir];
  while (stack.length > 0) {
    const currentDir = stack.pop();
    const entries = fs.readdirSync(currentDir, { withFileTypes: true });
    for (const entry of entries) {
      const entryPath = path.join(currentDir, entry.name);
      if (shouldPrunePackagedApiFile(entryPath)) {
        fs.rmSync(entryPath, { recursive: true, force: true });
        continue;
      }
      if (entry.isDirectory()) {
        stack.push(entryPath);
      }
    }
  }
}

// Ensure output directory exists
fs.rmSync(transpileOutDir, { recursive: true, force: true });
fs.mkdirSync(transpileOutDir, { recursive: true });

// swc configuration inline (faster than config file lookup)
const swcConfig = {
  jsc: {
    parser: {
      syntax: 'typescript',
      decorators: true,
      dynamicImport: true,
    },
    transform: {
      legacyDecorator: true,
      decoratorMetadata: true,
    },
    target: 'es2020',
    loose: false,
    externalHelpers: false,
  },
  module: {
    type: 'commonjs',
    strict: false,
    strictMode: true,
    lazy: false,
    noInterop: false,
  },
  sourceMaps: false,
};

const swcConfigPath = path.join(apiDir, '.swcrc');
fs.writeFileSync(swcConfigPath, JSON.stringify(swcConfig, null, 2));

try {
  console.log('[build-api] Transpiling with swc...');
  const startTime = Date.now();

  execSync(
    `pnpm exec swc "${srcDir}" --out-dir "${transpileOutDir}" --config-file "${swcConfigPath}" --copy-files --strip-leading-paths --sync`,
    {
      cwd: packageDir,
      stdio: 'inherit',
      env: commandEnv,
    }
  );

  const elapsed = ((Date.now() - startTime) / 1000).toFixed(1);
  console.log(`[build-api] ✅ Transpilation complete in ${elapsed}s`);

  if (process.env.AGLIT_BUILD_RUNTIME_RELEASE === '1') {
    const esbuild = require('esbuild');
    const pending = [transpileOutDir];
    while (pending.length) {
      const directory = pending.pop();
      for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
        const file = path.join(directory, entry.name);
        if (entry.isDirectory()) pending.push(file);
        else if (entry.isFile() && /\.(?:js|cjs)$/.test(entry.name)) {
          const result = esbuild.transformSync(fs.readFileSync(file, 'utf8'), {
            loader: 'js', target: 'node20', minify: true, keepNames: true, sourcemap: false,
          });
          fs.writeFileSync(file, result.code);
        }
      }
    }
    console.log('[build-api] Minified runtime API; reflection names preserved.');
  }

  // The SQLite worker loads this classifier by its explicit .cjs filename.
  // Preserve the resource beside that worker in both API build layouts.
  const storageRequestScope = 'services/core/sqlite-storage-request-scope.cjs';
  const scopeSource = path.join(srcDir, storageRequestScope);
  const scopeOutput = path.join(transpileOutDir, 'src', storageRequestScope);
  if (!fs.statSync(scopeSource).isFile()) {
    throw new Error(`SQLite request scope runtime resource is missing: ${scopeSource}`);
  }
  fs.mkdirSync(path.dirname(scopeOutput), { recursive: true });
  fs.copyFileSync(scopeSource, scopeOutput);
  // Keep the exact CommonJS runtime filename used by app and operator refresh.
  const refreshResource = 'services/tool/action-tools-content-refresh.cjs';
  const refreshOutput = path.join(transpileOutDir, 'src', refreshResource);
  fs.mkdirSync(path.dirname(refreshOutput), { recursive: true });
  fs.copyFileSync(path.join(srcDir, refreshResource), refreshOutput);
} catch (error) {
  console.error('[build-api] ❌ swc transpilation failed');
  process.exit(1);
} finally {
  // Clean up temp config
  if (fs.existsSync(swcConfigPath)) {
    fs.unlinkSync(swcConfigPath);
  }
}

if (process.env.AGLIT_SKIP_API_DECLARATIONS === '1') {
  console.log('[build-api] Skipping declaration generation (AGLIT_SKIP_API_DECLARATIONS=1)');
} else {
  // Generate declaration files using tsc (much faster with emitDeclarationOnly)
  try {
    console.log('[build-api] Generating declaration files...');
    const startTime = Date.now();

    execSync(
      `pnpm exec tsc -p "${path.join(apiDir, 'tsconfig.json')}" --emitDeclarationOnly --declaration --declarationMap`,
      {
        cwd: packageDir,
        stdio: 'inherit',
        env: commandEnv,
      }
    );

    const elapsed = ((Date.now() - startTime) / 1000).toFixed(1);
    console.log(`[build-api] ✅ Declarations generated in ${elapsed}s`);
  } catch (error) {
    console.error('[build-api] ❌ Declaration generation failed');
    process.exit(1);
  }
}

if (buildApiDirectToDistElectron) {
  try {
    console.log('[build-api] Pruning packaged API output in dist-electron...');
    const startTime = Date.now();
    prunePackagedApiOutput(packagedApiOutDir);
    const elapsed = ((Date.now() - startTime) / 1000).toFixed(1);
    console.log(`[build-api] ✅ direct dist-electron API build complete in ${elapsed}s`);
  } catch (error) {
    console.error('[build-api] ❌ Failed to finalize direct dist-electron API output');
    console.error(error);
    process.exit(1);
  }
} else {
  try {
    console.log('[build-api] Syncing transpiled API output into dist-electron...');
    const startTime = Date.now();

    fs.rmSync(packagedApiOutDir, { recursive: true, force: true });
    fs.mkdirSync(path.dirname(packagedApiOutDir), { recursive: true });
    fs.cpSync(outDir, packagedApiOutDir, { recursive: true });
    prunePackagedApiOutput(packagedApiOutDir);

    const elapsed = ((Date.now() - startTime) / 1000).toFixed(1);
    console.log(`[build-api] ✅ dist-electron sync complete in ${elapsed}s`);
  } catch (error) {
    console.error('[build-api] ❌ Failed to sync API output into dist-electron');
    console.error(error);
    process.exit(1);
  }
}

// These shared worker modules are imported by the desktop API. Bundle their
// local source/JSON closure into the same relative layout as the compiled API;
// copying TypeScript source would leave packaged Node unable to load them.
try {
  const sharedWorkerEntries = [
    'team-access-catalog',
    'team-access-bootstrap',
    'team-welcome-email',
    'third-party-api/device-signature-auth',
  ];
  const sharedWorkerRoot = path.resolve(packageDir, '../public-api/src/worker');
  const sharedWorkerOutput = path.join(electronDistDir, 'public-api/src/worker');
  fs.rmSync(sharedWorkerOutput, { recursive: true, force: true });
  const sharedWorkerBuild = await require('esbuild').build({
    metafile: true,
    entryPoints: sharedWorkerEntries.map(entry => path.join(sharedWorkerRoot, `${entry}.ts`)),
    outbase: sharedWorkerRoot,
    outdir: sharedWorkerOutput,
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node20',
    packages: 'external',
    plugins: [{ name: 'private-managed-data', setup(build) {
      const names = { 'managed-device-registry.json': 'managedRuntimeRegistry',
        'generated-enterprise-workspaces.json': 'managedRuntimeWorkspaces',
        'registered-device-catalog.json': 'managedRuntimeCatalog' };
      // The server's fixed deployment catalog is private. Desktop builds use
      // only the identity-bound runtime profile, whose default collections are empty.
      build.onLoad({ filter: /team-access-catalog\.ts$/ }, args => {
        if (path.resolve(args.path) !== path.join(sharedWorkerRoot, 'team-access-catalog.ts')) {
          throw new Error('Unexpected desktop team catalog source');
        }
        const loader = path.join(srcDir, 'services/core/managed-runtime-data.ts');
        const shared = path.join(sharedWorkerRoot, 'team-access-catalog-shared.ts');
        return { contents: `
          import { buildTeamAccessCatalog } from ${JSON.stringify(shared)};
          import { managedRuntimeRegistry, managedRuntimeWorkspaces } from ${JSON.stringify(loader)};
          export const TEAM_ACCESS_CATALOG = buildTeamAccessCatalog(
            managedRuntimeWorkspaces.workspaces.map(workspace => ({
              companyId: workspace.companyId, workspaceId: workspace.workspaceId,
              name: workspace.displayName, teams: workspace.employeeTeams ?? []
            })), managedRuntimeRegistry);
          export const teamDefinition = id => TEAM_ACCESS_CATALOG.find(team => team.teamId === id);
          export const teamForDevice = id => TEAM_ACCESS_CATALOG.find(team => team.deviceIds.includes(id));
        `, loader: 'js', resolveDir: srcDir };
      });
      // Resolve private JSON into a virtual module before filesystem loading.
      // The old onLoad filter matched pipeline/data, not pipeline-app/data.
      const privateDataRoot = path.resolve(packageDir, '../pipeline-app/data');
      build.onResolve({ filter: /\.json$/ }, args => {
        const resolved = path.resolve(args.resolveDir, args.path);
        if (!resolved.startsWith(privateDataRoot + path.sep)) return undefined;
        if (path.dirname(resolved) !== privateDataRoot || !names[path.basename(resolved)]) {
          throw new Error('Unknown private Pipeline data import');
        }
        return { path: resolved, namespace: 'private-managed-data' };
      });
      build.onLoad({ filter: /.*/, namespace: 'private-managed-data' }, args => {
        const exported = names[path.basename(args.path)];
        if (!exported) throw new Error('Unknown private Pipeline data import');
        const loader = path.join(srcDir, 'services/core/managed-runtime-data.ts');
        return { contents: 'export { ' + exported + ' as default } from ' + JSON.stringify(loader), loader: 'js', resolveDir: srcDir };
      });
    } }],
    minify: process.env.AGLIT_BUILD_RUNTIME_RELEASE === '1',
    sourcemap: false,
    logLevel: 'info',
  });
  for (const file of Object.keys(sharedWorkerBuild.metafile.inputs)) {
    const normalized = file.split(path.sep).join('/');
    if (normalized.includes('/pipeline-app/workspaces/') ||
        normalized.includes('/pipeline-app/data/') && !file.startsWith('private-managed-data:')) {
      throw new Error('Private workspace data entered the desktop runtime closure');
    }
  }
  console.log('[build-api] Shared worker runtime dependency closure bundled.');
} catch (error) {
  console.error('[build-api] Failed to package shared worker runtime dependencies', error);
  process.exit(1);
}

try {
  execSync('node scripts/write-build-info.js', {
    cwd: packageDir,
    stdio: 'inherit',
    env: commandEnv,
  });
} catch (error) {
  console.error('[build-api] ❌ Failed to write desktop build info');
  process.exit(1);
}

}
main().catch(error => { console.error('[build-api] Compilation failed', error); process.exitCode = 1; });
