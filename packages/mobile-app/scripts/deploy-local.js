#!/usr/bin/env node

/**
 * Local deployment script for mobile app
 * Builds and submits iOS and Android apps using EAS
 */

const { execSync } = require('child_process');
const fs = require('fs');
const path = require('path');

// Configuration
const PACKAGE_JSON_PATH = path.join(__dirname, '..', 'package.json');
const APP_JSON_PATH = path.join(__dirname, '..', 'app.json');

function log(message) {
  console.log(`📱 [Mobile Deploy] ${message}`);
}

function error(message) {
  console.error(`❌ [Mobile Deploy] ${message}`);
}

function success(message) {
  console.log(`✅ [Mobile Deploy] ${message}`);
}

function run(command, options = {}) {
  log(`Running: ${command}`);
  try {
    const result = execSync(command, {
      stdio: options.silent ? 'pipe' : 'inherit',
      cwd: options.cwd || process.cwd(),
      encoding: 'utf8',
      env: { ...process.env, ...options.env }
    });
    return result;
  } catch (err) {
    error(`Command failed: ${command}`);
    error(err.message);
    process.exit(1);
  }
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
    log('No .env.local file found - using environment variables');
  }
}

function getCurrentVersion() {
  const packageJson = JSON.parse(fs.readFileSync(PACKAGE_JSON_PATH, 'utf8'));
  return packageJson.version;
}

function bumpVersion(type = 'patch') {
  log(`Bumping ${type} version...`);

  const packageJson = JSON.parse(fs.readFileSync(PACKAGE_JSON_PATH, 'utf8'));
  const appJson = JSON.parse(fs.readFileSync(APP_JSON_PATH, 'utf8'));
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

  // Update app.json
  appJson.expo.version = newVersion;
  fs.writeFileSync(APP_JSON_PATH, JSON.stringify(appJson, null, 2) + '\n');

  log(`Version bumped: ${currentVersion} → ${newVersion}`);
  return newVersion;
}

function buildIOS() {
  log('Building iOS app with EAS...');
  run('npx eas-cli build --platform ios --profile production --non-interactive');
  success('iOS build submitted to EAS');
}

function buildAndroid() {
  log('Building Android app with EAS...');
  run('npx eas-cli build --platform android --profile production --non-interactive');
  success('Android build submitted to EAS');
}

function submitIOS() {
  log('Submitting iOS app to App Store...');

  if (!process.env.ASC_APP_ID) {
    error('ASC_APP_ID not set in .env.local - skipping iOS submission');
    error('Create your app in App Store Connect first, then add ASC_APP_ID to .env.local');
    return;
  }

  run('npx eas-cli submit --platform ios --latest --profile production');
  success('iOS app submitted to App Store Connect');
}

function submitAndroid() {
  log('Submitting Android app to Google Play...');

  if (!process.env.GOOGLE_PLAY_SERVICE_ACCOUNT_KEY_PATH) {
    error('GOOGLE_PLAY_SERVICE_ACCOUNT_KEY_PATH not set - skipping Android submission');
    error('Set up Google Play service account and add the key path to .env.local');
    return;
  }

  const keyPath = path.join(__dirname, '..', process.env.GOOGLE_PLAY_SERVICE_ACCOUNT_KEY_PATH);
  if (!fs.existsSync(keyPath)) {
    error(`Google Play service account key not found at: ${keyPath}`);
    return;
  }

  run('npx eas-cli submit --platform android --latest --profile production');
  success('Android app submitted to Google Play Console');
}

function commitAndPush(version) {
  log('Committing version bump...');

  const packageDir = path.join(__dirname, '..');

  // Commit the version bump
  run(`git add package.json app.json`, { cwd: packageDir });
  run(`git commit -m "chore(mobile): bump version to ${version} [skip ci]"`, { cwd: packageDir });

  // Create and push tag
  run(`git tag mobile-v${version}`, { cwd: packageDir });
  run('git push origin master', { cwd: packageDir });
  run(`git push origin mobile-v${version}`, { cwd: packageDir });

  success('Version committed and pushed');
}

