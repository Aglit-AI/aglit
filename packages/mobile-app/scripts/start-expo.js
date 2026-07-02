#!/usr/bin/env node
/**
 * Starts Expo with a clean slate so we avoid stale simulator/device metadata.
 * - Deletes the Expo devices cache so simctl UDIDs from previous runs do not stick around.
 * - Defaults to Expo Go (no dev client) unless --dev-client is passed.
 * - Unsets EXPO_IOS_DEVICE unless explicitly provided so Xcode chooses the active booted sim.
 * - Uses production-shaped API endpoints by default, even in local Metro/dev-client runs.
 * - Pass --local-endpoints to opt into .env.development local API endpoint overrides.
 * - Loads environment from .env.development (default) or .env.production (with --prod flag)
 * - Automatically builds iOS dev client if not installed on simulator
 * - Pass --android to target Android emulator instead of iOS simulator
 * - Pass --no-metro to boot emulator and build only (skip starting Metro bundler)
 */

const { spawn, execSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const net = require('node:net');

const crypto = require('node:crypto');
const { ensureJavaHome } = require('./resolve-java');

const projectRoot = path.resolve(__dirname, '..');
const repoRoot = path.resolve(projectRoot, '..', '..');
const localGradleHome = path.join(repoRoot, '.gradle-local');
const expoDir = path.join(projectRoot, '.expo');
const devicesJson = path.join(expoDir, 'devices.json');
const virtualEntry = path.join(expoDir, '.virtual-metro-entry');
const virtualEntryJs = `${virtualEntry}.js`;
const nativeDepsHashFile = path.join(expoDir, '.native-deps-hash');
const initialProcessEnv = { ...process.env };

if (!process.env.GRADLE_USER_HOME) {
  process.env.GRADLE_USER_HOME = localGradleHome;
}

try {
  fs.mkdirSync(process.env.GRADLE_USER_HOME, { recursive: true });
} catch {
  // Ignore failures, Gradle will fall back to default behavior.
}

if (!process.env.EXPO_PROJECT_ROOT) {
  process.env.EXPO_PROJECT_ROOT = projectRoot;
}
if (!process.env.EXPO_NO_METRO_WORKSPACE_ROOT) {
  process.env.EXPO_NO_METRO_WORKSPACE_ROOT = '1';
}

const sleep = ms => {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
};

function runCommandStreaming(command, args, options = {}) {
  return new Promise(resolve => {
    let outputTail = '';
    const maxTailLength = 20000;
    const child = spawn(command, args, {
      ...options,
      stdio: ['inherit', 'pipe', 'pipe'],
      shell: true,
    });

    const appendTail = chunk => {
      const text = chunk.toString();
      outputTail = (outputTail + text).slice(-maxTailLength);
    };

    child.stdout.on('data', data => {
      process.stdout.write(data);
      appendTail(data);
    });

    child.stderr.on('data', data => {
      process.stderr.write(data);
      appendTail(data);
    });

    child.on('error', err => {
      resolve({ code: 1, outputTail: err.message || String(err) });
    });

    child.on('close', (code, signal) => {
      resolve({ code: code ?? 0, signal, outputTail });
    });
  });
}

// Read bundle ID / package name / scheme from app.json
const appJsonPath = path.join(projectRoot, 'app.json');
let bundleId = 'ai.aglit.mobile'; // iOS bundle identifier
let androidPackage = 'ai.aglit.mobile'; // Android package name
let appScheme = 'aglit-ai';
try {
  const appJson = JSON.parse(fs.readFileSync(appJsonPath, 'utf8'));
  bundleId = appJson.expo?.ios?.bundleIdentifier || bundleId;
  androidPackage = appJson.expo?.android?.package || androidPackage;
  appScheme = appJson.expo?.scheme || appScheme;
} catch {
  // Use defaults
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
    path.join(projectRoot, 'assets', 'icon.png'),
    // iOS-specific files that affect native builds
    path.join(projectRoot, 'ios/AglitAI/AglitAI.entitlements'),
    path.join(projectRoot, 'ios/AglitAI/Info.plist'),
    // Android-specific files that affect native builds
    path.join(projectRoot, 'android/app/build.gradle'),
    path.join(projectRoot, 'android/gradle.properties'),
    path.join(projectRoot, 'android/app/src/main/res/mipmap-mdpi/ic_launcher.webp'),
    path.join(projectRoot, 'android/app/src/main/res/mipmap-hdpi/ic_launcher.webp'),
    path.join(projectRoot, 'android/app/src/main/res/mipmap-xhdpi/ic_launcher.webp'),
    path.join(projectRoot, 'android/app/src/main/res/mipmap-xxhdpi/ic_launcher.webp'),
    path.join(projectRoot, 'android/app/src/main/res/mipmap-xxxhdpi/ic_launcher.webp'),
    path.join(projectRoot, 'android/app/src/main/res/mipmap-mdpi/ic_launcher_foreground.webp'),
    path.join(projectRoot, 'android/app/src/main/res/mipmap-hdpi/ic_launcher_foreground.webp'),
    path.join(projectRoot, 'android/app/src/main/res/mipmap-xhdpi/ic_launcher_foreground.webp'),
    path.join(projectRoot, 'android/app/src/main/res/mipmap-xxhdpi/ic_launcher_foreground.webp'),
    path.join(projectRoot, 'android/app/src/main/res/mipmap-xxxhdpi/ic_launcher_foreground.webp'),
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
    execSync(`npx expo run:ios ${deviceArg} --no-bundler`, {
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

// ─── Android emulator helpers ───

function shouldAutoOpenAndroidStudio() {
  const value = process.env.AGLIT_ANDROID_AUTO_OPEN_STUDIO;
  if (!value) return true;
  const normalized = String(value).trim().toLowerCase();
  return !['0', 'false', 'no', 'off'].includes(normalized);
}

function resolveAndroidStudioPath() {
  const envPaths = [
    process.env.ANDROID_STUDIO_PATH,
    process.env.ANDROID_STUDIO_HOME,
    process.env.ANDROID_STUDIO_DIR,
  ].filter(Boolean);
  for (const candidate of envPaths) {
    if (fs.existsSync(candidate)) return candidate;
  }

  const homeDir = require('node:os').homedir();
  if (process.platform === 'win32') {
    const programFiles = process.env['PROGRAMFILES'] || 'C:\\Program Files';
    const programFilesX86 = process.env['PROGRAMFILES(X86)'] || 'C:\\Program Files (x86)';
    const localAppData = process.env['LOCALAPPDATA'] || path.join(homeDir, 'AppData', 'Local');
    const candidates = [
      path.join(programFiles, 'Android', 'Android Studio', 'bin', 'studio64.exe'),
      path.join(programFiles, 'Android', 'Android Studio', 'bin', 'studio.exe'),
      path.join(programFilesX86, 'Android', 'Android Studio', 'bin', 'studio.exe'),
      path.join(localAppData, 'Programs', 'Android Studio', 'bin', 'studio64.exe'),
      path.join(localAppData, 'Programs', 'Android Studio', 'bin', 'studio.exe'),
    ];
    for (const candidate of candidates) {
      if (fs.existsSync(candidate)) return candidate;
    }
  } else if (process.platform === 'darwin') {
    const candidate = '/Applications/Android Studio.app/Contents/MacOS/studio';
    if (fs.existsSync(candidate)) return candidate;
  } else {
    const candidates = [
      path.join(homeDir, 'android-studio', 'bin', 'studio.sh'),
      '/opt/android-studio/bin/studio.sh',
    ];
    for (const candidate of candidates) {
      if (fs.existsSync(candidate)) return candidate;
    }
  }

  return null;
}

function openAndroidStudio(reason) {
  if (!shouldAutoOpenAndroidStudio()) {
    return false;
  }

  const studioPath = resolveAndroidStudioPath();
  if (!studioPath) {
    console.warn('[mobile-app] Android Studio not found on disk.');
    return false;
  }

  try {
    if (process.platform === 'darwin') {
      spawn('open', ['-a', 'Android Studio'], { detached: true, stdio: 'ignore' }).unref();
    } else if (process.platform === 'win32') {
      spawn('cmd', ['/c', 'start', '', `"${studioPath}"`], {
        detached: true,
        stdio: 'ignore',
      }).unref();
    } else {
      spawn('bash', ['-lc', `"${studioPath}"`], { detached: true, stdio: 'ignore' }).unref();
    }
    console.log(`[mobile-app] Opened Android Studio${reason ? ` (${reason})` : ''}.`);
    console.log(
      '[mobile-app] If no AVDs exist yet, open Device Manager in Android Studio to create one.'
    );
    return true;
  } catch (err) {
    console.warn('[mobile-app] Failed to launch Android Studio:', err.message);
    return false;
  }
}

function waitForAndroidAvdList(emulatorBin, timeoutMs = 180000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const output = execSync(`\"${emulatorBin}\" -list-avds`, { encoding: 'utf8' });
      const avds = output
        .split('\\n')
        .map(l => l.trim())
        .filter(Boolean);
      if (avds.length > 0) {
        return avds;
      }
    } catch {
      // ignore and retry
    }
    sleepMs(3000);
  }
  return [];
}

/**
 * Resolve ANDROID_HOME from env, falling back to common locations.
 */
function resolveAndroidHome() {
  if (process.env.ANDROID_HOME) return process.env.ANDROID_HOME;
  if (process.env.ANDROID_SDK_ROOT) return process.env.ANDROID_SDK_ROOT;
  const homeDir = require('node:os').homedir();
  const candidates = [
    path.join(homeDir, 'Library/Android/sdk'),
    path.join(homeDir, 'AppData/Local/Android/Sdk'),
    path.join(process.env['LOCALAPPDATA'] || path.join(homeDir, 'AppData', 'Local'), 'Android/Sdk'),
    'C:\\Android\\sdk',
    path.join(homeDir, 'Android/Sdk'),
    '/opt/android-sdk',
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) return candidate;
  }
  return null;
}

function ensureAndroidSdkEnv() {
  const androidHome = resolveAndroidHome();
  if (!androidHome) {
    return null;
  }

  process.env.ANDROID_HOME = androidHome;
  process.env.ANDROID_SDK_ROOT = androidHome;

  const platformTools = path.join(androidHome, 'platform-tools');
  const emulatorDir = path.join(androidHome, 'emulator');
  const toolsDir = path.join(androidHome, 'tools');

  const pathParts = (process.env.PATH || '').split(path.delimiter);
  const prepend = [];
  if (fs.existsSync(platformTools) && !pathParts.includes(platformTools)) {
    prepend.push(platformTools);
  }
  if (fs.existsSync(emulatorDir) && !pathParts.includes(emulatorDir)) {
    prepend.push(emulatorDir);
  }
  if (fs.existsSync(toolsDir) && !pathParts.includes(toolsDir)) {
    prepend.push(toolsDir);
  }

  if (prepend.length > 0) {
    process.env.PATH = [...prepend, ...pathParts].join(path.delimiter);
  }

  return androidHome;
}

function getAdbPath(androidHome) {
  if (!androidHome) return null;
  const adbName = process.platform === 'win32' ? 'adb.exe' : 'adb';
  const adbPath = path.join(androidHome, 'platform-tools', adbName);
  return fs.existsSync(adbPath) ? adbPath : null;
}

function getEmulatorPath(androidHome) {
  if (!androidHome) return null;
  const emulatorName = process.platform === 'win32' ? 'emulator.exe' : 'emulator';
  const emulatorPath = path.join(androidHome, 'emulator', emulatorName);
  return fs.existsSync(emulatorPath) ? emulatorPath : null;
}

function sleepMs(ms) {
  const buffer = new SharedArrayBuffer(4);
  const view = new Int32Array(buffer);
  Atomics.wait(view, 0, 0, ms);
}

function isPortAvailable(port) {
  return new Promise(resolve => {
    const server = net.createServer();
    server.once('error', () => resolve(false));
    server.once('listening', () => {
      server.close(() => resolve(true));
    });
    server.listen(port, '127.0.0.1');
  });
}

function killPortOnWindows(port) {
  if (process.platform !== 'win32') {
    return false;
  }
  try {
    const psScript = [
      `$port = ${port};`,
      '$conns = Get-NetTCPConnection -State Listen -LocalPort $port -ErrorAction SilentlyContinue;',
      '$pids = @();',
      'foreach ($conn in $conns) { $pids += $conn.OwningProcess }',
      '$pids | Sort-Object -Unique | ForEach-Object {',
      '  try {',
      '    Stop-Process -Id $_ -Force -ErrorAction SilentlyContinue;',
      '  } catch {}',
      '}',
    ].join(' ');
    execSync(`powershell -NoProfile -Command "${psScript.replace(/"/g, '\\"')}"`, {
      stdio: 'ignore',
    });
    return true;
  } catch {
    return false;
  }
}

function cleanupMetroPortsOnWindows(ports) {
  if (process.platform !== 'win32') {
    return;
  }
  ports.forEach(port => killPortOnWindows(port));
}

async function pickExpoPort(preferredPort = 8081, fallbackPorts = [8082, 8083, 8084]) {
  if (await isPortAvailable(preferredPort)) {
    return preferredPort;
  }
  for (const port of fallbackPorts) {
    if (await isPortAvailable(port)) {
      return port;
    }
  }
  return preferredPort;
}

const hasArgValue = (args, flag) => args.some(arg => arg === flag || arg.startsWith(`${flag}=`));

const readArgValue = (args, flag) => {
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === flag) {
      return args[index + 1] || null;
    }
    if (arg.startsWith(`${flag}=`)) {
      return arg.slice(flag.length + 1) || null;
    }
  }
  return null;
};

