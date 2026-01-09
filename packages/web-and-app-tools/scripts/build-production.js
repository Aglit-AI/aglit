#!/usr/bin/env node

/**
 * Production Build Script for Web and App Tools
 *
 * Compiles TypeScript, minifies, and obfuscates the output
 * for production deployment.
 */

const { execSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const ROOT_DIR = path.join(__dirname, '..');
const DIST_DIR = path.join(ROOT_DIR, 'dist');

// Obfuscation config - lighter weight for tool scripts
const OBFUSCATION_CONFIG = {
  compact: true,
  controlFlowFlattening: true,
  controlFlowFlatteningThreshold: 0.3,
  deadCodeInjection: false,
  debugProtection: false,
  disableConsoleOutput: false,
  identifierNamesGenerator: 'hexadecimal',
  log: false,
  numbersToExpressions: true,
  renameGlobals: false,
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
  transformObjectKeys: false,
  unicodeEscapeSequence: false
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

  console.log('Building web-and-app-tools for production...');

  // Step 1: Clean dist directory
  console.log('1. Cleaning dist directory...');
  if (fs.existsSync(DIST_DIR)) {
    fs.rmSync(DIST_DIR, { recursive: true });
  }

  // Step 2: Compile TypeScript (generates .js and .d.ts files)
  console.log('2. Compiling TypeScript...');
  try {
    execSync('npx tsc', { cwd: ROOT_DIR, stdio: 'inherit' });
  } catch (error) {
    console.error('TypeScript compilation failed');
    process.exit(1);
  }

  // Step 3: Minify JavaScript files with esbuild
  console.log('3. Minifying JavaScript files...');
  const jsFiles = getAllJsFiles(DIST_DIR);

  for (const file of jsFiles) {
    try {
      // Use ESM format for this package
      execSync(
        `npx esbuild "${file}" --outfile="${file}" --allow-overwrite --minify --target=es2022 --format=esm`,
        { cwd: ROOT_DIR, stdio: 'pipe' }
      );
    } catch (error) {
      console.error(`  Failed to minify: ${path.basename(file)}`);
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

  console.log('\nweb-and-app-tools production build complete!');
}

function getAllJsFiles(dir) {
  const files = [];

  if (!fs.existsSync(dir)) {
    return files;
  }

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
