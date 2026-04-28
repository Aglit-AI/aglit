#!/usr/bin/env node

/**
 * gradient-string depends on chalk@4 (CommonJS), but our workspace hoists chalk@5 (ESM).
 * When gradient-string is bundled into the packaged app it ends up requiring the ESM build,
 * which returns an object whose `.default` property is the real Chalk instance.
 * This patch rewrites gradient-string's entry to unwrap that default export so `chalk.hex`
 * continues to work no matter which chalk version is resolved.
 */

const fs = require('fs');
const path = require('path');

const replaceTarget = "const chalk = require('chalk');";
const replacement = [
  "const chalkModule = require('chalk');",
  "const chalk = typeof chalkModule.hex === 'function'",
  '  ? chalkModule',
  "  : (chalkModule && chalkModule.default && typeof chalkModule.default.hex === 'function'",
  '    ? chalkModule.default',
  '    : chalkModule);',
].join('\n');

function patchGradientString() {
  let resolvedPath;
  try {
    resolvedPath = require.resolve('gradient-string');
  } catch (error) {
    console.warn(
      '[patch-gradient-string] gradient-string is not installed in this build context; skipping patch.'
    );
    return;
  }

  const filePath = path.join(path.dirname(resolvedPath), 'index.js');
  if (!fs.existsSync(filePath)) {
    console.error('[patch-gradient-string] No index.js found at', filePath);
    process.exitCode = 1;
    return;
  }

  const contents = fs.readFileSync(filePath, 'utf8');
  if (contents.includes(replacement)) {
    console.log('[patch-gradient-string] gradient-string already patched');
    return;
  }

  if (!contents.includes(replaceTarget)) {
    console.error('[patch-gradient-string] Expected snippet not found in gradient-string index.js');
    process.exitCode = 1;
    return;
  }

  const updated = contents.replace(replaceTarget, `${replacement}`);
  fs.writeFileSync(filePath, updated, 'utf8');
  console.log('[patch-gradient-string] Applied chalk interop patch at', filePath);
}

patchGradientString();
