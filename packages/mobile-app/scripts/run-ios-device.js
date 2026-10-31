#!/usr/bin/env node

/**
 * Orchestrates launching a local Metro server that is compatible with Expo Dev Client
 * before installing the native build onto a connected iOS device. Without a running
 * dev server the native binary will show a blank screen because no JavaScript bundle
 * is available to load. This script ensures the workflow stays in one command.
 */

const { spawn, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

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
  DOMAIN: 'EXPO_PUBLIC_DOMAIN',
  DOMAIN_IOS: 'EXPO_PUBLIC_DOMAIN_IOS',
  DOMAIN_ANDROID: 'EXPO_PUBLIC_DOMAIN_ANDROID',
  DOMAIN_MACOS: 'EXPO_PUBLIC_DOMAIN_MACOS',
  DOMAIN_WINDOWS: 'EXPO_PUBLIC_DOMAIN_WINDOWS',
  LOGO_URI: 'EXPO_PUBLIC_LOGO_URI',
  GOOGLE_OAUTH_REDIRECT_URI: 'EXPO_PUBLIC_GOOGLE_OAUTH_REDIRECT_URI',
  GOOGLE_OAUTH_REDIRECT_URI_IOS: 'EXPO_PUBLIC_GOOGLE_OAUTH_REDIRECT_URI_IOS',
  GOOGLE_WEB_CLIENT_ID: 'EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID',
  GOOGLE_LOGIN_WEB_CLIENT_ID: 'EXPO_PUBLIC_GOOGLE_LOGIN_WEB_CLIENT_ID',
  GOOGLE_IOS_CLIENT_ID: 'EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID',
  GOOGLE_LOGIN_IOS_CLIENT_ID: 'EXPO_PUBLIC_GOOGLE_LOGIN_IOS_CLIENT_ID',
  GOOGLE_ANDROID_CLIENT_ID: 'EXPO_PUBLIC_GOOGLE_ANDROID_CLIENT_ID',
  GOOGLE_LOGIN_ANDROID_CLIENT_ID: 'EXPO_PUBLIC_GOOGLE_LOGIN_ANDROID_CLIENT_ID',
  GOOGLE_STRICT_ANDROID_NATIVE_AUTH: 'EXPO_PUBLIC_GOOGLE_STRICT_ANDROID_NATIVE_AUTH',
  APPLE_OAUTH_REDIRECT_URI: 'EXPO_PUBLIC_APPLE_OAUTH_REDIRECT_URI',
  APPLE_OAUTH_REDIRECT_URI_IOS: 'EXPO_PUBLIC_APPLE_OAUTH_REDIRECT_URI_IOS',
  ENVIRONMENT: 'EXPO_PUBLIC_ENVIRONMENT',
};

function setEnvDefault(key, value) {
  if (!process.env[key] || process.env[key].trim().length === 0) {
    process.env[key] = value;
  }
}

function applyProductionEndpointDefaults() {
  const apiRootUrl = 'https://console.aglit.ai';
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

  Object.entries(endpointDefaults).forEach(([key, value]) => setEnvDefault(key, value));
}

/**
 * Load environment variables from a .env file
 * Maps short names to EXPO_PUBLIC_ prefixed versions
 */