const isLocalMetroHost = host => {
  const normalized = String(host || '')
    .trim()
    .toLowerCase();
  return !normalized || normalized === 'localhost' || normalized === '127.0.0.1';
};

async function configureMetroEndpoint(env, expoArgs, filteredArgs) {
  if (hasArgValue(filteredArgs, '--port')) {
    return;
  }

  const desiredPort = Number.parseInt(env.EXPO_DEV_SERVER_PORT || env.RCT_METRO_PORT || '8081', 10);
  const preferredPort = Number.isFinite(desiredPort) ? desiredPort : 8081;
  const port =
    process.platform === 'win32'
      ? preferredPort
      : await pickExpoPort(preferredPort, [8082, 8083, 8084, 8085, 8086]);

  if (process.platform === 'win32') {
    cleanupMetroPortsOnWindows([port]);
    const available = await isPortAvailable(port);
    if (!available) {
      console.error(
        `[mobile-app] Metro port ${port} is still in use. Close other Metro instances and retry.`
      );
      process.exit(1);
    }
  }

  env.EXPO_DEV_SERVER_PORT = String(port);
  env.RCT_METRO_PORT = String(port);
  expoArgs.push('--port', String(port));

  const explicitHost = readArgValue(filteredArgs, '--host');
  if (!explicitHost) {
    expoArgs.push('--host', 'localhost');
  }

  if (!explicitHost || isLocalMetroHost(explicitHost)) {
    const metroHost = explicitHost || 'localhost';
    env.EXPO_DEV_SERVER_HOST = env.EXPO_DEV_SERVER_HOST || metroHost;
    env.EXPO_DEV_SERVER_URL = env.EXPO_DEV_SERVER_URL || `http://${metroHost}:${port}`;
    env.REACT_NATIVE_PACKAGER_HOSTNAME = env.REACT_NATIVE_PACKAGER_HOSTNAME || metroHost;
    return;
  }

  for (const key of [
    'EXPO_DEV_SERVER_HOST',
    'EXPO_DEV_SERVER_URL',
    'REACT_NATIVE_PACKAGER_HOSTNAME',
  ]) {
    if (!initialProcessEnv[key]) {
      delete env[key];
    }
  }
}

