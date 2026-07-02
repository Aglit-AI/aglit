#!/usr/bin/env node

const fs = require('fs');
const path = require('path');

const cwd = process.cwd();
const distRoot = path.resolve(cwd, process.argv[2] || 'dist');

const FROM_RE = /(from\s*['"])(\.{1,2}\/[^'"]+?)(['"])/g;
const DYNAMIC_IMPORT_RE = /(\bimport\s*\(\s*['"])(\.{1,2}\/[^'"]+?)(['"]\s*\))/g;
const EXPLICIT_EXTENSION_RE = /\.(?:js|mjs|cjs|json)$/i;

const rewriteSpecifier = (filePath, specifier) => {
  if (EXPLICIT_EXTENSION_RE.test(specifier)) {
    return specifier;
  }

  const absoluteBase = path.resolve(path.dirname(filePath), specifier);
  if (fs.existsSync(`${absoluteBase}.js`)) {
    return `${specifier}.js`;
  }

  if (fs.existsSync(absoluteBase) && fs.statSync(absoluteBase).isDirectory()) {
    if (fs.existsSync(path.join(absoluteBase, 'index.js'))) {
      return `${specifier}/index.js`;
    }
  }

  return specifier;
};

const rewriteFile = filePath => {
  const original = fs.readFileSync(filePath, 'utf8');
  let changed = false;

  const rewrite = (_match, prefix, specifier, suffix) => {
    const nextSpecifier = rewriteSpecifier(filePath, specifier);
    if (nextSpecifier !== specifier) {
      changed = true;
    }
    return `${prefix}${nextSpecifier}${suffix}`;
  };

  const updated = original.replace(FROM_RE, rewrite).replace(DYNAMIC_IMPORT_RE, rewrite);

  if (changed) {
    fs.writeFileSync(filePath, updated, 'utf8');
  }

  return changed;
};

const walk = dirPath => {
  const results = [];
  if (!fs.existsSync(dirPath)) {
    return results;
  }

  let entries;
  try {
    entries = fs.readdirSync(dirPath, { withFileTypes: true });
  } catch (error) {
    if (error?.code === 'ENOENT') {
      return results;
    }
    throw error;
  }

  for (const entry of entries) {
    if (entry.name.includes('.bak-') || entry.name.endsWith('.__staging__')) {
      continue;
    }
    const fullPath = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      results.push(...walk(fullPath));
    } else if (entry.isFile() && fullPath.endsWith('.js')) {
      results.push(fullPath);
    }
  }
  return results;
};

let changedFiles = 0;
for (const filePath of walk(distRoot)) {
  if (rewriteFile(filePath)) {
    changedFiles += 1;
  }
}

console.log(JSON.stringify({ ok: true, distRoot, changedFiles }, null, 2));