function loadEnvFile(envFileName) {
  const envPath = path.join(__dirname, '..', envFileName);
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

// Always load production environment for device builds
if (loadEnvFile('.env.production')) {
  console.log('[mobile-app] Loaded environment from .env.production');
} else {
  applyProductionEndpointDefaults();
  console.warn(
    '[mobile-app] Warning: .env.production not found, using production public endpoint defaults'
  );
}
if (loadEnvFile('.env.local')) {
  console.log('[mobile-app] Loaded local device-build secrets from .env.local');
}

const createSymlinkIfNeeded = (target, source) => {
  try {
    if (fs.existsSync(target)) {
      const stat = fs.lstatSync(target);
      if (stat.isSymbolicLink()) {
        return;
      }
      if (stat.isDirectory()) {
        const entries = fs.readdirSync(target);
        if (entries.length === 0) {
          fs.rmSync(target, { recursive: true, force: true });
        } else {
          return;
        }
      } else {
        return;
      }
    }
    if (!fs.existsSync(source)) {
      return;
    }
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.symlinkSync(source, target, 'dir');
  } catch (error) {
    console.warn(`[mobile-app] Failed to create symlink ${target} -> ${source}:`, error);
  }
};

const WORKSPACE_ROOT = path.resolve(__dirname, '..');
const ROOT_DIR = path.resolve(WORKSPACE_ROOT, '..', '..');
const HOST_IOS_DEVICE_CLIENT_PATH = path.join(
  ROOT_DIR,
  'packages',
  'desktop-app',
  'scripts',
  'iphone',
  'host-ios-device-client.js'
);
const DEFAULT_MANAGED_DEVICE_ID = '6274c588cc041450';

function readManagedHostIosBridgeUrl() {
  const managedDeviceId = (
    process.env.AGLIT_MANAGED_DEVICE_ID ||
    process.env.AGLIT_DEVICE_ID ||
    DEFAULT_MANAGED_DEVICE_ID
  ).trim();
  const registryPath =
    process.env.AGLIT_MANAGED_DEVICE_REGISTRY_PATH ||
    path.join(ROOT_DIR, 'packages', 'public-api', 'src', 'worker', 'managed-device-registry.json');
  try {
    const registry = JSON.parse(fs.readFileSync(registryPath, 'utf8'));
    const device = Array.isArray(registry)
      ? registry.find(entry => entry?.deviceId === managedDeviceId)
      : null;
    const bridgeUrl = device?.iosDevices?.find(
      entry => typeof entry?.bridgeUrl === 'string' && entry.bridgeUrl.trim()
    )?.bridgeUrl;
    return typeof bridgeUrl === 'string' ? bridgeUrl.trim().replace(/\/$/, '') : null;
  } catch {
    return null;
  }
}
const {
  deviceName,
  deviceUdid,
  listPhysicalIosDevices,
  selectPhysicalIosDevice,
} = require('./ios-physical-device-safety');

createSymlinkIfNeeded(
  path.join(WORKSPACE_ROOT, 'node_modules', 'react-native'),
  path.join(ROOT_DIR, 'node_modules', 'react-native')
);

createSymlinkIfNeeded(
  path.join(WORKSPACE_ROOT, 'node_modules', '@react-native'),
  path.join(ROOT_DIR, 'node_modules', '@react-native')
);

createSymlinkIfNeeded(
  path.join(WORKSPACE_ROOT, 'node_modules', 'expo-file-system'),
  path.join(ROOT_DIR, 'node_modules', 'expo-file-system')
);

const NODE_VERSION = process.versions.node;
const NODE_MAJOR = Number(NODE_VERSION.split('.')[0] ?? NaN);
const NODE_MIN = 18;
const NODE_MAX_EXCLUSIVE = 21;
const SKIP_NODE_VERSION_CHECK = process.env.AGLIT_SKIP_IOS_DEVICE_NODE_VERSION_CHECK === '1';

if (
  !SKIP_NODE_VERSION_CHECK &&
  process.env.AGLIT_IOS_LAUNCH_ONLY !== '1' &&
  (!Number.isFinite(NODE_MAJOR) || NODE_MAJOR < NODE_MIN || NODE_MAJOR >= NODE_MAX_EXCLUSIVE)
) {
  console.error(
    `[mobile-app] Unsupported Node version detected (${NODE_VERSION}). Please run ` +
      '`nvm use` (the workspace pins Node 20.20.2) before running `pnpm run ios:device`.'
  );
  process.exit(1);
}

const METRO_STATUS_ENDPOINT =
  process.env.EXPO_PACKAGER_STATUS_URL ?? 'http://127.0.0.1:8081/status';
const SHOULD_SKIP_SERVER = process.env.EXPO_SKIP_AUTO_DEV_SERVER === '1';
const HOST_TYPE = process.env.EXPO_DEV_SERVER_HOST ?? 'localhost';
const EXPLICIT_DEVICE = process.env.EXPO_IOS_DEVICE ?? process.env.EXPO_DEVICE ?? null;
const HOST_IOS_BRIDGE_URL =
  process.env.AGLIT_HOST_IOS_DEVICE_BRIDGE_URL || readManagedHostIosBridgeUrl();
const IOS_BUILD_CONFIGURATION =
  process.env.AGLIT_IOS_BUILD_CONFIGURATION ||
  (process.env.AGLIT_IOS_EMBEDDED_BUNDLE === '1' ? 'Release' : 'Debug');
const IOS_EMBEDDED_BUNDLE =
  process.env.AGLIT_IOS_EMBEDDED_BUNDLE === '1' || IOS_BUILD_CONFIGURATION === 'Release';
const IOS_BUILD_RESOURCE_MODE = process.env.AGLIT_IOS_BUILD_RESOURCE_MODE || 'conservative';
const SHOULD_CAP_IOS_BUILD_RESOURCES = IOS_BUILD_RESOURCE_MODE !== 'unrestricted';
const DEFAULT_XCODEBUILD_JOBS = SHOULD_CAP_IOS_BUILD_RESOURCES ? '1' : '2';
const DEFAULT_BUNDLER_WORKERS = SHOULD_CAP_IOS_BUILD_RESOURCES ? '1' : '';
const XCODEBUILD_JOBS = process.env.AGLIT_XCODEBUILD_JOBS || DEFAULT_XCODEBUILD_JOBS;
const XCODEBUILD_INTERRUPT_RETRIES = Math.max(
  0,
  Number.parseInt(process.env.AGLIT_XCODEBUILD_INTERRUPT_RETRIES || '1', 10) || 0
);
const RAW_IOS_BUILD_NICE =
  process.env.AGLIT_IOS_BUILD_NICE || (SHOULD_CAP_IOS_BUILD_RESOURCES ? '18' : '');
const IOS_BUILD_NICE = /^-?\d+$/.test(RAW_IOS_BUILD_NICE) ? RAW_IOS_BUILD_NICE : '';
const XCODEBUILD_QUIET = process.env.AGLIT_XCODEBUILD_QUIET === '1';
const IOS_APP_PATH = process.env.AGLIT_IOS_APP_PATH || '';
const IOS_LAUNCH_ONLY = process.env.AGLIT_IOS_LAUNCH_ONLY === '1';
const ALLOW_VM_XCODEBUILD_FOR_HOST_BRIDGE = process.env.AGLIT_IOS_ALLOW_VM_XCODEBUILD === '1';
const HOST_IOS_METRO_PROXY_DISABLED = process.env.AGLIT_HOST_IOS_METRO_PROXY_DISABLED === '1';
const HOST_IOS_METRO_PROXY_PORT = process.env.AGLIT_HOST_IOS_METRO_PROXY_PORT || '';
const DEFAULT_HOST_IOS_METRO_PROXY_PORTS = [
  '8081',
  '18081',
  '18082',
  '18083',
  '28081',
  '28082',
  '28083',
  '28084',
  '28085',
];
const HOST_IOS_METRO_PROXY_BIND = process.env.AGLIT_HOST_IOS_METRO_PROXY_BIND || '';
const HOST_IOS_METRO_PROXY_ADVERTISE_HOST =
  process.env.AGLIT_HOST_IOS_METRO_PROXY_ADVERTISE_HOST || '';
const EXPLICIT_DEV_CLIENT_SERVER_URL = process.env.AGLIT_IOS_DEV_CLIENT_SERVER_URL || '';
const DEFAULT_IOS_CODE_SIGN_KEYCHAIN = path.join(
  os.homedir(),
  'Library',
  'Keychains',
  'aglit-signing.keychain-db'
);
const IOS_CODE_SIGN_KEYCHAIN = resolveHomePath(
  process.env.AGLIT_IOS_CODE_SIGN_KEYCHAIN || DEFAULT_IOS_CODE_SIGN_KEYCHAIN
);
const IOS_RESTRICT_CODE_SIGN_KEYCHAIN = process.env.AGLIT_IOS_RESTRICT_CODE_SIGN_KEYCHAIN !== '0';
const BUILD_LOG_DIR = process.env.AGLIT_IOS_BUILD_LOG_DIR
  ? path.resolve(process.env.AGLIT_IOS_BUILD_LOG_DIR) : path.join(ROOT_DIR, '.build-logs');
const IOS_DERIVED_DATA_PATH = process.env.AGLIT_IOS_DERIVED_DATA_PATH
  ? path.resolve(process.env.AGLIT_IOS_DERIVED_DATA_PATH) : null;
const GENERATED_DEV_SERVER_PATH = path.join(
  WORKSPACE_ROOT,
  'ios',
  'AglitAI',
  'AglitAIDevServer.generated.swift'
);
const XCODE_ENV_UPDATES_PATH = path.join(WORKSPACE_ROOT, 'ios', '.xcode.env.updates');

function describeSpawnFailure(command, result) {
  const status = result.status ?? 'null';
  const signal = result.signal || 'none';
  const error = result.error?.message ? ` error=${result.error.message}` : '';
  return `${command} failed (status=${status} signal=${signal}${error})`;
}

function assertBuiltApp(appPath) {
  if (!fs.existsSync(appPath)) {
    throw new Error(`Built app not found at ${appPath}`);
  }

  const infoPlistPath = path.join(appPath, 'Info.plist');
  if (!fs.existsSync(infoPlistPath)) {
    throw new Error(`Built app is incomplete: missing ${infoPlistPath}`);
  }

  const plistEnvironment = spawnSync(
    'plutil',
    ['-extract', 'AglitAPNsEnvironment', 'raw', infoPlistPath],
    { encoding: 'utf8' }
  ).stdout?.trim();
  const codeSignResult = spawnSync('codesign', ['-d', '--entitlements', ':-', appPath], {
    encoding: 'utf8',
  });
  const signedEntitlements = `${codeSignResult.stdout || ''}\n${codeSignResult.stderr || ''}`;
  const entitlementEnvironment = signedEntitlements.match(
    /<key>aps-environment<\/key>\s*<string>(development|production)<\/string>/
  )?.[1];
  if (!plistEnvironment || !entitlementEnvironment) {
    throw new Error('Built app is missing its APNs environment metadata or signed entitlement');
  }
  if (plistEnvironment !== entitlementEnvironment) {
    throw new Error(
      `Built app APNs environment mismatch: plist=${plistEnvironment} entitlement=${entitlementEnvironment}`
    );
  }
}

function resolveHomePath(value) {
  if (!value) {
    return value;
  }
  if (value === '~') {
    return os.homedir();
  }
  if (value.startsWith('~/')) {
    return path.join(os.homedir(), value.slice(2));
  }
  return value;
}

function resolveCodeSignKeychainPassword(keychainPath) {
  const explicitPassword = (process.env.AGLIT_IOS_CODE_SIGN_KEYCHAIN_PASSWORD || '').trim();
  if (explicitPassword) {
    return explicitPassword;
  }

  const fallbackPassword = (
    process.env.KEYCHAIN_PASSWORD ||
    process.env.ADMIN_PASSWORD ||
    ''
  ).trim();
  if (fallbackPassword) {
    return fallbackPassword;
  }

  const keychainName = path.basename(keychainPath || '');
  return keychainName === 'aglit-signing.keychain-db' || keychainName === 'login.keychain-db'
    ? 'admin'
    : null;
}

function runSecurity(args, options = {}) {
  return spawnSync('security', args, {
    encoding: 'utf8',
    stdio: options.silent ? ['ignore', 'pipe', 'pipe'] : 'inherit',
  });
}

function listUserKeychains() {
  const result = runSecurity(['list-keychains', '-d', 'user'], { silent: true });
  if (result.status !== 0) {
    return [];
  }
  return result.stdout
    .split(/\r?\n/)
    .map(line => line.trim().replace(/^"|"$/g, ''))
    .filter(Boolean);
}

function restoreUserKeychains(keychains) {
  if (!keychains.length) {
    return;
  }
  const result = runSecurity(['list-keychains', '-d', 'user', '-s', ...keychains], {
    silent: true,
  });
  if (result.status !== 0) {
    console.warn('[mobile-app] Failed to restore user keychain search list.');
  }
}

function unlockCodeSignKeychain(keychainPath) {
  if (!keychainPath || !fs.existsSync(keychainPath)) {
    return false;
  }

  const password = resolveCodeSignKeychainPassword(keychainPath);
  if (!password) {
    console.warn('[mobile-app] No signing keychain password configured; assuming it is unlocked.');
    return true;
  }

  const unlockResult = runSecurity(['unlock-keychain', '-p', password, keychainPath], {
    silent: true,
  });
  if (unlockResult.status !== 0) {
    throw new Error(`Could not unlock iOS signing keychain: ${keychainPath}`);
  }

  runSecurity(
    [
      'set-key-partition-list',
      '-S',
      'apple-tool:,apple:,codesign:',
      '-s',
      '-k',
      password,
      keychainPath,
    ],
    { silent: true }
  );
  return true;
}

function createXcodeBuildEnv() {
  const bundlerWorkers = process.env.AGLIT_METRO_MAX_WORKERS || DEFAULT_BUNDLER_WORKERS;
  const workerEnv = bundlerWorkers
    ? {
        AGLIT_METRO_MAX_WORKERS: bundlerWorkers,
        EXPO_MAX_WORKERS: process.env.EXPO_MAX_WORKERS || bundlerWorkers,
        JEST_WORKER_MAX_WORKERS: process.env.JEST_WORKER_MAX_WORKERS || bundlerWorkers,
        MAX_WORKERS: process.env.MAX_WORKERS || bundlerWorkers,
      }
    : {};

  return {
    ...process.env,
    ...workerEnv,
    IDEBuildOperationMaxNumberOfConcurrentCompileTasks:
      process.env.IDEBuildOperationMaxNumberOfConcurrentCompileTasks || XCODEBUILD_JOBS,
    SWIFT_MAXIMUM_COMPILE_JOBS: process.env.SWIFT_MAXIMUM_COMPILE_JOBS || XCODEBUILD_JOBS,
    COMPILER_INDEX_STORE_ENABLE: process.env.COMPILER_INDEX_STORE_ENABLE || 'NO',
    CLANG_INDEX_STORE_ENABLE: process.env.CLANG_INDEX_STORE_ENABLE || 'NO',
  };
}

function createLowPrioritySpawn(command, args) {
  if (process.platform !== 'darwin' || !IOS_BUILD_NICE) {
    return { command, args };
  }
  return {
    command: 'nice',
    args: ['-n', IOS_BUILD_NICE, command, ...args],
  };
}

function spawnSyncLowPriority(command, args, options) {
  const spawnSpec = createLowPrioritySpawn(command, args);
  return spawnSync(spawnSpec.command, spawnSpec.args, options);
}

function createTimestamp() {
  return new Date().toISOString().replace(/[-:]/g, '').replace(/\..+$/, '').replace('T', '-');
}

function createXcodeBuildArtifacts(label) {
  fs.mkdirSync(BUILD_LOG_DIR, { recursive: true });
  const stamp = createTimestamp();
  return {
    logPath: path.join(BUILD_LOG_DIR, `${label}-${stamp}.log`),
    resultBundlePath: path.join(BUILD_LOG_DIR, `${label}-${stamp}.xcresult`),
  };
}

function buildWithHostCodeSigning(buildArgs, options) {
  buildArgs.push(...require('../../../scripts/mobile/device-native-inputs.cjs').prepareDeviceNativeInputs(ROOT_DIR));
  if (['1', 'true'].includes(process.env.AGLIT_IOS_USE_ASC_XCODEBUILD_AUTH)) {
    const clean = value => value?.trim().replace(/^"+|"+$/g, '');
    const keyId = clean(process.env.APP_STORE_CONNECT_KEY_ID || process.env.ASC_KEY_ID || process.env.APP_STORE_CONNECT_API_KEY_ID);
    const issuerId = clean(process.env.APP_STORE_CONNECT_ISSUER_ID || process.env.ASC_ISSUER_ID || process.env.APP_STORE_CONNECT_API_ISSUER_ID);
    const configuredPath = clean(process.env.APP_STORE_CONNECT_KEY_PATH || process.env.ASC_KEY_PATH || process.env.APP_STORE_CONNECT_API_KEY_PATH);
    if (!keyId || !issuerId || !configuredPath) throw new Error('Configured App Store Connect authentication is incomplete');
    const keyPath = path.resolve(WORKSPACE_ROOT, configuredPath);
    if (!fs.existsSync(keyPath)) throw new Error('Configured App Store Connect signing key is unavailable');
    buildArgs.push('-authenticationKeyPath', keyPath, '-authenticationKeyID', keyId, '-authenticationKeyIssuerID', issuerId);
  }
  const keychainPath = IOS_CODE_SIGN_KEYCHAIN;
  const canUseKeychain = unlockCodeSignKeychain(keychainPath);
  const originalKeychains = listUserKeychains();
  const artifactLabel = options.artifactLabel || 'xcodebuild-host-device';

  if (canUseKeychain) {
    buildArgs.push(
      'CODE_SIGN_IDENTITY=Apple Development',
      `DEVELOPMENT_TEAM=${process.env.APPLE_TEAM_ID || 'JXF6MR68Q8'}`,
      'APS_ENVIRONMENT=development',
      `OTHER_CODE_SIGN_FLAGS=--keychain ${keychainPath}`
    );
  }

  try {
    if (canUseKeychain && IOS_RESTRICT_CODE_SIGN_KEYCHAIN) {
      const restrictResult = runSecurity(['list-keychains', '-d', 'user', '-s', keychainPath], {
        silent: true,
      });
      if (restrictResult.status === 0) {
        console.log(`[mobile-app] Restricted Xcode signing search to ${keychainPath}.`);
      } else {
        console.warn('[mobile-app] Failed to restrict Xcode signing keychain search list.');
      }
    }

    for (let attempt = 0; attempt <= XCODEBUILD_INTERRUPT_RETRIES; attempt += 1) {
      const attemptLabel = attempt === 0 ? artifactLabel : `${artifactLabel}-resume-${attempt}`;
      const artifacts = createXcodeBuildArtifacts(attemptLabel);
      const finalBuildArgs = [...buildArgs, '-resultBundlePath', artifacts.resultBundlePath];
      console.log(`[mobile-app] xcodebuild log: ${artifacts.logPath}`);
      console.log(`[mobile-app] xcodebuild result bundle: ${artifacts.resultBundlePath}`);
      const logFd = fs.openSync(artifacts.logPath, 'w');
      let buildResult;
      try {
        const spawnSpec = createLowPrioritySpawn('xcodebuild', finalBuildArgs);
        buildResult = spawnSync(spawnSpec.command, spawnSpec.args, {
          cwd: options.cwd,
          stdio: ['ignore', logFd, logFd],
          env: createXcodeBuildEnv(),
        });
      } finally {
        fs.closeSync(logFd);
      }

      buildResult.xcodeLogPath = artifacts.logPath;
      buildResult.xcodeResultBundlePath = artifacts.resultBundlePath;
      const buildLog = fs.readFileSync(artifacts.logPath, 'utf8');
      const wasInterrupted = buildLog.includes('** BUILD INTERRUPTED **');
      if (!wasInterrupted) {
        return buildResult;
      }

      buildResult.status = buildResult.status || 130;
      if (attempt >= XCODEBUILD_INTERRUPT_RETRIES) {
        return buildResult;
      }
      console.warn(
        `[mobile-app] xcodebuild was interrupted; resuming from existing derived data ` +
          `(attempt ${attempt + 2}/${XCODEBUILD_INTERRUPT_RETRIES + 1}).`
      );
    }

    throw new Error('Unreachable xcodebuild retry state');
  } finally {
    restoreUserKeychains(originalKeychains);
  }
}

let metroProcess = null;
let metroStartedExternally = false;
let hostBridgeDevClientServerUrl = null;

const delay = ms =>
  new Promise(resolve => {
    setTimeout(resolve, ms);
  });

async function fetchWithTimeout(url, timeoutMs) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { signal: controller.signal });
  } finally {
    clearTimeout(timeout);
  }
}

