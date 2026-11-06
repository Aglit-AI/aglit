#!/usr/bin/env node

/**
 * Ensures all sharp dependencies are listed as direct dependencies
 * This prevents packaging issues where transitive deps aren't unpacked
 */

const fs = require('fs');
const path = require('path');

const packageJsonPath = path.join(__dirname, '../package.json');
const packageJson = JSON.parse(fs.readFileSync(packageJsonPath, 'utf8'));

// Sharp 0.35 no longer exports package.json, so resolve its public entrypoint.
const sharpPackageJsonPath = path.join(
  path.dirname(require.resolve('sharp')),
  '..',
  'package.json'
);
const sharpPackageJson = JSON.parse(fs.readFileSync(sharpPackageJsonPath, 'utf8'));

const sharpDeps = {
  ...sharpPackageJson.dependencies,
  ...sharpPackageJson.optionalDependencies,
};

// Dependencies that should be added
const platform = process.platform;
const arch = process.arch;

const ensureDep = (section, dep, added) => {
  if (!dep) return false;
  packageJson[section] = packageJson[section] || {};
  if (!packageJson[section][dep]) {
    const version = sharpDeps[dep];
    if (!version) {
      console.warn(`⚠️  Missing version metadata for ${dep} in sharp package.json`);
      return;
    }
    packageJson[section][dep] = version;
    added.push(`${dep}@${version} (${section})`);
    return true;
  }
  return false;
};

const generalDeps = ['semver', 'detect-libc', '@img/colour'];

const platformDeps = [];
if (platform === 'darwin') {
  if (arch === 'arm64') {
    platformDeps.push('@img/sharp-darwin-arm64', '@img/sharp-libvips-darwin-arm64');
  } else {
    platformDeps.push('@img/sharp-darwin-x64', '@img/sharp-libvips-darwin-x64');
  }
} else if (platform === 'linux') {
  if (arch === 'arm64') {
    platformDeps.push('@img/sharp-linux-arm64', '@img/sharp-libvips-linux-arm64');
  } else {
    platformDeps.push('@img/sharp-linux-x64', '@img/sharp-libvips-linux-x64');
  }
}

let modified = false;
const added = [];

for (const dep of generalDeps) {
  if (ensureDep('dependencies', dep, added)) {
    modified = true;
  }
}

for (const dep of platformDeps) {
  if (ensureDep('optionalDependencies', dep, added)) {
    modified = true;
  }
}

if (modified) {
  fs.writeFileSync(packageJsonPath, JSON.stringify(packageJson, null, 2) + '\n');
  console.log('✅ Added missing sharp dependencies:', added.join(', '));
  console.log('   Run: pnpm install');
} else {
  console.log('✅ All sharp dependencies present');
}