function showHelp() {
  console.log(`
📱 Local Mobile App Deployment

Usage: npm run deploy:local [version-type] [options]

Version Types:
  patch (default) - Increment patch version (0.1.0 → 0.1.1)
  minor           - Increment minor version (0.1.0 → 0.2.0)
  major           - Increment major version (0.1.0 → 1.0.0)

Options:
  --dry-run, -n      - Show what would happen without making changes
  --ios-only         - Build and submit only iOS
  --android-only     - Build and submit only Android
  --build-only       - Build without submitting to stores
  --submit-only      - Submit latest builds without building

Examples:
  npm run deploy:local                      # Build and submit both platforms
  npm run deploy:local minor                # Minor version bump, both platforms
  npm run deploy:local --ios-only           # iOS only
  npm run deploy:local --android-only       # Android only
  npm run deploy:local --build-only         # Build without store submission
  npm run deploy:local --submit-only        # Submit latest builds
  npm run deploy:local --dry-run            # Test without changes

This command will:
1. Bump the version in package.json and app.json
2. Build iOS and Android apps with EAS
3. Submit builds to App Store Connect and Google Play Console
4. Commit and push the version bump

Requirements:
- EAS CLI installed (npx eas-cli)
- Expo account configured (npx eas login)
- .env.local with credentials (see .env.local.example)
- Apps created in App Store Connect and Google Play Console
`);
}

function main() {
  const args = process.argv.slice(2);

  if (args.includes('--help') || args.includes('-h')) {
    showHelp();
    return;
  }

  const isDryRun = args.includes('--dry-run') || args.includes('-n');
  const iosOnly = args.includes('--ios-only');
  const androidOnly = args.includes('--android-only');
  const buildOnly = args.includes('--build-only');
  const submitOnly = args.includes('--submit-only');
  const versionType = args.filter(arg => !arg.startsWith('--') && !arg.startsWith('-'))[0] || 'patch';

  // Validate version type
  if (!['patch', 'minor', 'major'].includes(versionType)) {
    error(`Invalid version type: ${versionType}`);
    error('Valid types: patch, minor, major');
    process.exit(1);
  }

  log('Starting mobile app deployment...');
  log(`Version bump type: ${versionType}`);
  if (isDryRun) {
    log('🧪 DRY RUN MODE - No files will be modified or pushed');
  }
  if (iosOnly) log('📱 iOS only mode');
  if (androidOnly) log('🤖 Android only mode');
  if (buildOnly) log('🔨 Build only - skipping store submission');
  if (submitOnly) log('📤 Submit only - skipping build');

  // Check if we're in the right directory
  if (!fs.existsSync(PACKAGE_JSON_PATH)) {
    error('Run this script from the mobile-app package directory');
    process.exit(1);
  }

  // Load environment variables
  loadEnvFile();

  // Check if EAS CLI is available
  try {
    run('npx eas-cli --version', { silent: true });
  } catch (err) {
    error('EAS CLI is required. It will be installed via npx on first run.');
  }

  try {
    if (isDryRun) {
      // Dry run - just show what would happen
      const currentVersion = getCurrentVersion();
      const newVersion = bumpVersion(versionType);
      log(`Would bump version: ${currentVersion} → ${newVersion}`);

      if (!submitOnly) {
        if (!androidOnly) log('Would build iOS app');
        if (!iosOnly) log('Would build Android app');
      }

      if (!buildOnly) {
        if (!androidOnly) log('Would submit iOS to App Store');
        if (!iosOnly) log('Would submit Android to Google Play');
      }

      log('Would commit and push changes');

      // Revert version change
      const packageJson = JSON.parse(fs.readFileSync(PACKAGE_JSON_PATH, 'utf8'));
      const appJson = JSON.parse(fs.readFileSync(APP_JSON_PATH, 'utf8'));
      packageJson.version = currentVersion;
      appJson.expo.version = currentVersion;
      fs.writeFileSync(PACKAGE_JSON_PATH, JSON.stringify(packageJson, null, 2) + '\n');
      fs.writeFileSync(APP_JSON_PATH, JSON.stringify(appJson, null, 2) + '\n');

      success('Dry run completed - no changes made');
      return;
    }

    // 1. Bump version (unless submit-only)
    let newVersion = getCurrentVersion();
    if (!submitOnly) {
      newVersion = bumpVersion(versionType);
    }

    // 2. Build apps (unless submit-only)
    if (!submitOnly) {
      if (!androidOnly) {
        buildIOS();
      }
      if (!iosOnly) {
        buildAndroid();
      }
    }

    // 3. Submit to stores (unless build-only)
    if (!buildOnly) {
      log('Waiting a moment for builds to be processed...');
      run('sleep 30'); // Give EAS a moment to process

      if (!androidOnly) {
        submitIOS();
      }
      if (!iosOnly) {
        submitAndroid();
      }
    }

    // 4. Commit and push (unless submit-only)
    if (!submitOnly) {
      commitAndPush(newVersion);
    }

    success(`Mobile deployment complete! Version ${newVersion}`);
    success('Check build status: npx eas-cli build:list');

  } catch (err) {
    error(`Deployment failed: ${err.message}`);
    process.exit(1);
  }
}

if (require.main === module) {
  main();
}

module.exports = { main, bumpVersion, buildIOS, buildAndroid, submitIOS, submitAndroid };