async function isMetroRunning() {
  return require('./metro-endpoint').isProjectMetroRunning(METRO_STATUS_ENDPOINT, WORKSPACE_ROOT);
}

async function ensureMetro() {
  if (SHOULD_SKIP_SERVER) {
    console.warn('[mobile-app] Skipping Metro bootstrap (EXPO_SKIP_AUTO_DEV_SERVER=1).');
    return;
  }

  if (await isMetroRunning()) {
    metroStartedExternally = true;
    console.log('[mobile-app] Reusing existing Metro server.');
    return;
  }

  console.log(
    `[mobile-app] Starting Expo dev server (Metro) for connected devices using host "${HOST_TYPE}"…`
  );
  const expoArgs = [
    path.join(__dirname, 'start-expo.js'),
    '--skip-build',
    '--dev-client',
    '--host',
    HOST_TYPE,
    '--port',
    getMetroPort(),
  ];
  const metroSpawnSpec = createLowPrioritySpawn(process.execPath, expoArgs);
  metroProcess = spawn(metroSpawnSpec.command, metroSpawnSpec.args, {
    cwd: WORKSPACE_ROOT,
    stdio: 'inherit',
    env: {
      ...process.env,
      ...createXcodeBuildEnv(),
      EXPO_USE_DEV_CLIENT: '1',
      EXPO_NO_METRO_WORKSPACE_ROOT: '1',
    },
  });

  metroProcess.on('exit', async (code, signal) => {
    if (code === 0 && (await isMetroRunning())) {
      metroStartedExternally = true;
      return;
    }
    if (!metroStartedExternally) {
      const reason = signal ? `${signal}` : `${code ?? 0}`;
      console.warn(`[mobile-app] Metro server exited (${reason}).`);
      process.exit(code ?? 1);
    }
  });

  let attempts = 0;
  const maxAttempts = 60;
  while (!(await isMetroRunning())) {
    attempts += 1;
    if (attempts >= maxAttempts) {
      throw new Error('Timed out waiting for Metro to start.');
    }
    await delay(1000);
    if (metroProcess.exitCode !== null) {
      throw new Error('Expo dev server exited before becoming ready.');
    }
  }

  console.log('[mobile-app] Metro is ready. Ensure your device can reach the host shown above.');
}