/**
 * Get the first running Android emulator device ID via adb.
 * Returns { id, name } or null.
 */
function getRunningAndroidEmulator() {
  const androidHome = resolveAndroidHome();
  const adbPath = getAdbPath(androidHome);
  const adb = adbPath ? `"${adbPath}"` : 'adb';
  try {
    const output = execSync(`${adb} devices`, { encoding: 'utf8' });
    for (const line of output.split('\n')) {
      const match = line.match(/^(emulator-\d+)\s+device$/);
      if (match) {
        // Try to get a friendly name
        let name = match[1];
        try {
          name =
            execSync(`${adb} -s ${match[1]} emu avd name`, {
              encoding: 'utf8',
              timeout: 3000,
            })
              .split('\n')[0]
              .trim() || name;
        } catch {
          // Use raw device id
        }
        return { id: match[1], name };
      }
    }
  } catch {
    // adb not available
  }
  return null;
}

/**
 * Boot the first available Android emulator AVD if none is running.
 */
function bootAndroidEmulatorIfNeeded() {
  const running = getRunningAndroidEmulator();
  if (running) return running;

  const androidHome = resolveAndroidHome();
  if (!androidHome) {
    console.error('[mobile-app] ANDROID_HOME not set and SDK not found at default location.');
    console.error('[mobile-app] Install Android SDK or set ANDROID_HOME.');
    openAndroidStudio('SDK missing');
    return null;
  }

  const emulatorBin = getEmulatorPath(androidHome);
  if (!emulatorBin) {
    console.error(
      `[mobile-app] emulator binary not found at ${path.join(androidHome, 'emulator')}`
    );
    openAndroidStudio('emulator binary missing');
    return null;
  }

  // List available AVDs
  let avds = [];
  try {
    const output = execSync(`"${emulatorBin}" -list-avds`, { encoding: 'utf8' });
    avds = output
      .split('\n')
      .map(l => l.trim())
      .filter(Boolean);
  } catch {
    // No AVDs
  }

  if (avds.length === 0) {
    console.error(
      '[mobile-app] No Android AVDs found. Create one with Android Studio or avdmanager.'
    );
    openAndroidStudio('no AVDs found');
    console.log('[mobile-app] Waiting for an AVD to appear (up to 3 minutes)...');
    avds = waitForAndroidAvdList(emulatorBin, 180000);
    if (avds.length === 0) {
      console.error('[mobile-app] Still no AVDs detected. Aborting Android launch.');
      return null;
    }
  }

  const avdName = avds[0];
  console.log(`[mobile-app] No Android emulator running, booting AVD: ${avdName}`);

  const emulatorArgs = ['-avd', avdName, '-no-snapshot-load', '-no-snapshot-save', '-no-boot-anim'];
  if (process.platform === 'win32') {
    emulatorArgs.push('-gpu', 'swiftshader_indirect');
  }

  // Start emulator in background (detached)
  const child = spawn(emulatorBin, emulatorArgs, {
    detached: true,
    stdio: 'ignore',
  });
  child.unref();

  // Wait for emulator to come online (up to 60s)
  console.log('[mobile-app] Waiting for emulator to boot...');
  const deadline = Date.now() + 60000;
  const adbPath = getAdbPath(androidHome);
  const adb = adbPath ? `"${adbPath}"` : 'adb';
  while (Date.now() < deadline) {
    try {
      sleepMs(2000);
      const result = execSync(`${adb} devices`, { encoding: 'utf8' });
      const match = result.match(/^(emulator-\d+)\s+device$/m);
      if (match) {
        console.log(`[mobile-app] Emulator booted: ${avdName} (${match[1]})`);
        return { id: match[1], name: avdName };
      }
    } catch {
      // Keep waiting
    }
  }

  console.error('[mobile-app] Timed out waiting for Android emulator to boot.');
  return null;
}

function setupAndroidReversePorts(deviceId, ports) {
  const androidHome = resolveAndroidHome();
  const adbPath = getAdbPath(androidHome);
  const adb = adbPath ? `"${adbPath}"` : 'adb';
  let reversedAny = false;
  for (const port of ports) {
    try {
      execSync(`${adb} -s "${deviceId}" reverse tcp:${port} tcp:${port}`, { stdio: 'ignore' });
      console.log(`[mobile-app] ↔ adb reverse tcp:${port} tcp:${port}`);
      reversedAny = true;
    } catch (err) {
      console.warn(`[mobile-app] ⚠️  Failed to reverse port ${port}:`, err.message);
    }
  }
  if (!reversedAny) {
    console.warn('[mobile-app] ⚠️  No reverse ports configured for Android.');
  }
}

/**
 * Check if the dev build is installed on an Android device/emulator.
 */
function isAndroidDevBuildInstalled(deviceId) {
  const androidHome = resolveAndroidHome();
  const adbPath = getAdbPath(androidHome);
  const adb = adbPath ? `"${adbPath}"` : 'adb';
  try {
    const output = execSync(`${adb} -s "${deviceId}" shell pm list packages "${androidPackage}"`, {
      encoding: 'utf8',
    });
    return output.includes(`package:${androidPackage}`);
  } catch {
    return false;
  }
}

/**
 * Build and install the Android development build.
 */
