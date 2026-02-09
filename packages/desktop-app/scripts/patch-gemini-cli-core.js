#!/usr/bin/env node

/**
 * Patch @google/gemini-cli-core to work under Node's ESM resolution rules.
 *
 * The Gemini CLI core currently imports `mime/lite` (no extension). Node's ESM
 * resolver does not perform extension lookups for package subpaths, so this
 * crashes under our bundled Node runtime (v22) with:
 *   ERR_MODULE_NOT_FOUND: .../node_modules/mime/lite
 *
 * Fix: rewrite `mime/lite` -> `mime/lite.js` in the shipped dist files.
 *
 * We patch:
 * - the workspace node_modules copy (used by dev + packaging)
 * - the current dev runtime-emulation copy if present (used by provider CLIs)
 */

const fs = require('fs');
const os = require('os');
const path = require('path');

const PACKAGE_NAME = '@google/gemini-cli-core';
const RELATIVE_FILES = [
  path.join('dist', 'src', 'utils', 'fileUtils.js'),
  path.join('dist', 'src', 'utils', 'fileUtils.test.js'),
];

function patchFile(filePath) {
  if (!fs.existsSync(filePath)) {
    return { filePath, patched: false, reason: 'missing' };
  }

  const contents = fs.readFileSync(filePath, 'utf8');
  const updated = contents.replace(
    /(['"])mime\/lite(?!\.js)\1/g,
    (_match, quote) => `${quote}mime/lite.js${quote}`
  );

  if (updated === contents) {
    return { filePath, patched: false, reason: 'no-op' };
  }

  fs.writeFileSync(filePath, updated, 'utf8');
  return { filePath, patched: true };
}

function patchPackageAtDir(packageDir) {
  const results = [];
  for (const rel of RELATIVE_FILES) {
    results.push(patchFile(path.join(packageDir, rel)));
  }
  return results;
}

function resolvePackageDir() {
  try {
    const pkgJson = require.resolve(`${PACKAGE_NAME}/package.json`);
    return path.dirname(pkgJson);
  } catch (error) {
    console.warn(
      `[patch-gemini-cli-core] Unable to resolve ${PACKAGE_NAME} from node_modules: ${error.message}`
    );
    return null;
  }
}

function maybePatchRuntimeEmulationCopy() {
  const baseDir = path.resolve(
    process.env.AGLIT_DEV_RUNTIME_ROOT_BASE ||
      process.env.AGLIT_RUNTIME_ROOT_BASE ||
      path.join(os.tmpdir(), 'aglit-ai-dev-runtime-emulation')
  );
  const pointerPath = path.join(baseDir, 'current-runtime.txt');
  if (!fs.existsSync(pointerPath)) {
    return [];
  }

  const runtimeRoot = fs.readFileSync(pointerPath, 'utf8').split('\n')[0].trim();
  if (!runtimeRoot) {
    return [];
  }

  const packageDir = path.join(runtimeRoot, 'node_modules', ...PACKAGE_NAME.split('/'));
  if (!fs.existsSync(path.join(packageDir, 'package.json'))) {
    return [];
  }

  return patchPackageAtDir(packageDir);
}

function main() {
  const patched = [];
  const noOps = [];
  const missing = [];

  const packageDir = resolvePackageDir();
  if (packageDir) {
    for (const result of patchPackageAtDir(packageDir)) {
      if (result.patched) patched.push(result.filePath);
      else if (result.reason === 'missing') missing.push(result.filePath);
      else noOps.push(result.filePath);
    }
  }

  for (const result of maybePatchRuntimeEmulationCopy()) {
    if (result.patched) patched.push(result.filePath);
  }

  if (patched.length === 0) {
    console.log('[patch-gemini-cli-core] No changes needed');
    return;
  }

  console.log(`[patch-gemini-cli-core] Patched ${patched.length} file(s):`);
  for (const filePath of patched) {
    console.log(`- ${filePath}`);
  }

  if (missing.length > 0) {
    console.warn(`[patch-gemini-cli-core] Missing ${missing.length} expected file(s)`);
  }
  if (noOps.length > 0) {
    // Keep quiet; no-op is normal after the first run.
  }
}

main();
