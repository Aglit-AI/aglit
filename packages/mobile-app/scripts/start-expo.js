#!/usr/bin/env node
/**
 * Starts Expo with a clean slate so we avoid stale simulator/device metadata.
 * - Deletes the Expo devices cache so simctl UDIDs from previous runs do not stick around.
 * - Defaults to Expo Go (no dev client) unless --dev-client is passed.
 * - Unsets EXPO_IOS_DEVICE unless explicitly provided so Xcode chooses the active booted sim.
 * - Loads environment from .env.development (default) or .env.production (with --prod flag)
 * - Automatically builds iOS dev client if not installed on simulator
 */

const { spawn, execSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const crypto = require('node:crypto');

const projectRoot = path.resolve(__dirname, '..');
const expoDir = path.join(projectRoot, '.expo');
const devicesJson = path.join(expoDir, 'devices.json');
const virtualEntry = path.join(expoDir, '.virtual-metro-entry');
const virtualEntryJs = `${virtualEntry}.js`;
const nativeDepsHashFile = path.join(expoDir, '.native-deps-hash');

// Read bundle ID from app.json
const appJsonPath = path.join(projectRoot, 'app.json');
let bundleId = 'ai.aglit.mobile'; // default
try {
  const appJson = JSON.parse(fs.readFileSync(appJsonPath, 'utf8'));
  bundleId = appJson.expo?.ios?.bundleIdentifier || bundleId;
} catch {
  // Use default
}

/**
 * Compute a hash of files that affect native builds.
 * Changes to these files require a native rebuild.
 */
function computeNativeDepsHash() {
  const filesToHash = [
    path.join(projectRoot, 'package.json'),
    path.join(projectRoot, 'app.json'),
    path.join(projectRoot, 'pnpm-lock.yaml'),
    path.join(projectRoot, '../../pnpm-lock.yaml'), // monorepo lockfile
    // iOS-specific files that affect native builds
    path.join(projectRoot, 'ios/AglitAI/AglitAI.entitlements'),
    path.join(projectRoot, 'ios/AglitAI/Info.plist'),
  ];

  const hash = crypto.createHash('sha256');

  for (const file of filesToHash) {
    try {
      if (fs.existsSync(file)) {
        const content = fs.readFileSync(file, 'utf8');
        hash.update(content);
      }
    } catch {
      // Skip files that can't be read
    }
  }

  // Also hash the list of native dependencies from package.json
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(projectRoot, 'package.json'), 'utf8'));
    const nativeDeps = [
      'react-native',
      'react-native-svg',
      'react-native-webview',
      'expo',
      'expo-notifications',
      'expo-secure-store',
      'expo-linear-gradient',
      '@react-native-google-signin/google-signin',
      'expo-apple-authentication',
    ];
    for (const dep of nativeDeps) {
      const version = pkg.dependencies?.[dep] || pkg.devDependencies?.[dep];
      if (version) {
        hash.update(`${dep}@${version}`);
      }
    }
  } catch {
    // Skip if package.json can't be parsed
  }

  return hash.digest('hex').slice(0, 16);
}

/**
 * Check if native dependencies have changed since last build
 */
function hasNativeDepsChanged() {
  const currentHash = computeNativeDepsHash();

  try {
    if (fs.existsSync(nativeDepsHashFile)) {
      const savedHash = fs.readFileSync(nativeDepsHashFile, 'utf8').trim();
      return currentHash !== savedHash;
    }
  } catch {
    // If we can't read the hash file, assume deps changed
  }

  return true; // No saved hash means first run or hash was cleared
}

/**
 * Save the current native deps hash after a successful build
 */
function saveNativeDepsHash() {
  try {
    fs.mkdirSync(expoDir, { recursive: true });
    fs.writeFileSync(nativeDepsHashFile, computeNativeDepsHash(), 'utf8');
  } catch (err) {
    console.warn('[mobile-app] Failed to save native deps hash:', err.message);
  }
}

/**
 * Get the booted iOS simulator UDID
 */
function getBootedSimulatorUdid() {
  try {
    const output = execSync('xcrun simctl list devices booted -j', { encoding: 'utf8' });
    const data = JSON.parse(output);
    for (const runtime of Object.values(data.devices)) {
      for (const device of runtime) {
        if (device.state === 'Booted') {
          return { udid: device.udid, name: device.name };
        }
      }
    }
  } catch {
    // No booted simulator
  }
  return null;
}

/**
 * Boot the first available iOS simulator if none is booted
 */