async function buildAndroidDev(reason = 'not found') {
  console.log(`[mobile-app] Android development build ${reason}, building Android app...`);
  console.log('[mobile-app] This may take several minutes for the first build.\n');

  const buildResult = await runCommandStreaming('npx', ['expo', 'run:android', '--no-bundler'], {
    cwd: projectRoot,
    env: {
      ...process.env,
      ANDROID_HOME: resolveAndroidHome() || process.env.ANDROID_HOME,
      GRADLE_USER_HOME: process.env.GRADLE_USER_HOME || localGradleHome,
      EXPO_PROJECT_ROOT: projectRoot,
      EXPO_NO_METRO_WORKSPACE_ROOT: '1',
    },
  });

  if (buildResult.code === 0) {
    saveNativeDepsHash();
    return true;
  }

  const combinedOutput = (buildResult.outputTail || '').trim();

  if (combinedOutput.includes('ERR_UNSUPPORTED_ESM_URL_SCHEME')) {
    console.warn(
      '[mobile-app] Metro config failed during build step; continuing with manual Metro start.'
    );
  }

  const isIntentError =
    combinedOutput.includes('Activity not started') ||
    combinedOutput.includes('unable to resolve Intent');
  const isBootingError = combinedOutput.includes('device is still booting');
  const buildSucceeded = combinedOutput.includes('BUILD SUCCESSFUL');

  if (isBootingError) {
    const emulator = getRunningAndroidEmulator();
    if (emulator) {
      console.warn('[mobile-app] Emulator still booting; waiting for boot to complete...');
      try {
        const androidHome = resolveAndroidHome();
        const adbPath = getAdbPath(androidHome);
        const adb = adbPath ? `"${adbPath}"` : 'adb';
        execSync(`${adb} -s "${emulator.id}" wait-for-device`, { stdio: 'inherit' });
        const bootDeadline = Date.now() + 120000;
        while (Date.now() < bootDeadline) {
          try {
            const bootCompleted = execSync(
              `${adb} -s "${emulator.id}" shell getprop sys.boot_completed`,
              { encoding: 'utf8' }
            ).trim();
            if (bootCompleted === '1') {
              break;
            }
          } catch {}
          sleep(1000);
        }

        const apkPath = path.join(
          projectRoot,
          'android',
          'app',
          'build',
          'outputs',
          'apk',
          'debug',
          'app-debug.apk'
        );
        if (fs.existsSync(apkPath)) {
          console.log('[mobile-app] Retrying APK install after boot...');
          execSync(`${adb} -s "${emulator.id}" install -r -d --user 0 "${apkPath}"`, {
            stdio: 'inherit',
          });
          console.log('[mobile-app] APK installed. Launching app...');
          execSync(
            `${adb} -s "${emulator.id}" shell monkey -p "${androidPackage}" -c android.intent.category.LAUNCHER 1`,
            { stdio: 'inherit' }
          );
          saveNativeDepsHash();
          return true;
        }
      } catch (bootErr) {
        console.warn('[mobile-app] Boot wait/install retry failed:', bootErr.message);
      }
    }
  }

  if (isIntentError) {
    const emulator = getRunningAndroidEmulator();
    if (emulator) {
      const androidHome = resolveAndroidHome();
      const adbPath = getAdbPath(androidHome);
      const adb = adbPath ? `"${adbPath}"` : 'adb';
      const apkPath = path.join(
        projectRoot,
        'android',
        'app',
        'build',
        'outputs',
        'apk',
        'debug',
        'app-debug.apk'
      );
      try {
        if (fs.existsSync(apkPath)) {
          execSync(`${adb} -s "${emulator.id}" install -r -d --user 0 "${apkPath}"`, {
            stdio: 'inherit',
          });
        }
      } catch (installErr) {
        console.warn('[mobile-app] APK install retry failed:', installErr.message);
      }

      if (isAndroidDevBuildInstalled(emulator.id)) {
        console.warn(
          '[mobile-app] Dev client could not be opened automatically; launching manually.'
        );
        try {
          execSync(
            `${adb} -s "${emulator.id}" shell monkey -p "${androidPackage}" -c android.intent.category.LAUNCHER 1`,
            { stdio: 'inherit' }
          );
        } catch (launchErr) {
          console.warn('[mobile-app] Manual launch failed:', launchErr.message);
        }
        saveNativeDepsHash();
        return true;
      }
    }
  }

  if (buildSucceeded) {
    const emulator = getRunningAndroidEmulator();
    if (emulator) {
      const androidHome = resolveAndroidHome();
      const adbPath = getAdbPath(androidHome);
      const adb = adbPath ? `"${adbPath}"` : 'adb';
      const apkPath = path.join(
        projectRoot,
        'android',
        'app',
        'build',
        'outputs',
        'apk',
        'debug',
        'app-debug.apk'
      );

      try {
        if (fs.existsSync(apkPath)) {
          execSync(`${adb} -s "${emulator.id}" install -r -d --user 0 "${apkPath}"`, {
            stdio: 'inherit',
          });
        }
      } catch (installErr) {
        console.warn('[mobile-app] APK install retry failed:', installErr.message);
      }

      try {
        execSync(
          `${adb} -s "${emulator.id}" shell monkey -p "${androidPackage}" -c android.intent.category.LAUNCHER 1`,
          { stdio: 'inherit' }
        );
      } catch (launchErr) {
        console.warn('[mobile-app] Manual launch failed:', launchErr.message);
      }
    }

    saveNativeDepsHash();
    return true;
  }

  // Build can fail during launch even if APK was installed
  const emulator = getRunningAndroidEmulator();
  if (emulator && isAndroidDevBuildInstalled(emulator.id)) {
    console.warn('[mobile-app] Build succeeded but app launch may have failed.');
    console.log('[mobile-app] App is installed and will connect to Metro when launched.');

    try {
      console.log(`[mobile-app] Manually launching ${androidPackage}...`);
      const androidHome = resolveAndroidHome();
      const adbPath = getAdbPath(androidHome);
      const adb = adbPath ? `"${adbPath}"` : 'adb';
      execSync(
        `${adb} -s "${emulator.id}" shell monkey -p "${androidPackage}" -c android.intent.category.LAUNCHER 1`,
        { stdio: 'inherit' }
      );
      console.log('[mobile-app] App launched successfully.');
    } catch {
      console.warn('[mobile-app] Manual launch failed, but app is installed.');
      console.log('[mobile-app] You can open the app manually from the emulator.');
    }

    saveNativeDepsHash();
    return true;
  }

  console.error('[mobile-app] Failed to build Android app.');
  return false;
}

/**
 * Map short env var names to EXPO_PUBLIC_ prefixed versions
 * Expo requires the EXPO_PUBLIC_ prefix to expose vars to the app
 */
