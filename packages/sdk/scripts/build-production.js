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
  reservedStrings: ['aglit-workspace://preview/home/mobile/<project>/index[.]html'],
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

async function main() {
  const skipObfuscation = process.argv.includes('--skip-obfuscation');
  const sourceCommit = git(['rev-parse', 'HEAD']);

  console.log('Building SDK for production...');

  // Step 1: Clean dist directory
  console.log('1. Cleaning dist directory...');
  if (fs.existsSync(DIST_DIR)) {
    fs.rmSync(DIST_DIR, { recursive: true });
  }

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

  if (git(['rev-parse', 'HEAD']) !== sourceCommit) throw new Error('SDK source changed during its build');
  const scopedPaths = SOURCE_PATHS.map(name => '../../' + name);
  const sourceDirty = Boolean(git(['diff', 'HEAD', '--name-only', '--', ...scopedPaths]) || git(['ls-files', '--others', '--exclude-standard', '--', ...scopedPaths]));
  const files = {};
  function inventory(directory) {
    for (const item of fs.readdirSync(directory, {withFileTypes: true})) {
      const file = path.join(directory, item.name);
      if (item.isDirectory()) inventory(file);
      else files[path.relative(DIST_DIR, file).split(path.sep).join('/')] = createHash('sha256').update(fs.readFileSync(file)).digest('hex');
    }
  }
  inventory(DIST_DIR);
  fs.writeFileSync(path.join(DIST_DIR, 'release-build.json'), JSON.stringify({kind: 'aglit-sdk-build-v1', sourceCommit, sourceDirty, obfuscated: !skipObfuscation, files}) + '\n');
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
