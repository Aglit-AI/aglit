#!/usr/bin/env node

/**
 * Production Build Script for SDK
 *
 * Compiles TypeScript, minifies, and obfuscates the output
 * for production deployment.
 */

const { execFileSync } = require('child_process');
const esbuild = require('esbuild');
const fs = require('fs');
const path = require('path');

const ROOT_DIR = path.join(__dirname, '..');
const DIST_DIR = path.join(ROOT_DIR, 'dist');

// Obfuscation config - lighter weight for SDK to maintain compatibility
const OBFUSCATION_CONFIG = {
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

  console.log('Building SDK for production...');

  // Step 1: Clean dist directory
  console.log('1. Cleaning dist directory...');
  if (fs.existsSync(DIST_DIR)) {
    fs.rmSync(DIST_DIR, { recursive: true });
  }

  // Step 2: Compile TypeScript (generates .js and .d.ts files)
  console.log('2. Compiling TypeScript...');
  try {
    execFileSync(process.execPath, [require.resolve('typescript/bin/tsc')], {
      cwd: ROOT_DIR,
      stdio: 'inherit',
    });
  } catch (error) {
    console.error('TypeScript compilation failed');
    process.exit(1);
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
      console.error(`  Failed to minify: ${path.basename(file)} - ${error.message}`);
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
  } else {
    console.log('4. Skipping obfuscation (--skip-obfuscation flag)');
  }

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
