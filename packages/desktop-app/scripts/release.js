#!/usr/bin/env node

/**
 * Desktop App Release Helper
 * Convenience script for releasing from the desktop-app package directory
 */

const { execSync } = require('child_process');
const path = require('path');

function runCommand(command, description) {
  console.log(`🚀 ${description}...`);
  try {
    execSync(command, { stdio: 'inherit', cwd: path.join(__dirname, '..') });
    console.log(`✅ ${description} completed`);
  } catch (error) {
    console.error(`❌ ${description} failed:`, error.message);
    process.exit(1);
  }
}

function showUsage() {
  console.log(`
🎯 Desktop App Release Helper

Usage: npm run release:help OR node scripts/release.js [command]

Available Commands:
  patch              - Increment patch version and create git tag
  minor              - Increment minor version and create git tag
  major              - Increment major version and create git tag
  patch-push         - Increment patch + push to trigger CI release
  minor-push         - Increment minor + push to trigger CI release
  major-push         - Increment major + push to trigger CI release
  manual [version]   - Trigger manual GitHub Actions release
  current            - Show current version
  status             - Show git and release status

Deploy Commands (same as release):
  npm run deploy          # Deploy with patch increment (default)
  npm run deploy:minor    # Deploy with minor increment
  npm run deploy:major    # Deploy with major increment
  npm run deploy:manual   # Manual deploy trigger

Examples:
  npm run deploy               # Quick patch deployment
  npm run release:patch:push   # Same as deploy
  npm run release:manual       # Manual release with current version
  node scripts/release.js manual v1.2.3  # Manual release with specific version

Workflow:
1. npm run release:patch:push  - Creates version, tags, and triggers CI
2. Monitor: gh run list --workflow="master-release.yml" --limit=3
3. Check: https://github.com/Aglit-AI/desktop-app-release/releases
`);
}

function getCurrentVersion() {
  const packagePath = path.join(__dirname, '..', 'package.json');
  const package = require(packagePath);
  return package.version;
}

function main() {
  const args = process.argv.slice(2);
  const command = args[0];

  if (!command || command === 'help') {
    showUsage();
    return;
  }

  switch (command) {
    case 'patch':
      runCommand('node ../../scripts/release.js patch', 'Creating patch release');
      break;

    case 'minor':
      runCommand('node ../../scripts/release.js minor', 'Creating minor release');
      break;

    case 'major':
      runCommand('node ../../scripts/release.js major', 'Creating major release');
      break;

    case 'patch-push':
      runCommand('npm run release:patch:push', 'Creating patch release and pushing');
      break;

    case 'minor-push':
      runCommand('npm run release:minor:push', 'Creating minor release and pushing');
      break;

    case 'major-push':
      runCommand('npm run release:major:push', 'Creating major release and pushing');
      break;

    case 'manual':
      const version = args[1];
      if (version) {
        runCommand(`gh workflow run manual-release.yml --field version=${version} --field draft=true`, `Triggering manual release ${version}`);
      } else {
        const currentVersion = getCurrentVersion();
        runCommand(`gh workflow run manual-release.yml --field version=v${currentVersion} --field draft=true`, `Triggering manual release v${currentVersion}`);
      }
      console.log('🔍 Monitor progress: gh run list --workflow="manual-release.yml" --limit=3');
      break;

    case 'current':
      const currentVersion = getCurrentVersion();
      console.log(`📦 Current version: ${currentVersion}`);
      break;

    case 'status':
      console.log('📊 Release Status:');
      console.log(`📦 Current version: ${getCurrentVersion()}`);
      runCommand('git status --porcelain', 'Checking git status');
      runCommand('gh run list --workflow="manual-release.yml" --limit=3', 'Recent manual releases');
      runCommand('gh run list --workflow="master-release.yml" --limit=3', 'Recent auto releases');
      break;

    default:
      console.error(`❌ Unknown command: ${command}`);
      showUsage();
      process.exit(1);
  }
}

if (require.main === module) {
  main();
}

module.exports = { main };