function getMetroPort() {
  try {
    return new URL(METRO_STATUS_ENDPOINT).port || '8081';
  } catch {
    return '8081';
  }
}

function getExpoTunnelHost(port) {
  const settingsPath = path.join(WORKSPACE_ROOT, '.expo', 'settings.json');
  let randomness = '';
  try {
    const settings = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
    randomness = String(settings.urlRandomness || '')
      .trim()
      .toLowerCase();
  } catch {}

  if (!randomness) {
    return null;
  }

  let owner = 'aglit-ai';
  try {
    const appConfig = JSON.parse(fs.readFileSync(path.join(WORKSPACE_ROOT, 'app.json'), 'utf8'));
    owner = String(
      appConfig?.expo?.extra?.proxy?.projectNameForProxy?.split('/')?.[0] ||
        appConfig?.expo?.owner ||
        owner
    )
      .trim()
      .toLowerCase();
  } catch {}

  return `${randomness}-${owner}-${port}.exp.direct`;
}

function buildDevClientServerUrl() {
  const withDevClientDefaults = url => {
    let prepared = appendDevClientQueryParam(url, 'disableOnboarding', '1');
    prepared = appendDevClientQueryParam(prepared, 'lazy', 'false');
    return prepared;
  };

  if (EXPLICIT_DEV_CLIENT_SERVER_URL) {
    return withDevClientDefaults(EXPLICIT_DEV_CLIENT_SERVER_URL);
  }

  if (hostBridgeDevClientServerUrl) {
    const directBundleUrl = new URL(hostBridgeDevClientServerUrl);
    directBundleUrl.pathname = '/.expo/.virtual-metro-entry.bundle';
    directBundleUrl.searchParams.set('platform', 'ios');
    directBundleUrl.searchParams.set('dev', 'true');
    directBundleUrl.searchParams.set('hot', 'false');
    directBundleUrl.searchParams.set('transform.engine', 'hermes');
    directBundleUrl.searchParams.set('transform.bytecode', '1');
    directBundleUrl.searchParams.set('transform.routerRoot', 'app');
    directBundleUrl.searchParams.set('unstable_transformProfile', 'hermes-stable');
    return withDevClientDefaults(directBundleUrl.toString());
  }

  const port = getMetroPort();
  if (HOST_TYPE === 'tunnel') {
    const tunnelHost = getExpoTunnelHost(port);
    return withDevClientDefaults(tunnelHost ? `https://${tunnelHost}` : `http://localhost:${port}`);
  }

  if (HOST_TYPE === 'localhost') {
    return withDevClientDefaults(`http://localhost:${port}`);
  }

  return withDevClientDefaults(`http://${HOST_TYPE}:${port}`);
}