const ENV_VAR_MAPPINGS = {
  API_BASE_URL: 'EXPO_PUBLIC_API_BASE_URL',
  API_BASE_URL_IOS: 'EXPO_PUBLIC_API_BASE_URL_IOS',
  API_BASE_URL_ANDROID: 'EXPO_PUBLIC_API_BASE_URL_ANDROID',
  API_BASE_URL_MACOS: 'EXPO_PUBLIC_API_BASE_URL_MACOS',
  API_BASE_URL_WINDOWS: 'EXPO_PUBLIC_API_BASE_URL_WINDOWS',
  CHAT_HOST_URL: 'EXPO_PUBLIC_CHAT_HOST_URL',
  CHAT_HOST_URL_IOS: 'EXPO_PUBLIC_CHAT_HOST_URL_IOS',
  CHAT_HOST_URL_ANDROID: 'EXPO_PUBLIC_CHAT_HOST_URL_ANDROID',
  CHAT_HOST_URL_MACOS: 'EXPO_PUBLIC_CHAT_HOST_URL_MACOS',
  CHAT_HOST_URL_WINDOWS: 'EXPO_PUBLIC_CHAT_HOST_URL_WINDOWS',
  REMOTE_ACCESS_API_URL: 'EXPO_PUBLIC_REMOTE_ACCESS_API_URL',
  REMOTE_ACCESS_API_URL_IOS: 'EXPO_PUBLIC_REMOTE_ACCESS_API_URL_IOS',
  REMOTE_ACCESS_API_URL_ANDROID: 'EXPO_PUBLIC_REMOTE_ACCESS_API_URL_ANDROID',
  REMOTE_ACCESS_API_URL_MACOS: 'EXPO_PUBLIC_REMOTE_ACCESS_API_URL_MACOS',
  REMOTE_ACCESS_API_URL_WINDOWS: 'EXPO_PUBLIC_REMOTE_ACCESS_API_URL_WINDOWS',
  REMOTE_SURFACE_HOST_URL: 'EXPO_PUBLIC_REMOTE_SURFACE_HOST_URL',
  REMOTE_SURFACE_HOST_URL_IOS: 'EXPO_PUBLIC_REMOTE_SURFACE_HOST_URL_IOS',
  REMOTE_SURFACE_HOST_URL_ANDROID: 'EXPO_PUBLIC_REMOTE_SURFACE_HOST_URL_ANDROID',
  REMOTE_SURFACE_HOST_URL_MACOS: 'EXPO_PUBLIC_REMOTE_SURFACE_HOST_URL_MACOS',
  REMOTE_SURFACE_HOST_URL_WINDOWS: 'EXPO_PUBLIC_REMOTE_SURFACE_HOST_URL_WINDOWS',
  DESKTOP_API_URL: 'EXPO_PUBLIC_DESKTOP_API_URL', // Direct desktop API for push notifications
  DESKTOP_API_URL_IOS: 'EXPO_PUBLIC_DESKTOP_API_URL_IOS',
  DESKTOP_API_URL_ANDROID: 'EXPO_PUBLIC_DESKTOP_API_URL_ANDROID',
  DESKTOP_API_URL_MACOS: 'EXPO_PUBLIC_DESKTOP_API_URL_MACOS',
  DESKTOP_API_URL_WINDOWS: 'EXPO_PUBLIC_DESKTOP_API_URL_WINDOWS',
  DOMAIN: 'EXPO_PUBLIC_DOMAIN',
  DOMAIN_IOS: 'EXPO_PUBLIC_DOMAIN_IOS',
  DOMAIN_ANDROID: 'EXPO_PUBLIC_DOMAIN_ANDROID',
  DOMAIN_MACOS: 'EXPO_PUBLIC_DOMAIN_MACOS',
  DOMAIN_WINDOWS: 'EXPO_PUBLIC_DOMAIN_WINDOWS',
  LOGO_URI: 'EXPO_PUBLIC_LOGO_URI',
  GOOGLE_OAUTH_REDIRECT_URI: 'EXPO_PUBLIC_GOOGLE_OAUTH_REDIRECT_URI',
  GOOGLE_OAUTH_REDIRECT_URI_IOS: 'EXPO_PUBLIC_GOOGLE_OAUTH_REDIRECT_URI_IOS',
  GOOGLE_OAUTH_REDIRECT_URI_ANDROID: 'EXPO_PUBLIC_GOOGLE_OAUTH_REDIRECT_URI_ANDROID',
  GOOGLE_OAUTH_REDIRECT_URI_MACOS: 'EXPO_PUBLIC_GOOGLE_OAUTH_REDIRECT_URI_MACOS',
  GOOGLE_OAUTH_REDIRECT_URI_WINDOWS: 'EXPO_PUBLIC_GOOGLE_OAUTH_REDIRECT_URI_WINDOWS',
  GOOGLE_WEB_CLIENT_ID: 'EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID',
  GOOGLE_LOGIN_WEB_CLIENT_ID: 'EXPO_PUBLIC_GOOGLE_LOGIN_WEB_CLIENT_ID',
  GOOGLE_IOS_CLIENT_ID: 'EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID',
  GOOGLE_LOGIN_IOS_CLIENT_ID: 'EXPO_PUBLIC_GOOGLE_LOGIN_IOS_CLIENT_ID',
  GOOGLE_ANDROID_CLIENT_ID: 'EXPO_PUBLIC_GOOGLE_ANDROID_CLIENT_ID',
  GOOGLE_LOGIN_ANDROID_CLIENT_ID: 'EXPO_PUBLIC_GOOGLE_LOGIN_ANDROID_CLIENT_ID',
  GOOGLE_STRICT_ANDROID_NATIVE_AUTH: 'EXPO_PUBLIC_GOOGLE_STRICT_ANDROID_NATIVE_AUTH',
  APPLE_OAUTH_REDIRECT_URI: 'EXPO_PUBLIC_APPLE_OAUTH_REDIRECT_URI',
  APPLE_OAUTH_REDIRECT_URI_IOS: 'EXPO_PUBLIC_APPLE_OAUTH_REDIRECT_URI_IOS',
  APPLE_OAUTH_REDIRECT_URI_ANDROID: 'EXPO_PUBLIC_APPLE_OAUTH_REDIRECT_URI_ANDROID',
  APPLE_OAUTH_REDIRECT_URI_MACOS: 'EXPO_PUBLIC_APPLE_OAUTH_REDIRECT_URI_MACOS',
  APPLE_OAUTH_REDIRECT_URI_WINDOWS: 'EXPO_PUBLIC_APPLE_OAUTH_REDIRECT_URI_WINDOWS',
  ENVIRONMENT: 'EXPO_PUBLIC_ENVIRONMENT',
};

/**
 * Load environment variables from a .env file
 * Maps short names to EXPO_PUBLIC_ prefixed versions
 */
function loadEnvFile(envFileName, { override = false } = {}) {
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
    if (!process.env[expoKey] || override) {
      process.env[expoKey] = unquoted;
    }
  });
  return true;
}

function readRawEnvFile(filePath) {
  if (!fs.existsSync(filePath)) {
    return {};
  }

  const contents = fs.readFileSync(filePath, 'utf8');
  const env = {};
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
    env[key] = trimmed
      .slice(equalsIndex + 1)
      .trim()
      .replace(/^['"]|['"]$/g, '');
  });
  return env;
}

function replaceUrlPort(rawUrl, port) {
  if (!rawUrl || !port) {
    return rawUrl;
  }
  try {
    const parsed = new URL(rawUrl);
    parsed.port = String(port);
    return parsed.toString();
  } catch {
    return rawUrl;
  }
}

function setEnvDefault(key, value, { override = false } = {}) {
  const initialValue = initialProcessEnv[key];
  if (override && typeof initialValue === 'string' && initialValue.trim().length > 0) {
    return;
  }
  if (override || !process.env[key] || process.env[key].trim().length === 0) {
    process.env[key] = value;
  }
}

function applyProductionEndpointDefaults({ override = false } = {}) {
  const apiRootUrl = 'https://app.aglit.ai';
  const apiBaseUrl = `${apiRootUrl}/api`;
  const remoteAccessApiUrl = `${apiRootUrl}/remote-access/api`;
  const oauthCallbackUrl = `${apiRootUrl}/oauth/callback`;
  const endpointDefaults = {
    EXPO_PUBLIC_API_BASE_URL: apiBaseUrl,
    EXPO_PUBLIC_API_BASE_URL_IOS: apiBaseUrl,
    EXPO_PUBLIC_API_BASE_URL_ANDROID: apiBaseUrl,
    EXPO_PUBLIC_API_BASE_URL_MACOS: apiBaseUrl,
    EXPO_PUBLIC_API_BASE_URL_WINDOWS: apiBaseUrl,
    EXPO_PUBLIC_CHAT_HOST_URL: apiRootUrl,
    EXPO_PUBLIC_CHAT_HOST_URL_IOS: apiRootUrl,
    EXPO_PUBLIC_CHAT_HOST_URL_ANDROID: apiRootUrl,
    EXPO_PUBLIC_CHAT_HOST_URL_MACOS: apiRootUrl,
    EXPO_PUBLIC_CHAT_HOST_URL_WINDOWS: apiRootUrl,
    EXPO_PUBLIC_REMOTE_ACCESS_API_URL: remoteAccessApiUrl,
    EXPO_PUBLIC_REMOTE_ACCESS_API_URL_IOS: remoteAccessApiUrl,
    EXPO_PUBLIC_REMOTE_ACCESS_API_URL_ANDROID: remoteAccessApiUrl,
    EXPO_PUBLIC_REMOTE_ACCESS_API_URL_MACOS: remoteAccessApiUrl,
    EXPO_PUBLIC_REMOTE_ACCESS_API_URL_WINDOWS: remoteAccessApiUrl,
    EXPO_PUBLIC_REMOTE_SURFACE_HOST_URL: apiRootUrl,
    EXPO_PUBLIC_REMOTE_SURFACE_HOST_URL_IOS: apiRootUrl,
    EXPO_PUBLIC_REMOTE_SURFACE_HOST_URL_ANDROID: apiRootUrl,
    EXPO_PUBLIC_REMOTE_SURFACE_HOST_URL_MACOS: apiRootUrl,
    EXPO_PUBLIC_REMOTE_SURFACE_HOST_URL_WINDOWS: apiRootUrl,
    EXPO_PUBLIC_GOOGLE_OAUTH_REDIRECT_URI: oauthCallbackUrl,
    EXPO_PUBLIC_GOOGLE_OAUTH_REDIRECT_URI_IOS: oauthCallbackUrl,
    EXPO_PUBLIC_GOOGLE_OAUTH_REDIRECT_URI_ANDROID: oauthCallbackUrl,
    EXPO_PUBLIC_GOOGLE_OAUTH_REDIRECT_URI_MACOS: oauthCallbackUrl,
    EXPO_PUBLIC_GOOGLE_OAUTH_REDIRECT_URI_WINDOWS: oauthCallbackUrl,
    EXPO_PUBLIC_DOMAIN: 'aglit.ai',
    EXPO_PUBLIC_DOMAIN_IOS: 'aglit.ai',
    EXPO_PUBLIC_DOMAIN_ANDROID: 'aglit.ai',
    EXPO_PUBLIC_DOMAIN_MACOS: 'aglit.ai',
    EXPO_PUBLIC_DOMAIN_WINDOWS: 'aglit.ai',
    EXPO_PUBLIC_ENVIRONMENT: 'production',
  };

  Object.entries(endpointDefaults).forEach(([key, value]) =>
    setEnvDefault(key, value, { override })
  );
}

