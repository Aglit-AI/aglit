#!/usr/bin/env node

/**
 * Local deployment script for desktop app
 * Builds installers locally and creates GitHub releases
 */

const { execSync } = require('child_process');
const fs = require('fs');
const path = require('path');

// Configuration
const RELEASE_REPO = 'Aglit-AI/desktop-app-release';
const PACKAGE_JSON_PATH = path.join(__dirname, '..', 'package.json');

function log(message) {
  console.log(`🚀 [Deploy] ${message}`);
}

// Load environment variables from .env.local
function loadEnvFile() {
  const envPath = path.join(__dirname, '..', '.env.local');
  if (fs.existsSync(envPath)) {
    const envContent = fs.readFileSync(envPath, 'utf8');
    envContent.split('\n').forEach(line => {
      const match = line.match(/^([^=:#]+)=(.*)$/);
      if (match) {
        const key = match[1].trim();
        const value = match[2].trim();
        process.env[key] = value;
      }
    });
    log('Loaded environment from .env.local');
  } else {
    log('No .env.local file found - code signing may be disabled');
  }
}

function error(message) {
  console.error(`❌ [Deploy] ${message}`);
}

function success(message) {
  console.log(`✅ [Deploy] ${message}`);
}

function run(command, options = {}) {
  log(`Running: ${command}`);
  try {
    const result = execSync(command, {
      stdio: options.silent ? 'pipe' : 'inherit',
      cwd: options.cwd || process.cwd(),
      encoding: 'utf8',
      env: options.env || process.env
    });
    return result;
  } catch (err) {
    error(`Command failed: ${command}`);
    error(err.message);
    process.exit(1);
  }
}

function getCurrentVersion() {
  const packageJson = JSON.parse(fs.readFileSync(PACKAGE_JSON_PATH, 'utf8'));
  return packageJson.version;
}

function bumpVersion(type = 'patch') {
  log(`Bumping ${type} version...`);

  const packageJson = JSON.parse(fs.readFileSync(PACKAGE_JSON_PATH, 'utf8'));
  const currentVersion = packageJson.version;

  // Parse current version
  const [major, minor, patch] = currentVersion.split('.').map(Number);

  let newVersion;
  switch (type) {
    case 'major':
      newVersion = `${major + 1}.0.0`;
      break;
    case 'minor':
      newVersion = `${major}.${minor + 1}.0`;
      break;
    case 'patch':
    default:
      newVersion = `${major}.${minor}.${patch + 1}`;
      break;
  }

  // Update package.json
  packageJson.version = newVersion;
  fs.writeFileSync(PACKAGE_JSON_PATH, JSON.stringify(packageJson, null, 2) + '\n');

  log(`Version bumped: ${currentVersion} → ${newVersion}`);
  return newVersion;
}

function buildApp() {
  log('Building application...');

  // Build desktop app
  run('npm run build');

  success('Application built successfully');
}

function packageInstallers({ includeMas = false, noSign = false } = {}) {
  log(`Packaging installers for ${includeMas ? 'Mac (DMG + MAS), Windows, Linux' : 'Mac, Windows, Linux'}${noSign ? ' (signing/notarization skipped)' : ''}...`);

  // Clean release directory
  const releaseDir = path.join(__dirname, '../../../release');
  if (fs.existsSync(releaseDir)) {
    run(`rm -rf ${releaseDir}`);
  }

  // Package for all platforms
  const targets = ['--mac', '--win', '--linux'];
  if (includeMas) {
    targets.push('--mac', 'mas');
  }

  const env = { ...process.env };
  if (noSign) {
    env.APPLE_SKIP_NOTARIZE = '1';
    env.SKIP_CODE_SIGNING = '1';
    env.CSC_FOR_PULL_REQUEST = 'true';
    env.CSC_IDENTITY_AUTO_DISCOVERY = 'false';
  }

  run(`npm run package -- ${targets.join(' ')}`, { env });

  success('Installers packaged successfully');

  // List created files
  if (fs.existsSync(releaseDir)) {
    const files = fs.readdirSync(releaseDir);
    log('Created installer files:');
    files.forEach(file => {
      console.log(`  📦 ${file}`);
    });
  }
}

function createGitHubRelease(version) {
  log('Creating GitHub release...');

  const tagName = `v${version}`;
  const releaseName = `Desktop App v${version}`;
  const releaseDir = path.join(__dirname, '../../../release');

  // Create release
  const releaseBody = `
## Desktop App Release ${version}

Automated release created from local deployment.

### Installation
- **macOS**: Download and install the .dmg file
- **Windows**: Download and run the .exe installer
- **Linux**: Download and run the .AppImage file

### Changes
- Version ${version} release
- Built from commit: $(git rev-parse --short HEAD)
- Build date: $(date -u +"%Y-%m-%d %H:%M:%S UTC")
  `.trim();

  // Create the release
  run(`gh release create ${tagName} --repo ${RELEASE_REPO} --title "${releaseName}" --notes "${releaseBody}" --draft`);

  // Upload installer files
  if (fs.existsSync(releaseDir)) {
    const files = fs.readdirSync(releaseDir);
    const installerFiles = files.filter(file =>
      file.endsWith('.dmg') ||
      file.endsWith('.exe') ||
      file.endsWith('.AppImage') ||
      file.endsWith('.yml') // Auto-updater files
    );

    for (const file of installerFiles) {
      const filePath = path.join(releaseDir, file);
      log(`Uploading ${file}...`);
      run(`gh release upload ${tagName} "${filePath}" --repo ${RELEASE_REPO}`);
    }
  }

  success(`GitHub release created: https://github.com/${RELEASE_REPO}/releases/tag/${tagName}`);
}

function commitAndPush(version) {
  log('Committing version bump...');

  // Commit the version bump
  run('git add package.json');
  run(`git commit -m "chore: bump version to ${version} [skip ci]"`);

  // Create and push tag
  run(`git tag v${version}`);
  run('git push origin master');
  run(`git push origin v${version}`);

  success('Version committed and pushed');
}

function showHelp() {
  console.log(`
🚀 Local Desktop App Deployment

Usage: npm run deploy:local [version-type] [options]

Version Types:
  patch (default) - Increment patch version (0.1.0 → 0.1.1)
  minor           - Increment minor version (0.1.0 → 0.2.0)
  major           - Increment major version (0.1.0 → 1.0.0)

Options:
  --dry-run, -n   - Show what would happen without making changes
  --mas           - Include Mac App Store (.pkg) build (requires MAS signing assets)
  --no-sign       - Skip codesign + notarization (fast local build)

Examples:
  npm run deploy:local                    # Patch version bump
  npm run deploy:local minor              # Minor version bump
  npm run deploy:local major              # Major version bump
  npm run deploy:local --dry-run          # Test without changes
  npm run deploy:local minor --dry-run    # Test minor bump
  npm run deploy:local -- --mas           # Include Mac App Store package

This command will:
1. Bump the version in package.json
2. Build the application
3. Package installers for Mac, Windows, and Linux (adds MAS pkg when --mas is used)
4. Create a GitHub release in Aglit-AI/desktop-app-release
5. Upload the installers as release assets
6. Commit and push the version bump

Requirements:
- GitHub CLI (gh) must be installed and authenticated
- Must be run from the desktop-app package directory
`);
}

function main() {
  const args = process.argv.slice(2);

  if (args.includes('--help') || args.includes('-h')) {
    showHelp();
    return;
  }

  const isDryRun = args.includes('--dry-run') || args.includes('-n');
  const includeMas = args.includes('--mas');
  const noSign = args.includes('--no-sign');

  if (noSign) {
    process.env.SKIP_CODE_SIGNING = '1';
  }

  loadEnvFile();
  const versionType = args.filter(arg => !arg.startsWith('--') && !arg.startsWith('-'))[0] || 'patch';

  // Validate version type
  if (!['patch', 'minor', 'major'].includes(versionType)) {
    error(`Invalid version type: ${versionType}`);
    error('Valid types: patch, minor, major');
    process.exit(1);
  }

  log('Starting local deployment...');
  log(`Version bump type: ${versionType}`);
  if (includeMas) {
    log('Including Mac App Store (mas) target');
  }
  if (noSign) {
    log('Skipping signing & notarization (--no-sign)');
  }
  if (isDryRun) {
    log('🧪 DRY RUN MODE - No files will be modified or pushed');
  }

  // Check if we're in the right directory
  if (!fs.existsSync(PACKAGE_JSON_PATH)) {
    error('Run this script from the desktop-app package directory');
    process.exit(1);
  }

  // Check if gh CLI is available
  try {
    run('gh --version', { silent: true });
  } catch (err) {
    error('GitHub CLI (gh) is required. Install it from: https://cli.github.com/');
    process.exit(1);
  }

  try {
    if (isDryRun) {
      // Dry run - just show what would happen
      const currentVersion = getCurrentVersion();
      const newVersion = bumpVersion(versionType);
      log(`Would bump version: ${currentVersion} → ${newVersion}`);
      log('Would build application');
      log(`Would package installers for Mac${includeMas ? ' (DMG + MAS)' : ''}, Windows, Linux${noSign ? ' (signing skipped)' : ''}`);
      log(`Would create GitHub release: v${newVersion}`);
      log('Would commit and push changes');

      // Revert version change
      const packageJson = JSON.parse(fs.readFileSync(PACKAGE_JSON_PATH, 'utf8'));
      packageJson.version = currentVersion;
      fs.writeFileSync(PACKAGE_JSON_PATH, JSON.stringify(packageJson, null, 2) + '\n');

      success('Dry run completed - no changes made');
      return;
    }

    // 1. Bump version
    const newVersion = bumpVersion(versionType);

    // 2. Build application
    buildApp();

    // 3. Package installers
    packageInstallers({ includeMas, noSign });

    // 4. Create GitHub release
    createGitHubRelease(newVersion);

    // 5. Commit and push
    commitAndPush(newVersion);

    success(`Deployment complete! Version ${newVersion} released.`);
    success(`View release: https://github.com/${RELEASE_REPO}/releases`);

  } catch (err) {
    error(`Deployment failed: ${err.message}`);
    process.exit(1);
  }
}

if (require.main === module) {
  main();
}

module.exports = { main, bumpVersion, buildApp, packageInstallers, createGitHubRelease };
