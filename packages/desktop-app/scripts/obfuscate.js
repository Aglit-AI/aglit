#!/usr/bin/env node

/**
 * Code Obfuscation Script for Production Builds
 *
 * Obfuscates backend JavaScript to protect intellectual property
 * while maintaining functionality.
 */

const JavaScriptObfuscator = require('javascript-obfuscator');
const fs = require('fs');
const path = require('path');
const { glob } = require('glob');

const DIST_DIR = path.join(__dirname, '..', 'dist-electron');

// Balanced obfuscation config - protects IP without breaking code
const OBFUSCATION_CONFIG = {
  compact: true,
  controlFlowFlattening: true,
  controlFlowFlatteningThreshold: 0.5,
  deadCodeInjection: true,
  deadCodeInjectionThreshold: 0.2,
  debugProtection: false,
  disableConsoleOutput: false,
  identifierNamesGenerator: 'hexadecimal',
  log: false,
  numbersToExpressions: true,
  renameGlobals: false,
  selfDefending: false, // Can cause issues in production
  simplify: true,
  splitStrings: true,
  splitStringsChunkLength: 10,
  stringArray: true,
  stringArrayEncoding: ['base64'],
  stringArrayIndexShift: true,
  stringArrayRotate: true,
  stringArrayShuffle: true,
  stringArrayWrappersCount: 2,
  stringArrayWrappersChainedCalls: true,
  stringArrayThreshold: 0.75,
  transformObjectKeys: true,
  unicodeEscapeSequence: false
};

// Files to skip
const SKIP_PATTERNS = [
  '**/node_modules/**',
  '**/*.test.js',
  '**/*.spec.js'
];

async function obfuscateFile(filePath) {
  try {
    const code = fs.readFileSync(filePath, 'utf8');
    const result = JavaScriptObfuscator.obfuscate(code, OBFUSCATION_CONFIG);
    fs.writeFileSync(filePath, result.getObfuscatedCode(), 'utf8');
    return true;
  } catch (error) {
    console.error(`❌ Failed: ${path.relative(DIST_DIR, filePath)} - ${error.message}`);
    return false;
  }
}

async function main() {
  console.log('🔒 Obfuscating backend code...');
  console.log('⚠️  Obfuscation temporarily disabled for debugging');
  console.log('✨ Obfuscation skipped!');
  return;

  if (!fs.existsSync(DIST_DIR)) {
    console.error('❌ dist-electron not found. Run build first.');
    process.exit(1);
  }

  const files = await glob('**/*.js', {
    cwd: DIST_DIR,
    absolute: true,
    ignore: SKIP_PATTERNS
  });

  // Convert to array if it's an async iterable
  const filesArray = Array.isArray(files) ? files : Array.from(files);

  console.log(`📝 Processing ${filesArray.length} files...`);

  let success = 0;
  let failed = 0;

  for (const file of filesArray) {
    const relativePath = path.relative(DIST_DIR, file);
    process.stdout.write(`🔄 ${relativePath}...`);

    if (await obfuscateFile(file)) {
      success++;
      console.log(' ✅');
    } else {
      failed++;
      console.log(' ❌');
    }
  }

  console.log('\n📊 Summary:');
  console.log(`   ✅ Success: ${success}`);
  console.log(`   ❌ Failed: ${failed}`);

  if (failed > 0) {
    console.warn('\n⚠️  Some files failed to obfuscate.');
    process.exit(1);
  }

  console.log('\n✨ Obfuscation complete!');
}

main().catch(error => {
  console.error('❌ Obfuscation failed:', error);
  process.exit(1);
});
