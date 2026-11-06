#!/usr/bin/env node

/**
 * Web App Release script for Aglit AI
 * Handles version bumping, git tagging, and release preparation for web deployment
 */

const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');

// Support both root and workspace contexts
const isWorkspaceContext = process.cwd().includes('/packages/');
const packagePath = isWorkspaceContext
  ? path.join(__dirname, '..', '..', 'packages', 'web-app', 'package.json')
  : path.join(__dirname, '..', '..', 'packages', 'web-app', 'package.json');

const package = require(packagePath);

function getCurrentVersion() {
  return package.version;
}

function updateVersion(newVersion) {
  package.version = newVersion;
  fs.writeFileSync(packagePath, JSON.stringify(package, null, 2) + '\n');
  console.log(`✅ Updated web app package.json version to ${newVersion}`);
}

function createGitTag(version) {
  try {
    // Change to root directory for git operations
    const rootDir = path.join(__dirname, '..', '..');
    const originalCwd = process.cwd();

    process.chdir(rootDir);

    execSync(`git add packages/web-app/package.json`, { stdio: 'inherit' });
    execSync(`git commit -m "chore: bump web app version to ${version}"`, { stdio: 'inherit' });
    execSync(`git tag -a web-v${version} -m "Web App Release web-v${version}"`, { stdio: 'inherit' });

    // Restore original working directory
    process.chdir(originalCwd);

    console.log(`✅ Created git tag web-v${version}`);
  } catch (error) {
    console.error('❌ Failed to create git tag:', error.message);
    process.exit(1);
  }
}

function pushToRemote() {
  try {
    execSync('git push origin main', { stdio: 'inherit' });
    execSync('git push origin --tags', { stdio: 'inherit' });
    console.log('✅ Pushed changes and tags to remote');
  } catch (error) {
    console.error('❌ Failed to push to remote:', error.message);
    process.exit(1);
  }
}

function incrementVersion(version, type) {
  const parts = version.split('.').map(Number);

  switch (type) {
    case 'patch':
      parts[2]++;
      break;
    case 'minor':
      parts[1]++;
      parts[2] = 0;
      break;
    case 'major':
      parts[0]++;
      parts[1] = 0;
      parts[2] = 0;
      break;
    default:
      throw new Error('Invalid version type. Use: patch, minor, or major');
  }

  return parts.join('.');
}

function main() {
  const args = process.argv.slice(2);
  const command = args[0];

  if (!command) {
    console.log(`
Usage: node scripts/deploy/web-release.js <command> [options]

Commands:
  patch       Increment patch version (0.0.x)
  minor       Increment minor version (0.x.0)
  major       Increment major version (x.0.0)
  version     Set specific version
  current     Show current version

Examples:
  node scripts/deploy/web-release.js patch
  node scripts/deploy/web-release.js minor
  node scripts/deploy/web-release.js version 1.2.3
  node scripts/deploy/web-release.js current
`);
    process.exit(0);
  }

  const currentVersion = getCurrentVersion();
  console.log(`🌐 Current web app version: ${currentVersion}`);

  switch (command) {
    case 'current':
      // Just show current version
      break;

    case 'patch':
    case 'minor':
    case 'major':
      const newVersion = incrementVersion(currentVersion, command);
      console.log(`🚀 Releasing web app version ${newVersion} (${command} update)`);

      updateVersion(newVersion);
      createGitTag(newVersion);

      console.log(`
🎉 Web app release prepared! Next steps:

1. Deploy to Cloudflare Pages:
   cd packages/web-app && pnpm run deploy

2. Or push changes to remote first:
   pnpm run web:release:push

3. For production release with version bump + deploy:
   cd packages/web-app && pnpm run deploy:production

This will:
   - Build the web application
   - Deploy to Cloudflare Pages (aglit.ai)
   - Update version and create git tag
`);
      break;

    case 'version':
      const specifiedVersion = args[1];
      if (!specifiedVersion) {
        console.error('❌ Please specify a version number');
        process.exit(1);
      }

      if (!/^\d+\.\d+\.\d+$/.test(specifiedVersion)) {
        console.error('❌ Version must be in format x.y.z');
        process.exit(1);
      }

      console.log(`🚀 Setting web app version to ${specifiedVersion}`);
      updateVersion(specifiedVersion);
      createGitTag(specifiedVersion);
      break;

    default:
      console.error(`❌ Unknown command: ${command}`);
      process.exit(1);
  }
}

if (require.main === module) {
  main();
}

module.exports = {
  getCurrentVersion,
  updateVersion,
  incrementVersion
};