function appendDevClientQueryParam(url, key, value) {
  try {
    const parsed = new URL(url);
    parsed.searchParams.set(key, value);
    return parsed.toString();
  } catch {
    return url;
  }
}

function getHostOnlyIPv4Address() {
  for (const entries of Object.values(os.networkInterfaces())) {
    for (const entry of entries || []) {
      if (entry.family === 'IPv4' && !entry.internal && entry.address.startsWith('192.168.64.')) {
        return entry.address;
      }
    }
  }
  return null;
}

function getBridgeAdjacentIPv4Address() {
  if (!HOST_IOS_BRIDGE_URL) {
    return null;
  }
  let bridgeHost = '';
  try {
    bridgeHost = new URL(HOST_IOS_BRIDGE_URL).hostname;
  } catch {
    return null;
  }
  const bridgeParts = bridgeHost.split('.');
  if (bridgeParts.length !== 4 || bridgeParts.some(part => !/^\d+$/.test(part))) {
    return null;
  }
  const bridgeSubnet = bridgeParts.slice(0, 3).join('.');
  for (const entries of Object.values(os.networkInterfaces())) {
    for (const entry of entries || []) {
      if (
        entry.family === 'IPv4' &&
        !entry.internal &&
        entry.address.startsWith(`${bridgeSubnet}.`) &&
        entry.address !== bridgeHost
      ) {
        return entry.address;
      }
    }
  }
  return null;
}

function getTailscaleIPv4Address() {
  try {
    const result = spawnSync('tailscale', ['ip', '-4'], { encoding: 'utf8' });
    if (result.status !== 0) {
      return null;
    }
    return (
      result.stdout
        .split(/\r?\n/)
        .map(line => line.trim())
        .find(line => /^100\.\d+\.\d+\.\d+$/.test(line)) || null
    );
  } catch {
    return null;
  }
}

async function validateHostBridgeMetroProxy(url) {
  try {
    const response = await fetchWithTimeout(`${url.replace(/\/$/, '')}/status`, 3000);
    const text = await response.text();
    return response.ok && text.includes('packager-status:running');
  } catch {
    return false;
  }
}

async function startHostBridgeMetroProxy(udid) {
  if (!HOST_IOS_BRIDGE_URL || HOST_IOS_METRO_PROXY_DISABLED) {
    return null;
  }

  const explicitTargetHost = process.env.AGLIT_HOST_IOS_METRO_PROXY_TARGET_HOST || '';
  const targetHosts = [
    explicitTargetHost,
    getTailscaleIPv4Address(),
    getBridgeAdjacentIPv4Address(),
    getHostOnlyIPv4Address(),
  ].filter((value, index, values) => value && values.indexOf(value) === index);
  if (targetHosts.length === 0) {
    console.warn(
      '[mobile-app] Could not determine a VM address for host iOS Metro proxy; falling back to default dev-client URL.'
    );
    return null;
  }

  const targetPort = getMetroPort();
  const candidateListenPorts = HOST_IOS_METRO_PROXY_PORT
    ? [HOST_IOS_METRO_PROXY_PORT]
    : DEFAULT_HOST_IOS_METRO_PROXY_PORTS;
  let lastError = null;

  for (const targetHost of targetHosts) {
    for (const listenPort of candidateListenPorts) {
      const payload = {
        targetHost,
        targetPort,
        listenPort,
        udid,
        ...(HOST_IOS_METRO_PROXY_BIND ? { listenHost: HOST_IOS_METRO_PROXY_BIND } : {}),
        ...(HOST_IOS_METRO_PROXY_ADVERTISE_HOST
          ? { advertisedHost: HOST_IOS_METRO_PROXY_ADVERTISE_HOST }
          : {}),
      };

      try {
        const response = await fetch(
          `${HOST_IOS_BRIDGE_URL.replace(/\/$/, '')}/metro-proxy/start`,
          {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(payload),
          }
        );
        const body = await response.json().catch(() => null);
        if (!response.ok || body?.ok === false || !body?.url) {
          throw new Error(body?.error || response.statusText || 'host bridge Metro proxy failed');
        }
        if (body.validated !== true && !(await validateHostBridgeMetroProxy(body.url))) {
          throw new Error(`host bridge Metro proxy did not pass /status validation at ${body.url}`);
        }
        hostBridgeDevClientServerUrl = body.url;
        console.log(
          `[mobile-app] Host iOS Metro proxy ready (${body.transport || 'network'}): ${body.url} -> http://${targetHost}:${targetPort}`
        );
        return body;
      } catch (error) {
        lastError = error;
        const message = error instanceof Error ? error.message : String(error);
        if (HOST_IOS_METRO_PROXY_PORT || !message.includes('EADDRINUSE')) {
          break;
        }
        console.warn(
          `[mobile-app] Host iOS Metro proxy port ${listenPort} is busy; trying another port.`
        );
      }
    }
  }

  console.warn(
    `[mobile-app] Failed to start host iOS Metro proxy (${lastError?.message || lastError}); falling back to default dev-client URL.`
  );
  return null;
}

