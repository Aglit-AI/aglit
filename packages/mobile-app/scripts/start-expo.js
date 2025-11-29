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

const projectRoot = path.resolve(__dirname, '..');
const expoDir = path.join(projectRoot, '.expo');
const devicesJson = path.join(expoDir, 'devices.json');
const virtualEntry = path.join(expoDir, '.virtual-metro-entry');
const virtualEntryJs = `${virtualEntry}.js`;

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
function buildIosDev(simulatorName) {
  console.log('[mobile-app] Development build not found, building iOS app...');
  console.log('[mobile-app] This may take a few minutes for the first build.\n');

  try {
    const deviceArg = simulatorName ? `--device "${simulatorName}"` : '';
    execSync(`npx expo run:ios ${deviceArg}`, {
      cwd: projectRoot,
      stdio: 'inherit',
      env: process.env,
    });
    return true;
  } catch (err) {
    console.error('[mobile-app] Failed to build iOS app:', err.message);
    return false;
  }
}

/**
 * Load environment variables from a .env file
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
    if (!key || process.env[key]) {
      return; // Don't override existing env vars
    }
    const rawValue = trimmed.slice(equalsIndex + 1).trim();
    const unquoted = rawValue.replace(/^['"]|['"]$/g, '');
    process.env[key] = unquoted;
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
    if (!isDevBuildInstalled(simulator.udid)) {
      console.log(`[mobile-app] App "${bundleId}" not found on simulator.`);
      const built = buildIosDev(simulator.name);
      if (!built) {
        console.error('[mobile-app] Failed to build iOS app. Exiting.');
        process.exit(1);
      }
      console.log('\n[mobile-app] Build complete! Starting Metro bundler...\n');
    } else {
      console.log(`[mobile-app] Dev build found on simulator.`);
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