function syncDesktopDevEndpointsFromRootEnv({ useProductionEnv }) {
  if (useProductionEnv) {
    return;
  }

  const rootEnvPath = path.join(repoRoot, '.env.development');
  const rootEnv = readRawEnvFile(rootEnvPath);
  const desktopApiPort = rootEnv.SERVER_PORT || rootEnv.PORT || '49217';
  const remoteAccessPort = rootEnv.REMOTE_ACCESS_SERVER_PORT || '49218';
  const localDesktopApiUrl = `http://localhost:${String(desktopApiPort)}/api`;
  const defaultPublicApiBaseUrl = `${
    rootEnv.AGLIT_LOCAL_PUBLIC_API_ORIGIN?.trim() || 'http://localhost:8787'
  }/api`;
  const publicApiBaseUrl =
    rootEnv.AGLIT_PUBLIC_API_URL?.trim() ||
    rootEnv.AGLIT_LOCAL_PUBLIC_API_ORIGIN?.trim() ||
    rootEnv.PUBLIC_API_URL?.trim() ||
    rootEnv.AGLIT_REMOTE_MANAGEMENT_URL?.trim() ||
    defaultPublicApiBaseUrl;
  const localRemoteChatUrl =
    rootEnv.REMOTE_CHAT_URL?.trim() ||
    rootEnv.AGLIT_LOCAL_REMOTE_ACCESS_ORIGIN?.trim() ||
    `http://localhost:${String(remoteAccessPort)}`;

  let publicOrigin = rootEnv.AGLIT_LOCAL_PUBLIC_API_ORIGIN?.trim() || 'http://localhost:8787';
  try {
    publicOrigin = new URL(publicApiBaseUrl).origin;
  } catch {
    // Keep the default dev public origin when the configured API URL is malformed.
  }

  let remoteAccessOrigin = `http://localhost:${String(remoteAccessPort)}`;
  try {
    remoteAccessOrigin = new URL(localRemoteChatUrl).origin;
  } catch {
    // Keep the default local remote-access origin when the configured URL is malformed.
  }

  const chatHostOrigin = publicOrigin;
  const remoteAccessApiUrl = `${publicOrigin.replace(/\/+$/, '')}/remote-access/api`;
  const remoteSurfaceHostUrl =
    rootEnv.AGLIT_LOCAL_APP_PUBLIC_ORIGIN?.trim() ||
    `http://app.localhost:${rootEnv.AGLIT_LOCAL_SUBDOMAIN_PROXY_PORT || '8788'}`;

  const publicApiUrlKeys = [
    'EXPO_PUBLIC_API_BASE_URL',
    'EXPO_PUBLIC_API_BASE_URL_IOS',
    'EXPO_PUBLIC_API_BASE_URL_ANDROID',
    'EXPO_PUBLIC_API_BASE_URL_MACOS',
    'EXPO_PUBLIC_API_BASE_URL_WINDOWS',
  ];
  const desktopApiUrlKeys = [
    'EXPO_PUBLIC_DESKTOP_API_URL',
    'EXPO_PUBLIC_DESKTOP_API_URL_IOS',
    'EXPO_PUBLIC_DESKTOP_API_URL_ANDROID',
    'EXPO_PUBLIC_DESKTOP_API_URL_MACOS',
    'EXPO_PUBLIC_DESKTOP_API_URL_WINDOWS',
  ];
  const oauthRedirectKeys = [
    'EXPO_PUBLIC_GOOGLE_OAUTH_REDIRECT_URI',
    'EXPO_PUBLIC_GOOGLE_OAUTH_REDIRECT_URI_IOS',
    'EXPO_PUBLIC_GOOGLE_OAUTH_REDIRECT_URI_ANDROID',
    'EXPO_PUBLIC_GOOGLE_OAUTH_REDIRECT_URI_MACOS',
    'EXPO_PUBLIC_GOOGLE_OAUTH_REDIRECT_URI_WINDOWS',
  ];
  const chatUrlKeys = [
    'EXPO_PUBLIC_CHAT_HOST_URL',
    'EXPO_PUBLIC_CHAT_HOST_URL_IOS',
    'EXPO_PUBLIC_CHAT_HOST_URL_ANDROID',
    'EXPO_PUBLIC_CHAT_HOST_URL_MACOS',
    'EXPO_PUBLIC_CHAT_HOST_URL_WINDOWS',
  ];
  const remoteAccessApiUrlKeys = [
    'EXPO_PUBLIC_REMOTE_ACCESS_API_URL',
    'EXPO_PUBLIC_REMOTE_ACCESS_API_URL_IOS',
    'EXPO_PUBLIC_REMOTE_ACCESS_API_URL_ANDROID',
    'EXPO_PUBLIC_REMOTE_ACCESS_API_URL_MACOS',
    'EXPO_PUBLIC_REMOTE_ACCESS_API_URL_WINDOWS',
  ];
  const remoteSurfaceHostUrlKeys = [
    'EXPO_PUBLIC_REMOTE_SURFACE_HOST_URL',
    'EXPO_PUBLIC_REMOTE_SURFACE_HOST_URL_IOS',
    'EXPO_PUBLIC_REMOTE_SURFACE_HOST_URL_ANDROID',
    'EXPO_PUBLIC_REMOTE_SURFACE_HOST_URL_MACOS',
    'EXPO_PUBLIC_REMOTE_SURFACE_HOST_URL_WINDOWS',
  ];

  publicApiUrlKeys.forEach(key => {
    process.env[key] = publicApiBaseUrl;
  });
  desktopApiUrlKeys.forEach(key => {
    if (process.env[key]) {
      process.env[key] = replaceUrlPort(process.env[key], desktopApiPort);
    }
  });
  oauthRedirectKeys.forEach(key => {
    process.env[key] = `${publicOrigin}/oauth/callback`;
  });
  chatUrlKeys.forEach(key => {
    process.env[key] = chatHostOrigin;
  });
  remoteAccessApiUrlKeys.forEach(key => {
    process.env[key] = remoteAccessApiUrl;
  });
  remoteSurfaceHostUrlKeys.forEach(key => {
    process.env[key] = remoteSurfaceHostUrl;
  });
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

const normalizeHostArgValue = value =>
  String(value || '')
    .trim()
    .toLowerCase();

const hasExpoTunnelHostArg = args => {
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === '--host' && normalizeHostArgValue(args[index + 1]) === 'tunnel') {
      return true;
    }
    if (arg.startsWith('--host=') && normalizeHostArgValue(arg.slice('--host='.length)) === 'tunnel') {
      return true;
    }
  }
  return false;
};

const allowExpoTunnel = ['1', 'true', 'yes', 'on'].includes(
  String(process.env.AGLIT_ALLOW_EXPO_TUNNEL || '')
    .trim()
    .toLowerCase()
);