function swiftStringLiteral(value) {
  return JSON.stringify(String(value))
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

function writeGeneratedDevServerURL(url) {
  fs.writeFileSync(
    GENERATED_DEV_SERVER_PATH,
    `let AglitAIDevServerURLString: String? = ${url ? swiftStringLiteral(url) : 'nil'}\n`,
    'utf8'
  );
}

function withTemporaryXcodeEnvUpdates(contents, callback) {
  const hadExistingFile = fs.existsSync(XCODE_ENV_UPDATES_PATH);
  const existingContents = hadExistingFile ? fs.readFileSync(XCODE_ENV_UPDATES_PATH, 'utf8') : null;
  if (contents) {
    fs.writeFileSync(XCODE_ENV_UPDATES_PATH, contents, 'utf8');
  }
  try {
    return callback();
  } finally {
    if (hadExistingFile) {
      fs.writeFileSync(XCODE_ENV_UPDATES_PATH, existingContents, 'utf8');
    } else {
      fs.rmSync(XCODE_ENV_UPDATES_PATH, { force: true });
    }
  }
}

async function resolveTargetDevice() {
  try {
    const tmpPath = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-devicectl-'));
    const jsonPath = path.join(tmpPath, 'devices.json');
    const result = spawnSync('xcrun', ['devicectl', 'list', 'devices', '--json-output', jsonPath], {
      stdio: 'ignore',
    });
    if (result.status === 0 && fs.existsSync(jsonPath)) {
      const data = JSON.parse(fs.readFileSync(jsonPath, 'utf8'));
      const devices = data?.result?.devices ?? [];
      const iosDevices = listPhysicalIosDevices(devices);

      fs.rmSync(tmpPath, { recursive: true, force: true });

      if (EXPLICIT_DEVICE) {
        const device = selectPhysicalIosDevice(devices, EXPLICIT_DEVICE);
        const udid = deviceUdid(device);
        const name = deviceName(device);
        console.log(`[mobile-app] Targeting connected physical iPhone ${name} (${udid}).`);
        return `id=${udid}`;
      }

      if (iosDevices.length === 0) {
        console.log('[mobile-app] No connected iOS devices found.');
        return null;
      } else if (iosDevices.length === 1) {
        const device = iosDevices[0];
        const udid = deviceUdid(device);
        const name = deviceName(device);
        console.log(`[mobile-app] Found 1 iOS device: ${name} (${udid})`);
        if (udid) {
          console.log(`[mobile-app] Targeting iOS device ${name ?? 'unknown'} (${udid}).`);
          return `id=${udid}`;
        }
        if (name) {
          console.log(`[mobile-app] Targeting iOS device ${name}.`);
          return `name=${name}`;
        }
      } else {
        // Multiple devices connected - prompt user to select
        console.log(`[mobile-app] Found ${iosDevices.length} iOS devices:`);
        iosDevices.forEach((device, index) => {
          const name = deviceName(device);
          const udid = deviceUdid(device);
          console.log(`  ${index + 1}. ${name} (${udid})`);
        });

        const readline = require('readline');
        const rl = readline.createInterface({
          input: process.stdin,
          output: process.stdout,
        });

        return new Promise(resolve => {
          rl.question(`[mobile-app] Select device (1-${iosDevices.length}): `, answer => {
            rl.close();
            const index = parseInt(answer) - 1;
            if (index >= 0 && index < iosDevices.length) {
              const device = iosDevices[index];
              const udid = deviceUdid(device);
              const name = deviceName(device);
              console.log(`[mobile-app] Targeting iOS device ${name ?? 'unknown'} (${udid}).`);
              resolve(`id=${udid}`);
            } else {
              console.log('[mobile-app] Invalid selection. Exiting.');
              process.exit(1);
            }
          });
        });
      }
    }
    fs.rmSync(tmpPath, { recursive: true, force: true });
  } catch (error) {
    console.warn('[mobile-app] Failed to auto-detect connected iOS device:', error);
  }

  return null;
}

async function resolveHostBridgeDevice() {
  if (!HOST_IOS_BRIDGE_URL) {
    return null;
  }
  const result = spawnSync(process.execPath, [HOST_IOS_DEVICE_CLIENT_PATH, 'devices'], {
    cwd: WORKSPACE_ROOT,
    encoding: 'utf8',
    env: process.env,
  });
  if (result.status !== 0) {
    throw new Error(
      result.stderr.trim() || result.stdout.trim() || 'Failed to list host bridge iOS devices'
    );
  }
  const payload = JSON.parse(result.stdout);
  const devices = Array.isArray(payload.devices) ? payload.devices : [];
  if (devices.length === 0) {
    throw new Error('No iPhone devices were returned by the host bridge.');
  }
  const requested = EXPLICIT_DEVICE?.trim();
  if (requested) {
    const normalized = requested.replace(/^id=/, '').replace(/^name=/, '');
    const match = devices.find(
      device => device.udid === normalized || String(device.name || '') === normalized
    );
    if (match?.udid) {
      return match;
    }
    throw new Error(`Host bridge did not return requested iPhone: ${requested}`);
  }
  if (devices.length > 1) {
    const names = devices.map(device => `${device.name || 'iPhone'} (${device.udid})`).join(', ');
    throw new Error(
      `Multiple host bridge iPhones are connected; set EXPO_IOS_DEVICE. Found: ${names}`
    );
  }
  return devices[0];
}

function buildForHostBridge() {
  console.log('[mobile-app] Building native app for physical iPhone via host bridge...');
  const initialUrl = IOS_EMBEDDED_BUNDLE ? null : buildDevClientServerUrl();
  writeGeneratedDevServerURL(initialUrl);
  const derivedDataPath = IOS_DERIVED_DATA_PATH || path.join(WORKSPACE_ROOT, 'ios', 'build-host-device');
  const sdkTargets = process.env.AGLIT_IOS_SDK_TARGET_BUILD === '1';
  const sdkOutputArgs = [
    '-sdk', 'iphoneos', '-arch', 'arm64',
    `SYMROOT=${path.join(derivedDataPath, 'Build', 'Products')}`,
    `OBJROOT=${path.join(derivedDataPath, 'Build', 'Intermediates.noindex')}`,
    `CLANG_MODULE_CACHE_PATH=${path.join(derivedDataPath, 'ModuleCache.noindex')}`,
  ];
  // An explicit physical SDK target build does not require Xcode's device
  // destination discovery. Build the real CocoaPods aggregate before the app.
  const buildArgs = [
    ...(sdkTargets ? ['-project', 'ios/AglitAI.xcodeproj', '-target', 'AglitAI', ...sdkOutputArgs]
      : ['-workspace', 'ios/AglitAI.xcworkspace', '-scheme', 'AglitAI',
        '-destination', 'generic/platform=iOS', '-derivedDataPath', derivedDataPath]),
    '-configuration', IOS_BUILD_CONFIGURATION,
    '-allowProvisioningUpdates',
    '-allowProvisioningDeviceRegistration',
    '-jobs',
    XCODEBUILD_JOBS,
    'build',
  ];
  if (XCODEBUILD_QUIET) {
    buildArgs.unshift('-quiet');
  }

  let buildResult, compiledResources;
  try {
    if (sdkTargets && IOS_EMBEDDED_BUNDLE) {
      compiledResources = require('../../../scripts/mobile/device-compiled-resources.cjs').prepareDeviceCompiledResources({
        root: ROOT_DIR, configuration: IOS_BUILD_CONFIGURATION,
        buildDirectory: path.dirname(derivedDataPath), env: createXcodeBuildEnv(),
      });
    }
    const xcodeEnvUpdates = IOS_EMBEDDED_BUNDLE
      ? [
          '# Generated temporarily by scripts/run-ios-device.js for embedded physical-device QA.',
          'unset SKIP_BUNDLING',
          'export FORCE_BUNDLING=1',
          '',
        ].join('\n')
      : null;
    buildResult = withTemporaryXcodeEnvUpdates(xcodeEnvUpdates, () => {
      if (sdkTargets) {
        const pods = buildWithHostCodeSigning([
          '-project', compiledResources?.podsProjectPath || 'ios/Pods/Pods.xcodeproj',
          '-target', 'Pods-AglitAI', ...sdkOutputArgs,
          ...(compiledResources ? [`SRCROOT=${compiledResources.podSourceRoot}`, `PODS_ROOT=${compiledResources.podSourceRoot}`] : []),
          '-configuration', IOS_BUILD_CONFIGURATION, '-jobs', XCODEBUILD_JOBS,
          'CODE_SIGNING_ALLOWED=NO', 'build',
        ], { cwd: WORKSPACE_ROOT, artifactLabel: 'xcodebuild-host-pods' });
        if (pods.status !== 0) return pods;
      }
      return buildWithHostCodeSigning(buildArgs, {
        cwd: WORKSPACE_ROOT,
        artifactLabel: 'xcodebuild-host-device',
      });
    });
    if (buildResult.status === 0 && compiledResources) {
      compiledResources.verify(path.join(derivedDataPath, 'Build', 'Products', `${IOS_BUILD_CONFIGURATION}-iphoneos`, 'AglitAI.app'));
    }
  } finally {
    try { compiledResources?.restore(); }
    finally { writeGeneratedDevServerURL(null); }
  }
  if (buildResult.status !== 0) {
    const details = [
      describeSpawnFailure('xcodebuild', buildResult),
      buildResult.xcodeLogPath ? `log=${buildResult.xcodeLogPath}` : null,
      buildResult.xcodeResultBundlePath ? `result=${buildResult.xcodeResultBundlePath}` : null,
    ]
      .filter(Boolean)
      .join(' ');
    throw new Error(details);
  }

  const appPath = path.join(
    derivedDataPath,
    'Build',
    'Products',
    `${IOS_BUILD_CONFIGURATION}-iphoneos`,
    'AglitAI.app'
  );
  assertBuiltApp(appPath);
  return appPath;
}

function installAndLaunchViaHostBridge(device, appPath) {
  console.log(
    `[mobile-app] Installing ${appPath} onto host-connected iPhone ${device.name || ''}...`
  );
  const installResult = spawnSyncLowPriority(
    process.execPath,
    [HOST_IOS_DEVICE_CLIENT_PATH, 'install-local', device.udid, appPath],
    {
      cwd: WORKSPACE_ROOT,
      stdio: 'inherit',
      env: createXcodeBuildEnv(),
    }
  );
  if (installResult.status !== 0) {
    throw new Error('Failed to install app through the host iOS bridge');
  }

  const initialUrl = IOS_EMBEDDED_BUNDLE ? null : buildDevClientServerUrl();
  console.log(
    initialUrl
      ? `[mobile-app] Launching AglitAI dev client on host-connected iPhone: ${initialUrl}`
      : '[mobile-app] Launching embedded AglitAI app on host-connected iPhone.'
  );
  const launchResult = spawnSyncLowPriority(
    process.execPath,
    initialUrl
      ? [
          HOST_IOS_DEVICE_CLIENT_PATH,
          'launch-dev-client',
          device.udid,
          'ai.aglit.mobile',
          initialUrl,
        ]
      : [HOST_IOS_DEVICE_CLIENT_PATH, 'launch', device.udid, 'ai.aglit.mobile'],
    {
      cwd: WORKSPACE_ROOT,
      stdio: 'inherit',
      env: createXcodeBuildEnv(),
    }
  );
  if (launchResult.status !== 0) {
    console.warn(
      '[mobile-app] Launch command did not complete successfully. You may need to open the app manually.'
    );
  }
}

function cleanUpAndExit(exitCode = 0) {
  if (metroProcess && !metroStartedExternally) {
    metroProcess.kill('SIGINT');
  }
  process.exit(exitCode);
}

function waitForMetroProcess() {
  if (metroStartedExternally || !metroProcess) {
    return Promise.resolve();
  }
  return new Promise(resolve => {
    metroProcess.on('exit', code => {
      if (code !== 0) {
        console.warn('[mobile-app] Metro stopped unexpectedly.');
      }
      resolve(code ?? 0);
    });
  });
}

['SIGINT', 'SIGTERM'].forEach(signal => {
  process.on(signal, () => {
    console.warn(`[mobile-app] Received ${signal}; leaving external services untouched.`);
    cleanUpAndExit(128 + (os.constants.signals?.[signal] || 1));
  });
});

process.on('uncaughtException', error => {
  console.error('[mobile-app] Unhandled error:', error);
  cleanUpAndExit(1);
});

process.on('unhandledRejection', reason => {
  console.error('[mobile-app] Unhandled promise rejection:', reason);
  cleanUpAndExit(1);
});

(async () => {
  try {
    if (HOST_IOS_BRIDGE_URL) {
      console.log('[mobile-app] Host iOS bridge configured:', HOST_IOS_BRIDGE_URL);
      const device = await resolveHostBridgeDevice();
      if (IOS_LAUNCH_ONLY) {
        if (!IOS_EMBEDDED_BUNDLE) {
          await ensureMetro();
          await startHostBridgeMetroProxy(device.udid);
        }
        const initialUrl = IOS_EMBEDDED_BUNDLE ? null : buildDevClientServerUrl();
        console.log(
          initialUrl
            ? `[mobile-app] Launching installed AglitAI dev client on host-connected iPhone: ${initialUrl}`
            : '[mobile-app] Launching installed embedded AglitAI app on host-connected iPhone.'
        );
        const launchResult = spawnSyncLowPriority(
          process.execPath,
          initialUrl
            ? [
                HOST_IOS_DEVICE_CLIENT_PATH,
                'launch-dev-client',
                device.udid,
                'ai.aglit.mobile',
                initialUrl,
              ]
            : [HOST_IOS_DEVICE_CLIENT_PATH, 'launch', device.udid, 'ai.aglit.mobile'],
          {
            cwd: WORKSPACE_ROOT,
            stdio: 'inherit',
            env: createXcodeBuildEnv(),
          }
        );
        if (launchResult.status !== 0) {
          if (!IOS_EMBEDDED_BUNDLE && metroProcess) {
            console.warn(
              '[mobile-app] The host bridge did not confirm launch, but Metro and its phone proxy are healthy.'
            );
            console.warn(
              '[mobile-app] Open the installed Aglit AI dev client on the iPhone if it did not open automatically. Keeping Metro available for HMR.'
            );
          } else {
            throw new Error('Failed to launch installed app through the host iOS bridge');
          }
        } else {
          console.log(
            '[mobile-app] Installed dev client launched through the host bridge. Leave this process running to keep Metro available.'
          );
        }
        await waitForMetroProcess();
        return;
      }
      if (IOS_APP_PATH) {
        if (!IOS_EMBEDDED_BUNDLE) {
          await ensureMetro();
          await startHostBridgeMetroProxy(device.udid);
        }
        installAndLaunchViaHostBridge(device, resolveHomePath(IOS_APP_PATH));
        console.log('[mobile-app] Installed configured iOS app through the host bridge.');
        await waitForMetroProcess();
        return;
      }
      if (!ALLOW_VM_XCODEBUILD_FOR_HOST_BRIDGE) {
        throw new Error(
          'Refusing to run xcodebuild inside the VM while using the host iOS bridge. ' +
            'Provide a prebuilt .app with AGLIT_IOS_APP_PATH, build on the host/CI, or set ' +
            'AGLIT_IOS_ALLOW_VM_XCODEBUILD=1 to explicitly allow the VM-side native build.'
        );
      }
      if (!IOS_EMBEDDED_BUNDLE) {
        await ensureMetro();
        await startHostBridgeMetroProxy(device.udid);
      }
      const appPath = buildForHostBridge();
      installAndLaunchViaHostBridge(device, appPath);
      console.log(
        '[mobile-app] Native build installed through the host bridge. Leave this process running to keep Metro available.'
      );
      await waitForMetroProcess();
      return;
    }

    const destination = await resolveTargetDevice();
    if (!destination) {
      throw new Error(
        'Unable to determine target device. Connect exactly one iPhone or set EXPO_IOS_DEVICE.'
      );
    }

    await ensureMetro();

    console.log('[mobile-app] Building native app with xcodebuild…');
    const derivedDataPath = IOS_DERIVED_DATA_PATH || path.join(WORKSPACE_ROOT, 'ios', 'build');
    const buildArgs = [
      '-workspace',
      'ios/AglitAI.xcworkspace',
      '-scheme',
      'AglitAI',
      '-configuration',
      IOS_BUILD_CONFIGURATION,
      '-destination',
      destination,
      '-derivedDataPath',
      derivedDataPath,
      '-allowProvisioningUpdates',
      '-allowProvisioningDeviceRegistration',
      '-jobs',
      XCODEBUILD_JOBS,
      'build',
    ];
    if (XCODEBUILD_QUIET) {
      buildArgs.unshift('-quiet');
    }

    const buildResult = spawnSyncLowPriority('xcodebuild', buildArgs, {
      cwd: WORKSPACE_ROOT,
      stdio: 'inherit',
      env: createXcodeBuildEnv(),
    });
    if (buildResult.status !== 0) {
      throw new Error(describeSpawnFailure('xcodebuild', buildResult));
    }

    const appPath = path.join(
      derivedDataPath,
      'Build',
      'Products',
      `${IOS_BUILD_CONFIGURATION}-iphoneos`,
      'AglitAI.app'
    );
    assertBuiltApp(appPath);

    console.log('[mobile-app] Installing app onto device…');
    const installArgs = ['devicectl', 'device', 'install', 'app', '--device'];
    if (destination.startsWith('name=')) {
      installArgs.push(destination.slice('name='.length));
    } else if (destination.startsWith('id=')) {
      installArgs.push(destination.slice('id='.length));
    } else {
      installArgs.push(destination);
    }
    installArgs.push(appPath);

    const installResult = spawnSync('xcrun', installArgs, {
      stdio: 'inherit',
    });
    if (installResult.status !== 0) {
      throw new Error('Failed to install app on device');
    }

    console.log('[mobile-app] Launching AglitAI on device…');
    const launchArgs = ['devicectl', 'device', 'process', 'launch', '--device'];
    if (destination.startsWith('name=')) {
      launchArgs.push(destination.slice('name='.length));
    } else if (destination.startsWith('id=')) {
      launchArgs.push(destination.slice('id='.length));
    } else {
      launchArgs.push(destination);
    }
    launchArgs.push('ai.aglit.mobile');

    const launchResult = spawnSync('xcrun', launchArgs, {
      stdio: 'inherit',
    });
    if (launchResult.status !== 0) {
      console.warn(
        '[mobile-app] Launch command did not complete successfully. You may need to open the app manually.'
      );
    }

    console.log(
      '[mobile-app] Native build installed. Leave this process running to keep Metro available.'
    );
  } catch (error) {
    console.error('[mobile-app] Failed to run iOS device build:', error);
    cleanUpAndExit(1);
    return;
  }

  // Keep the process alive while Metro is running so the device can reload JS.
  if (!metroStartedExternally && metroProcess) {
    metroProcess.on('exit', code => {
      if (code !== 0) {
        console.warn('[mobile-app] Metro stopped unexpectedly.');
      }
      cleanUpAndExit(code ?? 0);
    });
  }
})();
