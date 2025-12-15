#!/usr/bin/env node

/**
 * Fast API build using swc for transpilation.
 * Type checking is done separately via tsc --noEmit.
 */

const { execSync } = require('child_process');
const path = require('path');
const fs = require('fs');

const packageDir = path.resolve(__dirname, '..');
const apiDir = path.join(packageDir, 'api');
const srcDir = path.join(apiDir, 'src');
const outDir = path.join(apiDir, 'dist');

// Ensure output directory exists
if (!fs.existsSync(outDir)) {
  fs.mkdirSync(outDir, { recursive: true });
}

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
  sourceMaps: true,
};

const swcConfigPath = path.join(apiDir, '.swcrc');
fs.writeFileSync(swcConfigPath, JSON.stringify(swcConfig, null, 2));

try {
  console.log('[build-api] Transpiling with swc...');
  const startTime = Date.now();

  execSync(
    `npx swc "${srcDir}" --out-dir "${outDir}" --config-file "${swcConfigPath}" --copy-files --strip-leading-paths`,
    {
      cwd: packageDir,
      stdio: 'inherit',
    }
  );

  const elapsed = ((Date.now() - startTime) / 1000).toFixed(1);
  console.log(`[build-api] ✅ Transpilation complete in ${elapsed}s`);
} catch (error) {
  console.error('[build-api] ❌ swc transpilation failed');
  process.exit(1);
} finally {
  // Clean up temp config
  if (fs.existsSync(swcConfigPath)) {
    fs.unlinkSync(swcConfigPath);
  }
}

// Generate declaration files using tsc (much faster with emitDeclarationOnly)
try {
  console.log('[build-api] Generating declaration files...');
  const startTime = Date.now();

  execSync(
    `npx tsc -p "${path.join(apiDir, 'tsconfig.json')}" --emitDeclarationOnly --declaration --declarationMap`,
    {
      cwd: packageDir,
      stdio: 'inherit',
    }
  );

  const elapsed = ((Date.now() - startTime) / 1000).toFixed(1);
  console.log(`[build-api] ✅ Declarations generated in ${elapsed}s`);
} catch (error) {
  console.error('[build-api] ❌ Declaration generation failed');
  process.exit(1);
}