let filteredArgs = [];
let useDevClient = true;
let useProdEnv = false;
let useLocalEndpoints = false;
let targetAndroid = false;
let noMetro = false;
let skipBuild = false;
let metroStartedEarly = false;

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
  if (arg === '--local-endpoints') {
    useLocalEndpoints = true;
    continue;
  }
  if (arg === '--android') {
    targetAndroid = true;
    continue;
  }
  if (arg === '--no-metro') {
    noMetro = true;
    continue;
  }
  if (arg === '--skip-build') {
    skipBuild = true;
    continue;
  }
  if (arg === '--') {
    continue;
  }
  filteredArgs.push(arg);
}

if (hasExpoTunnelHostArg(filteredArgs) && !allowExpoTunnel) {
  console.error(
    '[mobile-app] Refusing Expo tunnel host for physical/mobile QA. ' +
      'Use production endpoints with localhost/host-bridge/embedded bundle instead. ' +
      'Set AGLIT_ALLOW_EXPO_TUNNEL=1 only for an explicit tunnel fallback.'
  );
  process.exit(1);
}

if (filteredArgs.includes('--android')) {
  filteredArgs = filteredArgs.filter(arg => arg !== '--android');
  console.log('[mobile-app] Removed --android from Expo args; Android launch is handled manually.');
}

const truthyEnv = value =>
  ['1', 'true', 'yes', 'on'].includes(
    String(value || '')
      .trim()
      .toLowerCase()
  );
const managedRemoteVmMode =
  truthyEnv(process.env.AGLIT_MANAGED_DEVICE) ||
  truthyEnv(process.env.AGLIT_MANAGED_DEVICE_ID) ||
  truthyEnv(process.env.AGLIT_REMOTE_ACCESS_DEVICE_ID) ||
  String(process.env.AGLIT_MANAGED_DEVICE_ID || '').trim().length > 1 ||
  String(process.env.AGLIT_REMOTE_ACCESS_DEVICE_ID || '').trim().length > 1;
const allowManagedNativeMobile =
  truthyEnv(process.env.AGLIT_MANAGED_MOBILE_NATIVE) ||
  truthyEnv(process.env.AGLIT_ALLOW_MANAGED_MOBILE_SIMULATOR);

if (managedRemoteVmMode && useDevClient && !skipBuild && !allowManagedNativeMobile) {
  skipBuild = true;
  console.log(
    '[mobile-app] Managed remote VM detected; starting Metro only. Set AGLIT_MANAGED_MOBILE_NATIVE=1 to boot/build a simulator from this script.'
  );
}

// On Windows, default to Android if no explicit platform was chosen.
if (!targetAndroid && process.platform === 'win32') {
  targetAndroid = true;
  console.log('[mobile-app] Windows detected, defaulting to Android emulator.');
}

// Load environment file based on mode
if (useProdEnv) {
  if (loadEnvFile('.env.production')) {
    console.log('[mobile-app] Loaded environment from .env.production');
  } else {
    console.log('[mobile-app] Warning: .env.production not found, using defaults');
  }
  const platformEnv = `.env.production.${process.platform === 'win32' ? 'windows' : process.platform === 'darwin' ? 'macos' : process.platform}`;
  if (loadEnvFile(platformEnv, { override: true })) {
    console.log(`[mobile-app] Loaded environment overrides from ${platformEnv}`);
  }
  applyProductionEndpointDefaults();
} else {
  if (loadEnvFile('.env.development')) {
    console.log('[mobile-app] Loaded environment from .env.development');
  } else {
    console.log('[mobile-app] Warning: .env.development not found, using defaults');
  }
  const platformEnv = `.env.development.${process.platform === 'win32' ? 'windows' : process.platform === 'darwin' ? 'macos' : process.platform}`;
  if (loadEnvFile(platformEnv, { override: true })) {
    console.log(`[mobile-app] Loaded environment overrides from ${platformEnv}`);
  }
}

if (useLocalEndpoints) {
  syncDesktopDevEndpointsFromRootEnv({ useProductionEnv: useProdEnv });
  console.log('[mobile-app] Using explicit local API endpoint overrides.');
} else {
  applyProductionEndpointDefaults({ override: true });
  console.log(
    '[mobile-app] Using production-shaped API endpoints. Pass --local-endpoints only for local proxy tests.'
  );
}

if (useDevClient) {
  filteredArgs.push('--dev-client');
}

async function prepareDevClient() {
  // Check and build dev client for the target platform (dev-client mode only)
  if (useDevClient && targetAndroid) {
    // ── Android emulator flow ──
    console.log('[mobile-app] Targeting Android emulator...');

    // Ensure the correct JDK is selected (reads .java-version lock file)
    ensureJavaHome();

    // Ensure ANDROID_HOME is in the process env for Gradle/adb and PATH is updated.
    const androidHome = ensureAndroidSdkEnv();
    if (!androidHome) {
      console.error('[mobile-app] Android SDK not found. Install Android Studio + SDK first.');
      openAndroidStudio('SDK missing');
      process.exit(1);
    }

    if (skipBuild) {
      console.log('[mobile-app] --skip-build: Starting Metro immediately without booting Android.');
      console.log(
        '[mobile-app] Build Android manually with: cd packages/mobile-app && pnpm run android'
      );
      return;
    }

    const emulator = bootAndroidEmulatorIfNeeded();
    if (emulator) {
      console.log(`[mobile-app] Using emulator: ${emulator.name} (${emulator.id})`);
      const defaultPin = process.platform === 'win32' ? '9999' : '';
      const pin =
        process.env.AGLIT_ANDROID_UNLOCK_PIN || process.env.AGLIT_ANDROID_PIN || defaultPin;
      ensureAndroidPin(emulator.id, pin);
      unlockAndroidEmulator(emulator.id, pin);
      // Reverse the dev ports the mobile app and embedded webviews rely on.
      // 49219 is the desktop remote chat/app server, 49217 is the main API,
      // 5174/5173/6173 are local dev web servers, 8787/8788 are wrangler workers.
      setupAndroidReversePorts(emulator.id, [8081, 8787, 8788, 49217, 49219, 5174, 5173, 6173]);

      const isInstalled = isAndroidDevBuildInstalled(emulator.id);
      const nativeDepsChanged = hasNativeDepsChanged();

      if (!isInstalled) {
        console.log(`[mobile-app] App "${androidPackage}" not found on emulator.`);
        const built = await buildAndroidDev('not found');
        if (!built) {
          console.error('[mobile-app] Failed to build Android app. Exiting.');
          process.exit(1);
        }
        console.log('\n[mobile-app] Build complete! Starting Metro bundler...\n');
      } else if (nativeDepsChanged) {
        console.log('[mobile-app] Native dependencies changed since last build.');
        console.log('[mobile-app] Detected changes in package.json, app.json, or lockfile.');
        const built = await buildAndroidDev('outdated (native deps changed)');
        if (!built) {
          console.error('[mobile-app] Failed to rebuild Android app. Exiting.');
          process.exit(1);
        }
        console.log('\n[mobile-app] Rebuild complete! Starting Metro bundler...\n');
      } else {
        console.log('[mobile-app] Dev build found on emulator (native deps unchanged).');
      }
    }
  } else if (useDevClient && process.platform === 'darwin') {
    // ── iOS simulator flow (default on macOS) ──
    if (skipBuild) {
      console.log('[mobile-app] --skip-build: Starting Metro immediately without booting iOS.');
      console.log('[mobile-app] Build iOS manually with: cd packages/mobile-app && pnpm run ios');
      return;
    }

    const simulator = bootSimulatorIfNeeded();

    if (simulator) {
      console.log(`[mobile-app] Using simulator: ${simulator.name} (${simulator.udid})`);

      const isInstalled = isDevBuildInstalled(simulator.udid);
      const nativeDepsChanged = hasNativeDepsChanged();
      const needsNativeBuild = !skipBuild && (!isInstalled || nativeDepsChanged);

      if (!noMetro && needsNativeBuild && !metroStartedEarly) {
        console.log(
          '[mobile-app] Starting Metro bundler before native iOS rebuild so JS reload stays available sooner.'
        );
        await startExpo();
        metroStartedEarly = true;
      }

      if (!isInstalled) {
        console.log(`[mobile-app] App "${bundleId}" not found on simulator.`);
        const built = buildIosDev(simulator.name, 'not found');
        if (!built) {
          console.error('[mobile-app] Failed to build iOS app. Exiting.');
          process.exit(1);
        }
        console.log('\n[mobile-app] Build complete! Starting Metro bundler...\n');
      } else if (nativeDepsChanged) {
        console.log('[mobile-app] Native dependencies changed since last build.');
        console.log('[mobile-app] Detected changes in package.json, app.json, or lockfile.');
        const built = buildIosDev(simulator.name, 'outdated (native deps changed)');
        if (!built) {
          console.error('[mobile-app] Failed to rebuild iOS app. Exiting.');
          process.exit(1);
        }
        console.log('\n[mobile-app] Rebuild complete! Starting Metro bundler...\n');
      } else {
        console.log('[mobile-app] Dev build found on simulator (native deps unchanged).');
      }
    }
  }
}

