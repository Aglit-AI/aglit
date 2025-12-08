#!/usr/bin/env node

/**
 * iOS deployment script
 * Builds and submits iOS app using Xcode
 */

const { execSync } = require('child_process');
const fs = require('fs');
const path = require('path');

// Load environment variables from env files
function loadEnvFile(envPath) {
  if (fs.existsSync(envPath)) {
    const envContent = fs.readFileSync(envPath, 'utf8');
    envContent.split('\n').forEach(line => {
      const match = line.match(/^([^=:#]+)=(.*)$/);
      if (match) {
        const key = match[1].trim();
        const value = match[2].trim();
        if (!process.env[key]) {
          process.env[key] = value;
        }
      }
    });
  }
}

// Load env from root .env.development
loadEnvFile(path.join(__dirname, '..', '..', '..', '.env.development'));

// Configuration
const PACKAGE_JSON_PATH = path.join(__dirname, '..', 'package.json');
const APP_JSON_PATH = path.join(__dirname, '..', 'app.json');
const IOS_PROJECT_PATH = path.join(__dirname, '..', 'ios');
const INFO_PLIST_PATH = path.join(__dirname, '..', 'ios', 'AglitAI', 'Info.plist');
const PBXPROJ_PATH = path.join(__dirname, '..', 'ios', 'AglitAI.xcodeproj', 'project.pbxproj');
const WORKSPACE = 'AglitAI.xcworkspace';
const SCHEME = 'AglitAI';

function log(message) {
  console.log(`📱 [iOS Deploy] ${message}`);
}

function error(message) {
  console.error(`❌ [iOS Deploy] ${message}`);
}

function success(message) {
  console.log(`✅ [iOS Deploy] ${message}`);
}

function run(command, options = {}) {
  if (!options.silent) {
    // Sanitize password from logs
    const sanitizedCommand = options.sanitize
      ? command.replace(/--password\s+"[^"]+"/g, '--password "***"')
      : command;
    log(`Running: ${sanitizedCommand}`);
  }
  try {
    const result = execSync(command, {
      stdio: options.silent ? 'pipe' : 'inherit',
      cwd: options.cwd || process.cwd(),
      encoding: 'utf8',
      env: { ...process.env, ...options.env },
    });
    return result;
  } catch (err) {
    if (!options.allowFail) {
      // Sanitize password from error logs too
      const sanitizedCommand = options.sanitize
        ? command.replace(/--password\s+"[^"]+"/g, '--password "***"')
        : command;
      error(`Command failed: ${sanitizedCommand}`);
      error(err.message);
      process.exit(1);
    }
    return null;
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

function getCurrentBuildNumber() {
  const infoPlist = fs.readFileSync(INFO_PLIST_PATH, 'utf8');
  const match = infoPlist.match(/<key>CFBundleVersion<\/key>\s*<string>(\d+)<\/string>/);
  if (!match) {
    error('Could not find CFBundleVersion in Info.plist');
    process.exit(1);
  }
  return parseInt(match[1], 10);
}

function incrementBuildNumber() {
  const currentBuild = getCurrentBuildNumber();
  const newBuild = currentBuild + 1;

  log(`Incrementing build number: ${currentBuild} → ${newBuild}`);

  // Update Info.plist
  let infoPlist = fs.readFileSync(INFO_PLIST_PATH, 'utf8');
  infoPlist = infoPlist.replace(
    /(<key>CFBundleVersion<\/key>\s*<string>)\d+(<\/string>)/,
    `$1${newBuild}$2`
  );
  fs.writeFileSync(INFO_PLIST_PATH, infoPlist);

  success(`Build number incremented to ${newBuild}`);
  return newBuild;
}

function updateXcodeMarketingVersion(version) {
  log(`Updating MARKETING_VERSION in Xcode project to ${version}...`);

  let pbxproj = fs.readFileSync(PBXPROJ_PATH, 'utf8');

  // Replace all MARKETING_VERSION occurrences (Debug and Release configs)
  const updatedPbxproj = pbxproj.replace(
    /MARKETING_VERSION = [^;]+;/g,
    `MARKETING_VERSION = ${version};`
  );

  if (pbxproj === updatedPbxproj) {
    error('Could not find MARKETING_VERSION in project.pbxproj');
    process.exit(1);
  }

  fs.writeFileSync(PBXPROJ_PATH, updatedPbxproj);
  success(`MARKETING_VERSION updated to ${version}`);

  // Also update CFBundleShortVersionString in Info.plist
  log(`Updating CFBundleShortVersionString in Info.plist to ${version}...`);
  let infoPlist = fs.readFileSync(INFO_PLIST_PATH, 'utf8');
  const updatedInfoPlist = infoPlist.replace(
    /(<key>CFBundleShortVersionString<\/key>\s*<string>)[^<]+(<\/string>)/,
    `$1${version}$2`
  );

  if (infoPlist === updatedInfoPlist) {
    error('Could not find CFBundleShortVersionString in Info.plist');
    process.exit(1);
  }

  fs.writeFileSync(INFO_PLIST_PATH, updatedInfoPlist);
  success(`CFBundleShortVersionString updated to ${version}`);
}

function cleanBuild() {
  log('Cleaning previous builds...');
  run(`xcodebuild clean -workspace ${WORKSPACE} -scheme ${SCHEME}`, {
    cwd: IOS_PROJECT_PATH,
  });
}

function buildArchive(exportPath) {
  log('Building iOS archive...');
  log('This may take several minutes...');

  const archivePath = path.join(exportPath, `${SCHEME}.xcarchive`);

  // Sign during archive to ensure entitlements (including Sign In with Apple) are properly embedded
  // The -allowProvisioningUpdates flag lets Xcode manage provisioning automatically
  run(
    `xcodebuild archive \
      -workspace ${WORKSPACE} \
      -scheme ${SCHEME} \
      -configuration Release \
      -archivePath "${archivePath}" \
      -destination "generic/platform=iOS" \
      -allowProvisioningUpdates`,
    { cwd: IOS_PROJECT_PATH }
  );

  success('Archive created successfully');
  return archivePath;
}

function exportArchive(archivePath, exportPath) {
  log('Exporting IPA for App Store...');

  // Create export options plist for App Store distribution
  const exportOptionsPlist = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
    <key>method</key>
    <string>app-store</string>
    <key>teamID</key>
    <string>8DVJD3J343</string>
    <key>signingStyle</key>
    <string>automatic</string>
    <key>uploadSymbols</key>
    <true/>
    <key>uploadBitcode</key>
    <false/>
    <key>manageAppVersionAndBuildNumber</key>
    <false/>
</dict>
</plist>`;

  const exportOptionsPlistPath = path.join(exportPath, 'ExportOptions.plist');
  fs.writeFileSync(exportOptionsPlistPath, exportOptionsPlist);

  run(
    `xcodebuild -exportArchive \
      -archivePath "${archivePath}" \
      -exportPath "${exportPath}" \
      -exportOptionsPlist "${exportOptionsPlistPath}" \
      -allowProvisioningUpdates`,
    { cwd: IOS_PROJECT_PATH }
  );

  const ipaPath = path.join(exportPath, `${SCHEME}.ipa`);
  success(`IPA exported: ${ipaPath}`);
  return ipaPath;
}

function uploadToAppStore(ipaPath) {
  log('Uploading to App Store Connect...');

  // Check for required credentials
  if (!process.env.APPLE_ID || !process.env.APPLE_APP_SPECIFIC_PASSWORD) {
    error('Missing Apple credentials in environment:');
    error('Required: APPLE_ID and APPLE_APP_SPECIFIC_PASSWORD');
    error('Add these to root .env.development or export them before running');
    process.exit(1);
  }

  const appleId = process.env.APPLE_ID;
  const appPassword = process.env.APPLE_APP_SPECIFIC_PASSWORD;

  // Use xcrun altool (Xcode command line tool) to upload
  run(
    `xcrun altool --upload-app \
      --type ios \
      --file "${ipaPath}" \
      --username "${appleId}" \
      --password "${appPassword}"`,
    { cwd: IOS_PROJECT_PATH, sanitize: true }
  );

  success('Upload complete! Build will appear in App Store Connect shortly.');
  success('Go to https://appstoreconnect.apple.com to submit for review.');
}

function commitAndTag(version, build) {
  log('Committing version bump...');

  const packageDir = path.join(__dirname, '..');

  // Commit the version bump and build number
  run(`git add package.json app.json ios/AglitAI/Info.plist ios/AglitAI.xcodeproj/project.pbxproj`, { cwd: packageDir });
  run(`git commit -m "chore(mobile): bump iOS version to ${version} build ${build} [skip ci]"`, {
    cwd: packageDir,
  });

  // Create and push tag
  run(`git tag mobile-ios-v${version}`, { cwd: packageDir });
  run('git push origin master', { cwd: packageDir });
  run(`git push origin mobile-ios-v${version}`, { cwd: packageDir });

  success('Version committed and pushed');
}

function showHelp() {
  console.log(`
📱 iOS Deployment

Usage: pnpm run deploy:ios [version-type] [options]

Version Types:
  patch (default) - Increment patch version (0.1.0 → 0.1.1)
  minor           - Increment minor version (0.1.0 → 0.2.0)
  major           - Increment major version (0.1.0 → 1.0.0)

Options:
  --dry-run, -n      - Show what would happen without making changes
  --build-only       - Build without uploading to App Store
  --upload-only      - Upload latest build without building

Examples:
  pnpm run deploy:ios                 # Build and upload to App Store
  pnpm run deploy:ios minor           # Minor version bump
  pnpm run deploy:ios -- --build-only # Build IPA without uploading
  pnpm run deploy:ios -- --dry-run    # Test without changes

This command will:
1. Bump the version in package.json and app.json
2. Increment the build number in Info.plist
3. Clean and build iOS archive with Xcode
4. Export IPA for App Store distribution
5. Upload to App Store Connect (unless --build-only)
6. Commit and push the version bump

Requirements:
- Xcode installed (with command line tools)
- Apple Developer account (Team ID: 8DVJD3J343)
- Environment variables:
  * APPLE_ID - Your Apple ID email
  * APPLE_APP_SPECIFIC_PASSWORD - App-specific password from appleid.apple.com
- Valid signing certificates in Keychain
- Provisioning profiles configured in Xcode
`);
}

function main() {
  const args = process.argv.slice(2);

  if (args.includes('--help') || args.includes('-h')) {
    showHelp();
    return;
  }

  const isDryRun = args.includes('--dry-run') || args.includes('-n');
  const buildOnly = args.includes('--build-only');
  const uploadOnly = args.includes('--upload-only');
  const versionType =
    args.filter(arg => !arg.startsWith('--') && !arg.startsWith('-'))[0] || 'patch';

  // Validate version type
  if (!['patch', 'minor', 'major'].includes(versionType)) {
    error(`Invalid version type: ${versionType}`);
    error('Valid types: patch, minor, major');
    process.exit(1);
  }

  log('Starting iOS deployment...');
  log(`Version bump type: ${versionType}`);
  if (isDryRun) {
    log('🧪 DRY RUN MODE - No files will be modified');
  }
  if (buildOnly) {
    log('🔨 Build only - skipping App Store upload');
  }
  if (uploadOnly) {
    log('📤 Upload only - using latest build');
  }

  // Check if we're in the right directory
  if (!fs.existsSync(PACKAGE_JSON_PATH)) {
    error('Run this script from the mobile-app package directory');
    process.exit(1);
  }

  // Check if iOS project exists
  if (!fs.existsSync(path.join(IOS_PROJECT_PATH, WORKSPACE))) {
    error(`iOS workspace not found: ${WORKSPACE}`);
    error('Run "npx expo prebuild" to generate iOS project');
    process.exit(1);
  }

  // Check if Xcode is installed
  const xcodeCheck = run('xcodebuild -version', { silent: true, allowFail: true });
  if (!xcodeCheck) {
    error('Xcode command line tools not found');
    error('Install Xcode from the App Store and run: xcode-select --install');
    process.exit(1);
  }

  try {
    if (isDryRun) {
      // Dry run - just show what would happen
      const currentVersion = getCurrentVersion();
      const currentBuild = getCurrentBuildNumber();
      log(`Current version: ${currentVersion} (build ${currentBuild})`);
      log(
        `Would bump to: ${versionType === 'major' ? '1.0.0' : versionType === 'minor' ? '0.2.0' : '0.1.7'} (build ${currentBuild + 1})`
      );

      if (!uploadOnly) {
        log('Would clean previous builds');
        log('Would create iOS archive');
        log('Would export IPA for App Store');
      }

      if (!buildOnly) {
        log('Would upload to App Store Connect');
      }

      log('Would commit and push changes');

      success('Dry run completed - no changes made');
      return;
    }

    // 1. Bump version and build number (unless upload-only)
    let newVersion = getCurrentVersion();
    let newBuild;
    if (!uploadOnly) {
      newVersion = bumpVersion(versionType);
      updateXcodeMarketingVersion(newVersion);
      newBuild = incrementBuildNumber();
    }

    // 2. Build (unless upload-only)
    let ipaPath;
    if (!uploadOnly) {
      const exportPath = path.join(IOS_PROJECT_PATH, 'build', 'export');

      // Create export directory
      if (!fs.existsSync(exportPath)) {
        fs.mkdirSync(exportPath, { recursive: true });
      }

      cleanBuild();
      const archivePath = buildArchive(exportPath);
      ipaPath = exportArchive(archivePath, exportPath);
    } else {
      // Find latest IPA
      const exportPath = path.join(IOS_PROJECT_PATH, 'build', 'export');
      ipaPath = path.join(exportPath, `${SCHEME}.ipa`);

      if (!fs.existsSync(ipaPath)) {
        error('No IPA found to upload. Run without --upload-only to build first.');
        process.exit(1);
      }

      log(`Using existing IPA: ${ipaPath}`);
    }

    // 3. Upload to App Store (unless build-only)
    if (!buildOnly) {
      uploadToAppStore(ipaPath);
    } else {
      success(`Build complete! IPA location: ${ipaPath}`);
      log('To upload later, run with --upload-only');
    }

    // 4. Commit and push (unless upload-only)
    if (!uploadOnly) {
      commitAndTag(newVersion, newBuild);
    }

    success(
      `iOS deployment complete! Version ${newVersion}${newBuild ? ` (build ${newBuild})` : ''}`
    );
    if (!buildOnly) {
      success('Check status: https://appstoreconnect.apple.com');
    }
  } catch (err) {
    error(`Deployment failed: ${err.message}`);
    process.exit(1);
  }
}

if (require.main === module) {
  main();
}

module.exports = { main, bumpVersion, buildArchive, exportArchive, uploadToAppStore };
