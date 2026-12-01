#!/usr/bin/env node

/**
 * Production Build Script for SDK
 *
 * Compiles TypeScript, minifies, and obfuscates the output
 * for production deployment.
 */

const esbuild = require('esbuild');
const { generateDtsBundle } = require('dts-bundle-generator');
const { execFileSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const fs = require('fs');
const path = require('path');

const ROOT_DIR = path.join(__dirname, '..');
const DIST_DIR = path.join(ROOT_DIR, 'dist');
const SOURCE_PATHS = ['packages/sdk', 'packages/types', 'packages/crypto', 'packages/public-api-client', 'scripts/sync', 'package.json', 'pnpm-lock.yaml', 'pnpm-workspace.yaml', '.npmrc', 'scripts/deploy/npm-publishing-client.cjs', 'scripts/deploy/scan-npm-sdk.py', 'scripts/deploy/release-privacy-policy.cjs', 'scripts/deploy/scan-github-release.py'];
const git = args => execFileSync('git', args, {cwd: ROOT_DIR, encoding: 'utf8', timeout: 15000}).trim();

// Obfuscation config - lighter weight for SDK to maintain compatibility
const OBFUSCATION_CONFIG = {
  seed: 1,
  compact: true,
  controlFlowFlattening: true,
  controlFlowFlatteningThreshold: 0.3,
  deadCodeInjection: false, // Disabled for SDK to reduce size
  debugProtection: false,
  disableConsoleOutput: false,
  identifierNamesGenerator: 'hexadecimal',
  log: false,
  numbersToExpressions: true,
  renameGlobals: false, // Keep exports accessible
  // Preserve the exact virtual preview example for inspection in the packed SDK.
  reservedStrings: ['aglit-workspace://preview/<project-path>/index[.]html'],
  selfDefending: false,
  simplify: true,
  splitStrings: true,
  splitStringsChunkLength: 10,
  stringArray: true,
  stringArrayEncoding: ['base64'],
  stringArrayIndexShift: true,
  stringArrayRotate: true,
  stringArrayShuffle: true,
  stringArrayWrappersCount: 1,
  stringArrayWrappersChainedCalls: true,
  stringArrayThreshold: 0.5,
  transformObjectKeys: false, // Keep object keys for API compatibility
  unicodeEscapeSequence: false,
};

async function obfuscateFile(filePath) {
  const JavaScriptObfuscator = require('javascript-obfuscator');
  try {
    const code = fs.readFileSync(filePath, 'utf8');
    const result = JavaScriptObfuscator.obfuscate(code, OBFUSCATION_CONFIG);
    fs.writeFileSync(filePath, result.getObfuscatedCode(), 'utf8');
    return true;
  } catch (error) {
    console.error(`  Failed: ${path.basename(filePath)} - ${error.message}`);
    return false;
  }
}

// Desktop build:deps opts in with --desktop-build-cache: a clean tree builds
// byte-identical SDK output for the same inputs (the obfuscator is seeded), so a
// private device-local cache keyed by the content of every input restores dist/.
// Each entry carries a sha256 manifest checked on restore. The receipt is always
// rewritten and records the restore; SDK publication builds cold and rejects it.
const CACHE_ROOT = path.join(require('node:os').homedir(), '.aglit-ai', 'cache', 'sdk-production-build');
const CACHE_SKIP = new Set(['node_modules', 'dist', '.cache', 'coverage', '.nx', '.turbo']);
const CACHE_TOOLS = ['esbuild', 'dts-bundle-generator', 'typescript', 'javascript-obfuscator'];
const sha256 = data => createHash('sha256').update(data).digest('hex');
function tsconfigChain() {
  const files = new Set(['tsconfig.base.json', 'tsconfig.json']);
  let next = path.join(ROOT_DIR, 'tsconfig.publish.json');
  for (let depth = 0; next && depth < 8; depth++) {
    files.add(path.relative(path.join(ROOT_DIR, '..', '..'), next).split(path.sep).join('/'));
    const text = fs.readFileSync(next, 'utf8').replace(/^\s*\/\/.*$/gm, '');
    const parent = /"extends"\s*:\s*"([^"]+)"/.exec(text)?.[1];
    next = parent && (parent.startsWith('.') ? path.resolve(path.dirname(next), parent.endsWith('.json') ? parent : parent + '.json') : null);
  }
  return [...files];
}
function buildCacheKey(skipObfuscation) {
  const hash = createHash('sha256').update(JSON.stringify({kind: 'aglit-sdk-build-cache-v2', node: process.version, skipObfuscation,
    tools: CACHE_TOOLS.map(name => {
      try { return name + '@' + fs.readFileSync(require.resolve(name + '/package.json', {paths: [ROOT_DIR]}), 'utf8'); } catch { return name + '@missing'; }
    })}));
  const visit = relative => {
    const file = path.join(ROOT_DIR, '..', '..', relative);
    const stat = fs.lstatSync(file, {throwIfNoEntry: false});
    if (!stat) return hash.update('missing\0' + relative + '\0');
    if (stat.isSymbolicLink()) return hash.update('link\0' + relative + '\0' + fs.readlinkSync(file) + '\0');
    if (stat.isDirectory()) {
      for (const name of fs.readdirSync(file).sort()) if (!CACHE_SKIP.has(name)) visit(relative + '/' + name);
      return;
    }
    hash.update('file\0' + relative + '\0').update(fs.readFileSync(file)).update('\0');
  };
  // SOURCE_PATHS covers this script, packages/sdk/package.json and tsconfigs, and pnpm-lock.yaml.
  for (const name of [...SOURCE_PATHS, ...tsconfigChain()]) visit(name);
  return hash.digest('hex');
}
function listFiles(directory, prefix = '') {
  const files = [];
  for (const item of fs.readdirSync(directory, {withFileTypes: true})) {
    const relative = prefix + item.name;
    if (item.isDirectory()) files.push(...listFiles(path.join(directory, item.name), relative + '/'));
    else if (item.isFile()) files.push(relative);
    else throw new Error('SDK build cache contains an unexpected entry: ' + relative);
  }
  return files;
}
function restoreBuildCache(key) {
  const entry = path.join(CACHE_ROOT, key);
  if (!fs.existsSync(entry)) return false;
  try {
    const manifest = JSON.parse(fs.readFileSync(path.join(entry, 'manifest.json'), 'utf8'));
    const stored = listFiles(path.join(entry, 'files')).sort();
    const expected = Object.keys(manifest.files || {}).sort();
    if (manifest.kind !== 'aglit-sdk-build-cache-entry-v1' || manifest.key !== key || !expected.length ||
      JSON.stringify(stored) !== JSON.stringify(expected)) throw new Error('entry does not match its manifest');
    const contents = expected.map(name => {
      const data = fs.readFileSync(path.join(entry, 'files', name));
      if (sha256(data) !== manifest.files[name]) throw new Error('hash mismatch for ' + name);
      return [name, data];
    });
    for (const [name, data] of contents) {
      fs.mkdirSync(path.dirname(path.join(DIST_DIR, name)), {recursive: true});
      fs.writeFileSync(path.join(DIST_DIR, name), data);
    }
    fs.utimesSync(entry, new Date(), new Date());
    return true;
  } catch (error) {
    console.warn('   SDK build cache entry rejected (' + error.message + '); rebuilding');
    fs.rmSync(entry, {recursive: true, force: true});
    fs.rmSync(DIST_DIR, {recursive: true, force: true});
    fs.mkdirSync(DIST_DIR, {recursive: true});
    return false;
  }
}
function storeBuildCache(key) {
  const staging = path.join(CACHE_ROOT, '.tmp-' + process.pid + '-' + key);
  try {
    fs.mkdirSync(CACHE_ROOT, {recursive: true, mode: 0o700});
    fs.chmodSync(CACHE_ROOT, 0o700);
    fs.rmSync(staging, {recursive: true, force: true});
    const files = {};
    for (const name of listFiles(DIST_DIR)) {
      if (name === 'release-build.json') continue;
      const data = fs.readFileSync(path.join(DIST_DIR, name));
      const target = path.join(staging, 'files', name);
      fs.mkdirSync(path.dirname(target), {recursive: true, mode: 0o700});
      fs.writeFileSync(target, data, {mode: 0o600});
      files[name] = sha256(data);
    }
    fs.writeFileSync(path.join(staging, 'manifest.json'), JSON.stringify({kind: 'aglit-sdk-build-cache-entry-v1', key, files}) + '\n', {mode: 0o600});
    fs.chmodSync(staging, 0o700);
    fs.rmSync(path.join(CACHE_ROOT, key), {recursive: true, force: true});
    fs.renameSync(staging, path.join(CACHE_ROOT, key));
    const entries = fs.readdirSync(CACHE_ROOT).filter(name => /^[a-f0-9]{64}$/.test(name))
      .map(name => ({name, at: fs.statSync(path.join(CACHE_ROOT, name)).mtimeMs})).sort((a, b) => b.at - a.at);
    for (const old of entries.slice(4)) fs.rmSync(path.join(CACHE_ROOT, old.name), {recursive: true, force: true});
  } catch (error) {
    fs.rmSync(staging, {recursive: true, force: true});
    console.warn('   SDK build cache not stored: ' + error.message);
  }
}

