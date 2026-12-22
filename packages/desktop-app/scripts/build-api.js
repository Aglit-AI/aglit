#!/usr/bin/env node

/**
 * Fast API build using swc for transpilation.
 * Type checking is done separately via tsc --noEmit.
 */

const { execSync } = require('child_process');
const path = require('path');
const fs = require('fs');
const { desktopManagedDataPlugin, assertNoPrivateManagedData } = require('./utils/desktop-managed-data.cjs');

async function main() {
require('./prepare-windows-system-prompt-identity.cjs').prepareWindowsSystemPromptIdentity();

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
  const packagedRelativePath = path.relative(packagedApiOutDir, entryPath).split(path.sep).join('/');

  return (
    // Developer-only benchmark helpers/data have no packaged runtime caller.
    packagedRelativePath === 'src/services/agent/system/osworld-benchmark-data.json' ||
    packagedRelativePath === 'src/services/agent/system/osworld-benchmark-prompts.js' ||
    packagedRelativePath === 'src/services/agent/system/spreadsheetbench-benchmark-data.json' ||
    packagedRelativePath === 'src/services/agent/system/spreadsheetbench-benchmark-prompts.js' ||
    packagedRelativePath === 'src/services/agent/system/run-spreadsheetbench-evaluation.py' ||
    normalizedPath.includes('/__tests__/') ||
    normalizedPath.includes('/src/testing/') ||
    /\.(d\.ts|d\.ts\.map|js\.map)$/.test(normalizedPath) ||
    /\.(test|spec|fixture)\.(?:[cm]?js|d\.ts|[cm]?js\.map|d\.ts\.map)$/.test(normalizedPath) ||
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

  // The edition boundary ships as an ES module. Keep a CommonJS copy inside the
  // API, which also runs unpacked, outside the rest of the application.
  const editionDir = path.join(transpileOutDir, 'src', 'edition');
  require('esbuild').buildSync({ entryPoints: [path.resolve(packageDir, '../edition-spi/index.js')],
    outfile: path.join(editionDir, 'spi.js'), bundle: true, platform: 'node', format: 'cjs', target: 'node20', sourcemap: false });
  const rewrite = (name, from, to) => {
    const file = path.join(editionDir, name), text = fs.readFileSync(file, 'utf8');
    if (!text.includes(from)) throw new Error('packages/desktop-app/api/src/edition/' + name + ' changed; update build-api.js');
    fs.writeFileSync(file, text.replace(from, to));
  };
  rewrite('index.js', '../../../../edition-spi/index.js', './spi.js');
  // The team edition is a separate source tree. Compile it beside the module that
  // loads it, so the packaged layout has no path outside the API. Without ee/ the
  // loader finds nothing and the core product runs alone.
  const teamSrcDir = path.resolve(packageDir, '../../ee/packages/team-desktop/src');
  if (fs.existsSync(teamSrcDir)) {
    const esbuild = require('esbuild');
    const teamOutDir = path.join(editionDir, 'ee');
    const minify = process.env.AGLIT_BUILD_RUNTIME_RELEASE === '1';
    // Only top-level .ts files are compiled. Fail when a subfolder holds source
    // that would be left out of the build.
    const holdsTsFiles = dir => fs.readdirSync(dir, { withFileTypes: true }).some(entry =>
      entry.isDirectory() ? holdsTsFiles(path.join(dir, entry.name)) : entry.name.endsWith('.ts'));
    for (const entry of fs.readdirSync(teamSrcDir, { withFileTypes: true })) {
      if (entry.isDirectory() && holdsTsFiles(path.join(teamSrcDir, entry.name)))
        throw new Error('ee/packages/team-desktop/src/' + entry.name + ' holds .ts files; build-api.js compiles only the top level');
    }
    fs.mkdirSync(teamOutDir, { recursive: true });
    for (const name of fs.readdirSync(teamSrcDir).filter(file => file.endsWith('.ts'))) {
      const source = fs.readFileSync(path.join(teamSrcDir, name), 'utf8')
        .replaceAll('../../../../packages/desktop-app/api/src/', '../../')
        .replaceAll('../../../../packages/desktop-app/', '../../../../')
        .replaceAll('../../../../packages/edition-spi/index.js', '../spi.js');
      // Every path into packages/ must be one of the three rewritten above.
      if (source.includes('../../../../packages/'))
        throw new Error('ee/packages/team-desktop/src/' + name + ' has a packages/ path build-api.js does not rewrite');
      fs.writeFileSync(path.join(teamOutDir, name.replace(/\.ts$/, '.js')), esbuild.transformSync(source, {
        loader: 'ts', format: 'cjs', target: 'node20', minify, keepNames: minify, sourcemap: false,
        supported: { 'dynamic-import': false },
      }).code);
    }
    // The loader accepts only its own missing file, so keep the name it checks for.
    fs.mkdirSync(path.join(teamOutDir, 'team-desktop', 'src'), { recursive: true });
    fs.writeFileSync(path.join(teamOutDir, 'team-desktop', 'src', 'register.js'), "require('../../register');\n");
    rewrite('load.js', '../../../../../ee/packages/team-desktop/src/register', './ee/team-desktop/src/register');
    console.log('[build-api] Team edition compiled.');
  } else console.log('[build-api] Core build: no team edition in this checkout.');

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
} catch (error) {
  console.error('[build-api] ❌ swc transpilation failed');
  // Throw through finally so a failed build cannot leave an untracked compiler config.
  throw error;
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
    'third-party-api/device-signature-auth',
  ];
  const sharedWorkerRoot = path.resolve(packageDir, '../public-api/src/worker');
  const sharedWorkerOutput = path.join(electronDistDir, 'public-api/src/worker');
  fs.rmSync(sharedWorkerOutput, { recursive: true, force: true });
  const sharedWorkerBuild = await require('esbuild').build({
    loader: { '.py': 'text', '.ps1': 'text' },
    metafile: true,
    entryPoints: sharedWorkerEntries.map(entry => path.join(sharedWorkerRoot, `${entry}.ts`)),
    outbase: sharedWorkerRoot,
    outdir: sharedWorkerOutput,
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node20',
    packages: 'external',
    plugins: [desktopManagedDataPlugin(packageDir)],
    minify: process.env.AGLIT_BUILD_RUNTIME_RELEASE === '1',
    sourcemap: false,
    logLevel: 'info',
  });
  assertNoPrivateManagedData(sharedWorkerBuild.metafile);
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