function bootSimulatorIfNeeded() {
  const booted = getBootedSimulatorUdid();
  if (booted) {
    return booted;
  }

  console.log('[mobile-app] No iOS simulator booted, starting one...');
  try {
    // Get available simulators
    const output = execSync('xcrun simctl list devices available -j', { encoding: 'utf8' });
    const data = JSON.parse(output);

    // Find an iPhone simulator (prefer "Expo Dev" if it exists, otherwise latest iPhone)
    let targetDevice = null;
    for (const [runtime, devices] of Object.entries(data.devices)) {
      if (!runtime.includes('iOS')) continue;
      for (const device of devices) {
        if (device.name === 'Expo Dev') {
          targetDevice = device;
          break;
        }
        if (device.name.includes('iPhone') && !targetDevice) {
          targetDevice = device;
        }
      }
      if (targetDevice?.name === 'Expo Dev') break;
    }

    if (targetDevice) {
      console.log(`[mobile-app] Booting simulator: ${targetDevice.name}`);
      execSync(`xcrun simctl boot "${targetDevice.udid}"`, { stdio: 'inherit' });
      // Open Simulator app
      execSync('open -a Simulator', { stdio: 'inherit' });
      return { udid: targetDevice.udid, name: targetDevice.name };
    }
  } catch (err) {
    console.warn('[mobile-app] Failed to boot simulator:', err.message);
  }
  return null;
}

/**
 * Check if the development build is installed on the given simulator
 */
function isDevBuildInstalled(simulatorUdid) {
  try {
    const output = execSync(
      `xcrun simctl listapps "${simulatorUdid}" 2>/dev/null | grep -c "${bundleId}"`,
      { encoding: 'utf8' }
    );
    return parseInt(output.trim(), 10) > 0;
  } catch {
    return false;
  }
}

/**
 * Build and install the iOS development build
 */
function buildIosDev(simulatorName, reason = 'not found') {
  console.log(`[mobile-app] Development build ${reason}, building iOS app...`);
  console.log('[mobile-app] This may take a few minutes for the first build.\n');

  try {
    const deviceArg = simulatorName ? `--device "${simulatorName}"` : '';
    execSync(`npx expo run:ios ${deviceArg}`, {
      cwd: projectRoot,
      stdio: 'inherit',
      env: process.env,
    });
    // Save the hash after successful build
    saveNativeDepsHash();
    return true;
  } catch (err) {
    // expo run:ios can fail during launch even if build succeeded
    // Check if the app is actually installed on the simulator
    const simulator = getBootedSimulatorUdid();
    if (simulator && isDevBuildInstalled(simulator.udid)) {
      console.warn(
        '[mobile-app] ⚠️  Build succeeded but app launch timed out (Expo CLI limitation)'
      );
      console.log('[mobile-app] ✅ App is installed and will connect to Metro when launched');

      // Try to manually launch the app
      try {
        console.log(`[mobile-app] 🚀 Manually launching ${bundleId}...`);
        execSync(`xcrun simctl launch "${simulator.udid}" "${bundleId}"`, { stdio: 'inherit' });
        console.log('[mobile-app] ✅ App launched successfully');
      } catch (launchErr) {
        console.warn('[mobile-app] ⚠️  Manual launch failed, but app is installed');
        console.log('[mobile-app] 💡 You can open the app manually from the simulator');
      }

      // Save the hash since build succeeded
      saveNativeDepsHash();
      return true;
    }

    console.error('[mobile-app] Failed to build iOS app:', err.message);
    return false;
  }
}

/**
 * Map short env var names to EXPO_PUBLIC_ prefixed versions
 * Expo requires the EXPO_PUBLIC_ prefix to expose vars to the app
 */
const ENV_VAR_MAPPINGS = {
  API_BASE_URL: 'EXPO_PUBLIC_API_BASE_URL',
  CHAT_HOST_URL: 'EXPO_PUBLIC_CHAT_HOST_URL',
  DESKTOP_API_URL: 'EXPO_PUBLIC_DESKTOP_API_URL', // Direct desktop API for push notifications
  DOMAIN: 'EXPO_PUBLIC_DOMAIN',
  LOGO_URI: 'EXPO_PUBLIC_LOGO_URI',
  GOOGLE_OAUTH_REDIRECT_URI: 'EXPO_PUBLIC_GOOGLE_OAUTH_REDIRECT_URI',
  GOOGLE_WEB_CLIENT_ID: 'EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID',
  GOOGLE_IOS_CLIENT_ID: 'EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID',
  GOOGLE_ANDROID_CLIENT_ID: 'EXPO_PUBLIC_GOOGLE_ANDROID_CLIENT_ID',
  ENVIRONMENT: 'EXPO_PUBLIC_ENVIRONMENT',
};

/**
 * Load environment variables from a .env file
 * Maps short names to EXPO_PUBLIC_ prefixed versions
 */