async function main() {
  const skipObfuscation = process.argv.includes('--skip-obfuscation');
  // Synced Dev followers (push-dev-source) intentionally have no .git; only the
  // desktop Dev build may take the commit from the follower marker, and its
  // receipt is always dirty so SDK publication still rejects it.
  const desktopBuild = process.argv.includes('--desktop-build-cache');
  const followMarker = path.join(ROOT_DIR, '..', '..', '.aglit-dev-follow.json');
  const hasGit = (() => { try { git(['rev-parse', '--git-dir']); return true; } catch { return false; } })();
  let sourceCommit;
  if (hasGit) sourceCommit = git(['rev-parse', 'HEAD']);
  else {
    const marker = desktopBuild && fs.existsSync(followMarker) ? JSON.parse(fs.readFileSync(followMarker, 'utf8')) : null;
    if (marker?.kind !== 'aglit-dev-follow-v1' || !/^[a-f0-9]{40}$/.test(marker.commit || '')) throw new Error('SDK build needs a git checkout, or a desktop Dev build in a push-dev-source follower');
    sourceCommit = marker.commit;
    console.log('SDK build in a synced Dev follower at ' + sourceCommit.slice(0, 10) + ' (receipt marked dirty)');
  }

  console.log('Building SDK for production...');

  // Step 1: Clean dist directory
  console.log('1. Cleaning dist directory...');
  if (fs.existsSync(DIST_DIR)) {
    fs.rmSync(DIST_DIR, { recursive: true });
  }
  const cacheKey = process.argv.includes('--desktop-build-cache') && process.env.AGLIT_SDK_BUILD_CACHE !== '0' ? buildCacheKey(skipObfuscation) : null;
  const cacheRestored = Boolean(cacheKey) && (fs.mkdirSync(DIST_DIR, {recursive: true}), restoreBuildCache(cacheKey));
  if (cacheRestored) {
    console.log('2-4. Restored the verified SDK build for unchanged inputs (' + cacheKey.slice(0, 12) + ')');
  } else {

  // Every supported subpath includes its workspace code and declaration closure.
  // Installed consumers need only the public undici dependency, never our repo.
  console.log('2. Bundling JavaScript and public declarations...');
  fs.mkdirSync(DIST_DIR, { recursive: true });
  const entries = ['index.ts', 'browser.ts'];
  const config = path.join(ROOT_DIR, 'tsconfig.publish.json');
  const declarations = generateDtsBundle(entries.map(name => ({
    filePath: path.join(ROOT_DIR, 'src', name),
    libraries: { inlinedLibraries: ['@aglit-ai/types', '@aglit-ai/crypto', '@aglit-ai/public-api-client'] },
    output: { noBanner: true, exportReferencedTypes: false },
  })), { preferredConfigPath: config });
  for (const [index, name] of entries.entries()) {
    const stem = name.slice(0, -3);
    const result = await esbuild.build({
      entryPoints: [path.join(ROOT_DIR, 'src', name)],
      outfile: path.join(DIST_DIR, stem + '.js'),
      bundle: true, format: 'cjs', platform: stem === 'browser' ? 'browser' : 'node',
      target: 'es2020', external: ['undici'], tsconfig: config,
      metafile: true, sourcemap: false,
    });
    if (Object.values(result.metafile.outputs).some(output => output.imports.some(input => input.external && input.path.startsWith('@aglit-ai/')))) {
      throw new Error('SDK bundle retained a private workspace dependency');
    }
    if (declarations[index].includes('@aglit-ai/')) throw new Error('SDK declarations retained a private workspace dependency');
    fs.writeFileSync(path.join(DIST_DIR, stem + '.d.ts'), declarations[index]);
  }

  // Keep the SDK entrypoint usable in an installed app without workspace-only schema files.
  // These remain copies of the canonical OpenAPI sources, never separate contracts.
  const schemaDir = path.join(DIST_DIR, 'schema');
  fs.mkdirSync(schemaDir, { recursive: true });
  for (const name of ['api.openapi.yaml', 'tools-api.openapi.yaml']) {
    fs.copyFileSync(path.join(ROOT_DIR, '..', 'types', 'schema', name), path.join(schemaDir, name));
  }

  // Step 3: Minify JavaScript files with esbuild
  console.log('3. Minifying JavaScript files...');
  const jsFiles = getAllJsFiles(DIST_DIR);

  for (const file of jsFiles) {
    try {
      const source = fs.readFileSync(file, 'utf8');
      const result = esbuild.transformSync(source, {
        loader: 'js',
        minify: true,
        target: 'es2020',
      });
      fs.writeFileSync(file, result.code, 'utf8');
    } catch (error) {
      throw new Error(`Failed to minify SDK member ${path.basename(file)}`, { cause: error });
    }
  }

  // Step 4: Obfuscate JavaScript files
  if (!skipObfuscation) {
    console.log('4. Obfuscating JavaScript files...');
    let success = 0;
    let failed = 0;

    for (const file of jsFiles) {
      if (await obfuscateFile(file)) {
        success++;
      } else {
        failed++;
      }
    }

    console.log(`   Obfuscated: ${success} files, Failed: ${failed} files`);
    if (failed) throw new Error('SDK obfuscation did not complete');
  } else {
    console.log('4. Skipping obfuscation (--skip-obfuscation flag)');
  }
  if (cacheKey && buildCacheKey(skipObfuscation) === cacheKey) storeBuildCache(cacheKey);
  }

  if (hasGit && git(['rev-parse', 'HEAD']) !== sourceCommit) throw new Error('SDK source changed during its build');
  const scopedPaths = SOURCE_PATHS.map(name => '../../' + name);
  const sourceDirty = !hasGit || Boolean(git(['diff', 'HEAD', '--name-only', '--', ...scopedPaths]) || git(['ls-files', '--others', '--exclude-standard', '--', ...scopedPaths]));
  const files = {};
  function inventory(directory) {
    for (const item of fs.readdirSync(directory, {withFileTypes: true})) {
      const file = path.join(directory, item.name);
      if (item.isDirectory()) inventory(file);
      else files[path.relative(DIST_DIR, file).split(path.sep).join('/')] = createHash('sha256').update(fs.readFileSync(file)).digest('hex');
    }
  }
  inventory(DIST_DIR);
  fs.writeFileSync(path.join(DIST_DIR, 'release-build.json'), JSON.stringify({kind: 'aglit-sdk-build-v1', sourceCommit, sourceDirty, obfuscated: !skipObfuscation, cacheRestored, files}) + '\n');
  console.log('\nSDK production build complete!');
}

function getAllJsFiles(dir) {
  const files = [];
  const entries = fs.readdirSync(dir, { withFileTypes: true });

  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...getAllJsFiles(fullPath));
    } else if (entry.name.endsWith('.js')) {
      files.push(fullPath);
    }
  }

  return files;
}

main().catch(error => {
  console.error('Build failed:', error);
  process.exit(1);
});
