#!/usr/bin/env node

/**
 * Release script for Aglit AI
 * Handles version bumping, git tagging, and release preparation
 */

const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');

// Support both root and workspace contexts
const isWorkspaceContext = process.cwd().includes('/packages/');
const packagePath = isWorkspaceContext
  ? path.join(__dirname, '..', 'packages', 'desktop-app', 'package.json')
  : path.join(__dirname, '..', 'packages', 'desktop-app', 'package.json');

const package = require(packagePath);

function getCurrentVersion() {
  return package.version;
}

function updateVersion(newVersion) {
  package.version = newVersion;
  fs.writeFileSync(packagePath, JSON.stringify(package, null, 2) + '\n');
  console.log(`✅ Updated desktop app package.json version to ${newVersion}`);
}

function tagExists(version) {
  try {
    execSync(`git rev-parse v${version}`, { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

function findNextAvailableVersion(baseVersion) {
  const rootDir = path.join(__dirname, '..');
  const originalCwd = process.cwd();
  process.chdir(rootDir);

  let version = baseVersion;
  let parts = version.split('.').map(Number);

  while (tagExists(version)) {
    console.log(`⚠️  Tag v${version} already exists, incrementing...`);
    parts[2]++; // Increment patch version
    version = parts.join('.');
  }

  process.chdir(originalCwd);
  return version;
}

function createGitTag(version) {
  try {
    // Change to root directory for git operations
    const rootDir = path.join(__dirname, '..');
    const originalCwd = process.cwd();

    process.chdir(rootDir);

    // Check if tag exists and find next available version
    const finalVersion = findNextAvailableVersion(version);

    if (finalVersion !== version) {
      console.log(`📌 Using next available version: ${finalVersion}`);
      // Update package.json with the new version
      updateVersion(finalVersion);
      version = finalVersion;
    }

    execSync(`git add packages/desktop-app/package.json`, { stdio: 'inherit' });
    execSync(`git commit -m "chore: bump desktop app version to ${version}"`, { stdio: 'inherit' });
    execSync(`git tag -a v${version} -m "Release v${version}"`, { stdio: 'inherit' });

    // Restore original working directory
    process.chdir(originalCwd);

    console.log(`✅ Created git tag v${version}`);
    return version;
  } catch (error) {
    console.error('❌ Failed to create git tag:', error.message);
    process.exit(1);
  }
}

function pushToRemote(specificTag) {
  try {
    execSync('git push origin master', { stdio: 'inherit' });

    if (specificTag) {
      // Push only the specific tag
      execSync(`git push origin v${specificTag}`, { stdio: 'inherit' });
      console.log(`✅ Pushed changes and tag v${specificTag} to remote`);
    } else {
      // Fallback to pushing all tags (legacy behavior)
      execSync('git push origin --tags', { stdio: 'inherit' });
      console.log('✅ Pushed changes and tags to remote');
    }
  } catch (error) {
    console.error('❌ Failed to push to remote:', error.message);
    process.exit(1);
  }
}

function triggerWorkflow(version, draft = false) {
  try {
    console.log(`🚀 Triggering GitHub workflow for v${version}...`);
    execSync(
      `gh workflow run manual-release.yml --field version=v${version} --field draft=${draft}`,
      { stdio: 'inherit' }
    );
    console.log(`✅ Workflow triggered successfully`);
    console.log(`\n📊 Monitor progress:`);
    console.log(`   gh run list --workflow=manual-release.yml --limit=1`);
    console.log(`   gh run watch`);
    console.log(`\n🎉 Once complete, view release at:`);
    console.log(`   https://github.com/Aglit-AI/desktop-app-release/releases`);
  } catch (error) {
    console.error('❌ Failed to trigger workflow:', error.message);
    console.error('You can manually trigger it with:');
    console.error(`   gh workflow run manual-release.yml --field version=v${version} --field draft=${draft}`);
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
Usage: node scripts/release.js <command> [options]

Commands:
  patch       Increment patch version (0.0.x)
  minor       Increment minor version (0.x.0)
  major       Increment major version (x.0.0)
  version     Set specific version
  current     Show current version
  deploy      Full deploy: bump, push, and trigger workflow
  workflow    Trigger workflow for specific version

Examples:
  node scripts/release.js patch
  node scripts/release.js minor
  node scripts/release.js version 1.2.3
  node scripts/release.js current
  node scripts/release.js deploy patch
  node scripts/release.js workflow 0.4.17
`);
    process.exit(0);
  }

  const currentVersion = getCurrentVersion();
  console.log(`📦 Current version: ${currentVersion}`);

  switch (command) {
    case 'current':
      // Just show current version
      break;

    case 'patch':
    case 'minor':
    case 'major':
      const newVersion = incrementVersion(currentVersion, command);
      console.log(`🚀 Releasing version ${newVersion} (${command} update)`);

      updateVersion(newVersion);
      const finalVersion = createGitTag(newVersion);

      console.log(`
🎉 Release prepared! Next steps:

1. Push to remote to trigger GitHub Actions:
   npm run release:push

2. Or push manually:
   git push origin master
   git push origin v${finalVersion}

3. GitHub Actions will automatically:
   - Build desktop app for all platforms
   - Create signed releases
   - Publish to aglit-ai/desktop-app-release repository
   - Update electron-updater feeds
`);
      break;

    case 'push':
      // Push with specific tag only
      const tagVersion = args[1];
      if (!tagVersion) {
        console.error('❌ Please specify a version to push');
        process.exit(1);
      }
      pushToRemote(tagVersion);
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

      console.log(`🚀 Setting version to ${specifiedVersion}`);
      updateVersion(specifiedVersion);
      createGitTag(specifiedVersion);
      break;

    case 'deploy':
      const deployType = args[1] || 'patch';
      if (!['patch', 'minor', 'major'].includes(deployType)) {
        console.error('❌ Deploy type must be patch, minor, or major');
        process.exit(1);
      }

      // Generate icons before deploying
      console.log('🎨 Generating app icons...');
      try {
        const rootDir = path.join(__dirname, '..');
        execSync('node assets/generate-icons.js', { cwd: rootDir, stdio: 'inherit' });
        console.log('✅ Icons generated successfully');
      } catch (error) {
        console.error('❌ Failed to generate icons:', error.message);
        console.error('⚠️  Continuing with deploy anyway...');
      }

      const deployVersion = incrementVersion(currentVersion, deployType);
      console.log(`🚀 Full deploy: ${deployVersion} (${deployType} update)`);

      updateVersion(deployVersion);
      const deployFinalVersion = createGitTag(deployVersion);
      pushToRemote(deployFinalVersion);
      triggerWorkflow(deployFinalVersion, false);
      break;

    case 'workflow':
      const workflowVersion = args[1];
      if (!workflowVersion) {
        console.error('❌ Please specify a version number');
        process.exit(1);
      }
      const isDraft = args[2] === '--draft';
      triggerWorkflow(workflowVersion, isDraft);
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