function ensureAndroidPin(deviceId, pin) {
  const androidHome = resolveAndroidHome();
  const adbPath = getAdbPath(androidHome);
  const adb = adbPath ? `"${adbPath}"` : 'adb';
  const sanitizedPin = pin ? String(pin).replace(/[^0-9]/g, '') : '';

  if (!sanitizedPin) {
    return;
  }

  try {
    execSync(`${adb} -s "${deviceId}" shell locksettings set-pin "${sanitizedPin}"`, {
      stdio: 'ignore',
    });
    console.log('[mobile-app] Ensured emulator lockscreen PIN is set.');
  } catch {
    // If a PIN already exists or locksettings is unavailable, ignore.
  }
}

function unlockAndroidEmulator(deviceId, pin) {
  const androidHome = resolveAndroidHome();
  const adbPath = getAdbPath(androidHome);
  const adb = adbPath ? `"${adbPath}"` : 'adb';
  const sanitizedPin = pin ? String(pin).replace(/[^0-9]/g, '') : '';

  try {
    // Wake + open lock screen if present.
    execSync(`${adb} -s "${deviceId}" shell input keyevent 224`, { stdio: 'ignore' });
    execSync(`${adb} -s "${deviceId}" shell input keyevent 82`, { stdio: 'ignore' });
    execSync(`${adb} -s "${deviceId}" shell input swipe 300 1000 300 300`, {
      stdio: 'ignore',
    });
  } catch {}

  if (sanitizedPin) {
    try {
      execSync(`${adb} -s "${deviceId}" shell input text "${sanitizedPin}"`, {
        stdio: 'ignore',
      });
      execSync(`${adb} -s "${deviceId}" shell input keyevent 66`, { stdio: 'ignore' });
      console.log('[mobile-app] Submitted emulator PIN to unlock.');
    } catch {
      console.warn('[mobile-app] Failed to submit emulator PIN.');
    }
  }
}

function buildDevClientUrl(port, host) {
  const baseHost = host || 'localhost';
  return `${appScheme}://expo-development-client/?url=${encodeURIComponent(
    `http://${baseHost}:${port}`
  )}`;
}

function launchAndroidDevClient(deviceId, port, host) {
  const androidHome = resolveAndroidHome();
  const adbPath = getAdbPath(androidHome);
  const adb = adbPath ? `"${adbPath}"` : 'adb';
  const url = buildDevClientUrl(port, host);

  try {
    execSync(`${adb} -s "${deviceId}" shell am start -a android.intent.action.VIEW -d "${url}"`, {
      stdio: 'ignore',
    });
    return true;
  } catch (err) {
    console.warn('[mobile-app] Dev client deep-link failed, falling back to launcher.');
  }

  try {
    execSync(
      `${adb} -s "${deviceId}" shell monkey -p "${androidPackage}" -c android.intent.category.LAUNCHER 1`,
      { stdio: 'ignore' }
    );
    return true;
  } catch (err) {
    console.warn('[mobile-app] Dev client launch via launcher failed.');
  }

  return false;
}

async function startExpo() {
  const expoArgs = ['expo', 'start', ...filteredArgs];

  if (!filteredArgs.includes('--scheme') && appScheme) {
    expoArgs.push('--scheme', appScheme);
  }

  // Tell Expo which platform to auto-open (avoid on Android; we handle adb launch).
  if (targetAndroid && process.env.AGLIT_EXPO_FORCE_ANDROID_OPEN === '1') {
    expoArgs.push('--android');
  }

  const env = { ...process.env };
  env.EXPO_USE_DEV_CLIENT = useDevClient ? '1' : '0';

  if (targetAndroid) {
    // Ensure ANDROID_HOME is propagated to Metro/Expo
    const androidHome = resolveAndroidHome();
    if (androidHome) {
      env.ANDROID_HOME = androidHome;
      env.ANDROID_SDK_ROOT = androidHome;
    }
  } else if (useDevClient) {
    // Let Expo pick the currently booted simulator automatically.
    delete env.EXPO_IOS_DEVICE;
  } else if (env.EXPO_IOS_DEVICE && env.EXPO_IOS_DEVICE.trim() === '') {
    delete env.EXPO_IOS_DEVICE;
  }

  // Avoid interactive port prompts and Expo free-port scans in local dev.
  await configureMetroEndpoint(env, expoArgs, filteredArgs);

  if (process.platform === 'win32') {
    if (!process.env.AGLIT_EXPO_KEEP_CI) {
      delete env.CI;
    } else if (!env.CI) {
      env.CI = '1';
    }
  }

  const command = process.platform === 'win32' ? 'npx.cmd' : 'npx';
  const child = spawn(command, expoArgs, {
    cwd: projectRoot,
    stdio: 'inherit',
    env,
    shell: false,
  });

  const stopChild = signal => {
    if (child.exitCode !== null || child.killed) {
      return;
    }
    child.kill(signal);
  };

  process.once('SIGINT', () => {
    stopChild('SIGINT');
  });
  process.once('SIGTERM', () => {
    stopChild('SIGTERM');
  });

  if (targetAndroid) {
    const emulator = getRunningAndroidEmulator();
    if (emulator) {
      const port = Number.parseInt(env.EXPO_DEV_SERVER_PORT || env.RCT_METRO_PORT || '8081', 10);
      const host = env.EXPO_DEV_SERVER_HOST || 'localhost';
      setTimeout(() => {
        console.log('[mobile-app] Launching Android dev client...');
        launchAndroidDevClient(emulator.id, port, host);
      }, 5000);
    }
  }

  child.on('exit', code => {
    process.exit(code ?? 0);
  });
}

prepareDevClient()
  .then(() => {
    if (noMetro) {
      console.log('[mobile-app] --no-metro: emulator setup complete, skipping Metro.');
      console.log('[mobile-app] Metro is expected to run in the iOS pane.');
      return null;
    }
    if (metroStartedEarly) {
      console.log(
        '[mobile-app] Metro already started during native prep; skipping duplicate startup.'
      );
      return new Promise(() => {});
    }
    return startExpo();
  })
  .catch(error => {
    console.error('[mobile-app] Failed to start Expo:', error.message);
    process.exit(1);
  });