function loadEnvFile(envFileName) {
  const envPath = path.join(projectRoot, envFileName);
  if (!fs.existsSync(envPath)) {
    return false;
  }

  const contents = fs.readFileSync(envPath, 'utf8');
  contents.split(/\r?\n/).forEach(line => {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) {
      return;
    }
    const equalsIndex = trimmed.indexOf('=');
    if (equalsIndex === -1) {
      return;
    }
    const key = trimmed.slice(0, equalsIndex).trim();
    if (!key) {
      return;
    }
    const rawValue = trimmed.slice(equalsIndex + 1).trim();
    const unquoted = rawValue.replace(/^['"]|['"]$/g, '');

    // Map to EXPO_PUBLIC_ prefixed version if mapping exists
    const expoKey = ENV_VAR_MAPPINGS[key] || key;

    // Don't override existing env vars
    if (!process.env[expoKey]) {
      process.env[expoKey] = unquoted;
    }
  });
  return true;
}

try {
  fs.rmSync(devicesJson, { force: true });
} catch (error) {
  console.warn('[mobile-app] Failed to clear .expo/devices.json', error);
}

try {
  fs.mkdirSync(expoDir, { recursive: true });
  const entrySource = `import '../index.js';\n`;
  fs.writeFileSync(virtualEntry, entrySource, 'utf8');
  fs.writeFileSync(virtualEntryJs, entrySource, 'utf8');
} catch (error) {
  console.warn('[mobile-app] Failed to write .expo/.virtual-metro-entry.js', error);
}

const rawArgs = process.argv.slice(2);

const filteredArgs = [];
let useDevClient = true;
let useProdEnv = false;

for (const arg of rawArgs) {
  if (arg === '--expo-go' || arg === '--use-expo-go') {
    useDevClient = false;
    continue;
  }
  if (arg === '--dev-client') {
    useDevClient = true;
    continue;
  }
  if (arg === '--prod' || arg === '--production') {
    useProdEnv = true;
    continue;
  }
  filteredArgs.push(arg);
}

// Load environment file based on mode
if (useProdEnv) {
  if (loadEnvFile('.env.production')) {
    console.log('[mobile-app] Loaded environment from .env.production');
  } else {
    console.log('[mobile-app] Warning: .env.production not found, using defaults');
  }
} else {
  if (loadEnvFile('.env.development')) {
    console.log('[mobile-app] Loaded environment from .env.development');
  } else {
    console.log('[mobile-app] Warning: .env.development not found, using defaults');
  }
}

if (useDevClient) {
  filteredArgs.push('--dev-client');
}

// Check if iOS dev build is installed (only for dev-client mode on macOS)
if (useDevClient && process.platform === 'darwin') {
  // Boot simulator if needed
  const simulator = bootSimulatorIfNeeded();

  if (simulator) {
    console.log(`[mobile-app] Using simulator: ${simulator.name} (${simulator.udid})`);

    // Check if dev build is installed
    const isInstalled = isDevBuildInstalled(simulator.udid);
    const nativeDepsChanged = hasNativeDepsChanged();

    if (!isInstalled) {
      console.log(`[mobile-app] App "${bundleId}" not found on simulator.`);
      const built = buildIosDev(simulator.name, 'not found');
      if (!built) {
        console.error('[mobile-app] Failed to build iOS app. Exiting.');
        process.exit(1);
      }
      console.log('\n[mobile-app] Build complete! Starting Metro bundler...\n');
    } else if (nativeDepsChanged) {
      console.log(`[mobile-app] Native dependencies changed since last build.`);
      console.log(`[mobile-app] Detected changes in package.json, app.json, or lockfile.`);
      const built = buildIosDev(simulator.name, 'outdated (native deps changed)');
      if (!built) {
        console.error('[mobile-app] Failed to rebuild iOS app. Exiting.');
        process.exit(1);
      }
      console.log('\n[mobile-app] Rebuild complete! Starting Metro bundler...\n');
    } else {
      console.log(`[mobile-app] Dev build found on simulator (native deps unchanged).`);
    }
  }
}

const expoArgs = ['expo', 'start', ...filteredArgs];

const env = { ...process.env };
env.EXPO_USE_DEV_CLIENT = useDevClient ? '1' : '0';

if (useDevClient) {
  // Let Expo pick the currently booted simulator automatically.
  delete env.EXPO_IOS_DEVICE;
} else if (env.EXPO_IOS_DEVICE && env.EXPO_IOS_DEVICE.trim() === '') {
  delete env.EXPO_IOS_DEVICE;
}

const child = spawn('npx', expoArgs, {
  cwd: projectRoot,
  stdio: 'inherit',
  env,
  shell: true,
});

child.on('exit', code => {
  process.exit(code ?? 0);
});
