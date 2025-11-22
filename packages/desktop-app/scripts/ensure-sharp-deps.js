#!/usr/bin/env node

/**
 * Ensures all sharp dependencies are listed as direct dependencies
 * This prevents packaging issues where transitive deps aren't unpacked
 */

const fs = require('fs');
const path = require('path');

const packageJsonPath = path.join(__dirname, '../package.json');
const packageJson = JSON.parse(fs.readFileSync(packageJsonPath, 'utf8'));

// Read sharp's package.json to get its dependencies
const sharpPackageJsonPath = require.resolve('sharp/package.json');
const sharpPackageJson = JSON.parse(fs.readFileSync(sharpPackageJsonPath, 'utf8'));

const sharpDeps = {
  ...sharpPackageJson.dependencies,
  ...sharpPackageJson.optionalDependencies,
};

// Dependencies that should be added
const requiredDeps = ['semver', 'detect-libc', '@img/colour'];
const platform = process.platform;
const arch = process.arch;

// Add platform-specific deps
if (platform === 'darwin' && arch === 'arm64') {
  requiredDeps.push('@img/sharp-darwin-arm64');
  requiredDeps.push('@img/sharp-libvips-darwin-arm64');
} else if (platform === 'darwin' && arch === 'x64') {
  requiredDeps.push('@img/sharp-darwin-x64');
  requiredDeps.push('@img/sharp-libvips-darwin-x64');
}

let modified = false;
const missing = [];

for (const dep of requiredDeps) {
  if (!packageJson.dependencies[dep]) {
    const version = sharpDeps[dep];
    if (version) {
      missing.push(`${dep}@${version}`);
      packageJson.dependencies[dep] = version;
      modified = true;
    }
  }
}

if (modified) {
  fs.writeFileSync(packageJsonPath, JSON.stringify(packageJson, null, 2) + '\n');
  console.log('✅ Added missing sharp dependencies:', missing.join(', '));
  console.log('   Run: pnpm install');
} else {
  console.log('✅ All sharp dependencies present');
}
